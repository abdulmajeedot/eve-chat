import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A hidden Chromium with the extension, driven over its debugging port. Chrome itself no longer takes
// --load-extension, so this looks for Playwright's Chromium, or TEST_BROWSER.
function program() {
  if (process.env.TEST_BROWSER) return process.env.TEST_BROWSER;
  const home = join(process.env.LOCALAPPDATA ?? "", "ms-playwright");
  for (const dir of existsSync(home) ? readdirSync(home).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [])
    for (const inside of ["chrome-win64", "chrome-win"]) if (existsSync(join(home, dir, inside, "chrome.exe"))) return join(home, dir, inside, "chrome.exe");
  throw new Error("No test browser. Run `npx playwright install chromium`, or name one in TEST_BROWSER.");
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function start(extension) {
  const port = 9300 + Math.floor(Math.random() * 600);
  const profile = mkdtempSync(join(tmpdir(), "eve-chat-test-"));
  const child = spawn(program(), ["--headless=new", `--load-extension=${extension}`, "--disable-features=DisableLoadExtensionCommandLineSwitch", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1300,900", "--no-first-run", "about:blank"], { stdio: "ignore" });
  const api = async (path, method = "GET") => (await fetch(`http://127.0.0.1:${port}/json${path}`, { method })).json().catch(() => undefined);

  const attach = async (target) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done) => (socket.onopen = done));
    const waiting = new Map();
    let last = 0;
    const send = (method, params = {}) =>
      new Promise((done) => {
        waiting.set(++last, done);
        socket.send(JSON.stringify({ id: last, method, params }));
      });
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: true });
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    };
    await send("Page.enable");
    await send("Runtime.enable");
    const value = async (expression) => {
      const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      return result?.exceptionDetails ? undefined : result?.result.value;
    };
    const until = async (expression, ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await value(expression)) return true;
      return false;
    };
    return { id: target.id, send, value, until };
  };

  let first;
  for (let i = 0; i < 60 && !first; i++) {
    await sleep(200);
    first = (await api("").catch(() => undefined))?.find((t) => t.type === "page");
  }
  if (!first) throw new Error("The test browser didn't start.");
  return {
    chat: await attach(first),
    open: async (url) => {
      const target = await api(`/new?${encodeURI(url)}`, "PUT");
      await sleep(900);
      return target.id;
    },
    closeOthers: async () => {
      for (const t of await api("")) if (t.type === "page" && t.id !== first.id) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
    },
    front: () => fetch(`http://127.0.0.1:${port}/json/activate/${first.id}`),
    stop: async () => {
      child.kill();
      await sleep(800);
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {} // Windows may still hold a file; the temp folder gets cleaned anyway
    },
  };
}
