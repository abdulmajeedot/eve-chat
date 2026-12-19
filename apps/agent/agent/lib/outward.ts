import { addressesIn, siteOf, wrote } from "@eve-chat/workbook/guard";
import { defineState } from "eve/context";

/**
 * web_fetch is the only way out that Eve has, and an address can carry anything away:
 * https://example.com/?all-your-prices. So once there is something to carry, an address that you
 * didn't write yourself waits for your yes.
 */
const chat = defineState("eve-chat.outward", () => ({
  /** the addresses you wrote */
  typed: [] as string[],
  /** a workbook, a document, a file or a long text of yours is in this chat */
  own: false,
  /** where it has read pages */
  sites: [] as string[],
}));

/** A text this long is more likely something you pasted than a question. */
const PASTED = 600;

export function heard({ texts, files, beside }: { texts: string[]; files: boolean; beside: boolean }) {
  const own = files || beside || texts.some((t) => t.length > PASTED);
  const typed = texts.flatMap(addressesIn);
  if (own || typed.length) chat.update((now) => ({ ...now, own: now.own || own, typed: [...new Set([...now.typed, ...typed])].slice(-200) }));
}
export const sawOwn = () => void (chat.get().own || chat.update((now) => ({ ...now, own: true })));
export const sawSite = (url: string) => void chat.update((now) => ({ ...now, sites: [...new Set([...now.sites, siteOf(url)])] }));

/** Without anything of yours only the first page is free, and more of the same site: a page can ask for what you said. */
export function mustAsk(url: string): boolean {
  const { typed, own, sites } = chat.get();
  if (wrote(typed, url)) return false;
  return own || (sites.length > 0 && !sites.includes(siteOf(url)));
}
