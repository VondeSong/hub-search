"use client";
import { useEffect, useRef, useState } from "react";
import { Check, Ellipsis, GripVertical, Pencil, Redo2, Undo2 } from "lucide-react";
import { CraftDemoText } from "./CraftDemoText";
import type { Section } from "./data";
import "./preview-block-demo.css";

type Row = Section & { id: number };
type Draft = { base: string; rows: Row[] };

export function PreviewBlockDemo({ documentId, provider, sections, onOpenPage }: { provider: "craft" | "obsidian"; documentId: string; sections: Section[]; onOpenPage?: (id: string) => void }) {
  const key = "hub.preview-block-demo." + documentId;
  const region = useRef<HTMLElement>(null);
  const initial = sections.map((section, id) => ({ ...section, id }));
  const [saved, setSaved] = useState<Row[]>(initial);
  const [editing, setEditing] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const [redoRows, setRedoRows] = useState<Row[][]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<Row[][]>([]);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [typing, setTyping] = useState<number | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [compare, setCompare] = useState<{version:string; remote:Row[]; ids:number[]} | null>(null);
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
        setCompare(null); setConflict(true); setMessage("示例两端调整了顺序"); return;
      }
      const layout = localMoved ? local.rows : remote;
      let blocked = false;
      const overlap:number[] = [];
      const merged = layout.map(r => {
        const old = base.find(b => b.id === r.id);
        const own = local.rows.find(b => b.id === r.id);
        const other = remote.find(b => b.id === r.id);
        if (!old || !own || !other) { blocked = true; return r; }
        const equal = (a: Row, b: Row) => a.text === b.text && JSON.stringify(a.runs) === JSON.stringify(b.runs);
        if (equal(own, old) || equal(own, other)) return other;
        if (equal(other, old)) return own;
        overlap.push(r.id); blocked = true; return own;
      });
      if (blocked) { setCompare({version:source,remote,ids:overlap}); setConflict(true); setMessage("两端修改了同一段"); return; }
      const next = JSON.stringify(merged);
      if (next !== source) localStorage.setItem(key, next);
      active.current = {base:next,rows:merged}; dirty.current = false;
      localStorage.removeItem(key + ".draft"); cancel(); setDraft(active.current); setSaved(merged);
      setCompare(null); setConflict(false); setMessage("已同步到浏览器示例");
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
    if (editing) return;
    const current = localStorage.getItem(key) ?? JSON.stringify(initial);
    active.current ??= {base:current,rows:JSON.parse(current)};
    setDraft(active.current); setEditing(true); setHistory([]); setRedoRows([]);
    if (!dirty.current) setMessage("");
  }
  function close() {
    checkpoint(); setEditing(false); setTyping(null); setMenu(null);
    requestAnimationFrame(() => pencil.current?.focus());
  }
  function persist(rows: Row[], undo = false) {
    const current = active.current;
    if (!current) return;
    active.current = {...current, rows}; dirty.current = true;
    if (!undo) setRedoRows([]);
    setHistory(undo ? history.slice(0,-1) : [...history.slice(-49),current.rows]);
    setDraft(active.current); setMessage("待同步"); schedule();
  }
  function movable(from: number, to: number) {
    return !!draft && from >= 0 && to >= 0 && to < draft.rows.length && from !== to &&
      draft.rows.slice(Math.min(from, to), Math.max(from, to) + 1).every(row => row.type === "p" || provider === "craft" && row.type === "h2");
  }
  function move(from: number, to: number) {
    if (!draft || !movable(from, to)) return;
    const rows = draft.rows.slice();
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    persist(rows);
    setMenu(null);
    requestAnimationFrame(() => region.current?.querySelector<HTMLButtonElement>(`[data-block="${rows[to].id}"] .pb-grip`)?.focus());
  }
  function useLatest() {
    try {
      const latest = localStorage.getItem(key) ?? JSON.stringify(initial);
      const rows: Row[] = JSON.parse(latest);
      localStorage.removeItem(key + ".draft");
      cancel(); dirty.current = false; active.current = {base:latest,rows}; setDraft(active.current); setSaved(rows); setHistory([]);
      setCompare(null); setConflict(false); setMessage("已读取最新示例");
    } catch { setMessage("无法读取最新示例，草稿已保留"); }
  }
  function undo() {
    if (!draft || !history.length) return;
    setRedoRows([...redoRows, draft.rows]); persist(history[history.length - 1], true);
  }
  function redo() {
    if (!draft || !redoRows.length) return;
    const next = redoRows[redoRows.length - 1];
    active.current = {...draft,rows:next}; setDraft(active.current); dirty.current=true;
    setHistory([...history,draft.rows]); setRedoRows(redoRows.slice(0,-1)); setMessage("待同步"); schedule();
  }
  const rows = editing && draft ? draft.rows : saved;
  return <section className="pb-document" ref={region} tabIndex={-1} aria-label="正文块" onKeyDown={e => {
    if (!editing || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      if (menu !== null || typing !== null) {
        const id = menu ?? typing;
        const button = menu !== null ? ".pb-more" : ".pb-text";
        setMenu(null); setTyping(null);
        requestAnimationFrame(() => {
          const block = region.current?.querySelector<HTMLElement>(`[data-block="${id}"]`);
          if (provider === "craft" && menu === null) block?.focus();
          else block?.querySelector<HTMLButtonElement>(button)?.focus();
        });
      } else close();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || e.shiftKey && e.key.toLowerCase() === "z")) { e.preventDefault(); redo(); return; }
    if (draft && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); refresh(); return; }
    if (draft && history.length && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault(); undo();
    }
  }}>
    <div className="pb-actions">
      <span role="status">{message}</span>
      {editing && draft ? <>
        <button title="撤销" aria-label="撤销" disabled={!history.length} onClick={undo}><Undo2 size={15}/></button>
        <button title="重做" aria-label="重做" disabled={!redoRows.length} onClick={redo}><Redo2 size={15}/></button>
        {dirty.current && <button disabled={conflict} onClick={refresh}>立即同步</button>}
        <button aria-label="返回阅读" title="返回阅读" onClick={close}><Check size={16}/>完成</button>
      </> : <button ref={pencil} title="编辑正文块" aria-label="编辑正文块" onClick={open}><Pencil size={16}/></button>}
    </div>
    {editing && draft && conflict && <button onClick={useLatest}>放弃当前草稿并读取最新示例</button>}
    {editing && draft && conflict && compare && compare.ids.length > 0 && <form onSubmit={e => {
      e.preventDefault();
      if ((localStorage.getItem(key) ?? JSON.stringify(initial)) !== compare.version) { refresh(); return; }
      const data = new FormData(e.currentTarget);
      const base:Row[] = JSON.parse(draft.base);
      const localMoved = draft.rows.some((r,i) => r.id !== base[i]?.id);
      const layout = localMoved ? draft.rows : compare.remote;
      const next = layout.map(r => {
        const source = compare.remote.find(s => s.id === r.id)!;
        const own = draft.rows.find(s => s.id === r.id);
        const previous = base.find(s => s.id === r.id);
        if (compare.ids.includes(r.id)) {
          if (own && (own.runs || source.runs)) return data.get(String(r.id)) === "source" ? source : own;
          return {...source,text:String(data.get(String(r.id)) ?? source.text)};
        }
        return own && own.text !== previous?.text ? own : source;
      });
      active.current = {base:compare.version,rows:next}; setDraft(active.current); dirty.current = true; refresh();
    }}>
      {compare.ids.map(id => <label key={id}>同段冲突
        <span>来源：{compare.remote.find(r => r.id === id)?.text}</span>
        {draft.rows.find(r => r.id === id)?.runs || compare.remote.find(r => r.id === id)?.runs
          ? <select name={String(id)} aria-label="选择保留的富文本"><option value="local">保留本机：{draft.rows.find(r=>r.id===id)?.text}</option><option value="source">采用来源</option></select>
          : <input name={String(id)} defaultValue={draft.rows.find(r => r.id === id)?.text} aria-label="合并后的示例段落" />}
      </label>)}<button>应用合并文本</button>
    </form>}
    {rows.map((row, i) => (provider === "craft" && (row.type === "p" || row.type === "h2") || row.type === "p" && draft && editing) ? <div className="pb-row" tabIndex={-1} key={row.id} data-block={row.id} data-drop={over === i && drag !== null ? (drag > i ? "before" : "after") : undefined} onKeyDown={e=>{if (!e.nativeEvent.isComposing && e.altKey && ["ArrowUp","ArrowDown"].includes(e.key)) {e.preventDefault(); move(i,i+(e.key==="ArrowUp"?-1:1));}}}
      onDragOver={e => { if (drag !== null && movable(drag, i)) { e.preventDefault(); setOver(i); } }}
      onDrop={e => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); setOver(null); }}>
      {editing && (movable(i,i-1) || movable(i,i+1)) && <button className="pb-grip" draggable aria-label={`拖动第 ${i+1} 段`} title="拖动段落（Alt + ↑ / ↓）" onDragStart={e => { e.dataTransfer.setData("text/plain", String(row.id)); e.dataTransfer.effectAllowed="move"; setDrag(i); }}
        onDragEnd={() => { setDrag(null); setOver(null); }}><GripVertical size={16}/></button>}
      {provider === "craft" ? (() => {
        const Block = row.type === "h2" ? "h2" : "p";
        return <Block className="pb-craft-block">{(row.runs ?? [{text: row.text ?? ""}]).map((run,index) => {
          const label = (row.type === "h2" ? "标题" : "正文") + "第 " + (i+1) + " 块，第 " + (index+1) + " 段文本";
          let content = <CraftDemoText text={run.text} label={label} onActivate={()=>{open();setMenu(null);setTyping(row.id);}}
            onComposing={value=>{composing.current=value;if(value)cancel();else schedule();}}
            onChange={value=>{
              const current = active.current;
              if (!current) return;
              const previous = current.rows.find(item=>item.id===row.id);
              if (value === (previous?.runs?.[index]?.text ?? previous?.text)) return;
              persist(current.rows.map(item=>{
                if (item.id!==row.id) return item;
                if (!item.runs) return {...item,text:value};
                const runs=item.runs.map((part,n)=>n===index ? {...part,text:value} : part);
                return {...item,runs,text:runs.map(part=>part.text).join("")};
              }));
            }} />;
          if (run.bold) content = <strong>{content}</strong>;
          if (run.italic) content = <em>{content}</em>;
          if (run.highlight) content = <mark>{content}</mark>;
          return <span key={index} className={run.target ? "pb-craft-link" : undefined} data-target={run.target}>
            {content}{run.target && <button title="打开链接" aria-label={"打开链接 " + run.text} onClick={()=>onOpenPage?.(run.target!)}>↗</button>}
          </span>;
        })}</Block>;
      })() : typing === row.id ? <textarea autoFocus rows={1} className="pb-input" onBlur={()=>{if (!composing.current) setTyping(null);}}
        onCompositionStart={() => {composing.current=true; cancel();}} onCompositionEnd={() => {composing.current=false; schedule();}} aria-label={`第 ${i+1} 块正文`} value={row.text ?? ""}
        onChange={e => { if (/[\r\n]/.test(e.target.value)) { setMessage("每个块只支持一段文字，请分段输入。"); return; } persist(rows.map(r => r.id === row.id ? { ...r, text: e.target.value } : r)); }}/> :
        <button className="pb-text" aria-label={`编辑第 ${i+1} 段正文`} onClick={()=>{setMenu(null);setTyping(row.id);}}>{row.text}</button>}
      {editing && (movable(i,i-1) || movable(i,i+1)) && <div className="pb-options" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu(null);}}>
        <button className="pb-more" aria-label={`第 ${i+1} 段操作`} aria-expanded={menu===row.id} onClick={()=>setMenu(menu===row.id?null:row.id)}><Ellipsis size={16}/></button>
        {menu===row.id && <div className="pb-popup"><button disabled={!movable(i,i-1)} onClick={()=>move(i,i-1)}>上移</button><button disabled={!movable(i,i+1)} onClick={()=>move(i,i+1)}>下移</button></div>}
      </div>}
    </div> : <div key={row.id}>
      {row.type === "h2" ? <h2>{row.text}</h2> : row.items ? <ul>{row.items.map((item,j) => <li key={j}>{item}</li>)}</ul> :
        row.type === "quote" ? <blockquote>{row.text}</blockquote> : row.type === "callout" ? <aside className="lb-callout">{row.text}</aside> : <p>{row.text}</p>}
    </div>)}
  </section>;
}
