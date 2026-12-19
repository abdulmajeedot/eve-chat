import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { drawingsApi } from "./server/api.ts";
import { DRAWINGS_PATH } from "./shared/tools.ts";

// The page may only be framed by Eve Chat, and talks to nobody but the two servers.
const headers = {
  "Content-Security-Policy": [
    "frame-ancestors 'self'",
    "default-src 'self' 'unsafe-inline' data: blob:",
    "connect-src 'self' ws://127.0.0.1 ws://localhost",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
/** The development server gives out source files, but not people's drawings, documents, workbooks, chats or keys. */
const deny = [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.eve/**", "**/workbook/data/**", "**/documents/data/**", "**/drawings/data/**"];

export default defineConfig({
  // nginx passes /drawings/ on as it is (nginx/eve-chat.conf)
  base: `${DRAWINGS_PATH}/`,
  plugins: [react(), drawingsApi()],
  build: { target: "esnext" },
  // This machine only, reached through nginx on port 80. The API checks who calls it (server/api.ts).
  server: { host: "127.0.0.1", port: 5184, strictPort: true, cors: false, headers, fs: { deny }, watch: { ignored: ["**/data/**"] } },
  preview: { host: "127.0.0.1", port: 5184, strictPort: true, cors: false, headers },
});
