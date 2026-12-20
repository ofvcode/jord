// Exercise the actual composer callbacks in a batched React update. Presentation
// components are stubs so this runs in Node without a browser or Hermes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React, { act, createElement as h } from "react";
import { create } from "react-test-renderer";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/chat/ChatComposerBar.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});
const ui = new Proxy({
  ChatComposer: "composer", ChatSendButton: "send", extensions: {},
  useToast: () => () => {}, useChatDictation: () => ({}), filterSlashCommands: () => [],
  loadSlashCommands: async () => [], fetchUsageProviders: async () => [],
  friendlyModelName: x => x, formatTokens: String, REASONING_SHORT: {}, REASONING_FULL: {},
}, { get: (target, name) => name in target ? target[name] : "stub" });
const component = {};
new Function("require", "exports", outputText)(
  name => name === "react" || name === "react/jsx-runtime" ? require(name) : ui,
  component,
);

for (const method of ["Enter", "arrow"]) {
  for (const fresh of [true, false]) {
    test(`${method} clears only the submitted draft in a ${fresh ? "new" : "populated"} chat`, async t => {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      globalThis.window = new EventTarget();
      const sent = [];
      const id = method + fresh;
      let select, root;
      function Conversation() {
        const [landing, setLanding] = React.useState(fresh);
        const [session, setSession] = React.useState(id);
        select = setSession;
        // First send replaces LandingView with ChatLayout in the same event.
        return h(landing ? "landing" : "timeline", { key: session }, h(component.ChatComposerBar, {
          session: { id: session }, models: [], defaultModel: "model", defaultReasoningOptions: [],
          isDesktop: true, showLanding: landing, streaming: false, wakeups: [], apiRef: React.useRef(null),
          onSend(text) { sent.push(text); setLanding(false); },
        }));
      }
      t.after(async () => {
        await act(async () => root?.unmount());
        delete globalThis.window;
        delete globalThis.IS_REACT_ACT_ENVIRONMENT;
      });
      await act(async () => { root = create(h(Conversation)); });
      const composer = () => root.root.findByType("composer").props;
      await act(async () => composer().onChange("hello"));
      assert.equal(composer().sendButton.props.isDisabled, false);
      await act(async () => {
        const c = composer();
        if (method === "Enter") {
          c.onSubmit(c.value);
          c.onChange("");
        } else c.sendButton.props.onSend();
      });
      assert.deepEqual(sent, ["hello"]);
      assert.equal(composer().value, "");
      assert.equal(composer().sendButton.props.isDisabled, true);
      await act(async () => select(id + "other"));
      await act(async () => composer().onChange("unsent"));
      await act(async () => select(id));
      assert.equal(composer().value, "");
      await act(async () => select(id + "other"));
      assert.equal(composer().value, "unsent");
    });
  }
}
