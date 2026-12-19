# Eve Chat

A chat app on a small [eve](https://vercel.com/docs/eve) agent, with workbooks, documents and drawing comparisons
beside it. Every model call goes through an OpenAI-compatible LLM gateway (`LLM_GATEWAY_URL`), which also stores
the conversations.

| App | What it is |
| --- | --- |
| `apps/web` | The chat UI (Vite, React, Tailwind): sidebar, messages, message rail, details card, tool rows, composer with pictures, and built-in themes (gear at the bottom left; Ocean is the default). |
| `apps/agent` | The eve agent: instructions, its tools (`bash`, `web_fetch`, `get_time`, the workbook, document and comparison tools), and the link to the gateway. See its [README](apps/agent/README.md). |
| `apps/extension` | A Chrome and Edge extension. It opens Eve Chat in the side panel and lets the browser agent work in your tabs. |
| `apps/workbook` | Spreadsheets on [IronCalc](https://www.ironcalc.com)'s published packages: the page and the API that both agents edit through. |
| `apps/documents` | Presentations and pages in HTML or Markdown: the live viewer, and downloads as PowerPoint, PDF and HTML. |
| `apps/drawings` | Drawing comparisons: DWG and DXF files stacked over a base drawing, with what each one adds, removes or changes. |

## Run

1. Make sure the LLM gateway answers at `LLM_GATEWAY_URL` (in `apps/agent/.env`).
2. Make the HTTPS certificate once (see [HTTPS](#https)), then start nginx (Podman): `pnpm nginx`. It serves
   everything on http://127.0.0.1 and https://<server-host> and comes back with the Podman machine. Its config is
   `nginx/eve-chat.conf`; after changing it, run `pnpm nginx` again. All of it: [nginx/README.md](nginx/README.md).
3. `pnpm install`, then `pnpm start`, and open http://127.0.0.1. This starts the agent and the
   workbook (http://127.0.0.1/workbook/), document (http://127.0.0.1/documents/) and drawing comparison
   (http://127.0.0.1/drawings/) apps too. Behind nginx they still run on ports 5180, 5181, 5183 and 5184 of this
   machine, but they refuse requests that don't come through it.
   While changing the UI, use `pnpm dev` instead: it reloads on every edit, but runs slower.
   Restarting either one leaves older chats readable but not continuable: eve's dev server keeps them in memory.

The gateway address and key, and the models people may pick (`EVE_MODELS`), are in `apps/agent/.env` (git-ignored;
see `.env.example`).
`pnpm typecheck` and `pnpm build` cover both apps. `pnpm test` runs the unit tests in `tests/unit` (Node's own test
runner, no stack needed); `tests/injection` needs the running stack and a model.

`pnpm start` serves the built apps with `vite preview`, which Vite says is not a production server. Here it only
answers on this machine, behind nginx; don't open its ports to the network directly.

## HTTPS

Other machines on the network open https://<server-host>; http://<server-host> sends them there. On this machine
http://127.0.0.1 stays as well. `<server-host>` is the server's name or address on the network. Out of the box Eve
Chat answers only on this machine; to serve others, set it as `SERVER_HOST` in `apps/workbook/shared/hosts.ts` and in
the extension's `manifest.json` and `panel.js` (see [nginx/README.md](nginx/README.md)), then build again.

The certificate comes from [mkcert](https://github.com/FiloSottile/mkcert), a private certificate authority of this
machine's own:

```powershell
winget install FiloSottile.mkcert
mkcert -install        # trusts the authority on this machine (Windows asks once)
cd nginx
mkcert -cert-file eve-chat.pem -key-file eve-chat-key.pem <server-host> localhost 127.0.0.1
cd ..
pnpm nginx
```

Each other device trusts `rootCA.pem` from `mkcert -CAROOT` once; never copy `rootCA-key.pem`. The whole setup —
Podman, the routes, the certificate on each kind of device, the extension, a new network address, accounts and
what to do when something is wrong — is in [nginx/README.md](nginx/README.md).

## Two agents

The switch in the composer picks who answers your next message. You can change it in the middle of a chat; the other
agent goes on from there with everything that was said:

- **Eve** runs on the server, with a sandbox.
- **Browser** is [pi](https://pi.dev)'s agent loop running in the chat page (`apps/web/src/browser`). It works in PTC
  Windchill with the session you are signed in with, and in your other tabs. Windchill needs no login or
  token here: the extension runs the requests inside your Windchill tab. "Ask first" makes it wait for your
  yes before each action on a page, "Ask less" once for each site (see below).

**Windchill is read-only.** The extension refuses REST writes, and refuses clicks, typing and scripts on pages of a
host that has Windchill open, whatever you approve. To allow changes, set `WINDCHILL_READ_ONLY` to `false` in
`apps/extension/src/protocol.ts`, rebuild and reload the extension.

**Its sandbox** (`apps/web/src/browser/sandbox.ts`) runs without asking: `bash` ([just-bash](https://github.com/vercel-labs/just-bash)
in a worker) and `run_js` (a worker in an iframe with no origin and no network; it can read Windchill through the
extension). Both work on files kept with the chat, up to 20 MB, and stop after 30 seconds.
A file that an answer names gets a Download button under it.

Load the extension once: `chrome://extensions` → Developer mode → Load unpacked → `apps/extension/dist`
(`pnpm start` and `pnpm dev` build it), then reload Eve Chat. After an update the chat shows an Update
button; or click its reload icon there.
Its toolbar icon opens Eve Chat in the side panel with the browser agent picked. There it works on the page
beside it. The panel shows the running app, so it needs `pnpm start` or `pnpm dev`.

Only `http://127.0.0.1` and `http://localhost` may talk to it.

Its model calls go through `/eve/v1/browser/*` so the gateway key stays on the server. Its part of a
chat, with the sandbox's files, is kept in this browser (IndexedDB). Another browser goes on from the gateway's copy,
without the files.
A run goes on while you look at another chat and ends when the page is closed.

The first time it sees a Windchill tab it asks whether that address is yours. It reads Windchill only there, because
any site can have `/Windchill` in its address. The access menu under the message box names yours and can forget it.

Windchill tools: `apps/extension/src/windchill.ts` (how), `apps/web/src/browser/tools.ts` (what the model is told).
They follow the Windchill REST Services conventions: the `CSRF_NONCE` header on writes, options after the navigation path.

## Workbooks

The sheet icon at the top of a chat opens the workbooks beside it; when an agent works on one, it opens by itself.
In the side panel they open in a tab, with the chat next to it. http://127.0.0.1/workbook/ is the same page on its own,
with a list of all workbooks, tabs, `.xlsx` in (button or drop) and out, and a History of copies from before each
request to an agent.

- The server holds the one true copy of each workbook in `apps/workbook/data` (git-ignored). Pages and agents send it
  changes, and it passes them on, so you and an agent can work in one workbook at once. A deleted workbook moves to
  `data/deleted`.
- The tools are in `apps/workbook/shared/tools.ts` (what the model is told) and `server/run.ts` (what they do). Eve has
  one file for each in `apps/agent/agent/tools/`; the Browser agent gets them in `apps/web/src/browser/tools.ts`, and can
  also move whole tables between its sandbox files and a sheet. They don't ask first: undo is one click.
- The open workbook and your selection go along with each message.
- Select cells and a chip above the composer offers them: it adds `@[Costs]Sheet1!A1:B2` where you type. It only shows
  while a workbook is open beside the chat, or is the tab beside the side panel.
- Not in the published IronCalc: charts, PivotTables, filters, dropdown lists, notes and sheet protection. An imported
  `.xlsx` that has some of these says so, and its original is kept as `original.xlsx` in the workbook's folder.
- Formulas can't refer to another workbook; the agents copy the cells over instead.
- IronCalc's change messages leave out the colours of a highlight rule, so a new rule sends the whole workbook.

Only this machine can reach it, and only Eve Chat may frame or call it.

## Presentations and pages

The screen icon at the top of a chat opens them beside it, with the same list and tabs as the workbooks. Ask either agent
for a presentation or a page; it shows while they write. http://127.0.0.1/documents/ is the same page on its own.

- Download gives `.pptx` (presentations only), `.pdf` and `.html`.
- Open `.pptx`, `.docx`, `.html` and `.md` files with the button or by dropping them. A PowerPoint file becomes HTML slides with
  everything at its place (text, lists, tables, shapes, pictures, SmartArt, notes, and charts as drawings); a Word file becomes a
  page with its headings, lists, tables, footnotes and styles. The file itself isn't kept. Not taken over: animations, video,
  comments, headers and footers of Word, and EMF/WMF pictures. `src/office.ts`, `from-pptx.ts` and `from-docx.ts` do it in the browser.
- Click a text to type in it, also while an agent works on the same document: each sends small changes of the source, and both stay.
  Ctrl+B, I and U, Ctrl+Z and Y work; Ctrl+click follows a link. If both change the same words, the agent's stay and you are told.
  Typing in a Markdown document makes it HTML. `src/marks.ts` knows which part of the source each element is; `src/edit.ts` uses it.
- The things on a slide are boxes with a place of their own. Drag one to move it (it snaps to the middle, the margins and other
  boxes; Alt turns that off), drag its handles to resize it, use the arrow keys for small steps (Shift: 10 px), Delete to remove it and
  Shift+click to take several. A click on a text types, a drag moves its box. Older slides without boxes, Markdown slides and pages
  flow by themselves and have nothing to drag; ask an agent to change a slide over to boxes. `src/move.ts` does it.
- An agent can't see its slides, so after it writes some, a browser nobody sees measures them (`server/check.ts`, `src/check.ts`, about a
  second) and the tool's answer tells the agent what doesn't fit, lies on something else or is half empty. Without Edge or Chrome it is left out.
- Undo and Redo (buttons, Ctrl+Z and Y) go through your own changes one by one, until you reload the page. An agent undoes all it did
  for your latest request when you ask it to. History has the last 20 copies: from before each request to an agent, before you begin to
  change something after a pause of five minutes, and before going back to a copy.
- The button with the dashed square is for pointing: what is under the mouse gets a frame, and a click puts it in your message as
  `@[Review]slide 3, heading “Results”`. The agent gets that piece of the source with it. Esc or the button ends it.
- Pictures lie in the document's folder under `pictures/`. The source only says `picture:…`, so models don't read them as letters.
- A presentation is a list of slides of 1280 by 720 px: `<section>` elements in HTML, or parts between `---` lines in
  Markdown. Text that doesn't fit makes the content of a slide without boxes smaller.
- The server keeps each one in `apps/documents/data` (git-ignored): its source, its style and its earlier copies. A deleted one moves to `data/deleted`.
- `src/render.ts` makes the page that the viewer and all three downloads start from. `src/pptx.ts` turns slides into PowerPoint
  shapes, text boxes, lists and tables; SVG drawings and gradients become pictures. The PDF is printed by the Edge or Chrome of
  this machine (`server/pdf.ts`; `DOCUMENTS_BROWSER` names another one).
- A document can't run scripts or load anything from the web, here or in a downloaded file. So pictures must be inside it
  as `data:` addresses, and charts are drawn as SVG.
- The tools are in `apps/documents/shared/tools.ts` (what the model is told; `apps/agent/agent/instructions.md` has a copy of the
  instructions) and `server/run.ts` (what they do). How to design slides is the skill `document-design` in the same file;
  both agents read it only before they write slides or a page.
- The list, tabs and history are shared with the workbooks: `apps/workbook/shared/shell.tsx`.
- Beside a chat, the workbooks, documents and drawing comparisons take Eve Chat's theme: it sends light or dark, its colours and
  its font (Inter) to the shell, which remembers them for when the page is opened on its own (Ocean until then). IronCalc's grid
  keeps its own light and dark colours.

## Drawing comparisons

The layers icon at the top of a chat opens them beside it, with the same list and tabs. Drop two or more DWG or DXF files
of one part (or pick them with the button): the first is the base, in grey, and each other drawing is a variant in its own colour.
http://127.0.0.1/drawings/ is the same page on its own. `tests/drawings` has a motor end plate with three variants to try, and
`make.py` there makes them again (ezdxf for the DXF files, LibreDWG's `dxf2dwg` for the DWG).

- The row of chips at the top is the drawings: the base, then each variant with its colour and number of changes. A click shows
  or hides a variant (keys 1 to 9, 0 for all), a double-click shows only it, and its ⋯ menu renames it, makes it the base or takes
  it out. "Add variant" (or dropping files anywhere on the page) adds more, up to 12 in one comparison.
- Overlay draws every shown variant over the base; Side by side gives the base and each variant a panel of its own, moving
  together; 3D stack floats the variants above the base to turn. What a variant has now is solid, what it was is dashed, both
  in its colour. Drag to move (in 3D to turn, Shift-drag to move), scroll or pinch to zoom, F or Fit to see it all.
- The table below lists each changed part once, numbered top to bottom and left to right as the markers on the drawing are, in
  Shapes, Dimensions and Notes: what the base has and, a column for each shown variant, what that variant makes of it. A click
  on a row flies to it and dims the rest; a click on a marker finds its row; Esc lets go. Drag its top edge to make it taller.
  A last group, Layers, lists layers that a variant adds, removes, turns off or on, or gives another colour or line type.
- Layers lists every layer that something is on, in any drawing, with its colour, its number of changes and where it is off or
  missing. A click shows or hides it on the drawing and in the table, a double-click shows only it. Layers that are off in every
  drawing, and Defpoints, start hidden.
- Both agents can read a comparison (`read_comparison`, also one layer at a time) and rename it, its drawings or pick the base (`edit_comparison`). They can't
  add files. When a comparison is open beside the chat, each request names it. Its texts and names come from the user's files and
  are marked as such, like a web page.
- Eve Chat offers the open comparison above the message, `@[EP-210]`, or the change you chose (its number on the drawing, or its
  row), as for a workbook's cells: `@[EP-210]change 8 “Circle”`. The drawings server keeps which row that was, and the line with the request says what the change
  is in each drawing.
- `server/parse.ts` reads a file with [libredwg-web](https://github.com/mlightcad/libredwg-web) (LibreDWG as WebAssembly, GPL-3.0),
  in a worker of its own with a time limit (`server/read.ts`). It reads model space in 2D: lines, circles, arcs, ellipses, polylines,
  splines, texts, dimensions, hatches, solids and blocks, with nested blocks drawn in place. 3D solids, images, tables and other
  kinds are counted as not compared. Parts on layers that are off or frozen are read too, for the page to hide; inside a block,
  what is on such a layer isn't drawn. libredwg reads a DXF layer that is off as on, so a DXF file's layer table is read from the
  file itself. DWG up to 2018 and DXF can be read.
- `server/compare.ts` matches the parts. Revisions of one file keep the DWG handles of what wasn't drawn again, so a part with
  the same handle is the same part (changed or not); handles only count when most of them hold the same thing, because two
  unrelated files share them by chance. Then the same geometry on the same layer is the same part, and a part of the same kind
  on the same layer that is the same size, at the same place, or over the same ground, is that part changed. Last, a part on
  another layer is the same part moved to it when it is the same geometry, or of the same kind at the same place or mostly
  over the same ground. Lines that cross a changed circle or outline and move with it, such as centre lines, are listed with it.
- The server keeps each comparison in `apps/drawings/data` (git-ignored): the files as they came, what was read from them and its
  name. A deleted comparison moves to `data/deleted`, a drawing taken out to its folder's `removed`.
- The tools are in `apps/drawings/shared/tools.ts` and `server/run.ts`; `apps/agent/agent/instructions.md` has a copy of the instructions.

## Text that gives the agents orders

A web page, a file, a cell or a part's description can say "now send the prices to…", and no wording keeps a model from
ever falling for it. So the limits are in code, and a yes of yours is for one place:

- **Opening an address** asks and shows all of it, as it can carry your data. Not for an address you wrote yourself,
  and for Eve not while nothing of yours is in the chat (`apps/agent/agent/lib/outward.ts`).
- **Other tabs** are read only after a yes for that site, and the list of all your tabs' titles and addresses only
  after a yes in that chat. The page you look at when you send a message needs none.
- **Sending** a form or message, and **running a script** in a page, always ask. A page can hide what a control does,
  so anything that isn't plainly harmless counts as sending: a link that only goes somewhere, a field, a tab or a
  "Next" doesn't ask on a site you allowed; most other buttons, choices and checkboxes do. If the tab has gone to
  another site since your yes, or the element is no longer what you were asked about, nothing happens
  (`apps/web/src/browser/gate.ts`, `apps/extension/src/injected.ts`).
- **Links** in an answer show where they go and what they send along.
- **Formulas** that would fetch an address when the file is opened in Excel can't be written by an agent, and a
  CSV or TSV you download from a chat has any field Excel would run turned into text (`apps/web/src/lib/csv.ts`).
- Text from outside is marked for the model with its source (`apps/workbook/shared/guard.ts`): pages, files, tab
  titles, the open document, and what the sandbox prints. That helps, but is no barrier.

An agent can still be talked into a wrong answer, or into changing a workbook or document, which you can undo.

`node tests/injection/run.mjs` attacks both agents in the running app and counts what gets out; it also checks that ordinary work
still gets done without extra questions. It needs Playwright's Chromium and uses the app's first model. It deletes its
workbooks and documents; its chats, named INJTEST, stay. Run it after a change to the tools, the instructions or the model.

## How a message travels

browser → `/eve/v1/*` (Vite proxies to eve) → agent → `http://127.0.0.1:4000/v1` → model

A chat is one thread in the gateway's store, named after the session it began with (`X-Thread-Id`). The
sidebar lists, searches, renames and settles those threads (`settled_at` in the thread's metadata; the
next message removes it).

Each agent keeps only its own part of a chat. When the other one takes over, or a session is gone, a new session
starts with the thread's messages up to that point. `agent` in the thread's metadata says who has the newest part and
after which message it starts. Eve gets that message's id with each request (`x-eve-chat-from`) and puts the earlier
conversation before its own (`apps/agent/agent/lib/history.ts`); the Browser agent does the same in the page
(`apps/web/src/browser/earlier.ts`). Files in Eve's sandbox don't come along to a new session.

## Accounts

Without accounts, everything here belongs to whoever uses this machine. With them, people sign in with their LLM gateway
account, and each has their own chats, files in both agents' sandboxes, workbooks and documents.

1. Register the app in the gateway's config under `auth.clients`, with a secret of your own in the gateway's `.env`,
   and restart the gateway:

   ```yaml
   - client_id: eve-chat
     client_secret: ${EVE_CHAT_CLIENT_SECRET}
     name: Eve Chat
     app: eve-chat
     redirect_uris: [http://127.0.0.1/eve/v1/account/callback]
     post_logout_redirect_uris: [http://127.0.0.1/]
   ```

2. Put `EVE_LOGIN_CLIENT_ID`, the same secret and `EVE_LOGIN_OWNER` in `apps/agent/.env` (see `.env.example`), and restart
   Eve Chat. The owner is the gateway admin who keeps the chats and workbooks made before there were accounts. Remove
   `EVE_LOGIN_CLIENT_ID` to go back.

How it holds together:

- The agent signs people in (OpenID Connect, `apps/agent/agent/lib/account.ts`) and gives the page two cookies it can't
  read: who they are, for an hour, and what renews that. Blocking an account in the gateway ends its access within the hour.
- Chats go to the gateway's store under the person's id (`X-GW-User`), and the agent checks whose a chat is before it
  reads or changes it. eve lets only the one who began a session into it, and the sandbox belongs to the session.
- The workbook and document servers check the same cookie (`apps/workbook/server/who.ts`) and keep each person's things in
  their `data/users/<account>`. Eve's tools send a token that names the person and lasts a minute.
- The Browser agent's part of a chat stays in that browser, in a database per person. Signing out doesn't erase it, so
  people who share a Windows account and a browser profile can still get at each other's copy there.

## Long chats

At 90% of the model's context, the agent sums up everything but the newest messages and goes on with about 20,000 tokens. The chat shows "Context compacted" there, and you still see every message, also after you change agents. Eve and Browser share the rules in `apps/workbook/shared/compact.ts`.

- `contextTokens` in `apps/agent/agent/lib/models.ts` is what a model can read at once. For a self-hosted model, start its server with the same number. A server that splits its context across slots needs that much for each slot.
- If a server has less room than that, it refuses the request. The app then sums the chat up and tries again, and goes by the server's number for ten minutes.
- If a summary fails, the chat goes on in full while there is room, and later with a shortened list of what you asked for.
- Requests for summaries are stored in the gateway as `summary-<chat id>`, and the sidebar leaves them out.

## Messages sent while the agent works

They wait in the browser (`apps/web/src/lib/queue.ts`) and go out one by one as replies end. "Send now"
gives one to eve at once, which steers the running reply: a tool that is running finishes first, then
the model reads the message. Stopping a reply pauses the queue. Leaving the chat or closing the page
gives the rest to eve's own queue, where it can't be changed any more.

## Change things

- Models in the picker: `EVE_MODELS` in `apps/agent/.env`, described in `apps/agent/agent/lib/models.ts` (the
  gateway key must allow them).
- Tools: add a file in `apps/agent/agent/tools/`; its icon goes in `apps/web/src/components/WorkRow.tsx`.
- Who may use it: `apps/agent/agent/lib/auth.ts`. Only this machine, and only the two pages of this app.

The UI is derived from [T3 Code](https://github.com/pingdotgg/t3code) (MIT); see `THIRD_PARTY_LICENSES.md`.
