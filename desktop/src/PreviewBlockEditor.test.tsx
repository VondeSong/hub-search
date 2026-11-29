// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import Editor from "./PreviewBlockEditor";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
const draft = {identity:"page",version:"base",rows:[
  {id:0,group:0,text:"first"}, {id:1,group:0,text:"second"}, {id:2,group:null,text:"locked"},
]};
const render = async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<Editor provider="craft" libraryId="space" documentId="document" pageId="page" onClose={()=>{}}/>));
  const click = async (name: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent === name);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  return {container, click, close: async () => {await act(async () => root.unmount());container.remove();}};
};
afterEach(() => {vi.resetAllMocks(); localStorage.clear();});

it("recovers reordered rows offline and preserves them after an uncertain Craft write", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(draft);
  const first = await render();
  await first.click("下移");
  expect(first.container.querySelector(".preview-edit-text")?.textContent).toBe("second");
  expect(first.container.querySelector("pre")?.textContent).toBe("locked");
  await first.close();
  vi.mocked(invoke).mockRejectedValue("第 2 项写入结果待核对");
  const restored = await render();
  expect(invoke).toHaveBeenCalledTimes(1);
  await restored.click("提交修改");
  expect(restored.container.querySelector("[role=status]")?.textContent).toContain("待核对");
  expect(invoke).toHaveBeenLastCalledWith("commit_craft_preview_blocks",expect.objectContaining({
    version:"base", pageId:"page", rows:[draft.rows[1],draft.rows[0],draft.rows[2]],
  }));
  await restored.close();
  const reopened = await render();
  expect(reopened.container.querySelector(".preview-edit-text")?.textContent).toBe("second");
  expect(invoke).toHaveBeenCalledTimes(2);
  await reopened.close();
});

it("keeps undo and commit inactive during composition", async () => {
  vi.mocked(invoke).mockResolvedValue(draft);
  const view = await render();
  await view.click("下移");
  const region = view.container.querySelector("section")!;
  await act(async () => region.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})));
  await view.click("提交修改");
  await act(async () => region.dispatchEvent(new KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true})));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector(".preview-edit-text")?.textContent).toBe("second");
  await act(async () => region.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
  await act(async () => region.dispatchEvent(new KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true})));
  expect(view.container.querySelector(".preview-edit-text")?.textContent).toBe("first");
  await view.close();
});
