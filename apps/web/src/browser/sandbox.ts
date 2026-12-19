/**
 * Where the browser agent works on data. Neither part can reach your tabs, your sign-ins, the
 * network or this page's storage, so nothing in here needs to be asked about.
 */

/** A chat's files, by name under HOME. */
export type Files = Record<string, string>;
export const HOME = "/work";
const MAX_FILES = 20_000_000;

export interface Result {
  stdout: string;
  stderr: string;
  exitCode: number;
  files: Files;
}

function checked(files: Files): Files {
  const size = Object.entries(files).reduce((n, [name, text]) => n + name.length + text.length, 0);
  if (size > MAX_FILES) throw new Error("The files got bigger than 20 MB together, so nothing was saved. Delete some or write less.");
  return files;
}

const BASH_TIME = 30_000;

export async function runBash(command: string, files: Files, signal?: AbortSignal): Promise<Result> {
  const { default: BashWorker } = await import("./bash.worker?worker");
  const worker = new BashWorker();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted: (() => void) | undefined;
  try {
    const result = await new Promise<Result>((done, failed) => {
      const stop = (why: string) => failed(new Error(why));
      timer = setTimeout(() => stop("The command took longer than 30 seconds and was stopped."), BASH_TIME);
      aborted = () => stop("Stopped.");
      signal?.addEventListener("abort", aborted, { once: true });
      worker.onmessage = (e: MessageEvent<Result>) => done(e.data);
      worker.onerror = (e) => stop(e.message || "The shell stopped working.");
      worker.postMessage({ command, files });
    });
    checked(result.files);
    return result;
  } finally {
    clearTimeout(timer);
    if (aborted) signal?.removeEventListener("abort", aborted);
    worker.terminate();
  }
}

/**
 * Runs inside the locked frame, in a thread that can be ended. It only has what is put in here: the
 * chat's files, and a way to ask this page to read from Windchill.
 */
const THREAD = `
const wait = new Map(); let next = 0;
const ask = (all, domain, path, options) => new Promise((done, failed) => { const id = ++next; wait.set(id, { done, failed }); self.postMessage({ ask: { id, all, domain, path, options } }); });
const wc = {
  get: (domain, path, options) => ask(false, domain, path, options),
  all: (domain, path, options) => ask(true, domain, path, options).then((r) => r.value),
  each: async (items, work, atOnce = 4) => { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => { while (i < items.length) { const n = i++; out[n] = await work(items[n], n); } })); return out; },
};
const show = (v) => typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? String(v);
self.onmessage = async ({ data }) => {
  if (data.answer) { const w = wait.get(data.answer.id); wait.delete(data.answer.id); return "error" in data.answer ? w?.failed(new Error(data.answer.error)) : w?.done(data.answer.value); }
  const files = { ...data.files }; const logs = [];
  for (const name of ["log", "info", "warn", "error"]) console[name] = (...args) => logs.push(args.map(show).join(" "));
  try {
    const run = new (async () => {}).constructor("files", "wc", data.code);
    const value = await run(files, wc);
    for (const name of Object.keys(files)) if (typeof files[name] !== "string") files[name] = show(files[name]);
    self.postMessage({ end: { ok: true, text: [...logs, ...(value === undefined ? [] : [show(value)])].join("\\n"), files } });
  } catch (e) { self.postMessage({ end: { ok: false, text: [...logs, e instanceof Error ? e.name + ": " + e.message : String(e)].join("\\n") } }); }
};`;

/** No origin, so no storage, cookies or calls to this page's server; and the policy ends all network. */
const FRAME = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"><script>
const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(THREAD).replaceAll("<", "\\u003c")}], { type: "text/javascript" })));
worker.onmessage = (e) => parent.postMessage(e.data, "*");
worker.onerror = (e) => parent.postMessage({ end: { ok: false, text: e.message || "The script could not start." } }, "*");
addEventListener("message", (e) => e.source === parent && worker.postMessage(e.data));
parent.postMessage({ ready: true }, "*");
<\/script>`;

interface Ask {
  id: number;
  all: boolean;
  domain: string;
  path: string;
  options?: Record<string, unknown>;
}
type Said = { ready: true } | { ask: Ask } | { end: { ok: boolean; text: string; files?: Files } };

/** A script may compute this long between two answers from Windchill. */
const THINK_TIME = 30_000;
/** And this long in all. */
const SCRIPT_TIME = 300_000;

export async function runScript(
  code: string,
  files: Files,
  read: (ask: Omit<Ask, "id">) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<{ text: string; files: Files }> {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.hidden = true;
  frame.srcdoc = FRAME;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let whole: ReturnType<typeof setTimeout> | undefined;
  let aborted: (() => void) | undefined;
  let listen: ((e: MessageEvent<Said>) => void) | undefined;
  try {
    return await new Promise((done, failed) => {
      // however long Windchill takes to answer, a script ends at some point
      whole = setTimeout(() => failed(new Error("The script ran for 5 minutes and was stopped.")), SCRIPT_TIME);
      let open = 0;
      const rearm = () => {
        clearTimeout(timer);
        if (!open) timer = setTimeout(() => failed(new Error("The script ran for 30 seconds without getting anywhere and was stopped.")), THINK_TIME);
      };
      const say = (message: unknown) => frame.contentWindow?.postMessage(message, "*");
      aborted = () => failed(new Error("Stopped."));
      signal?.addEventListener("abort", aborted, { once: true });
      listen = ({ source, data }) => {
        if (source !== frame.contentWindow) return;
        if ("ready" in data) say({ code, files });
        else if ("ask" in data) {
          const { id, ...what } = data.ask;
          open++;
          clearTimeout(timer);
          read(what)
            .then(
              (value) => say({ answer: { id, value } }),
              (e: Error) => say({ answer: { id, error: e.message } }),
            )
            .finally(() => {
              open--;
              rearm();
            });
        } else if (data.end.ok) {
          try {
            done({ text: data.end.text, files: checked(data.end.files ?? {}) });
          } catch (e) {
            failed(e as Error);
          }
        } else failed(new Error(data.end.text));
      };
      addEventListener("message", listen);
      document.body.append(frame);
      rearm();
    });
  } finally {
    clearTimeout(timer);
    clearTimeout(whole);
    if (aborted) signal?.removeEventListener("abort", aborted);
    if (listen) removeEventListener("message", listen);
    frame.remove(); // ends the thread with it
  }
}
