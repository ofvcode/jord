// From web/ run npm exec --yes --package=node@22.22.1 -- node --experimental-strip-types --test tests/chatSelection.test.mjs
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { initialChatId, rememberChat } from "../src/chatSelection.ts";

const regular = { id: "latest", botId: "jord" };
const older = { id: "older", botId: "jord" };
const jord = { id: "owner", botId: "jord", isBotChat: true };
const bot = { id: "audit", botId: "auditor", isBotChat: true };
const list = { chats: [regular, older, jord, bot], mainSessionId: jord.id };
function storage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
  };
}

beforeEach(() => {
  globalThis.window = {
    location: new URL("https://jord.test/"),
    history: {
      replaceState(_, __, url) {
        window.location = url;
      },
    },
    sessionStorage: storage(),
    localStorage: storage(),
  };
});

test("Bot Chat follows the same bot across reset, even with the archived session listed", () => {
  rememberChat("bridge", true, bot);
  const chats = [
    regular,
    { ...bot, isBotChat: false },
    jord,
    { ...bot, id: "reset" },
  ];
  window.sessionStorage = storage();
  assert.equal(initialChatId("bridge", true, { ...list, chats }), "reset");
  assert.equal(initialChatId("other", true, list), regular.id);
});

test("a regular session stays selected until removed, without affecting other tabs", () => {
  rememberChat("bridge", false, older);
  assert.equal(initialChatId("bridge", false, list), older.id);
  assert.equal(
    initialChatId("bridge", false, { ...list, chats: [regular, jord] }),
    regular.id,
  );
  window.sessionStorage = storage();
  assert.equal(initialChatId("bridge", false, list), regular.id);
});

test("explicit chat and follow-up links take precedence over saved selection", () => {
  rememberChat("bridge", true, bot);
  window.location.search = "?chat=older&keep=1";
  assert.equal(initialChatId("bridge", true, list), older.id);
  assert.equal(window.location.search, "?keep=1");
  window.location.search = "?attention=test&chat=older";
  assert.equal(initialChatId("bridge", true, list), jord.id);
  assert.equal(window.location.search, "?attention=test");
});

test("storage failures do not block loading", () => {
  Object.defineProperty(window, "localStorage", {
    get() {
      throw Error("blocked");
    },
  });
  rememberChat("bridge", true, jord);
  assert.equal(initialChatId("bridge", true, list), regular.id);
  assert.equal(
    initialChatId("bridge", true, { chats: [], mainSessionId: null }),
    null,
  );
});
