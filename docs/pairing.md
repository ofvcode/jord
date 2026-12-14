# Pair a device

Run `./jord pair` on the bridge host. Enter the code only on your own bridge. It works once, expires after five minutes and stops working after eight failed attempts. A new code replaces the previous one.

| Command | Purpose |
| --- | --- |
| `./jord devices` | List device IDs, client types and UTC expiration times |
| `./jord revoke DEVICE_ID` | Sign out that device, including open chat connections |
| `./jord pair` | Create a fresh code after expiry or revocation |

## Private HTTPS

For an iPhone, iPad or a second computer, put a private HTTPS proxy on the **same machine** as the bridge. Restrict its network policy to your devices. Use a dedicated hostname with no other apps sharing its cookies. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) is one option. Keep public sharing off.

Forward the whole site to `http://127.0.0.1:8788`, preserving the original Host and Origin headers and WebSocket upgrades. Start the bridge with the exact external origin, including any nonstandard port. The example below uses a placeholder.

```sh
./jord serve --origin https://your-bridge.example
```

Open that same address and pair. A 403 often means the proxy changed the host or the browser used a different origin. A 401 means the device needs pairing. By default the local address is exactly `http://127.0.0.1:8788`. Avoid using localhost as an alias.

## What a paired device can do

**Only pair devices you trust with the host account.** Each one can read the selected Hermes profile’s history, send messages, browse files, run terminal commands and control the bot desktop when available. All paired devices share one owner. Ask mode routes tool approvals to the inbox by default. Auto is optional. These modes do not limit direct terminal access.

Sessions last 90 days. Web and Windows use an HTTP-only, same-site cookie. iOS keeps its credential in Keychain. Use Disconnect while online or revoke a device from the host. Revocation closes live chat sockets. Already submitted work may keep running.

Jord stores device credential hashes, local metadata and the default workspace under `~/.local/share/jord` (override with `JORD_DATA`). Hermes history, uploads, settings and wakeups live under `HERMES_HOME` (normally `~/.hermes`). Protect both directories and their backups. Messages and attachments go to your Hermes and its configured providers.
