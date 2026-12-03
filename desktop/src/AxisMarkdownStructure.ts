import { textareaValue, sourceInput } from "./standalone-editor/document";

export type StructuredMarkdown =
  | { kind: "codeBlock"; language: string; code: string }
  | { kind: "table"; cells: string[][]; lines: string[] };

export function parseStructuredMarkdown(source: string): StructuredMarkdown | null {
  if (!source.startsWith("|") && !source.startsWith("```")) return null;
  const lines = textareaValue(source).split("\n");
  if (source.startsWith("```")) {
    const opening = /^```([\w.+#-]*)$/.exec(lines[0]);
    if (!opening || lines.length < 2 || lines[lines.length - 1] !== "```") return null;
    const body = lines.slice(1, -1);
    if (body.some(line => /^ {0,3}`{3,}[ \t]*$/.test(line))) return null;
    return { kind: "codeBlock", language: opening[1], code: body.join("\n") };
  }
  if (lines.length < 2 || lines.some(line => !line.startsWith("|") || !line.endsWith("|"))) return null;
  const cells = lines.map(line => line.slice(1, -1).split("|"));
  const [heading, separator] = cells;
  if (cells.some(line => line.length !== heading.length) || separator.some(cell => !/^:?-{3,}:?$/.test(cell.trim()))) return null;
  const body = [heading, ...cells.slice(2)];
  if (body.some(row => row.some(cell => /[<>\u0000-\u001f]|\\$|%%/.test(cell)))) return null;
  // Remove at most one formatting space on each edge so intentionally typed
  // spaces are still visible to the cell editor on the following keystroke.
  return { kind: "table", lines, cells: body.map(row => row.map(cell => cell.replace(/^ | $/g, ""))) };
}

export function blankTable(rows: number, columns: number) {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || columns < 1 || rows > 5 || columns > 8) return null;
  const line = "|" + "  |".repeat(columns);
  return [line, "|" + " --- |".repeat(columns), ...Array<string>(rows - 1).fill(line)].join("\n");
}

export function changeTableCell(source: string, table: Extract<StructuredMarkdown, { kind: "table" }>, row: number, col: number, value: string) {
  if (/[|<>\u0000-\u001f]|%%/.test(value)) return null;
  const lines = table.lines.slice(), index = row === 0 ? row : row + 1;
  const cells = lines[index].split("|");
  cells[col + 1] = " " + value + " ";
  lines[index] = cells.join("|");
  return sourceInput(source, lines.join("\n"), source);
}
