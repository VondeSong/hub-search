import { useId, useState, type FormEvent } from "react";
import {
  Bold, FileText, GripVertical, Highlighter, Image, Info, Italic, Minus,
  PanelRightClose, PanelRightOpen, Paperclip, TextCursorInput,
} from "lucide-react";
import { blockTypes, type BlockType } from "./PreviewBlockOperations";
import type { Row } from "./PreviewEditSync";
import { parseMarkdownPageLink } from "./AxisMarkdownModel";
import "./AxisMarkdownSidebar.css";

const insertItems = [
  { kind: "text", label: "文本", icon: TextCursorInput },
  { kind: "page", label: "页面", icon: FileText },
  { kind: "file", label: "文件附件", icon: Paperclip },
  { kind: "image", label: "图片", icon: Image },
  { kind: "divider", label: "分隔线", icon: Minus },
] as const;
const styles = [
  { kind: "bold", label: "粗体", icon: Bold },
  { kind: "italic", label: "斜体", icon: Italic },
  { kind: "highlight", label: "高亮", icon: Highlighter },
  { kind: "note", label: "提示块", icon: Info },
] as const;
export type AxisInsertItem = typeof insertItems[number]["kind"];
export type AxisSidebarAction = AxisInsertItem | BlockType | typeof styles[number]["kind"];
export const axisToolMime = "application/x-axis-markdown-tool";
export function isInsertItem(value: string): value is AxisInsertItem {
  return insertItems.some(item => item.kind === value);
}

const tabs = ["插入", "格式", "样式", "信息"] as const;
export default function AxisMarkdownSidebar({ onAction, hasFiles, rows, open, toggle }: {
  onAction: (action: AxisSidebarAction) => void;
  hasFiles: boolean;
  rows: Row[];
  open: boolean;
  toggle: () => void;
}) {
  const [tab, setTab] = useState<typeof tabs[number]>("插入");
  const id = useId();
  return <aside className="axis-md-tools" aria-label="Markdown 工具栏">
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
      <button type="button" className="axis-md-tools-toggle" title={open ? "收起 Markdown 工具栏" : "展开 Markdown 工具栏"}
        aria-expanded={open} aria-controls={id + "panel"} onClick={toggle}>
        {open ? <PanelRightClose /> : <PanelRightOpen />}
      </button>
    </div>
    <div role="tabpanel" id={id + "panel"} aria-labelledby={open ? id + tabs.indexOf(tab) : undefined}
      hidden={!open} className="axis-md-tools-panel">
      {open && tab === "插入" && <>
        <p className="axis-md-tools-hint">点击或拖入文档</p>
        <div className="axis-md-tool-list">{insertItems.map(({ kind, label, icon: Icon }) => {
          const disabled = (kind === "image" || kind === "file") && !hasFiles;
          return <button key={kind} type="button" className="axis-md-tool" draggable={!disabled} disabled={disabled}
            onDragStart={event => {
              event.dataTransfer.setData(axisToolMime, kind);
              event.dataTransfer.effectAllowed = "copy";
            }} onClick={() => onAction(kind)}>
            <Icon aria-hidden="true" /><span>{label}</span><GripVertical className="axis-md-tool-grip" aria-hidden="true" />
          </button>;
        })}</div>
      </>}
      {open && tab === "格式" && <div className="axis-md-tool-list">{(Object.keys(blockTypes) as BlockType[]).map(kind =>
        <button className="axis-md-tool" type="button" key={kind} onClick={() => onAction(kind)}>{blockTypes[kind]}</button>)}</div>}
      {open && tab === "样式" && <div className="axis-md-tool-list">{styles.map(({ kind, label, icon: Icon }) =>
        <button className="axis-md-tool" type="button" key={kind} onClick={() => onAction(kind)}>
          <Icon aria-hidden="true" />{label}</button>)}</div>}
      {open && tab === "信息" && <dl className="axis-md-tool-info">
        <div><dt>文档块</dt><dd>{rows.length}</dd></div>
        <div><dt>页面链接</dt><dd>{rows.filter(row => row.group !== null && !row.editKind && parseMarkdownPageLink(row.text)).length}</dd></div>
      </dl>}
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
