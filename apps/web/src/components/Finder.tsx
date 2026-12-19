import { type LucideIcon, FileSpreadsheetIcon, FileTextIcon, LayersIcon, MessageSquareIcon, PanelLeftIcon, PanelRightCloseIcon, PresentationIcon, SearchIcon, SquarePenIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Chat, chatKey } from "~/lib/chats";
import { type App, APPS, sidePanel } from "~/lib/panel";
import { ago, cn } from "~/lib/utils";

/** One thing to jump to. */
interface Row {
  key: string;
  icon: LucideIcon;
  label: string;
  /** shown dim after the label */
  detail?: string | undefined;
  /** at the end of the row */
  end?: ReactNode;
  run: () => void;
}
interface Item {
  id: string;
  name: string;
  updated: string;
  kind?: string;
  drawings?: unknown[];
}

const ORDER: App[] = ["workbook", "document", "comparison"];
const iconOf = (app: App, item: Item): LucideIcon => (app === "workbook" ? FileSpreadsheetIcon : app === "comparison" ? LayersIcon : item.kind === "page" ? FileTextIcon : PresentationIcon);

/** What each side app has, newest first. One that is not running has nothing. */
async function listed(app: App, signal: AbortSignal): Promise<Item[]> {
  try {
    const res = await fetch(APPS[app].api, { credentials: "include", signal });
    if (!res.ok) return [];
    const all = (await res.json()) as Item[];
    return Array.isArray(all) ? all.filter((it) => typeof it?.id === "string" && typeof it.name === "string").sort((a, b) => b.updated.localeCompare(a.updated)) : [];
  } catch {
    return [];
  }
}

const matches = (text: string, words: string[]) => {
  const low = text.toLowerCase();
  return words.every((w) => low.includes(w));
};

/**
 * Ctrl+K: one box to jump to a recent chat or anything the side apps have, and a few actions. Typing
 * narrows every group at once; arrows move, Enter opens, Esc closes.
 */
export function Finder(p: { open: boolean; onClose: () => void; chats: Chat[] | null; current: string | null; onChat: (id: string | null) => void; onChats: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Partial<Record<App, Item[]>>>({});
  const [at, setAt] = useState(0);

  useEffect(() => {
    const it = dialog.current!;
    if (!p.open) return it.close();
    setQuery("");
    setAt(0);
    it.showModal();
    input.current?.focus();
    // fresh each time: the agent may have made one since
    const stop = new AbortController();
    const timeout = setTimeout(() => stop.abort(), 3000);
    for (const app of ORDER) void listed(app, stop.signal).then((found) => setItems((all) => ({ ...all, [app]: found })));
    return () => {
      clearTimeout(timeout);
      stop.abort();
    };
  }, [p.open]);

  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const some = words.length > 0;
    const close = (then: () => void) => () => {
      p.onClose();
      then();
    };
    const out: { title: string; rows: Row[] }[] = [];
    const shown = sidePanel.get();
    for (const app of ORDER) {
      const rows = (items[app] ?? [])
        .filter((it) => matches(`${it.name} ${it.id}`, words))
        .slice(0, some ? 8 : 4)
        .map(
          (it): Row => ({
            key: `${app}:${it.id}`,
            icon: iconOf(app, it),
            label: it.name,
            detail: shown.open === app && shown.ids[app] === it.id ? "Open" : app === "comparison" && it.drawings ? `${it.drawings.length} drawings` : app === "document" ? (it.kind === "page" ? "Page" : "Presentation") : undefined,
            end: ago(it.updated),
            run: close(() => sidePanel.show(app, it.id)),
          }),
        );
      if (rows.length) out.push({ title: APPS[app].title, rows });
    }
    const actions: Row[] = [
      { key: "new", icon: SquarePenIcon, label: "New chat", end: "Ctrl+Shift+O", run: close(() => p.onChat(null)) },
      { key: "chats", icon: PanelLeftIcon, label: "Show or hide the chat list", end: "Ctrl+B", run: close(p.onChats) },
      ...ORDER.map((app): Row => ({ key: `app:${app}`, icon: app === "workbook" ? FileSpreadsheetIcon : app === "document" ? PresentationIcon : LayersIcon, label: `${shown.open === app ? "Hide" : "Show"} ${APPS[app].title.toLowerCase()}`, run: close(() => sidePanel.toggle(app)) })),
      ...(shown.kept.length ? [{ key: "close", icon: PanelRightCloseIcon, label: "Close the side apps", run: close(sidePanel.close) }] : []),
    ].filter((a) => matches(a.label, words));
    if (actions.length) out.push({ title: "Actions", rows: actions });
    const chats = (p.chats ?? [])
      .filter((c) => matches(c.title ?? "Untitled", words))
      .slice(0, some ? 10 : 6)
      .map(
        (c): Row => ({
          key: `chat:${c.id}`,
          icon: MessageSquareIcon,
          label: c.title || "Untitled",
          detail: chatKey(c) === p.current ? "This chat" : undefined,
          end: ago(c.updated_at),
          run: close(() => p.onChat(chatKey(c))),
        }),
      );
    if (chats.length) out.push({ title: "Recent chats", rows: chats });
    // with nothing typed, the chats come first: they are what you go back to most
    if (!some) out.sort((a, b) => Number(b.title === "Recent chats") - Number(a.title === "Recent chats"));
    return out;
  }, [items, query, p]);

  const rows = groups.flatMap((g) => g.rows);
  const chosen = Math.min(at, rows.length - 1);
  useEffect(() => {
    list.current?.querySelector(`[data-at="${chosen}"]`)?.scrollIntoView({ block: "nearest" });
  }, [chosen]);

  let n = 0;
  return (
    <dialog
      ref={dialog}
      aria-label="Jump to"
      onClose={p.onClose}
      onCancel={(e) => {
        e.preventDefault();
        p.onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && p.onClose()}
      className="fixed inset-x-0 top-[12vh] mx-auto w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border bg-popover p-0 text-popover-foreground shadow-2xl outline-none backdrop:bg-black/30"
    >
      <div className="flex items-center gap-2 border-b px-3">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (rows.length) setAt((chosen + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              rows[chosen]?.run();
            }
          }}
          placeholder="Jump to a chat, workbook, deck or comparison…"
          aria-controls="finder-list"
          aria-activedescendant={rows.length ? `finder-${chosen}` : undefined}
          role="combobox"
          aria-expanded
          className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <kbd className="rounded-md border px-1.5 py-0.5 text-[11px] text-muted-foreground">Esc</kbd>
      </div>
      <div ref={list} id="finder-list" role="listbox" className="max-h-[min(28rem,60vh)] overflow-y-auto p-1.5">
        {groups.map((g) => (
          <div key={g.title} role="group" aria-label={g.title}>
            <div className="px-2.5 pt-2 pb-1 text-xs text-muted-foreground">{g.title}</div>
            {g.rows.map((row) => {
              const i = n++;
              const Icon = row.icon;
              return (
                <div
                  key={row.key}
                  id={`finder-${i}`}
                  data-at={i}
                  role="option"
                  aria-selected={i === chosen}
                  onMouseMove={() => i !== chosen && setAt(i)}
                  onClick={row.run}
                  className={cn("flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm", i === chosen && "bg-accent text-accent-foreground")}
                >
                  <Icon className="size-4 shrink-0 opacity-70" />
                  <span className="min-w-0 truncate">{row.label}</span>
                  {row.detail && <span className="min-w-0 shrink truncate text-muted-foreground">{row.detail}</span>}
                  {row.end && <span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground tabular-nums">{row.end}</span>}
                </div>
              );
            })}
          </div>
        ))}
        {!rows.length && <div className="px-3 py-8 text-center text-sm text-muted-foreground">Nothing matches “{query}”.</div>}
      </div>
    </dialog>
  );
}
