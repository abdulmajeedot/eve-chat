import "../shared/polyfill.ts"; // first: randomUUID over http on a network address
import { darkThemeVariables, IronCalc } from "@ironcalc/workbook";
import "@ironcalc/workbook/style.css";
import { DownloadIcon, ExternalLinkIcon, FileSpreadsheetIcon, PanelLeftIcon, Table2Icon, TriangleAlertIcon } from "lucide-react";
import { memo, type ReactNode, StrictMode, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { api } from "../shared/page.ts";
import { embedded, History, Name, Notice, Shell, tellParent } from "../shared/shell.tsx";
import { Live, type Meta, touched } from "./live.ts";
import "./style.css";

// The grid takes the keyboard each time it is drawn, also while you write in the chat beside it.
if (embedded) {
  const { focus } = HTMLElement.prototype;
  HTMLElement.prototype.focus = function (options) {
    if (document.hasFocus() || Date.now() - touched < 1000) focus.call(this, options);
  };
}

/** One for each tab, kept while the tab is open. Only the one you look at is connected. */
const lives = new Map<string, Live>();
const liveOf = (id: string) => {
  let live = lives.get(id);
  if (!live) lives.set(id, (live = new Live(id)));
  return live;
};

const App = () => (
  <Shell<Meta>
    path="workbooks"
    one="workbook"
    many="workbooks"
    Icon={FileSpreadsheetIcon}
    iconOf={() => Table2Icon}
    accept=".xlsx"
    onFile={(file) => api<Meta>(`import?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file })}
    onNew={() => api<Meta>("workbooks", { method: "POST", json: {} })}
    hint="Pick a workbook from the list, drop an .xlsx file here, or ask the agent in Eve Chat for a new one."
    signedOut="to see your workbooks. What you typed here waits until then."
    onClosed={(id) => lives.delete(id)}
  >
    {(shown) => <Workbook key={shown.id} {...shown} />}
  </Shell>
);

const STATUS = { loading: "Opening…", live: "Saved", offline: "No connection. Trying again…", gone: "" };

function Workbook({ id, dark, sidebar, onSidebar, onRenamed, onClose }: { id: string; dark: boolean; sidebar: boolean; onSidebar: (() => void) | null; onRenamed: () => void; onClose: () => void }) {
  const [live] = useState(() => liveOf(id));
  useSyncExternalStore(live.subscribe, live.snapshot);
  const { meta, model, status, drawn } = live;
  const name = meta?.name;
  useEffect(() => {
    if (!name) return;
    document.title = `${name} · Workbook`;
    onRenamed();
  }, [id, name, onRenamed]);
  const { cells } = live;
  useEffect(() => {
    if (name) tellParent({ id, name, cells });
  }, [id, name, cells]);
  const [notice, setNotice] = useState(true);

  if (status === "gone")
    return (
      <div className="empty">
        <TriangleAlertIcon />
        <p role="alert">{live.error}</p>
        <button type="button" className="button" onClick={onClose}>
          Close this tab
        </button>
      </div>
    );

  return (
    <div className="item">
      <header>
        {onSidebar && (
          <button type="button" className="icon" aria-label="All workbooks" aria-pressed={sidebar} title="All workbooks" onClick={onSidebar}>
            <PanelLeftIcon />
          </button>
        )}
        {name !== undefined && <Name key={name} label="Workbook name" name={name} onName={(next) => void api(`workbooks/${id}`, { method: "PATCH", json: { name: next } }).catch(() => {})} />}
        <span className="status" data-status={status}>
          {STATUS[status]}
        </span>
        <History at={`workbooks/${id}`} />
        <a className="icon" href={`${import.meta.env.BASE_URL}api/workbooks/${id}/xlsx`} download aria-label="Download as .xlsx" title="Download as .xlsx">
          <DownloadIcon />
        </a>
        {embedded && (
          <a className="icon" href={`${import.meta.env.BASE_URL}${id}`} target="_blank" rel="noreferrer" aria-label="Open in its own tab" title="Open in its own tab">
            <ExternalLinkIcon />
          </a>
        )}
      </header>
      {live.dropped && (
        <Notice role="alert" onClose={() => live.forgetDropped()}>
          {live.dropped}
        </Notice>
      )}
      {meta?.lost && notice && (
        <Notice role="status" onClose={() => setNotice(false)}>
          The .xlsx also had {meta.lost.join(", ")}. A workbook here can't hold them, so a download won't have them either. Keep your original file.
        </Notice>
      )}
      {model && <Grid model={model} drawn={drawn} dark={dark} />}
    </div>
  );
}

// Eve Chat's font; the grid keeps IronCalc's own light and dark colours
const font = getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif';
const LIGHT = { "--typography-font-family": font };
const DARK = { ...darkThemeVariables, "--typography-font-family": font };

/**
 * IronCalc's own grid, unchanged. It only draws again when it is rendered again, and it forgets a
 * half-typed cell when it is, so it must not be rendered for anything but a new `drawn`.
 */
const Grid = memo(function Grid({ model, dark }: { model: NonNullable<Live["model"]>; drawn: number; dark: boolean }): ReactNode {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  return (
    <div className="grid" data-grid ref={setRoot}>
      {root && <IronCalc model={model} rootContainer={root} themeVariables={dark ? DARK : LIGHT} />}
    </div>
  );
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
