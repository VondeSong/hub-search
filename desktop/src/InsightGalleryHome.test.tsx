// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InsightGalleryHome } from "./InsightGalleryHome";
import { defaultFields, deleteLensCopy, lensFields, saveFeatured, saveLens, useGalleryPreferences } from "./InsightGalleryPreferences";
import { userProfileStorage } from "./UserProfileStorage";

const onAsk = vi.fn(), onFinding = vi.fn(), onLens = vi.fn();
let root: Root, host: HTMLDivElement, prefs: ReturnType<typeof useGalleryPreferences>;
function Harness() {
  prefs = useGalleryPreferences();
  return <InsightGalleryHome findings={[{ id: "finding", title: "最近的发现条目" }]}
    onAsk={onAsk} onFinding={onFinding} onLens={onLens}/>;
}
async function render() { await act(async () => root.render(<Harness/>)); }
async function remount() {
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
}
const galleryNames = () => Array.from(host.querySelectorAll(".gallery-card-open strong"), el => el.textContent);
async function click(selector: string) {
  const button = host.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).toBeTruthy();
  await act(async () => button!.click());
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear(); vi.clearAllMocks();
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host); await render();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("opens a configured lens with its own wording and optional skills while direct questions and findings remain independent", async () => {
  expect(prefs.all).toHaveLength(14);
  expect(galleryNames()).toHaveLength(6);
  const lens = prefs.all.find(lens => lens.id === "weekly-review")!;
  const fields = { ...lensFields(lens), name: "回看本周", prompt: "这周哪件事值得再想想？", recommendedSkills: ["shared"] };
  await act(async () => { saveLens(lens, fields, false); });
  await remount();
  await click("article:has([aria-label='管理「回看本周」']) .gallery-card-open");
  expect(onLens).toHaveBeenCalledWith(expect.objectContaining({ ...fields, id: lens.id }), host.querySelector("article:has([aria-label='管理「回看本周」']) .gallery-card-open"));
  expect(onAsk).not.toHaveBeenCalled();
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "随便聊聊");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(".gallery-send");
  expect(onAsk.mock.calls).toEqual([["随便聊聊", input]]);
  await click(".gallery-capsule");
  expect(onFinding.mock.calls).toEqual([["finding", host.querySelector(".gallery-capsule")]]);
});

it("persists ordered and empty featured sets, independent copies, and a move between categories", async () => {
  const [first, second] = prefs.all;
  let copyId = "";
  await act(async () => { copyId = saveLens(first, { ...lensFields(first), name: "我的回顾", recommendedSkills: [] }, true, true); });
  await act(async () => { saveFeatured(prefs.featured, [copyId, second.id]); });
  await remount();
  expect(galleryNames()).toEqual(["我的回顾", second.name]);
  const copy = prefs.all.find(item => item.id === copyId)!;
  await act(async () => { saveLens(copy, { ...lensFields(copy), category: "decision" }, false, false); });
  expect(galleryNames()).toEqual([second.name]);
  await click("[role='tab'][id$='-decision']");
  expect(galleryNames()).toContain("我的回顾");
  expect(prefs.all[0]).toMatchObject({ name: first.name, category: "review" });
  await act(async () => { saveFeatured(prefs.featured, []); });
  await remount();
  expect(galleryNames()).toEqual([]);
  expect(host.querySelector(".gallery-empty")?.textContent).toContain("去挑几个精选");
  expect(onAsk).not.toHaveBeenCalled(); expect(onLens).not.toHaveBeenCalled();
  await act(async () => { deleteLensCopy(prefs.all.find(item => item.id === copyId)!); });
  expect(prefs.all).toHaveLength(14);
});

it("restores factory wording independently of featured membership and rejects stale saves without discarding a newer edit", async () => {
  const original = prefs.all[1], fields = lensFields(original), initial = [...prefs.featured];
  await act(async () => { saveLens(original, { ...fields, prompt: "新问题", recommendedSkills: [] }, false, false); });
  expect(() => saveLens(original, fields, false)).toThrow("重新打开");
  expect(() => saveFeatured(initial, [])).toThrow("重新打开");
  await act(async () => { saveLens(prefs.all[1], defaultFields(original.baseId), false); });
  expect(lensFields(prefs.all[1])).toEqual(fields);
  expect(prefs.featured).not.toContain(original.id);
  expect(() => saveLens(prefs.all[1], { ...fields, prompt: "问".repeat(2001) }, false)).toThrow("2000");
  await act(async () => { saveFeatured(prefs.featured, initial); });
  expect(localStorage.length).toBe(0);
});

it("lets the user preview or unfeature a card from its keyboard menu without starting a conversation", async () => {
  const selector = "[aria-label='管理「最近有什么变化」']";
  await click(selector);
  const menu = host.querySelector<HTMLElement>("[role='menu']")!;
  expect(document.activeElement?.textContent).toBe("看看会怎么问");
  await act(async () => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  expect(document.activeElement?.textContent).toBe("编辑视角");
  await act(async () => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(document.activeElement).toBe(host.querySelector(selector));
  await click(selector); await click("[role='menuitem']");
  expect(host.querySelector(".gallery-lens-preview")?.textContent).toContain(prefs.all[0].prompt);
  await click(selector);
  const remove = Array.from(host.querySelectorAll<HTMLButtonElement>("[role='menuitem']")).find(el => el.textContent === "移出首页精选")!;
  await act(async () => remove.click());
  expect(galleryNames()).toHaveLength(5);
  expect(onLens).not.toHaveBeenCalled();
});

it("reads the built-in catalog and preserves unreadable settings until they can be recovered", async () => {
  const key = "hub.insights.gallery.preferences.v1";
  await act(async () => userProfileStorage.setItem(key, "{broken"));
  expect(galleryNames()).toHaveLength(6); expect(prefs.error).toContain("暂时无法读取");
  expect(() => saveFeatured(prefs.featured, [])).toThrow();
  expect(localStorage.getItem(key)).toBe("{broken");
});

it("restores the selected category and lens after remount, falling back to the question for a removed lens", async () => {
  for (const key of ["lens:sat-vs-sun","lens:removed"]) {
    const returned = vi.fn();
    await act(async () => root.render(<InsightGalleryHome findings={[]} onAsk={onAsk} onFinding={onFinding} onLens={onLens}
      returnTarget={{key,category:"decision"}} onReturned={returned}/>));
    await vi.waitFor(() => expect(returned).toHaveBeenCalled());
    expect((document.activeElement as HTMLElement).dataset.galleryKey).toBe(key === "lens:removed" ? "input" : key);
  }
});
