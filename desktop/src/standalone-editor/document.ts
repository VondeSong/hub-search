import type { Row } from "../PreviewEditSync";

export type DiskFile = { path: string; name: string; content: string; version: string };
export type Body =
  | { mode: "source"; content: string }
  | { mode: "rich"; content: string; initialRows: Row[]; rows: Row[]; savedRows?: Row[]; layoutVersion?: 4 | 5 };
export type WorkingDocument = { file: DiskFile | null; body: Body; draftId?: string; importedHrefs?: string[] };

export function attachmentTarget(doc: WorkingDocument | null) {
  if (doc?.file) return { path: doc.file.path };
  return doc?.draftId ? { draftId: doc.draftId } : null;
}

export function richDocument(file: DiskFile | null, content: string, rows: Row[]): WorkingDocument {
  return { file, body: { mode: "rich", content, initialRows: rows, rows, layoutVersion: 5 } };
}

export function rowsChanged(body: Extract<Body, { mode: "rich" }>, baseline = body.initialRows) {
  return body.rows !== baseline && (body.rows.length !== baseline.length ||
    body.rows.some((row, i) => {
      const old = baseline[i];
      return row.id !== old.id || row.text !== old.text || row.softBreakBefore !== old.softBreakBefore;
    }));
}

export function isDirty({ file, body }: WorkingDocument) {
  if (body.mode === "rich" && body.savedRows) return rowsChanged(body, body.savedRows);
  return body.content !== (file?.content ?? "") || (body.mode === "rich" && rowsChanged(body));
}

export const textareaValue = (text: string) => text.replace(/\r\n?/g, "\n");

// Textareas expose LF even for CRLF input. Splice the changed range into
// the original, choosing a nearby line ending only for inserted newlines.
export function sourceInput(raw: string, next: string, baseline: string, selectionStart?: number) {
  const previous = textareaValue(raw);
  if (previous === next) return raw;
  if (textareaValue(baseline) === next) return baseline;
  let first = 0;
  const prefixLimit = Math.min(previous.length, next.length, selectionStart ?? Infinity);
  while (first < prefixLimit && previous[first] === next[first]) first++;
  let oldEnd = previous.length, newEnd = next.length;
  while (oldEnd > first && newEnd > first && previous[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--; newEnd--;
  }
  // An IME or word-delete can change text before the reported selection.
  while (first < oldEnd && first < newEnd && previous[first] === next[first]) first++;
  let startOffset = first, endOffset = oldEnd;
  for (const match of raw.matchAll(/\r\n/g)) {
    if (match.index! < startOffset) startOffset++;
    if (match.index! < endOffset) endOffset++;
    else break;
  }
  const head = raw.slice(0, startOffset), tail = raw.slice(endOffset);
  const eol = /\r\n|\r|\n/.exec(raw.slice(startOffset))?.[0] ??
    head.match(/(?:\r\n|\r|\n)(?=[^\r\n]*$)/)?.[0] ?? "\r\n";
  return head + next.slice(first, newEnd).replace(/\n/g, eol) + tail;
}
