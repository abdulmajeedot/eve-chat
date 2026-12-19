import { DownloadIcon, FileTextIcon } from "lucide-react";
import { useMemo } from "react";
import { forDownload } from "~/lib/csv";

/** The agent's files by name. They only exist in this chat, so the answer that names one offers it. */
export type ChatFiles = Readonly<Record<string, string>>;

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** "bom.csv" is named in "Saved `bom.csv`." but not in "old-bom.csv" or "bom.csv.bak". */
function named(text: string, files: ChatFiles): string[] {
  return Object.keys(files).filter((path) => {
    const name = baseName(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\w.-])${name}(?![\\w-]|\\.\\w)`).test(text);
  });
}

// Excel reads a CSV as UTF-8 only when it starts with this mark; a field it would run as a formula is made text
const blobOf = (path: string, text: string) => new Blob([/\.csv$/i.test(path) && !text.startsWith("\ufeff") ? "\ufeff" : "", forDownload(path, text)], { type: "application/octet-stream" });

function download(path: string, text: string) {
  const url = URL.createObjectURL(blobOf(path, text));
  const link = document.createElement("a");
  link.href = url;
  link.download = baseName(path);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const size = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${(bytes / 1e3).toFixed(1)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

export function NamedFiles({ text, files }: { text: string; files: ChatFiles }) {
  const found = useMemo(() => named(text, files).map((path) => ({ path, bytes: size(blobOf(path, files[path]!).size) })), [text, files]);
  if (!found.length) return null;
  return (
    <ul aria-label="Files" className="mt-2 flex flex-col gap-1.5 px-1">
      {found.map(({ path, bytes }) => (
        <li key={path}>
          <button
            type="button"
            title={`Download ${path}`}
            onClick={() => download(path, files[path]!)}
            className="flex h-9 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FileTextIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
            <span className="min-w-0 truncate font-medium">{baseName(path)}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{bytes}</span>
            <DownloadIcon aria-hidden className="ms-2 size-4 shrink-0 text-muted-foreground" />
            <span className="sr-only">Download</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
