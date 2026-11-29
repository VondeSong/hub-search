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
  const active = useRef<Draft | null>(null);
  const dirty = useRef(false);
  const composing = useRef(false);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  function cancel() {
    Object.values(timers.current).forEach(clearTimeout);
    timers.current = {};
  }
  function checkpoint() {
    if (active.current && dirty.current) localStorage.setItem(key + ".draft", JSON.stringify(active.current));
  }
  function refresh() {
    if (composing.current) return;
    try {
      const source = localStorage.getItem(key) ?? JSON.stringify(initial);
      const remote: Row[] = JSON.parse(source);
      const local = active.current;
      if (!local || !dirty.current) {
        setSaved(remote);
        if (local) { active.current = {base: source, rows: remote}; setDraft(active.current); }
        return;
      }
      checkpoint();
      if (!navigator.onLine) { setMessage("离线 · 本机已保存"); return; }
      const base: Row[] = JSON.parse(local.base);
      const order = (list: Row[]) => list.map(r => r.id).join(",");
      const localMoved = order(base) !== order(local.rows);
      if (localMoved && order(base) !== order(remote) && order(remote) !== order(local.rows)) {
        setConflict(true); setMessage("示例两端调整了顺序"); return;
      }
      const layout = localMoved ? local.rows : remote;
      let blocked = false;
      const merged = layout.map(r => {
        const old = base.find(b => b.id === r.id);
        const own = local.rows.find(b => b.id === r.id);
        const other = remote.find(b => b.id === r.id);
        if (!old || !own || !other) { blocked = true; return r; }
        if (own.text === old.text || own.text === other.text) return other;
        if (other.text === old.text) return own;
        blocked = true; return own;
      });
      if (blocked) { setConflict(true); setMessage("两端修改了同一段"); return; }
      const next = JSON.stringify(merged);
      if (next !== source) localStorage.setItem(key, next);
      active.current = {base:next,rows:merged}; dirty.current = false;
      localStorage.removeItem(key + ".draft"); cancel(); setDraft(active.current); setSaved(merged);
      setConflict(false); setMessage("已同步到浏览器示例");
    } catch { setMessage("浏览器存储不可用，修改保留在内存中"); }
  }
  function schedule() {
    if (composing.current) return;
    function after(name: string, ms: number, fn: () => void, reset: boolean) {
      if (reset) clearTimeout(timers.current[name]);
      else if (timers.current[name]) return;
      timers.current[name] = setTimeout(() => { delete timers.current[name]; fn(); }, ms);
    }
    const save = () => { try { checkpoint(); setMessage("本机已保存 · 待同步"); } catch { setMessage("仅保存在内存中"); } };
    after("local",1000,save,true); after("localMax",5000,save,false);
    after("remote",3000,refresh,true); after("remoteMax",15000,refresh,false);
  }
  useEffect(() => {
    const stored = localStorage.getItem(key + ".draft");
    if (stored) { try { active.current = JSON.parse(stored); dirty.current = true; } catch { setMessage("无法恢复浏览器草稿"); } }
    refresh();
    const pull = (e: StorageEvent) => { if (e.key === key && !dirty.current) refresh(); };
    window.addEventListener("storage",pull); window.addEventListener("online",refresh);
    window.addEventListener("pagehide",checkpoint);
    return () => { checkpoint(); cancel(); window.removeEventListener("storage",pull); window.removeEventListener("online",refresh); window.removeEventListener("pagehide",checkpoint); };
  }, [key]);
  function open() {
    const current = localStorage.getItem(key) ?? JSON.stringify(initial);
    active.current ??= {base:current,rows:JSON.parse(current)};
    setDraft(active.current); setHistory([]); setMessage("浏览器示例 · 可在两个标签页编辑同一页");
  }
  function persist(rows: Row[], undo = false) {
    if (!draft) return;
    active.current = {...draft, rows}; dirty.current = true;
    setHistory(undo ? history.slice(0,-1) : [...history.slice(-49),draft.rows]);
    setDraft(active.current); setMessage("待同步"); schedule();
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
  function useLatest() {
    try {
      const latest = localStorage.getItem(key) ?? JSON.stringify(initial);
      const rows: Row[] = JSON.parse(latest);
      localStorage.removeItem(key + ".draft");
      cancel(); dirty.current = false; active.current = {base:latest,rows}; setDraft(active.current); setSaved(rows); setHistory([]);
      setConflict(false); setMessage("已读取最新示例");
    } catch { setMessage("无法读取最新示例，草稿已保留"); }
  }
  const rows = draft?.rows ?? saved;
  return <section ref={region} tabIndex={-1} aria-label="正文块" onKeyDown={e => {
    if (draft && history.length && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault(); persist(history[history.length - 1], true);
    }
  }}>
    {draft ? <div>
      <button disabled={!history.length} onClick={() => persist(history[history.length - 1], true)}>撤销</button>
      <button onClick={() => { refresh(); if (!dirty.current) {active.current=null; setDraft(null);} }}>返回阅读</button></div> : <button onClick={open}>编辑正文块</button>}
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
      <textarea onCompositionStart={() => {composing.current=true; cancel();}} onCompositionEnd={() => {composing.current=false; schedule();}} aria-label={`第 ${i+1} 块正文`} value={row.text ?? ""} style={{ width: "100%" }}
        onChange={e => { if (/[\r\n]/.test(e.target.value)) { setMessage("每个块只支持一段文字，请分段输入。"); return; } persist(rows.map(r => r.id === row.id ? { ...r, text: e.target.value } : r)); }}/>
    </div> : <div key={row.id}>{draft && <small>只读块</small>}
      {row.type === "h2" ? <h2>{row.text}</h2> : row.items ? <ul>{row.items.map((item,j) => <li key={j}>{item}</li>)}</ul> :
        row.type === "quote" ? <blockquote>{row.text}</blockquote> : row.type === "callout" ? <aside className="lb-callout">{row.text}</aside> : <p>{row.text}</p>}
    </div>)}
  </section>;
}
