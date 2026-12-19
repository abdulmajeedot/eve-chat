import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import type { Shown } from "~/lib/pictures";
import { cn } from "~/lib/utils";

const edge =
  "relative after:pointer-events-none after:absolute after:inset-0 after:z-10 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-black/9 dark:after:ring-white/12";
/** The gateway stores a message when its reply is done, so a reload during the reply is too early. */
const RETRY_MS = 3000;
const RETRIES = 20;

/** Pictures above a sent message, laid out as in T3: one keeps its shape, several share one. */
export function Pictures({ pictures, above }: { pictures: Shown[]; above: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const n = pictures.length;
  if (n === 0) return null;
  const alone = n === 1;
  return (
    <div className={cn("ms-auto flex w-fit max-w-[80%] justify-end", above && "mb-1")}>
      <div
        className={cn(
          "grid overflow-hidden rounded-2xl",
          edge,
          above && "rounded-br-md",
          alone
            ? "max-w-full bg-background/70"
            : cn(
                "w-80 max-w-full gap-px bg-black/9 dark:bg-white/12",
                n === 2 ? "auto-rows-[12rem] grid-cols-2" : n === 3 ? "auto-rows-[calc(6rem-0.5px)] grid-cols-[3fr_2fr]" : "auto-rows-[6rem] grid-cols-2",
              ),
        )}
      >
        {pictures.map((p, i) => (
          <div
            key={i}
            className={cn(!alone && "overflow-hidden bg-background", n === 3 && i === 0 && "row-span-2", n > 3 && n % 2 === 1 && i === n - 1 && "col-span-2")}
          >
            <Thumbnail picture={p} alone={alone} onOpen={() => setOpen(i)} />
          </div>
        ))}
      </div>
      <Viewer pictures={pictures} index={open} onIndex={setOpen} />
    </div>
  );
}

function Thumbnail({ picture: { name, src }, alone, onOpen }: { picture: Shown; alone: boolean; onOpen: () => void }) {
  const [tries, setTries] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed || tries >= RETRIES) return;
    const t = setTimeout(() => {
      setTries(tries + 1);
      setFailed(false);
    }, RETRY_MS);
    return () => clearTimeout(t);
  }, [failed, tries]);
  if (!src || failed)
    return (
      <div
        className={cn(
          "flex min-h-[72px] items-center justify-center px-2 py-3 text-center text-2xs wrap-anywhere text-muted-foreground/70",
          alone ? "h-48 w-64 max-w-full" : "h-full",
        )}
      >
        {name}
      </div>
    );
  return (
    <button
      type="button"
      aria-label={`Preview ${name}`}
      onClick={onOpen}
      className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <img
        key={tries}
        src={src}
        alt={name}
        decoding="async"
        onError={() => setFailed(true)}
        className={cn("block transform-gpu", alone ? "h-48 w-auto max-w-full min-w-24 object-contain" : "size-full object-cover")}
      />
    </button>
  );
}

/** The picture over the whole window. Escape, the cross, or a click beside the picture closes it. */
export function Viewer({ pictures, index, onIndex }: { pictures: Shown[]; index: number | null; onIndex: (i: number | null) => void }) {
  const close = useRef<HTMLButtonElement>(null);
  // stays in place while the viewer fades out
  const last = useRef(0);
  if (index !== null) last.current = index;
  const i = last.current;
  const n = pictures.length;
  const picture = pictures[i];
  const move = (by: number) => onIndex((i + by + n) % n);
  return (
    <Dialog.Root open={index !== null} onOpenChange={(open) => !open && onIndex(null)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-60 bg-black/75 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup
          initialFocus={close}
          onClick={(e) => e.target === e.currentTarget && onIndex(null)}
          onKeyDown={(e) => {
            if (n > 1 && e.key === "ArrowLeft") move(-1);
            if (n > 1 && e.key === "ArrowRight") move(1);
          }}
          className="fixed inset-0 z-60 flex items-center justify-center p-4 outline-none transition-opacity duration-150 [--media-height:min(86vh,calc(100vh-160px))] [--media-width:92vw] data-ending-style:opacity-0 data-starting-style:opacity-0 sm:[--media-width:calc(92vw-96px)]"
        >
          <Dialog.Title className="sr-only">Picture</Dialog.Title>
          {n > 1 && (
            <Button variant="media-navigation" size="icon" className="left-4 max-sm:top-auto max-sm:bottom-4 max-sm:translate-y-0" aria-label="Previous picture" onClick={() => move(-1)}>
              <ChevronLeftIcon className="size-5" />
            </Button>
          )}
          <div className="flex max-w-(--media-width) flex-col items-center">
            <div className="mb-2 flex w-full min-w-[min(14rem,var(--media-width))] items-center gap-2 contain-inline-size">
              <span className="me-auto truncate text-sm font-medium text-white/90" aria-live="polite">
                {picture?.name}
                {n > 1 && ` (${i + 1}/${n})`}
              </span>
              <Dialog.Close ref={close} render={<Button variant="media-close" size="icon-sm" aria-label="Close" />}>
                <XIcon />
              </Dialog.Close>
            </div>
            <img src={picture?.src} alt={picture?.name} className="block max-h-(--media-height) max-w-(--media-width) rounded-lg bg-background shadow-2xl ring-1 ring-border/70" />
          </div>
          {n > 1 && (
            <Button variant="media-navigation" size="icon" className="right-4 max-sm:top-auto max-sm:bottom-4 max-sm:translate-y-0" aria-label="Next picture" onClick={() => move(1)}>
              <ChevronRightIcon className="size-5" />
            </Button>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
