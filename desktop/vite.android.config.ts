import { defineConfig, mergeConfig } from "vite";
import baseConfig from "./vite.config";

const androidDevOrigin = "http://127.0.0.1:1422";

export default defineConfig(async env => mergeConfig(await baseConfig(env), {
  plugins: [{
    name: "android-direct-dev-modules",
    apply: "serve",
    // Keep the document on the Tauri origin for IPC and profile storage. Vite's
    // module graph can use adb reverse directly, without Wry's protocol timeout.
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return html
          .replace(/(<script\b[^>]*\btype="module"[^>]*\bsrc=")\/(?!\/)/g, `$1${androidDevOrigin}/`)
          .replace(/(<link\b[^>]*\brel="icon"[^>]*\bhref=")\/(?!\/)/g, `$1${androidDevOrigin}/`)
          .replace('from "/@react-refresh"', `from "${androidDevOrigin}/@react-refresh"`);
      },
    },
  }],
  cacheDir: "node_modules/.vite-android",
  optimizeDeps: { include: ["react", "react-dom/client", "recharts"] },
  // Desktop convenience flags must not start OAuth every time Android reloads.
  define: { "import.meta.env.VITE_AUTO_CONNECT": JSON.stringify("false") },
  server: {
    host: "127.0.0.1",
    port: 1422,
    strictPort: true,
    preTransformRequests: false,
    // These trees contain native builds and archived QA workspaces, including
    // whole copies of the frontend. Prune their roots before watcher traversal.
    watch: { ignored: [/(?:^|[\\/])(?:task-state|target|artifacts|\.local|src-tauri)(?:[\\/]|$)/] },
    hmr: { protocol: "ws", host: "127.0.0.1", port: 1422 },
  },
}));
