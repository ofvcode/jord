"""A single stdio connection to the owner's installed Hermes ACP server."""

import asyncio
import json
import os


class Agent:
    def __init__(self, command, cwd, event):
        self.command, self.cwd, self.event = command, cwd, event
        self.lock = asyncio.Lock()
        self.process = None
        self.pending = {}
        self.loaded = set()
        self.counter = 0
        self.models = []
        self.workers = set()

    async def start(self):
        async with self.lock:
            if self.process and self.process.returncode is None:
                return
            env = {k: v for k, v in os.environ.items() if not k.startswith("JORD_")}
            self.process = await asyncio.create_subprocess_exec(
                self.command,
                "acp",
                cwd=self.cwd,
                env=env,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                limit=16 * 1024**2,
            )
            self.reader = asyncio.create_task(self.read(self.process))
            try:
                await self.rpc(
                    "initialize",
                    protocolVersion=1,
                    clientCapabilities={},
                    clientInfo={"name": "jord", "version": "0.1.0"},
                )
            except BaseException:
                await self.close()
                raise

    async def close(self):
        proc = self.process
        if proc:
            if proc.returncode is None:
                proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 5)
                except TimeoutError:
                    proc.kill()
                    await proc.wait()
            await asyncio.gather(self.reader, return_exceptions=True)
        for job in list(self.workers):
            job.cancel()
        await asyncio.gather(*self.workers, return_exceptions=True)

    async def write(self, payload):
        stream = self.process.stdin
        stream.write(
            (
                json.dumps({"jsonrpc": "2.0", **payload}, ensure_ascii=False) + "\n"
            ).encode()
        )
        await stream.drain()

    async def rpc(self, method, **params):
        self.counter += 1
        key = self.counter
        waiter = self.pending[key] = asyncio.get_running_loop().create_future()
        try:
            await self.write({"id": key, "method": method, "params": params})
            async with asyncio.timeout(3600 if method == "session/prompt" else 90):
                return await waiter
        finally:
            self.pending.pop(key, None)

    async def respond(self, proc, msg):
        answer = {"outcome": {"outcome": "cancelled"}}
        if msg["method"] == "session/request_permission":
            params = msg["params"]
            # A clarify question can also carry allow_once options. Never
            # interpret "allow" as picking the first answer on the user's behalf.
            choices = [
                o["optionId"] for o in params["options"] if o["kind"] == "allow_once"
            ]
            question = params["toolCall"].get("toolCallId", "").startswith("clarify-")
            once = choices[0] if len(choices) == 1 and not question else None
            if once and await self.event(
                params["sessionId"], "permission", params["toolCall"]
            ):
                answer = {"outcome": {"outcome": "selected", "optionId": once}}
            response = {"result": answer}
        else:
            response = {"error": {"code": -32601, "message": "Unsupported method"}}
        if self.process is proc and proc.returncode is None:
            await self.write({"id": msg["id"], **response})

    async def read(self, proc):
        try:
            async for raw in proc.stdout:
                msg = json.loads(raw)
                if "method" in msg and "id" in msg:
                    job = asyncio.create_task(self.respond(proc, msg))
                    self.workers.add(job)
                    job.add_done_callback(self.workers.discard)
                elif msg.get("method") == "session/update":
                    param = msg["params"]
                    await self.event(param["sessionId"], "update", param["update"])
                elif "id" in msg:
                    waiter = self.pending.get(msg["id"])
                    if waiter and not waiter.done():
                        if "error" in msg:
                            waiter.set_exception(
                                RuntimeError("Hermes declined the request")
                            )
                        else:
                            waiter.set_result(msg.get("result") or {})
        finally:
            if self.process is proc:
                self.loaded.clear()
                for waiter in self.pending.values():
                    if not waiter.done():
                        waiter.set_exception(ConnectionError("Hermes stopped"))
                if proc.returncode is None:
                    proc.terminate()
                self.process = None

    async def session(self, sid=None):
        await self.start()
        if sid in self.loaded:
            return
        args = {"cwd": str(self.cwd), "mcpServers": []}
        result = (
            await self.rpc("session/load", sessionId=sid, **args)
            if sid
            else await self.rpc("session/new", **args)
        )
        sid = sid or result["sessionId"]
        self.loaded.add(sid)
        catalog = result.get("models") or {}
        choices = {v["modelId"]: v["name"] for v in catalog.get("availableModels", [])}
        current = catalog.get("currentModelId")
        for field in result.get("configOptions", []):
            if field.get("category") == "model" or field["id"] == "model":
                current = field.get("currentValue", current)
                for opt in field.get("options", []):
                    if "value" in opt:
                        choices[opt["value"]] = opt["name"]
        if current:
            choices.setdefault(current, current)
        if choices:
            self.models = [{"id": k, "name": v} for k, v in choices.items()]
        return sid, current
