# nginx in front of Eve Chat

Eve Chat is four servers on this machine. nginx, in a Podman container, puts them behind one address, so a
browser — on this machine or another device on the network — only ever talks to nginx:

| Address                                  | Goes to                                           | Port on this machine |
| ---------------------------------------- | ------------------------------------------------- | --------------- |
| `https://<server-host>/`                 | Eve Chat (`apps/web`), and its agent at `/eve/v1/` | 5180            |
| `https://<server-host>/workbook/`        | the workbooks (`apps/workbook`)                    | 5181            |
| `https://<server-host>/documents/`       | presentations and pages (`apps/documents`)         | 5183            |
| `https://<server-host>/drawings/`        | drawing comparisons (`apps/drawings`)              | 5184            |

The same paths work on `https://127.0.0.1` and `https://localhost`, and on plain `http://127.0.0.1` and
`http://localhost`. Plain `http://<server-host>` sends you on to `https://`.

`<server-host>` is the server's name or address on the network. Out of the box Eve Chat answers only on this
machine; [Serving other machines](#serving-other-machines) sets it.

```
 browser ──► nginx (Podman, ports 80 and 443) ──► host.containers.internal:5180 / 5181 / 5183 / 5184
                                                   (the four Vite servers, 127.0.0.1 on this machine)
```

## The files

| File                  | What it is                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `eve-chat.conf`       | The servers: http for this machine, http → https for everyone else, https on 443.                 |
| `eve-chat-routes.inc` | The routes and proxy settings both servers share.                                            |
| `Containerfile`       | `nginx:1.29-alpine` with the two files above and the certificate.                            |
| `eve-chat.pem`        | The certificate (from mkcert). **Git-ignored**: make your own, see [HTTPS](#https).           |
| `eve-chat-key.pem`    | Its private key. **Git-ignored**.                                                            |

`pnpm nginx` (in the repo root) builds the image `localhost/eve-chat-nginx` and (re)starts the container
`eve-chat-nginx` with `--restart=always`, publishing ports 80 and 443 on every network interface. Run it again
after any change in this folder. The image holds the certificate and its key, so it stays on this machine: never push it
to a registry.

## How the apps fit in

nginx passes each path on **as it is**, so each side app is built to live under its path:

- `base` in each `vite.config.ts` is `/workbook/`, `/documents/` or `/drawings/` (`WORKBOOK_PATH` etc. in each
  app's `shared/tools.ts`). Their pages use `import.meta.env.BASE_URL` for their own links, API calls and live
  updates, and each API strips the prefix before it routes (`server/api.ts`).
- nginx keeps the `Host` header as the browser sent it, and the browser sends its own `Origin`. Every server
  checks both against one list, `apps/workbook/shared/hosts.ts`: `127.0.0.1`, `localhost` and `SERVER_HOST` if set,
  over http or https. A request straight to a port (say `http://127.0.0.1:5181/workbook/api/...`) has
  `Host: 127.0.0.1:5181`, which isn't on the list, so it is refused: everything goes through nginx.
- A page builds absolute addresses from where it was opened (`HERE` in `hosts.ts` is `location.origin`), so on
  another device links don't point at `127.0.0.1`, which would be that device itself. The servers reach each other
  on `http://127.0.0.1`, which nginx keeps on plain http for that.
- All four apps now share one origin. Before, their ports kept them apart in the browser; now a page of one can
  read the others. They are one app, but keep it in mind when adding anything that shows outside content.
- Over plain http on a network address the page isn't a "secure context", and the browser leaves out
  `crypto.randomUUID`, `navigator.locks` and `navigator.clipboard`. Each has a fallback
  (`apps/workbook/shared/polyfill.ts`, `apps/web/src/lib/account.ts`, `apps/web/src/components/CopyButton.tsx`).
  With https they aren't needed, but they stay for `http://127.0.0.1`'s sake and in case https is dropped.

nginx streams: no buffering, one-hour read timeouts (live updates are server-sent events, chat replies stream),
websocket upgrades (Vite's reload socket, `pnpm dev` only), and up to 64 MB per request (imports go up to 60 MB).

## Podman

nginx runs in the default Podman machine (`podman-machine-default`, Hyper-V). It reaches the apps on this machine as
`host.containers.internal`, which Podman's network (gvproxy) forwards to this machine's `127.0.0.1`.

Rootless Podman may not open ports below 1024. Once, inside the machine:

```powershell
podman machine ssh podman-machine-default "echo net.ipv4.ip_unprivileged_port_start=80 | sudo tee /etc/sysctl.d/90-eve-chat-port-80.conf && sudo sysctl -p /etc/sysctl.d/90-eve-chat-port-80.conf"
```

It stays after a restart of the machine. Then, from the repo root:

```powershell
pnpm nginx        # build the image and (re)start the container
podman ps         # eve-chat-nginx  ... 0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp
podman logs -f eve-chat-nginx
podman exec eve-chat-nginx nginx -t     # check the config
```

The container comes back by itself when the Podman machine starts. The apps don't run in Podman: start them as
usual with `pnpm build` and `pnpm start` (see the main README). Until they are up, nginx answers **502 Bad
Gateway**.

## HTTPS

The certificate comes from [mkcert](https://github.com/FiloSottile/mkcert): it makes a certificate authority
of this machine's own, and certificates from it. Every device that trusts that authority trusts the certificate, with
no warnings and no domain name needed.

### On this machine, once

```powershell
winget install FiloSottile.mkcert
mkcert -install
```

`mkcert -install` makes the authority and adds it to Windows' trusted roots. **Windows asks once** ("You are about
to install a certificate from a certification authority…"): answer Yes. Chrome and Edge use the Windows store, so
they trust it from then on. `mkcert -CAROOT` shows where the authority is kept
(`%LOCALAPPDATA%\mkcert`): `rootCA.pem` (the certificate, fine to share) and `rootCA-key.pem` (the key, **never**
share or copy it: with it anyone can make certificates for any site that your devices will trust).

### The certificate

```powershell
cd nginx
mkcert -cert-file eve-chat.pem -key-file eve-chat-key.pem <server-host> localhost 127.0.0.1
cd ..
pnpm nginx
```

It is valid for a little over two years (mkcert prints the date). To renew it, run the same two commands again.

### On every other device, once

Copy `rootCA.pem` (only that file) from `mkcert -CAROOT` to the device and trust it:

- **Windows**: double-click it → Install Certificate → Current User → "Place all certificates in the following
  store" → Trusted Root Certification Authorities. Or `certmgr.msc` → Trusted Root Certification Authorities →
  Certificates → All Tasks → Import.
- **macOS**: open it in Keychain Access (System keychain), open the certificate, Trust → "Always Trust".
- **Android**: Settings → Security → More security settings → Encryption & credentials → Install a certificate →
  CA certificate (the menu names differ a little between phones).
- **iPhone / iPad**: send it to the device and open it, install the profile under Settings → General → VPN & Device
  Management, then turn it on under Settings → General → About → Certificate Trust Settings.
- **Firefox** (any system) keeps its own list: Settings → Privacy & Security → Certificates → View Certificates →
  Authorities → Import, and tick "Trust this CA to identify websites".

Then open `https://<server-host>`. The padlock shows no warning.

### Checking it

```powershell
# from this machine; --ssl-no-revoke because Windows' curl asks for a revocation list that mkcert has none of
curl.exe --ssl-no-revoke -s -o NUL -w "%{http_code}\n" https://<server-host>/
curl.exe -s -o NUL -w "%{http_code} %{redirect_url}\n" http://<server-host>/
```

The first says `200`, the second `301 https://<server-host>/`. With `openssl x509 -in nginx/eve-chat.pem -noout
-ext subjectAltName -enddate` you see which names it covers and when it ends.

## The Chrome extension

The extension only talks to Eve Chat's own addresses:

- `externally_connectable` in `apps/extension/public/manifest.json` lists which pages may connect to it (all the
  addresses above, http and https).
- Its side panel (`apps/extension/public/panel.js`) opens Eve Chat at the address of the tab you're on if that is
  one of them, otherwise at the first that answers in `HOMES`, which should list `https://<server-host>` first. The workbooks,
  documents and drawings it opens are then on that address too.
- `apps/extension/src/tools.ts` tells Eve Chat's own tabs (which the agent may read but not click in) from its
  side apps (which it may read without asking) by address, using `hosts.ts`.

After changing any of these: `pnpm build`, then reload the extension in `chrome://extensions`, and close and open
the side panel. On another device, copy `apps/extension/dist` there and load it with "Load unpacked" (Developer
mode on); its id stays the same, because the manifest has a fixed key.

Over plain http, anything on the network that pretends to be `<server-host>` could drive your tabs through the
extension. With https and the certificate trusted, it can't.

## Serving other machines

The server's name or address on the network is in four places. Set all of them (and again when it changes), then
rebuild:

1. `apps/workbook/shared/hosts.ts` — `SERVER_HOST = "<server-host>"`
2. `apps/extension/public/manifest.json` — add `https://<server-host>/*` and `http://<server-host>/*` to
   `externally_connectable`
3. `apps/extension/public/panel.js` — put `"https://<server-host>"` first in `HOMES`
4. the certificate — run the `mkcert -cert-file …` line with that name or address

```powershell
pnpm build; pnpm nginx; pnpm start
```

Then reload the extension. Best is a fixed name or address for the server (DNS, or a DHCP reservation).

## Accounts

Without accounts (`EVE_LOGIN_CLIENT_ID` unset in `apps/agent/.env`) everyone who can open the address uses Eve Chat
as you: your chats, files, workbooks and your LLM gateway key. Podman forwards every connection as if it came from
this machine, so the agent can't tell a device on the network from you. On a network you share, turn accounts on (see
"Accounts" in the main README) and register `https://<server-host>/eve/v1/account/callback` as a redirect address
in the gateway, besides the `127.0.0.1` one. `HOME` in `apps/agent/agent/lib/account.ts` is where a sign-in comes
back to.

## When something is wrong

| You see                                          | Why, and what to do                                                                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| **502 Bad Gateway**                              | The apps aren't running, or are still starting. `pnpm start` and wait for all four "Local:" lines.                         |
| Nothing answers on 80 or 443                     | `podman ps`: is `eve-chat-nginx` up? If Podman itself fails ("Cannot connect to Podman"), see below.                       |
| `{"error":"Not allowed"}` (403)                  | The address you used isn't in `hosts.ts`, or you went to a port directly. Use one of the addresses above.                   |
| "Waiting for Eve Chat's agent to start…" forever | The agent refuses the page's address (403 on `/eve/v1/account/me`): add the address to `hosts.ts` and rebuild.              |
| A certificate warning                            | That device doesn't trust `rootCA.pem` yet, or you opened a name the certificate doesn't cover (the `mkcert` line).         |
| The side panel opens at `127.0.0.1`              | The extension is an old build: reload it in `chrome://extensions`, then close and open the panel.                          |
| "Cannot connect to Podman" / `ssh: rejected`     | The machine's API service has stopped. `podman machine stop` then `podman machine start`; the container comes back by itself. |
| Other devices can't reach it, this machine can        | Windows Firewall: allow inbound TCP 80 and 443 for `gvproxy.exe` (Podman's network), on the Private profile.                |
