import { Pencil } from "lucide-react";
import { lazy, Suspense, useState, useEffect, useRef, type ReactNode } from "react";
import { readSource, pendingDraft, getSyncSnapshot, subscribePreviewSync, reportIndexRefresh, observeVersion, observedVersion, type Target } from "./PreviewEditSync";
import type { SearchResult } from "./SearchTypes";

const Editor = lazy(() => import("./PreviewBlockEditor"));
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
          const fresh = await readSource(target, true, getSyncSnapshot(target).indexWarning ? undefined : before);
          if (live && !pendingDraft(target) && before === observedVersion(target)) {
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
      clearTimeout(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [provider, editing, libraryId, documentId, pageId]);
  const labels = { idle:"", dirty:"正在保存草稿", saved_local:"待同步", syncing:"同步中", synced:"已同步", synced_index_warn:"索引待刷新", offline:"离线已保存", retry_scheduled:"等待重试", conflict:"同步冲突 · 去处理", blocked:"同步暂停" };
  if (!editing)
    return (
      <>
        {renderHeader ? renderHeader(<>{(snapshot.hasDraft || snapshot.indexWarning) && <button className="preview-edit-status" title={snapshot.message} onClick={() => { openedFromStatus.current = true; setEditing(true); }}>{labels[snapshot.phase]}</button>}<button ref={editButton} type="button" className="library-paper-edit" title="编辑正文块" aria-label="编辑正文块" onClick={() => setEditing(true)}>
          <Pencil size={16} aria-hidden="true" />
        </button></>) : <button onClick={() => setEditing(true)}>编辑正文块</button>}
        {children}
      </>
    );
  return (
    <>
      {renderHeader?.()}
      <Suspense fallback={<p>正在打开编辑器…</p>}>
        <Editor
          {...target}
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
