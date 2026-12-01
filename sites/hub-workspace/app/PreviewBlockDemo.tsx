"use client";
import { useEffect, useRef, useState } from "react";
import { Check, Ellipsis, GripVertical, Plus, Pencil, Redo2, Undo2 } from "lucide-react";
import { CraftDemoText } from "./CraftDemoText";
import type { Section } from "./data";
import "./preview-block-demo.css";

const blockStyles = [
  ["paragraph","正文"], ["h1","一级标题"], ["h2","二级标题"], ["h3","三级标题"],
  ["bullet","项目列表"], ["number","编号列表"], ["task","待办"], ["quote","引用"],
] as const;
type Style = typeof blockStyles[number][0];
type Row = Section & { id: number; style?: Style; depth?: number; done?: boolean };
const plain = (row: Row) => !row.items && !row.runs && row.type !== "callout";
const styleOf = (row: Row): Style => row.style ?? (row.type === "h2" || row.type === "quote" ? row.type : "paragraph");
const listStyle = (row: Row) => ["bullet","number","task"].includes(styleOf(row));
function takeId(used: Set<number>) {
  let id: number;
  do { id = crypto.getRandomValues(new Uint32Array(1))[0]; } while (used.has(id));
  used.add(id);
  return id;
}
const newId = (rows: Row[]) => takeId(new Set(rows.map(row => row.id)));
function pastedLines(text: string, style: Style) {
  const lines = text.split(/\r\n|[\r\n]/);
  if (style !== "number" && style !== "bullet") return lines;
  const marker = style === "number" ? /^\d{1,9}[.)] / : /^[-+*] /;
  const complexBody = /^(?:\s|>|#{1,6}[ \t]|(?:[-+*]|\d+[.)])[ \t]|\[[ xX]\](?:\s|$)|`{3,}|~{3,})/;
  let marked = 0;
  const stripped: string[] = [];
  for (const line of lines) {
    if (!line) { stripped.push(line); continue; }
    const prefix = marker.exec(line);
    if (!prefix) return lines;
    const body = line.slice(prefix[0].length);
    if (complexBody.test(body)) return lines;
    marked++;
    stripped.push(body);
  }
  return marked >= 2 ? stripped : lines;
}
type Draft = { base: string; rows: Row[] };
type TextSelection = { id: number; start: number; end: number };
type SelectionChange = { before: TextSelection; after: TextSelection };
type HistoryStep = { rows: Row[]; selection?: SelectionChange };

export function PreviewBlockDemo({ documentId, provider, sections, onOpenPage }: { provider: "craft" | "obsidian"; documentId: string; sections: Section[]; onOpenPage?: (id: string) => void }) {
  const key = "hub.preview-block-demo." + documentId;
  const region = useRef<HTMLElement>(null);
  const initial = sections.map((section, id) => ({ ...section, id }));
  const [saved, setSaved] = useState<Row[]>(initial);
  const [editing, setEditing] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const [redoRows, setRedoRows] = useState<HistoryStep[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<HistoryStep[]>([]);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<{index:number; after:boolean; depth:number} | null>(null);
  const [slash, setSlash] = useState<number | null>(null);
  const [choice, setChoice] = useState(0);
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
      const equal = (a: Row, b: Row) => JSON.stringify(a) === JSON.stringify(b);
      const changedRemoved = base.some(b => {
        const own = local.rows.find(r => r.id === b.id);
        const other = remote.find(r => r.id === b.id);
        return !own && !!other && !equal(b, other) || !other && !!own && !equal(b, own);
      });
      if (changedRemoved) { setCompare(null); setConflict(true); setMessage("删除的块在另一端已修改，草稿已保留"); return; }
      let blocked = false;
      const overlap:number[] = [];
      const merged = layout.map(r => {
        const old = base.find(b => b.id === r.id);
        const own = local.rows.find(b => b.id === r.id);
        const other = remote.find(b => b.id === r.id);
        if (!old && (!own || !other || equal(own, other))) return r;
        if (!old || !own || !other) { blocked = true; return r; }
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
    checkpoint(); setEditing(false); setTyping(null); setMenu(null); setSlash(null);
    requestAnimationFrame(() => pencil.current?.focus());
  }
  function updateRows(rows: Row[]) {
    const current = active.current;
    if (!current) return;
    active.current = {...current, rows}; dirty.current = true;
    setDraft(active.current); setMessage("待同步"); schedule();
  }
  function persist(rows: Row[], selection?: SelectionChange) {
    const current = active.current;
    if (!current) return;
    setHistory([...history.slice(-49), { rows: current.rows, selection }]);
    setRedoRows([]);
    updateRows(rows);
  }
  function movable(from: number, to: number) {
    return !!draft && from >= 0 && to >= 0 && to < draft.rows.length && from !== to &&
      draft.rows.slice(Math.min(from, to), Math.max(from, to) + 1).every(row => plain(row) || provider === "craft" && !!row.runs);
  }
  function branchEnd(rows: Row[], i: number) {
    let end = i + 1;
    while (end < rows.length && listStyle(rows[i]) && listStyle(rows[end]) && (rows[end].depth ?? 0) > (rows[i].depth ?? 0)) end++;
    return end;
  }
  function place(from: number, to: number, after: boolean, depth: number) {
    if (!draft || !movable(from,to)) return;
    const rows = draft.rows.slice();
    const end = branchEnd(rows,from);
    if (to>=from && to<end) return;
    const target = after ? branchEnd(rows,to) : to;
    const branch = rows.splice(from,end-from);
    const slot = target > from ? target-branch.length : target;
    const previous = rows[slot-1];
    const desired = listStyle(branch[0]) ? Math.min(depth, previous && listStyle(previous) ? (previous.depth??0)+1 : 0) : 0;
    const delta = desired - (branch[0].depth??0);
    rows.splice(slot,0,...branch.map(row=>delta ? {...row,depth:(row.depth??0)+delta} : row));
    if (JSON.stringify(rows) === JSON.stringify(draft.rows)) return;
    persist(rows);
    setMenu(null);
    requestAnimationFrame(() => region.current?.querySelector<HTMLButtonElement>(`[data-block="${branch[0].id}"] .pb-grip`)?.focus());
  }
  function move(from:number,to:number) {
    if (!draft || !movable(from,to)) return;
    if (to>from) to=branchEnd(draft.rows,from);
    if (to<draft.rows.length) place(from,to,to>from,draft.rows[to].depth??0);
  }
  function landing(event:React.DragEvent<HTMLDivElement>,i:number) {
    const bounds=event.currentTarget.getBoundingClientRect(), row=draft!.rows[i];
    const after=event.clientY >= bounds.top+bounds.height/2;
    const depth=(row.depth??0)+(after && listStyle(row) && event.clientX>bounds.left+24 ? 1 : 0);
    return {index:i,after,depth};
  }
  function focusText(id: number, offset = 0, end = offset) {
    setMenu(null); setSlash(null); setTyping(id);
    requestAnimationFrame(() => {
      const el = region.current?.querySelector<HTMLTextAreaElement>(`[data-block="${id}"] textarea`);
      el?.focus(); el?.setSelectionRange(offset, end);
    });
  }
  function insertBlock(i: number, duplicate = false) {
    const rows = active.current!.rows.slice();
    const end = branchEnd(rows,i);
    const used = rows.slice();
    const group = duplicate ? rows.slice(i,end) : [{type:"p" as const,text:""}];
    const copies = group.map(row => {const copy = {...row,id:newId(used)};used.push(copy);return copy;});
    rows.splice(end,0,...copies);persist(rows);focusText(copies[0].id);
  }
  function removeBlock(i: number) {
    const rows = active.current!.rows.slice();
    rows.splice(i,branchEnd(rows,i)-i);
    if (!rows.length) rows.push({id:newId(active.current!.rows),type:"p",text:""});
    persist(rows); focusText(rows[Math.max(0,i-1)].id);
  }
  function restyle(i: number, style: Style, fromSlash: boolean) {
    const rows = active.current!.rows.slice();
    rows[i] = {...rows[i], style, depth:0, done:false, text:fromSlash ? "" : rows[i].text};
    persist(rows); focusText(rows[i].id);
  }
  function depthAt(i: number, delta: number) {
    const rows = active.current!.rows.slice(), row = rows[i];
    if (!listStyle(row) || delta>0 && (!i || !listStyle(rows[i-1]) || (row.depth??0) > (rows[i-1].depth??0))) return;
    const depth = row.depth??0;
    if (depth + delta < 0 || depth + delta > 8) return;
    rows[i] = {...row,depth:depth+delta};
    for (let j=i+1;j<rows.length && listStyle(rows[j]) && (rows[j].depth??0)>depth;j++)
      rows[j] = {...rows[j],depth:(rows[j].depth??0)+delta};
    persist(rows);
  }
  function pasteText(event: React.ClipboardEvent<HTMLTextAreaElement>, i: number) {
    const current = active.current;
    if (!current || composing.current) return;
    const text = event.clipboardData.getData("text/plain");
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    const row = current.rows[i], style = styleOf(row);
    const lines = pastedLines(text, style);
    const { selectionStart: start, selectionEnd: end, value } = event.currentTarget;
    const continuedStyle = listStyle(row) || style === "quote" ? style : "paragraph";
    const ids = new Set(current.rows.map(item => item.id));
    const added: Row[] = lines.slice(1).map(line => ({
      id: takeId(ids), type: "p", text: line, style: continuedStyle, depth: listStyle(row) ? row.depth : 0,
    }));
    const last = added[added.length - 1];
    const caret = lines[lines.length - 1].length;
    last.text = lines[lines.length - 1] + value.slice(end);
    const insertion = branchEnd(current.rows, i);
    const rows = [
      ...current.rows.slice(0, i), { ...row, text: value.slice(0, start) + lines[0] },
      ...current.rows.slice(i + 1, insertion), ...added, ...current.rows.slice(insertion),
    ];
    const selection = { before: { id: row.id, start, end }, after: { id: last.id, start: caret, end: caret } };
    persist(rows, selection);
    focusText(last.id, caret);
  }
  function editKey(event: React.KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current || !active.current) return;
    const rows=active.current.rows.slice(), row=rows[i], el=event.currentTarget;
    const {selectionStart:start,selectionEnd:end,value}=el;
    if (slash === row.id && ["ArrowDown","ArrowUp","Escape","Enter"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      if (event.key==="Escape") setSlash(null);
      else if (event.key==="Enter") { const option=options(row)[choice]; if (option) restyle(i,option[0],true); }
      else setChoice(n=>Math.max(0,Math.min(options(row).length-1,n+(event.key==="ArrowDown"?1:-1))));
      return;
    }
    if (event.key==="Tab" && listStyle(row)) { event.preventDefault();depthAt(i,event.shiftKey?-1:1);return; }
    if (event.key==="Enter" && !event.shiftKey) {
      event.preventDefault();
      const id=newId(rows);
      rows[i]={...row,text:value.slice(0,start)};
      const next: Row = {id,type:"p",text:value.slice(end),style:listStyle(row)?styleOf(row):"paragraph",depth:listStyle(row)?row.depth:0};
      rows.splice(i+1,0,next);persist(rows);focusText(id);
    } else if (event.key==="Backspace" && !start && !end && i>0 && plain(rows[i-1])) {
      event.preventDefault();
      const prev=rows[i-1], prefix=prev.text??"";
      rows.splice(i-1,2,{...prev,text:prefix+value});persist(rows);focusText(prev.id,prefix.length);
    }
  }
  function options(row: Row) {
    const q=(row.text??"").slice(1).trim().toLowerCase();
    return blockStyles.filter(([style,name]) => (style+name).toLowerCase().includes(q));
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
    const step = history[history.length - 1];
    setRedoRows([...redoRows, { ...step, rows: draft.rows }]);
    setHistory(history.slice(0, -1));
    updateRows(step.rows);
    const caret = step.selection?.before;
    if (caret) focusText(caret.id, caret.start, caret.end);
  }
  function redo() {
    if (!draft || !redoRows.length) return;
    const step = redoRows[redoRows.length - 1];
    setHistory([...history, { ...step, rows: draft.rows }]);
    setRedoRows(redoRows.slice(0, -1));
    updateRows(step.rows);
    const caret = step.selection?.after;
    if (caret) focusText(caret.id, caret.start, caret.end);
  }
  function ordinal(rows: Row[], i: number) {
    const depth = rows[i].depth ?? 0;
    let number = 1;
    for (let j=i-1;j>=0;j--) {
      if ((rows[j].depth ?? 0)>depth) continue;
      if ((rows[j].depth ?? 0)<depth || styleOf(rows[j])!=="number") break;
      number++;
    }
    return number;
  }
  function append() {
    const rows = active.current?.rows;
    if (!rows) return;
    const id = newId(rows);
    persist([...rows,{id,type:"p",text:""}]);focusText(id);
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
    {rows.map((row, i) => (provider === "craft" && !!row.runs || plain(row) && (editing || !!row.style || provider === "craft")) ? <div className="pb-row" tabIndex={-1} key={row.id} data-block={row.id} data-style={styleOf(row)} style={{marginInlineStart:(row.depth??0)*22}} data-drop={over?.index === i && drag !== null ? (over.after ? "after" : "before") : undefined} onKeyDown={e=>{if (!e.nativeEvent.isComposing && e.altKey && ["ArrowUp","ArrowDown"].includes(e.key)) {e.preventDefault(); move(i,i+(e.key==="ArrowUp"?-1:1));}}}
      onDragOver={e => { if (drag !== null && movable(drag, i)) { e.preventDefault(); setOver(landing(e,i)); } }}
      onDrop={e => { e.preventDefault(); if (drag !== null && draft) {const next=landing(e,i); place(drag,i,next.after,next.depth);} setDrag(null); setOver(null); }}>
      {editing && (movable(i,i-1) || movable(i,i+1)) && <button className="pb-grip" draggable aria-label={`拖动第 ${i+1} 段`} title="拖动段落（Alt + ↑ / ↓）" onDragStart={e => { e.dataTransfer.setData("text/plain", String(row.id)); e.dataTransfer.effectAllowed="move"; setDrag(i); }}
        onDragEnd={() => { setDrag(null); setOver(null); }}><GripVertical size={16}/></button>}
      {editing && plain(row) && <button type="button" className="pb-add" aria-label={`在第 ${i+1} 块后添加正文`} onClick={()=>insertBlock(i)}><Plus size={14}/></button>}
      {listStyle(row) && <span className="pb-prefix">{styleOf(row)==="task" ? <input type="checkbox" aria-label="完成待办" checked={!!row.done} disabled={!editing} onChange={e=>persist(rows.map(r=>r.id===row.id?{...r,done:e.target.checked}:r))}/> : styleOf(row)==="number" ? ordinal(rows,i)+"." : "•"}</span>}
      {provider === "craft" && !!row.runs ? (() => {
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
      })() : typing === row.id ? <textarea autoFocus rows={1} className="pb-input" onPaste={e=>pasteText(e,i)} onKeyDown={e=>editKey(e,i)} onBlur={()=>{if (!composing.current) {setTyping(null);setSlash(null);}}}
        onCompositionStart={() => {composing.current=true; cancel();}} onCompositionEnd={() => {composing.current=false; schedule();}} aria-label={`第 ${i+1} 块正文`} value={row.text ?? ""}
        onChange={e => { const text=e.target.value; setSlash(/^\/[^\s/]*$/.test(text) ? row.id : null); setChoice(0); persist(rows.map(r => r.id === row.id ? { ...r, text } : r)); }}/> :
        <button className="pb-text" aria-label={`编辑第 ${i+1} 段正文`} onClick={()=>{open(); setMenu(null);setTyping(row.id);}}>{row.text || " "}</button>}
      {editing && typing===row.id && slash===row.id && options(row).length>0 && <div className="pb-slash" role="listbox" aria-label="选择块类型">
        {options(row).map(([value,label],n)=><button key={value} role="option" aria-selected={choice===n} onMouseDown={e=>e.preventDefault()} onClick={()=>restyle(i,value,true)}>{label}</button>)}
      </div>}
      {editing && (plain(row) || movable(i,i-1) || movable(i,i+1)) && <div className="pb-options" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu(null);}}>
        <button className="pb-more" aria-label={`第 ${i+1} 段操作`} aria-expanded={menu===row.id} onClick={()=>setMenu(menu===row.id?null:row.id)}><Ellipsis size={16}/></button>
        {menu===row.id && <div className="pb-popup">{plain(row) && <><button onClick={()=>insertBlock(i)}>下方新建</button><button onClick={()=>insertBlock(i,true)}>创建副本</button><button onClick={()=>removeBlock(i)}>删除块</button></>}<button disabled={!movable(i,i-1)} onClick={()=>move(i,i-1)}>上移</button><button disabled={!movable(i,i+1)} onClick={()=>move(i,i+1)}>下移</button></div>}
      </div>}
    </div> : <div key={row.id}>
      {row.type === "h2" ? <h2>{row.text}</h2> : row.items ? <ul>{row.items.map((item,j) => <li key={j}>{item}</li>)}</ul> :
        row.type === "quote" ? <blockquote>{row.text}</blockquote> : row.type === "callout" ? <aside className="lb-callout">{row.text}</aside> : <p>{row.text}</p>}
    </div>)}
    {editing && draft && !conflict && <button className="pb-append" onClick={append}><Plus size={14}/>添加正文块</button>}
  </section>;
}
