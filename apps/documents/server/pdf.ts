import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCUMENTS_URL } from "../shared/tools.ts";
import { Refused } from "@eve-chat/workbook/server";

/** A PDF is printed by the Edge or Chrome of this machine, so it looks as it does in the page. */
const BROWSERS = [
  process.env.DOCUMENTS_BROWSER,
  ...[process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].flatMap((folder) => (folder ? [join(folder, "Microsoft/Edge/Application/msedge.exe"), join(folder, "Google/Chrome/Application/chrome.exe")] : [])),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/microsoft-edge",
];

/** What the browser is printing now, each under an address nobody can guess. */
const printing = new Map<string, string>();
export const printed = (token: string) => printing.get(token);
/** No scripts, no network, no forms and no going elsewhere, whatever is in the document. */
export const PRINT_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

let queue: Promise<unknown> = Promise.resolve();
/** One at a time: each is a browser of its own. */
export function pdf(html: string): Promise<Buffer> {
  const next = queue.then(() => print(html));
  queue = next.catch(() => {});
  return next;
}

/** Opens an address of ours in a browser nobody sees, with a profile that is thrown away. */
export async function unseenBrowser<T>(url: string, options: string[], timeout: number, work: (running: ChildProcess, folder: string) => Promise<T>): Promise<T> {
  const browser = BROWSERS.find((path) => path && existsSync(path));
  if (!browser) throw new Refused(501, "Making a PDF needs Edge or Chrome on this machine.");
  const folder = await mkdtemp(join(tmpdir(), "document-"));
  let running: ChildProcess | undefined;
  try {
    const args = [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      `--user-data-dir=${join(folder, "profile")}`,
      ...options.map((option) => option.replace("<folder>", folder)),
      url,
    ];
    running = spawn(browser, args, { stdio: "ignore", windowsHide: true, timeout });
    return await work(running, folder);
  } finally {
    running?.kill();
    // the browser can hold on to its files for a moment
    void rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
  }
}

async function print(html: string): Promise<Buffer> {
  const token = randomBytes(24).toString("hex");
  printing.set(token, html);
  try {
    return await unseenBrowser(`${DOCUMENTS_URL}/print/${token}`, ["--no-pdf-header-footer", `--print-to-pdf=${join("<folder>", "out.pdf")}`], 60_000, async (running, folder) => {
      await new Promise<void>((done, failed) => {
        running.once("error", failed);
        running.once("exit", () => done());
      });
      return readFile(join(folder, "out.pdf")).catch(() => {
        throw new Refused(500, "The PDF couldn't be made. Try it once more.");
      });
    });
  } finally {
    printing.delete(token);
  }
}
