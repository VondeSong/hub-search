// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import Editor from "./PreviewBlockEditor";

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
const render = async (provider: "craft" | "obsidian" = "craft", documentId = "document") => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <Editor
        provider={provider}
        libraryId="space"
        documentId={documentId}
        pageId="page"
        onOpenOriginal={openOriginal}
        onClose={() => {}}
      />,
    ),
  );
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
