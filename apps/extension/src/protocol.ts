/** What the chat page (apps/web/src/browser/bridge.ts) and this extension say to each other. */

/** `tab_id` is the tab to act on; without one, the web page you looked at last. */
export type Params = Record<string, unknown> & {
  tab_id?: number;
  /** the site you allowed this for; if the tab has gone to another one meanwhile, nothing happens */
  site?: string;
};

/** Where an action would happen: the chat page asks for it before it lets the agent act (its gate.ts). */
export interface Place {
  site: string;
  title: string;
  /** it would send a form, a message or an order */
  sends: boolean;
  /** the form goes to this other site */
  to?: string;
  /** a workbook, document or drawing comparison: they share Eve Chat's site, so the path decides */
  own?: boolean;
}
/** Your Windchill: the address you said yes to, and an open page that looks like one. */
export interface Servers {
  trusted: string[];
  found?: string;
}

/**
 * Windchill can only be read. The extension refuses everything else, so neither the model nor "Full
 * access" gets past it. To allow changes set this to false, rebuild, and reload the extension.
 */
export const WINDCHILL_READ_ONLY: boolean = true;

/** A call, a sign of life while a long one runs, or: load yourself again from the disk. */
export type Request = { id: number; tool: string; params: Params } | { ping: true } | { update: true };

export interface Reply {
  /** for the model */
  text: string;
  /** for the person: one short line in the past tense */
  summary: string;
  /** the tab this happened in, which the next call acts on */
  tab?: number;
  /** the site that tab shows now */
  site?: string;
  /** what each ref on the page is, such as: button "Search" */
  refs?: Record<number, string>;
  /** a JPEG, in base64 */
  image?: string;
}

export type Response = { hello: string } | { id: number; reply: Reply } | { id: number; error: string };
