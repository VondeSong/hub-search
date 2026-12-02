// @vitest-environment jsdom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect, it, vi} from "vitest";
import {InsightDiscovery} from "./InsightDiscovery";
import {flushUserProfileStorage, initializeUserProfileStorage, type UserProfileChange} from "./UserProfileStorage";
import type {useInsights} from "./useInsights";

const {invoke} = vi.hoisted(() => ({invoke: vi.fn()}));
vi.mock("@tauri-apps/api/core", () => ({invoke}));
vi.mock("@tauri-apps/api/event", () => ({listen: async () => () => {}}));

it("saves a manually chosen library and individual readings and prepares only the retained IDs", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true});
  vi.stubGlobal("__TAURI_INTERNALS__", {invoke});
  const key = "hub.insights.search-scope.v1";
  const stored = new Map<string, string>();
  const choices = [
    {key: "bus", post: {text: "周六公交改道"}},
    {key: "market", post: {text: "周六菜市时间"}},
    {key: "library", post: {text: "周六图书馆开放"}},
  ];
  invoke.mockImplementation(async (command, payload) => {
    switch (command) {
      case "load_user_profile":
        return {contextId: "my-library", initialized: true, values: Object.fromEntries(stored)};
      case "save_user_profile_changes":
        expect(payload.contextId).toBe("my-library");
        for (const {key, value} of payload.changes as UserProfileChange[]) {
          if (value === null) stored.delete(key);
          else stored.set(key, value);
        }
        return;
      case "list_libraries": return [{id: "weekend", name: "周末计划", provider: "obsidian"}];
      case "list_collection_items": return {items: choices};
      case "agent_investigation":
        // Stop at the real native prepare boundary, before a model run.
        if (payload.args.action === "insightDiscoveryPrepare") throw Error("预备调用已记录");
        break;
    }
    throw Error("Unexpected command " + command);
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const data = {items: [], more: null, unresolved: null} as unknown as ReturnType<typeof useInsights>;
  const mount = (id: number) => act(async () => root.render(
    <InsightDiscovery key={id} data={data} intent={{question: "周六出门要注意什么？"}} onOpenWork={() => {}} onView={() => {}}/>,
  ));
  const button = (text: string) => {
    const match = [...host.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
    expect(match, text).toBeDefined();
    return match!;
  };
  async function openScope() {
    const summary = [...host.querySelectorAll("summary")].find(item => item.textContent?.startsWith("洞察可以查哪里"));
    await act(async () => {summary!.click(); await new Promise(resolve => setTimeout(resolve, 0));});
    const reading = [...host.querySelectorAll("summary")].find(item => item.textContent?.startsWith("允许查阅的阅读条目"));
    await act(async () => reading!.click());
  }
  try {
    await initializeUserProfileStorage();
    await mount(1);
    await openScope();
    const library = () => host.querySelector<HTMLInputElement>('input[aria-label="允许查找 周末计划"]')!;
    await act(async () => library().click());
    const query = host.querySelector<HTMLInputElement>('input[aria-label="查找阅读条目"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(query, " 周六 ");
      query.dispatchEvent(new Event("input", {bubbles: true}));
    });
    await act(async () => button("查找阅读条目").click());
    expect(invoke).toHaveBeenCalledWith("list_collection_items", {query: "周六", unreadOnly: false, offset: 0});
    await act(async () => button("周六公交改道").click());
    await act(async () => button("周六菜市时间").click());
    expect(button("周六公交改道").disabled).toBe(true);
    const market = [...host.querySelectorAll("p")].find(row => row.textContent?.includes("周六菜市时间"));
    await act(async () => market!.querySelector("button")!.click());
    await flushUserProfileStorage();
    expect(JSON.parse(stored.get(key)!)).toEqual({
      libraries: [{id: "weekend", name: "周末计划"}], readings: [{id: "bus", name: "周六公交改道"}],
    });
    expect(localStorage.getItem(key)).toBeNull();
    await mount(2);
    await openScope();
    expect(library().checked).toBe(true);
    expect(host.textContent).toContain("周六公交改道");
    expect(host.textContent).not.toContain("周六菜市时间");
    expect(host.textContent).not.toContain("周六图书馆开放");
    await act(async () => button("提问").click());
    expect(invoke).toHaveBeenCalledWith("agent_investigation", {args: expect.objectContaining({
      action: "insightDiscoveryPrepare", notes: [], searchScope: {libraryIds: ["weekend"], readingItemKeys: ["bus"]},
    })});
  } finally {
    await act(async () => root.unmount());
    await flushUserProfileStorage();
    host.remove();
    vi.unstubAllGlobals();
  }
});
