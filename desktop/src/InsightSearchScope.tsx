import {useContext, useEffect, useRef, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AgentLibraryScope, type AgentLibrary} from "./AgentLibraryScope";
import type {CollectionPage} from "./CollectionPage";
import {userProfileStorage} from "./UserProfileStorage";
import {autoDiscoveryEnabled, discoveryNotice, discoveryNoticeWork, progressChanged, scopeChanged, setAutoDiscoveryEnabled} from "./InsightChangeMonitor";
import {runtimeCapabilities} from "./RuntimePlatform";
import {AgentPanelContext} from "./StandaloneAgentLauncher";

export type InsightSearchScope = {libraryIds: string[]; readingItemKeys?: string[]};
type Selection = {libraries: AgentLibrary[]; readings: AgentLibrary[]};
const preference = "hub.insights.search-scope.v1";

export function readInsightSelection(): Selection {
  try {
    const value = JSON.parse(userProfileStorage.getItem(preference) || "null");
    const valid = (items: unknown): items is AgentLibrary[] => Array.isArray(items) &&
      items.every(item => item && typeof item.id === "string" && item.id.trim() && typeof item.name === "string");
    if (value && valid(value.libraries) && valid(value.readings)) return value;
  } catch { /* An unreadable preference cannot grant access. */ }
  return {libraries: [], readings: []};
}

export function selectedSearchScope({libraries, readings}: Selection): InsightSearchScope | undefined {
  if (!libraries.length && !readings.length) return;
  return {libraryIds: libraries.map(item => item.id), readingItemKeys: readings.map(item => item.id)};
}

export function InsightSearchScopePicker({value, onChange, disabled}: {
  value: Selection; onChange: (selection: Selection) => void; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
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
      onChange(next);
      setError("");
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
  const count = value.libraries.length + value.readings.length;
  return <details className="idd-scope" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>洞察可以查哪里{count ? ` · ${value.libraries.length} 个库，${value.readings.length} 条阅读` : " · 仅本次选中的资料"}</summary>
    {open && <>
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
    </>}
  </details>;
}
