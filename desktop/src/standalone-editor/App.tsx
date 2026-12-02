import { useEffect, useMemo, useRef, useState } from "react";
import { Code2, FilePlus2, FolderOpen, Paperclip, PencilLine, Save, SaveAll } from "lucide-react";
import AxisMarkdownEditor from "../AxisMarkdownEditor";
import type { AxisPageChoice, AxisPageLinks } from "../AxisPageLinks";
import { startDraftSession, type DraftSession, type Recoverable } from "./drafts";
import { isDirty, richDocument, sourceInput, textareaValue, type DiskFile, type WorkingDocument } from "./document";
import { deferRecoveredAttachments, native } from "./native";
import "./editor.css";

type PageAction = "choosePage" | { target: string; source: string | null };
type Action = PageAction | "new" | "open" | "save" | "saveAs" | "close" | "source" | "rich" | "recover" | "retryAttachments" | "discardDraft";
type Choice = { title: string; detail: string; options: { label: string; value: string }[] };
const cancel = { label: "取消", value: "cancel" };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const nameOf = (doc: WorkingDocument | null) => doc?.file?.name ?? "未命名.md";

function Prompt({ choice, answer }: { choice: Choice; answer: (value: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>("button")?.focus();
    return () => el.close();
  }, [choice]);
  return <dialog ref={dialog} aria-labelledby="prompt-title" aria-describedby="prompt-detail"
    onCancel={event => { event.preventDefault(); answer("cancel"); }}>
    <h2 id="prompt-title">{choice.title}</h2>
    <p id="prompt-detail">{choice.detail}</p>
    <div className="dialog-actions">{choice.options.map(option =>
      <button key={option.value} onClick={() => answer(option.value)}>{option.label}</button>)}</div>
  </dialog>;
}

export default function App() {
  const [doc, setDoc] = useState<WorkingDocument | null>(null);
  const current = useRef(doc);
  const [generation, nextGeneration] = useState(0);
  const [busy, setBusy] = useState(true);
  const locked = useRef(true);
  const composing = useRef(false);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [attachmentError, setAttachmentError] = useState("");
  const recoveryAccess = useRef<ReturnType<typeof deferRecoveredAttachments> | null>(null);
  const [drafts, setDrafts] = useState<Recoverable[]>([]);
  const journal = useRef<DraftSession | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const resolveChoice = useRef<((value: string) => void) | null>(null);
  const selectStart = useRef<number | undefined>(undefined);
  const workspace = useRef<HTMLElement>(null);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const importing = useRef<Promise<void> | null>(null);
  const dispatch = useRef<(action: Action) => void>(() => {});
  const pageAction = useRef<(action: PageAction) => Promise<AxisPageChoice | null>>(async () => null);
  const dirty = !!doc && isDirty(doc);

  function assign(next: WorkingDocument) {
    current.current = next;
    setDoc(next);
  }
  function edit(next: WorkingDocument) {
    assign(next);
    if (journal.current) void journal.current.change(isDirty(next) ? next : null)
      .then(() => setStorageError(""), e => setStorageError("无法保存恢复草稿，建议先保存文件。" + message(e)));
  }
  function ask(prompt: Choice) {
    setChoice(prompt);
    return new Promise<string>(resolve => { resolveChoice.current = resolve; });
  }
  function answer(value: string) {
    setChoice(null);
    resolveChoice.current?.(value);
    resolveChoice.current = null;
  }
  async function refreshDrafts() {
    if (journal.current) setDrafts(await journal.current.list());
  }
  function finishAttachmentRecovery(file: DiskFile | null) {
    recoveryAccess.current?.finish(file);
    recoveryAccess.current = null;
    setAttachmentError("");
  }
  async function allowRecoveredAttachments(restored: WorkingDocument) {
    if (!restored.file || !recoveryAccess.current) return;
    try {
      const content = await native.serialize(restored, true);
      await native.recoverAttachmentAccess(restored.file, content);
      finishAttachmentRecovery(restored.file);
    } catch (e) {
      const detail = message(e);
      setAttachmentError("文字草稿已恢复。暂时无法读取附件。" + (detail.startsWith("CONFLICT:") ?
        "原笔记已变更、移动或被占用。请确认原笔记的位置和版本后重试。" : detail));
    }
  }
  async function openFile(file: DiskFile | null) {
    const content = file?.content ?? "";
    const rows = await native.layout(content);
    await journal.current?.change(null);
    finishAttachmentRecovery(null);
    assign(richDocument(file, content, rows));
    nextGeneration(n => n + 1);
  }
  async function save(as = false): Promise<boolean> {
    const active = current.current!;
    if (!as && active.file && !isDirty(active)) return true;
    const content = await native.serialize(active);
    let saved: DiskFile | null;
    try {
      saved = as || !active.file ? await native.saveAs(active.file, content, false) : await native.save(active.file, content);
    } catch (e) {
      if (!message(e).startsWith("CONFLICT:")) throw e;
      const result = await ask({ title: "无法安全写回原文件", detail: "原文件可能已更改或被占用。当前编辑已保留，可以另存一份副本。",
        options: [{ label: "继续编辑", value: "cancel" }, { label: "另存副本", value: "copy" }] });
      if (result !== "copy") return false;
      saved = await native.saveAs(active.file, content, true);
    }
    if (!saved) return false;
    finishAttachmentRecovery(saved);
    // Native row IDs refer to byte offsets in the opened Markdown. Keep that
    // baseline for this editing session so a save preserves selection and undo.
    const latestBody = current.current!.body;
    const next: WorkingDocument = { file: saved, body: active.body.mode === "rich" && latestBody.mode === "rich"
      ? { ...latestBody, savedRows: active.body.rows }
      : { mode: "source", content: saved.content } };
    assign(next);
    try { await journal.current?.change(isDirty(next) ? next : null); }
    catch (e) { setStorageError("文件已保存，恢复草稿未能清除。" + message(e)); }
    return true;
  }
  async function canLeave() {
    if (!current.current || !isDirty(current.current)) return true;
    const result = await ask({ title: "要保存对「" + nameOf(current.current) + "」的更改吗？",
      detail: "选择放弃后，本次未保存的编辑将被清除。", options: [cancel, { label: "放弃更改", value: "discard" }, { label: "保存", value: "save" }] });
    return result === "discard" || (result === "save" && await save());
  }
  async function run(action: Action, candidate?: Recoverable): Promise<AxisPageChoice | null> {
    if (locked.current || composing.current) return null;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      // Flush pending browser input before reading the ProseMirror model.
      if (document.activeElement instanceof HTMLElement && workspace.current?.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      await Promise.resolve();
      await importing.current;
      const active = current.current;
      if (action === "choosePage") {
        if (!active || (!active.file && !await save(true))) return null;
        const file = current.current?.file;
        return file ? await native.choosePage(file.path) : null;
      } else if (typeof action === "object") {
        if (!active || (active.file?.path ?? null) !== action.source) return null;
        if (!active.file && !await save(true)) return null;
        const source = current.current?.file;
        if (!source) return null;
        // Locate the target before asking to leave, so a missing or cancelled
        // page never consumes the current draft or triggers an unwanted save.
        const file = await native.openPage(source.path, action.target);
        if (!file || file.path === source.path || !await canLeave()) return null;
        // A conflict can be saved as a copy over the destination in the meantime.
        if (file.path !== current.current?.file?.path) await openFile(file);
      } else if (action === "save" || action === "saveAs") {
        if (active) await save(action === "saveAs");
      } else if (action === "retryAttachments") {
        if (active) await allowRecoveredAttachments(active);
      } else if (action === "rich" || action === "source") {
        if (!active || active.body.mode === action) return null;
        const content = await native.serialize(active, true);
        edit(action === "rich" ? richDocument(active.file, content, await native.layout(content)) :
          { file: active.file, body: { mode: "source", content } });
      } else if (action === "discardDraft" && candidate) {
        const confirmed = await ask({ title: "删除「" + candidate.name + "」的恢复草稿？",
          detail: "此操作将永久删除这份未保存的草稿。", options: [cancel, { label: "删除草稿", value: "delete" }] });
        if (confirmed === "delete") { await journal.current?.recover(candidate.owner, true); await refreshDrafts(); }
      } else if (await canLeave()) {
        if (action === "new") await openFile(null);
        else if (action === "open") {
          const file = await native.open();
          if (file) await openFile(file);
        } else if (action === "close") {
          // Keep the editing state intact if the OS refuses to close.
          await journal.current?.change(null);
          try { await native.destroy(); }
          catch (e) { if (active && isDirty(current.current!)) await journal.current?.change(current.current); throw e; }
        } else if (action === "recover" && candidate && journal.current) {
          const restored: WorkingDocument | null = await journal.current.recover(candidate.owner);
          if (restored) {
            finishAttachmentRecovery(null);
            // Newly inserted rows can contain links absent from the saved Markdown.
            // Native confirms only references found by the Save As Markdown parser.
            if (restored.file && (restored.body.content.includes("axis-attachments") ||
                (restored.body.mode === "rich" && restored.body.rows.some(row => row.text.includes("axis-attachments"))))) {
              recoveryAccess.current = deferRecoveredAttachments();
            }
            assign(restored);
            nextGeneration(n => n + 1);
            await allowRecoveredAttachments(restored);
          } else setError("这份草稿已在其他窗口处理。");
          await refreshDrafts();
        }
      }
    } catch (e) {
      const detail = message(e);
      const richError = typeof action === "string" && action !== "choosePage" &&
        /Markdown|只读块|受保护|段落/.test(detail) && current.current?.body.mode === "rich";
      setError(richError ? detail + (action === "source" ?
        "。请先复制需要保留的文字，再撤销最近的段落调整后重试。" : "。可以切换到源码继续编辑。") : detail);
    } finally {
      locked.current = false;
      setBusy(false);
      requestAnimationFrame(() => workspace.current?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus({ preventScroll: true }));
    }
    return null;
  }
  dispatch.current = action => { void run(action); };
  pageAction.current = action => run(action);
  const pageSource = doc?.file?.path ?? null;
  const pages = useMemo<AxisPageLinks>(() => ({
    choose: () => pageAction.current("choosePage"),
    resolve: target => pageSource ? native.resolvePage(pageSource, target) : Promise.resolve(null),
    open: async target => { await pageAction.current({ source: pageSource, target }); },
  }), [pageSource]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    async function initialize() {
      try {
        unlisten = await native.onClose(() => dispatch.current("close"));
        if (!alive) { unlisten(); return; }
        try {
          const session = await startDraftSession();
          if (!alive) { session.close(); return; }
          journal.current = session;
          await refreshDrafts();
        } catch (e) { setStorageError("此窗口暂时无法保存恢复草稿。" + message(e)); }
        let file = null;
        try { file = await native.startup(); } catch (e) { setError(message(e)); }
        if (alive) await openFile(file);
      } catch (e) {
        if (alive) setError("无法初始化编辑器。" + message(e));
      } finally {
        if (alive) { locked.current = false; setBusy(false); }
      }
    }
    void initialize();
    function key(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || !event.ctrlKey) return;
      const shortcuts: Record<string, Action> = { n: "new", o: "open", s: event.shiftKey ? "saveAs" : "save", w: "close" };
      const action = shortcuts[event.key.toLowerCase()];
      if (action) { event.preventDefault(); if (!event.repeat) dispatch.current(action); }
    }
    const focus = () => { if (alive) void refreshDrafts().catch(e => setStorageError(message(e))); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("focus", focus);
    return () => {
      alive = false;
      unlisten?.();
      journal.current?.close();
      journal.current = null;
      recoveryAccess.current?.finish(null);
      recoveryAccess.current = null;
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("focus", focus);
    };
  }, []);
  const name = nameOf(doc);
  useEffect(() => { document.title = (dirty ? "* " : "") + name + " — Axis Editor";
    void native.title(document.title).catch(() => {}); }, [dirty, name]);
  useEffect(() => {
    if (!busy) workspace.current?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus({ preventScroll: true });
  }, [generation, busy]);
  const mode = doc?.body.mode;
  return <div className="window">
    <header className="toolbar" aria-label="文件操作">
      <div className="file-actions">
        <button title="新建 (Ctrl+N)" disabled={busy} onClick={() => void run("new")}><FilePlus2 />新建</button>
        <button title="打开 (Ctrl+O)" disabled={busy} onClick={() => void run("open")}><FolderOpen />打开</button>
        <button title="保存 (Ctrl+S)" disabled={busy || !doc} onClick={() => void run("save")}><Save />保存</button>
        <button title="另存为 (Ctrl+Shift+S)" disabled={busy || !doc} onClick={() => void run("saveAs")}><SaveAll />另存为</button>
        {mode === "rich" && <button disabled={busy || !!attachmentError} onClick={() => attachmentPicker.current?.click()}><Paperclip />插入附件</button>}
      </div>
      <div className="mode-switch" role="group" aria-label="编辑模式">
        <button aria-pressed={mode === "rich"} disabled={busy || !doc} onClick={() => void run("rich")}><PencilLine />正文</button>
        <button aria-pressed={mode === "source"} disabled={busy || !doc} onClick={() => void run("source")}><Code2 />源码</button>
      </div>
    </header>
    {(error || storageError) && <div className="alert" role="alert">{[error, storageError].filter(Boolean).join(" ")}</div>}
    {attachmentError && <div className="alert" role="alert">{attachmentError}{" "}
      <button disabled={busy} onClick={() => void run("retryAttachments")}>重试读取附件</button></div>}
    {drafts.length > 0 && <aside className="recovery" aria-label="可恢复的草稿">{drafts.map(item =>
      <div className="draft" key={item.owner}><span title={item.name}>未保存的草稿 · <strong>{item.name}</strong></span>
        <time dateTime={new Date(item.updated).toISOString()}>{new Date(item.updated).toLocaleString("zh-CN")}</time>
        <button disabled={busy} onClick={() => void run("recover", item)}>恢复</button>
        <button disabled={busy} onClick={() => void run("discardDraft", item)}>删除</button>
      </div>)}</aside>}
    <main ref={workspace} inert={busy} onCompositionStartCapture={() => { composing.current = true; }}
      onCompositionEndCapture={() => { composing.current = false; }}>
      {doc && <div className={"page " + (mode === "rich" ? "rich-page" : "source-page")} key={generation}>
        {doc.body.mode === "rich" ? <>
          {doc.body.rows.length === 1 && doc.body.rows[0].text === "" && <span className="placeholder" aria-hidden="true">开始写作…</span>}
          <AxisMarkdownEditor documentKey={String(generation)} sourceVersion={doc.file?.version ?? "new"}
            pages={pages}
            attachments={{
              picker: attachmentPicker, pending: importing, backend: recoveryAccess.current?.backend,
              target: () => current.current?.file ? { path: current.current.file.path } : null,
              prepare: async () => await save(true) && current.current?.file ? { path: current.current.file.path } : null,
            }}
            rows={doc.body.rows} onChange={rows => {
              const active = current.current;
              if (active?.body.mode === "rich") edit({ ...active, body: { ...active.body, rows } });
            }} />
        </> : <textarea aria-label="Markdown 源码" spellCheck={false} placeholder="输入 Markdown…"
            value={textareaValue(doc.body.content)}
            onSelect={e => { selectStart.current = e.currentTarget.selectionStart; }}
            onBeforeInput={e => { selectStart.current = e.currentTarget.selectionStart; }}
            onChange={e => {
              const active = current.current;
              if (active?.body.mode !== "source") return;
              // Backspace collapses the caret before the deleted characters.
              // Adjacent blank lines can have different original line endings.
              const type = (e.nativeEvent as InputEvent).inputType ?? "";
              const start = type.startsWith("delete") ? e.target.selectionStart : selectStart.current;
              const content = sourceInput(active.body.content, e.target.value, active.file?.content ?? "", start);
              selectStart.current = e.target.selectionStart;
              edit({ ...active, body: { mode: "source", content } });
            }} />}
      </div>}
    </main>
    <footer><span className="file-path" title={doc?.file?.path}>{doc?.file?.path ?? name}</span>
      <span role="status" className={dirty ? "modified" : ""}>{!doc ? busy ? "正在打开…" : "未打开文档" : dirty ? "未保存" : doc.file ? "已保存" : "新文档"}</span></footer>
    {choice && <Prompt choice={choice} answer={answer} />}
  </div>;
}
