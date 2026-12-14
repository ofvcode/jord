<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/jord-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/jord-light.svg" />
  <img width="100%" src="./docs/jord-dark.svg" alt="Jord at his desk. Chat with your own Hermes on Windows, iPhone, iPad or the web. Start with the prompt below." />
</picture>

[**demo(1) ↗**](https://ofvcode.github.io/jord/?chat=example0)&emsp; [**install(1) ↗**](./INSTALL.md)&emsp; [**windows(1) ↗**](./docs/clients.md#windows)&emsp; [**ios(1) ↗**](./docs/clients.md#iphone-and-ipad)&emsp; [**pair(1) ↗**](./docs/pairing.md)

### Give this to your agent

```text
Set up https://github.com/ofvcode/jord on the machine running my Hermes.
Follow INSTALL.md. Start with the web app, keep it private, and walk me
through pairing my first device.
```

### Midnight Black

<p align="center">
  <a href="./docs/screenshots/iphone-midnight.png"><img width="22%" src="./docs/screenshots/iphone-midnight.png" alt="Native iPhone chat with five-hour and weekly allowance, context and reasoning." /></a>
  &nbsp;
  <a href="https://ofvcode.github.io/jord/?chat=example0"><img width="75%" src="./docs/screenshots/desktop-midnight.png" alt="Open the interactive Jord demo. Desktop Bot Chat in Midnight Black with the timeline, follow-ups, work log and model controls." /></a>
</p>

<p align="center"><sub>Native iPhone simulator · Windows app’s shared web UI · Fictional chats, models and usage</sub></p>

### [Try Jord ↗](https://ofvcode.github.io/jord/?chat=example0)

We’re putting together a late-night radio station called **Low Orbit**. Pick a line below to see what happens here, or open the demo to type your own. The demo uses scripted replies in your browser. No account or Hermes connection needed.

<details>
<summary>Worked for 17s · 2 tool calls</summary>

<img width="528" src="./docs/screenshots/log.png" alt="Jord read playlist.txt and ran node duration.js." />

<details>
<summary><code>playlist.txt</code></summary>

| Start | Track | Duration |
| --- | --- | --- |
| 00:00 | Streetlights | 20 min |
| 20:00 | Lift-off | 20 min |
| 40:00 | Low Orbit | 20 min |

</details>
<details>
<summary><code>node duration.js</code></summary>

```console
60 minutes
```

</details>
</details>

<details>
<summary>Write a sign-on line</summary>

<img width="528" src="./docs/screenshots/sign-on.png" alt="You’re listening to Low Orbit. The city’s asleep, the coffee’s gone cold, and the next track is yours." />

[Try a different station ID ↗](https://ofvcode.github.io/jord/?chat=example8)

</details>

<details>
<summary>Show me the player code</summary>

<img width="528" src="./docs/screenshots/player.png" alt="Jord shows a native HTML audio player using low-orbit.mp3." />

[Open the radio player chat ↗](https://ofvcode.github.io/jord/?chat=example13)

</details>

### Connect your own [Hermes](https://github.com/NousResearch/hermes-agent)

Keep the bridge private. **A paired device can use your files, terminal and bot desktop.** Only pair your own devices.

<details>
<summary>Doing it yourself?</summary>

On the Linux machine where you already use Hermes, with Node 22+, Python 3.11+ and a [local Hermes checkout](./INSTALL.md#1-check-the-host), run

```sh
git clone https://github.com/ofvcode/jord.git
cd jord
./jord install
./jord serve
```

Open [the web app](http://127.0.0.1:8788) on that machine. In another terminal, run `./jord pair` from the checkout and enter the code in Jord. For another device, use [private HTTPS](./docs/pairing.md).

</details>
