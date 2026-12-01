import { Pencil } from "lucide-react";
import { lazy, Suspense, useState, useEffect, useRef, type ReactNode } from "react";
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
  children,
}: {
  result: SearchResult;
  target: Target;
  onOpenOriginal: (result: SearchResult) => void;
  renderHeader?: (editAction?: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const openedFromStatus = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const recent = useRef<{draft: Draft; at: number; observed?: string} | null>(null);
  const reading = useRef<Promise<Draft> | null>(null);
  const [initialRead, setInitialRead] = useState<Promise<Draft> | null>(null);
  const { provider, libraryId, documentId, pageId } = target;
  const [snapshot, setSnapshot] = useState(() => getSyncSnapshot(target));
  useEffect(() => subscribePreviewSync({provider, libraryId, documentId, pageId}, setSnapshot), [provider, libraryId, documentId, pageId]);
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
      busy = true;
      try {
        if (!document.hidden && !pendingDraft(target)) {
          const before = observedVersion(target);
          const request = readSource(target, true, getSyncSnapshot(target).indexWarning ? undefined : before);
          reading.current = request;
          const fresh = await request;
          if (live && !pendingDraft(target) && before === observedVersion(target)) {
            recent.current = {draft: fresh, at: Date.now(), observed: fresh.version};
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
  }, [provider, editing, libraryId, documentId, pageId]);
  function openEditor(fromStatus = false) {
    openedFromStatus.current = fromStatus;
    const cached = recent.current;
    if (!pendingDraft(target) && !userProfileStorage.getItem("hub.preview-edit." + editKey(target))) {
      const observed = observedVersion(target);
      const reusable = cached && Date.now() - cached.at < 10000 &&
        (cached.draft.version === observed || cached.observed === observed);
      const request = reusable ? Promise.resolve(cached.draft) : reading.current ?? readSource(target);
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
  const labels = { idle:"", dirty:"正在保存草稿", saved_local:"待同步", syncing:"同步中", synced:"已同步", synced_index_warn:"索引待刷新", offline:"离线已保存", retry_scheduled:"等待重试", conflict:"同步冲突 · 去处理", blocked:"同步暂停" };
  if (!editing)
    return (
      <>
        {renderHeader ? renderHeader(<>{(snapshot.hasDraft || snapshot.indexWarning) && <button className="preview-edit-status" title={snapshot.message} onClick={() => openEditor(true)}>{labels[snapshot.phase]}</button>}<button ref={editButton} type="button" className="library-paper-edit" title="编辑正文块" aria-label="编辑正文块" onClick={() => openEditor()}>
          <Pencil size={16} aria-hidden="true" />
        </button></>) : <button onClick={() => openEditor()}>编辑正文块</button>}
        {children}
      </>
    );
  return (
    <>
      {renderHeader?.()}
      <Suspense fallback={children}>
        <Editor
          {...target}
          initialRead={initialRead}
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
