import { Fragment } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { changeDepth, convertBlock, sibling, stepBlocks, type BlockType } from "./PreviewBlockOperations";
import type { Row } from "./PreviewEditSync";
import { markdownNode, markdownRows, markdownSchema } from "./AxisMarkdownModel";

export function applyRows(view: EditorView, before: Row[], after: Row[] | null) {
  if (!after) return false;
  let first = 0;
  while (first < before.length && before[first] === after[first]) first++;
  if (first === before.length) return false;
  let end = before.length;
  while (end > first && before[end-1] === after[end-1]) end--;
  const positions: number[] = [];
  view.state.doc.forEach((_, pos) => { positions.push(pos); });
  positions.push(view.state.doc.content.size);
  const sel = view.state.selection.$head;
  const tr = view.state.tr.replaceWith(positions[first], positions[end],
    Fragment.fromArray(after.slice(first,end).map(markdownNode)));
  tr.doc.forEach((node, pos) => {
    if (node.isTextblock && node.attrs.row.id === sel.parent.attrs.row?.id)
      tr.setSelection(TextSelection.create(tr.doc, pos + 1 + Math.min(node.content.size, sel.parentOffset)));
  });
  view.dispatch(tr);
  return true;
}
export function changeBlock(view: EditorView, id: number, action: BlockType | -1 | 1 | "check" | "insert" | "indent" | "outdent") {
  const rows = markdownRows(view.state.doc);
  const index = rows.findIndex(row => row.id === id);
  if (index < 0 || rows[index].group === null) return false;
  const draft = { rows, identity: "", version: "", layoutVersion: 4 };
  if (action === "insert") {
    const next = markdownNode(sibling(rows[index], rows, "obsidian", ""));
    let pos = 0;
    for (let i = 0; i <= index; i++) pos += view.state.doc.child(i).nodeSize;
    const tr = view.state.tr.insert(pos, next);
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)));
    return true;
  }
  if (action === "indent" || action === "outdent")
    return applyRows(view, rows, changeDepth(draft, index, action === "outdent", "obsidian"));
  if (action === "check") {
    const text = rows[index].text.replace(/^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])(\])/, (_, a, flag, b) =>
      a + (flag === " " ? "x" : " ") + b);
    return applyRows(view, rows, rows.map((row, i) => i === index ? { ...row, text } : row));
  }
  return applyRows(view, rows, typeof action === "number" ? stepBlocks(draft,index,action,"obsidian")
    : convertBlock(draft,index,"obsidian",action));
}
export function styleSelection(view: EditorView, kind: "bold" | "italic") {
  const { state } = view;
  const { from, to, $from, empty } = state.selection;
  if (!$from.parent.isTextblock) return true;
  const type = markdownSchema.marks.sourceMark;
  let any = false, allSelected = true, blocked = false;
  state.doc.nodesBetween(from, to, node => {
    if (node.type.name === "protected" || (node.isTextblock && node.attrs.row.group !== $from.parent.attrs.row.group)) blocked = true;
    if (!node.isText) return;
    const mark = type.isInSet(node.marks);
    any = true;
    if (mark && mark.attrs.kind !== kind) blocked = true;
    if (!mark) allSelected = false;
  });
  const current = type.isInSet(state.storedMarks ?? $from.marks());
  if (blocked || (empty && current && current.attrs.kind !== kind)) return true;
  const token = kind === "bold" ? "**" : "*";
  const mark = type.create({ kind, open: token, close: token, start: from });
  const tr = state.tr;
  if (empty) {
    if (current) tr.removeStoredMark(type);
    else tr.addStoredMark(mark);
  } else if (any && allSelected) tr.removeMark(from, to, type);
  else tr.addMark(from, to, mark);
  view.dispatch(tr);
  return true;
}
export function replacement(state: EditorState, from: number, to: number, text: string) {
  if (from === 0 && to === state.doc.content.size && state.doc.firstChild?.isTextblock) {
    const first = state.doc.firstChild;
    return state.tr.replaceWith(from, to, first.copy(Fragment.from(markdownSchema.text(text))));
  }
  const $from = state.doc.resolve(from);
  const inline = $from.nodeAfter;
  if (from !== to && inline?.isText && inline.marks.length && to-from <= inline.nodeSize)
    return state.tr.replaceWith(from,to,markdownSchema.text(text,inline.marks));
  return state.tr.insertText(text,from,to);
}
