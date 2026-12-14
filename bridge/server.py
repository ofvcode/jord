"""Single-owner bridge. The web UI and API share one trusted origin."""

import asyncio
import base64
import json
import time
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import WSMsgType, web

from .acp import Agent
from .state import digest, redeem, uid

DIST = Path(__file__).resolve().parents[1] / "web/dist"
MAX_UPLOAD = 8 * 1024**2


def require(ok, message="Invalid request"):
    if not ok:
        raise web.HTTPBadRequest(text=message)


class Bridge:
    def __init__(self, db, origin, command, cwd):
        self.db = db
        self.origin = origin
        self.agent = Agent(command, cwd, self.event)
        self.sockets = defaultdict(dict)
        self.runs = {}
        self.jobs = {}
        self.requests = {}
        self.locks = defaultdict(asyncio.Lock)

    def valid(self, key):
        return self.db.execute(
            "SELECT id FROM devices WHERE hash=? AND expires>?", (key, time.time())
        ).fetchone()

    @web.middleware
    async def auth(self, r, handler):
        if r.host != urlsplit(self.origin).netloc:
            raise web.HTTPForbidden()
        origin = r.headers.get("Origin")
        if origin and origin != self.origin:
            raise web.HTTPForbidden()
        if r.path.startswith("/api/"):
            bearer = r.headers.get("Authorization", "")
            native = bearer.startswith("Bearer ")
            if (
                not native
                and (r.method != "GET" or r.headers.get("Upgrade"))
                and origin != self.origin
            ):
                raise web.HTTPForbidden()
            if r.path != "/api/pair":
                key = digest(bearer[7:] if native else r.cookies.get("jord", ""))
                if not self.valid(key):
                    raise web.HTTPUnauthorized()
                r[DEVICE] = key
        return await handler(r)

    async def pair(self, r):
        if r.content_type != "application/json":
            raise web.HTTPBadRequest()
        body = await r.json()
        code = body.get("code")
        require(isinstance(code, str) and len(code) < 64)
        native = (
            r.headers.get("Authorization") == "Bearer pair"
            and "Origin" not in r.headers
        )
        name = "iPhone or iPad" if native else "Web or Windows"
        token = redeem(self.db, code, name)
        if not token:
            raise web.HTTPUnauthorized(text="Invalid or expired code")
        device = self.valid(digest(token))[0]
        response = web.json_response(
            {"token": token, "device": device} if native else {"device": device}
        )
        if not native:
            response.set_cookie(
                "jord",
                token,
                max_age=90 * 86400,
                secure=self.origin.startswith("https:"),
                httponly=True,
                samesite="Strict",
            )
        return response

    async def logout(self, r):
        self.db.execute("DELETE FROM devices WHERE hash=?", (r[DEVICE],))
        response = web.json_response({"ok": True})
        response.del_cookie("jord")
        return response

    def chat(self, key):
        row = self.db.execute("SELECT * FROM chats WHERE id=?", (key,)).fetchone()
        if not row:
            raise web.HTTPNotFound()
        return row

    def summary(self, row):
        return {
            "id": row["id"],
            "title": row["title"],
            "model": row["model"],
            "lastActivityAt": row["updated"],
            "isRunning": row["id"] in self.runs,
        }

    async def chats(self, r):
        rows = self.db.execute("SELECT * FROM chats ORDER BY updated DESC")
        return web.json_response(
            {
                "chats": [self.summary(row) for row in rows],
                "folders": [],
                "device": self.valid(r[DEVICE])[0],
            }
        )

    async def new(self, r):
        key = uid()
        sid, model = await self.agent.session()
        self.db.execute(
            "INSERT INTO chats VALUES (?,?,?,?,?)",
            (key, sid, "New chat", model, time.time()),
        )
        return web.json_response(self.summary(self.chat(key)))

    async def messages(self, r):
        key = r.match_info["chat"]
        row = self.chat(key)
        lines = self.db.execute(
            "SELECT body FROM lines WHERE chat=? ORDER BY rowid", (key,)
        )
        return web.json_response(
            {
                "session": self.summary(row),
                "messages": [json.loads(line[0]) for line in lines],
                "activeRun": self.runs.get(key),
            }
        )

    async def models(self, r):
        key = r.query["sessionId"]
        chat = self.chat(key)
        async with self.locks[key]:
            await self.agent.session(chat["sid"])
        return web.json_response({"models": self.agent.models})

    async def select(self, r):
        body = await r.json()
        key, model = body["sessionId"], body["modelId"]
        row = self.chat(key)
        async with self.locks[key]:
            require(key not in self.jobs)
            await self.agent.session(row["sid"])
            require(any(m["id"] == model for m in self.agent.models))
            await self.agent.rpc(
                "session/set_config_option",
                sessionId=row["sid"],
                configId="model",
                value=model,
            )
            self.db.execute("UPDATE chats SET model=? WHERE id=?", (model, key))
        return web.json_response({"modelId": model})

    async def upload(self, r):
        form = await r.post()
        part = form.get("file")
        require(isinstance(part, web.FileField))
        data = part.file.read(MAX_UPLOAD + 1)
        require(0 < len(data) <= MAX_UPLOAD, "Choose a file up to 8 MB")
        name = Path(part.filename).name[:128]
        mime = part.content_type
        if mime not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
            try:
                data.decode()
            except UnicodeDecodeError:
                raise web.HTTPBadRequest(
                    text="Use a text file or PNG, JPEG, GIF or WebP"
                )
            require(len(data) <= 256 * 1024, "Text files must be under 256 KB")
            mime = "text/plain"
        key = uid()
        self.db.execute(
            "INSERT INTO uploads VALUES(?,?,?,?,?,?)",
            (key, r[DEVICE], name, mime, data, time.time() + 1800),
        )
        return web.json_response(
            {
                "id": key,
                "name": name,
                "path": "",
                "uri": "",
                "previewUrl": "",
                "size": len(data),
                "isImage": mime.startswith("image/"),
                "mimeType": mime,
            }
        )

    def blocks(self, device, body):
        text = body.get("text", "")
        files = body.get("attachments", [])
        require(
            isinstance(text, str)
            and len(text) <= 100000
            and isinstance(files, list)
            and len(files) <= 4
        )
        require(text.strip() or files)
        result = [{"type": "text", "text": text}] if text else []
        names = []
        for item in files:
            row = self.db.execute(
                "SELECT * FROM uploads WHERE id=? AND device=? AND expires>?",
                (item["id"], device, time.time()),
            ).fetchone()
            require(row, "Upload expired. Attach the file again.")
            names.append(row["name"])
            if row["mime"].startswith("image/"):
                result.append(
                    {
                        "type": "image",
                        "mimeType": row["mime"],
                        "data": base64.b64encode(row["data"]).decode(),
                    }
                )
            else:
                result.append(
                    {"type": "text", "text": row["name"] + "\n" + row["data"].decode()}
                )
        for item in files:
            self.db.execute("DELETE FROM uploads WHERE id=?", (item["id"],))
        return result, "\n".join([text] + ["📎 " + name for name in names]).strip()

    async def send(self, key, kind, **payload):
        for ws, device in list(self.sockets[key].items()):
            if self.valid(device) and not ws.closed:
                try:
                    await asyncio.wait_for(ws.send_json(dict(type=kind, **payload)), 4)
                except (TimeoutError, ConnectionError):
                    pass

    async def event(self, sid, kind, data):
        row = self.db.execute("SELECT id FROM chats WHERE sid=?", (sid,)).fetchone()
        if not row or sid not in self.agent.loaded:
            return False
        key = row[0]
        run = self.runs.get(key)
        if not run:
            return False
        if kind == "permission":
            if not self.sockets[key]:
                return False
            request = {
                "id": uid(),
                "method": "session/request_permission",
                "params": {
                    "description": data.get("title", "Hermes action"),
                    "command": json.dumps(
                        data.get("rawInput", {}), ensure_ascii=False, indent=2
                    ),
                },
            }
            future = asyncio.get_running_loop().create_future()
            self.requests[request["id"]] = (key, request, future)
            try:
                await self.send(key, "server_request", request=request)
                return await asyncio.wait_for(future, 90)
            except TimeoutError:
                return False
            finally:
                self.requests.pop(request["id"], None)
                await self.send(key, "server_request_ack", id=request["id"])
        update = data.get("sessionUpdate")
        if update == "agent_message_chunk":
            text = data.get("content", {}).get("text", "")
            run["content"] += text
            await self.send(key, "delta", text=text, runId=run["runId"])
        elif update in ("tool_call", "tool_call_update"):
            await self.send(
                key,
                "tool_start" if update == "tool_call" else "tool_update",
                **{
                    k: data[k]
                    for k in ("toolCallId", "title", "status", "kind")
                    if k in data
                },
            )

    async def inbox(self, r):
        return web.json_response(
            {
                "items": [
                    {"sessionId": k, "chatTitle": self.chat(k)["title"], "request": req}
                    for k, req, _ in self.requests.values()
                ]
            }
        )

    async def respond(self, r):
        body = await r.json()
        pending = self.requests.get(body["id"])
        if not pending or pending[0] != body["sessionId"] or pending[2].done():
            return web.json_response({"ok": False})
        pending[2].set_result(body["result"]["choice"] == "allow_once")
        return web.json_response({"ok": True})

    async def turn(self, row, device, blocks, text):
        key, sid = row["id"], row["sid"]
        line = {"id": uid(), "content": text, "timestamp": time.time(), "role": "user"}
        run = self.runs[key] = {
            "runId": uid(),
            "running": True,
            "content": "",
            "startedAt": time.time(),
            "model": row["model"],
            "userMessage": line,
        }
        self.db.execute("INSERT INTO lines VALUES(?,?)", (key, json.dumps(line)))
        self.db.execute(
            "UPDATE chats SET updated=?, title=CASE WHEN title='New chat' THEN ? ELSE title END WHERE id=?",
            (time.time(), text[:64], key),
        )
        result = "error"
        try:
            await self.send(key, "turn_start", **run)
            await self.agent.session(sid)
            if not self.valid(device):
                return
            reply = await self.agent.rpc("session/prompt", sessionId=sid, prompt=blocks)
            result = "cancelled" if reply.get("stopReason") == "cancelled" else "done"
        except (OSError, TimeoutError, RuntimeError):
            pass
        finally:
            self.runs.pop(key, None)
            self.jobs.pop(key, None)
            for chat, _, future in list(self.requests.values()):
                if chat == key and not future.done():
                    future.set_result(False)
            if run["content"]:
                line = {
                    "id": run["runId"],
                    "role": "assistant",
                    "content": run["content"],
                    "timestamp": time.time(),
                    "model": run["model"],
                }
                self.db.execute(
                    "INSERT INTO lines VALUES(?,?)", (key, json.dumps(line))
                )
            await self.send(
                key,
                result,
                runId=run["runId"],
                message="Hermes could not finish this turn."
                if result == "error"
                else "",
            )

    async def socket(self, r):
        key = r.match_info["chat"]
        row = self.chat(key)
        ws = web.WebSocketResponse(heartbeat=25, max_msg_size=512 * 1024)
        await ws.prepare(r)
        self.sockets[key][ws] = r[DEVICE]
        try:
            await ws.send_json(
                dict(type="run_state", **self.runs.get(key, {"running": False}))
            )
            async for frame in ws:
                if frame.type != WSMsgType.TEXT or not self.valid(r[DEVICE]):
                    break
                try:
                    body = frame.json()
                    if body["type"] == "cancel" and key in self.jobs:
                        await self.agent.write(
                            {
                                "method": "session/cancel",
                                "params": {"sessionId": row["sid"]},
                            }
                        )
                    elif body["type"] == "prompt":
                        async with self.locks[key]:
                            require(key not in self.jobs, "A reply is in progress")
                            payload = self.blocks(r[DEVICE], body)
                            self.jobs[key] = asyncio.create_task(
                                self.turn(self.chat(key), r[DEVICE], *payload)
                            )
                except (ValueError, KeyError, TypeError, web.HTTPBadRequest) as exc:
                    await ws.send_json(
                        {
                            "type": "notice",
                            "text": exc.text
                            if isinstance(exc, web.HTTPBadRequest)
                            else "Invalid message",
                        }
                    )
        finally:
            self.sockets[key].pop(ws, None)
            if not self.sockets[key]:
                for chat, _, future in list(self.requests.values()):
                    if key == chat and not future.done():
                        future.set_result(False)
            await ws.close()
        return ws

    async def watch(self):
        while True:
            for connections in list(self.sockets.values()):
                for ws, device in list(connections.items()):
                    if not self.valid(device):
                        await ws.close(code=4001)
            self.db.execute("DELETE FROM uploads WHERE expires<=?", (time.time(),))
            await asyncio.sleep(1)

    async def start(self, app):
        self.watcher = asyncio.create_task(self.watch())

    async def shutdown(self, app):
        self.watcher.cancel()
        for connections in list(self.sockets.values()):
            for ws in list(connections):
                await ws.close()
        jobs = list(self.jobs.values())
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, self.watcher, return_exceptions=True)
        await self.agent.close()


@web.middleware
async def errors(r, handler):
    try:
        return await handler(r)
    except (ValueError, KeyError, TypeError, AttributeError):
        raise web.HTTPBadRequest(text="Invalid request")
    except (TimeoutError, OSError, RuntimeError):
        raise web.HTTPServiceUnavailable(
            text="Check your Hermes ACP installation and provider setup."
        )


async def headers(r, response):
    response.headers.update(
        {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' "
            + r.app[ORIGIN].replace("http", "ws", 1),
        }
    )


DEVICE = web.RequestKey("device", str)
ORIGIN = web.AppKey("origin", str)


def build(db, origin, command, cwd):
    b = Bridge(db, origin, command, cwd)
    app = web.Application(
        middlewares=[errors, b.auth], client_max_size=MAX_UPLOAD + 65536
    )
    app[ORIGIN] = origin
    app.on_response_prepare.append(headers)
    app.on_startup.append(b.start)
    app.on_shutdown.append(b.shutdown)

    async def index(r):
        return web.FileResponse(DIST / "index.html")

    async def icon(r):
        return web.FileResponse(DIST / "icon.png")

    app.add_routes(
        [
            web.get("/", index),
            web.get("/icon.png", icon),
            web.post("/api/pair", b.pair),
            web.post("/api/logout", b.logout),
            web.get("/api/chats", b.chats),
            web.post("/api/chats", b.new),
            web.get("/api/chats/{chat}/messages", b.messages),
            web.get("/api/models", b.models),
            web.post("/api/models/select", b.select),
            web.post("/api/uploads", b.upload),
            web.get("/api/inbox", b.inbox),
            web.post("/api/inbox/respond", b.respond),
            web.get("/api/ws/chat/{chat}", b.socket),
        ]
    )
    for path in ("assets", "mascot", "licenses"):
        if (DIST / path).is_dir():
            app.router.add_static("/" + path, DIST / path)
    return app
