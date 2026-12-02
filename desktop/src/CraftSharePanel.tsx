import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

type Preview = { html: string; digest: string; external: number; excluded: number; attachments: string[]; omitted: string[] };
export function CraftSharePanel() {
  const [root, setRoot] = useState("");
  const [catalog, setCatalog] = useState<string[]>([]);
  const [pages, setPages] = useState<string[]>([]);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await action(); }
    catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }

  async function chooseVault() {
    const path = await open({ directory: true, multiple: false, title: "选择已有的 Obsidian 阅读库" });
    if (typeof path !== "string") return;
    setPreview(undefined);
    setReviewed(false);
    setRoot("");
    setPages([]);
    setAllowed([]);
    setCatalog([]);
    const list = await invoke<string[]>("craft_share_pages", { root: path });
    setRoot(path);
    setCatalog(list);
    if (!list.length) setMessage("清单中没有可选页面");
  }

  async function refresh(next: string[]) {
    setPreview(undefined);
    setReviewed(false);
    setAllowed(next);
    setPreview(await invoke<Preview>("craft_share_preview", { root, pages, allowed: next }));
  }

  async function save() {
    const directory = await open({ directory: true, multiple: false, title: "选择客户分享 HTML 的保存目录" });
    if (typeof directory !== "string" || !reviewed || !preview) return;
    const path = await invoke<string>("craft_share_save", { root, pages, allowed, digest: preview.digest, directory });
    setMessage("已在本机生成 " + path);
  }

  return <details className="vault-export-panel"><summary>生成本地客户分享包</summary>
    <fieldset disabled={busy}>
      <button type="button" onClick={() => void run(chooseVault)}>选择 Obsidian 阅读库</button>
      {root && <p>{root}</p>}
      {catalog.length > 0 && <fieldset><legend>选择分享页面</legend>{catalog.map(page =>
        <div key={page}><label><input type="checkbox" checked={pages.includes(page)} onChange={e => {
          setPages(e.target.checked ? [...pages, page] : pages.filter(p => p !== page));
          setPreview(undefined); setAllowed([]); setReviewed(false); setMessage("");
        }} /> {page}</label></div>)}</fieldset>}
      <button disabled={!pages.length} onClick={() => void run(() => refresh([]))}>检查所选内容</button>
      {preview && <>
        <p>已移除 {preview.external} 个外链地址，已省略 {preview.excluded} 个未选页面引用。</p>
        {preview.omitted.length > 0 && <details><summary>已省略 {preview.omitted.length} 个附件（仅支持静态 PNG）</summary>
          <ul>{preview.omitted.map(file => <li key={file}>{file}</li>)}</ul></details>}
        {preview.attachments.length > 0 && <fieldset><legend>允许分享的引用图片</legend>{preview.attachments.map(file =>
          <div key={file}><label><input type="checkbox" checked={allowed.includes(file)} onChange={e => {
            const next = e.target.checked ? [...allowed, file] : allowed.filter(f => f !== file);
            void run(() => refresh(next));
          }} /> {file}</label></div>)}</fieldset>}
        <iframe title="客户将看到的内容" sandbox="" srcDoc={preview.html} style={{ width: "100%", height: "24rem" }} />
        <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} /> 已核对以上正文与图片可以交付客户</label>
        <button disabled={!reviewed} onClick={() => void run(save)}>选择目录并生成 HTML</button>
      </>}
    </fieldset>
    <p role="status">{busy ? "正在处理…" : message}</p>
  </details>;
}
