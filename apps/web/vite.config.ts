import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { eveVite } from "eve/vite";
import { defineConfig } from "vite";

/** The Browser agent's extension (apps/extension), the one place its id is written. The page gets it as __EXTENSION_ID__. */
const EXTENSION_ID = "jicnfefcbjehajgongajhpiehgioplgd";
const extension = `chrome-extension://${EXTENSION_ID}`;
// Nobody else may frame the page (a click on "Allow" could be stolen) and it sends nothing elsewhere:
// a picture's address in an answer would be enough to carry a chat out. Scripts stay loose, because
// run_js's sandbox takes this policy over and needs them; it adds its own ban on the network.
const headers = {
  "Content-Security-Policy": [
    `frame-ancestors 'self' ${extension}`,
    "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:",
    "connect-src 'self' data: blob: ws://127.0.0.1 ws://localhost",
    "frame-src 'self'", // the workbooks, documents and drawing comparisons are at /workbook/, /documents/ and /drawings/
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
/** The development server gives out source files, but not people's workbooks, chats or keys. */
const deny = [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.eve/**", "**/workbook/data/**", "**/documents/data/**", "**/drawings/data/**"];

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // Starts the agent in apps/agent and proxies /eve/v1/* to it, so the browser only ever talks
    // to this origin and the gateway key stays in apps/agent/.env.
    eveVite({ eveRoot: "../agent" }),
  ],
  // where the person finds the extension to load into Chrome
  define: { __EXTENSION_ID__: JSON.stringify(EXTENSION_ID), __EXTENSION_FOLDER__: JSON.stringify(fileURLToPath(new URL("../extension/dist", import.meta.url))) },
  // found only when the shell is first used, and then the page would reload in the middle of a reply
  optimizeDeps: { include: ["just-bash/browser"] },
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  // This machine only, reached through nginx on http://127.0.0.1 (nginx/eve-chat.conf). 5173 stays free for other dev servers.
  server: { host: "127.0.0.1", port: 5180, strictPort: true, cors: false, headers, fs: { deny } },
  preview: { host: "127.0.0.1", port: 5180, strictPort: true, cors: false, headers },
});
