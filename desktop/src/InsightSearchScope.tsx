import type {Insight} from "./InsightTypes";
import {useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AgentLibraryScope, type AgentLibrary} from "./AgentLibraryScope";
import type {CollectionPage} from "./CollectionPage";
import {subscribeUserProfileStorage, userProfileStorage} from "./UserProfileStorage";
import {autoDiscoveryEnabled, discoveryNotice, discoveryNoticeWork, progressChanged, scopeChanged, setAutoDiscoveryEnabled} from "./InsightChangeMonitor";
import {runtimeCapabilities} from "./RuntimePlatform";
import {AgentPanelContext} from "./StandaloneAgentLauncher";
import {QuestionDialog} from "./InsightQuestionComposer";

export type InsightSearchScope = {libraryIds: string[]; readingItemKeys?: string[]};
type Selection = {libraries: AgentLibrary[]; readings: AgentLibrary[]};
const preference = "hub.insights.search-scope.v1";

const storedScope = () => userProfileStorage.getItem(preference);
function readScopePreference(stored = storedScope()): Selection | null {
  if (stored == null) return {libraries: [], readings: []};
  try {
    const value = JSON.parse(stored);
    const valid = (items: unknown): items is AgentLibrary[] => Array.isArray(items) &&
      items.every(item => item && typeof item.id === "string" && item.id.trim() && typeof item.name === "string");
    if (value && valid(value.libraries) && valid(value.readings)) return value;
  } catch { /* An unreadable preference cannot grant access. */ }
  return null;
}

export function readInsightSelection(): Selection {
  return readScopePreference() ?? {libraries: [], readings: []};
}

function subscribeScope(update:()=>void){
  const unsubscribe = subscribeUserProfileStorage(update);
  window.addEventListener("storage",update);
  return ()=>{unsubscribe();window.removeEventListener("storage",update);};
}
export function useInsightSelection() {
  const stored = useSyncExternalStore(subscribeScope, storedScope);
  return useMemo(()=>readScopePreference(stored),[stored]);
}

export function insightScopeLabel(selection:Selection|null) {
  if (!selection) return "需核对上次限定";
  const {libraries,readings} = selection;
  const parts = [libraries.length && `${libraries.length} 个库`, readings.length && `${readings.length} 条阅读`].filter(Boolean);
  return parts.length ? `已限定 ${parts.join("、")}` : "工作区可查库";
}

export function manualDiscoveryScope() {
  const selection = readScopePreference();
  if (!selection) throw Error("上次限定的资料范围无法读取，请在查找设置中恢复或重新选择。");
  const searchScope = selectedSearchScope(selection);
  return searchScope ? {searchScope} : {scopePolicy: "workspace" as const};
}

export function selectedSearchScope({libraries, readings}: Selection): InsightSearchScope | undefined {
  if (!libraries.length && !readings.length) return;
  return {libraryIds: libraries.map(item => item.id), readingItemKeys: readings.map(item => item.id)};
}

export function InsightSearchScopePicker({value, onChange, disabled}: {
  value: Selection; onChange: (selection: Selection) => void; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <details className="idd-scope" onToggle={e=>setOpen(e.currentTarget.open)}><summary>查找设置{value.libraries.length+value.readings.length ? " · 已限定范围" : ""}</summary>{open && <ScopeFields value={value} onChange={onChange} disabled={disabled}/>}</details>;
}
export function InsightScopeSettingsDialog({suggestedFinding,onFindingReady,onClose}:{onFindingReady?:()=>void;suggestedFinding?:Insight;onClose:()=>void}){
  const selection=useInsightSelection();
  return <QuestionDialog title="查找范围与自动观察" onClose={onClose}><ScopeFields value={selection ?? {libraries:[],readings:[]}} disabled={false} suggestedFinding={suggestedFinding} onFindingReady={onFindingReady}/></QuestionDialog>;
}
function ScopeFields({value,onChange,disabled,suggestedFinding,onFindingReady}:{value:Selection;onChange?:(v:Selection)=>void;disabled:boolean;onFindingReady?:()=>void;suggestedFinding?:Insight}){
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<AgentLibrary[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [enabled, setEnabled] = useState(autoDiscoveryEnabled);
  const [notice, setNotice] = useState(() => discoveryNotice(selectedSearchScope(value)));
  const openWork = useContext(AgentPanelContext);
  const request = useRef(0);
  useEffect(() => {
    const update = () => {setEnabled(autoDiscoveryEnabled()); setNotice(discoveryNotice(selectedSearchScope(value)));};
    update();
    window.addEventListener(progressChanged, update);
    window.addEventListener(scopeChanged, update);
    return () => {window.removeEventListener(progressChanged, update); window.removeEventListener(scopeChanged, update);};
  }, [value]);
  useEffect(() => () => { ++request.current; }, []);
  function change(next: Selection) {
    if (disabled) return;
    try {
      userProfileStorage.setItem(preference, JSON.stringify(next));
      if (!selectedSearchScope(next)) setAutoDiscoveryEnabled(false);
      else window.dispatchEvent(new Event(scopeChanged));
      onChange?.(next);
      setError("");
      return true;
    } catch { setError("未能记住资料范围，请重试。"); }
  }
  async function search() {
    const ticket = ++request.current;
    setLoading(true); setSearched(false); setMatches([]); setError("");
    try {
      const page = await invoke<CollectionPage>("list_collection_items", {query: query.trim(), unreadOnly: false, offset: 0});
      if (ticket !== request.current) return;
      setMatches(page.items.map(item => ({id: item.key, name: (item.post.text || item.post.origin?.name || item.key).slice(0, 90)})));
      setSearched(true);
    } catch (reason) { if (ticket === request.current) setError(String(reason)); }
    finally { if (ticket === request.current) setLoading(false); }
  }
  const suggestions = new Map<string,string>();
  for (const source of suggestedFinding?.snapshot?.sourceCitations ?? []) {
    const locator=source.excerpt.locator;
    if(locator && typeof locator==="object" && "kind" in locator && locator.kind==="reading" && "itemKey" in locator && typeof locator.itemKey==="string") {
      suggestions.set(locator.itemKey,source.excerpt.title);
    }
  }
  const count = value.libraries.length + value.readings.length;
  return <div className="idd-scope-settings">
      <p>直接提问时，洞察会在工作区可查的资料库中寻找线索。你也可以限定范围。</p>
      {(!readScopePreference() || count>0) && <button type="button" disabled={disabled} onClick={()=>change({libraries:[],readings:[]})}>恢复工作区范围</button>}
      {suggestions.size>0 && <section aria-label="这条发现引用的收藏"><strong>这条发现引用的收藏</strong>
        <p>所选收藏会记入查找范围。选齐后打开这条发现。</p>
        {Array.from(suggestions,([id,name])=><button key={id} type="button" disabled={disabled || value.readings.some(item=>item.id===id)}
          onClick={()=>{
            const readings=[...value.readings,{id,name}];
            if(change({...value,readings}) && [...suggestions.keys()].every(key=>readings.some(item=>item.id===key)))onFindingReady?.();
          }}>{value.readings.some(item=>item.id===id)?"已选":"选择"} · {name}</button>)}
      </section>}
      <AgentLibraryScope selected={value.libraries} disabled={disabled} onChange={libraries => change({...value, libraries})}
        description="允许洞察在所选库查找笔记和任务。以后新建调查时沿用此选择。"/>
      <details><summary>允许查阅的阅读条目{value.readings.length ? ` · ${value.readings.length}` : ""}</summary>
        {value.readings.map(item => <p key={item.id}>{item.name} <button type="button" disabled={disabled}
          onClick={() => change({...value, readings: value.readings.filter(row => row.id !== item.id)})}>移除</button></p>)}
        <form onSubmit={event => {event.preventDefault(); if (!disabled && query.trim()) void search();}}>
          <input type="search" aria-label="查找阅读条目" placeholder="输入标题或内容" value={query} disabled={disabled}
            onChange={event => {++request.current; setQuery(event.target.value); setMatches([]); setSearched(false); setLoading(false);}}/>
          <button type="submit" disabled={disabled || loading || !query.trim()}>查找阅读条目</button>
        </form>
        {searched && !matches.length && <p>没有找到匹配的阅读条目。</p>}
        {matches.map(item => <button type="button" key={item.id} disabled={disabled || value.readings.some(row => row.id === item.id)}
          onClick={() => change({...value, readings: [...value.readings, item]})}>{item.name}</button>)}
      </details>
      {runtimeCapabilities.desktop && <label><input type="checkbox" checked={enabled} disabled={disabled || !count}
        onChange={event => {try {setAutoDiscoveryEnabled(event.target.checked);} catch {setError("未能保存自动发现设置。");}}}/>
        资料变化时自动查找并保存有依据的发现</label>}
      {notice && <details><summary>查看最近一次自动核对</summary><p>{notice}</p>
        {openWork && discoveryNoticeWork(selectedSearchScope(value)) && <button type="button" onClick={() => {
          const id = discoveryNoticeWork(selectedSearchScope(value));
          if (id) openWork({workId: id});
        }}>打开原调查</button>}</details>}
      {error && <p role="alert">{error}</p>}
  </div>;
}
