import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * noVNC 1.6 ships CommonJS with a top-level `await` (H.264 WebCodecs probe) that
 * no bundler can emit. Xvnc never sends H.264, so resolve the probe async instead.
 */
function novncTopLevelAwaitFix(): Plugin {
  return {
    name: "novnc-tla-fix",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("@novnc/novnc/lib/util/browser.js")) return null;
      const fixed = code.replace(
        /exports\.supportsWebCodecsH264Decode = supportsWebCodecsH264Decode = await _checkWebCodecsH264DecodeSupport\(\);/,
        "exports.supportsWebCodecsH264Decode = supportsWebCodecsH264Decode = false; _checkWebCodecsH264DecodeSupport().then(function (v) { exports.supportsWebCodecsH264Decode = supportsWebCodecsH264Decode = v; });",
      );
      if (fixed === code) this.warn("noVNC top-level-await patch did not apply");
      return { code: fixed, map: null };
    },
  };
}

export default defineConfig({
  plugins: [novncTopLevelAwaitFix(), react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8788",
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
