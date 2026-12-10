import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@", replacement: new URL("./src", import.meta.url).pathname },
      // `@hugeicons-icon/CleanIcon` → that icon's own module, not the 21 MB index.
      { find: /^@hugeicons-icon\/(\w+)$/, replacement: new URL("./node_modules/@hugeicons/core-free-icons/dist/esm/$1.js", import.meta.url).pathname },
    ],
  },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  // Safari 15 = the WebKit shipped with macOS 12, the minimum supported OS.
  // The app's web view uses that engine even when Safari itself is newer, so
  // dev mode lowers syntax too (sources and pre-bundled dependencies).
  build: { target: "safari15", sourcemap: false },
  oxc: { target: "safari15" },
  optimizeDeps: { rolldownOptions: { transform: { target: "safari15" } } },
});
