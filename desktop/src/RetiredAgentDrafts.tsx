import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";
import { openCloudAgentLocalStorage } from "./CloudAgentLocalStorage";

import { readRetiredHandoffSelections } from "./RetiredGatewayStorage";

type Entry = { key: string; thread: string; text: string; names: string[] };

export async function readRetiredDrafts(): Promise<Entry[]> {
  const db = await openCloudAgentLocalStorage();
  try {
    return await new Promise((resolve, reject) => {
      const entries: Entry[] = [];
      const tx = db.transaction("pending", "readonly");
      const store = tx.objectStore("pending");
      const keys = store.openKeyCursor();
      keys.onsuccess = () => {
        const cursor = keys.result;
        if (!cursor) return;
        const key = String(cursor.key);
        // Retired gateway bindings were SHA-256 hex. Personal profiles use a different namespace.
        const match = /^(?:composer-v1:([a-f0-9]{64}):(.+)|([a-f0-9]{64}))$/.exec(key);
        if (match) {
          const item = store.get(cursor.key);
          item.onsuccess = () => {
            const data = item.result;
            if (typeof data?.text !== "string") return;
            const names = [
              ...(Array.isArray(data.attachments) ? data.attachments : []).map((file: { name?: unknown } | null) => file?.name),
              ...(Array.isArray(data.materials) ? data.materials : [data.material]).map((file: { title?: unknown } | null) => file?.title),
            ].filter((value): value is string => typeof value === "string");
            if (data.text || names.length) entries.push({ key, thread: match[2] ?? (typeof data.thread === "string" ? data.thread : ""), text: data.text, names });
          };
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(entries);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}

type Snapshot = { owner: string; thread: string; title: string; savedAt: number; lines: string[] };
export function RetiredAgentDrafts({onDraft, onNew}: {onDraft: (text: string) => void; onNew: () => void}) {
  const [selections, setSelections] = useState<ReturnType<typeof readRetiredHandoffSelections>>([]);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!opened) return;
    try { setSelections(readRetiredHandoffSelections()); } catch { setFailed(true); }
    let live = true;
    void invoke<Snapshot[]>("cloud_agents", { action: { op: "retiredSnapshots" } }).then(rows => {
      if (live) setSnapshots(Array.isArray(rows) ? rows : []);
    }).catch(() => { if (live) setFailed(true); });
    return () => {live=false;};
  }, [opened]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    let live = true;
    void readRetiredDrafts().then(items => { if (live) setEntries(items); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  return <details className="retired-agent-drafts" onToggle={e => { if (e.currentTarget.open) setOpened(true); }}>
    <summary>旧网关暂存记录 · 只读</summary>
    <p>仅展示本机留存的会话、引用和草稿。旧版本已清理的缓存及未下载的成果无法从此处恢复。</p>
    {failed && <p role="status">部分历史记录暂时无法读取。</p>}
    {selections.map(item => <article key={item.origin}><strong>旧交接文件选择 · {item.report}</strong><p>{item.files.join("、")}</p><small>{item.origin}</small></article>)}
    {snapshots.map((item,i) => <article key={i}><strong>{item.title}</strong><small>旧网关 {item.owner.slice(0,8)} · {item.thread}</small>{item.lines.map((line,j) => <p key={j}>{line}</p>)}</article>)}
    {entries.map(entry => <article key={entry.key}>
      <strong>{entry.thread === "new" ? "未发送的新会话" : entry.thread}</strong>
      <p>{entry.text}</p>
      {entry.text && <button type="button" onClick={() => onDraft(entry.text)}>带草稿开新会话</button>}
      {entry.names.length > 0 && <small>{entry.names.join("、")}</small>}
    </article>)}
    {(snapshots.length > 0 || selections.length > 0 || entries.length > 0) && <div className="bw-readonly-dock">
      <span><LockKeyhole size={16}/>历史会话 · 只读</span>
      <button type="button" onClick={onNew}>新建对话<ChevronRight size={16}/></button>
    </div>}
  </details>;
}
