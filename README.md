<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/jord-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/jord-light.svg" />
  <img width="100%" src="./docs/jord-dark.svg" alt="Jord at his desk. Chat with your own Hermes on Windows, iPhone, iPad or the web. Start with the prompt below." />
</picture>

[**install(1) ↗**](./INSTALL.md)&emsp; [**windows(1) ↗**](./docs/clients.md#windows)&emsp; [**ios(1) ↗**](./docs/clients.md#iphone-and-ipad)&emsp; [**pair(1) ↗**](./docs/pairing.md)

### Give this to your agent

```text
Set up https://github.com/ofvcode/jord on the machine running my Hermes.
Follow INSTALL.md. Start with the web app, keep it private, and walk me
through pairing my first device.
```

Jord is a chat app for [Hermes](https://github.com/NousResearch/hermes-agent). You run the bridge alongside Hermes. Your phone and laptop pick up the same conversations, even halfway through a reply.

<details>
<summary>Doing it yourself?</summary>

On the Linux machine where you already use Hermes, with Node 22+ and Python 3.11+ or uv installed, run

```sh
git clone https://github.com/ofvcode/jord.git
cd jord
./jord install
./jord serve
```

Open [the web app](http://127.0.0.1:8788) on that machine. In another terminal, run `./jord pair` from the checkout and enter the code in Jord. For another device, use [private HTTPS](./docs/pairing.md).

</details>
