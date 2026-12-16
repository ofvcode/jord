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
  <a href="./docs/screenshots/iphone-midnight.png"><img width="22%" src="./docs/screenshots/iphone-midnight.png" alt="Native iPhone simulator with five-hour and weekly allowance, context and reasoning." /></a>
  &nbsp;
  <a href="https://ofvcode.github.io/jord/?chat=example0"><img width="75%" src="./docs/screenshots/desktop-midnight.png" alt="Open the interactive Jord demo. The Windows app’s shared web UI in Midnight Black with the timeline, follow-ups, work log and model controls." /></a>
</p>

<p align="center">
  <strong><a href="https://ofvcode.github.io/jord/?chat=example0">Try Jord in your browser ↗︎</a></strong><br>
  Switch models, check usage, or send a message.<br>
  <sub>Sample data and scripted replies. No sign-in or Hermes setup required.</sub>
</p>

<details>
<summary>Preview a chat here</summary>

**Tool activity**

<img width="528" src="./docs/screenshots/log.png" alt="Jord read playlist.txt and ran node duration.js." />

<details>
<summary>View tool results</summary>

| Tool call | Result |
| --- | --- |
| Read `playlist.txt` | Streetlights, Lift-off, Low Orbit |
| Run `node duration.js` | 60 minutes |

</details>

**Text reply**

<img width="528" src="./docs/screenshots/sign-on.png" alt="You’re listening to Low Orbit. The city’s asleep, the coffee’s gone cold, and the next track is yours." />

**Code block**

<img width="528" src="./docs/screenshots/player.png" alt="Jord shows an HTML audio player with playback controls." />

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

### Contributing

Bug reports, ideas, and pull requests are welcome. [Open an issue](https://github.com/ofvcode/jord/issues/new) or fork Jord and send a pull request with a short description of what changed and how you tested it.

### License

Jord’s original code is free to use, copy, modify, and share for any purpose, including commercial use, under the [BSD Zero Clause License (0BSD)](./LICENSE). No attribution is required.

Third-party code and assets keep their own licenses. See the notices for the [web app](./web/public/licenses/), [iOS file icons](./ios/Resources/FileIcons/NOTICES.txt), and [iOS Markdown renderer](./ios/Resources/Markdown/).
