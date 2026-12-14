"""One private origin. Every HTTP and WebSocket API needs a live device."""

import asyncio
import os
import time
from urllib.parse import urlsplit

from starlette.requests import HTTPConnection, Request
from starlette.responses import JSONResponse

from .state import database, digest, redeem, root_dir

PUBLIC = {
    "/",
    "/index.html",
    "/icon.png",
    "/apple-touch-icon.png",
    "/manifest.webmanifest",
    "/sw.js",
}


class DeviceGate:
    def __init__(self, app, origin=None, db=None):
        self.app = app
        self.origin = origin or os.environ.get("JORD_ORIGIN", "http://127.0.0.1:8788")
        self.db = db or database(root_dir())

    def device(self, key):
        return self.db.execute(
            "SELECT id FROM devices WHERE hash=? AND expires>?", (key, time.time())
        ).fetchone()

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        ws = scope["type"] == "websocket"
        client = HTTPConnection(scope)
        path = scope["path"]
        headers = client.headers
        origin = headers.get("origin")
        auth = headers.get("authorization", "")
        native = auth.startswith("Bearer ") and not origin

        async def reply(status, detail):
            if ws:
                return await send({"type": "websocket.close", "code": 4403})
            return await JSONResponse({"detail": detail}, status_code=status)(
                scope, receive, send
            )

        if headers.get("host") != urlsplit(self.origin).netloc or (
            origin and origin != self.origin
        ):
            return await reply(403, "Unexpected bridge origin")
        if (
            not native
            and (ws or scope["method"] not in ("HEAD", "GET"))
            and origin != self.origin
        ):
            return await reply(403, "Missing origin")
        if not ws and path == "/api/pair" and scope["method"] == "POST":
            if headers.get("content-type", "").split(";")[0] != "application/json":
                return await reply(400, "JSON required")
            request = Request(scope, receive)
            try:
                body = await request.json()
                code = body.get("code")
            except (ValueError, AttributeError):
                code = None
            if (
                not isinstance(code, str)
                or len(code) > 64
                or (native and auth != "Bearer pair")
            ):
                return await reply(400, "Invalid pairing request")
            token = redeem(
                self.db, code, "iPhone or iPad" if native else "Web or Windows"
            )
            if not token:
                return await reply(401, "Invalid or expired pairing code")
            data = {"device": self.device(digest(token))[0]}
            if native:
                data["token"] = token
            response = JSONResponse(data, headers={"Cache-Control": "no-store"})
            if not native:
                response.set_cookie(
                    "jord",
                    token,
                    max_age=90 * 86400,
                    path="/api",
                    httponly=True,
                    secure=self.origin.startswith("https://"),
                    samesite="strict",
                )
            return await response(scope, receive, send)

        static = (
            not ws
            and scope["method"] in ("GET", "HEAD")
            and (
                path in PUBLIC
                or path.startswith(("/assets/", "/mascot/", "/licenses/"))
            )
        )
        if static:
            return await self.app(scope, receive, send)
        key = digest(auth[7:] if native else client.cookies.get("jord", ""))
        device = self.device(key)
        if not device:
            return await reply(401, "Pair this device with your own bridge")
        scope.setdefault("state", {})["paired"] = True
        if not ws and path == "/api/device":
            return await JSONResponse(
                {"device": device[0]}, headers={"Cache-Control": "no-store"}
            )(scope, receive, send)
        if not ws and path == "/api/logout" and scope["method"] == "POST":
            self.db.execute("DELETE FROM devices WHERE hash=?", (key,))
            response = JSONResponse({"ok": True})
            response.delete_cookie("jord", path="/api")
            return await response(scope, receive, send)

        async def protected_send(event):
            if event["type"] == "http.response.start":
                event.setdefault("headers", []).extend(
                    [
                        (b"cache-control", b"no-store"),
                        (b"x-content-type-options", b"nosniff"),
                    ]
                )
            await send(event)

        if not ws and path != "/api/events":
            return await self.app(scope, receive, protected_send)

        task = asyncio.create_task(self.app(scope, receive, protected_send))
        try:
            while not task.done():
                await asyncio.wait([task], timeout=1)
                if not task.done() and not self.device(key):
                    if ws:
                        await send({"type": "websocket.close", "code": 4401})
                    return
            await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
