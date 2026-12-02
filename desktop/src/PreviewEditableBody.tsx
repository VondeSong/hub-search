import { inspectBlock } from "./PreviewBlockOperations";
import { readingRow } from "./AxisMarkdownHostPosition";
import "./AxisMarkdownHost.css";
import { ArrowUpRight, Pencil } from "lucide-react";
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { editKey, readSource, pendingDraft, getSyncSnapshot, subscribePreviewSync, reportIndexRefresh, observeVersion, observedVersion, type Draft, type Target } from "./PreviewEditSync";
import { userProfileStorage } from "./UserProfileStorage";
import type { SearchResult } from "./SearchTypes";

const loadEditor = () => import("./PreviewBlockEditor");
const Editor = lazy(loadEditor);
type ReadingBlock = { id: string; offset?: number; identity?: string; version?: string; text?: string };
const sourceText = new Set([
  "document",
  "page",
  "markdown",
  "markdown_section",
  "obsidian_markdown",
  "craft_subpage",
  "note",
]);

export function previewSourceTarget(result: SearchResult) {
  const { provider, documentId, contentType } = result;
  const libraryId = result.libraryId || result.spaceId;
  if ((provider !== "obsidian" && provider !== "craft") || !documentId || !libraryId) return;
  if (result.sourceItemId || /attachment|ocr|pdf|_task$/.test(result.sourceType) || !(sourceText.has(contentType) ||
      (provider === "craft" && contentType === "craft_page"))) return;
  const prefix = `page:${libraryId}:${documentId}:`;
  const indexedPage = result.entityKey?.startsWith(prefix) ? result.entityKey.slice(prefix.length) : undefined;
  const pageId = provider === "obsidian" ? documentId : result.pageId || indexedPage ||
    (contentType === "craft_subpage" ? undefined : documentId);
  if (!pageId) return;
  return { provider, libraryId, documentId, pageId } as const;
}

export function editableTarget(result: SearchResult) {
  return result.provider === "obsidian" ? previewSourceTarget(result) : undefined;
}

export function PreviewEditableBody({
  result,
  target,
  onOpenOriginal,
  renderHeader,
  readingMarkdown,
  previewTitle,
  onSourceTitle,
  children,
}: {
  result: SearchResult;
  target: Target;
  onOpenOriginal: (result: SearchResult) => void;
  renderHeader?: (editAction?: ReactNode) => ReactNode;
  readingMarkdown?: string;
  previewTitle?: string;
  onSourceTitle?: (pageId: string, text: string) => void;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const readingHost = useRef<HTMLDivElement>(null);
  const returnPosition = useRef<Array<[Element, number]>>([]);
  useLayoutEffect(() => {
    const host = dialog.current;
    if (!host || !editing) return;
    if (host.open) host.close?.();
    if (expanded) host.showModal?.();
    else host.show?.();
  }, [editing, expanded]);
  const openedFromStatus = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const recent = useRef<{draft: Draft; at: number; observed?: string} | null>(null);
  const reading = useRef<Promise<Draft> | null>(null);
  const [initialRead, setInitialRead] = useState<Promise<Draft> | null>(null);
  const [initialBlock, setInitialBlock] = useState<ReadingBlock>();
  const clickRevision = useRef(0);
  const { provider, libraryId, documentId, pageId } = target;
  const [snapshot, setSnapshot] = useState(() => getSyncSnapshot(target));
  function showSourceTitle(draft: Draft) {
    const row = draft.rows.find(r => r.editKind === "pageTitle" && draft.base?.[r.id]?.id === pageId);
    if (row) onSourceTitle?.(pageId, row.text);
  }
  useEffect(() => provider === "obsidian" ? subscribePreviewSync({provider, libraryId, documentId, pageId}, (next, draft) => {
    setSnapshot(next);
    if (draft && (next.phase === "synced" || next.phase === "synced_index_warn")) showSourceTitle(draft);
  }) : undefined, [provider, libraryId, documentId, pageId, onSourceTitle]);
  useEffect(() => {
    if (editing) return;
    const target = { provider, libraryId, documentId, pageId };
    let live = true,
      busy = false,
      failures = 0,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (busy) return;
      if (reading.current) {
        timer = setTimeout(poll, 1000);
        return;
      }
      busy = true;
      try {
        if (!document.hidden && (provider === "craft" || !pendingDraft(target))) {
          const before = observedVersion(target);
          const request = readSource(target, true, getSyncSnapshot(target).indexWarning ? undefined : before, provider === "craft" ? 3 : undefined);
          reading.current = request;
          const fresh = await request;
          if (live && (provider === "craft" || !pendingDraft(target)) && before === observedVersion(target)) {
            recent.current = {draft: fresh, at: Date.now(), observed: fresh.version};
            showSourceTitle(fresh);
            const cacheRecovered = !!getSyncSnapshot(target).indexWarning && fresh.cacheUpdated && !fresh.indexWarning;
            reportIndexRefresh(target, fresh);
            const versionChanged = observeVersion(target, fresh.version);
            if (versionChanged || cacheRecovered)
              window.dispatchEvent(new CustomEvent("hub:preview-blocks-committed", { detail: {target, version:fresh.version, source:versionChanged ? "external" : "index", indexFlushed:fresh.indexFlushed, indexWarning:fresh.indexWarning} }));
          }
          failures = 0;
        }
      } catch {
        failures++;
      } finally {
        if (live) reading.current = null;
        busy = false;
        if (live)
          timer = setTimeout(
            poll,
            Math.min(120000, 10000 * 2 ** Math.min(4, failures)),
          );
      }
    }
    // Brief navigation through search results should not start a full remote fetch.
    timer = setTimeout(poll, 1000);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      live = false;
      reading.current = null;
      clearTimeout(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [provider, editing, libraryId, documentId, pageId, onSourceTitle]);
  function readForEditing() {
    if (reading.current) return reading.current;
    const request = readSource(target);
    reading.current = request;
    const clear = () => { if (reading.current === request) reading.current = null; };
    void request.then(clear, clear);
    return request;
  }
  function openEditor(fromStatus = false, block?: ReadingBlock, loaded?: Draft | Promise<Draft>) {
    clickRevision.current++;
    const positions: Array<[Element, number]> = [];
    for (let el: Element | null = readingHost.current; el; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight) positions.push([el, el.scrollTop]);
    }
    returnPosition.current = positions;
    setExpanded(!block && !fromStatus);
    setInitialBlock(block);
    openedFromStatus.current = fromStatus;
    const cached = recent.current;
    if (!pendingDraft(target) && !userProfileStorage.getItem("hub.preview-edit." + editKey(target))) {
      const observed = observedVersion(target);
      const reusable = cached && Date.now() - cached.at < 10000 &&
        (cached.draft.version === observed || cached.observed === observed);
      const request = loaded ? Promise.resolve(loaded) : reusable ? Promise.resolve(cached.draft) : readForEditing();
      if (!reusable) void request.then(draft => {
        if (observedVersion(target) === observed && !pendingDraft(target))
          recent.current = {draft, at: Date.now(), observed};
      }, () => {});
      // The source request and editor chunk load concurrently. The editor displays read errors.
      void request.catch(() => {});
      setInitialRead(request);
    } else setInitialRead(null);
    setEditing(true);
  }
  async function editReadingBlock(event: MouseEvent<HTMLDivElement>) {
    const revision = ++clickRevision.current;
    const node = event.target;
    if (!(node instanceof Element) || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        node.closest("a,button,input,summary,details,table,pre,[contenteditable=true],.preview-outline")) return;
    const paragraph = node.closest("h1,h2,h3,p,li");
    const body = paragraph?.closest(".preview-document-obsidian");
    if (!paragraph || !body) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const text = paragraph.textContent?.trim();
    if (!text) return;
    let offset: number | undefined;
    if (selection?.focusNode && paragraph.contains(selection.focusNode)) {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.setEnd(selection.focusNode, selection.focusOffset);
      offset = range.toString().length;
    }
    void loadEditor().catch(() => {});
    const restoredLegacy = userProfileStorage.getItem("hub.preview-edit." + editKey(target));
    if (restoredLegacy) { openEditor(true); return; }
    const request = pendingDraft(target) ?? readForEditing();
    let source: Draft;
    try { source = await request; } catch {
      if (revision === clickRevision.current && paragraph.isConnected) openEditor(false, undefined, request);
      return;
    }
    if (revision !== clickRevision.current || !paragraph.isConnected || paragraph.textContent?.trim() !== text ||
        window.getSelection()?.isCollapsed === false) return;
    if (source.layoutVersion === 4) {
      if (!readingMarkdown) return;
      const line = Number(paragraph.getAttribute("data-axis-source-line"));
      if (!Number.isInteger(line) || line < 1) return;
      const content = document.createRange();
      content.selectNodeContents(paragraph);
      const nestedList = paragraph.querySelector("ul,ol");
      if (nestedList) content.setEndBefore(nestedList);
      const visible = content.toString();
      const beforeCaret = visible.slice(0, offset ?? 0).split("\n");
      const row = readingRow(readingMarkdown, line + beforeCaret.length - 1, source);
      if (!row) return;
      const { markdownNode } = await import("./AxisMarkdownModel");
      const model = markdownNode(row);
      if (!model.isTextblock || revision !== clickRevision.current || !paragraph.isConnected ||
          paragraph.textContent?.trim() !== text || window.getSelection()?.isCollapsed === false) return;
      const visibleLine = visible.split("\n")[beforeCaret.length - 1] ?? "";
      if (visibleLine.trim() !== model.textContent.trim()) return;
      const leadingSpace = visibleLine.length - visibleLine.trimStart().length;
      openEditor(false, { id: String(row.id), identity: source.identity, version: source.version, text: row.text,
        offset: Math.max(0, beforeCaret[beforeCaret.length - 1].length - leadingSpace) }, source);
      return;
    }
    if (source.layoutVersion !== 3 || paragraph.querySelector("ol,ul,code,img,a,strong,em,del")) return;
    const heading = paragraph.tagName.toLowerCase();
    const list = paragraph.closest("li");
    const type = /^h[1-3]$/.test(heading) ? heading : list
      ? list.querySelector('input[type="checkbox"]') ? "task" : list.parentElement?.tagName === "OL" ? "numbered" : "bullet"
      : paragraph.closest("blockquote") ? "quote" : "body";
    const matches = source.rows.filter(row => {
      const block = inspectBlock(row, provider);
      return row.group !== null && block.type === type && block.body === text;
    });
    if (!matches.length) return;
    const repeated = Array.from(body.querySelectorAll(paragraph.tagName)).filter(el => el.textContent?.trim() === text).length > 1;
    openEditor(false, matches.length === 1 && !repeated ? {id:String(matches[0].id), offset} : undefined, source);
  }
  if (provider === "craft") {
    const openSource = <button type="button" className="library-paper-edit" title="在 Craft 中打开" aria-label="在 Craft 中打开" onClick={() => onOpenOriginal({ ...result, libraryId, pageId, blockId: result.blockId || pageId })}>
      <ArrowUpRight size={16} aria-hidden="true" />
    </button>;
    return <>{renderHeader ? renderHeader(openSource) : openSource}{children}</>;
  }
  const labels = { idle:"", dirty:"正在保存草稿", saved_local:"待同步", syncing:"同步中", synced:"已同步", synced_index_warn:"索引待刷新", offline:"离线已保存", retry_scheduled:"等待重试", conflict:"同步冲突 · 去处理", blocked:"同步暂停" };
  if (!editing)
    return (
      <>
        {renderHeader ? renderHeader(<>{(snapshot.hasDraft || snapshot.indexWarning) && <button className="preview-edit-status" title={snapshot.message} onClick={() => openEditor(true)}>{labels[snapshot.phase]}</button>}<button ref={editButton} type="button" className="library-paper-edit" title="编辑正文块" aria-label="编辑正文块" onClick={() => openEditor()}>
          <Pencil size={16} aria-hidden="true" />
        </button></>) : <button ref={editButton} onClick={() => openEditor()}>编辑正文块</button>}
        <div ref={readingHost} style={{display:"contents"}} onClick={editReadingBlock}>{children}</div>
      </>
    );
  return (
    <>
      {renderHeader?.()}
      <dialog ref={dialog} className="axis-markdown-host" data-expanded={expanded}
        aria-label={previewTitle || "编辑笔记"} onCancel={event => { event.preventDefault(); setExpanded(false); }}>
      {expanded && previewTitle && <h1 className="axis-markdown-title">{previewTitle}</h1>}
      <Suspense fallback={<div role="status">正在打开编辑器…</div>}>
        <Editor
          {...target}
          initialRead={initialRead}
          initialBlockId={initialBlock?.id}
          initialSource={initialBlock}
          initialTextOffset={initialBlock?.offset}
          expanded={expanded}
          onToggleExpanded={() => setExpanded(value => !value)}
          previewTitle={previewTitle}
          readingBody={children}
          focusStatus={openedFromStatus.current}
          onOpenOriginal={() =>
            onOpenOriginal({
              ...result,
              libraryId: result.libraryId || result.spaceId,
              pageId,
              blockId: pageId,
            })
          }
          onClose={() => {
            openedFromStatus.current = false;
            setEditing(false);
            requestAnimationFrame(() => {
              returnPosition.current.forEach(([el, top]) => { el.scrollTop = top; });
              editButton.current?.focus({ preventScroll: true });
            });
          }}
        />
      </Suspense>
      </dialog>
    </>
  );
}
