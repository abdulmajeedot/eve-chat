import { defineConfig } from "vite";

// The unpacked extension in dist/: the service worker, and the manifest from public/.
export default defineConfig({
  build: {
    target: "chrome121",
    // the functions sent into web pages are read as text, so they stay readable here too
    minify: false,
    modulePreload: false,
    rollupOptions: { input: "src/background.ts", output: { entryFileNames: "background.js" } },
  },
});
