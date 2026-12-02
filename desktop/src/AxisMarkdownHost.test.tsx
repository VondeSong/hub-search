// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { PreviewEditableBody } from "./PreviewEditableBody";
import { readingRow } from "./AxisMarkdownHostPosition";
import { pendingDraft, resolveFromSource } from "./PreviewEditSync";
import { runtimeCapabilities } from "./RuntimePlatform";
import type { SearchResult } from "./SearchTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const target = { provider: "obsidian" as const, documentId: "note", pageId: "note", libraryId: "vault" };
const markdown = "---\r\ntitle: demo\r\n---\r\nSame **text**\r\n\r\nSame **text**";
const rows = [0, 17].map(id => ({ id, text: "Same **text**", group: 0 }));
const draft = { rows, identity: "note", version: "1", layoutVersion: 4 };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
});

it("requires the indexed lines to agree with the source and with the selected local row", () => {
  expect(readingRow(markdown, 3, draft)?.id).toBe(17);
  expect(readingRow(markdown, 3, { ...draft, rows: [rows[1]] })).toBeUndefined();
  expect(readingRow(markdown, 3, { ...draft, originalRows: rows,
    rows: [rows[0], { ...rows[1], text: "Changed locally" }] })).toBeUndefined();
});

it("opens the second formatted paragraph in place and switches width without replacing its editor", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(invoke).mockResolvedValue(draft);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const click = async (element: HTMLElement) => {
    await act(async () => { element.click(); await vi.dynamicImportSettled(); });
  };
  try {
    await act(async () => root.render(<PreviewEditableBody target={target} result={target as SearchResult}
      previewTitle="Demo" readingMarkdown={markdown} onOpenOriginal={() => {}}>
      <div className="preview-document-obsidian">{[1, 3].map(line =>
        <p key={line} data-axis-source-line={line}>Same <strong>text</strong></p>)}</div>
    </PreviewEditableBody>));
    expect(host.querySelector("[contenteditable=true]")).toBeNull();
    const second = host.querySelectorAll("strong")[1];
    window.getSelection()!.collapse(second.firstChild, 2);
    await click(second);
    const editor = host.querySelector<HTMLElement>(".axis-markdown-document");
    expect(editor).toBeTruthy();
    expect(host.querySelector("dialog")?.dataset.expanded).toBe("false");
    const selection = window.getSelection()!;
    expect(selection.anchorNode?.parentElement?.closest("[data-row-id]")?.getAttribute("data-row-id")).toBe("17");
    expect(selection.anchorOffset).toBe(2);
    await act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => type === "text/plain" ? "X" : "" } });
      editor!.dispatchEvent(event);
    });
    expect(pendingDraft(target)?.rows[1].text).toBe("Same **teXxt**");
    const action = (name: string) => Array.from(host.querySelectorAll("button")).find(button => button.textContent === name)!;
    await click(action("全宽编辑"));
    expect(host.querySelector("dialog")?.dataset.expanded).toBe("true");
    expect(host.querySelector(".axis-markdown-document")).toBe(editor);
    expect(editor?.textContent).toContain("teXxt");
    await click(action("返回预览栏"));
    expect(host.querySelector(".axis-markdown-document")).toBe(editor);
    await click(action("返回阅读"));
    await click(action("编辑正文块"));
    expect(host.querySelector("dialog")?.dataset.expanded).toBe("true");
    expect(host.querySelector(".axis-markdown-document")?.textContent).toContain("teXxt");
  } finally {
    await act(async () => root.unmount());
    resolveFromSource(target);
    host.remove();
  }
});

it("imports to the Obsidian document selected in preview and includes its relative link in the normal outbox", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = runtimeCapabilities.localVault;
  runtimeCapabilities.localVault = true;
  const href = "axis-attachments/" + "a".repeat(64) + ".pdf";
  const markdownLink = "[说明.pdf](" + href + ")";
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command === "axis_editor_import_attachment") {
      expect(args).toBeInstanceOf(ArrayBuffer);
      const headers = options!.headers as Record<string, string>;
      expect(JSON.parse(decodeURIComponent(headers["x-axis-target"]))).toEqual({ libraryId: "vault", documentId: "note" });
      return { href, markdown: markdownLink, name: "说明.pdf", image: false };
    }
    return draft;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PreviewEditableBody target={target} result={target as SearchResult}
      previewTitle="Demo" readingMarkdown={markdown} onOpenOriginal={() => {}}>
      <p data-axis-source-line="1">Same <strong>text</strong></p>
    </PreviewEditableBody>));
    const edit = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "编辑正文块")!;
    await act(async () => { edit.click(); await vi.dynamicImportSettled(); });
    const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "插入附件")!;
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["pdf"], "说明.pdf");
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(3) });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () => { button.click(); input.dispatchEvent(new Event("change")); });
    expect(pendingDraft(target)?.rows.some(row => row.text === markdownLink && row.group === 0)).toBe(true);
    expect(host.querySelector(".axis-markdown-attachment button")?.textContent).toBe("说明.pdf");
  } finally {
    runtimeCapabilities.localVault = previous;
    await act(async () => root.unmount());
    resolveFromSource(target); host.remove();
  }
});
