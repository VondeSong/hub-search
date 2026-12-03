import { useId, useRef, useState, type FormEvent } from "react";
import {
  Bold, ClipboardPaste, Code2, FileText, GripVertical, Highlighter, Image, Info, Italic, List, ListOrdered, Minus,
  PanelRightClose, PanelRightOpen, Paperclip, Quote, SquareCheck, Strikethrough, Table2, TextCursorInput,
} from "lucide-react";
import type { Row } from "./PreviewEditSync";
import { appearanceStyle, MarkdownAppearancePanel, type MarkdownAppearance } from "./AxisMarkdownAppearance";
import type { AxisInlineStyle, AxisTextBlock, sidebarFormat } from "./AxisMarkdownCommands";
import MarkdownInfo from "./AxisMarkdownInfo";
import "./AxisMarkdownSidebar.css";

const insertItems = [
  { kind: "text", label: "文本", icon: TextCursorInput },
  { kind: "page", label: "页面", icon: FileText },
  { kind: "file", label: "文件附件", icon: Paperclip },
  { kind: "image", label: "图片", icon: Image },
  { kind: "codeBlock", label: "代码块", icon: Code2 },
  { kind: "note", label: "提示块", icon: Info },
  { kind: "table", label: "表格", icon: Table2 },
  { kind: "divider", label: "分隔线", icon: Minus },
] as const;
const headingTiles = [
  ["h1", "标题", "一级标题"], ["h2", "副标题", "二级标题"], ["h3", "标题", "三级标题"],
  ["h4", "小标题", "四级标题"], ["body", "正文", "正文"], ["h6", "说明", "六级标题"],
] as const;
const formatGroups = [
  [["bold", "粗体", Bold], ["italic", "斜体", Italic], ["strike", "删除线", Strikethrough], ["code", "行内代码", Code2]],
  [["task", "待办事项", SquareCheck], ["quote", "引用", Quote], ["bullet", "项目符号列表", List], ["numbered", "编号列表", ListOrdered]],
] as const;
export type AxisInsertItem = typeof insertItems[number]["kind"];
export type AxisSidebarAction = AxisInsertItem | AxisTextBlock | AxisInlineStyle | { type: "table"; rows: number; columns: number };
export const axisToolMime = "application/x-axis-markdown-tool";
export function isInsertItem(value: string): value is AxisInsertItem {
  return insertItems.some(item => item.kind === value);
}

const tabs = ["插入", "格式", "样式", "信息"] as const;
function TablePicker({ choose }: { choose: (rows: number, columns: number) => void }) {
  const [cell, setCell] = useState(-1);
  const lastFocus = useRef(0);
  const row = Math.floor(cell / 8), col = cell % 8;
  return <section className="axis-md-insert-group"><h2>插入表格</h2>
    <p className="axis-md-tools-hint">{cell < 0 ? "插入一个包含所选行数和列数的表格。" : (row + 1) + " 行 × " + (col + 1) + " 列"}</p>
    <div className="axis-md-table-picker" role="group" aria-label="选择表格行数和列数"
      onMouseLeave={() => setCell(-1)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setCell(-1); }}
      onKeyDown={e => {
        const index = Number((e.target as HTMLElement).dataset.index);
        const offset = { ArrowUp: -8, ArrowDown: 8, ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!offset) return;
        e.preventDefault();
        const next = Math.max(0, Math.min(39, index + offset));
        e.currentTarget.querySelectorAll("button")[next].focus();
      }}>
      {Array.from({ length: 40 }, (_, i) => {
        const r = Math.floor(i / 8), c = i % 8;
        return <button type="button" key={i} data-index={i} aria-label={(r + 1) + " 行 " + (c + 1) + " 列"}
          tabIndex={lastFocus.current === i ? 0 : -1} data-lit={cell >= 0 && r <= row && c <= col}
          onMouseEnter={() => setCell(i)} onFocus={() => { lastFocus.current = i; setCell(i); }}
          onClick={() => choose(r + 1, c + 1)} />;
      })}
    </div>
  </section>;
}

export default function AxisMarkdownSidebar({ onAction, onPasteClipboard, hasFiles, rows, open, toggle, format, appearance,
  onAppearance, documentTitle, extended }: {
  onAction: (action: AxisSidebarAction) => void;
  onPasteClipboard?: () => void;
  hasFiles: boolean;
  rows: Row[];
  open: boolean;
  toggle?: () => void;
  format: ReturnType<typeof sidebarFormat>;
  appearance: MarkdownAppearance;
  onAppearance: (value: MarkdownAppearance) => void;
  documentTitle?: string;
  extended: boolean;
}) {
  const [tab, setTab] = useState<typeof tabs[number]>("插入");
  const id = useId();
  const title = documentTitle || rows.find(row => /^# [^\n]+$/.test(row.text))?.text.slice(2);
  function item(kind: AxisInsertItem) {
    const { label, icon: Icon } = insertItems.find(entry => entry.kind === kind)!;
    const disabled = (kind === "image" || kind === "file") && !hasFiles;
    return <button key={kind} type="button" className="axis-md-tool" aria-label={label}
      title={kind === "file" ? "从文件选择附件" : kind === "image" ? "从文件选择图片" : label} draggable={!disabled} disabled={disabled}
      onDragStart={event => { event.dataTransfer.setData(axisToolMime, kind); event.dataTransfer.effectAllowed = "copy"; }}
      onClick={() => onAction(kind)}>{kind === "divider" ? <i className="axis-md-divider-sample" /> :
        <><Icon aria-hidden="true" /><span>{label}</span></>}<GripVertical className="axis-md-tool-grip" aria-hidden="true" /></button>;
  }
  return <aside className="axis-md-tools" aria-label="Markdown 工具栏" style={appearanceStyle(appearance)}>
    <div className="axis-md-tools-head">
      {open && <div role="tablist" aria-label="Markdown 工具" onKeyDown={event => {
        const index = tabs.indexOf(tab);
        const next = event.key === "ArrowRight" ? (index + 1) % tabs.length :
          event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length :
          event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault();
        setTab(tabs[next]);
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next].focus();
      }}>{tabs.map((name, index) => <button key={name} type="button" role="tab" id={id + index}
        aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} aria-controls={id + "panel"}
        onClick={() => setTab(name)}>{name}</button>)}</div>}
      {toggle && <button type="button" className="axis-md-tools-toggle" title={open ? "收起 Markdown 工具栏" : "展开 Markdown 工具栏"}
        aria-expanded={open} aria-controls={id + "panel"} onClick={toggle}>
        {open ? <PanelRightClose /> : <PanelRightOpen />}
      </button>}
    </div>
    <div role="tabpanel" id={id + "panel"} aria-labelledby={open ? id + tabs.indexOf(tab) : undefined}
      hidden={!open} className="axis-md-tools-panel">
      {open && tab === "插入" && <>
        {onPasteClipboard && <button type="button" className="axis-md-tool axis-md-clipboard" disabled={!hasFiles || !format.anchored}
          title="在光标处粘贴剪贴板中的图片或文件" onMouseDown={e => e.preventDefault()} onClick={onPasteClipboard}>
          <ClipboardPaste aria-hidden="true" /><span>粘贴附件</span></button>}
        <p className="axis-md-tools-hint">将下列项目拖放到文档中</p>
        <div className="axis-md-tool-list">{insertItems.filter(({ kind }) =>
          kind !== "divider" && kind !== "table" && (extended || kind !== "codeBlock")).map(({ kind }) => item(kind))}</div>
        {extended && <section className="axis-md-insert-group"><h2>合集</h2>{item("table")}</section>}
        <section className="axis-md-insert-group"><h2>插入线</h2>{item("divider")}</section>
        {extended && <TablePicker choose={(rows, columns) => onAction({ type: "table", rows, columns })} />}
      </>}
      {open && tab === "格式" && <>
        <section className="axis-md-format-section"><h3>文本</h3>
          <div className="axis-md-format-grid">{headingTiles.filter(([key]) => extended || (key !== "h4" && key !== "h6")).map(([key, name, label]) =>
            <button type="button" key={key} data-format={key} title={label} aria-label={label} disabled={!format.writable}
              aria-pressed={format.block === key} onMouseDown={e => e.preventDefault()} onClick={() => onAction(key)}>{name}</button>)}</div>
        </section>
        <section className="axis-md-format-section"><h3>分组</h3>
          <div className="axis-md-format-pair"><button type="button" onClick={() => onAction("page")} disabled={!format.anchored}><FileText />页面</button>
            {extended && <button type="button" onClick={() => onAction("table")} disabled={!format.anchored}><Table2 />表格</button>}</div>
        </section>
        <div className="axis-md-format-bars">{formatGroups.map((group, index) => <div key={index} role="group" aria-label={index ? "段落格式" : "文字格式"}>
          {group.filter(([key]) => extended || (key !== "strike" && key !== "code")).map(([key, label, Icon]) =>
            <button key={key} type="button" aria-label={label} title={label} disabled={!format.writable}
              aria-pressed={format.block === key || format.mark === key} onMouseDown={e => e.preventDefault()}
              onClick={() => onAction(key)}><Icon aria-hidden="true" /></button>)}</div>)}</div>
        <section className="axis-md-format-section"><h3>装饰</h3>
          <div className="axis-md-format-pair"><button type="button" aria-pressed={format.mark === "highlight"} disabled={!format.writable}
            onMouseDown={e => e.preventDefault()} onClick={() => onAction("highlight")}><Highlighter />高亮</button>
            <button type="button" disabled={!format.anchored} onClick={() => onAction("note")}><Info />提示块</button></div>
        </section>
        {extended && <details className="axis-md-more-formats" open={format.block === "h5" || undefined}><summary>更多标题</summary>
          <button type="button" disabled={!format.writable} aria-pressed={format.block === "h5"} onMouseDown={e => e.preventDefault()}
            onClick={() => onAction("h5")}>五级标题</button></details>}
      </>}
      {open && tab === "样式" && <MarkdownAppearancePanel value={appearance} onChange={onAppearance} title={title} />}
      {open && tab === "信息" && <MarkdownInfo rows={rows} title={title} />}
    </div>
  </aside>;
}

export function AxisPageTargetForm({ finish }: { finish: (target: string | null) => void }) {
  const [value, setValue] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (value.trim()) finish(value.trim());
  }
  return <form className="axis-md-page-target" onSubmit={submit} onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); finish(null); }
  }}>
    <label>目标页面<input autoFocus value={value} onChange={e => setValue(e.target.value)} required /></label>
    <button type="submit" disabled={!value.trim()}>插入页面链接</button>
    <button type="button" onClick={() => finish(null)}>取消</button>
  </form>;
}
