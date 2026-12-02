// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import Editor from "./PreviewBlockEditor";
import { editKey, pendingDraft } from "./PreviewEditSync";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const draft = {
  identity: "page",
  version: "base",
  rows: [
    { id: 0, group: 0, text: "first" },
    { id: 1, group: 0, text: "second" },
    { id: 2, group: null, text: "locked" },
  ],
};
const openOriginal = vi.fn();
const render = async (provider: "craft" | "obsidian" = "craft", documentId = "document",
  entry?: {initialBlockId?: string; initialTextOffset?: number; previewTitle?: string}, strictMode = false) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const editor = <Editor
        provider={provider}
        libraryId="space"
        documentId={documentId}
        pageId="page"
        onOpenOriginal={openOriginal}
        onClose={() => {}}
        {...entry}
      />;
  await act(async () => root.render(strictMode ? <StrictMode>{editor}</StrictMode> : editor));
  const click = async (name: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === name,
    );
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  return {
    container,
    click,
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
};
afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

it.each([
  [true, "写入本地 Craft 阅读副本"],
  [false, "写入 Obsidian 笔记"],
] as const)("identifies the local save destination (%s)", async (craftReadingCopy, label) => {
  vi.mocked(invoke).mockResolvedValue({ ...draft, writeTarget: { vault: "我的库", path: "资料/笔记.md", craftReadingCopy } });
  const view = await render("obsidian");
  try {
    const destination = view.container.querySelector("legend");
    expect(destination?.textContent).toContain(label);
    expect(destination?.textContent).toContain("我的库 / 资料/笔记.md");
  } finally {
    await view.close();
  }
});

it("preserves native selection copy and restores row menus on the next animation frame", async () => {
  const rows = ["- Alpha", "- Bravo"].map((text, id) => ({ id, group: 0, text }));
  vi.mocked(invoke).mockResolvedValue({ ...draft, layoutVersion: 3, rows });
  const view = await render("obsidian");
  const editor = view.container.querySelector(".preview-block-editor")!;
  const selection = window.getSelection()!;
  try {
    const [first, second] = editor.querySelectorAll(".preview-block-marker");
    selection.setBaseAndExtent(first.firstChild!, 0, second.firstChild!, 1);
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    first.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(false);
    expect(editor.classList.contains("preview-copying")).toBe(true);
    await new Promise(requestAnimationFrame);
    expect(editor.classList.contains("preview-copying")).toBe(false);
    expect(selection.isCollapsed).toBe(false);
  } finally {
    selection.removeAllRanges();
    await view.close();
  }
});

function copyRange(first: Element, start: number, last: Element, end: number, backwards = false) {
  const selection = window.getSelection()!;
  if (backwards) selection.setBaseAndExtent(last.firstChild!, end, first.firstChild!, start);
  else selection.setBaseAndExtent(first.firstChild!, start, last.firstChild!, end);
  const copied = new Map<string, string>();
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { setData: (type: string, value: string) => copied.set(type, value) } });
  first.dispatchEvent(event);
  return copied;
}

it.each([false, true])("copies partial rows across an empty block in either direction (backwards %s)", async backwards => {
  const rows = ["- Alpha green", "", "- Bravo blue"].map((text, id) => ({ id, group: 0, text }));
  vi.mocked(invoke).mockResolvedValue({ ...draft, layoutVersion: 3, rows });
  const view = await render("obsidian");
  try {
    const [first, , last] = view.container.querySelectorAll(".preview-edit-text");
    const copied = copyRange(first, 2, last, 5, backwards);
    expect(copied.get("text/plain")).toBe("pha green\n\nBravo");
    const html = new DOMParser().parseFromString(copied.get("text/html")!, "text/html");
    expect(html.body.textContent).toBe("pha greenBravo");
    expect(html.querySelectorAll("br")).toHaveLength(2);
    expect(html.querySelector("button, details, summary, select, option, [role], [aria-label]")).toBeNull();
    expect(copied.get("text/html")).not.toMatch(/Alpha green|Bravo blue|空段落/);
  } finally { window.getSelection()?.removeAllRanges(); await view.close(); }
});

it.each([
  [["10. Alpha green", "11. Private tail"], "10. Alpha green\n11."],
  [["- Alpha green", "- Private tail"], "• Alpha green\n•"],
] as const)("copies list markers with the intervening selected text", async (items, expected) => {
  const rows = items.map((text, id) => ({ id, group: 0, text }));
  vi.mocked(invoke).mockResolvedValue({ ...draft, layoutVersion: 3, rows });
  const view = await render("obsidian");
  try {
    const [first, last] = view.container.querySelectorAll("span.preview-block-marker");
    for (const backwards of [false, true]) {
      const data = copyRange(first, 0, last, last.textContent!.length, backwards);
      expect(data.get("text/plain")).toBe(expected);
      expect(data.get("text/html")).not.toMatch(/Private tail|<button|<details|aria-label/);
    }
    if (last.textContent!.length > 1) {
      expect(copyRange(first, 1, last, 1).get("text/plain")).toBe("0. Alpha green\n1");
    }
  } finally { window.getSelection()?.removeAllRanges(); await view.close(); }
});

it("retains selected Craft marks while excluding unselected text and control attributes", async () => {
  const rows = ["Alpha green", "Bravo blue"].map((text, id) => ({
    id, text, group: null, editKind: "rich", rich: { runs: [{ start: 0, end: text.length, marks: [id ? "italic" : "bold"] }] }
  }));
  vi.mocked(invoke).mockResolvedValue({ ...draft, layoutVersion: 3, rows, base: rows.map(row => ({ id: String(row.id), markdown: row.text })) });
  const view = await render();
  try {
    const [first, last] = view.container.querySelectorAll(".preview-edit-run");
    const copied = copyRange(first, 2, last, 5);
    const html = new DOMParser().parseFromString(copied.get("text/html")!, "text/html");
    expect(html.querySelector("strong")?.textContent).toBe("pha green");
    expect(html.querySelector("em")?.textContent).toBe("Bravo");
    expect(copied.get("text/html")).not.toMatch(/aria-|tabindex|role=|Alpha green|Bravo blue/);
  } finally { window.getSelection()?.removeAllRanges(); await view.close(); }
});

it("opens the clicked row when an earlier native selection is still present", async () => {
  const rows = ["Alpha green", "Bravo blue"].map((text, id) => ({ id, group: 0, text }));
  vi.mocked(invoke).mockResolvedValue({ ...draft, layoutVersion: 3, rows });
  const view = await render("obsidian");
  try {
    const [first, last] = view.container.querySelectorAll(".preview-edit-text");
    copyRange(first, 2, last, 5);
    const press = (type: string, x: number) => last.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, detail: 1 }));
    await act(async () => { press("pointerdown", 10); press("click", 28); });
    expect(view.container.querySelector("textarea")).toBeNull();
    await act(async () => { press("pointerdown", 24.6); press("click", 24); });
    expect(view.container.querySelector("textarea")?.value).toBe("Bravo blue");
  } finally { window.getSelection()?.removeAllRanges(); await view.close(); }
});

it("persists a reorder on close without submitting or opening Craft", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue(draft);
  const view = await render();
  const menu = view.container.querySelector<HTMLDetailsElement>(".preview-edit-actions")!;
  expect(menu.open).toBe(false);
  await act(async () => menu.querySelector("summary")!.click());
  expect(menu.open).toBe(true);
  await view.click("下移");
  expect(menu.open).toBe(false);
  await view.close();
  const jobs = Object.keys(localStorage).filter((k) =>
    k.startsWith("hub.preview-outbox."),
  );
  expect(jobs).toHaveLength(1);
  expect(JSON.parse(localStorage.getItem(jobs[0])!).draft.rows[0].text).toBe(
    "second",
  );
  expect(openOriginal).not.toHaveBeenCalled();
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("renders protected Craft blocks as a document and moves them without changing their source", async () => {
  const source = '# <highlight color="gradient-purple">规范和通用技术</highlight>';
  const link = "[供应商](block://F7F036A0-DF7A-43E6-8028-77255AE8B88E)";
  const rows = [source, link].map((text, id) => ({ id, text, group: null, moveGroup: 0 }));
  vi.mocked(invoke).mockResolvedValue({ ...draft, rows });
  const view = await render("craft", "protected");
  const body = view.container.querySelector(".preview-edit-document")!;
  try {
    expect(body.querySelector("h1 mark")?.textContent).toBe("规范和通用技术");
    expect(body.textContent).toContain("供应商");
    expect(body.textContent).not.toMatch(/block:\/\/|highlight|只读/);
    expect(body.querySelector(".preview-edit-text")).toBeNull();
    await act(async () => body.querySelector("summary")!.click());
    await view.click("下移");
    expect(body.querySelector("[data-row-index] .preview-edit-readonly")?.textContent).toBe("供应商");
  } finally { await view.close(); }
  const job = Object.keys(localStorage).find(key => key.startsWith("hub.preview-outbox."))!;
  expect(JSON.parse(localStorage.getItem(job)!).draft.rows).toEqual([rows[1], rows[0]]);
});

it("hides journal boundary comments and preserves literal examples inside code", async () => {
  const text = "<!-- hub-journal:v1 begin hidden -->\n\n## 日志\n\n- 今日记录\n\n`<!-- 示例 -->`\n\n<!-- hub-journal:v1 end hidden -->";
  vi.mocked(invoke).mockResolvedValue({ ...draft, rows: [{ id: 0, group: null, text }] });
  const view = await render("obsidian", "markers");
  try {
    const body = view.container.querySelector(".preview-edit-document")!;
    expect(body.querySelector("h2")?.textContent).toBe("日志");
    expect(body.querySelector("li")?.textContent).toBe("今日记录");
    expect(body.querySelector("code")?.textContent).toBe("<!-- 示例 -->");
    expect(body.textContent).not.toContain("hub-journal");
    expect(body.querySelector(".preview-edit-grip")).toBeNull();
  } finally { await view.close(); }
});

it("closes the document menu and returns focus to its trigger on Escape", async () => {
  vi.mocked(invoke).mockResolvedValue(draft);
  const view = await render("craft", "menu-escape");
  try {
    const menu = view.container.querySelector<HTMLDetailsElement>("details.preview-edit-tools")!;
    await act(async () => menu.querySelector("summary")!.click());
    const action = menu.querySelector("button")!;
    action.focus();
    await act(async () => { action.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(menu.querySelector("summary"));
  } finally { await view.close(); }
});

it("undoes and redoes a confirmed Craft move with the new native indexes", async () => {
  vi.useFakeTimers();
  const rows = ["A", "B"].map((text, id) => ({ id, text, group: null, moveGroup: 0 }));
  const base = rows.map(row => ({id: "native-" + row.text, title: row.text, type: "page"}));
  vi.mocked(invoke).mockResolvedValue({ ...draft, base, rows });
  const view = await render("craft", "confirmed-move");
  try {
    await view.click("下移");
    await act(async () => window.dispatchEvent(new CustomEvent("hub:preview-sync", { detail: {
      key: JSON.stringify(["craft", "space", "confirmed-move", "page"]),
      draft: { ...draft, version: "confirmed", base: [base[1], base[0]], rows: [{...rows[1], id: 0}, {...rows[0], id: 1}] },
      message: "已同步", snapshot: {phase: "synced"}
    }})));
    const labels = () => [...view.container.querySelectorAll(".preview-edit-readonly")].map(row => row.textContent);
    await view.click("撤销");
    expect(labels()).toEqual(["A", "B"]);
    await view.click("重做");
    expect(labels()).toEqual(["B", "A"]);
  } finally {
    await view.close();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("keeps unconfirmed composition text out of the durable outbox", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue(draft);
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  const view = await render("obsidian");
  await view.click("first");
  const input = view.container.querySelector<HTMLElement>(
    "[contenteditable=true]",
  )!;
  await act(async () => {
    input.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
  });
  await act(async () => {
    input.querySelector("p")!.textContent = "中文";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(80);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5200);
  });
  expect(
    Object.keys(localStorage).filter((k) =>
      k.startsWith("hub.preview-outbox."),
    ),
  ).toHaveLength(0);
  await act(async () => {
    input.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await vi.advanceTimersByTimeAsync(1100);
  });
  await view.close();
  const saved = Object.keys(localStorage).find((k) =>
    k.startsWith("hub.preview-outbox."),
  );
  expect(JSON.parse(localStorage.getItem(saved!)!).draft.rows[0].text).toBe(
    "中文",
  );
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("drops the old undo history and input when the same note version acquires a new row layout", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue({...draft, layoutVersion: 1});
  const view = await render("obsidian", "migrate-journal");
  try {
    await view.click("下移");
    const undo = view.container.querySelector<HTMLButtonElement>('button[title="撤销"]')!;
    expect(undo.disabled).toBe(false);
    await view.click("second");
    expect(view.container.querySelector("[contenteditable=true]")).not.toBeNull();
    const rows = [...draft.rows, {id: 20, group: 1, text: "拆分后的新段落"}];
    await act(async () => {
      window.dispatchEvent(new CustomEvent("hub:preview-sync", {detail: {
        key: JSON.stringify(["obsidian", "space", "migrate-journal", "page"]),
        draft: {...draft, layoutVersion: 2, rows}, message: "已同步"
      }}));
    });
    expect(undo.disabled).toBe(true);
    expect(view.container.querySelector("[contenteditable=true]")).toBeNull();
    expect(view.container.textContent).toContain("拆分后的新段落");
  } finally {
    await view.close();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("retains the live editor and its selection when a preceding note paragraph grows", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue(draft);
  const view = await render("obsidian");
  await view.click("second");
  const input = view.container.querySelector<HTMLElement>(
    "[contenteditable=true]",
  )!;
  const node = input.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(node, 1);
  range.setEnd(node, 4);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  vi.mocked(invoke).mockResolvedValue({
    ...draft,
    version: "external",
    rows: draft.rows.map((r, i) =>
      i === 0
        ? { ...r, text: "first with external changes" }
        : { ...r, id: r.id + 20 },
    ),
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(view.container.querySelector("[contenteditable=true]")).toBe(input);
  expect([selection.anchorOffset, selection.focusOffset]).toEqual([1, 4]);
  await view.close();
  vi.clearAllTimers();
  vi.useRealTimers();
});


it("keeps keyboard sorting, undo, redo and Escape inside the editor", async () => {
  vi.mocked(invoke).mockResolvedValue(draft);
  const view = await render("obsidian", "keyboard");
  const region = view.container.querySelector<HTMLElement>("[data-hub-keyboard-scope]")!;
  const first = () => region.querySelector<HTMLButtonElement>(".preview-edit-text")!;
  const press = (element: HTMLElement, key: string, options: KeyboardEventInit = {}) =>
    act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true, cancelable:true, ...options})); });
  try {
    await press(first(), "ArrowDown", {altKey:true});
    expect(first().textContent).toBe("second");
    await press(region, "z", {ctrlKey:true});
    expect(first().textContent).toBe("first");
    await press(region, "z", {ctrlKey:true,shiftKey:true});
    expect(first().textContent).toBe("second");
    await view.click("second");
    await view.click("重新读取原件");
    const cancel = Array.from(region.querySelectorAll("button")).find(b => b.textContent === "保留草稿")!;
    cancel.focus();
    await press(cancel, "Escape");
    expect(document.activeElement?.textContent).toBe("重新读取原件");
    expect(first().getAttribute("aria-label")).toContain("第 1 段");
    await view.click("second");
    await press(region.querySelector<HTMLElement>("[contenteditable=true]")!, "Escape");
    expect(region.querySelector("[contenteditable=true]")).toBeNull();
  } finally { await view.close(); }
});

it.each([false, true])("drops on the pointed row even if WebView releases capture early (%s)", async earlyRelease => {
  vi.mocked(invoke).mockResolvedValue(draft);
  const view = await render("obsidian");
  const rows = view.container.querySelectorAll<HTMLElement>("[data-row-index]");
  const handle = rows[1].querySelector<HTMLElement>('[aria-label="拖动第 2 段"]')!;
  let captured = false;
  handle.setPointerCapture = () => { captured = true; };
  handle.hasPointerCapture = () => captured;
  handle.releasePointerCapture = () => { captured = false; };
  const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => rows[0].lastElementChild });
  try {
    const before = rows[1].lastElementChild!.textContent;
    for (const type of ["pointerdown", "pointermove", "pointerup"]) {
      const event = Object.assign(new MouseEvent(type, { button: 0, bubbles: true }), { pointerId: 5, isPrimary: true });
      if (earlyRelease && type === "pointerup") captured = false;
      await act(async () => { (captured || type === "pointerdown" ? handle : rows[0]).dispatchEvent(event); });
    }
    expect(view.container.querySelector("[data-row-index]")!.lastElementChild!.textContent).toBe(before);
  } finally {
    if (original) Object.defineProperty(document, "elementFromPoint", original);
    else Reflect.deleteProperty(document, "elementFromPoint");
    await view.close();
  }
});
it("edits individual formatted runs in place and persists the exact source wrappers and UTF-16 offsets", async () => {
  vi.useFakeTimers();
  const source = '# <highlight color="gradient-purple">**规范**和[供应商](block://ABC)</highlight>';
  const runs = [
    {text: "规范", marks: ["highlight", "bold"]}, {text: "和", marks: ["highlight"]},
    {text: "供应商", marks: ["highlight", "link"]},
  ].map(({text, marks}) => ({start: source.indexOf(text), end: source.indexOf(text) + text.length, marks, color: "gradient-purple"}));
  const row = {id: 0, text: source, group: null, moveGroup: 0, editKind: "rich", rich: {level: 1, runs}};
  const page = {id: 1, text: "子页", group: null, moveGroup: 0, editKind: "pageTitle"};
  vi.mocked(invoke).mockResolvedValue({...draft, rows: [row, page],
    base: [{id: "n0", markdown: source}, {id: "n1", type: "page", title: "子页"}]});
  const view = await render("craft", "rich-runs");
  const target = {provider: "craft" as const, libraryId: "space", documentId: "rich-runs", pageId: "page"};
  const outboxKey = "hub.preview-outbox." + editKey(target);
  const body = view.container.querySelector(".preview-edit-document")!;
  const press = async (el: HTMLElement, key: string) => act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}));
  });
  try {
    expect(body.textContent).not.toMatch(/block:\/\/|highlight|\*\*/);
    expect(body.querySelector("h1 strong")?.textContent).toBe("规范");
    expect(body.querySelector(".preview-edit-link")?.textContent).toBe("供应商");
    const bold = body.querySelector<HTMLElement>("strong [role=button]")!;
    await act(async () => bold.click());
    const textbox = body.querySelector<HTMLElement>("[role=textbox]")!;
    expect(document.activeElement).toBe(textbox);
    await act(async () => {
      textbox.dispatchEvent(new CompositionEvent("compositionstart", {bubbles: true}));
      textbox.textContent = "拼音";
      textbox.dispatchEvent(new Event("input", {bubbles: true}));
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(localStorage.getItem(outboxKey)).toBeNull();
    await act(async () => {
      textbox.textContent = "新规范📎";
      textbox.dispatchEvent(new CompositionEvent("compositionend", {bubbles: true}));
    });
    await press(textbox, "Enter");
    await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(document.activeElement?.textContent).toBe("新规范📎");
    const label = body.querySelector<HTMLElement>(".preview-edit-link [role=button]")!;
    await act(async () => label.click());
    const linkInput = body.querySelector<HTMLElement>("[role=textbox]")!;
    await act(async () => { linkInput.textContent = "厂家"; linkInput.dispatchEvent(new Event("input", {bubbles: true})); });
    await view.click("撤销");
    expect(body.querySelector(".preview-edit-link")?.textContent).toBe("供应商");
    await view.click("重做");
    expect(body.querySelector(".preview-edit-link")?.textContent).toBe("厂家");
    await act(async () => body.querySelector<HTMLElement>('[aria-label="编辑第 2 段子页标题"]')!.click());
    const pageInput = body.querySelector<HTMLElement>("[role=textbox]")!;
    await act(async () => { pageInput.textContent = "子页新名"; pageInput.dispatchEvent(new Event("input", {bubbles: true})); });
    await press(pageInput, "Escape");
    const [saved, title] = pendingDraft(target)!.rows;
    expect(saved.text).toBe(source.replace("规范", "新规范📎").replace("供应商", "厂家"));
    expect(saved.rich!.runs.map(run => saved.text.slice(run.start, run.end))).toEqual(["新规范📎", "和", "厂家"]);
    expect(title.text).toBe("子页新名");
    expect(body.querySelector(".preview-edit-page-icon")).toBeTruthy();
  } finally { await view.close(); vi.clearAllTimers(); vi.useRealTimers(); }
  expect(JSON.parse(localStorage.getItem(outboxKey)!).draft.rows[1].text).toBe("子页新名");
});
it("opens a requested native block at its visible offset without reapplying focus after a readback", async () => {
  const source = "线束 [定义](block://A)";
  const rich = {runs: [{start: 0, end: 3, marks: []}, {start: 4, end: 6, marks: ["link"]}]};
  const fresh = {...draft, base: [{id: "native-1", markdown: source}], rows: [{id: 0, text: source, group: null, editKind: "rich", rich}]};
  vi.mocked(invoke).mockResolvedValue(fresh);
  const view = await render("craft", "entry", {initialBlockId: "native-1", initialTextOffset: 4});
  try {
    expect(document.activeElement?.textContent).toBe("定义");
    expect(window.getSelection()?.anchorOffset).toBe(1);
    const toolbar = view.container.querySelector<HTMLButtonElement>(".preview-edit-toolbar button")!;
    toolbar.focus();
    await act(async () => window.dispatchEvent(new CustomEvent("hub:preview-sync", {detail: {
      key: JSON.stringify(["craft", "space", "entry", "page"]), draft: {...fresh, version: "2"}, message: "已同步"
    }})));
    expect(document.activeElement).toBe(toolbar);
  } finally { await view.close(); }
});

it("protects a changed link destination during conflict resolution and restores remote visible offsets", async () => {
  const local = "[本机](block://local)";
  const remote = "[来源新标题](block://remote)";
  const remoteRich = {runs: [{start: 1, end: 6, marks: ["link"]}]};
  vi.mocked(invoke).mockResolvedValue({...draft, base: [{id: "link", markdown: remote}],
    rows: [{id: 0, group: null, editKind: "rich", text: local, rich: {runs: [{start: 1, end: 3, marks: ["link"]}]}}],
    conflicts: {link: {base: "[原名](block://local)", local, remote, localKind: "rich", remoteRich, allowLocal: false}}});
  const view = await render("craft", "conflict-link");
  try {
    const body = view.container.querySelector(".preview-edit-document")!;
    expect(body.textContent).not.toContain("block://");
    expect(body.querySelector("input, [role=textbox], [aria-label*=本机修改]")).toBeNull();
    await view.click("采用此段来源版本");
    expect(body.querySelector(".preview-edit-link")?.textContent).toBe("来源新标题");
    expect(body.querySelector("aside")).toBeNull();
    await act(async () => body.querySelector<HTMLElement>(".preview-edit-link [role=button]")!.click());
    expect(document.activeElement?.textContent).toBe("来源新标题");
  } finally { await view.close(); }
});
it("distinguishes the current document title, a native heading style, and a child page", async () => {
  const rows = [
    {id: 0, group: null, text: "1 线束", editKind: "pageTitle"},
    {id: 1, group: null, text: "规范", editKind: "rich", rich: {runs: [{start: 0, end: 2, marks: []}]}},
    {id: 2, group: null, text: "供应商", editKind: "pageTitle", moveGroup: 0},
  ];
  vi.mocked(invoke).mockResolvedValue({...draft, rows, base: [
    {id: draft.identity, title: "1 线束"}, {id: "s1", markdown: "规范", textStyle: "h2"}, {id: "s2", title: "供应商"},
  ]});
  const view = await render("craft", "document-title", {previewTitle: "1 线束"});
  try {
    const elements = view.container.querySelectorAll(".preview-edit-row");
    expect(elements[0].querySelector("h1 [aria-label='编辑文档标题']")?.textContent).toBe("1 线束");
    expect(elements[0].matches("[data-page-title][data-same-preview-title]")).toBe(true);
    expect(elements[0].querySelector(".preview-edit-grip, .preview-edit-page-icon")).toBeNull();
    expect(elements[1].querySelector("h2")?.textContent).toBe("规范");
    expect(elements[2].querySelector(".preview-edit-page-icon")).toBeTruthy();
  } finally { await view.close(); }
});

it("keeps the IME selection and rebases its final text on a receipt for the same native block", async () => {
  vi.useFakeTimers();
  const {syncNow, getSyncSnapshot} = await import("./PreviewEditSync");
  const target = {provider: "craft" as const, libraryId: "space", documentId: "ime-receipt", pageId: "page"};
  const native = (text: string) => ({identity:"page", version:text, indexFlushed:true,
    base:[{id:"native", markdown:text, textStyle:"h2"}],
    rows:[{id:0, text, group:null, editKind:"rich", rich:{runs:[{start:0, end:text.length, marks:[]}]}}]});
  let remote = native("原件");
  let acknowledge!: () => void;
  const firstResponse = new Promise<void>(resolve => {acknowledge = resolve;});
  const writes: string[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "commit_craft_preview_blocks") {
      const text = (args as {rows:{text:string}[]}).rows[0].text;
      writes.push(text);
      if (writes.length === 1) await firstResponse;
      remote = native(text);
    }
    return remote;
  });
  const view = await render("craft", target.documentId, {initialBlockId: "native"});
  try {
    const input = view.container.querySelector<HTMLElement>("[role=textbox]")!;
    await act(async () => {
      input.textContent = "第一次";
      input.dispatchEvent(new Event("input", {bubbles:true}));
      syncNow(target);
      await vi.advanceTimersByTimeAsync(100);
      input.dispatchEvent(new CompositionEvent("compositionstart", {bubbles:true}));
      input.textContent = "第二次";
      window.getSelection()?.collapse(input.firstChild!, 2);
      input.dispatchEvent(new Event("input", {bubbles:true}));
      acknowledge();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(getSyncSnapshot(target).phase).toBe("synced");
    expect(document.activeElement).toBe(input);
    expect(input.textContent).toBe("第二次");
    expect(window.getSelection()?.anchorOffset).toBe(2);
    await act(async () => {
      input.dispatchEvent(new CompositionEvent("compositionend", {bubbles:true}));
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(writes).toEqual(["第一次", "第二次"]);
    expect(getSyncSnapshot(target).phase).toBe("synced");
  } finally { await view.close(); vi.clearAllTimers(); vi.useRealTimers(); }
});

it("splits at a selection, continues source task syntax, converts with slash and restores a paste in one undo", async () => {
  vi.useFakeTimers();
  const target = {provider:"obsidian" as const, libraryId:"space", documentId:"note-structure-controls", pageId:"page"};
  vi.mocked(invoke).mockResolvedValue({...draft, layoutVersion:3, rows:[
    {id:0,group:0,text:"* [X] 旧任务"}, {id:20,group:0,text:"下一项"},
  ]});
  const view=await render("obsidian",target.documentId);
  const textarea=()=>view.container.querySelector<HTMLTextAreaElement>(".preview-edit-field")!;
  const rows=()=>pendingDraft(target)!.rows;
  const press=(input:HTMLElement,key:string,extra:KeyboardEventInit={})=>act(async()=>{
    input.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true,...extra}));
  });
  try {
    await view.click("旧任务");
    textarea().setSelectionRange(1,2);
    await press(textarea(),"Enter");
    expect(rows().map(row=>row.text)).toEqual(["* [X] 旧","* [ ] 务","下一项"]);
    expect(document.activeElement).toBe(textarea());
    expect(textarea().selectionStart).toBe(0);
    await press(textarea(),"/");
    const query=view.container.querySelector<HTMLInputElement>('[aria-label="搜索块类型"]')!;
    expect(document.activeElement).toBe(query);
    await press(query,"Enter");
    expect(rows()[1].text).toBe("务");
    textarea().setSelectionRange(0,0);
    await press(textarea(),"Enter",{shiftKey:true});
    expect(rows()[2]).toMatchObject({text:"务",softBreakBefore:true});
    const event=new Event("paste",{bubbles:true,cancelable:true});
    Object.defineProperty(event,"clipboardData",{value:{getData:()=>"甲\r\n乙"}});
    await act(async()=>{textarea().dispatchEvent(event);});
    expect(rows().map(row=>row.text)).toEqual(["* [X] 旧","","甲","乙务","下一项"]);
    await view.click("撤销");
    expect(rows().map(row=>row.text)).toEqual(["* [X] 旧","","务","下一项"]);
    expect(textarea().value).toBe("务");
    textarea().setSelectionRange(0,0);
    await press(textarea(),"Backspace");
    expect(rows().map(row=>row.text)).toEqual(["* [X] 旧","务","下一项"]);
  } finally {await view.close();vi.clearAllTimers();vi.useRealTimers();}
});

it.each([
  {provider:"obsidian", type:"bullet", prefix:"+ ", clipboard:"- 甲\r\n\r\n- 乙", expected:["+ 前甲","+ ","+ 乙后"]},
  {provider:"obsidian", type:"numbered", prefix:"9) ", clipboard:"1. 甲\r\n\r\n2. 乙", expected:["9) 前甲","10) ","11) 乙后"]},
  {provider:"craft", type:"bullet", prefix:"", clipboard:"- 甲\r\n\r\n- 乙", expected:["前甲","","乙后"]},
] as const)("pastes a flat $type list over a selection in $provider using the destination markers once", async ({
  provider, type, prefix, clipboard, expected,
}) => {
  vi.useFakeTimers();
  const documentId = `paste-flat-list-${provider}-${type}`;
  const target = {provider, libraryId:"space", documentId, pageId:"page"};
  const source = {id:0, group:0, text:prefix + "前选后", ...(provider === "craft" ? {blockStyle:type, depth:0} : {})};
  const locked = {id:provider === "craft" ? 1 : 70, group:null, text:"受保护的相邻块"};
  const base = provider === "craft" ? [{id:"source"}, {id:"locked"}] : undefined;
  const initial = {...draft, layoutVersion:3, rows:[source, locked], base};
  vi.mocked(invoke).mockResolvedValue(initial);
  const view = await render(provider, documentId, undefined, true);
  try {
    await view.click("前选后");
    const field = () => view.container.querySelector<HTMLTextAreaElement>(".preview-edit-field")!;
    field().setSelectionRange(1, 2, "backward");
    const paste = new Event("paste", {bubbles:true, cancelable:true});
    Object.defineProperty(paste, "clipboardData", {value:{getData:() => clipboard}});
    await act(async () => { field().dispatchEvent(paste); });
    expect(paste.defaultPrevented).toBe(true);
    const rows = pendingDraft(target)!.rows;
    expect(rows.map(row => row.text)).toEqual([...expected, locked.text]);
    expect(rows[rows.length - 1]).toEqual(locked);
    if (provider === "craft") expect(rows.slice(0, 3).map(row => row.blockStyle)).toEqual([type, type, type]);
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([1, 1]);
    const press = (key:string, shiftKey=false) => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {key, shiftKey, ctrlKey:true, bubbles:true, cancelable:true}));
    });
    const selectedOriginal = () => {
      expect(document.activeElement).toBe(field());
      expect(field().value).toBe("前选后");
      expect([field().selectionStart, field().selectionEnd, field().selectionDirection]).toEqual([1, 2, "backward"]);
    };
    const selectedTail = () => {
      expect(document.activeElement).toBe(field());
      expect(field().value).toBe("乙后");
      expect([field().selectionStart, field().selectionEnd]).toEqual([1, 1]);
    };
    await view.click("前甲");
    const originalField = field();
    await press("z");
    expect(field()).toBe(originalField);
    expect(pendingDraft(target)!.rows).toEqual([source, locked]);
    selectedOriginal();
    await act(async () => {
      field().dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
    });
    await view.click("前选后");
    expect([field().selectionStart, field().selectionEnd]).toEqual([3, 3]);
    await press("y");
    selectedTail();
    const confirmedRows = rows.map((row, i) => ({...row, id:provider === "craft" ? i : 20 + i * 10}));
    const receipt = async (version:string, rows:typeof confirmedRows, ids:string[]) => act(async () => {
      window.dispatchEvent(new CustomEvent("hub:preview-sync", {detail:{
        key:editKey(target), sourceReceipt:true, snapshot:{phase:"synced"}, message:"已同步",
        draft:{...initial, version, rows, base:base && ids.map(id => ({id}))},
      }}));
    });
    await receipt("confirmed paste", confirmedRows, ["source","new-1","new-2","locked"]);
    selectedTail();
    await press("z");
    selectedOriginal();
    const undone = pendingDraft(target)!.rows;
    expect(undone.map(row => row.id)).toEqual([confirmedRows[0].id, confirmedRows[3].id]);
    // Undo deletes the pasted siblings. Their native IDs may no longer be used on redo.
    await receipt("confirmed undo", undone.map((row,i) => ({...row,id:provider === "craft" ? i : 30 + i * 10})), ["source","locked"]);
    selectedOriginal();
    await press("z", true);
    selectedTail();
    const redone = pendingDraft(target)!.rows;
    expect(redone.map(row => row.text)).toEqual([...expected, locked.text]);
    expect(redone.slice(1,3).every(row => row.id >= 1_000_000_000)).toBe(true);
    field().setSelectionRange(0, 0);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("hub:preview-sync", {detail:{key:editKey(target), message:"核对中"}}));
    });
    expect(field().selectionStart).toBe(0);
    const latest = pendingDraft(target)!;
    const changed = provider === "craft" ? {...latest, structureConflict:"来源位置已变化"}
      : type === "numbered" ? {...latest, identity:"different-note"} : {...latest, version:"external-save"};
    await act(async () => {
      window.dispatchEvent(new CustomEvent("hub:preview-sync", {
        detail:{key:editKey(target), draft:changed, snapshot:{phase:"synced"}, sourceReceipt:false, message:"已核对来源"},
      }));
    });
    expect(view.container.querySelector<HTMLButtonElement>('button[title="撤销"]')!.disabled).toBe(true);
  } finally { await view.close(); vi.clearAllTimers(); vi.useRealTimers(); }
});

it("keeps clipboard markers literal for mixed, nested, task and non-list pastes", async () => {
  const {listPasteBodies} = await import("./PreviewBlockOperations");
  const lists = [
    ["- 甲", "普通正文"], ["- 甲", "  - 子项"], ["- 甲", "- > 引用"],
    ["- 甲", "- ~~~"], ["- 甲", "- [x] 任务"], ["- 甲", ""],
  ];
  for (const lines of lists) expect(listPasteBodies("bullet", lines)).toEqual(lines);
  const marked = ["- 甲", "- 乙"];
  for (const type of ["body", "h2", "task", "quote", "numbered"] as const)
    expect(listPasteBodies(type, marked)).toEqual(marked);
  const longNumber = ["1234567890. 甲", "2. 乙"];
  expect(listPasteBodies("numbered", longNumber)).toEqual(longNumber);
});

it("keeps both undo steps when a list-format write is on disk before paste and readback arrives afterward", async () => {
  vi.useFakeTimers();
  const {syncNow, getSyncSnapshot} = await import("./PreviewEditSync");
  const target = {provider:"obsidian" as const, libraryId:"space", documentId:"paste-during-format-receipt", pageId:"page"};
  const initial = {...draft, layoutVersion:3, rows:[
    {id:0, group:0, text:"开头"}, {id:69, group:0, text:"前选后"}, {id:109, group:0, text:"下一条"},
  ]};
  let remote:import("./PreviewEditSync").Draft = initial;
  let commits = 0;
  let release!: () => void;
  const firstRead = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "commit_preview_blocks") {
      const rows = (args as {proposal:typeof remote.rows}).proposal;
      commits++;
      const ids = rows.length === 4 ? [0,69,101,114] : [0,69,111];
      remote = {...initial, version:"native-hash-" + commits,
        rows:rows.map((row,i) => ({...row, id:ids[i], softBreakBefore:rows.length === 4 && i === 2 || undefined}))};
      return {version:remote.version, indexFlushed:true};
    }
    if (commits === 1 && (args as {refreshCache?:boolean})?.refreshCache) await firstRead;
    return remote;
  });
  const view = await render("obsidian", target.documentId);
  const press = (key:string, shiftKey=false) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {key, shiftKey, ctrlKey:true, bubbles:true, cancelable:true}));
  });
  try {
    const type = view.container.querySelector<HTMLSelectElement>('[aria-label="第 2 段块类型"]')!;
    await act(async () => { type.value = "bullet"; type.dispatchEvent(new Event("change", {bubbles:true})); });
    await act(async () => { syncNow(target); await vi.advanceTimersByTimeAsync(30); });
    expect(remote.rows[1].text).toBe("- 前选后");
    expect(getSyncSnapshot(target).phase).toBe("syncing");
    await view.click("前选后");
    const field = view.container.querySelector<HTMLTextAreaElement>("textarea.preview-edit-field")!;
    field.setSelectionRange(1,2);
    const paste = new Event("paste", {bubbles:true,cancelable:true});
    Object.defineProperty(paste,"clipboardData",{value:{getData:() => "- 甲\r\n- 乙"}});
    await act(async () => { field.dispatchEvent(paste); });
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(200); });
    expect(commits).toBe(2);
    expect(getSyncSnapshot(target).phase).toBe("synced");
    expect(remote.rows[2]).toMatchObject({id:101, text:"- 乙后", softBreakBefore:true});
    expect(view.container.querySelector<HTMLButtonElement>('button[title="撤销"]')!.disabled).toBe(false);
    await press("z");
    expect((document.activeElement as HTMLTextAreaElement).value).toBe("前选后");
    expect(pendingDraft(target)!.rows.map(row => row.text)).toEqual(["开头","- 前选后","下一条"]);
    await press("y");
    expect((document.activeElement as HTMLTextAreaElement).value).toBe("乙后");
    await press("z");
    await press("z");
    expect(pendingDraft(target)!.rows.map(row => row.text)).toEqual(initial.rows.map(row => row.text));
  } finally { release(); await view.close(); vi.clearAllTimers(); vi.useRealTimers(); }
});

it("appends on a Craft page with only protected children and retains the same textbox across a native insert receipt", async () => {
  const target={provider:"craft" as const, libraryId:"space", documentId:"craft-add-to-pages",pageId:"page"};
  const base=[{id:"child",type:"page",title:"子页"}];
  const child={id:0,text:"子页",group:null,editKind:"pageTitle" as const,moveGroup:0};
  const original={...draft,layoutVersion:3,base,rows:[child],originalRows:[child]};
  let fresh:import("./PreviewEditSync").Draft=original;
  const {syncNow}=await import("./PreviewEditSync");
  vi.useFakeTimers();
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if (command==="commit_craft_preview_blocks") {
      const step=(args as {structureChange?:{kind:string}}).structureChange;
      expect(step?.kind).toBe("insert");
      const row={id:1,text:"",blockStyle:"body" as const,depth:0,group:null,moveGroup:1};
      fresh={...original,version:"created",base:[...base,{id:"created",markdown:""}],
        rows:[child,row],originalRows:[child,row],indexFlushed:true};
      return "created";
    }
    return fresh;
  });
  const view=await render("craft",target.documentId);
  try {
    await view.click("添加正文块");
    const field=view.container.querySelector<HTMLTextAreaElement>(".preview-edit-field")!;
    const row=pendingDraft(target)!.rows[1];
    expect(row).toMatchObject({text:"",depth:0,blockStyle:"body"});
    expect(row.id).toBeGreaterThanOrEqual(1_000_000_000);
    await act(async()=>{syncNow(target);await vi.advanceTimersByTimeAsync(25);});
    expect(fresh.version).toBe("created");
    expect(view.container.querySelector(".preview-edit-field")).toBe(field);
    expect(document.activeElement).toBe(field);
    await view.click("撤销");
    expect(pendingDraft(target)!.rows.map(row=>row.id)).toEqual([0]);
  } finally {await view.close();vi.clearAllTimers();vi.useRealTimers();}
});

it("moves whole Markdown subtrees with their original list markers, ordered indentation and protected boundaries", async () => {
  const {placeBlocks,changeDepth,stepBlocks}=await import("./PreviewBlockOperations");
  const rows=["10. 父项","* [X] 任务","  + 子项","- 同级","保护"].map((text,id)=>({id,text,group:id===4?null:0}));
  const note={...draft,layoutVersion:3,rows};
  const nested=changeDepth(note,1,false,"obsidian")!;
  expect(nested.map(r=>r.text)).toEqual(["10. 父项","    * [X] 任务","      + 子项","- 同级","保护"]);
  expect(changeDepth({...note,rows:nested},1,true,"obsidian")).toEqual(rows);
  expect(stepBlocks(note,1,1,"obsidian")!.map(r=>r.id)).toEqual([0,3,1,2,4]);
  expect(placeBlocks(note,1,2,"inside","obsidian")).toBeNull();
  expect(placeBlocks(note,1,4,"after","obsidian")).toBeNull();
});

it("nests a dragged list with its children at the pointer and outdents it from the keyboard", async () => {
  const target={provider:"obsidian" as const,libraryId:"space",documentId:"drag-nested",pageId:"page"};
  const texts=["10. 父项","* 来源","  + 子项","- 末尾"];
  vi.mocked(invoke).mockResolvedValue({...draft,layoutVersion:3,rows:texts.map((text,id)=>({text,id,group:0}))});
  const view=await render("obsidian",target.documentId);
  const rows=()=>Array.from(view.container.querySelectorAll<HTMLElement>("[data-row-index]"));
  const handle=rows()[1].querySelector<HTMLButtonElement>(".preview-edit-grip")!;
  handle.setPointerCapture=()=>{};
  handle.hasPointerCapture=()=>false;
  const first=rows()[0];
  first.getBoundingClientRect=()=>new DOMRect(10,10,200,40);
  const original=Object.getOwnPropertyDescriptor(document,"elementFromPoint");
  Object.defineProperty(document,"elementFromPoint",{configurable:true,value:()=>first});
  try {
    for (const type of ["pointerdown","pointermove","pointerup"]) {
      await act(async()=>{handle.dispatchEvent(Object.assign(new MouseEvent(type,{button:0,bubbles:true,clientX:60,clientY:30}),
        {pointerId:2,isPrimary:true}));});
      if (type==="pointermove") expect(first.dataset.placement).toBe("inside");
    }
    expect(pendingDraft(target)!.rows.map(r=>r.text)).toEqual(["10. 父项","    * 来源","      + 子项","- 末尾"]);
    expect(rows()[1].style.marginInlineStart).toBe("20px");
    expect(rows()[2].style.marginInlineStart).toBe("40px");
    await view.click("来源");
    await act(async()=>{document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab",shiftKey:true,bubbles:true,cancelable:true}));});
    expect(pendingDraft(target)!.rows.map(r=>r.text)).toEqual(texts);
  } finally {
    if (original) Object.defineProperty(document,"elementFromPoint",original);
    else Reflect.deleteProperty(document,"elementFromPoint");
    await view.close();
  }
});

it("keeps a new Markdown block focused while its native offset arrives during IME composition", async () => {
  const target={provider:"obsidian" as const,libraryId:"space",documentId:"ime-structure-note",pageId:"page"};
  const initial={...draft,layoutVersion:3,rows:[{id:0,text:"甲乙",group:0}]};
  vi.mocked(invoke).mockResolvedValue(initial);
  const view=await render("obsidian",target.documentId);
  try {
    await view.click("甲乙");
    const source=view.container.querySelector<HTMLTextAreaElement>(".preview-edit-field")!;
    source.setSelectionRange(1,1);
    await act(async()=>{source.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));});
    const field=view.container.querySelector<HTMLTextAreaElement>(".preview-edit-field")!;
    await act(async()=>{field.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));});
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"乙丙");
      field.dispatchEvent(new Event("input",{bubbles:true}));
      field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true,cancelable:true}));
      window.dispatchEvent(new CustomEvent("hub:preview-sync",{detail:{key:editKey(target),sourceReceipt:true,snapshot:{phase:"dirty"},
        message:"待同步",draft:{...initial,version:"written",rows:[{id:0,text:"甲",group:0},{id:8,text:"乙",group:0}]}}}));
    });
    expect(field.value).toBe("乙丙");
    await act(async()=>{field.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true}));});
    expect(pendingDraft(target)!.rows).toMatchObject([{id:0,text:"甲"},{id:8,text:"乙丙"}]);
    expect(document.activeElement).toBe(field);
    await view.click("撤销");
    expect(pendingDraft(target)!.rows[1].text).toBe("乙");
  } finally {await view.close();}
});
