import { craftReadingStyle, craftRowStyle } from "./PreviewCraftTextStyle";
import { inspectBlock, structural } from "./PreviewBlockOperations";
import { Pencil } from "lucide-react";
import { lazy, Suspense, useState, useEffect, useRef, useImperativeHandle, type MouseEvent, type ReactNode, type Ref } from "react";
import { editKey, readSource, pendingDraft, getSyncSnapshot, subscribePreviewSync, reportIndexRefresh, observeVersion, observedVersion, type Draft, type Target } from "./PreviewEditSync";
import { userProfileStorage } from "./UserProfileStorage";
import type { SearchResult } from "./SearchTypes";

const loadEditor = () => import("./PreviewBlockEditor");
const Editor = lazy(loadEditor);
const sourceText = new Set([
  "document",
  "page",
  "markdown",
  "markdown_section",
  "obsidian_markdown",
  "craft_subpage",
  "note",
]);

export function editableTarget(result: SearchResult) {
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

export function PreviewEditableBody({
  result,
  target,
  onOpenOriginal,
  renderHeader,
  titleEditor,
  previewTitle,
  onSourceTitle,
  children,
}: {
  result: SearchResult;
  target: Target;
  onOpenOriginal: (result: SearchResult) => void;
  renderHeader?: (editAction?: ReactNode) => ReactNode;
  titleEditor?: Ref<() => void>;
  previewTitle?: string;
  onSourceTitle?: (pageId: string, text: string) => void;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const openedFromStatus = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const recent = useRef<{draft: Draft; at: number; observed?: string} | null>(null);
  const reading = useRef<Promise<Draft> | null>(null);
  const [initialRead, setInitialRead] = useState<Promise<Draft> | null>(null);
  const [initialBlock, setInitialBlock] = useState<{ id: string; offset?: number }>();
  const clickRevision = useRef(0);
  const { provider, libraryId, documentId, pageId } = target;
  const [snapshot, setSnapshot] = useState(() => getSyncSnapshot(target));
  function showSourceTitle(draft: Draft) {
    const row = draft.rows.find(r => r.editKind === "pageTitle" && draft.base?.[r.id]?.id === pageId);
    if (row) onSourceTitle?.(pageId, row.text);
  }
  useEffect(() => subscribePreviewSync({provider, libraryId, documentId, pageId}, (next, draft) => {
    setSnapshot(next);
    if (draft && (next.phase === "synced" || next.phase === "synced_index_warn")) showSourceTitle(draft);
  }), [provider, libraryId, documentId, pageId, onSourceTitle]);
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
        if (!document.hidden && !pendingDraft(target)) {
          const before = observedVersion(target);
          const request = readSource(target, true, getSyncSnapshot(target).indexWarning ? undefined : before);
          reading.current = request;
          const fresh = await request;
          if (live && !pendingDraft(target) && before === observedVersion(target)) {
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
  function openEditor(fromStatus = false, block?: { id: string; offset?: number }, loaded?: Draft | Promise<Draft>) {
    clickRevision.current++;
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
  useImperativeHandle(titleEditor, () => () => openEditor(false, { id: pageId }));
  async function editReadingBlock(event: MouseEvent<HTMLDivElement>) {
    const revision = ++clickRevision.current;
    const node = event.target;
    if (!(node instanceof Element) || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        node.closest("a,button,input,summary,details,table,pre,[contenteditable=true],.preview-outline")) return;
    const selector = provider === "obsidian" ? "h1,h2,h3,p,li" : "h1,h2,h3,h4,h5,h6,p,li";
    const paragraph = provider === "craft" ? node.closest("li") ?? node.closest(selector) : node.closest(selector);
    const body = paragraph?.closest(".preview-document-" + provider);
    if (!paragraph || !body) return;
    function craftReadingRow(el: Element) {
      if (el.parentElement===body) return true;
      if (el.matches("p") && el.parentElement?.matches("blockquote") && el.parentElement.parentElement===body) return true;
      if (!el.matches("li") || el.querySelector("ul,ol")) return false;
      let parent=el.parentElement;
      while (parent && parent!==body && parent.matches("ul,ol,li")) parent=parent.parentElement;
      return parent===body;
    }
    if (provider==="craft" && !craftReadingRow(paragraph)) return;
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
    const cached = recent.current;
    const freshCache = cached && Date.now() - cached.at < 10000 && cached.observed === observedVersion(target);
    void loadEditor().catch(() => {});
    const request = pendingDraft(target) ?? (freshCache ? cached.draft : readForEditing());
    let source: Draft;
    try { source = await request; } catch {
      if (revision === clickRevision.current && paragraph.isConnected) openEditor(false, undefined, request);
      return;
    }
    if (revision !== clickRevision.current || !paragraph.isConnected || paragraph.textContent?.trim() !== text ||
        window.getSelection()?.isCollapsed === false) return;
    if (provider === "obsidian") {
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
      return;
    }
    const visibleText = (row: Draft["rows"][number]) => (row.rich
      ? row.rich.runs.map(run => row.text.slice(run.start, run.end)).join("") : row.text).trim();
    const editable = source.rows.filter(row => row.group !== null || row.editKind || structural(source,row,"craft"));
    const matching = editable.filter(row => visibleText(row) === text);
    if (!matching.length) return;
    function matchesStyle(row: Draft["rows"][number], el: Element) {
      const listOrQuote = el.matches("li")
        ? el.querySelector('input[type="checkbox"]') ? "task" : el.parentElement?.matches("ol") ? "numbered" : "bullet"
        : el.closest("blockquote") ? "quote" : undefined;
      if (listOrQuote || row.blockStyle && ["bullet","numbered","task","quote"].includes(row.blockStyle)) {
        return row.blockStyle===listOrQuote && !el.querySelector("a,b,strong,i,em,code,del,s,u,sub,sup,mark.preview-source-highlight,img");
      }
      return craftRowStyle(row,source)===craftReadingStyle(el);
    }
    const styled = matching.filter(row => matchesStyle(row,paragraph));
    if (styled.length !== 1) {
      openEditor(false, undefined, source);
      return;
    }
    let match = styled[0];
    const htmlRows = Array.from(body.querySelectorAll(selector)).filter(craftReadingRow);
    if (matching.length > 1 || htmlRows.filter(el => el.textContent?.trim() === text).length > 1) {
      // A section preview may render only part of a page. Use occurrence order
      // only when its entire editable projection matches the same native page.
      const labels = new Set(editable.map(visibleText));
      const shown = htmlRows.filter(el => labels.has(el.textContent?.trim() ?? ""));
      const native = editable.filter(row => row.editKind !== "pageTitle" ||
        shown.some(el => el.textContent?.trim() === visibleText(row)));
      if (shown.length !== native.length || shown.some((el, i) => el.textContent?.trim() !== visibleText(native[i])) ||
          shown.some((el, i) => el.textContent?.trim() === text && !matchesStyle(native[i],el))) {
        openEditor(false, undefined, source);
        return;
      }
      match = native[shown.indexOf(paragraph)];
    }
    if (offset !== undefined) {
      const visible=paragraph.textContent ?? "";
      offset=Math.max(0,offset-(visible.length-visible.trimStart().length));
    }
    const id = source.base?.[match.id]?.id;
    if (id && !source.conflicts?.[id]) openEditor(false, { id, offset }, source);
  }
  const labels = { idle:"", dirty:"正在保存草稿", saved_local:"待同步", syncing:"同步中", synced:"已同步", synced_index_warn:"索引待刷新", offline:"离线已保存", retry_scheduled:"等待重试", conflict:"同步冲突 · 去处理", blocked:"同步暂停" };
  if (!editing)
    return (
      <>
        {renderHeader ? renderHeader(<>{(snapshot.hasDraft || snapshot.indexWarning) && <button className="preview-edit-status" title={snapshot.message} onClick={() => openEditor(true)}>{labels[snapshot.phase]}</button>}<button ref={editButton} type="button" className="library-paper-edit" title="编辑正文块" aria-label="编辑正文块" onClick={() => openEditor()}>
          <Pencil size={16} aria-hidden="true" />
        </button></>) : <button onClick={() => openEditor()}>编辑正文块</button>}
        <div style={{display:"contents"}} onClick={editReadingBlock}>{children}</div>
      </>
    );
  return (
    <>
      {renderHeader?.()}
      <Suspense fallback={children}>
        <Editor
          {...target}
          initialRead={initialRead}
          initialBlockId={initialBlock?.id}
          initialTextOffset={initialBlock?.offset}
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
            requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
          }}
        />
      </Suspense>
    </>
  );
}
