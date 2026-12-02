import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { applyRows, changeBlock, replacement, styleSelection } from "./AxisMarkdownCommands";
import { Fragment, Slice, type Node as DocNode } from "@tiptap/pm/model";
import { AllSelection, EditorState, Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { keymap } from "@tiptap/pm/keymap";
import { baseKeymap } from "@tiptap/pm/commands";
import { history, redo, undo } from "@tiptap/pm/history";
import { markdownSchema, markdownNode, markdownRows, protectedMarkdown, protectRows } from "./AxisMarkdownModel";
import { blockTypes, placeBlocks, sibling, type BlockType } from "./PreviewBlockOperations";
import type { Row } from "./PreviewEditSync";
import "./AxisMarkdownEditor.css";

export interface AxisMarkdownEditorProps {
  rows: Row[];
  documentKey: string;
  sourceVersion?: string;
  initialRowId?: number;
  initialOffset?: number;
  renderProtected?: (row: Row) => ReactNode;
  onChange: (rows: Row[]) => void;
}
function cursor(doc: DocNode, id: number | undefined, offset: number, fallback: number) {
  let result = Math.min(fallback, doc.content.size);
  doc.forEach((node, pos) => {
    if (node.isTextblock && node.attrs.row.id === id) result = pos + 1 + Math.min(node.content.size, Math.max(0, offset));
  });
  return Selection.near(doc.resolve(result));
}
// A native byte offset may belong to a different paragraph after a save.
function matchingRow(before: Row[], after: Row[], index: number) {
  const row = before[index];
  if (!row) return -1;
  const matches = (candidate: Row) => candidate.text === row.text && (candidate.group === null) === (row.group === null);
  if (before.length === after.length && before.every((r, i) => r.text === after[i].text &&
      (r.group === null) === (after[i].group === null))) return index;
  if (before.filter(matches).length !== 1) return -1;
  const found = after.findIndex(matches);
  return found >= 0 && !after.slice(found + 1).some(matches) ? found : -1;
}
function insertLines(view: EditorView, lines: string[]) {
  const { state } = view;
  const all = state.selection instanceof AllSelection;
  const row = all ? state.doc.firstChild : state.selection.$from.parent;
  if (!row?.isTextblock) return true;
  const existing = markdownRows(state.doc);
  const nodes = [row.copy(lines[0] ? Fragment.from(markdownSchema.text(lines[0])) : Fragment.empty)];
  let source = row.attrs.row as Row;
  for (const text of lines.slice(1)) {
    source = sibling(source, existing, "obsidian", text);
    nodes.push(markdownNode(source));
  }
  if (nodes.some(n => !n.isTextblock)) return true;
  view.dispatch(state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), all ? 0 : 1, all ? 0 : 1)).scrollIntoView());
  return true;
}
function handles() {
  let dragged: number | undefined;
  return new Plugin({ props: {
    decorations(state) {
      const widgets: Decoration[] = [];
      state.doc.forEach((node, pos) => {
        if (!node.isTextblock) return;
        if (node.attrs.kind === "task") {
          const checked = /\[x\]/i.test(node.attrs.prefix);
          widgets.push(Decoration.widget(pos + 1, view => {
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = checked;
            checkbox.setAttribute("aria-label", "切换待办完成状态");
            checkbox.onchange = () => { changeBlock(view, node.attrs.row.id, "check"); };
            return checkbox;
          }, { side: -1, key: "check-" + node.attrs.row.id + checked, stopEvent: () => true }));
        }
        widgets.push(Decoration.widget(pos + 1, () => {
          const handle = document.createElement("span");
          handle.className = "axis-markdown-grip";
          handle.draggable = true;
          handle.title = "拖动段落";
          handle.contentEditable = "false";
          handle.addEventListener("dragstart", e => {
            dragged = node.attrs.row.id;
            e.dataTransfer?.setData("text/x-axis-row", String(dragged));
          });
          return handle;
        }, { side: -1, key: String(node.attrs.row.id),
          // ProseMirror cancels mousedown for text selection, which prevents native grip drags.
          stopEvent: e => e.type === "mousedown" || e.type === "dragstart",
        }));
      });
      return DecorationSet.create(state.doc, widgets);
    },
    handleDOMEvents: {
      dragover(_, e) { if (dragged === undefined) return false; e.preventDefault(); return true; },
      dragend() { dragged = undefined; return false; },
      drop(view, e) {
        if (dragged === undefined) {
          if (!view.dragging?.move) return false;
          const destination = view.posAtCoords({ left: e.clientX, top: e.clientY });
          if (!destination) return false;
          const selection = view.state.selection;
          const group = selection.$from.parent.attrs.row?.group;
          let blocked = false;
          view.state.doc.nodesBetween(Math.min(selection.from, destination.pos), Math.max(selection.to, destination.pos), node => {
            if (!node.isTextblock || node.attrs.row.group !== group) blocked = true;
            return false;
          });
          if (blocked) e.preventDefault();
          return blocked;
        }
        e.preventDefault();
        const id = dragged;
        dragged = undefined;
        const target = (e.target as Element).closest<HTMLElement>("[data-row-id]");
        if (!target) return true;
        const blocks: { node: DocNode; pos: number }[] = [];
        view.state.doc.forEach((node, pos) => { blocks.push({ node, pos }); });
        const a = blocks.findIndex(b => b.node.attrs.row.id === id);
        const b = blocks.findIndex(b => b.node.attrs.row.id === Number(target.dataset.rowId));
        if (a < 0 || b < 0 || a === b) return true;
        const source = blocks[a];
        if (blocks.slice(Math.min(a,b), Math.max(a,b)+1).some(item => !item.node.isTextblock ||
            item.node.attrs.row.group !== source.node.attrs.row.group ||
            item.node.attrs.row.moveGroup !== source.node.attrs.row.moveGroup)) return true;
        const rows = markdownRows(view.state.doc);
        const reordered = placeBlocks({ identity: "", version: "", layoutVersion: 4, rows },
          a, b, a < b ? "after" : "before", "obsidian");
        if (!reordered) return true;
        applyRows(view, rows, reordered);
        return true;
      },
    },
  } });
}

export default function AxisMarkdownEditor(props: AxisMarkdownEditorProps) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const refresh = useRef<() => void>(() => {});
  const editor = useRef<EditorView | null>(null);
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState<{ id: number; top: number } | null>(null);
  const openMenu = (id: number) => {
    const container = root.current;
    const row = container?.querySelector<HTMLElement>('[data-row-id="' + id + '"]');
    if (container && row) setMenu({ id, top: row.getBoundingClientRect().bottom - container.getBoundingClientRect().top });
  };
  const [protectedBlocks, setProtectedBlocks] = useState<{ dom: HTMLElement; row: Row }[]>([]);
  useLayoutEffect(() => {
    let rows = latest.current.rows;
    let version = latest.current.sourceVersion;
    setNotice("");
    let needsSelection = false;
    let compositionBase: Row[] | undefined;
    // The WebView owns the composing DOM until compositionend. Hold source
    // updates here so accepting an IME candidate cannot overwrite another row.
    let pending: { base: Row[] } | undefined;
    const makeDoc = (input: Row[]) => markdownSchema.nodes.doc.create(null, input.map(markdownNode));
    const plugins = [protectRows, history(), handles(), keymap({
      "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo,
      "Mod-b": (_, __, v) => !!v && styleSelection(v, "bold"),
      "Mod-i": (_, __, v) => !!v && styleSelection(v, "italic"),
      "Alt-ArrowUp": (s, _, v) => !!v && changeBlock(v, s.selection.$head.parent.attrs.row?.id, -1),
      "Alt-ArrowDown": (s, _, v) => !!v && changeBlock(v, s.selection.$head.parent.attrs.row?.id, 1),
      "Alt-ArrowLeft": (s, _, v) => !!v && changeBlock(v, s.selection.$head.parent.attrs.row?.id, "outdent"),
      "Alt-ArrowRight": (s, _, v) => !!v && changeBlock(v, s.selection.$head.parent.attrs.row?.id, "indent"),
      Enter: (_, __, view) => !!view && insertLines(view, ["", ""]),
    }), keymap(baseKeymap)];
    const doc = makeDoc(rows);
    const portals = new Map<HTMLElement, Row>();
    const updatePortals = () => setProtectedBlocks(Array.from(portals, ([dom, row]) => ({ dom, row })));
    const view = new EditorView(root.current!, {
      state: EditorState.create({ doc, plugins, selection: cursor(doc, latest.current.initialRowId, latest.current.initialOffset ?? 0, 0) }),
      attributes: { role: "textbox", "aria-label": "文档正文", "aria-multiline": "true", class: "axis-markdown-document" },
      nodeViews: {
        protected(node) {
          const dom = document.createElement("div");
          dom.contentEditable = "false";
          dom.className = "axis-markdown-protected";
          const row = node.attrs.row as Row;
          dom.dataset.rowId = String(row.id);
          dom.hidden = !protectedMarkdown(row.text).trim();
          portals.set(dom, row);
          return { dom, ignoreMutation: () => true, stopEvent: () => true, destroy() { portals.delete(dom); } };
        },
      },
      handleDOMEvents: {
        mousedown() {
          if (needsSelection && !pending) { needsSelection = false; setNotice(""); }
          return false;
        },
      },
      handleKeyDown(v, event) {
        if (needsSelection && !pending && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(event.key)) {
          needsSelection = false;
          setNotice("");
        }
        const parent = v.state.selection.$head.parent;
        if (event.key !== "/" || event.isComposing || !parent.isTextblock) return false;
        if (!v.state.selection.empty || v.state.selection.$head.parentOffset !== 0) return false;
        openMenu(parent.attrs.row.id);
        return true;
      },
      handleTextInput(v, from, to, text) {
        if (from === to || v.composing) return false;
        v.dispatch(replacement(v.state, from, to, text));
        return true;
      },
      handlePaste(v, event) {
        const text = event.clipboardData?.getData("text/plain");
        if (!text) return true;
        if (!/[\r\n]/.test(text)) { v.dispatch(replacement(v.state, v.state.selection.from, v.state.selection.to, text)); return true; }
        return insertLines(v, text.split(/\r\n?|\n/));
      },
      dispatchTransaction(this: EditorView, tr) {
        const prev = this.state;
        const first = prev.doc.firstChild;
        if (tr.docChanged && !tr.doc.childCount && first?.isTextblock)
          tr.insert(0, markdownNode({ ...first.attrs.row, text: "" }));
        if (needsSelection && tr.docChanged) { this.updateState(prev); return; }
        const next = prev.apply(tr);
        this.updateState(next);
        if (!prev.doc.eq(next.doc)) {
          rows = markdownRows(next.doc);
          if (!pending) latest.current.onChange(rows);
        }
      },
    });
    editor.current = view;
    updatePortals();
    setMenu(null);
    if (latest.current.initialRowId !== undefined) view.focus();
    refresh.current = () => {
      let input = latest.current.rows;
      if (!pending && (input === rows || JSON.stringify(rows) === JSON.stringify(input))) {
        version = latest.current.sourceVersion;
        return;
      }
      if (view.composing) { pending ??= { base: compositionBase ?? rows }; return; }
      let publish = false;
      if (pending) {
        const base = pending.base;
        if (base.length !== rows.length || base.some((row, i) => row.id !== rows[i].id)) {
          needsSelection = true;
          setNotice("正文结构已变更，请先复制当前输入，再重新打开正文。");
          return;
        }
        const merged = input.slice();
        for (const [i, row] of rows.entries()) {
          if (row.text === base[i]?.text) continue;
          const j = matchingRow(base, input, i);
          if (j < 0 || row.id !== base[i]?.id || input[j].group === null) {
            // Keep the composing DOM as a local copy until the conflict is resolved.
            needsSelection = true;
            setNotice("来源已更改，请先复制当前输入，再重新打开正文。");
            return;
          }
          merged[j] = { ...input[j], text: row.text };
          publish = true;
        }
        input = merged;
        pending = undefined;
      }
      setMenu(null);
      const old = view.state.selection;
      const doc = makeDoc(input);
      const locate = (p: typeof old.$anchor) => {
        const sameRevision = version !== undefined && version === latest.current.sourceVersion;
        const i = p.index(0);
        const j = sameRevision ? input.findIndex(row => row.id === p.parent.attrs.row?.id) : matchingRow(rows, input, i);
        if (j < 0 && p.parent.isTextblock) {
          if (!sameRevision) needsSelection = true;
          else if (i > 0) {
            // Undoing Enter removes the new row. Return to the split point in its predecessor.
            const previous = view.state.doc.child(i - 1);
            return cursor(doc, previous.attrs.row.id, previous.content.size + p.parentOffset, p.pos).head;
          }
        }
        return cursor(doc, input[j]?.id, p.parentOffset, p.pos).head;
      };
      const anchor = locate(old.$anchor), head = locate(old.$head);
      const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
      if (needsSelection) setNotice("段落位置已变更，请点击正文或使用方向键重新定位。");
      version = latest.current.sourceVersion;
      rows = input;
      view.updateState(EditorState.create({ doc, plugins, selection }));
      updatePortals();
      if (publish) latest.current.onChange(input);
    };
    let timer: ReturnType<typeof setTimeout>;
    const started = () => { compositionBase = rows; };
    const ended = () => {
      timer = setTimeout(() => { if (pending) refresh.current(); }, 25);
      compositionBase = undefined;
    };
    view.dom.addEventListener("compositionstart", started);
    view.dom.addEventListener("compositionend", ended);
    return () => {
      clearTimeout(timer);
      view.dom.removeEventListener("compositionstart", started);
      view.dom.removeEventListener("compositionend", ended);
      refresh.current = () => {};
      editor.current = null;
      view.destroy();
    };
  }, [props.documentKey]);
  useLayoutEffect(() => refresh.current(), [props.rows, props.sourceVersion]);
  return <div className="axis-markdown-editor">
    {notice && <div role="status">{notice}</div>}
    <div ref={root} onClick={e => {
      const grip = (e.target as HTMLElement).closest(".axis-markdown-grip");
      if (grip) openMenu(Number(grip.closest<HTMLElement>("[data-row-id]")?.dataset.rowId));
      else setMenu(null);
    }} />
    {menu !== null && <div className="axis-markdown-menu" style={{ top: menu.top }} role="group" aria-label="段落格式" onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setMenu(null); editor.current?.focus(); }
    }}>{(Object.keys(blockTypes) as BlockType[]).map(type =>
      <button key={type} autoFocus={type === "body"} type="button" onClick={() => {
        if (editor.current) changeBlock(editor.current, menu.id, type);
        setMenu(null); editor.current?.focus();
      }}>{blockTypes[type]}</button>)}
      <button type="button" onClick={() => {
        if (editor.current) changeBlock(editor.current, menu.id, "insert");
        setMenu(null); editor.current?.focus();
      }}>在下方插入段落</button></div>}
    {protectedBlocks.map(({ dom, row }) => createPortal(
      props.renderProtected ? props.renderProtected({ ...row, text: protectedMarkdown(row.text) }) :
        <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
          img: ({ alt }) => <span>{alt ? "附件：" + alt : "附件"}</span>,
          a: ({ href, children }) => <span className="axis-markdown-link" title={href}>{children}</span>,
        }}>{protectedMarkdown(row.text, true)}</Markdown>,
      dom, String(row.id)))}
  </div>;
}
