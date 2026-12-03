import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { nativeAxisAttachments, type AxisAttachmentBackend, type AxisAttachmentTarget } from "../AxisAttachmentSource";
import type { Row } from "../PreviewEditSync";
import type { AxisPageChoice } from "../AxisPageLinks";
import type { DiskFile, WorkingDocument } from "./document";
import { rowsChanged } from "./document";

// The same image node can resume after a denied request without remounting
// the editor and losing the user's intervening edits or undo history.
export function deferRecoveredAttachments() {
  let resume!: (target: AxisAttachmentTarget | null) => void;
  const permission = new Promise<AxisAttachmentTarget | null>(resolve => { resume = resolve; });
  let granted = false;
  const unavailable = "草稿附件尚未授权读取。";
  const backend: AxisAttachmentBackend = {
    async readImage(target, href) {
      const allowed = granted ? target : await permission;
      if (!allowed) throw Error(unavailable);
      return nativeAxisAttachments.readImage(allowed, href);
    },
    async statFile(target, href) {
      const allowed = granted ? target : await permission;
      if (!allowed) throw Error(unavailable);
      return nativeAxisAttachments.statFile(allowed, href);
    },
    async openFile(target, href) {
      if (granted) await nativeAxisAttachments.openFile(target, href);
    },
    async importFile(target, file) {
      if (!granted) throw Error(unavailable);
      return nativeAxisAttachments.importFile(target, file);
    },
  };
  return {
    backend,
    finish(file: DiskFile | null) {
      granted = !!file;
      resume(file && { path: file.path });
    },
  };
}

export const native = {
  startup: () => invoke<DiskFile | null>("axis_startup_document"),
  open: () => invoke<DiskFile | null>("axis_open_document"),
  directory: (source: string) => invoke<{ name: string; target: string }[]>("axis_list_document_directory", { source }),
  choosePage: (source: string) => invoke<AxisPageChoice | null>("axis_choose_page", { source }),
  resolvePage: (source: string, target: string) => invoke<AxisPageChoice | null>("axis_resolve_page", { source, target }),
  openPage: (source: string, target: string) => invoke<DiskFile | null>("axis_open_page", { source, target }),
  recoverAttachmentAccess: (file: DiskFile, content: string) =>
    invoke<void>("axis_recover_attachment_access", { path: file.path, expectedVersion: file.version, content }),
  layout: (content: string) => invoke<Row[]>("axis_layout_document", { content, layoutVersion: 5 }),
  serialize: ({ body }: WorkingDocument, forSource = false): Promise<string> =>
    body.mode === "source" || !rowsChanged(body) ? Promise.resolve(body.content) :
      invoke<string>(forSource ? "axis_source_draft" : "axis_compose_document", {
        content: body.content, rows: body.rows, layoutVersion: body.layoutVersion ?? 4,
      }),
  save: (file: DiskFile, content: string) => invoke<DiskFile>("axis_save_document", {
    path: file.path, expectedVersion: file.version, content,
  }),
  saveAs: ({ file, draftId, importedHrefs }: WorkingDocument, content: string, copy: boolean) =>
    invoke<DiskFile | null>("axis_save_document_as", {
      sourcePath: file?.path ?? null, expectedVersion: file?.version ?? null, content,
      ...(draftId ? { draftId, importedHrefs: importedHrefs ?? [] } : {}),
      suggestedName: copy && file ? file.name.replace(/(\.(?:md|markdown))?$/i, " - 副本$1") : file?.name ?? "未命名.md",
    }),
  title: (title: string) => getCurrentWindow().setTitle(title),
  onClose: (handle: () => void) => getCurrentWindow().onCloseRequested(event => {
    event.preventDefault();
    handle();
  }),
  discardAttachments: (draftId: string) => invoke<void>("axis_discard_draft_attachments", { draftId }),
  destroy: (draftId?: string) => draftId
    ? invoke<void>("axis_close_draft", { draftId })
    : getCurrentWindow().destroy(),
};
