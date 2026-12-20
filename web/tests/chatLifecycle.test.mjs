import assert from "node:assert/strict";
import { test } from "node:test";
import { openChatConnection } from "../src/components/app/chatConnection.ts";
import { createChatStream } from "../src/components/app/chatStream.ts";
import { mergeLiveHistory } from "../src/components/app/chatHistory.ts";

function host(t, cleanup) {
  const timers = new Map();
  let nextId = 0;
  const schedule = (fn, delay = 0) => {
    timers.set(++nextId, { fn, delay });
    return nextId;
  };
  const cancel = (id) => timers.delete(id);
  const sockets = [];
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    sent = [];
    constructor() { sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    send(message) { this.sent.push(message); }
    close() { this.readyState = 3; this.onclose?.(); }
    frame(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
  };
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout: schedule, clearTimeout: cancel,
    setInterval: schedule, clearInterval: cancel,
    requestAnimationFrame: schedule, cancelAnimationFrame: cancel,
  });
  t.after(() => {
    cleanup?.();
    delete globalThis.window;
    delete globalThis.WebSocket;
    delete globalThis.document;
  });
  return {
    sockets, timers,
    fire(delay) {
      const pair = [...timers].find(([, job]) => job.delay === delay);
      assert.ok(pair, 'missing timer ' + delay);
      timers.delete(pair[0]);
      pair[1].fn();
    },
  };
}

function connect(queue = []) {
  const frames = [];
  const socket = openChatConnection({
    sessionId: "A", url: () => "ws://test/A", queue,
    onFrame: (data, reconnect) => frames.push([data.type, reconnect]),
    onConnection() {}, refreshChats: async () => {}, reload() {},
  });
  return { frames, socket };
}

test("a failed send retries the unsent suffix without replaying or crossing chats", (t) => {
  const { sockets, timers, fire } = host(t);
  const queue = ["one", "two", "three"].map((payload) => ({ sessionId: "A", payload }));
  queue.splice(1, 0, { sessionId: "B", payload: "other" });
  const { socket, frames } = connect(queue);
  const first = sockets[0];
  first.send = (msg) => {
    if (msg === "two") throw Error("offline");
    first.sent.push(msg);
  };
  first.open();
  assert.deepEqual(first.sent, ["one"]);
  fire(250);
  sockets[1].open();
  assert.deepEqual(sockets[1].sent, ["two", "three"]);
  assert.deepEqual(queue, [{ sessionId: "B", payload: "other" }]);
  first.frame({ type: "done" });
  sockets[1].frame({ type: "run_state" });
  sockets[1].frame({ type: "run_state" });
  assert.deepEqual(frames, [["run_state", true], ["run_state", false]]);
  socket.close();
  assert.equal(timers.size, 0);
});

test("stuck connections and missed heartbeats recover, visibility is reported", (t) => {
  const { sockets, timers, fire } = host(t);
  const { socket } = connect();
  fire(7000);
  fire(250);
  sockets[1].open();
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(JSON.parse(sockets[1].sent[0]), { type: "visibility", visible: false });
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  socket.wake();
  assert.deepEqual(sockets[1].sent.slice(1).map((v) => JSON.parse(v).type), ["visibility", "ping", "sync"]);
  fire(1500);
  fire(250);
  assert.equal(sockets.length, 3);
  socket.close();
  assert.equal(timers.size, 0);
});

function streamFixture(t) {
  const clock = host(t, () => stream.close());
  const state = { Messages: [], Chats: [], PendingRequests: [], SessionWakeups: [] };
  const opts = {
    activeChatId: "A", streamModel: { current: "test" }, liveRevision: { current: 0 },
    streamingMsgIdRef: { current: null }, cancelledRunIdRef: { current: null },
    inboxPollRef: { current() {} }, refreshChats: async () => {}, getServerNowMs: Date.now,
    loadChatMessages: async () => { state.refresh = true; },
  };
  for (const name of ["Messages", "Chats", "Activity", "ActiveSession", "PendingRequests", "SessionWakeups",
    "ActiveLiveStatus", "ActiveLiveMood", "ActiveToolStream", "Compression"]) {
    opts["set" + name] = (value) => {
      state[name] = typeof value === "function" ? value(state[name]) : value;
    };
  }
  const stream = createChatStream(opts);
  return { ...clock, state, ...stream };
}

test("late text, tool or final frames from an older turn cannot take over the current reply", (t) => {
  const { state, onFrame, fire } = streamFixture(t);
  onFrame({ type: "turn_start", runId: "new" });
  onFrame({ type: "delta", runId: "new", text: "Hello" });
  onFrame({ type: "delta", runId: "old", text: "wrong" });
  onFrame({ type: "tool_start", runId: "old", toolCallId: "t" });
  onFrame({ type: "done", runId: "old" });
  assert.equal(state.Activity, "writing");
  onFrame({ type: "done", runId: "new" });
  assert.equal(state.Messages[0].content, "Hello");
  assert.deepEqual(state.Messages[0].toolCalls, []);
  assert.equal(state.Messages[0].streaming, false);
  fire(350);
  assert.equal(state.refresh, true);
});

test("tool progress, status, approval cards and wakeups survive the stream split", (t) => {
  const { state, onFrame } = streamFixture(t);
  onFrame({ type: "turn_start", runId: "r" });
  onFrame({ type: "thought", text: "looking" });
  onFrame({ type: "tool_start", toolCallId: "t", title: "Read file" });
  onFrame({ type: "tool_update", toolCallId: "t", status: "completed", rawOutput: "ok" });
  onFrame({ type: "status_update", status: "Reading", mood: "search" });
  assert.equal(state.ActiveLiveStatus, "Reading");
  assert.equal(state.ActiveLiveMood, "search");
  assert.equal(state.Messages[0].reasoning, "looking");
  assert.equal(state.Messages[0].toolCalls[0].output, "ok");
  onFrame({ type: "server_request", request: { id: "req" } });
  onFrame({ type: "server_request", request: { id: "req" } });
  assert.equal(state.PendingRequests.length, 1);
  onFrame({ type: "server_request_cancel", id: "req" });
  assert.equal(state.PendingRequests.length, 0);
  onFrame({ type: "wakeups_updated", sessionId: "A", wakeups: [{ id: "a" }] });
  onFrame({ type: "wakeups_updated", sessionId: "B", wakeups: [] });
  assert.equal(state.SessionWakeups[0].id, "a");
});

test("history arriving after a live snapshot cannot rewind the latest words", (t) => {
  const { state, onFrame, flush } = streamFixture(t);
  const run = { sessionId: "A", runId: "r", running: true, startedAt: 123, content: "Hello",
    activity: "writing", userMessage: { id: "q", content: "hi", timestamp: 123 } };
  onFrame({ type: "run_state", ...run });
  onFrame({ type: "delta", runId: "r", text: " world" });
  flush();
  const history = [{ id: "previous", role: "assistant", content: "earlier", timestamp: 10 }];
  const result = mergeLiveHistory(history, state.Messages, "r", run, "test");
  assert.deepEqual(result.map((m) => m.content), ["earlier", "hi", "Hello world"]);
  onFrame({ type: "cancelled", runId: "r" });
  onFrame({ type: "delta", runId: "r", text: "late" });
  flush();
  assert.equal(state.Activity, "idle");
  assert.equal(state.Messages.at(-1).content, "Hello world");
  assert.equal(state.Messages.at(-1).interrupted, true);
});

test("steering acknowledges queueing, not consumption, even as a reply ends", (t) => {
  const { state, onFrame } = streamFixture(t);
  onFrame({ type: "turn_start", runId: "r" });
  state.Messages.unshift({ id: "temp", role: "user", steered: true, displayKind: "steer_pending", content: "shorter" });
  onFrame({ type: "steer_ack", runId: "r", steer: { id: "s", text: "shorter", timestamp: 10 } });
  assert.equal(state.Messages[0].displayKind, "steer_queued");
  onFrame({ type: "done", runId: "r" });
  assert.equal(state.Messages[0].displayKind, "steer_unconfirmed");
  assert.equal(state.Messages.length, 1);
});

test("a stopped stream stays stopped during reconnect and retains the partial answer", (t) => {
  const { state, onFrame } = streamFixture(t);
  onFrame({ type: "turn_start", runId: "r" });
  onFrame({ type: "status_update", status: "Thinking" });
  onFrame({ type: "delta", text: "unfinished" });
  onFrame({ type: "cancelled", runId: "r" });
  onFrame({ type: "run_state", running: true, runId: "r", activity: "thinking" });
  assert.equal(state.Activity, "idle");
  assert.equal(state.ActiveLiveStatus, null);
  assert.equal(state.Messages.at(-1).content, "unfinished");
  assert.equal(state.Messages.at(-1).turnStatus.label, "Interrupted");
});
