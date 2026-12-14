// In-memory transports for the Pages build only. Never fall through to the network.
import "./preview.css";
const names = [
  "Jord",
  "A synth in 20 lines",
  "Album art palette",
  "Field recorder tips",
  "Moon phase widget",
  "Design a dial",
  "Tiny weather app",
  "Late night jazz",
  "Station ID ideas",
  "Audio visualizer",
  "Launch checklist",
  "Star map in SVG",
  "Static site notes",
  "Radio player",
  "Minimal podcast feed",
  "Keyframes",
  "Interactive map",
  "Streaming basics",
  "Dark mode contrast",
  "Mixtape cues",
  "Offline player",
  "Tuning the filter",
];
const model = "openai-codex:gpt-6.3-astra";
const now = Math.floor(Date.now() / 1000);
const chats = names.map((title, i) => ({
  title,
  id: "example" + i,
  model,
  modelsUsed: [i % 3 === 1 ? "anthropic:claude-sonnet-4" : model],
  source: i % 3 ? "cli" : "jord",
  lastActivityAt: now - (i < 3 ? i * 600 : i < 7 ? 86400 : 172800),
  messageCount: 64,
  reasoningEffort: "high",
  reasoningOptions: ["low", "medium", "high"],
  botId: "jord",
  isMain: i === 0,
  isBotChat: i === 0,
  usedTokens: 34000,
  contextWindow: 200000,
}));
const bots = [
  {
    id: "jord",
    role: "Assistant",
    name: "Jord",
    status: "online",
    engine: "hermes",
    handle: "hermes",
    color: "#3B82F6",
    sessionId: "example0",
  },
];
const limits = {
  slug: "openai-codex",
  name: "OpenAI / Codex",
  isCurrent: true,
  logoKey: "openai",
  quotaSource: "live",
  status: "ready",
  authenticated: true,
  configured: true,
  windows: [
    { label: "5-hour", usedPercent: 16, remainingPercent: 84 },
    { label: "Weekly", usedPercent: 38, remainingPercent: 62 },
  ],
  usage: {},
  details: [],
};
const ideas = [
  "Try two slightly detuned sine waves and a short attack. Fade the second oscillator in as the first one decays.",
  "Use ink black, a warm ivory for the type, and a single amber dot for the transmitter.",
  "Capture thirty seconds of room tone before you move the mic. It makes cutting between takes easier.",
  "Place a dark circle over a bright disk. Slide the mask horizontally to change the illuminated fraction.",
  "Put a notch on the knob, keep the tick marks fixed and snap gently at each station.",
  "Give the temperature the biggest type. Put the next hour of rain in a narrow strip just below it.",
  "Start with brushed drums and a muted trumpet. Save the piano solo for the last train home.",
  "A train in the distance, a double chime, then a quiet voice saying **Low Orbit**.",
  "Use sixteen bands with a slow decay. Keep the tallest bars just below the station title.",
  "Check the stream on a phone, record a backup loop and schedule the first station ID.",
  "Draw the stars as circles in one SVG group. A second group can hold the constellation lines.",
  "Keep the playlist in a small JSON file and render it at build time.",
  "Start with play, volume and the current track. A live stream has no need for a seek bar.",
  "One audio enclosure per episode, plus the running time and a stable ID.",
  "Try three beats. Fade in, hold the wordmark, then dim everything except the signal light.",
  "Pin each transmitter to its city. Show the local time when someone selects a pin.",
  "Encode the mix once and let a streaming server distribute it to listeners.",
  "Keep the timestamp muted and the title bright. Check the quietest text at low screen brightness.",
  "Leave two beats between sides. The tiny silence makes the change of pace audible.",
  "Cache the last complete show and offer to resume where the listener stopped.",
  "Start near 800 Hz and slowly open the cutoff as the drums come in.",
];
const messages = ideas.flatMap((idea, i) => [
  i === 7
    ? "How should our station ID sound?"
    : i === 12
      ? "What controls should go on the radio player?"
      : "Help me get started with " + names[i + 1].toLowerCase() + ".",
  idea,
]);
messages.push(
  "I’m building a tiny radio station for people who code at night. Any names?",
  "**After Hours FM** is my pick. A few more depending on the mood:\n\n- **Low Orbit** for ambient synths\n- **Loopback** for lo-fi beats\n- **Night Shift** for late-night jazz",
  "Low Orbit. Give me a sign-on line.",
  "You’re listening to **Low Orbit**. The city’s asleep, the coffee’s gone cold, and the next track is yours.",
  "What should the first hour of Low Orbit sound like?",
  "I’d start with **a city winding down**, then let it drift into space. Keep the transitions quiet enough that nobody has to reach for the volume.\n\n**00:00 · Streetlights**  \nOpen with warm keys, a slow drum loop and a little rain against the window.\n\n**20:00 · Lift-off**  \nBring in a pulsing bass line. Let the last train out of the station set the tempo.\n\n**40:00 · Low Orbit**  \nFade the drums out. Leave the synths hanging for a few seconds before the station ID.",
);

const tools = [
  {
    id: "a",
    name: "read_file",
    title: "Read the track list",
    status: "completed",
    args: { path: "playlist.txt" },
    result: "Streetlights, Lift-off, Low Orbit",
  },
  {
    id: "b",
    name: "terminal",
    title: "Check the running time",
    status: "completed",
    args: { command: "node duration.js" },
    result: "60 minutes",
  },
];
const historyById = new Map(
  chats.map((chat, i) => {
    const lines = i ? messages.slice(2 * i - 2, 2 * i) : messages;
    const history = lines.map((content, n) => ({
      id: chat.id + "-" + n,
      role: n % 2 ? "assistant" : "user",
      content,
      timestamp: chat.lastActivityAt - (lines.length - n - 1) * 17,
      model: n % 2 ? chat.modelsUsed[0] : undefined,
      toolCalls: n === lines.length - 1 && !i ? tools : undefined,
    }));
    chat.messageCount = history.length;
    return [chat.id, history];
  }),
);
const main = chats[0];
const reasoningOptions = main.reasoningOptions;
const models = [
  { id: model, name: "GPT-6.3 Astra" },
  { id: "anthropic:claude-sonnet-4", name: "Claude Sonnet 4" },
];
const summary = {
  totalTokens: 34000,
  inputTokens: 27000,
  outputTokens: 7000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 1400,
  cacheHitRate: 0,
  apiCalls: 26,
  sessions: chats.length,
  estimatedCostUsd: 0,
  configuredProviders: 1,
  liveQuotaProviders: 1,
  limitedProviders: 0,
};
limits.usage = {
  ...summary,
  calls: summary.apiCalls,
  lastSeen: now,
  topModels: [{ ...summary, model, calls: summary.apiCalls }],
};
const daily = [3000, 2000, 4000, 6000, 5000, 4000, 10000].map(
  (totalTokens, i) => ({
    date: new Date((now - (6 - i) * 86400) * 1000).toISOString().slice(0, 10),
    totalTokens,
    calls: [2, 2, 4, 4, 4, 3, 7][i],
    byProvider: { [limits.slug]: totalTokens },
  }),
);
limits.modelCount = models.length;
let approvalsToInbox = true;
const items = [
  {
    id: "demo",
    status: "open",
    title: "Record station ID",
    scope: "Low Orbit",
    origin: "Bot Chat",
    observed: now,
    evidence: "The first hour ends with the station ID.",
    condition: "Record a short voice take.",
    ack: 0,
    minutes: 10,
    body: "Record the station ID",
    kind: "task",
    revision: 1,
  },
];
const json = (data) => Response.json(data);
const unavailable = () =>
  Response.json(
    { detail: "This action needs your own bridge." },
    { status: 403 },
  );

window.fetch = async (input, init = {}) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
    return unavailable();
  const path = url.pathname.slice(5);
  const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
  const session = chats.find(
    (c) => c.id === (body.sessionId || path.split("/")[1]),
  );
  if (
    (path === "chats" && init.method === "POST") ||
    (path.endsWith("/fork") && session)
  ) {
    const chat = {
      ...(session || main),
      id: crypto.randomUUID(),
      isMain: false,
      isBotChat: false,
      title: body.title || "New chat",
      messageCount: 0,
      lastActivityAt: Date.now() / 1000,
    };
    chats.unshift(chat);
    historyById.set(chat.id, session ? [...historyById.get(session.id)] : []);
    return json(chat);
  }
  if (session && path.startsWith("chats/")) {
    if (path.endsWith("/messages"))
      return json({ session, messages: historyById.get(session.id) });
    if (init.method === "DELETE" && session !== main)
      chats.splice(chats.indexOf(session), 1);
    if (body.title) session.title = body.title;
    return json({ ok: true, id: session.id });
  }
  switch (path) {
    case "device":
      return json({ device: "demo" });
    case "bots/jord/open":
      return json(main);
    case "bots":
      return json({ bots });
    case "attention":
      if (init.method === "POST") {
        const item = items.find((i) => i.id === body.id);
        if (!item) return unavailable();
        switch (body.op) {
          case "done":
          case "dropped":
            item.status = body.op;
            break;
          case "reopen":
            item.status = "open";
            break;
          case "forget":
            items.splice(items.indexOf(item), 1);
            break;
          case "ack":
            item.ack = Date.now() / 1000;
            break;
          case "snooze":
            item.snooze = body.due;
            break;
          default:
            return unavailable();
        }
        item.revision++;
      }
      return json({
        items,
        sources: [],
        judgments: [],
        audit: [],
        mode: "cards",
        since: now,
        now,
      });
    case "usage":
      return json({
        providers: [limits],
        defaultModel: model,
        defaultProvider: "openai-codex",
        summary,
        daily,
        models: [
          {
            ...limits.usage,
            model,
            provider: limits.slug,
            providerName: limits.name,
          },
        ],
        fetchedAt: now,
        rangeDays: 7,
      });
    case "chats":
      return json({ chats, folders: [], mainSessionId: main.id });
    case "health":
      return json({
        ok: true,
        name: "Jord",
        defaultModel: model,
        mainSessionId: main.id,
      });
    case "models":
      return json({
        defaultModel: model,
        models,
        reasoningOptions,
        defaultReasoningEffort: "high",
      });
    case "models/select":
      if (session) session.model = body.modelId;
      return json({ ok: true, modelId: body.modelId, reasoningOptions });
    case "reasoning/select":
      if (session) session.reasoningEffort = body.effort;
      return json({ ok: true, effort: body.effort, reasoningOptions });
    case "inbox/settings":
      approvalsToInbox = body.approvalsToInbox;
      return json({ approvalsToInbox });
    case "inbox":
      return json({ items: [], approvalsToInbox, now });
    default:
      return init.method && init.method !== "GET"
        ? unavailable()
        : json({
            bots: [],
            routines: [],
            items: [],
            windows: [],
            wakeups: [],
            commands: [],
            files: [],
            memories: [],
          });
  }
};

function reply(text) {
  if (/sign|intro|tagline/i.test(text)) return messages.at(-3);
  if (/name|idea/i.test(text)) return messages.at(-5);
  if (/hour|plan|playlist/i.test(text)) return messages.at(-1);
  if (/art|color|cover/i.test(text)) return ideas[1];
  if (/track|jazz|music/i.test(text)) return ideas[6];
  if (/code|player/i.test(text))
    return 'A tiny player for **Low Orbit**.\n\n```html\n<audio controls src="low-orbit.mp3"></audio>\n```';
  return "You’re in the **Low Orbit** demo. Try “name the station”, “write a sign-on line”, “plan the first hour”, or “show me the player code”. Replies are scripted and stay in this tab.";
}
window.EventSource = undefined;
window.WebSocket = class DemoSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  constructor(url) {
    this.id = new URL(url).pathname.split("/").at(-1);
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      if (!historyById.has(this.id)) return this.close();
      this.readyState = 1;
      this.onopen?.();
      this.emit({ type: "run_state", running: false });
    });
  }
  emit(data) {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(data) });
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  send(payload) {
    const { type, text } = JSON.parse(payload);
    if (type === "ping") return this.emit({ type: "pong" });
    if (type === "cancel") {
      this.current = null;
      return this.emit({ type: "cancelled" });
    }
    if (type !== "prompt") return;
    const chat = chats.find((c) => c.id === this.id);
    const history = historyById.get(this.id);
    const runId = crypto.randomUUID();
    this.current = runId;
    const timestamp = Date.now() / 1000;
    history.push({
      id: crypto.randomUUID(),
      role: "user",
      content: text,
      timestamp,
    });
    const content = reply(text);
    const parts = content.match(/\S+\s*/g);
    this.emit({ type: "turn_start", runId, model: chat.model, timestamp });
    const next = () => {
      if (this.current !== runId) return;
      if (parts.length) {
        this.emit({ type: "delta", runId, text: parts.shift() });
        setTimeout(next, 32);
      } else {
        chat.lastActivityAt = Date.now() / 1000;
        chat.messageCount = history.length + 1;
        history.push({
          id: runId,
          role: "assistant",
          model: chat.model,
          content,
          timestamp: chat.lastActivityAt,
        });
        this.emit({
          type: "done",
          runId,
          model: chat.model,
          timestamp: chat.lastActivityAt,
        });
      }
    };
    setTimeout(next, 250);
  }
};
