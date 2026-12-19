import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";

/** The old way, which still works on a page that isn't a secure context: select hidden text and copy it. */
function copyOld(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  const focused = document.activeElement as HTMLElement | null;
  document.body.append(area);
  area.select();
  let done = false;
  try {
    done = document.execCommand("copy");
  } catch {}
  area.remove();
  focused?.focus();
  return done;
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <Button
      variant="ghost-muted"
      size="icon-xs"
      aria-label={copied ? "Copied" : "Copy"}
      title="Copy"
      onClick={() => {
        // navigator.clipboard is only there on https or 127.0.0.1, not over http on a network address
        (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).catch(() => {
          if (!copyOld(text)) throw new Error("Not copied");
        }).then(
          () => setCopied(true),
          () => {},
        );
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}
