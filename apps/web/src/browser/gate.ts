import { siteOf, sitesOf, wrote } from "@eve-chat/workbook/guard";
import type { Place } from "../../../extension/src/protocol";

/**
 * What the Browser agent may do without asking. A page, a document or a Windchill object can talk
 * the model into anything, so this doesn't look at why it wants something, only at where: your yes
 * is for one site. The extension checks again that the tab still shows that site.
 */

/** "ask": before each action. "full": once for each site. Both ask before something is sent, and before a script. */
export type Access = "ask" | "full";

/** What you allowed in this chat. */
export interface Grants {
  /** addresses you wrote yourself: they can't carry anything that you don't know of */
  typed: string[];
  /** sites whose pages it may read */
  read: string[];
  /** sites it may click, type and go around in */
  act: string[];
}
/** Not a site: in `read`, a yes to listing your tabs. */
export const ALL_TABS = "(your open tabs)";
export const nothing = (): Grants => ({ typed: [], read: [], act: [] });

/** They only look, but a tab can be your mail. */
const READING = new Set(["read_page", "screenshot", "extract_table", "extract_links", "scroll", "hover", "wait_for", "switch_tab"]);
const ACTING = new Set(["close_tab", "click", "type_text", "select_option", "set_checked", "press_key"]);

/** Calls that happen in a tab, so it matters which site that shows. */
export const inTab = (name: string, args: Record<string, unknown>) =>
  (READING.has(name) && !(name === "wait_for" && !args.text && !args.selector)) || ACTING.has(name) || name === "run_script" || (name === "navigate" && !args.url);
export const opens = (name: string, args: Record<string, unknown>) => (name === "open_tab" || name === "navigate") && typeof args.url === "string";

export interface Question {
  prompt: string;
  /** show the call's own words below it */
  whole?: boolean;
  /** "Always allow" is offered, for this site */
  always?: string;
  /** what a yes is good for, besides this one call */
  yes?: Partial<Pick<Grants, "read" | "act">>;
}

/** The question to ask before a call, if any. `does` says what it does, such as: Click button "Send". */
export function questionFor(name: string, args: Record<string, unknown>, place: Place | undefined, { typed, read, act }: Grants, access: Access, does: string): Question | undefined {
  if (name === "run_script") return { prompt: `Run this script on ${place!.site}?`, whole: true };
  if (name === "windchill_change") return { prompt: `${does}?`, whole: true };
  // every tab's title and address: your mail, your HR system, your intranet
  if (name === "list_tabs") return read.includes(ALL_TABS) ? undefined : { prompt: "Let the agent see the titles and addresses of all your open tabs, in this chat?", yes: { read: [ALL_TABS] } };

  if (opens(name, args)) {
    const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(String(args.url)) ? String(args.url) : `https://${args.url}`;
    const site = siteOf(address);
    if (wrote(typed, address) || act.includes(site)) return;
    return { prompt: `Open ${site || "this address"}?`, whole: true, always: site, yes: { read: [site] } };
  }
  if (!place || !inTab(name, args)) return;

  // the workbooks, documents and drawings share Eve Chat's site, so the extension says which tab is one of them
  const { site, title, sends, to, own } = place;
  if (READING.has(name)) {
    if (own || [...read, ...act, ...sitesOf(typed)].includes(site)) return;
    return { prompt: `Read your tab “${title}” on ${site || "a page without an address"}?`, yes: { read: [site] } };
  }
  const long = name === "type_text" && String(args.text ?? "").length > 80;
  if (sends) return { prompt: `${does} on ${site}? ${to ? `It sends the form to another site: ${to}` : "This can send something"}.`, whole: long, yes: { read: [site] } };
  if (act.includes(site)) return;
  return access === "full"
    ? { prompt: `Let the agent click and type on ${site} in this chat? First: ${does}`, whole: long, yes: { read: [site], act: [site] } }
    : { prompt: `${does} on ${site}?`, whole: long, always: site, yes: { read: [site] } };
}

export const withGrant = (now: Grants, more: Partial<Grants>): Grants => ({
  typed: [...new Set([...now.typed, ...(more.typed ?? [])])].slice(-200),
  read: [...new Set([...now.read, ...(more.read ?? [])])],
  act: [...new Set([...now.act, ...(more.act ?? [])])],
});
