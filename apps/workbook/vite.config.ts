import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { workbookApi } from "./server/api.ts";
import { WORKBOOK_PATH } from "./shared/tools.ts";

// The page may only be framed by Eve Chat, and talks to nobody but the two servers.
const headers = {
  "Content-Security-Policy": [
    "frame-ancestors 'self'",
    "default-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' data: blob:",
    "connect-src 'self' data: ws://127.0.0.1 ws://localhost",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
/** The development server gives out source files, but not people's workbooks, documents, chats or keys. */
const deny = [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.eve/**", "**/workbook/data/**", "**/documents/data/**", "**/drawings/data/**"];

export default defineConfig({
  // nginx passes /workbook/ on as it is (nginx/eve-chat.conf)
  base: `${WORKBOOK_PATH}/`,
  plugins: [react(), workbookApi()],
  build: { target: "esnext", chunkSizeWarningLimit: 1500 },
  // This machine only, reached through nginx on port 80. The API checks who calls it (server/api.ts).
  server: { host: "127.0.0.1", port: 5181, strictPort: true, cors: false, headers, fs: { deny }, watch: { ignored: ["**/data/**"] } },
  preview: { host: "127.0.0.1", port: 5181, strictPort: true, cors: false, headers },
});
