// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import AxisMarkdownReading, { HubPreviewDocument } from "./AxisMarkdownReading";

const code = "  [[页面|别名]]\n\n\t> [!NOTE] 原样\n![[示例.png]] %%字面值%%\n";
const markdown = ["<!--内部标记", "结束-->", "", "## 章节", "", "阅读 **粗体** 和 *斜体*。", "",
  "| 字段 | 值 |", "| --- | ---: |", "| **甲** | ==乙== |", "", "~~~~md", code, "~~~~~", "",
  "> [!NOTE] 提醒", "> 提示正文", "", "最后 [[页面|实际别名]]。 ^end"].join("\n");
const hub = { provider: "obsidian" as const, documentId: "test", spaceId: "vault", title: "test" };
const pages = { choose: vi.fn(), resolve: vi.fn(), open: vi.fn().mockResolvedValue(undefined) };
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([false, true])("renders selectable, searchable Markdown with the same block structure (Hub %s)", async embedded => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clipboard = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onOpen = vi.fn();
  try {
    await act(async () => root.render(embedded
      ? <HubPreviewDocument selected={hub} markdown={markdown} hasSectionContext={false} onOpenLink={onOpen} matchTerms={["原样"]} />
      : <AxisMarkdownReading markdown={markdown} pages={pages} onOpenLink={onOpen} matchTerms={["原样"]} />));
    expect(host.querySelector("[contenteditable], .axis-md-tools")).toBeNull();
    const article = host.querySelector(".axis-markdown-reading")!;
    expect(article.querySelector("h2")?.getAttribute("data-axis-source-line")).toBe("4");
    expect(article.querySelector('h2[id="preview-heading-4"]')?.textContent).toBe("章节");
    expect(article.querySelector(".axis-md-table td strong")?.textContent).toBe("甲");
    expect(article.querySelector(".axis-md-table td mark")?.textContent).toBe("乙");
    expect(article.querySelectorAll("td")[1].style.textAlign).toBe("right");
    expect(article.querySelector(".axis-md-note-title")?.textContent).toBe("提醒");
    expect(article.querySelector(".axis-md-note p:last-child")?.textContent).toBe("提示正文");
    const frame = article.querySelector(".axis-md-code")!;
    expect(frame.querySelector(".axis-md-code-gutter")?.getAttribute("data-numbers")).toBe("1\n2\n3\n4\n5");
    expect(frame.querySelector("[data-search-hit=true]")?.textContent).toBe("原样");
    expect(frame.querySelector("pre code")?.textContent).toBe(code);
    const range = document.createRange();
    range.selectNodeContents(frame);
    expect(range.toString()).toBe(code);
    await act(async () => article.querySelector<HTMLButtonElement>('[aria-label="自动换行"]')!.click());
    expect(article.querySelector("pre code")?.textContent).toBe(code);
    await act(async () => article.querySelector<HTMLButtonElement>('[aria-label="复制代码"]')!.click());
    expect(clipboard).toHaveBeenCalledExactlyOnceWith(code);
    const link = article.querySelector<HTMLAnchorElement>('a[href^="#obsidian-wikilink="]')!;
    await act(async () => link.click());
    if (embedded) expect(onOpen).toHaveBeenCalledWith(link.getAttribute("href"));
    else expect(pages.open).toHaveBeenCalledWith("页面");
    expect(article.querySelector('[id="^end"]')).toBeTruthy();
    expect(article.textContent).not.toContain("内部标记");
    expect(article.querySelector("img")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("retains CRLF and intentional trailing blank code lines after YAML frontmatter", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const text = ["---", "title: Example", "---", "```", "one", "", "two", "", "```"].join("\r\n");
  try {
    await act(async () => root.render(<AxisMarkdownReading markdown={text} />));
    expect(host.querySelector(".preview-properties")).toBeTruthy();
    expect(host.querySelector("pre code")?.textContent).toBe("one\r\n\r\ntwo\r\n");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="自动换行"]')!.click());
    expect(host.querySelector("pre code")?.textContent).toBe("one\r\n\r\ntwo\r\n");
  } finally { await act(async () => root.unmount()); }
});

it("shows only managed local images in the standalone reader and releases their URLs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sample");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const href = "axis-attachments/" + "a".repeat(64) + ".png";
  const backend = { importFile: vi.fn(), readImage: vi.fn().mockResolvedValue(new Blob()), openFile: vi.fn().mockResolvedValue(undefined) };
  const target = { path: "笔记.md" };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AxisMarkdownReading markdown={`![本地](${href})\n\n![外部](https://example.org/p.png)`}
      attachmentTarget={target} attachmentBackend={backend} />));
    expect(backend.readImage).toHaveBeenCalledExactlyOnceWith(target, href);
    expect(host.querySelectorAll("img")).toHaveLength(1);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:sample");
    await act(async () => host.querySelector<HTMLButtonElement>(".axis-markdown-attachment button")!.click());
    expect(backend.openFile).toHaveBeenCalledExactlyOnceWith(target, href);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    try { expect(revoke).toHaveBeenCalledWith("blob:sample"); }
    finally { objectUrl.mockRestore(); revoke.mockRestore(); }
  }
});
