// Build the same React client for GitHub Pages. The installed client never imports the demo.
import { build } from "vite";
import { rm } from "node:fs/promises";

await build({
  mode: "demo",
  base: "/jord/",
  build: { outDir: "dist-demo" },
  plugins: [
    {
      name: "jord-pages",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith("/src/main.tsx"))
          return 'import "../demo/preview.js";\n' + code;
        if (id.endsWith(".tsx"))
          return code
            .replaceAll("/mascot/", "/jord/mascot/")
            .replaceAll("/apple-touch-icon.png", "/jord/apple-touch-icon.png");
      },
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          return html
            .replace(/<link rel="manifest"[^>]+>/, "")
            .replace(
              "<head>",
              `<head>
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">
            <meta name="referrer" content="no-referrer">`,
            )
            .replace(
              "<title>Jord</title>",
              "<title>Jord · Interactive demo</title>",
            )
            .replace(
              '<div id="root">',
              `<aside id="demo">Jord demo · Scripted replies · No Hermes connected <a href="/jord/?chat=example0">Reset</a></aside>
            <div id="root">`,
            );
        },
      },
    },
  ],
});
await rm("dist-demo/sw.js", { force: true });
