# Install Jord for one person

Read this before changing anything. Work on the **Linux machine that runs the owner’s Hermes**. The browser is the quickest way to confirm setup. The [native apps](docs/clients.md) use the same bridge.

## 1. Check the host

- Work as the intended user, without root. Check for `hermes`, Git, Bash, Node 22+, npm and Python 3.11+ and either uv or venv with pip. Use `hermes acp --check` if available. Hermes needs a working provider and ACP.
- Jord imports modules from the local Hermes checkout. It looks in `~/.hermes/hermes-agent` and uses its selected Python environment. If installed elsewhere, set `JORD_HERMES_ROOT` to the checkout and `JORD_HERMES_PYTHON` to its virtual environment’s `bin/python` before installing and serving.
- Confirm the intended Hermes profile. Jord inherits the environment of the process that runs it. Set `JORD_HERMES` to the absolute path of a different Hermes executable if needed. Use a separate `JORD_DATA` directory per profile and keep it consistent for every Jord command. Never point it at the Hermes home.
- Check whether Jord is already running or port 8788 is occupied. Leave existing services and checkouts alone. Use a different free loopback port with `./jord serve --port PORT` if necessary.
- If Hermes needs setup, help the owner configure it directly. Keep provider keys, pairing codes, cookies and device tokens out of chat, logs and repository files. Leave the owner’s approval settings intact.

## 2. Install in a fresh directory

```sh
git clone https://github.com/ofvcode/jord.git
cd jord
./jord install
```

For an existing checkout, check its origin and local changes first. The installer builds the web client, installs the bridge into a project-local virtual environment and runs tests with a simulated agent. It leaves Hermes and system services alone.

## 3. Start the bridge

```sh
./jord serve
```

Check that the web page loads at `http://127.0.0.1:8788/` and an unpaired request to `/api/chats` returns HTTP 401. Use a persistent user session or the owner’s usual process manager if they want it to stay running. Keep the same working directory, PATH and profile environment. A foreground process ends when its terminal closes.

For a remote host, an SSH local forward to the same loopback address and port works for a desktop browser. For phones or a permanent private address, follow [pairing](docs/pairing.md). Ask before making network changes. Keep the listener on loopback and avoid public tunnels or shared hosting.

## 4. Hand off pairing

Have the owner run `./jord pair` in a second terminal in the same checkout. They enter that code directly in the app. Each additional device needs a fresh code.

Ask the owner to start a new chat, send a short message and reopen it. This uses their configured provider. Explain how to stop the service, list devices and revoke one. Report the address, install directory and checks that actually passed. Leave the [Windows and iOS builds](docs/clients.md) for owners who want them.

## Optional features

- Start with `./jord serve --workspace /absolute/path` to change the working directory for new chats. The default is the workspace under `JORD_DATA`. This directory is **not a sandbox**. Paired devices can use the terminal and files with the bridge account’s permissions.
- The inbox starts in Ask mode. Keep Auto off unless the owner chooses it. Set `JORD_ACCEPT_HOOKS=1` only if they want new bot chats to accept their local hooks.
- Run `./jord followups` in a separate process for the follow-up worker. It ships without personal sources. Independent review requires a local Antigravity profile and matching `JORD_REVIEW_PROVIDER` and `JORD_REVIEW_MODEL`.
- Live Screen needs Hermes bot-desktop. Memory uses the owner’s Hindsight service (`JORD_HINDSIGHT_URL`). Grok bots require a separately installed Grok helper under the Hermes home’s `mcp` directory. These services and accounts are optional.
- For web push set `JORD_VAPID_SUBJECT` to the owner’s contact URI. To opt in to model-generated labels, set `JORD_NARRATOR_ENHANCED=1` and use the owner’s `JORD_NARRATOR_OPENROUTER_KEY` or `JORD_NARRATOR_NANOGPT_KEY`. By default labels use local activity only.

## Updates and recovery

Upgrades from the chat-only bridge require fresh pairing because the restored clients have wider access. Stop the bridge, back up both the Hermes home and Jord state directory privately, review the update, fast-forward a clean checkout and repeat `./jord install`. Restart with the same settings. To uninstall, stop the bridge and remove its service registration if one was created. Keep the state directory until the owner decides what to do with the history. Copies saved by Hermes have their own retention settings.
