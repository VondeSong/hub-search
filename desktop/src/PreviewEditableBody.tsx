import { lazy, Suspense, useState, useEffect, type ReactNode } from "react";
import { readSource, pendingDraft } from "./PreviewEditSync";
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

export function PreviewEditableBody({
  result,
  onOpenOriginal,
  children,
}: {
  result: SearchResult;
  onOpenOriginal: (result: SearchResult) => void;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const provider = result.provider;
  const eligible =
    !result.sourceItemId &&
    sourceText.has(result.contentType) &&
    (provider === "craft" || provider === "obsidian");
  const libraryId = result.libraryId || result.spaceId,
    documentId = result.documentId;
  const pageId =
    result.pageId ||
    (result.contentType === "craft_subpage" ? result.blockId : undefined) ||
    documentId;
  useEffect(() => {
    if (
      !eligible ||
      editing ||
      (provider !== "craft" && provider !== "obsidian")
    )
      return;
    const target = { provider, libraryId, documentId, pageId } as const;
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
  }, [provider, eligible, editing, libraryId, documentId, pageId]);
  if (!eligible) return <>{children}</>;
  if (!editing)
    return (
      <>
        <button onClick={() => setEditing(true)}>编辑正文块</button>
        {children}
      </>
    );
  return (
    <Suspense fallback={<p>正在打开编辑器…</p>}>
      <Editor
        key={JSON.stringify([provider, libraryId, documentId, pageId])}
        provider={provider}
        pageId={pageId}
        documentId={result.documentId}
        libraryId={result.libraryId || result.spaceId}
        onOpenOriginal={() =>
          onOpenOriginal({
            ...result,
            libraryId: result.libraryId || result.spaceId,
            pageId,
            blockId: pageId,
          })
        }
        onClose={() => setEditing(false)}
      />
    </Suspense>
  );
}
