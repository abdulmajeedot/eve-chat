/**
 * Sent pictures. eve replays a message with only the picture's name, type and size, so the picture
 * itself comes from this tab while it was sent here, and otherwise from the gateway's stored chat.
 */
export interface Shown {
  name: string;
  /** undefined when nothing can tell which picture this was */
  src: string | undefined;
}

const KEEP = 20;
const sent = new Map<string, string>();
const key = (mediaType: string, size: number) => `${mediaType} ${size}`;

/** How many bytes a base64 data URL holds. */
const bytes = (url: string) => {
  const length = url.length - url.indexOf(",") - 1;
  return (length / 4) * 3 - (url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0);
};

export function keepSent(picture: { mediaType: string; data: string }) {
  if (sent.size >= KEEP) sent.delete(sent.keys().next().value!);
  sent.set(key(picture.mediaType, bytes(picture.data)), picture.data);
}

export function pictureOf(part: { url?: string; filename?: string; mediaType: string; size?: number }, sessionId: string | null): Shown {
  const { mediaType, size } = part;
  return {
    name: part.filename ?? "Picture",
    src:
      part.url ??
      (size === undefined
        ? undefined
        : (sent.get(key(mediaType, size)) ??
          (sessionId ? `/eve/v1/chats/${encodeURIComponent(sessionId)}/picture?${new URLSearchParams({ type: mediaType, size: String(size) })}` : undefined))),
  };
}
