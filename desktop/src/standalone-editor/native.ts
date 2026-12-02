import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Row } from "../PreviewEditSync";
import type { DiskFile, WorkingDocument } from "./document";
import { rowsChanged } from "./document";

export const native = {
  startup: () => invoke<DiskFile | null>("axis_startup_document"),
  open: () => invoke<DiskFile | null>("axis_open_document"),
  layout: (content: string) => invoke<Row[]>("axis_layout_document", { content }),
  serialize: ({ body }: WorkingDocument, forSource = false): Promise<string> =>
    body.mode === "source" || !rowsChanged(body) ? Promise.resolve(body.content) :
      invoke<string>(forSource ? "axis_source_draft" : "axis_compose_document", { content: body.content, rows: body.rows }),
  save: (file: DiskFile, content: string) => invoke<DiskFile>("axis_save_document", {
    path: file.path, expectedVersion: file.version, content,
  }),
  saveAs: (file: DiskFile | null, content: string, copy: boolean) =>
    invoke<DiskFile | null>("axis_save_document_as", {
      sourcePath: file?.path ?? null, expectedVersion: file?.version ?? null, content,
      suggestedName: copy && file ? file.name.replace(/(\.(?:md|markdown))?$/i, " - 副本$1") : file?.name ?? "未命名.md",
    }),
  title: (title: string) => getCurrentWindow().setTitle(title),
  onClose: (handle: () => void) => getCurrentWindow().onCloseRequested(event => {
    event.preventDefault();
    handle();
  }),
  destroy: () => getCurrentWindow().destroy(),
};
