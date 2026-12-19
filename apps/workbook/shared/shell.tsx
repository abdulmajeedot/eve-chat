import { ChevronDownIcon, HistoryIcon, type LucideIcon, PlusIcon, SearchIcon, Trash2Icon, TriangleAlertIcon, UploadIcon, XIcon } from "lucide-react";
import { type DragEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, EVE_CHAT } from "./page.ts";
import "@fontsource-variable/inter";
import "./shell.css";

/**
 * What the workbooks' page and the documents' page have in common: the list by day, the tabs, opening
 * files, and how they get along with Eve Chat when they are beside a chat.
 */
export interface Item {
  id: string;
  name: string;
  updated: string;
}

const params = new URLSearchParams(location.search);
/** Beside a chat in Eve Chat. */
export const embedded = params.has("embed") && parent !== window;
/** Says what you look at, and with it whatever else Eve Chat should know. */
export const tellParent = (shown: { id: string; name: string; cells?: string | undefined } | null) => toParent({ shown });
export const toParent = (message: object) => {
  if (embedded && document.referrer) parent.postMessage(message, new URL(document.referrer).origin);
};

// Ctrl+K is Eve Chat's finder, also while this page has focus beside it
if (embedded)
  addEventListener(
    "keydown",
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      e.stopPropagation();
      toParent({ find: true });
    },
    true,
  );

/** Eve Chat's colours and font, by the names shell.css gives them. */
const PAINTS = ["page", "side", "text", "soft", "line", "hover", "accent", "accent-text", "font"] as const;
type Paints = Partial<Record<(typeof PAINTS)[number], string>>;
const paintsKey = (dark: boolean) => `eve-theme-${dark ? "dark" : "light"}`;

/** What Eve Chat last sent for this mode: on its own the page looks as it did beside the chat. */
function remembered(dark: boolean): Paints {
  try {
    return JSON.parse(localStorage.getItem(paintsKey(dark)) ?? "{}") as Paints;
  } catch {
    return {};
  }
}

/** Only known names, and only values that are a colour (or for `font`, a font). */
function cleaned(sent: unknown): Paints {
  const out: Paints = {};
  if (!sent || typeof sent !== "object") return out;
  for (const k of PAINTS) {
    const v = (sent as Record<string, unknown>)[k];
    if (typeof v === "string" && v.length < 300 && CSS.supports(k === "font" ? "font-family" : "color", v)) out[k] = v;
  }
  return out;
}

function paint(dark: boolean) {
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  const paints = cleaned(remembered(dark));
  for (const k of PAINTS) {
    const v = paints[k];
    if (v) root.style.setProperty(`--${k}`, v);
    else root.style.removeProperty(`--${k}`);
  }
}

const system = matchMedia("(prefers-color-scheme: dark)");
const firstDark = params.has("theme") ? params.get("theme") === "dark" : system.matches;
// before anything is drawn, so a page beside the chat doesn't flash in other colours
paint(firstDark);

/** Eve Chat says which theme it has, light or dark and its colours; on its own the page follows the system. */
function useDark(): boolean {
  const [dark, setDark] = useState(firstDark);
  const [told, setTold] = useState(0);
  useEffect(() => {
    const change = () => params.has("theme") || embedded || setDark(system.matches);
    const heard = (e: MessageEvent) => {
      if (e.source !== parent || !embedded || typeof e.data?.dark !== "boolean") return;
      if ("colors" in e.data) {
        try {
          localStorage.setItem(paintsKey(e.data.dark), JSON.stringify(cleaned(e.data.colors)));
        } catch {}
      }
      setDark(e.data.dark);
      setTold((n) => n + 1);
    };
    system.addEventListener("change", change);
    addEventListener("message", heard);
    // listening now: ask for the colours
    toParent({ theme: true });
    return () => {
      system.removeEventListener("change", change);
      removeEventListener("message", heard);
    };
  }, []);
  useLayoutEffect(() => paint(dark), [dark, told]);
  return dark;
}

const idNow = () => /^\/([a-z]+_[a-z0-9]{10})$/.exec(location.pathname.slice(import.meta.env.BASE_URL.length - 1))?.[1] ?? null;

const recall = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};
/** The panel in Eve Chat has its own tabs. */
const TABS = embedded ? "tabs-embedded" : "tabs";
const savedTabs = (): string[] => {
  const saved = recall(TABS)?.split(",").filter(Boolean) ?? [];
  const id = idNow();
  return id && !saved.includes(id) ? [...saved, id] : saved;
};

/** With room the list is a sidebar; with less, as beside a chat, it drops down from the tab bar. */
const wide = matchMedia("(min-width: 900px)");
const useWide = () =>
  useSyncExternalStore(
    (on) => {
      wide.addEventListener("change", on);
      return () => wide.removeEventListener("change", on);
    },
    () => wide.matches,
  );

export interface ShellProps<T extends Item> {
  /** where the API has them, such as "workbooks" */
  path: string;
  one: string;
  many: string;
  Icon: LucideIcon;
  /** in the list */
  iconOf: (item: T) => LucideIcon;
  /** what you can open, such as ".xlsx" */
  accept: string;
  /** `all` has every file when `multiple` lets you pick or drop several at once */
  onFile: (file: File, all: File[]) => Promise<T>;
  multiple?: boolean;
  /** without it there is no button for a new one */
  onNew?: () => Promise<T>;
  /** shown when none is open */
  hint: string;
  signedOut: string;
  onClosed?: (id: string) => void;
  /** `onSidebar` is null where the list is in the tab bar instead */
  children: (shown: { id: string; dark: boolean; sidebar: boolean; onSidebar: (() => void) | null; onRenamed: () => void; onClose: () => void }) => ReactNode;
}

export function Shell<T extends Item>(p: ShellProps<T>) {
  const { path, Icon, onNew } = p;
  const title = p.many.charAt(0).toUpperCase() + p.many.slice(1);
  const dark = useDark();
  const [id, setId] = useState(idNow);
  const [tabs, setTabs] = useState(savedTabs);
  const [all, setAll] = useState<T[]>();
  const [problem, setProblem] = useState<string>();
  const [opening, setOpening] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);
  const [over, setOver] = useState(false);
  const [sidebar, setSidebar] = useState(() => wide.matches && recall("sidebar") !== "closed");
  const roomy = useWide();
  // more room: the sidebar as you left it; less: the list waits in the tab bar
  const was = useRef(roomy);
  useEffect(() => {
    if (was.current === roomy) return;
    was.current = roomy;
    setSidebar(roomy && recall("sidebar") !== "closed");
  }, [roomy]);
  useEffect(() => {
    if (roomy || !sidebar) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setSidebar(false);
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [roomy, sidebar]);

  const go = useCallback((next: string | null) => {
    if (next !== idNow()) history.pushState(null, "", `${import.meta.env.BASE_URL}${next ?? ""}${location.search}`);
    setId(next);
    if (next) setTabs((open) => (open.includes(next) ? open : [...open, next]));
    if (!wide.matches) setSidebar(false);
  }, []);
  useEffect(() => {
    const back = () => {
      const at = idNow();
      setId(at);
      if (at) setTabs((open) => (open.includes(at) ? open : [...open, at]));
    };
    // an agent works on this one
    const told = (e: MessageEvent) => {
      if (embedded && e.source === parent && typeof e.data?.open === "string") go(e.data.open);
    };
    addEventListener("popstate", back);
    addEventListener("message", told);
    return () => {
      removeEventListener("popstate", back);
      removeEventListener("message", told);
    };
  }, [go]);
  useEffect(() => remember(TABS, tabs.join(",")), [tabs]);

  const refresh = useCallback(() => {
    api<T[]>(path).then(
      (list) => {
        setAll(list);
        setSignedOut(false);
      },
      (e: object) => setSignedOut("signedOut" in e), // the open one says when there is no connection
    );
  }, [path]);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [refresh, id]);
  // deleted ones lose their tab; the one you look at says so itself
  useEffect(() => {
    if (all) setTabs((open) => (open.every((tab) => tab === id || all.some((m) => m.id === tab)) ? open : open.filter((tab) => tab === id || all.some((m) => m.id === tab))));
  }, [all, id]);
  useEffect(() => {
    if (id) return;
    document.title = title;
    tellParent(null);
  }, [id, title]);

  const close = (tab: string) => {
    const at = tabs.indexOf(tab);
    if (tab === id) go(tabs[at + 1] ?? tabs[at - 1] ?? null);
    setTabs((open) => open.filter((other) => other !== tab));
    p.onClosed?.(tab);
  };
  const attempt = (work: Promise<T>, name?: string) => {
    setProblem(undefined);
    setOpening(name);
    work
      .then((made) => {
        setAll((list) => list && [made, ...list.filter((m) => m.id !== made.id)]);
        go(made.id);
      })
      .catch((e: Error) => setProblem(e.message))
      .finally(() => setOpening(undefined));
  };
  const create = onNew && (() => attempt(onNew()));
  const open = (files: File[]) => {
    const all = p.multiple ? files : files.slice(0, 1);
    if (all[0]) attempt(p.onFile(all[0], all), all.length > 1 ? `${all.length} files` : all[0].name);
  };
  const remove = (gone: string) =>
    api(`${path}/${gone}`, { method: "DELETE" }).then(
      () => {
        close(gone);
        refresh();
      },
      (e: Error) => setProblem(e.message),
    );
  const toggle = () => {
    if (wide.matches) remember("sidebar", sidebar ? "closed" : "open");
    setSidebar(!sidebar);
  };
  const drag = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(false);
      open([...e.dataTransfer.files]);
    },
  };

  return (
    <div className="app" data-over={over || undefined} {...drag}>
      {(sidebar || !id) && (
        <Sidebar {...p} title={title} all={all} current={id} drop={!roomy && !!id} onOpen={go} onNew={create} onFile={open} onRemove={(gone) => void remove(gone)} />
      )}
      {sidebar && id && !roomy && <button type="button" className="shade" aria-label="Close the list" onClick={toggle} />}
      <div className="main">
        {tabs.length > 0 && (
          <nav className="tabs" aria-label={`Open ${p.many}`}>
            {!roomy && id && (
              <button type="button" className="lead" aria-expanded={sidebar} aria-label={`All ${p.many}`} title={`All ${p.many}`} onClick={toggle}>
                <Icon />
                <span>{title}</span>
                <ChevronDownIcon className="chev" />
              </button>
            )}
            {tabs.map((tab) => {
              const item = all?.find((m) => m.id === tab);
              const name = item?.name ?? "…";
              const Own = item ? p.iconOf(item) : Icon;
              return (
                <div key={tab} className="tab" data-active={tab === id || undefined} onAuxClick={(e) => e.button === 1 && close(tab)}>
                  <button type="button" aria-current={tab === id ? "page" : undefined} title={name} onClick={() => go(tab)}>
                    <Own />
                    <span>{name}</span>
                  </button>
                  <button type="button" className="close" aria-label={`Close ${name}`} onClick={() => close(tab)}>
                    <XIcon />
                  </button>
                </div>
              );
            })}
            {create && (
              <button type="button" className="icon" aria-label={`New ${p.one}`} title={`New ${p.one}`} onClick={create}>
                <PlusIcon />
              </button>
            )}
          </nav>
        )}
        {problem && <Notice onClose={() => setProblem(undefined)}>{problem}</Notice>}
        {opening && <Notice role="status">Opening {opening}…</Notice>}
        {signedOut && (
          <Notice>
            <a href={EVE_CHAT} target="_blank" rel="noreferrer">
              Sign in to Eve Chat
            </a>{" "}
            {p.signedOut}
          </Notice>
        )}
        {id ? (
          p.children({ id, dark, sidebar: roomy && sidebar, onSidebar: roomy ? toggle : null, onRenamed: refresh, onClose: () => close(id) })
        ) : (
          <div className="empty">
            <Icon />
            <p>{p.hint}</p>
          </div>
        )}
      </div>
    </div>
  );
}

export function Notice({ role = "alert", onClose, children }: { role?: "alert" | "status"; onClose?: () => void; children: ReactNode }) {
  return (
    <p className="notice" role={role}>
      <TriangleAlertIcon /> <span>{children}</span>
      {onClose && (
        <button type="button" className="icon" aria-label="Close this note" onClick={onClose}>
          <XIcon />
        </button>
      )}
    </p>
  );
}

const DAY = 86_400_000;
/** As in IronCalc's own app. */
function groups<T extends Item>(all: T[]): [string, T[]][] {
  const midnight = new Date().setHours(0, 0, 0, 0);
  const of = (m: T) => {
    const at = Date.parse(m.updated);
    return at >= midnight ? "Today" : at >= midnight - DAY ? "Yesterday" : at >= midnight - 30 * DAY ? "Last 30 days" : "Older";
  };
  return ["Today", "Yesterday", "Last 30 days", "Older"].map((label): [string, T[]] => [label, all.filter((m) => of(m) === label)]).filter(([, list]) => list.length);
}

const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
};

interface SidebarProps<T extends Item> {
  one: string;
  many: string;
  title: string;
  accept: string;
  multiple?: boolean | undefined;
  iconOf: (item: T) => LucideIcon;
  all: T[] | undefined;
  current: string | null;
  /** dropped down from the tab bar, over the page */
  drop: boolean;
  onOpen: (id: string) => void;
  onNew: (() => void) | undefined;
  onFile: (files: File[]) => void;
  onRemove: (id: string) => void;
}

function Sidebar<T extends Item>(p: SidebarProps<T>) {
  const [query, setQuery] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const wanted = query.trim().toLowerCase();
  const found = p.all?.filter((m) => m.name.toLowerCase().includes(wanted));
  const upload = `Open a file (${p.accept.replace(/,/g, ", ")})`;
  return (
    <aside className="sidebar" data-alone={p.current === null || undefined} data-drop={p.drop || undefined} aria-label={p.title}>
      <header>
        <h1>{p.title}</h1>
        <button type="button" className="icon" aria-label={upload} title={upload} onClick={() => picker.current?.click()}>
          <UploadIcon />
        </button>
        {p.onNew && (
          <button type="button" className="icon" aria-label={`New ${p.one}`} title={`New ${p.one}`} onClick={p.onNew}>
            <PlusIcon />
          </button>
        )}
        <input
          ref={picker}
          type="file"
          accept={p.accept}
          multiple={p.multiple}
          hidden
          onChange={(e) => {
            p.onFile([...(e.currentTarget.files ?? [])]);
            e.currentTarget.value = "";
          }}
        />
      </header>
      <label className="search">
        <SearchIcon />
        <input type="search" placeholder="Search" aria-label={`Search ${p.many}`} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
      </label>
      <div className="list">
        {found?.length === 0 && <p>{wanted ? "Nothing found." : "None yet."}</p>}
        {groups(found ?? []).map(([label, list]) => (
          <section key={label}>
            <h2>{label}</h2>
            <ul>
              {list.map((m) => {
                const Icon = p.iconOf(m);
                return (
                  <li key={m.id} data-active={m.id === p.current || undefined}>
                    <button type="button" className="open" title={`${m.name}, changed ${ago(m.updated)}`} onClick={() => p.onOpen(m.id)}>
                      <Icon />
                      <span>{m.name}</span>
                    </button>
                    <Remove name={m.name} onRemove={() => p.onRemove(m.id)} />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}

/** Asks once more in its own place. */
function Remove({ name, onRemove }: { name: string; onRemove: () => void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const timer = setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(timer);
  }, [sure]);
  return (
    <button type="button" className={sure ? "icon sure" : "icon"} aria-label={sure ? `Yes, delete ${name}` : `Delete ${name}`} title="Delete" onClick={() => (sure ? onRemove() : setSure(true))}>
      {sure ? "Delete?" : <Trash2Icon />}
    </button>
  );
}

/** Its name, which you can type over. */
export function Name({ label, name, onName }: { label: string; name: string; onName: (name: string) => void }) {
  const [text, setText] = useState(name);
  const done = () => (text.trim() && text.trim() !== name ? onName(text.trim()) : setText(name));
  return (
    <input
      className="title"
      aria-label={label}
      value={text}
      size={Math.max(8, text.length)}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(name);
      }}
    />
  );
}

/** A button with a menu under it. `children` is told how to close it. */
export function Menu({ label, icon, open, onOpen, onClose, children }: { label: string; icon: ReactNode; open: boolean; onOpen: () => void; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => box.current?.contains(e.target as Node) || closing.current();
    const key = (e: KeyboardEvent) => e.key === "Escape" && closing.current();
    // a press in a frame doesn't arrive here, but the page loses the focus to it
    const away = () => closing.current();
    addEventListener("pointerdown", press, true);
    addEventListener("keydown", key);
    addEventListener("blur", away);
    return () => {
      removeEventListener("pointerdown", press, true);
      removeEventListener("keydown", key);
      removeEventListener("blur", away);
    };
  }, [open]);
  return (
    <div className="dropdown" ref={box}>
      <button type="button" className="icon" aria-label={label} aria-expanded={open} title={label} onClick={open ? onClose : onOpen}>
        {icon}
      </button>
      {open && <div className="menu">{children}</div>}
    </div>
  );
}

export interface Version {
  id: string;
  at: string;
  before: string;
}
/** Copies from before each request to an agent. `at` is where the API has the item, such as workbooks/wb_1. */
export function History({ at }: { at: string }) {
  const [versions, setVersions] = useState<Version[]>();
  const [failed, setFailed] = useState<string>();
  const close = () => {
    setVersions(undefined);
    setFailed(undefined);
  };
  return (
    <Menu label="History" icon={<HistoryIcon />} open={versions !== undefined} onOpen={() => void api<Version[]>(`${at}/versions`).then(setVersions, close)} onClose={close}>
      {failed && <p role="alert">{failed}</p>}
      {versions?.length === 0 && <p>An agent's changes can be undone here. There are none yet.</p>}
      {versions?.map((v) => (
        <button key={v.id} type="button" title="Go back to this version" onClick={() => void api(`${at}/versions/${v.id}/restore`, { method: "POST" }).then(close, (e: unknown) => setFailed(`That version couldn't be restored: ${e instanceof Error ? e.message : String(e)}`))}>
          <span>Before “{v.before}”</span>
          <small>{ago(v.at)}</small>
        </button>
      ))}
    </Menu>
  );
}
