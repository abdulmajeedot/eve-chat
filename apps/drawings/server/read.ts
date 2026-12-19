import { Worker } from "node:worker_threads";
import type { Compared, Parsed } from "../shared/model.ts";

const TIME = 90_000;
/** At most two jobs run at a time; a file read takes a WebAssembly copy of LibreDWG. */
let running = 0;
const waiting: (() => void)[] = [];

/** Runs one job in a worker of its own, which ends when it is done or takes too long. */
async function away<T>(workerData: object, transferList: ArrayBuffer[], key: string, says: { slow: string; crashed: string; failed: string }): Promise<T> {
  // a job that is done hands its place straight to the next, so no third can slip in between
  if (running >= 2) await new Promise<void>((go) => waiting.push(go));
  else running++;
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData, transferList, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
  try {
    return await new Promise<T>((done, failed) => {
      const timer = setTimeout(() => failed(new Error(says.slow)), TIME);
      worker.once("message", (m: Record<string, unknown> & { error?: string }) => {
        clearTimeout(timer);
        if (m[key] !== undefined) done(m[key] as T);
        else failed(new Error(m.error ?? says.failed));
      });
      worker.once("error", (e) => {
        clearTimeout(timer);
        failed(new Error(`${says.failed} ${e.message}`));
      });
      worker.once("exit", (code) => {
        clearTimeout(timer);
        failed(new Error(code ? says.crashed : says.failed));
      });
    });
  } finally {
    void worker.terminate();
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** Reads a DWG or DXF file in a worker. */
export function readDrawing(bytes: Buffer, dxf: boolean): Promise<Parsed> {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return away<Parsed>({ bytes: copy, dxf }, [copy], "parsed", {
    slow: "Reading this file took more than 90 seconds, so it was stopped.",
    crashed: "Reading this file ran out of memory or crashed. It may be broken.",
    failed: "This file can't be read.",
  });
}

/** Compares each drawing with the base in a worker, so that large drawings don't stall the server. */
export function compareAway(base: Parsed, others: { parsed: Parsed; id: string }[]): Promise<Compared[]> {
  return away<Compared[]>({ base, others }, [], "compared", {
    slow: "Comparing these drawings took more than 90 seconds, so it was stopped.",
    crashed: "Comparing these drawings ran out of memory.",
    failed: "These drawings can't be compared.",
  });
}
