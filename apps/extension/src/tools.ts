import { type ActOptions, actOnPage, type PageElement, readLinks, readTable, runInPage, sendsInPage, snapshotPage, waitInPage } from "./injected";
import { siteOf } from "../../workbook/shared/guard";
import { ourAddress } from "../../workbook/shared/hosts";
import { type Params, type Place, type Reply, type Servers, WINDCHILL_READ_ONLY } from "./protocol";
import { inWindchill, type Job } from "./windchill";

// PiBrowser's tools, for two places. In the side panel the agent sits beside the page it works on, so
// it acts on the tab you see. As a tab of its own it acts on the last one you saw, and new tabs open
// behind the chat.

/** Where Eve Chat is: a tab, or the side panel of a window. */
export interface Home {
  tab: number | undefined;
  panel: number | undefined;
}

type Tab = chrome.tabs.Tab & { id: number };
interface Context {
  home: Home;
  /** the tab to act on */
  tab: () => Promise<Tab>;
}
// biome-ignore lint/suspicious/noExplicitAny: the model's arguments, checked against each tool's schema in the chat page
type Tool = (params: any, context: Context) => Promise<Reply>;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const web = (url: string | undefined) => /^(https?|file):/i.test(url ?? "");

/** Any Eve Chat page, also one that shows another chat than the one asking. */
/** Eve Chat is the root of one of its addresses (workbook/shared/hosts.ts); the workbooks, documents and drawings beside it are not. */
const EVE_CHAT = new RegExp(`^${ourAddress("")}(\\/(?!(?:workbook|documents|drawings)(?:[/?#]|$))|$)`);
const eveChat = (url: string | undefined) => EVE_CHAT.test(url ?? "");
/** The workbooks, documents and drawing comparisons: the agent's own pages, read without asking. */
const SIDE_APP = new RegExp(`^${ourAddress("")}\\/(workbook|documents|drawings)(?:[/?#]|$)`);
const sideApp = (url: string | undefined) => SIDE_APP.test(url ?? "");
/** What may be done with another Eve Chat page. Not clicking: that could answer its approval questions. */
const LOOKING = new Set(["working_tab", "list_tabs", "switch_tab", "read_page", "screenshot", "scroll", "wait_for", "extract_table", "extract_links"]);

/** Pages Chrome never lets an extension script. */
const restricted = (url: string) =>
  !web(url) || /^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i.test(url) || /\.pdf([?#]|$)/i.test(url);

const describe = (tab: chrome.tabs.Tab, marks = "") => {
  const url = tab.url || tab.pendingUrl || "";
  return `[${tab.id}]${marks}${restricted(url) ? " (restricted)" : ""} ${tab.title || "(no title)"} — ${url}`;
};
const nameOf = (tab: chrome.tabs.Tab) => tab.title || tab.url || "a page";

/** Only web pages: no javascript:, data: or chrome: addresses. */
function checkUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error(`"${text}" is not a web address.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Only http and https addresses can be opened, not ${url.protocol}`);
  return url.href;
}

/** Until the tab has finished loading, or 15 seconds. */
async function loaded(id: number): Promise<void> {
  const end = Date.now() + 15_000;
  await sleep(300); // a click may start a navigation a moment later
  while (Date.now() < end) {
    const tab = await chrome.tabs.get(id).catch(() => undefined);
    if (!tab || tab.status === "complete") return;
    await sleep(200);
  }
}

/** Runs `func` inside the page. It is sent as text, so it can't use anything outside its own body. */
async function inPage<Args extends unknown[], Result>(
  tabId: number,
  func: (...args: Args) => Result,
  args: Args,
  world: `${chrome.scripting.ExecutionWorld}` = "ISOLATED",
): Promise<Awaited<Result>> {
  const results = await chrome.scripting
    .executeScript({ target: { tabId }, func: func as (...args: unknown[]) => Result, args, world: world as chrome.scripting.ExecutionWorld })
    .catch((error: Error) => {
      throw new Error(`Cannot reach this page: ${error.message}. Chrome keeps extensions out of chrome:// pages, the Chrome Web Store and its PDF viewer.`);
    });
  return results[0]?.result as Awaited<Result>;
}

/** The page beside the panel, or the web page you looked at last. */
async function lastViewed({ tab, panel }: Home): Promise<Tab | undefined> {
  const other = (t: chrome.tabs.Tab) => t.id !== undefined && !eveChat(t.url);
  if (panel) {
    const [front] = await chrome.tabs.query({ active: true, windowId: panel });
    if (front?.id !== undefined) return front as Tab; // it can be another chat
  }
  const windowId = panel ?? (await chrome.tabs.get(tab!)).windowId;
  const tabs = (await chrome.tabs.query({})).filter((t) => other(t) && web(t.url));
  const recent = (a: chrome.tabs.Tab, b: chrome.tabs.Tab) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
  return (tabs.filter((t) => t.windowId === windowId).sort(recent)[0] ?? tabs.sort(recent)[0]) as Tab | undefined;
}

/** By its address it could be one, but any site can have such an address. */
const isWindchill = (url: string | undefined) => /^https?:\/\/[^/]+\/Windchill(\/|$)/i.test(url ?? "");
/** The servers you said are yours. Only there does the agent read, so a false one gets no questions and gives no answers. */
const trusted = async (): Promise<string[]> => ((await chrome.storage.local.get("windchill")).windchill as string[] | undefined) ?? [];
const originOf = (url: string | undefined) => new URL(url ?? "").origin;
const windchillTabs = async () => (await chrome.tabs.query({})).filter((t) => t.id && isWindchill(t.url)).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));

/** What could change something through the page. Reading, scrolling and following an address still work. */
const CHANGING = new Set(["click", "type_text", "select_option", "set_checked", "press_key", "run_script"]);
/** Any page of a server that has Windchill open, on any port: they share the session. */
async function guardWindchill(tool: string, tab: Tab) {
  if (!WINDCHILL_READ_ONLY || !CHANGING.has(tool)) return;
  const host = (url: string) => new URL(url).hostname;
  const servers = [...(await windchillTabs()).map((t) => t.url!), ...(await trusted())].map(host);
  if (isWindchill(tab.url) || (tab.url && servers.includes(host(tab.url))))
    throw new Error("Windchill is read-only here, so its pages can't be clicked, typed into or scripted. Use windchill_query, or tell the user how to do it themselves.");
}

/** The Windchill tab used last: its session is the one the agent works with. */
async function windchillTab(): Promise<Tab> {
  const mine = await trusted();
  const tab = (await windchillTabs()).find((t) => mine.includes(originOf(t.url)));
  if (!tab) throw new Error("No Windchill tab is open. Ask the user to open Windchill in a tab of this browser and sign in.");
  return tab as Tab;
}

async function windchill(job: Job, summary: string, max = 24_000): Promise<Reply> {
  const { id } = await windchillTab();
  if (WINDCHILL_READ_ONLY && job.kind === "request" && job.method !== "GET") throw new Error("Windchill is read-only here. Nothing was changed.");
  const result = await inPage(id, inWindchill, [job, max]);
  if (!result) throw new Error("The Windchill tab did not answer. It may have moved to another page.");
  if (!result.ok) throw new Error(result.value);
  return { text: result.value, summary };
}

async function act(ctx: Context, action: string, ref: number | null, options: ActOptions): Promise<Reply> {
  const tab = await ctx.tab();
  const result = await inPage(tab.id, actOnPage, [action, ref, options]);
  if (!result?.ok) throw new Error(result?.message ?? "The page did not answer.");
  const summary = result.message.replace(/\.$/, "");
  if (result.opens) {
    const opened = await open(checkUrl(result.opens), ctx);
    return { text: `${result.message} It opened a new tab, and your tools act on that one now: ${describe(opened)}`, summary, tab: opened.id };
  }
  // clicks and Enter can start a navigation or redraw the page
  if (action === "click" || action === "press_key" || options.submit) await loaded(tab.id);
  const now = await chrome.tabs.get(tab.id).catch(() => undefined);
  const moved = now?.url && now.url !== tab.url ? ` The tab is now at ${describe(now)}` : "";
  return { text: result.message + moved, summary, tab: tab.id };
}

/** Beside the panel the new tab comes to the front; otherwise it opens behind the chat. */
async function open(url: string, { home }: Context): Promise<Tab> {
  const chat = home.panel ? undefined : await chrome.tabs.get(home.tab!);
  const tab = await chrome.tabs.create(
    chat ? { url, active: false, index: chat.index + 1, windowId: chat.windowId, openerTabId: chat.id } : { url, windowId: home.panel },
  );
  await loaded(tab.id!);
  return (await chrome.tabs.get(tab.id!)) as Tab;
}

const elementName = (el: PageElement) => `${el.role ?? el.type ?? (el.tag === "a" ? "link" : el.tag)}${el.name ? ` "${el.name}"` : ""}`;

function elementLine(el: PageElement): string {
  const parts = [`[${el.ref}]`, el.role ?? el.tag];
  if (el.type) parts.push(`type=${el.type}`);
  if (el.name) parts.push(JSON.stringify(el.name));
  if (el.value) parts.push(`value=${JSON.stringify(el.value)}`);
  if (el.checked !== undefined) parts.push(el.checked ? "checked" : "unchecked");
  if (el.disabled) parts.push("disabled");
  if (el.href) parts.push(`-> ${el.href}`);
  if (!el.inView) parts.push("(off screen)");
  return parts.join(" ");
}

function markdownTable(rows: string[][]): string {
  if (rows.length === 0) return "(empty table)";
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => (row[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
  return [line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
}

/** Without what follows the "?": that can be a key or a search, and the agent needs neither to find a tab. */
const listed = (tab: chrome.tabs.Tab) => ({ ...tab, url: (tab.url || tab.pendingUrl || "").replace(/[?#].*$/s, "") });

/** As the server will read it, so that %47etCSRFToken is caught too. */
const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const TOOLS: Record<string, Tool> = {
  /** Not a tool for the model: where a call would act, for the question before it. */
  place: async ({ tool, ref, enter }, ctx) => {
    const tab = await ctx.tab();
    const site = siteOf(tab.url);
    const { sends, action } =
      /^(click|type_text|press_key|select_option|set_checked)$/.test(tool) && !restricted(tab.url ?? "")
        ? ((await inPage(tab.id, sendsInPage, [tool, ref ?? null, enter === true]).catch(() => undefined)) ?? { sends: true, action: undefined })
        : { sends: false, action: undefined };
    const to = action === undefined ? site : siteOf(action);
    const place: Place = { site, title: nameOf(tab).slice(0, 80), sends, ...(to !== site && { to }), ...(sideApp(tab.url) && { own: true }) };
    return { text: JSON.stringify(place), summary: "", tab: tab.id };
  },
  /** Nor this one: which Windchill is yours. The chat page asks you, and says here what you answered. */
  windchill_servers: async ({ trust, forget }) => {
    if (forget) await chrome.storage.local.remove("windchill");
    else if (trust) await chrome.storage.local.set({ windchill: [...new Set([...(await trusted()), originOf(trust)])] });
    const mine = await trusted();
    const open = (await windchillTabs()).map((t) => originOf(t.url));
    const found = open.some((o) => mine.includes(o)) ? undefined : open[0];
    return { text: JSON.stringify({ trusted: mine, ...(found && { found }) } satisfies Servers), summary: "" };
  },

  /** Not a tool for the model: what its tools would act on, told with each message. */
  working_tab: async (_, ctx) => {
    const tab = await ctx.tab();
    return { text: describe(tab), summary: nameOf(tab), tab: tab.id, site: siteOf(tab.url) };
  },

  list_tabs: async (_, ctx) => {
    const tabs = await chrome.tabs.query({});
    const working = await ctx.tab().catch(() => undefined);
    const text = tabs.map((t) => describe(listed(t), t.id === ctx.home.tab ? " (this chat)" : (t.id === working?.id ? " (working tab)" : "") + (eveChat(t.url) ? " (an Eve Chat page, read only)" : ""))).join("\n");
    return { text, summary: `Listed ${tabs.length} tab${tabs.length === 1 ? "" : "s"}` };
  },

  open_tab: async ({ url }, ctx) => {
    const tab = await open(checkUrl(url), ctx);
    return { text: `Opened ${describe(tab)}`, summary: `Opened ${nameOf(tab)}`, tab: tab.id, site: siteOf(tab.url) };
  },

  navigate: async ({ url, action = url ? "go" : "reload" }, ctx) => {
    const { id } = await ctx.tab();
    if (action === "go") {
      if (!url) throw new Error("Give a url to go to.");
      await chrome.tabs.update(id, { url: checkUrl(url) });
    } else if (action === "back") await chrome.tabs.goBack(id);
    else if (action === "forward") await chrome.tabs.goForward(id);
    else await chrome.tabs.reload(id);
    await loaded(id);
    const tab = await chrome.tabs.get(id);
    return { text: `Now at ${describe(tab)}`, summary: `Went to ${nameOf(tab)}`, tab: id, site: siteOf(tab.url) };
  },

  switch_tab: async ({ show }, ctx) => {
    const tab = await ctx.tab();
    if (show || ctx.home.panel) {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return { text: `Your tools now act on ${describe(tab)}`, summary: `Switched to ${nameOf(tab)}`, tab: tab.id };
  },

  close_tab: async (_, ctx) => {
    const tab = await ctx.tab();
    await chrome.tabs.remove(tab.id);
    return { text: `Closed ${describe(tab)}`, summary: `Closed ${nameOf(tab)}` };
  },

  read_page: async ({ selector, max_text = 12_000, max_elements = 250 }, ctx) => {
    const { id } = await ctx.tab();
    const page = await inPage(id, snapshotPage, [selector || null, max_text, max_elements]);
    if (page.error) throw new Error(page.error);
    const text = [
      `Title: ${page.title}`,
      `URL: ${page.url}`,
      `Scroll: ${page.scrollY} of ${page.scrollHeight}px (viewport ${page.viewportHeight}px)`,
      "",
      "Interactive elements — act on them by ref:",
      ...page.elements.map(elementLine),
      ...(page.moreElements ? [`…and ${page.moreElements} more. Pass a selector to read one part of the page.`] : []),
      "",
      "Page text:",
      page.text,
      ...(page.textTruncated ? ["…(text cut off; pass a selector to read more)"] : []),
    ].join("\n");
    return { text, summary: `Read ${page.title || page.url}`, tab: id, refs: Object.fromEntries(page.elements.map((el) => [el.ref, elementName(el)])) };
  },

  click: ({ ref }, ctx) => act(ctx, "click", ref, {}),
  type_text: ({ ref, text, clear, submit }, ctx) => act(ctx, "type", ref, { text, clear, submit }),
  select_option: ({ ref, value }, ctx) => act(ctx, "select", ref, { value }),
  set_checked: ({ ref, checked }, ctx) => act(ctx, "check", ref, { checked }),
  hover: ({ ref }, ctx) => act(ctx, "hover", ref, {}),
  press_key: ({ key, ref }, ctx) => act(ctx, "press_key", ref ?? null, { key }),
  scroll: ({ direction, ref }, ctx) => act(ctx, "scroll", ref ?? null, { direction }),

  wait_for: async ({ text, selector, seconds = 10 }, ctx) => {
    const ms = Math.min(Math.max(seconds, 0.5), 30) * 1000;
    if (!text && !selector) {
      await sleep(ms);
      return { text: `Waited ${ms / 1000} seconds.`, summary: `Waited ${ms / 1000}s` };
    }
    const { id } = await ctx.tab();
    const what = text ? `"${text}"` : selector;
    if (!(await inPage(id, waitInPage, [text ?? null, selector ?? null, ms]))) throw new Error(`${what} did not appear within ${ms / 1000} seconds.`);
    return { text: `${what} is on the page.`, summary: `Waited for ${what}`, tab: id };
  },

  screenshot: async (_, ctx) => {
    const tab = await ctx.tab();
    // Chrome can only capture the tab in front, so it comes forward for a moment
    const [front] = tab.active ? [] : await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (!tab.active) {
      await chrome.tabs.update(tab.id, { active: true });
      await sleep(400);
    }
    try {
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 70 });
      return { text: `Screenshot of ${describe(tab)}`, summary: `Took a screenshot of ${nameOf(tab)}`, tab: tab.id, image: url.slice(url.indexOf(",") + 1) };
    } finally {
      if (front?.id) await chrome.tabs.update(front.id, { active: true }).catch(() => {});
    }
  },

  extract_table: async ({ selector, index = 0, max_rows = 200 }, ctx) => {
    const { id } = await ctx.tab();
    const result = await inPage(id, readTable, [selector || null, index, max_rows]);
    if (result.error) throw new Error(result.error);
    const cut = result.total && result.total > result.rows.length ? `\n\n(${result.rows.length} of ${result.total} rows)` : "";
    return {
      text: `Table ${index} of ${result.count}:\n\n${markdownTable(result.rows)}${cut}`,
      summary: `Extracted a table of ${result.rows.length} rows`,
      tab: id,
    };
  },

  extract_links: async ({ selector, filter, max = 100 }, ctx) => {
    const { id } = await ctx.tab();
    const result = await inPage(id, readLinks, [selector || null, filter || null, max]);
    if (result.error) throw new Error(result.error);
    const text = result.links.map((link) => `- [${link.text || "(no text)"}](${link.href})`).join("\n");
    return { text: text || "No links found.", summary: `Extracted ${result.links.length} links`, tab: id };
  },

  windchill_schema: ({ domain, entity }) => windchill({ kind: "schema", domain, ...(entity && { entity }) }, `Looked up ${domain}${entity ? ` ${entity}` : ""}`),
  /** `all` and `max` come from the chat page: every row, for a file or the sandbox instead of the model. */
  windchill_query: ({ domain, path, all, max, tab_id: _, ...options }) =>
    // the token that lets a request change things is the session's own, never the model's
    /GetCSRFToken|CSRF_NONCE/i.test(decoded(`${String(domain)}/${String(path)}`))
      ? Promise.reject(new Error("That is Windchill's change token, which the agent may not read."))
      : windchill(all ? { kind: "all", domain, path, options } : { kind: "request", method: "GET", domain, path, options }, `Queried ${domain} ${path}`, max),
  windchill_change: ({ method, domain, path, body }) => {
    if (!["POST", "PATCH", "PUT", "DELETE"].includes(method)) throw new Error("method must be POST, PATCH, PUT or DELETE.");
    return windchill({ kind: "request", method, domain, path, ...(body !== undefined && { body }) }, `${method} ${domain} ${path}`);
  },

  run_script: async ({ code }, ctx) => {
    const { id } = await ctx.tab();
    const result = await inPage(id, runInPage, [code], "MAIN");
    if (!result.ok) throw new Error(result.value);
    return { text: result.value || "(no result)", summary: "Ran a script on the page", tab: id };
  },
};

export async function run(name: string, params: Params, home: Home): Promise<Reply> {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool) throw new Error(`The Eve Chat extension has no tool "${name}". Reload it on chrome://extensions.`);
  return tool(params, {
    home,
    tab: async () => {
      // acting on the chat itself could close it, or press its own buttons
      const tab = params.tab_id === undefined ? await lastViewed(home) : await chrome.tabs.get(params.tab_id).catch(() => undefined);
      if (tab && tab.id === home.tab) throw new Error("That tab is this chat. Pick another one from list_tabs, or open one.");
      if (eveChat(tab?.url) && !LOOKING.has(name)) throw new Error("That tab is an Eve Chat page: you can read it, but not act on it. To go somewhere, use open_tab.");
      if (params.site !== undefined && tab && siteOf(tab.url) !== params.site) throw new Error(`The tab has gone to another site, ${siteOf(tab.url)}, so nothing was done. Look where it is now.`);
      if (tab?.id) {
        await guardWindchill(name, tab as Tab);
        return tab as Tab;
      }
      throw new Error(params.tab_id === undefined ? "No web page is open. Use open_tab." : `There is no tab ${params.tab_id} any more. Call list_tabs.`);
    },
  });
}
