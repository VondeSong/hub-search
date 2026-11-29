"use client";
import { useEffect, useRef, useState } from "react";
import type { Section } from "./data";

type Row = Section & { id: number };
type Draft = { base: string; rows: Row[] };

export function PreviewBlockDemo({ documentId, provider, sections }: { provider: "craft" | "obsidian"; documentId: string; sections: Section[] }) {
  const key = "hub.preview-block-demo." + documentId;
  const region = useRef<HTMLElement>(null);
  const initial = sections.map((section, id) => ({ ...section, id }));
  const [saved, setSaved] = useState<Row[]>(initial);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<Row[][]>([]);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key);
      if (stored) setSaved(JSON.parse(stored));
    } catch { setMessage("无法读取浏览器示例"); }
  }, [key]);
  function open() {
    try {
      const current = localStorage.getItem(key) ?? JSON.stringify(initial);
      const old = localStorage.getItem(key + ".draft");
      setSaved(JSON.parse(current));
      setDraft(old ? JSON.parse(old) : { base: current, rows: JSON.parse(current) });
      setHistory([]);
      setConflict(false);
      setMessage(old ? "已恢复本地草稿" : "");
    } catch { setMessage("无法读取浏览器草稿"); }
  }
  function persist(rows: Row[], undo = false) {
    if (!draft) return;
    const next = { ...draft, rows };
    setHistory(undo ? history.slice(0, -1) : [...history, draft.rows]);
    setDraft(next);
    try { localStorage.setItem(key + ".draft", JSON.stringify(next)); }
    catch { setMessage("草稿仅在本页内存中"); }
  }
  function movable(from: number, to: number) {
    return !!draft && from >= 0 && to >= 0 && to < draft.rows.length && from !== to &&
      draft.rows.slice(Math.min(from, to), Math.max(from, to) + 1).every(row => row.type === "p");
  }
  function move(from: number, to: number) {
    if (!draft || !movable(from, to)) return;
    const rows = draft.rows.slice();
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    persist(rows);
    region.current?.focus();
  }
  function commit() {
    if (!draft) return;
    try {
      if (provider === "craft") {
        localStorage.setItem(key + ".draft", JSON.stringify(draft));
        setMessage("草稿已保存在浏览器。桌面端会打开对应的 Craft 原文。");
        return;
      }
      if ((localStorage.getItem(key) ?? JSON.stringify(initial)) !== draft.base) {
        setConflict(true); setMessage("示例来源已变化，草稿已保留。"); return;
      }
      localStorage.setItem(key, JSON.stringify(draft.rows));
      localStorage.removeItem(key + ".draft");
      setSaved(draft.rows); setDraft(null); setMessage("已提交到浏览器示例");
    } catch { setMessage("保存失败，草稿仍可编辑"); }
  }
  function useLatest() {
    try {
      const latest = localStorage.getItem(key) ?? JSON.stringify(initial);
      const rows: Row[] = JSON.parse(latest);
      localStorage.removeItem(key + ".draft");
      setDraft({base: latest, rows}); setSaved(rows); setHistory([]);
      setConflict(false); setMessage("已读取最新示例");
    } catch { setMessage("无法读取最新示例，草稿已保留"); }
  }
  const rows = draft?.rows ?? saved;
  return <section ref={region} tabIndex={-1} aria-label="正文块" onKeyDown={e => {
    if (draft && history.length && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault(); persist(history[history.length - 1], true);
    }
  }}>
    {draft ? <div><button onClick={commit}>{provider === "craft" ? "保存 Craft 本地草稿" : "提交示例"}</button>
      <button disabled={!history.length} onClick={() => persist(history[history.length - 1], true)}>撤销</button>
      <button onClick={() => setDraft(null)}>返回阅读</button></div> : <button onClick={open}>编辑正文块</button>}
    <div role="status">{message}</div>
    {draft && conflict && <button onClick={useLatest}>放弃当前草稿并读取最新示例</button>}
    {rows.map((row, i) => row.type === "p" && draft ? <div key={row.id}
      style={{ borderTop: over === i && drag !== null && drag > i ? "2px solid currentColor" : "2px solid transparent",
        borderBottom: over === i && drag !== null && drag < i ? "2px solid currentColor" : "2px solid transparent" }}
      onDragOver={e => { if (drag !== null && movable(drag, i)) { e.preventDefault(); setOver(i); } }}
      onDrop={e => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); setOver(null); }}>
      <button draggable aria-label="拖动段落" onDragStart={e => { e.dataTransfer.setData("text/plain", String(row.id)); setDrag(i); }}
        onDragEnd={() => { setDrag(null); setOver(null); }}>⠿</button>
      <button disabled={!movable(i, i-1)} onClick={() => move(i, i-1)}>上移</button>
      <button disabled={!movable(i, i+1)} onClick={() => move(i, i+1)}>下移</button>
      <textarea aria-label={`第 ${i+1} 块正文`} value={row.text ?? ""} style={{ width: "100%" }}
        onChange={e => { if (/[\r\n]/.test(e.target.value)) { setMessage("每个块只支持一段文字，请分段输入。"); return; } persist(rows.map(r => r.id === row.id ? { ...r, text: e.target.value } : r)); }}/>
    </div> : <div key={row.id}>{draft && <small>只读块</small>}
      {row.type === "h2" ? <h2>{row.text}</h2> : row.items ? <ul>{row.items.map((item,j) => <li key={j}>{item}</li>)}</ul> :
        row.type === "quote" ? <blockquote>{row.text}</blockquote> : row.type === "callout" ? <aside className="lb-callout">{row.text}</aside> : <p>{row.text}</p>}
    </div>)}
  </section>;
}
