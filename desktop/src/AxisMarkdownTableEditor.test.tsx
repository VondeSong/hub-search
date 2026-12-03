// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AxisMarkdownEditor from "./AxisMarkdownEditor";
import { editTableGrid, parseStructuredMarkdown } from "./AxisMarkdownStructure";
import type { Row } from "./PreviewEditSync";

const source = "| **一** | 二 |\r\n| :--- | ---: |\n| 三 | 四 |";
it("keeps unrelated bytes and alignment when the table grows and shrinks", () => {
  const data = parseStructuredMarkdown(source)!;
  if (data.kind !== "table") throw Error();
  expect(editTableGrid(source, data, 1, 0, "addColumn")).toBe("| **一** |  | 二 |\r\n| :--- | --- | ---: |\n| 三 |  | 四 |");
  expect(editTableGrid(source, data, 0, 0, "addRow")).toBe("| **一** | 二 |\r\n| :--- | ---: |\n|  |  |\n| 三 | 四 |");
  expect(editTableGrid(source, data, 0, 0, "removeRow")).toBe("| 三 | 四 |\r\n| :--- | ---: |");
});

it("edits the clicked cell directly, navigates, changes dimensions and undoes in the real editor", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
  const change = vi.fn<(rows: Row[]) => void>();
  const cells = () => host.querySelector<HTMLTableElement>(".axis-md-edit-grid table")!.rows;
  const field = () => host.querySelector<HTMLInputElement>(".axis-md-edit-grid input")!;
  const btn = (label: string) => [...host.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === label || b.textContent === label)!;
  const press = (key: string, extras: KeyboardEventInit = {}) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extras }));
  });
  const text = (value: string) => act(async () => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await act(async () => root.render(<AxisMarkdownEditor rows={[{ id: 0, text: source, group: 0 }]}
      documentKey="grid" onChange={change} />));
    expect(cells()[0].cells[0].querySelector("strong")?.textContent).toBe("一");
    expect(field()).toBeNull();
    await act(async () => cells()[1].cells[1].click());
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("四");
    await text("中文");
    expect(change.mock.lastCall?.[0][0].text).toBe(source.replace("四", "中文"));
    await press("z", { ctrlKey: true });
    expect(change.mock.lastCall?.[0][0].text).toBe(source);
    await press("y", { ctrlKey: true });
    expect(field().value).toBe("中文");
    await press("ArrowUp", { isComposing: true });
    expect(field().getAttribute("aria-label")).toBe("第 2 行第 2 列");
    await press("ArrowUp");
    expect(field().value).toBe("二");
    await text("标题修改");
    await press("z", { ctrlKey: true });
    expect(field().value).toBe("二");
    expect(cells()[1].cells[1].textContent).toBe("中文");
    await press("Tab", { shiftKey: true });
    expect(field().value).toBe("**一**");
    await act(async () => btn("在表格底部添加行").click());
    expect(cells()).toHaveLength(3);
    expect(field().getAttribute("aria-label")).toBe("第 3 行第 1 列");
    await act(async () => btn("单元格操作").click());
    await act(async () => btn("在右侧插入列").click());
    expect(cells()[0].cells).toHaveLength(3);
    expect(field().getAttribute("aria-label")).toBe("第 3 行第 2 列");
    await press("Escape");
    expect(field()).toBeNull();
    expect(host.querySelector(".axis-table-more")).toBeNull();
    expect(cells()[0].cells[0].querySelector("strong")?.textContent).toBe("一");
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});
