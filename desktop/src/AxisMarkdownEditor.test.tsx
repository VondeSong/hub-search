// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { history, undo } from "@tiptap/pm/history";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import AxisMarkdownEditor from "./AxisMarkdownEditor";
import { markdownNode, markdownRows, markdownSchema, protectRows } from "./AxisMarkdownModel";
import type { Row } from "./PreviewEditSync";

beforeAll(() => {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [new DOMRect()] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
});
afterAll(() => {
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});
const row = (id: number, text: string, group: number | null = 0): Row => ({ id, text, group });
function state(rows: Row[]) {
  return EditorState.create({ doc: markdownSchema.nodes.doc.create(null, rows.map(markdownNode)), plugins: [protectRows, history()] });
}
it("retains source delimiters, aliases, URLs and list prefixes when editing labels", () => {
  const rows = [row(7, "  + [X] __粗体__ 和 _斜体_ [网页](https://e.cn) [[目标|别名]]")];
  let s = state(rows);
  expect(markdownRows(s.doc)).toEqual(rows);
  const offset = 1 + s.doc.textContent.indexOf("别名") + 1;
  s = s.apply(s.tr.insertText("称", offset));
  expect(markdownRows(s.doc)[0].text).toBe(rows[0].text.replace("别名", "别称名"));
  expect(markdownNode(row(9, "snake_case 和 _斜体_")).textContent).toBe("snake_case 和 斜体");
});
it("replaces across paragraphs and undoes in one operation", () => {
  const rows = [row(3,"## 甲乙"),row(8,"丙丁")];
  let s = state(rows);
  s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 2, 6)).insertText("新"));
  expect(markdownRows(s.doc).map(r=>r.text)).toEqual(["## 甲新丁"]);
  expect(undo(s, tr=>{ s = s.apply(tr); })).toBe(true);
  expect(markdownRows(s.doc)).toEqual(rows);
});
it("rejects the entire replacement across an immutable atom or group boundary", () => {
  for (const rows of [[row(1,"甲"),row(2,"<!--private-->",null),row(3,"乙",1)], [row(1,"甲"),row(3,"乙",1)]]) {
    const s = state(rows);
    expect(s.apply(s.tr.insertText("覆盖",1,s.doc.content.size-1)).doc.eq(s.doc)).toBe(true);
  }
});
it("mounts one editor, suppresses source markers and stays silent on prop updates", async () => {
  const element = document.createElement("div");
  const root = createRoot(element);
  const change = vi.fn();
  const render = (rows: Row[]) => act(async () => root.render(<AxisMarkdownEditor documentKey="doc" rows={rows} onChange={change} />));
  await render([row(4,"<!--secret-->",null),row(6,"# 主题")]);
  expect(element.querySelectorAll('[role="textbox"]')).toHaveLength(1);
  expect(element.textContent).not.toContain("secret");
  await render([row(4,"<!--secret-->",null),row(6,"## 新主题")]);
  expect(element.querySelector("h2")?.textContent).toBe("新主题");
  expect(change).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

it("reuses protected previews and maps the task grip while typing at the start of its row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const original = [row(1, "只读", null), row(2, "- [ ] 任务", 1), row(3, "结尾", 1)];
  const renderProtected = vi.fn((r: Row) => <span>{r.text}</span>);
  function Host({ render = renderProtected }) {
    const [rows, setRows] = useState(original);
    return <AxisMarkdownEditor documentKey="memo" initialRowId={2} rows={rows} onChange={setRows} renderProtected={render} />;
  }
  try {
    await act(async () => root.render(<Host />));
    const task = host.querySelector<HTMLElement>('[data-row-id="2"]')!;
    const checkbox = task.querySelector<HTMLInputElement>("input")!;
    const grip = task.querySelector(".axis-markdown-grip");
    const text = task.lastChild as Text;
    await act(async () => { text.insertData(0, "新"); await new Promise(done => setTimeout(done, 30)); });
    expect(task.textContent).toBe("新任务");
    expect(task.querySelector("input")).toBe(checkbox);
    expect(task.querySelector(".axis-markdown-grip")).toBe(grip);
    expect(renderProtected).toHaveBeenCalledTimes(1);
    await act(async () => checkbox.click());
    expect(task.querySelector<HTMLInputElement>("input")?.checked).toBe(true);
    expect(renderProtected).toHaveBeenCalledTimes(1);
    const updated = vi.fn((r: Row) => <span>{r.text}预览</span>);
    await act(async () => root.render(<Host render={updated} />));
    expect(host.querySelector(".axis-markdown-protected")?.textContent).toBe("只读预览");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("splits at the caret, reuses the task marker and undoes after a host echo", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const change = vi.fn<(rows: Row[]) => void>();
  const original = [row(0, "  + [X] 甲乙")];
  const render = (rows: Row[]) => act(async () => root.render(<AxisMarkdownEditor
    documentKey="note" rows={rows} onChange={change} initialRowId={0} initialOffset={1} />));
  try {
    await render(original);
    const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
    const key = (name: string, ctrl = false) => editor.dispatchEvent(new KeyboardEvent("keydown",
      { key: name, keyCode: name === "Enter" ? 13 : 90, ctrlKey: ctrl, bubbles: true, cancelable: true }));
    key("Enter");
    const split = change.mock.lastCall?.[0];
    expect(split?.map(r => r.text)).toEqual(["  + [X] 甲", "  + [ ] 乙"]);
    expect(split![0].id).toBe(0);
    await render(split!.map(r => ({ ...r })));
    key("z", true);
    expect(change.mock.lastCall?.[0]).toEqual(original);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("formats and clears a selection without replacing link destinations", async () => {
  const { EditorView } = await import("@tiptap/pm/view");
  const { styleSelection, replacement } = await import("./AxisMarkdownCommands");
  const view = new EditorView(document.createElement("div"), { state: state([row(2, "甲乙 [网页](https://e.cn)")]) });
  try {
    for (const kind of ["bold", "italic"] as const) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,1,3)));
      styleSelection(view,kind);
      const delimiter = kind === "bold" ? "**" : "*";
      expect(markdownRows(view.state.doc)[0].text).toBe(delimiter+"甲乙"+delimiter+" [网页](https://e.cn)");
      styleSelection(view,kind);
      expect(markdownRows(view.state.doc)[0].text).toBe("甲乙 [网页](https://e.cn)");
    }
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,3,6)));
    styleSelection(view,"bold");
    expect(markdownRows(view.state.doc)[0].text).toBe("甲乙 [网页](https://e.cn)");
    view.dispatch(replacement(view.state,4,6,"链接"));
    expect(markdownRows(view.state.doc)[0].text).toBe("甲乙 [链接](https://e.cn)");
  } finally { view.destroy(); }
});

it("preserves the original bold marker when pasting over its entire label or typing at its edges", async () => {
  const { replacement } = await import("./AxisMarkdownCommands");
  const s = state([row(1, "__粗体__")]);
  for (const [from,to,expected] of [[1,3,"__新__"],[1,1,"__新粗体__"],[3,3,"__粗体新__"]] as const)
    expect(markdownRows(s.apply(replacement(s, from, to, "新")).doc)[0].text).toBe(expected);
});

it("checks a task in place, converts its format and moves within the group", async () => {
  const { EditorView } = await import("@tiptap/pm/view");
  const { changeBlock } = await import("./AxisMarkdownCommands");
  const view = new EditorView(document.createElement("div"), { state: state([row(1,"+ [ ] 甲"), row(2,"乙"), row(3,"表",null)]) });
  try {
    changeBlock(view,1,"check");
    expect(markdownRows(view.state.doc)[0].text).toBe("+ [x] 甲");
    changeBlock(view,1,"h3");
    changeBlock(view,1,1);
    expect(markdownRows(view.state.doc).map(r=>r.text)).toEqual(["乙","### 甲","表"]);
    expect(changeBlock(view,1,1)).toBe(false);
  } finally { view.destroy(); }
});

it("renders consecutive protected tables, fenced code and attachment labels in a single immutable block", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const code = ["  42", "", "\t![[文件.pdf]] %%原文%%", "<!-- 示例 -->", ""].join("\n");
  const source = ["<!--internal-->", "| A |", "| --- |", "| **B** |", "", "| C |", "| ---: |", "| ==D== |", "",
    "~~~~js", code, "~~~~~", "", "正文的 ``a ` %%示例%%``。", "![[文件.pdf]]", "",
    "![外部图片](https://example.org/image.png)"].join("\n");
  try {
    await act(async () => root.render(<AxisMarkdownEditor documentKey="note" rows={[row(1,source,null)]} onChange={vi.fn()} />));
    const locked = host.querySelector(".axis-markdown-protected")!;
    expect(locked.querySelectorAll(".axis-md-table table")).toHaveLength(2);
    expect(locked.querySelector("td strong")?.textContent).toBe("B");
    expect(locked.querySelector("td mark")?.textContent).toBe("D");
    expect(locked.querySelectorAll("td")[1].style.textAlign).toBe("right");
    const frame = locked.querySelector(".axis-md-code")!;
    expect(frame.querySelector("[aria-hidden=true]")?.getAttribute("data-numbers")).toBe("1\n2\n3\n4\n5");
    expect(frame.querySelector("pre > code.language-js")?.textContent).toBe(code);
    const range = document.createRange();
    range.selectNodeContents(frame);
    expect(range.toString()).toBe(code);
    expect(locked.querySelector("p code")?.textContent).toBe("a ` %%示例%%");
    expect(locked.getAttribute("contenteditable")).toBe("false");
    expect(locked.querySelector("img, a")).toBeNull();
    expect(locked.textContent).toContain("文件.pdf");
    expect(locked.textContent).not.toContain("internal");
  } finally { await act(async () => root.unmount()); }
});

it("retains the Chinese composition when two external row updates arrive", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const change = vi.fn<(rows: Row[]) => void>();
  const render = (other: string) => act(async () => root.render(<AxisMarkdownEditor documentKey="note" initialRowId={1}
    initialOffset={1} rows={[row(1,"**你**"),row(2,other)]} onChange={change} />));
  try {
    await render("初稿");
    const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await render("更新一");
    await render("更新二");
    (editor.querySelector("strong")!.firstChild as Text).appendData("好");
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "好" }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve,75)); });
    expect(change.mock.lastCall?.[0].map(r=>r.text)).toEqual(["**你好**","更新二"]);
    expect(editor.querySelector("strong")?.textContent).toBe("你好");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("allows native grip dragging, preserves Markdown on drop and undo, and rejects crossing a protected atom", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const change = vi.fn<(rows: Row[]) => void>();
  const rows = [row(1, "**甲** 和 [[目标|别名]]"), row(2, "乙"), row(3, "<!--界线-->", null), row(4, "丙")];
  // jsdom has no layout. Supply the document position under the grip.
  const hit = vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue({ pos: 1, inside: 0, affinity: 1 });
  try {
    await act(async () => root.render(<AxisMarkdownEditor documentKey="drag" rows={rows} onChange={change} />));
    const grip = () => host.querySelector<HTMLElement>('[data-row-id="1"] .axis-markdown-grip')!;
    const drag = (to: number) => {
      const handle = grip();
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, buttons: 1 });
      expect(handle.draggable).toBe(true);
      handle.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(false);
      handle.dispatchEvent(new Event("dragstart", { bubbles: true }));
      host.querySelector(`[data-row-id="${to}"]`)!.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    };
    drag(2);
    expect(change.mock.lastCall?.[0]).toEqual([rows[1], rows[0], rows[2], rows[3]]);
    drag(4);
    expect(change).toHaveBeenCalledTimes(1);
    host.querySelector('[role="textbox"]')!.dispatchEvent(new KeyboardEvent("keydown", {
      key: "z", keyCode: 90, ctrlKey: true, bubbles: true, cancelable: true,
    }));
    expect(change.mock.lastCall?.[0]).toEqual(rows);
    await act(async () => grip().click());
    expect(host.querySelector('[role="group"][aria-label="段落格式"]')).not.toBeNull();
  } finally {
    hit.mockRestore();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("discards every step when a later part of an edit would alter protected Markdown", () => {
  const s = state([row(1,"甲"),row(2,"原文",null)]);
  const tr = s.tr.insertText("乙",2);
  tr.delete(4,5);
  expect(s.apply(tr)).toBe(s);
});
