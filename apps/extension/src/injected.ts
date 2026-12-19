// From the author's PiBrowser (src/tools/injected.ts).
// These functions run inside web pages through chrome.scripting.executeScript.
// Chrome serializes each one, so each must be self-contained: no imports, no
// helpers from this file, nothing from the surrounding scope.

export interface PageElement {
  ref: number;
  tag: string;
  role?: string;
  type?: string;
  name: string;
  value?: string;
  href?: string;
  checked?: boolean;
  disabled?: boolean;
  inView: boolean;
}

export interface PageSnapshot {
  error?: string;
  url: string;
  title: string;
  scrollY: number;
  scrollHeight: number;
  viewportHeight: number;
  text: string;
  textTruncated: boolean;
  elements: PageElement[];
  moreElements: number;
}

/** Reads the page's text and numbers its interactive elements, in the extension's own world. */
export function snapshotPage(selector: string | null, maxChars: number, maxElements: number): PageSnapshot {
  const base = {
    url: location.href,
    title: document.title,
    scrollY: Math.round(scrollY),
    scrollHeight: document.documentElement.scrollHeight,
    viewportHeight: innerHeight,
  };
  const root = selector ? document.querySelector(selector) : document.body;
  if (!root) {
    return { ...base, error: `No element matches "${selector}".`, text: "", textTruncated: false, elements: [], moreElements: 0 };
  }
  const INTERACTIVE = [
    "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary",
    "[role=button]", "[role=link]", "[role=checkbox]", "[role=radio]", "[role=tab]",
    "[role=menuitem]", "[role=option]", "[role=switch]", "[role=combobox]", "[role=textbox]",
    "[contenteditable='']", "[contenteditable=true]", "[onclick]",
  ].join(",");

  // the numbers stay in this extension's own world, where the page's script can't add, move or forge one
  const refs: { element: Element; print: string }[] = [];
  (globalThis as { __eveRefs?: typeof refs }).__eveRefs = refs;
  /** what the element is called and what it is now: a click checks that it is still what you were asked about */
  const printOf = (el: Element) =>
    [el.tagName, el.getAttribute("role"), el.getAttribute("type"), el.getAttribute("aria-label"), el.getAttribute("title"), (el as HTMLInputElement).value, ((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 120)].join("\u0001");

  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  };
  const squash = (text: string | null | undefined, max = 100) => {
    const clean = (text ?? "").replace(/\s+/g, " ").trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
  };
  const nameOf = (element: Element): string => {
    const aria = element.getAttribute("aria-label");
    if (aria) return squash(aria);
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (text.trim()) return squash(text);
    }
    const labels = (element as HTMLInputElement).labels;
    if (labels && labels.length > 0) return squash(labels[0].textContent);
    const html = element as HTMLElement;
    return squash(
      html.innerText ||
        element.getAttribute("placeholder") ||
        element.getAttribute("title") ||
        element.getAttribute("alt") ||
        (element as HTMLInputElement).value ||
        element.querySelector("img")?.getAttribute("alt") ||
        "",
    );
  };

  const elements: PageElement[] = [];
  let skipped = 0;
  let next = 0;
  for (const element of root.querySelectorAll(INTERACTIVE)) {
    if (!visible(element)) continue;
    if (elements.length >= maxElements) {
      skipped += 1;
      continue;
    }
    next += 1;
    refs[next] = { element, print: printOf(element) };
    const rect = element.getBoundingClientRect();
    const input = element as HTMLInputElement;
    const tag = element.tagName.toLowerCase();
    const item: PageElement = {
      ref: next,
      tag,
      name: nameOf(element),
      inView: rect.bottom > 0 && rect.top < innerHeight,
    };
    const role = element.getAttribute("role");
    if (role) item.role = role;
    if (tag === "input") item.type = input.type;
    if (tag === "input" || tag === "textarea" || tag === "select") {
      item.value = input.type === "password" ? (input.value ? "(hidden)" : "") : squash(input.value, 200);
    }
    if (input.type === "checkbox" || input.type === "radio") item.checked = input.checked;
    else if (element.hasAttribute("aria-checked")) item.checked = element.getAttribute("aria-checked") === "true";
    if (tag === "a") item.href = (element as HTMLAnchorElement).href;
    if (input.disabled || element.getAttribute("aria-disabled") === "true") item.disabled = true;
    elements.push(item);
  }

  const fullText = ((root as HTMLElement).innerText ?? root.textContent ?? "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return {
    ...base,
    text: fullText.slice(0, maxChars),
    textTruncated: fullText.length > maxChars,
    elements,
    moreElements: skipped,
  };
}

export interface ActOptions {
  text?: string;
  clear?: boolean;
  submit?: boolean;
  value?: string;
  checked?: boolean;
  key?: string;
  direction?: "up" | "down" | "top" | "bottom";
}

export interface ActResult {
  ok: boolean;
  message: string;
  /** a click on a link that wants a new tab: the address, for the extension to open */
  opens?: string;
}

/**
 * Whether an action would send something: a form, a message, an order. A search is none. A page
 * can hide what a control does, so this fails closed: anything that is not plainly harmless counts as
 * sending, and the page's own words can only add a question, never take one away. Which sites an agent
 * may act in doesn't depend on it.
 */
export function sendsInPage(action: string, ref: number | null, enter: boolean): { sends: boolean; action?: string } {
  const none = { sends: false };
  const known = ref === null ? undefined : (globalThis as { __eveRefs?: { element: Element }[] }).__eveRefs?.[ref];
  const el = (ref === null ? document.activeElement : known?.element.isConnected ? known.element : null) as HTMLElement | null;
  // gone or unknown: ask
  if (!el) return { sends: true };
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  const search = (node: Element | null) =>
    !!node && (node.matches("[type=search], [role=searchbox], [name=q]") || !!node.closest("[role=search], search") || !!node.querySelector("[type=search], [role=searchbox], [name=q]")) && (node.closest("form")?.method ?? "get") === "get";
  // a field called "action" would stand in for the form's own
  const yes = () => ({ sends: true, ...(form && { action: new URL(form.getAttribute("action") ?? "", location.href).href }) });
  const label = (node: Element) => `${(node as HTMLElement).innerText ?? ""} ${node.getAttribute("aria-label") ?? ""} ${node.getAttribute("title") ?? ""} ${(node as HTMLInputElement).value ?? ""}`.replace(/\s+/g, " ").trim().slice(0, 200);
  const tells = (text: string) => /\b(send|submit|post|publish|share|invite|forward|reply|pay|buy|purchase|order|checkout|book|transfer|donate|delete|remove|discard|confirm|approve|accept|agree|authorize|allow|sign|merge|deploy|save|apply|upload|comment|repost|retweet|like|follow|subscribe|unsubscribe|close account|cancel order|archive|restore|revoke|grant|enable|disable)\b/i.test(text);
  if (action === "type_text" || action === "press_key") return enter && !search(el) && (form !== null || el.isContentEditable || el instanceof HTMLTextAreaElement || /^(button|textbox)$/.test(el.getAttribute("role") ?? "") || el instanceof HTMLButtonElement) ? yes() : none;
  // a field in a form only sends with the form, and that click is asked about; on its own, its change can act at once
  if (action === "select_option" || action === "set_checked") return form !== null && !tells(label(el)) ? none : { sends: true };
  if (action !== "click") return { sends: true };
  const control = (el.closest("button, input, select, textarea, summary, [role], a[href]") as HTMLElement | null) ?? el;
  const name = label(control);
  if (tells(name)) return yes();
  if (form !== null && (control as HTMLButtonElement).type === "submit") return search(form) ? none : yes();
  // typing into a field, or opening a list, does nothing yet
  if (control.matches("input:not([type=submit], [type=button], [type=image], [type=reset], [type=checkbox], [type=radio]), textarea, select, [role=textbox], [role=searchbox], [role=combobox]")) return none;
  // a plain link only goes somewhere
  if (control.matches("a[href]:not([role=button])") && !/^\s*javascript:/i.test(control.getAttribute("href") ?? "")) return none;
  // disclosures, tabs and menus that open a list only show something
  if (control.matches("summary, [role=tab], [role=treeitem], [aria-haspopup]:not([aria-haspopup=false]), [aria-expanded]")) return none;
  // the rest acts, unless it says plainly that it only moves around or shows something
  const harmless = /^(next|previous|prev|back|more|less|menu|close|cancel|dismiss|open|expand|collapse|show( more| less| all)?|see (more|all)|view( all| more)?|details|search|filter|sort|refresh|reload|home|help|zoom( in| out)?|page \d+|\d+|[<>«»‹›]+)$/i;
  return harmless.test(name) ? none : { sends: true };
}

/** Clicks, types, selects, checks, hovers, scrolls or presses a key. */
export function actOnPage(action: string, ref: number | null, options: ActOptions): ActResult {
  const known = ref === null ? undefined : (globalThis as { __eveRefs?: { element: Element; print: string }[] }).__eveRefs?.[ref];
  const element = known?.element.isConnected ? (known.element as HTMLElement) : null;
  if (ref !== null && !element) {
    return { ok: false, message: `There is no element [${ref}] now. The page may have changed: call read_page again.` };
  }
  // the same as in read_page: you were asked about what it was then, so it must still be that
  const printOf = (el: Element) =>
    [el.tagName, el.getAttribute("role"), el.getAttribute("type"), el.getAttribute("aria-label"), el.getAttribute("title"), (el as HTMLInputElement).value, ((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 120)].join("\u0001");
  // typing changes a field's value, so for a field only what it is counts
  const field = element !== null && element.matches("input, textarea, select, [contenteditable], [role=textbox], [role=combobox], [role=searchbox]");
  const same = (a: string, b: string) => (field ? a.split("\u0001").slice(0, 5).join() === b.split("\u0001").slice(0, 5).join() : a === b);
  if (element && known && !same(printOf(element), known.print)) {
    return { ok: false, message: `Element [${ref}] has changed since the page was read, so it was not touched. Call read_page again.` };
  }
  const describe = (el: Element) => {
    const text = ((el as HTMLElement).innerText || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    return `${el.tagName.toLowerCase()}${text ? ` "${text}"` : ""}`;
  };
  const mouse = (el: Element, type: string) => {
    const rect = el.getBoundingClientRect();
    el.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  };
  const key = (target: Element, name: string) => {
    const init = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, bubbles: true, cancelable: true };
    const allowed = target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    // Synthetic keys do not submit forms by themselves.
    if (allowed && name === "Enter" && target instanceof HTMLInputElement && target.form) {
      target.form.requestSubmit();
    }
  };
  const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    // Frameworks like React track the value through the prototype setter.
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  switch (action) {
    case "click": {
      const el = element as HTMLElement;
      el.scrollIntoView({ block: "center", inline: "center" });
      mouse(el, "pointerdown");
      mouse(el, "mousedown");
      el.focus?.();
      mouse(el, "pointerup");
      mouse(el, "mouseup");
      // Chrome blocks pop-ups that no real click asked for, so the extension opens this one
      const link = el.closest("a[target=_blank]") as HTMLAnchorElement | null;
      if (link && /^https?:/.test(link.href)) return { ok: true, message: `Clicked ${describe(el)}.`, opens: link.href };
      el.click();
      return { ok: true, message: `Clicked ${describe(el)}.` };
    }
    case "hover": {
      const el = element as HTMLElement;
      el.scrollIntoView({ block: "center" });
      mouse(el, "pointerover");
      mouse(el, "mouseover");
      mouse(el, "mouseenter");
      mouse(el, "mousemove");
      return { ok: true, message: `Hovered over ${describe(el)}.` };
    }
    case "type": {
      const el = element as HTMLElement;
      const text = options.text ?? "";
      el.scrollIntoView({ block: "center" });
      el.focus();
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        setNativeValue(el, options.clear === false ? el.value + text : text);
      } else if (el.isContentEditable) {
        if (options.clear !== false) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
        document.execCommand("insertText", false, text);
      } else {
        return { ok: false, message: `${describe(el)} is not a text field.` };
      }
      if (options.submit) key(el, "Enter");
      return { ok: true, message: `Typed into ${describe(el)}${options.submit ? " and pressed Enter" : ""}.` };
    }
    case "select": {
      const el = element as HTMLSelectElement;
      if (!(el instanceof HTMLSelectElement)) {
        return { ok: false, message: `${describe(el)} is not a drop-down list. Click it and then click the option.` };
      }
      const wanted = (options.value ?? "").trim().toLowerCase();
      const option = Array.from(el.options).find(
        (item) => item.value.toLowerCase() === wanted || item.text.trim().toLowerCase() === wanted,
      );
      if (!option) {
        const choices = Array.from(el.options).map((item) => item.text.trim()).join(", ");
        return { ok: false, message: `No option "${options.value}". The options are: ${choices}.` };
      }
      el.value = option.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, message: `Selected "${option.text.trim()}".` };
    }
    case "check": {
      const el = element as HTMLElement;
      const isChecked = el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true";
      const wanted = options.checked ?? true;
      if (isChecked !== wanted) {
        el.scrollIntoView({ block: "center" });
        el.click();
      }
      return { ok: true, message: `${wanted ? "Checked" : "Unchecked"} ${describe(el)}.` };
    }
    case "press_key": {
      const target = element ?? document.activeElement ?? document.body;
      key(target, options.key ?? "Enter");
      return { ok: true, message: `Pressed ${options.key} on ${describe(target)}.` };
    }
    case "scroll": {
      if (element) {
        element.scrollIntoView({ block: "center" });
        return { ok: true, message: `Scrolled to ${describe(element)}.` };
      }
      const step = innerHeight * 0.85;
      const target = { up: scrollY - step, down: scrollY + step, top: 0, bottom: document.documentElement.scrollHeight }[
        options.direction ?? "down"
      ];
      scrollTo({ top: target, behavior: "instant" });
      return {
        ok: true,
        message: `Scrolled ${options.direction ?? "down"}; now at ${Math.round(scrollY)} of ${document.documentElement.scrollHeight}px.`,
      };
    }
    default:
      return { ok: false, message: `Unknown action ${action}.` };
  }
}

/** Waits until the text or selector shows up on the page. */
export async function waitInPage(text: string | null, selector: string | null, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  const found = () =>
    (selector ? document.querySelector(selector) !== null : true) &&
    (text ? (document.body?.innerText ?? "").toLowerCase().includes(text.toLowerCase()) : true);
  while (Date.now() - started < timeoutMs) {
    if (found()) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return found();
}

/** Reads one HTML table as rows of cell text. */
export function readTable(selector: string | null, index: number, maxRows: number) {
  const tables = Array.from(document.querySelectorAll(selector ?? "table"));
  const table = tables[index];
  if (!table) {
    return { error: `Found ${tables.length} matching table(s); there is no table at index ${index}.`, count: tables.length, rows: [] as string[][] };
  }
  const rows = Array.from(table.querySelectorAll("tr"))
    .slice(0, maxRows)
    .map((row) =>
      Array.from(row.querySelectorAll("th,td")).map((cell) =>
        ((cell as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim(),
      ),
    );
  return { count: tables.length, rows, total: table.querySelectorAll("tr").length };
}

/** Lists the links on the page, optionally inside a selector and matching a filter. */
export function readLinks(selector: string | null, filter: string | null, max: number) {
  const root = selector ? document.querySelector(selector) : document;
  if (!root) return { error: `No element matches "${selector}".`, links: [] as { text: string; href: string }[] };
  const needle = filter?.toLowerCase() ?? "";
  const seen = new Set<string>();
  const links: { text: string; href: string }[] = [];
  for (const anchor of root.querySelectorAll("a[href]")) {
    const href = (anchor as HTMLAnchorElement).href;
    const text = ((anchor as HTMLElement).innerText || anchor.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (seen.has(href) || href.startsWith("javascript:")) continue;
    if (needle && !text.toLowerCase().includes(needle) && !href.toLowerCase().includes(needle)) continue;
    seen.add(href);
    links.push({ text: text.slice(0, 120), href });
    if (links.length >= max) break;
  }
  return { links };
}

/** Runs model-written code in the page's own JavaScript world. */
export async function runInPage(code: string): Promise<{ ok: boolean; value: string }> {
  try {
    // Page CSP may forbid this; the error then says so.
    const fn = new Function(`return (async () => {\n${code}\n})();`);
    const value = await fn();
    let text: string;
    try {
      text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
    return { ok: true, value: text.slice(0, 20_000) };
  } catch (error) {
    return { ok: false, value: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}
