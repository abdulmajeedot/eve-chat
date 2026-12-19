import { parentPort, workerData } from "node:worker_threads";
import type { Parsed } from "../shared/model.ts";
import { compare } from "./compare.ts";
import { parse } from "./parse.ts";

/** Reads one file, or compares drawings, away from the server, so a large or broken one can't hold it up. */
const job = workerData as { bytes: ArrayBuffer; dxf: boolean } | { base: Parsed; others: { parsed: Parsed; id: string }[] };
const done = (work: () => Promise<object>) =>
  work().then(
    (answer) => parentPort!.postMessage(answer),
    (error: unknown) => parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) }),
  );
if ("bytes" in job) void done(async () => ({ parsed: await parse(job.bytes, job.dxf) }));
else void done(async () => ({ compared: job.others.map(({ parsed, id }) => compare(job.base, parsed, id)) }));
