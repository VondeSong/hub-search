import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [react()],
  build: {
    outDir: "axis-editor-dist",
    rollupOptions: { input: "axis-editor.html" },
  },
});
