/**
 * The names Eve Chat answers to, through nginx on ports 80 and 443 (nginx/eve-chat.conf). Every server checks
 * the Host and Origin of a request against these, so a website whose name points at the server can't use
 * it. To reach Eve Chat from other machines, set SERVER_HOST to the server's name or address on the
 * network, and add it to the extension too (apps/extension/public: manifest.json and panel.js).
 */
export const SERVER_HOST: string = "";
export const HOSTS: readonly string[] = ["127.0.0.1", "localhost", ...(SERVER_HOST ? [SERVER_HOST] : [])];
export const ORIGINS: readonly string[] = HOSTS.flatMap((host) => [`https://${host}`, `http://${host}`]);

/** Where a page reaches Eve Chat: the address it was opened at. A server reaches it on its own machine, where plain http stays. */
export const HERE: string = typeof location === "undefined" ? "http://127.0.0.1" : location.origin;

/** One of Eve Chat's addresses with that path, such as /workbook/, in a regular expression. */
export const ourAddress = (path: string) => `https?:\\/\\/(?:${HOSTS.map((h) => h.replace(/\./g, "\\.")).join("|")})(?::80|:443)?${path.replace(/\//g, "\\/")}`;
