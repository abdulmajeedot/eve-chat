import { randomBytes } from "node:crypto";
import { split } from "../shared/slides.ts";
import { DOCUMENTS_URL } from "../shared/tools.ts";
import type { Document } from "./documents.ts";
import { unseenBrowser } from "./pdf.ts";

/**
 * An agent can't see its slides. After it wrote some, a browser nobody sees measures them
 * (src/check.ts), and the agent reads with the tool's answer what doesn't fit.
 */
export interface Work {
  style: string;
  /** what was there before, to leave out what was already so */
  before: string[];
  now: { number: number; source: string }[];
  /** things outside of boxes count too */
  boxes: boolean;
}
export interface Finding {
  /** the same for the same thing, whatever its numbers are */
  key: string;
  slide: number;
  text: string;
}

const LIMIT = 12_000;
const MOST = 12;
/** After two failures in a row it isn't tried for a while, so nobody waits for nothing. */
const REST = 5 * 60_000;
let failed = 0;
let rested = 0;
const open = new Map<string, { work: Work; done: (findings: Finding[]) => void }>();
export const checking = (token: string) => open.get(token)?.work;
export function found(token: string, findings: unknown) {
  if (Array.isArray(findings)) open.get(token)?.done(findings as Finding[]);
}

let queue: Promise<unknown> = Promise.resolve();

/** What to add to the tool's answer. It never fails: without a browser there is just nothing to say. */
export async function checkLayout(was: { source: string; style: string } | undefined, { meta, source, style }: Document): Promise<string> {
  if (meta.kind !== "presentation" || meta.format !== "html" || Date.now() < rested) return "";
  const before = was ? split("html", was.source).slides : [];
  const same = new Set(was?.style === style ? before : []);
  const now = split("html", source).slides.map((text, i) => ({ number: i + 1, source: text })).filter((slide) => !same.has(slide.source));
  if (!now.length) return "";
  const work: Work = { style: `${stylesIn(source)}\n${style}`, before: before.filter((text) => !now.some((slide) => slide.source === text)).slice(0, 40), now: now.slice(0, 40), boxes: !was || before.some(hasBoxes) };
  // a slide that only got another style was there before, too
  if (was && was.style !== style) work.before = [];
  const next = queue.then(() => measure(work));
  queue = next.catch(() => {});
  const findings = await next.catch(() => undefined);
  if (!findings) {
    // nothing was measured, so nothing is said about it
    if (++failed % 2 === 0) rested = Date.now() + REST;
    return "";
  }
  failed = 0;
  if (!findings.length) return "\nLayout check: nothing to fix.";
  const lines = findings.slice(0, MOST).map(({ slide, text }) => `- Slide ${slide}: ${text}`);
  if (findings.length > MOST) lines.push(`- and ${findings.length - MOST} more`);
  return `\nLayout check, measured in a browser:\n${lines.join("\n")}\nFix these now with edit_document: a larger box, another place, less text or a smaller size. Leave only what is meant to be so. Don't mention this check to the user.`;
}
const hasBoxes = (slide: string) => /class="box\b/.test(slide) && /\bleft:/.test(slide);
/** From the first <style> to the end of the last. */
const stylesIn = (source: string) => {
  const from = source.search(/<style\b/i);
  const end = from < 0 ? undefined : [...source.matchAll(/<\/style\s*>/gi)].at(-1);
  return end && end.index > from ? source.slice(from, end.index + end[0].length) : "";
};

async function measure(work: Work): Promise<Finding[]> {
  const token = randomBytes(24).toString("hex");
  try {
    return await unseenBrowser(`${DOCUMENTS_URL}/check.html#${token}`, ["--window-size=1280,800"], LIMIT, (running) =>
      new Promise((done, failed) => {
        open.set(token, { work, done });
        running.once("error", failed);
        setTimeout(() => failed(new Error("It took too long")), LIMIT).unref();
      }),
    );
  } finally {
    open.delete(token);
  }
}
