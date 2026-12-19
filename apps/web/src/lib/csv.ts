/**
 * A CSV or TSV the agent made can hold text from a web page or from Windchill. Excel runs a field
 * that starts with = + - @ (or a tab or carriage return before one) as a formula, and a formula can
 * send the file's contents somewhere. So such fields get a leading ' on the way out, which Excel
 * shows as text. Plain numbers such as -5 stay numbers. The copies in the chat's sandbox stay as
 * they are, for the agent.
 */
const RISKY = /^[\t\r]*[=+\-@\t\r]/;
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
export const risky = (value: string) => RISKY.test(value) && !NUMBER.test(value.trim());

export function neutralised(text: string, separator: "," | "\t"): string {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i <= n) {
    // one field
    let value = "";
    let quoted = false;
    if (text[i] === '"') {
      quoted = true;
      i++;
      while (i < n) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += text[i++];
      }
      // anything after the closing quote, up to the separator, belongs to it too
      while (i < n && text[i] !== separator && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    } else {
      while (i < n && text[i] !== separator && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    }
    if (risky(value)) out += `"'${value.replace(/"/g, '""')}"`;
    else out += quoted ? `"${value.replace(/"/g, '""')}"` : value;
    if (i >= n) break;
    // the separator or the line end after it
    if (text[i] === "\r" && text[i + 1] === "\n") {
      out += "\r\n";
      i += 2;
    } else out += text[i++];
    if (i === n) break; // a last line end
  }
  return out;
}

/** What to give the user for a file from the sandbox. */
export const forDownload = (path: string, text: string) => (/\.csv$/i.test(path) ? neutralised(text, ",") : /\.tsv$/i.test(path) ? neutralised(text, "\t") : text);
