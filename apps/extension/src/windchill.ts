/** Runs inside a Windchill tab, so it is sent there as text and can't use anything outside its body. */

export type Job =
  | { kind: "request"; method: string; domain: string; path: string; options?: Record<string, string | number | boolean>; body?: unknown }
  /** every row, following Windchill's pages */
  | { kind: "all"; domain: string; path: string; options?: Record<string, string | number | boolean> }
  | { kind: "schema"; domain: string; entity?: string };

/**
 * Calls Windchill REST Services with the session this tab is signed in with: no token or password
 * leaves the browser. Windchill REST conventions: the CSRF_NONCE header on writes, options after the
 * navigation path.
 */
export async function inWindchill(job: Job, max: number): Promise<{ ok: boolean; value: string }> {
  const app = /^\/[^/]+/.exec(location.pathname)?.[0] ?? "/Windchill";
  const root = `${location.origin}${app}/servlet/odata`;

  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    // a path like ../../x must not lead out of the REST services
    if (!new URL(url, location.href).href.startsWith(`${root}/`)) throw new Error(`Not a Windchill REST address: ${url}`);
    const res = await fetch(url, { credentials: "same-origin", ...init, headers: { Accept: "application/json", ...init.headers } });
    if (res.status === 401 || (res.redirected && !res.url.startsWith(root))) throw new Error("Windchill didn't accept the session. Ask the user to sign in again in the Windchill tab.");
    if (res.ok) return res;
    const text = await res.text();
    let message = text.slice(0, 600);
    try {
      message = JSON.parse(text).error.message;
      if (typeof message !== "string") message = JSON.stringify(message);
    } catch {}
    throw new Error(`Windchill answered ${res.status}: ${message || res.statusText}`);
  };
  const json = async (res: Response) => {
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Windchill sent a web page instead of data. The session may have ended: ask the user to sign in again in the Windchill tab.");
    }
  };
  const address = (domain: string, path: string, options: Record<string, unknown> = {}) => {
    const query = Object.entries(options)
      .filter(([, value]) => value !== undefined && value !== null && value !== "")
      .map(([name, value]) => `$${name.replace(/^\$/, "")}=${encodeURIComponent(String(value))}`)
      .join("&");
    return `${root}/${domain}/${path.replace(/^\/+/, "")}${query && `${path.includes("?") ? "&" : "?"}${query}`}`;
  };

  let nonce: Promise<Record<string, string>> | undefined;
  const csrf = () =>
    (nonce ??= (async () => {
      const res = await call(`${root}/PTC/GetCSRFToken()`);
      const token = await json(res);
      const value = token?.NonceValue ?? res.headers.get("CSRF_NONCE");
      if (!value) throw new Error("Windchill gave no CSRF token, so nothing can be changed.");
      return { [token?.NonceKey ?? "CSRF_NONCE"]: String(value) };
    })());

  const wc = {
    /** One answer: an entity, or { value: [...] }. */
    get: async (domain: string, path: string, options?: Record<string, unknown>) => json(await call(address(domain, path, options))),
    /** Every row, following Windchill's pages. A path to one entity gives that one. */
    all: async (domain: string, path: string, options?: Record<string, unknown>) => {
      const rows: unknown[] = [];
      let url: string | undefined = address(domain, path, options);
      const seen = new Set<string>();
      while (url) {
        // a server that keeps sending the next page, empty or the same, is not followed for ever
        if (seen.has(url) || seen.size >= 1000) throw new Error("Windchill kept sending more pages, so this was stopped. Use a filter.");
        seen.add(url);
        const page: { value?: unknown[]; "@odata.nextLink"?: string } = await json(await call(url));
        if (!Array.isArray(page?.value)) return [page];
        for (const row of page.value) rows.push(row);
        if (rows.length > 50_000) throw new Error("That is more than 50,000 rows. Use a filter.");
        const next: string | undefined = page["@odata.nextLink"];
        url = next && new URL(next, url).href;
      }
      return rows;
    },
    /** POST, PATCH, PUT or DELETE, with the CSRF token. */
    send: async (method: string, domain: string, path: string, body?: unknown) =>
      json(
        await call(address(domain, path), {
          method,
          headers: { ...(await csrf()), ...(body !== undefined && { "Content-Type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      ),
  };

  const schema = async (domain: string, entity?: string) => {
    const xml = new DOMParser().parseFromString(await (await call(`${root}/${domain}/$metadata`, { headers: { Accept: "application/xml" } })).text(), "application/xml");
    const all = (tag: string, within: Document | Element = xml) => [...within.getElementsByTagNameNS("*", tag)];
    const name = (el: Element) => el.getAttribute("Name") ?? "";
    const short = (type: string | null) => (type ?? "").replace(/(?:[\w]+\.)+/g, "");
    const action = (a: Element) => {
      const given = all("Parameter", a).slice(a.getAttribute("IsBound") === "true" ? 1 : 0);
      return `${name(a)}(${given.map((x) => `${name(x)}: ${short(x.getAttribute("Type"))}`).join(", ")})`;
    };
    const actions = [...all("Action"), ...all("Function")];
    const boundTo = (a: Element) => (a.getAttribute("IsBound") === "true" ? (all("Parameter", a)[0]?.getAttribute("Type") ?? "") : "");
    if (!entity) {
      const sets = all("EntitySet").map((s) => `${name(s)} (${short(s.getAttribute("EntityType"))})`);
      const free = actions.filter((a) => !boundTo(a)).map(action);
      return `Entity sets of ${domain}, with their entity type:\n${sets.join("\n")}\n\nActions without an entity:\n${free.join("\n") || "none"}`;
    }
    const set = all("EntitySet").find((s) => name(s) === entity);
    const wanted = set ? short(set.getAttribute("EntityType")) : entity;
    const types = [...all("EntityType"), ...all("ComplexType")];
    const lines: string[] = [];
    const seen = new Set<string>();
    for (let type = types.find((t) => name(t) === wanted); type; ) {
      seen.add(name(type));
      lines.push(`${name(type)}${type.localName === "ComplexType" ? " (complex type)" : ""}`);
      for (const x of all("Property", type)) lines.push(`  ${name(x)}: ${short(x.getAttribute("Type"))}${x.getAttribute("Nullable") === "false" ? ", required" : ""}`);
      for (const x of all("NavigationProperty", type)) lines.push(`  -> ${name(x)}: ${short(x.getAttribute("Type"))}`);
      const base = short(type.getAttribute("BaseType"));
      type = seen.has(base) ? undefined : types.find((t) => name(t) === base);
    }
    if (!lines.length) throw new Error(`${domain} has no "${entity}". Call windchill_schema without an entity to see its entity sets.`);
    const bound = actions.filter((a) => [...seen].some((t) => new RegExp(`[.(]${t}\\)?$`).test(boundTo(a)))).map((a) => `  ${a.getAttribute("Name")}: ${boundTo(a).startsWith("Collection") ? "on the set" : "on one entity"}, ${action(a)}`);
    return `${lines.join("\n")}\n\nActions on it:\n${bound.join("\n") || "  none"}`;
  };

  try {
    let value: unknown;
    if (job.kind === "schema") value = await schema(job.domain, job.entity);
    else if (job.kind === "all") value = { value: await wc.all(job.domain, job.path, job.options) };
    else value = job.method === "GET" ? await wc.get(job.domain, job.path, job.options) : await wc.send(job.method, job.domain, job.path, job.body);
    const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "(nothing returned)");
    return { ok: true, value: text.length > max ? `${text.slice(0, max)}\n…(${text.length - max} more characters left out. Ask for fewer rows with top, or fewer fields with select.)` : text };
  } catch (error) {
    return { ok: false, value: error instanceof Error ? error.message : String(error) };
  }
}
