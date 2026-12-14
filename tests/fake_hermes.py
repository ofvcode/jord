#!/usr/bin/env python3
"""Deterministic ACP peer used by the integration tests."""

import json
import sys
import uuid


def emit(**msg):
    print(json.dumps({"jsonrpc": "2.0", **msg}), flush=True)


def answer(sid, key, text):
    emit(
        method="session/update",
        params={
            "sessionId": sid,
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": text},
            },
        },
    )
    emit(id=key, result={"stopReason": "end_turn"})


for raw in sys.stdin:
    msg = json.loads(raw)
    method = msg.get("method")
    params = msg.get("params", {})
    if method in ("session/new", "session/load"):
        emit(
            id=msg["id"],
            result={
                "sessionId": params.get("sessionId") or uuid.uuid4().hex,
                "models": {
                    "currentModelId": "local",
                    "availableModels": [
                        {"modelId": m, "name": m} for m in ["local", "other"]
                    ],
                },
            },
        )
    elif method == "session/prompt":
        key, sid = msg["id"], params["sessionId"]
        text = params["prompt"][0]["text"]
        if text == "approve":
            emit(
                id="ask",
                method="session/request_permission",
                params={
                    "sessionId": sid,
                    "toolCall": {
                        "title": "Save notes",
                        "rawInput": {"file": "notes.md"},
                    },
                    "options": [{"kind": "allow_once", "optionId": "ok"}],
                },
            )
        elif text != "wait":
            answer(sid, key, "Hello from **Jord**. " + str(len(params["prompt"])))
    elif method == "session/cancel":
        emit(id=key, result={"stopReason": "cancelled"})
    elif msg.get("id") == "ask":
        answer(sid, key, msg["result"]["outcome"]["outcome"])
    else:
        emit(id=msg["id"], result={})
