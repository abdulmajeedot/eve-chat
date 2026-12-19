import manifest from "../../../extension/public/manifest.json";
import type { Params, Reply, Request, Response } from "../../../extension/src/protocol";

/**
 * The line to the Eve Chat extension (apps/extension), which reads and acts on other tabs for the
 * browser agent. Its id comes from the key in its manifest, so it is the same on every PC.
 */
const EXTENSION = __EXTENSION_ID__; // from vite.config.ts

interface Port {
  postMessage: (message: Request) => void;
  disconnect: () => void;
  onMessage: { addListener: (listener: (message: Response) => void) => void };
  onDisconnect: { addListener: (listener: () => void) => void };
}
/** Chrome gives this to a page only when an extension asks for it, so it is missing without ours. */
interface Runtime {
  connect: (id: string) => Port;
  lastError?: unknown;
}
const runtime = () => (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime;

let opening: Promise<Port> | null = null;
let nextId = 0;
const calls = new Map<number, { done: (reply: Reply) => void; failed: (error: Error) => void }>();

/** undefined until the first try has ended. "old": it was rebuilt, and the browser still runs the one before. */
let connected: boolean | "old" | undefined;
const listeners = new Set<() => void>();
const setConnected = (now: boolean | "old") => {
  if (connected === now) return;
  connected = now;
  for (const listener of listeners) listener();
};

function open(): Promise<Port> {
  opening ??= new Promise<Port>((done, failed) => {
    let greeted = false;
    const end = (port?: Port) => {
      void runtime()?.lastError; // Chrome logs an error that nobody read
      port?.disconnect();
      opening = null;
      // Chrome puts an idle extension to sleep, which ends the line too. It is only missing when a
      // new line gets no answer; the next call or check opens one and wakes it.
      if (!greeted) setConnected(false);
      const error = new Error("The Eve Chat extension isn't connected. It may have been turned off or reloaded.");
      failed(error);
      for (const call of calls.values()) call.failed(error);
      calls.clear();
    };
    let port: Port;
    try {
      port = runtime()!.connect(EXTENSION);
    } catch {
      return end();
    }
    port.onDisconnect.addListener(() => end());
    port.onMessage.addListener((message) => {
      if ("hello" in message) {
        greeted = true;
        setConnected(message.hello === manifest.version ? true : "old");
        return done(port);
      }
      const call = calls.get(message.id);
      calls.delete(message.id);
      if ("error" in message) call?.failed(new Error(message.error));
      else call?.done(message.reply);
    });
  });
  return opening;
}

export const extension = {
  connected: () => connected,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  check: () => void open().catch(() => {}),

  /** Loads the rebuilt extension; the side panel closes with the old one. */
  update: () => void open().then((port) => port.postMessage({ update: true })),

  async call(tool: string, params: Params, signal?: AbortSignal): Promise<Reply> {
    const port = await open();
    signal?.throwIfAborted();
    const id = ++nextId;
    // Chrome stops an extension it hears nothing from for 30 seconds
    const alive = setInterval(() => port.postMessage({ ping: true }), 20_000);
    const stopped = () => calls.get(id)?.failed(new Error("Stopped."));
    signal?.addEventListener("abort", stopped);
    try {
      return await new Promise<Reply>((done, failed) => {
        calls.set(id, { done, failed });
        port.postMessage({ id, tool, params });
      });
    } finally {
      calls.delete(id);
      clearInterval(alive);
      signal?.removeEventListener("abort", stopped);
    }
  },
};
