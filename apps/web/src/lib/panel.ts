import { documentIn, documentPage, DOCUMENTS_URL, TOOLS as DOCUMENT_TOOLS } from "@eve-chat/documents/tools";
import { comparisonIn, comparisonPage, DRAWINGS_URL, TOOLS as DRAWING_TOOLS } from "@eve-chat/drawings/tools";
import { outside, unmarked } from "@eve-chat/workbook/guard";
import { mention, TOOLS as WORKBOOK_TOOLS, WORKBOOK_URL, workbookIn, workbookPage } from "@eve-chat/workbook/tools";
import { extension } from "~/browser/bridge";
import type { ToolPart } from "~/components/Timeline";
import { inPanel } from "~/lib/agent";
import { recall, remember } from "~/lib/utils";

/** What can stand beside the chat: the workbooks (apps/workbook), the documents (apps/documents) or the drawing comparisons (apps/drawings), each in a frame. */
export const APPS = {
  workbook: { url: WORKBOOK_URL, api: `${WORKBOOK_URL}/api/workbooks`, page: workbookPage, idIn: workbookIn, title: "Workbooks", one: "Workbook" },
  document: { url: DOCUMENTS_URL, api: `${DOCUMENTS_URL}/api/documents`, page: documentPage, idIn: documentIn, title: "Presentations and pages", one: "Document" },
  comparison: { url: DRAWINGS_URL, api: `${DRAWINGS_URL}/api/comparisons`, page: comparisonPage, idIn: comparisonIn, title: "Drawing comparisons", one: "Comparison" },
};
export type App = keyof typeof APPS;
const NAMES = Object.keys(APPS) as App[];

interface Panel {
  /** the one in front */
  open: App | null;
  /** the ones you opened, the latest last: they stay loaded behind the one in front */
  kept: App[];
  /** the one that each shows; null is the list */
  ids: Record<App, string | null>;
  /** goes up when that frame must go somewhere else */
  turn: Record<App, number>;
  /** the cells you picked in the workbook, or the comparison or its change, as a mention for a message */
  picked: Record<App, string | null>;
  /** how wide the panel is now */
  width: number;
}

/**
 * From this width a side app shows its own list as a sidebar (apps/workbook/shared/shell.tsx); then the
 * chat's list folds to a rail, so there is one list in view.
 */
export const APP_LISTS = 900;

const NONE = { workbook: null, document: null, comparison: null };
/** What was open beside the chat, so it is there again after a reload. */
const SAVED = "side-panel";
function saved(): Pick<Panel, "open" | "kept" | "ids"> {
  const none = { open: null, kept: [], ids: NONE };
  try {
    const it = JSON.parse(recall(SAVED) ?? "null") as Partial<Panel> | null;
    if (!it) return none;
    const known = (app: unknown): app is App => typeof app === "string" && Object.hasOwn(APPS, app);
    const kept = Array.isArray(it.kept) ? [...new Set(it.kept.filter(known))] : [];
    const open = known(it.open) && kept.includes(it.open) ? it.open : null;
    const ids: Record<App, string | null> = { ...NONE };
    for (const app of kept) {
      const id = it.ids?.[app];
      if (typeof id === "string" && APPS[app].idIn(APPS[app].page(id))) ids[app] = id;
    }
    return open ? { open, kept, ids } : none;
  } catch {
    return none;
  }
}
let panel: Panel = { ...saved(), turn: { workbook: 0, document: 0, comparison: 0 }, picked: NONE, width: 0 };
/** In front, and kept with the others. */
const front = (app: App): Partial<Panel> => ({ open: app, kept: [...panel.kept.filter((a) => a !== app), app] });
const listeners = new Set<() => void>();
const set = (next: Partial<Panel>) => {
  const was = panel;
  panel = { ...panel, ...next };
  if (panel.open !== was.open || panel.kept !== was.kept || panel.ids !== was.ids) remember(SAVED, JSON.stringify({ open: panel.open, kept: panel.kept, ids: panel.ids }));
  for (const listener of listeners) listener();
};
const roomy = matchMedia("(min-width: 1024px)");
/** In the side panel it is the page next to it, so it opens in a tab. */
const fits = () => roomy.matches && !inPanel;
const tab = (app: App, id?: string) => window.open(id ? APPS[app].page(id) : APPS[app].url, `eve-chat-${app}`);

export const sidePanel = {
  get: () => panel,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    roomy.addEventListener("change", listener);
    return () => {
      listeners.delete(listener);
      roomy.removeEventListener("change", listener);
    };
  },
  visible: () => (fits() ? panel.open : null),
  close: () => set({ open: null, kept: [], picked: NONE }),
  sized: (width: number) => width !== panel.width && set({ width }),
  /** Let one go: the one before it comes to the front. */
  drop: (app: App) => {
    const kept = panel.kept.filter((a) => a !== app);
    set({ kept, open: panel.open === app ? (kept.at(-1) ?? null) : panel.open, picked: { ...panel.picked, [app]: null } });
  },
  /** the frame went to another one by itself */
  shows: (app: App, shown: { id: string; name: string; cells?: string } | null) => set({ ids: { ...panel.ids, [app]: shown?.id ?? null }, picked: { ...panel.picked, [app]: shown?.cells ? mention(shown.name, shown.cells) : shown && app === "comparison" ? mention(shown.name, "") : null } }),
  /** the one in front's, only while you can see it */
  picked: () => (fits() ? (panel.open ? panel.picked[panel.open] : null) : beside),
  toggle: (app: App) => {
    if (!fits()) tab(app);
    else if (panel.open === app) sidePanel.drop(app);
    else set(front(app));
  },
  show: (app: App, id: string) => {
    if (!fits()) tab(app, id);
    else if (panel.open !== app || panel.ids[app] !== id) set({ ...front(app), ids: { ...panel.ids, [app]: id }, turn: { ...panel.turn, [app]: panel.turn[app] + 1 } });
  },
};

/** You pointed at something in a document: its name goes into the message you are writing. */
const pointers = new Set<(mention: string) => void>();
export const pointed = {
  subscribe: (listener: (mention: string) => void) => {
    pointers.add(listener);
    return () => void pointers.delete(listener);
  },
  at: (mention: string) => {
    for (const listener of pointers) listener(mention);
  },
};

const summaryOf = async (app: App, id: string) => {
  const res = await fetch(`${APPS[app].api}/${id}/summary`, { credentials: "include", signal: AbortSignal.timeout(2000) });
  return res.ok ? ((await res.json()) as { name: string; summary: string; cells?: string; marks?: { label: string; source: string }[]; pointed?: number }) : undefined;
};

/** The picked cells of a workbook, or the chosen change of a comparison, in the tab beside the side panel. A page can't watch another tab, so it asks. */
let beside: string | null = null;
if (inPanel) {
  let seen: { id: string; pointed: number } | undefined;
  const look = async () => {
    let now: string | null = null;
    if (document.visibilityState === "visible" && extension.connected() === true) {
      try {
        const tab = (await extension.call("working_tab", {})).text;
        const doc = documentIn(tab);
        if (doc) {
          const { pointed: n = 0, marks = [] } = (await summaryOf("document", doc)) ?? {};
          if (seen?.id === doc && n > seen.pointed) for (const { label } of marks.slice(seen.pointed - n)) pointed.at(label);
          seen = { id: doc, pointed: n };
        }
        const id = workbookIn(tab) ?? comparisonIn(tab);
        const found = id ? await summaryOf(id.startsWith("cmp_") ? "comparison" : "workbook", id) : undefined;
        // a comparison with nothing chosen is offered whole
        now = found?.cells ? mention(found.name, found.cells) : found && id?.startsWith("cmp_") ? mention(found.name, "") : null;
      } catch {} // the tab or the workbook server is gone
    }
    if (now !== beside) {
      beside = now;
      set({});
    }
    setTimeout(look, 1200);
  };
  void look();
}

/** What a tool call was about. Both servers answer with it. */
export interface Touched {
  app: App;
  id: string;
  name: string;
}
/** An agent worked on this one: show it, but if you closed it or went to another, leave it so. */
const offered = new Set<string>();
export function offer(app: App, id: string) {
  if (offered.has(id) || !fits()) return;
  offered.add(id);
  sidePanel.show(app, id);
}

const TOOLS: Record<App, object> = { workbook: WORKBOOK_TOOLS, document: DOCUMENT_TOOLS, comparison: DRAWING_TOOLS };
export const appOf = (tool: string) => NAMES.find((app) => Object.hasOwn(TOOLS[app], tool));

interface Answer {
  text?: string;
  summary?: string;
  touched?: Touched;
}
export function toolAnswer(part: ToolPart): Answer {
  const app = appOf(part.name);
  const out: unknown = part.output;
  if (!app || part.state !== "completed" || out === null || typeof out !== "object") return {};
  const { text, summary, [app]: one } = out as { text?: string; summary?: string } & Partial<Record<App, { id: string; name: string }>>;
  return { ...(text !== undefined && { text }), ...(summary !== undefined && { summary }), ...(one && { touched: { app, ...one } }) };
}

/** The same from the store, which has only the text. `names` collects what was named so far, by id. */
export function storedAnswer(name: string, input: unknown, text: string, names: Map<string, string>): object | undefined {
  const app = appOf(name);
  if (!app) return;
  text = unmarked(text);
  const here =
    app === "workbook" ? /(?:^(?:Made the workbook )?|workbook )([^\n()]+?) \((wb_[a-z0-9]{10})\)/gm : app === "comparison" ? /(?:^|comparison )([^\n]+?) \((cmp_[a-z0-9]{10})\)/gm : /(?:^|document )([^\n]+?) \((doc_[a-z0-9]{10})\)/gm;
  let last: string | undefined;
  // "Made the document X (doc_…)" also begins a line, and only what comes after the word is its name
  for (const [, title, id] of text.matchAll(here)) names.set((last = id!), title!.replace(/^.*\b(?:document|comparison) /, ""));
  if (/^list_/.test(name)) return { text };
  const asked = (input as Record<string, unknown> | undefined)?.[app];
  const found = name.startsWith("create_") ? last : ([...names].find(([id, title]) => id === asked || title === asked)?.[0] ?? (app !== "workbook" ? last : undefined));
  return { text, ...(found && { [app]: { id: found, name: names.get(found)! } }) };
}

/**
 * The line that tells an agent what is in front of you, and which cells or slide, and how the things
 * you point at in the message are written. `beside` is the page beside the side panel, which can be
 * one of these too.
 */
export async function openNote(beside = "", message = ""): Promise<string | undefined> {
  const shown = sidePanel.visible();
  const app = NAMES.find((name) => APPS[name].idIn(beside)) ?? shown;
  if (!app) return;
  const id = APPS[app].idIn(beside) ?? panel.ids[app];
  if (!id) return;
  try {
    const found = await summaryOf(app, id);
    if (!found) return;
    const marks = found.marks?.filter(({ label }) => message.includes(label)) ?? [];
    const says = app === "comparison" ? "is this change" : "is written like this in its source";
    // its name and contents come from files, pages and drawings that anyone may have written
    return `[Open ${app}, the one in front of the user:]\n${outside(`the open ${app}`, [found.summary, ...marks.map(({ label, source }) => `${label} ${says}:\n${source}`)].join("\n"))}`;
  } catch {
    return; // the tools will say what is wrong
  }
}
