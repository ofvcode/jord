"""All integration tests use a disposable home and a local simulated ACP peer."""

import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from bridge.state import database, issue, redeem


class BridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.root = Path(temporary.name)
        cls.url = "https://bridge.example"
        env = patch.dict(
            os.environ,
            {
                "HOME": str(cls.root),
                "HERMES_HOME": str(cls.root / "hermes"),
                "JORD_WORKSPACE": str(cls.root),
                "JORD_DATA": str(cls.root / "devices"),
                "JORD_HERMES_ROOT": str(cls.root / "no-checkout"),
                "JORD_HERMES": str(
                    Path(__file__).with_name("fake_hermes.py").resolve()
                ),
                "JORD_ORIGIN": cls.url,
            },
            clear=True,
        )
        env.start()
        cls.addClassCleanup(env.stop)
        from bridge.server import app

        cls.db = database(cls.root / "devices")
        cls.addClassCleanup(cls.db.close)
        cls.client = TestClient(app, base_url=cls.url)
        cls.client.__enter__()
        cls.addClassCleanup(cls.client.__exit__, None, None, None)

    def setUp(self):
        self.client.cookies.clear()
        self.db.execute("DELETE FROM devices")
        self.headers = {
            "Authorization": "Bearer " + redeem(self.db, issue(self.db), "test")
        }

    def test_protected_routes(self):
        for path in (
            "chats",
            "bots",
            "health",
            "usage",
            "attention",
            "files",
            "screen.jpg",
            "inbox",
            "events",
            "uploads/test",
            "media",
            "browser/windows",
            "commands",
            "routines",
            "memories",
        ):
            self.assertEqual(self.client.get("/api/" + path).status_code, 401, path)
        for path in (
            "terminal/run",
            "inbox/respond",
            "chats",
            "screen/lease/acquire",
            "models/select",
            "internal/wake",
        ):
            self.assertEqual(
                self.client.post(
                    "/api/" + path, headers={"Origin": self.url}
                ).status_code,
                401,
                path,
            )
        for path in ("screen/ws", "ws/chat/sample"):
            with self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect(
                    "wss://bridge.example/api/" + path, headers={"Origin": self.url}
                ):
                    self.fail("unpaired socket accepted")

    def test_origin_and_host(self):
        for headers in ({"Origin": "https://wrong.example"}, {"Host": "wrong.example"}):
            self.assertEqual(
                self.client.get(
                    "/api/health", headers={**self.headers, **headers}
                ).status_code,
                403,
            )
        self.assertEqual(
            self.client.post("/api/pair", json={"code": issue(self.db)}).status_code,
            403,
        )

    def test_browser(self):
        code = issue(self.db)

        def pair():
            return self.client.post(
                "/api/pair", json={"code": code}, headers={"Origin": self.url}
            )

        response = pair()
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("token", response.json())
        for flag in ("HttpOnly", "SameSite=strict", "Secure"):
            self.assertIn(flag, response.headers["set-cookie"])
        self.assertEqual(pair().status_code, 401)
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        self.assertEqual(self.client.post("/api/logout").status_code, 403)
        self.assertEqual(
            self.client.post("/api/logout", headers={"Origin": self.url}).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/device").status_code, 401)

    def test_expiry_and_attempt_limit(self):
        code = issue(self.db)
        self.db.execute("UPDATE codes SET expires=0")
        self.assertIsNone(redeem(self.db, code, "test"))
        code = issue(self.db)
        for _ in range(8):
            self.assertIsNone(redeem(self.db, "incorrect", "test"))
        self.assertIsNone(redeem(self.db, code, "test"))

    def test_native_and_revoke(self):
        result = self.client.post(
            "/api/pair",
            headers={"Authorization": "Bearer pair"},
            json={"code": issue(self.db)},
        )
        self.assertNotIn("set-cookie", result.headers)
        headers = {"Authorization": "Bearer " + result.json()["token"]}
        self.assertEqual(
            self.client.get("/api/device", headers=headers).status_code, 200
        )
        self.db.execute("DELETE FROM devices")
        self.assertEqual(
            self.client.get("/api/device", headers=headers).status_code, 401
        )

    def test_revoke_closes_live_chat(self):
        with self.client.websocket_connect(
            "wss://bridge.example/api/ws/chat/example", headers=self.headers
        ) as ws:
            self.assertEqual(ws.receive_json()["type"], "run_state")
            self.db.execute("DELETE FROM devices")
            with self.assertRaises(WebSocketDisconnect) as closed:
                while True:
                    ws.receive_json()
            self.assertEqual(closed.exception.code, 4401)

    def test_other_installation(self):
        db = database(self.root / "other")
        self.addCleanup(db.close)
        auth = {"Authorization": "Bearer " + redeem(db, issue(db), "another")}
        self.assertEqual(self.client.get("/api/device", headers=auth).status_code, 401)

    def test_local_followups(self):
        result = self.client.get("/api/attention", headers=self.headers)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["items"], [])
        self.assertFalse(result.json()["sources"])

    def test_model_and_context(self):
        result = self.client.post(
            "/api/chats", headers=self.headers, json={"title": "Sample"}
        )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["title"], "Sample")
        self.assertIn("contextWindow", result.json())
        self.assertIn("reasoningEffort", result.json())
        self.assertEqual(
            self.client.get("/api/inbox", headers=self.headers).json()[
                "approvalsToInbox"
            ],
            True,
        )

    def test_no_private_integrations(self):
        from bridge.server import app, _load_meta

        self.assertFalse(
            any(
                "glucose" in route.path
                for route in app.routes
                if hasattr(route, "path")
            )
        )
        self.assertEqual(_load_meta()["folders"], [])
        self.assertEqual(_load_meta()["bots"], [])
