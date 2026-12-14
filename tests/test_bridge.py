import asyncio
import tempfile
import unittest
from pathlib import Path

from aiohttp import FormData, WSMsgType, WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer, unused_port

from bridge.server import build
from bridge.state import database, issue, redeem


class Tests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = database(self.root)
        self.addCleanup(self.db.close)
        self.client, self.origin = await self.open(self.db)
        self.headers = {
            "Authorization": "Bearer " + redeem(self.db, issue(self.db), "test")
        }

    async def open(self, db):
        port = unused_port()
        origin = f"http://127.0.0.1:{port}"
        app = build(
            db,
            origin,
            str(Path(__file__).with_name("fake_hermes.py").resolve()),
            self.root,
        )
        client = TestClient(TestServer(app, port=port))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client, origin

    async def test_pair_once(self):
        code = issue(self.db)

        async def pair():
            return await self.client.post(
                "/api/pair", json={"code": code}, headers={"Origin": self.origin}
            )

        response = await pair()
        self.assertEqual(response.status, 200)
        self.assertNotIn("token", await response.json())
        self.assertTrue(response.cookies["jord"]["httponly"])
        self.assertEqual((await pair()).status, 401)
        code = issue(self.db)
        self.db.execute("UPDATE codes SET expires=0")
        self.assertEqual((await pair()).status, 401)
        code = issue(self.db)
        for _ in range(8):
            self.assertFalse(redeem(self.db, "wrong", "test"))
        self.assertEqual((await pair()).status, 401)

    async def test_permissions(self):
        for url in [
            "chats",
            "models",
            "inbox",
            "chats/unknown/messages",
            "health",
            "files",
            "screen.jpg",
        ]:
            self.assertEqual((await self.client.get("/api/" + url)).status, 401)
        self.assertEqual(
            (
                await self.client.post(
                    "/api/chats", headers={"Origin": "https://other.example"}
                )
            ).status,
            403,
        )
        self.assertEqual(
            (
                await self.client.get(
                    "/api/chats", headers={**self.headers, "Host": "other.example"}
                )
            ).status,
            403,
        )
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect("/api/ws/chat/unknown", origin=self.origin)
        for path in ["terminal/run", "files", "internal/wake", "screen/ws", "media"]:
            self.assertEqual(
                (await self.client.get("/api/" + path, headers=self.headers)).status,
                404,
            )

    async def test_other_instance(self):
        second = database(self.root / "second")
        self.addCleanup(second.close)
        client, _ = await self.open(second)
        self.assertEqual(
            (await client.get("/api/chats", headers=self.headers)).status, 401
        )
        self.assertEqual(
            (await self.client.get("/api/chats", headers=self.headers)).status, 200
        )

    async def chat(self):
        self.key = (
            await (await self.client.post("/api/chats", headers=self.headers)).json()
        )["id"]
        self.url = "/api/ws/chat/" + self.key
        ws = await self.client.ws_connect(self.url, headers=self.headers)
        self.assertEqual((await ws.receive_json())["type"], "run_state")
        return ws

    async def test_revoke(self):
        ws = await self.chat()
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect(
                self.url, headers=self.headers, origin="https://other.example"
            )
        self.db.execute("DELETE FROM devices")
        self.assertIn(
            (await asyncio.wait_for(ws.receive(), 4)).type,
            [WSMsgType.CLOSE, WSMsgType.CLOSED],
        )
        self.assertEqual(
            (await self.client.get("/api/chats", headers=self.headers)).status, 401
        )

    async def test_chat(self):
        ws = await self.chat()
        model = await self.client.post(
            "/api/models/select",
            json={"sessionId": self.key, "modelId": "other"},
            headers=self.headers,
        )
        self.assertEqual((await model.json())["modelId"], "other")
        form = FormData()
        form.add_field(
            "file", b"test attachment", filename="notes.txt", content_type="text/plain"
        )
        file = await (
            await self.client.post("/api/uploads", data=form, headers=self.headers)
        ).json()
        await ws.send_json({"type": "prompt", "text": "hello", "attachments": [file]})
        self.assertEqual((await ws.receive_json())["type"], "turn_start")
        self.assertIn("Jord", (await ws.receive_json())["text"])
        self.assertEqual((await ws.receive_json())["type"], "done")
        history = await (
            await self.client.get(
                f"/api/chats/{self.key}/messages", headers=self.headers
            )
        ).json()
        self.assertEqual(len(history["messages"]), 2)
        self.assertTrue(history["messages"][1]["content"].endswith("2"))
        await ws.send_json({"type": "prompt", "text": "wait"})
        await ws.receive_json()
        await ws.send_json({"type": "cancel"})
        self.assertEqual((await ws.receive_json())["type"], "cancelled")

    async def test_approve_or_deny(self):
        ws = await self.chat()
        for choice, expected in [
            ("allow_once", "selected"),
            ("allow_always", "cancelled"),
            ("deny", "cancelled"),
        ]:
            await ws.send_json({"type": "prompt", "text": "approve"})
            await ws.receive_json()
            req = (await ws.receive_json())["request"]
            response = await self.client.post(
                "/api/inbox/respond",
                headers=self.headers,
                json={
                    "id": req["id"],
                    "sessionId": self.key,
                    "result": {"choice": choice},
                },
            )
            self.assertTrue((await response.json())["ok"])
            self.assertEqual((await ws.receive_json())["type"], "server_request_ack")
            self.assertEqual((await ws.receive_json())["text"], expected)
            self.assertEqual((await ws.receive_json())["type"], "done")

    async def test_disconnect_denies(self):
        ws = await self.chat()
        await ws.send_json({"type": "prompt", "text": "approve"})
        await ws.receive_json()
        self.assertEqual((await ws.receive_json())["type"], "server_request")
        await ws.close()
        for _ in range(50):
            history = await (
                await self.client.get(
                    f"/api/chats/{self.key}/messages", headers=self.headers
                )
            ).json()
            if len(history["messages"]) == 2:
                break
            await asyncio.sleep(0.04)
        self.assertEqual(history["messages"][-1]["content"], "cancelled")
