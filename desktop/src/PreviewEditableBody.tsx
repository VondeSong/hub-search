import { Pencil } from "lucide-react";
import { lazy, Suspense, useState, useEffect, useRef, type ReactNode } from "react";
import { readSource, pendingDraft, type Target } from "./PreviewEditSync";
import type { SearchResult } from "./SearchTypes";

const Editor = lazy(() => import("./PreviewBlockEditor"));
const readingVersions = new Map<string, string>();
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
  const editButton = useRef<HTMLButtonElement>(null);
  const { provider, libraryId, documentId, pageId } = target;
  useEffect(() => {
    if (editing) return;
    const target = { provider, libraryId, documentId, pageId };
    const key = JSON.stringify(target);
    let live = true,
      busy = false,
      version = readingVersions.get(key),
      failures = 0,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (busy) return;
      busy = true;
      try {
        if (!document.hidden && !pendingDraft(target)) {
          const fresh = await readSource(target, true, version);
          if (live && fresh.version !== version) {
            version = fresh.version;
            readingVersions.set(key, version);
            if (readingVersions.size > 64)
              readingVersions.delete(readingVersions.keys().next().value!);
            window.dispatchEvent(new Event("hub:preview-blocks-committed"));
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
  if (!editing)
    return (
      <>
        {renderHeader ? renderHeader(<button ref={editButton} type="button" className="library-paper-edit" title="编辑正文块" aria-label="编辑正文块" onClick={() => setEditing(true)}>
          <Pencil size={16} aria-hidden="true" />
        </button>) : <button onClick={() => setEditing(true)}>编辑正文块</button>}
        {children}
      </>
    );
  return (
    <>
      {renderHeader?.()}
      <Suspense fallback={<p>正在打开编辑器…</p>}>
        <Editor
          {...target}
          onOpenOriginal={() =>
            onOpenOriginal({
              ...result,
              libraryId: result.libraryId || result.spaceId,
              pageId,
              blockId: pageId,
            })
          }
          onClose={() => {
            setEditing(false);
            if (renderHeader) requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
          }}
        />
      </Suspense>
    </>
  );
}
