import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { documentsApi } from "./server/api.ts";
import { DOCUMENTS_PATH } from "./shared/tools.ts";

// The page may only be framed by Eve Chat, and talks to nobody but the two servers. The documents it
// shows are in frames that take this over and have a stricter policy of their own (src/render.ts).
const headers = {
  "Content-Security-Policy": [
    "frame-ancestors 'self'",
    "default-src 'self' 'unsafe-inline' data: blob:",
    "connect-src 'self' ws://127.0.0.1 ws://localhost",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
/** The development server gives out source files, but not people's documents, workbooks, chats or keys. */
const deny = [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.eve/**", "**/workbook/data/**", "**/documents/data/**", "**/drawings/data/**"];

export default defineConfig({
  // nginx passes /documents/ on as it is (nginx/eve-chat.conf)
  base: `${DOCUMENTS_PATH}/`,
  plugins: [react(), documentsApi()],
  build: { rollupOptions: { input: ["index.html", "check.html"] }, target: "esnext", chunkSizeWarningLimit: 600 },
  // found only at the first download, and then the page would reload in the middle of it
  optimizeDeps: { include: ["pptxgenjs", "jszip"] },
  // This machine only, reached through nginx on port 80. The API checks who calls it (server/api.ts).
  server: { host: "127.0.0.1", port: 5183, strictPort: true, cors: false, headers, fs: { deny }, watch: { ignored: ["**/data/**"] } },
  preview: { host: "127.0.0.1", port: 5183, strictPort: true, cors: false, headers },
});
