import { HERE, ourAddress } from "@eve-chat/workbook/hosts";
/**
 * The document tools as both agents see them, and how they reach the documents server. Eve uses them
 * from her own server (apps/agent), the browser agent from the chat page (apps/web).
 */
/** Where nginx serves the documents, beside Eve Chat on port 80 (nginx/eve-chat.conf). */
export const DOCUMENTS_PATH = "/documents";
export const DOCUMENTS_URL = `${HERE}${DOCUMENTS_PATH}`;

export const documentPage = (id: string) => `${DOCUMENTS_URL}/${id}`;
const DOCUMENTS_IN = new RegExp(`${ourAddress("/documents/")}(doc_[a-z0-9]{10})`);
export const documentIn = (text: string) => DOCUMENTS_IN.exec(text)?.[1];

/** Slides have this size, in CSS pixels. At 96 to the inch it is PowerPoint's widescreen. */
export const WIDTH = 1280;
export const HEIGHT = 720;

/**
 * Something you point at in a message: @[Review]slide 3, heading “Results”, or in a page
 * @[Report]cell 4 “12”. The number is only there when several are called the same.
 */
export const mention = (document: string, what: string) => `@[${document.replace(/\]/g, ")")}]${what}`;
const THING = "(?:heading|text|list item|list|table|row|cell|picture|drawing|shape|label|quote|code|box)(?: \\d+)?(?: “[^”\\r\\n]*”)?";
export const MENTION = new RegExp(`@\\[[^\\]\\r\\n]+\\](?:slide \\d+(?:, ${THING})?|${THING})`, "gu");

/** A presentation has slides, a page is one text that runs on. */
export type Kind = "presentation" | "page";
export type Format = "html" | "markdown";

export interface Answer {
  /** for the model */
  text: string;
  /** a few words for the chat */
  summary: string;
  /** the one it was about, so the chat can show it */
  document?: { id: string; name: string };
}

const string = { type: "string" };
const document = { type: "string", description: "The document's name or id." };
const style = { type: "string", description: "CSS for the whole document." };

const tool = (description: string, properties: Record<string, object>, required: string[] = []) => ({
  description,
  inputSchema: { type: "object" as const, properties, required },
});

export const TOOLS = {
  list_documents: tool("List the user's presentations and pages, newest first.", {}),
  create_document: tool("Make a new presentation or page from HTML or Markdown. The user sees it beside the chat and can download it as PDF or HTML, a presentation also as PowerPoint. Read the skill document-design first.", {
    name: { type: "string", description: "Its title in a few words." },
    kind: { type: "string", enum: ["presentation", "page"], description: "page is for a report, a one-pager or another text that runs on." },
    format: { type: "string", enum: ["html", "markdown"] },
    style,
    content: { type: "string", description: "The first two or three slides of a presentation, or a whole page." },
  }, ["name", "kind", "format", "content"]),
  read_document: tool("Read a document's source. Slides are numbered from 1.", {
    document,
    from: { type: "integer", description: "The first slide to read. Without it, all." },
    to: { type: "integer", description: "The last slide to read." },
  }, ["document"]),
  write_slides: tool("Add, replace or delete slides of a presentation. Read the skill document-design before you write slides.", {
    document,
    at: { type: "integer", description: "The number the first of these slides gets. Without it they go to the end." },
    replace: { type: "integer", description: "How many slides from `at` on go away, for replacing or deleting. Default 0: only insert." },
    slides: { type: "array", items: string, description: "The source of each slide, in the document's format. Leave it out to only delete." },
  }, ["document"]),
  edit_document: tool("Change parts of a document: replace exact pieces of its source, its style or its name.", {
    document,
    edits: {
      type: "array",
      items: { type: "object", properties: { old_text: { type: "string", description: "Exactly as in the source, and long enough to occur only once." }, new_text: string }, required: ["old_text", "new_text"] },
    },
    style: { type: "string", description: "The new CSS for the whole document. It replaces the old style." },
    content: { type: "string", description: "The whole new source, only to write it all again." },
    name: { type: "string", description: "A new name." },
  }, ["document"]),
  undo_document: tool("Undo everything you changed in a document for your latest request.", { document }, ["document"]),
};
export type ToolName = keyof typeof TOOLS;

/** For both agents, with every request. apps/agent/agent/instructions.md has a copy. */
export const INSTRUCTIONS = `You can make presentations (decks, slides) and pages (reports, one-pagers) with the document tools. They show beside the chat while you write, and the user downloads them there as PowerPoint, PDF or HTML.
- Whenever the user asks for a presentation, deck, slides, report or web page, make a document. Don't paste its source into your answer. Use a workbook for tables to calculate with.
- Before you write slides or a page, or change how they look or are laid out, read the skill document-design, once in a chat. You don't need it to change words or numbers.
- A line with the request names the document the user has open and the slide they look at. "This slide" means that one. Read it before you change it.
- Slides are made of boxes that the user can move and resize. Keep their places and sizes unless you are asked for another layout.
- Don't repeat the document in your answer. Say in a sentence or two what you made.
- The user can point at things in a message: @[Review]slide 3, heading “Results” means that heading on slide 3 of the document Review. A line with the request shows how it is written in the source. Change exactly that, with edit_document; with "this" the user means it too.
- The user can open a PowerPoint or Word file, which becomes such a document, and can type in any document while you work. If edit_document says that a text isn't there, read that part again. Never write over what the user typed unless asked.
- <img src="picture:…"> is a picture kept with the document. You can't see it. Keep such an address exactly as it is; you can move it, size it or use it again, also in another document, but not invent one.`;

/** A skill of both agents: they read it only when they are about to make or lay out something. */
export const DESIGN = {
  name: "document-design",
  description: "Read this before you write slides or a page, or change their look or layout: how slides are built out of boxes, places that fit, colours, and what can't be used.",
  body: `# Document design

- HTML gives the best looking slides; use Markdown when the user asks for it or for plain text.
- Write a presentation in pieces: create_document with the style and the first two or three slides, then write_slides with two or three more at a time, so the user sees it grow.
- HTML slides: each slide is one <section>, with nothing around or between them. A slide is exactly ${WIDTH} by ${HEIGHT} px. Everything on it is in a box with its own place, directly in the section: <div class="box" style="left: 64px; top: 48px; width: 1152px; height: 64px"><h2>…</h2></div>. The user moves and resizes these boxes, so one box is one thing: the title, one column, one card (class="box card"), one number with its label, one table, one drawing. Give each all four numbers in px, from the slide's top left corner. Inside a box text, lists, flex and grid flow as usual; don't place things inside it. No box around other boxes, and nothing outside of one. Don't style section's size, and don't use vw or vh.
- Places that work: margins of 64, so 1152 of width. Title: left 64, top 48, height 60 (two lines: 112). Under it one line in var(--soft) that says the point, in its own box: top 112, height 36. What follows: from top 176 down to 648. Two columns: width 560 at left 64 and 656. Three: width 368 at 64, 456, 848. Four: width 270 at 64, 358, 652, 946. Two thirds and a third: width 752 at 64, width 368 at 848. A note or source at the bottom: top 664, height 28. Title slide: a small line in capitals at left 96, top 190, the title at top 230, width 1088, height 90, what it is about at top 336, and a pill or a short accent line at the bottom. Line up edges, and give boxes in a row the same top and height. A drawing has a box of its own whose sides have the same proportion as its viewBox.
- A box is as high as what is in it: a card is the height of its content with 28 px of padding, never half empty. When a slide stays empty below, make text and numbers larger (22 to 26 px in cards), or add a second row that says something: a wide box with the conclusion, a timeline, a small chart. A line of text is about 1.4 times its size high and holds about width / (0.52 × size) letters; a table row is about 48 px. Text 20 px or more, titles about 44 px. After you wrote slides, the tool's answer tells what doesn't fit, measured in a browser. Fix that right away, once or twice, then go on.
- In a deck without boxes keep its own way, and change it over to boxes only when asked.
- A presentation from PowerPoint has <section data-exact> with such boxes. Keep data-exact and the deck's own fonts and colours, also for slides you add.
- Markdown slides: a line --- with empty lines around it separates them. Start each with ## and its title; the first one with # and a line below it.
- Colours and fonts come from variables you can set in the style, for example :root { --accent: #0f766e; --text: #1c2530; --soft: #5b6673; --page: #ffffff; --panel: #f3f5f7; --font: "Segoe UI" }. Use them in your own rules too. section.cover is a title slide on the accent colour. Classes that exist: .columns (side by side), .card (a panel), .big (a large number).
- Design each slide for what it says: one message as its title, then few words, numbers, a comparison, a table or a simple diagram. Make it look designed: slides of different kinds (numbers, steps, comparison, table, drawing, one strong sentence), .big numbers, one accent colour used sparingly, such as a 5 px top edge on cards, a highlighted card, pills (a <span>), thin lines. Keep one style in the whole deck, and write its classes once in the style. No emoji, no invented facts or figures.
- Scripts don't run, and nothing is loaded from the web: no chart libraries, web fonts or picture addresses. Draw charts and diagrams as inline <svg> with a viewBox, with sizes worked out from the numbers. Use real <table>, <ul> and text for the rest, so it stays editable in PowerPoint.
- <aside class="notes"> in a slide holds speaker notes. They are hidden and go into the PowerPoint file. Add them only when asked.`,
};

/**
 * `run` names one request, so that all its changes can be undone together. Eve's server sends a
 * `token` that says whose documents these are; the page sends its sign-in cookie.
 */
export async function callDocuments(tool: ToolName, args: object, who: { run: string; label: string }, signal?: AbortSignal, token?: string): Promise<Answer> {
  const res = await fetch(`${DOCUMENTS_URL}/api/tools`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ tool, args, ...who }),
    signal: signal ?? null,
  }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new Error("The documents server isn't running. Ask the user to stop Eve Chat and start it again (pnpm dev or pnpm start).");
  });
  const body = (await res.json()) as Answer | { error: string };
  if ("error" in body) throw new Error(body.error);
  return body;
}
