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

All paired devices share one owner’s Jord conversations and can ask that Hermes to use its tools. Treat access like access to your agent. Jord offers **Allow once** or **Deny** when Hermes asks. Unanswered requests expire after 90 seconds or when the last chat viewer disconnects. Hermes controls which actions require approval.

Device sessions last 90 days. The browser uses an HTTP-only, same-site cookie. iOS uses Keychain. Disconnect removes the session when the bridge is reachable. Revoke a lost or offline device from the host. Revocation closes its streams but may leave an already submitted task running.

The bridge stores Jord chat history, device credential hashes and temporary uploads under `~/.local/share/jord` by default. Protect that directory and its backups. Images are limited to 8 MB each and UTF-8 text files to 256 KB, with four attachments per message. Pending uploads expire after 30 minutes. Hermes and the chosen model provider receive the submitted content. The history list covers chats created through this bridge.
