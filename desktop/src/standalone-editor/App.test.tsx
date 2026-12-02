// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import type { DiskFile, WorkingDocument } from "./document";
import type { Row } from "../PreviewEditSync";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), setTitle: vi.fn(), onCloseRequested: vi.fn(), destroy: vi.fn() }));
const journal = vi.hoisted(() => ({ list: vi.fn(), change: vi.fn(), recover: vi.fn(), close: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => bridge }));
vi.mock("./drafts", () => ({ startDraftSession: async () => journal }));
const path = "D:\\笔记\\稿件.md";
const original: DiskFile = { path, name: "稿件.md", content: "甲", version: "v1" };
let startup: DiskFile | null, opened: DiskFile | null, saveError: string;
let root: Root;
let host: HTMLDivElement;
const protectedContent = "![插图](https://private.invalid/image)\n\n<img src='https://private.invalid/track'>";
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [new DOMRect()] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
  startup = original;
  opened = null;
  saveError = "";
  bridge.setTitle.mockResolvedValue(undefined);
  bridge.onCloseRequested.mockResolvedValue(() => {});
  journal.list.mockResolvedValue([]);
  journal.change.mockResolvedValue(undefined);
  bridge.invoke.mockImplementation(async (cmd: string, args?: { content?: string; rows?: Row[]; suggestedName?: string }) => {
    switch (cmd) {
      case "axis_startup_document": return startup;
      case "axis_open_document": return opened;
      case "axis_layout_document": return args?.content === protectedContent ?
        [{ id: 0, text: protectedContent, group: null }] : [{ id: 0, text: args?.content ?? "", group: 0 }];
      case "axis_compose_document": case "axis_source_draft": return args?.rows?.[0].text;
      case "axis_save_document":
        if (saveError) throw saveError;
        return { ...original, content: args?.content, version: "v2" };
      case "axis_save_document_as":
        return { ...original, path: "copy.md", name: args?.suggestedName, content: args?.content, version: "v2" };
      default: throw Error("unexpected command " + cmd);
    }
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const render = () => act(async () => root.render(<App />));
function click(label: string) {
  const el = [...host.querySelectorAll("button")].find(button => button.textContent === label);
  if (!el) throw Error("missing button " + label);
  return act(async () => el.click());
}
function source(text: string) {
  return act(async () => {
    const el = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function keyboard(key: string, shiftKey = false) {
  return act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, ctrlKey: true, cancelable: true })); });
}

function offerDraft(draft: WorkingDocument) {
  journal.list.mockResolvedValueOnce([{ owner: "previous", name: draft.file?.name ?? "未命名.md", updated: Date.now() }]);
  journal.recover.mockResolvedValue(draft);
}

it.each(["已取消读取。", "CONFLICT:原文件已变更。"])("preserves a restored rich draft and resumes its image after retry (%s)", async reason => {
  startup = reason.startsWith("CONFLICT:") ? original : null;
  const href = "axis-attachments/" + "f".repeat(64) + ".png";
  const image = "![草稿图](" + href + ")";
  const base = { id: 0, text: original.content, group: 0 };
  const rows = [base, { id: -1, text: image, group: 0 }];
  offerDraft({ file: original, body: { mode: "rich", content: original.content, initialRows: [base], rows } });
  const fallback = bridge.invoke.getMockImplementation()!;
  const authorize = vi.fn().mockRejectedValueOnce(reason).mockResolvedValue(undefined);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:recovered"; }
    static revokeObjectURL() {}
  });
  bridge.invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "axis_source_draft" || cmd === "axis_compose_document") return args.rows.map((r: Row) => r.text).join("\n\n");
    if (cmd === "axis_recover_attachment_access") return authorize(args);
    if (cmd === "axis_editor_read_attachment") return new ArrayBuffer(1);
    return fallback(cmd, args);
  });
  await render();
  expect(authorize).not.toHaveBeenCalled();
  await click("恢复");
  const editor = host.querySelector<HTMLElement>('[aria-label="文档正文"]')!;
  expect(authorize).toHaveBeenCalledWith({ path, expectedVersion: "v1", content: original.content + "\n\n" + image });
  expect(editor.textContent).toContain("甲");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(reason.startsWith("CONFLICT:") ? "请确认原笔记的位置和版本后重试" : reason);
  expect(host.querySelector("footer")?.textContent).toContain("未保存");
  await click("草稿图");
  expect(bridge.invoke.mock.calls.some(([cmd]) => ["axis_editor_read_attachment", "axis_editor_open_attachment", "axis_save_document"].includes(cmd))).toBe(false);
  await act(async () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => "继续" } });
    editor.dispatchEvent(event);
  });
  await click("重试读取附件");
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(host.querySelector("img")?.alt).toBe("草稿图");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(editor.textContent).toContain("继续甲");
  await act(async () => { editor.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true })); });
  expect(editor.textContent).not.toContain("继续");
  await keyboard("s", true);
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document_as", {
    content: original.content + "\n\n" + image, sourcePath: path, expectedVersion: "v1", suggestedName: original.name,
  });
});

it("requests a read grant for source-mode attachment recovery and retains Ctrl+S conflict handling", async () => {
  const content = "[草稿](axis-attachments/" + "a".repeat(64) + ".pdf)";
  offerDraft({ file: original, body: { mode: "source", content } });
  const fallback = bridge.invoke.getMockImplementation()!;
  bridge.invoke.mockImplementation((cmd, args) => cmd === "axis_recover_attachment_access" ? Promise.resolve() : fallback(cmd, args));
  await render();
  await click("恢复");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_recover_attachment_access", { path, expectedVersion: "v1", content });
  expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "axis_save_document")).toBe(false);
  saveError = "CONFLICT:外部修改";
  await keyboard("s");
  expect(host.querySelector("dialog h2")?.textContent).toBe("无法安全写回原文件");
  await click("继续编辑");
  expect(host.querySelector("textarea")?.value).toBe(content);
});

it("abandons pending image reads when leaving a denied draft", async () => {
  const image = "![图片](axis-attachments/" + "c".repeat(64) + ".png)";
  const base = { id: 0, text: original.content, group: 0 };
  offerDraft({ file: original, body: { mode: "rich", content: original.content,
    initialRows: [base], rows: [base, { id: -1, text: image, group: 0 }] } });
  const fallback = bridge.invoke.getMockImplementation()!;
  bridge.invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "axis_source_draft") return original.content + "\n\n" + image;
    if (cmd === "axis_recover_attachment_access") throw Error("已取消读取。");
    return fallback(cmd, args);
  });
  await render();
  await click("恢复");
  expect(host.querySelector(".axis-markdown-attachment")).not.toBeNull();
  await keyboard("n");
  await click("放弃更改");
  expect(host.querySelector("footer")?.textContent).toContain("新文档");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "axis_editor_read_attachment")).toBe(false);
});

it.each([original, null])("recovers plain or untitled drafts without requesting file access", async file => {
  const content = file ? "普通草稿" : "[草稿](axis-attachments/" + "b".repeat(64) + ".pdf)";
  offerDraft({ file, body: { mode: "source", content } });
  await render();
  await click("恢复");
  expect(host.querySelector("textarea")?.value).toBe(content);
  expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "axis_recover_attachment_access")).toBe(false);
});

it("opens a Windows launch argument, presents an aliased link as inert text and saves to the versioned file", async () => {
  startup = { ...original, content: "[[私人笔记|别名]]" };
  await render();
  expect(host.querySelector(".axis-markdown-link")?.textContent).toBe("别名");
  expect(host.querySelector("a, img")).toBeNull();
  await click("源码");
  await source("[[私人笔记|新别名]]");
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", { path, expectedVersion: "v1", content: "[[私人笔记|新别名]]" });
  expect(host.querySelector("footer")?.textContent).toContain("已保存");
  await source("再改");
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", { path, expectedVersion: "v2", content: "再改" });
});
it("saves a new file through Save As with no source path or version", async () => {
  startup = null;
  await render();
  await click("源码");
  await source("新文件");
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document_as",
    { content: "新文件", suggestedName: "未命名.md", sourcePath: null, expectedVersion: null });
});
it.each([true, false])("preserves typing while an untitled attachment waits for Save As (accepted=%s)", async accepted => {
  startup = null;
  const href = "axis-attachments/" + "a".repeat(64) + ".pdf";
  const markdown = "[材料.pdf](" + href + ")";
  const originalInvoke = bridge.invoke.getMockImplementation()!;
  let finish!: (file: DiskFile | null) => void;
  bridge.invoke.mockImplementation(async (cmd, args, options) => {
    if (cmd === "axis_save_document_as") return new Promise(resolve => { finish = resolve; });
    if (cmd === "axis_editor_import_attachment") {
      expect(args).toBeInstanceOf(ArrayBuffer);
      expect(JSON.parse(decodeURIComponent(options.headers["x-axis-target"]))).toEqual({ path });
      expect(decodeURIComponent(options.headers["x-axis-name"])).toBe("材料.pdf");
      return { href, markdown, name: "材料.pdf", image: false };
    }
    if (cmd === "axis_compose_document") return args.rows.map((row: Row) => row.text).join("\n\n");
    return originalInvoke(cmd, args);
  });
  await render();
  async function pasteFileOrText(text: string, files: File[] = []) {
    await act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { getData: () => text, files } });
      host.querySelector('[role="textbox"]')!.dispatchEvent(event);
    });
  }
  const file = new File(["pdf"], "材料.pdf");
  Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(3) });
  await pasteFileOrText("原稿");
  await pasteFileOrText("", [file]);
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document_as", expect.objectContaining({ content: "原稿" }));
  await pasteFileOrText("继续");
  await act(async () => finish(accepted ? { ...original, content: "原稿" } : null));
  expect(host.querySelector("footer")?.textContent).toContain("未保存");
  if (accepted) {
    expect(host.querySelector(".axis-markdown-attachment button")?.textContent).toBe("材料.pdf");
    await keyboard("s");
    expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", { path, expectedVersion: "v1", content: "原稿\n\n" + markdown + "\n\n继续" });
  } else {
    expect(host.querySelector('[role="textbox"]')?.textContent).toBe("原稿继续");
    expect(host.querySelector("footer")?.textContent).toContain("未命名.md");
    expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "axis_editor_import_attachment")).toBe(false);
  }
});
it("backspaces the intended CRLF between two differently terminated blank lines", async () => {
  startup = { ...original, content: "first\r\n\nsecond" };
  await render();
  await click("源码");
  const el = host.querySelector("textarea")!;
  await act(async () => {
    el.focus();
    el.setSelectionRange(6, 6);
    el.dispatchEvent(new Event("select", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, "first\nsecond");
    el.setSelectionRange(5, 5);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  });
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", {
    path, expectedVersion: "v1", content: "first\nsecond",
  });
});
it("sends an actual rich-editor change through v4 composition before Ctrl+S", async () => {
  await render();
  const editor = host.querySelector<HTMLElement>('[aria-label="文档正文"]')!;
  await act(async () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => "新" } });
    editor.dispatchEvent(event);
  });
  expect(editor.textContent).toBe("新甲");
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_compose_document", {
    content: "甲", rows: [{ id: 0, group: 0, text: "新甲" }],
  });
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", { path, content: "新甲", expectedVersion: "v1" });
});
it("keeps a dirty draft across a cancelled switch and OS close, then saves a conflict as a copy", async () => {
  await render();
  await click("源码");
  await source("我的编辑");
  await keyboard("o");
  await click("放弃更改");
  expect(host.querySelector("textarea")?.value).toBe("我的编辑");
  expect(host.querySelector("footer")?.textContent).toContain("未保存");
  const preventDefault = vi.fn();
  await act(async () => { bridge.onCloseRequested.mock.calls[0][0]({ preventDefault }); });
  expect(preventDefault).toHaveBeenCalledOnce();
  await click("取消");
  expect(bridge.destroy).not.toHaveBeenCalled();
  saveError = "CONFLICT:外部修改";
  await keyboard("s");
  expect(host.querySelector("dialog h2")?.textContent).toBe("无法安全写回原文件");
  await click("继续编辑");
  expect(host.querySelector("textarea")?.value).toBe("我的编辑");
  await keyboard("s");
  await click("另存副本");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document_as", {
    content: "我的编辑", suggestedName: "稿件 - 副本.md", sourcePath: path, expectedVersion: "v1",
  });
  expect(host.querySelector("footer")?.textContent).toContain("已保存");
});

it("undoes and redoes a saved rich edit after later Markdown byte offsets shift", async () => {
  startup = { ...original, content: "甲\n\n乙" };
  const fallback = bridge.invoke.getMockImplementation()!;
  bridge.invoke.mockImplementation(async (command, args) => {
    if (command === "axis_layout_document") {
      let offset = 0;
      return args.content.split("\n\n").map((text: string) => {
        const row = { id: offset, text, group: 0 };
        offset += new TextEncoder().encode(text).length + 2;
        return row;
      });
    }
    if (command === "axis_compose_document") return args.rows.map((row: Row) => row.text).join("\n\n");
    return fallback(command, args);
  });
  await render();
  const editor = host.querySelector<HTMLElement>('[aria-label="文档正文"]')!;
  await act(async () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => "新" } });
    editor.dispatchEvent(event);
  });
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", { path, expectedVersion: "v1", content: "新甲\n\n乙" });
  const historyKey = (key: string) => act(async () => {
    editor.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await historyKey("z");
  expect(editor.textContent).toBe("甲乙");
  expect(host.querySelector("footer")?.textContent).toContain("未保存");
  await historyKey("y");
  expect(editor.textContent).toBe("新甲乙");
  expect(host.querySelector("footer")?.textContent).toContain("已保存");
  await historyKey("z");
  await keyboard("s");
  expect(bridge.invoke).toHaveBeenCalledWith("axis_save_document", { path, expectedVersion: "v2", content: "甲\n\n乙" });
});
it("opens a selected document and renders protected remote images without loading resource elements", async () => {
  opened = { ...original, content: protectedContent };
  await render();
  await click("打开");
  expect(host.querySelector(".axis-markdown-protected")?.textContent).toContain("插图");
  expect(host.querySelector("img, iframe, video, audio, object, a")).toBeNull();
  await keyboard("n");
  expect(host.querySelector("footer")?.textContent).toContain("新文档");
});
