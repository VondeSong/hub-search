import { lazy, Suspense, useState, type ReactNode } from "react";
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
  if (
    result.sourceItemId ||
    !sourceText.has(result.contentType) ||
    (result.provider !== "craft" && result.provider !== "obsidian")
  )
    return <>{children}</>;
  if (!editing)
    return (
      <>
        <button onClick={() => setEditing(true)}>编辑正文块</button>
        {children}
      </>
    );
  const pageId =
    result.pageId ||
    (result.contentType === "craft_subpage" ? result.blockId : undefined) ||
    result.documentId;
  return (
    <Suspense fallback={<p>正在打开编辑器…</p>}>
      <Editor
        provider={result.provider}
        pageId={pageId}
        documentId={result.documentId}
        libraryId={result.libraryId || result.spaceId}
        onOpenOriginal={() => onOpenOriginal({ ...result, libraryId: result.libraryId || result.spaceId, pageId, blockId: pageId })}
        onClose={() => setEditing(false)}
      />
    </Suspense>
  );
}
