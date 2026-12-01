// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { archiveAction } from "./ActionJournal";
import { groupsFor, emptyMeta, identity, write, read, type ActionMeta } from "./ActionState";
import {
  detectMeasurementConflicts,
  extractClues,
  generate,
  matchExisting,
  parseWaitFromText,
  queryMaterials,
  type Material,
} from "./ActionEvidence";
import { runtimeCapabilities } from "./RuntimePlatform";
import { ActionHarvester } from "./ActionHarvester";
import { ActionDetail } from "./ActionDetail";
import { ActionEodReview, ActionTodayPlan } from "./ActionTodayPlan";
import { Materials, assembleMaterials } from "./ActionMaterials";
import type { SearchResult } from "./SearchTypes";
import { ActionTopic } from "./ActionTopic";
import { TaskWorkspace } from "./ActionWorkspace";
import type { LibrarySummary } from "./SearchTypes";
import type { UnifiedTask } from "./TaskWorkspacePresentation";
import type { QuickJournalItem } from "./JournalRecords";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./QuickJournal", () => ({ QuickJournalCard: () => null }));
const profile = vi.hoisted(() => new Map<string, string>());
const flush = vi.hoisted(() => vi.fn(async () => {}));
const dashboard = vi.hoisted(() => ({ tasks: [] as UnifiedTask[], loading: false, ready: true }));
vi.mock("./UnifiedTaskData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./UnifiedTaskData")>()),
  useUnifiedTasks: () => ({
    dashboard: { tasks: dashboard.tasks },
    loading: dashboard.loading,
    ready: dashboard.ready,
    refresh: async () => {},
    taskBusyIds: new Set(),
    taskStatusTargets: new Map(),
  }),
}));
vi.mock("./UserProfileStorage", () => ({
  userProfileStorage: {
    getItem: (k: string) => profile.get(k) ?? null,
    setItem: (k: string, v: string) => profile.set(k, v),
    flush: async () => {},
  },
  userProfileKeys: (prefix: string) => [...profile.keys()].filter((k) => k.startsWith(prefix)),
  flushUserProfileStorage: flush,
}));
let root: Root;
let host: HTMLDivElement;
const defaultSuiteSnapshot = {
  settings: { provider: "codex" as const, model: "gpt-5.3-codex", reasoningEffort: "medium", fast: false, maxConcurrent: 2 },
  jobs: [],
  revision: 1,
};
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(node: ReactNode) {
  await act(async () => root.render(node));
}
const button = (label: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(label))!;
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
};
const day = "2026-11-25";
const t = {
  id: "hub",
  provider: "dida365",
  libraryId: "lib",
  libraryName: "工作",
  documentId: "a",
  sourceId: "a",
  documentTitle: "T29",
  collectionId: "project",
  title: "验证管夹改为 120mm 后的安装间距",
  status: "open",
  completed: false,
  isProject: false,
  tags: [],
  sourceRefs: [],
  isAllDay: true,
  contentRevision: "rev",
  syncState: "unlinked",
} as unknown as UnifiedTask;
const journal: QuickJournalItem = {
  libraryId: "notes",
  applied: false,
  uploaded: false,
  path: "",
  namespace: "",
  record: { version: 1, id: "record", date: day, text: "待确认：管夹改为 120mm 后的安装间距", attachments: [] },
  body: "待确认：管夹改为 120mm 后的安装间距",
};
const wait = { id: "one", who: "结构组", what: "支架数模", review: day, blocking: true };
const parallel = { id: "two", who: "供应商", what: "耐温报告", review: "2026-11-28", blocking: false };
beforeEach(() => {
  profile.clear();
  flush.mockReset();
  flush.mockResolvedValue(undefined);
  dashboard.tasks = [];
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "list_quick_journal") return { items: [], error: "" };
    if (command === "get_quick_journal_settings") return { settings: { libraryId: "notes" } };
    return [];
  });
});

const dida = { id: "lib", name: "滴答清单", provider: "dida365" } as LibrarySummary;
const workbenchAction = (params: unknown) => (params as { args?: { action?: string } } | undefined)?.args?.action;

describe("行动工作台", () => {
  it("手机采纳后先显示确认清单和回执，点击后打开回读的任务", async () => {
    const previousMobile = runtimeCapabilities.mobile;
    runtimeCapabilities.mobile = true;
    try {
      const selected = vi.fn();
      const created = {...t, id: "receipt-target", sourceId: "receipt-target", collectionName: "工作清单"};
      vi.mocked(invoke).mockImplementation(async (_, params) =>
        workbenchAction(params) === "createTask" ? {state: "confirmed", task: created} : []);
      await render(<ActionHarvester tasks={[]} journals={[journal]} scope={null} libraries={[dida]} day={day}
        onUpdate={async () => {}} onRefresh={async () => {}} onSelect={selected} revision={0}/>);
      await click(button("行动捕手"));
      await click(host.querySelector<HTMLButtonElement>(".bw-clue-row")!);
      await click(button("＋ 采纳到待办"));
      await click(button("确认采纳到待办"));
      const receipt = host.querySelector('[aria-label="处理回执"]');
      expect(receipt?.textContent).toContain(created.collectionName);
      expect(selected).not.toHaveBeenCalled();
      await click(button("打开对应任务"));
      expect(selected).toHaveBeenCalledWith(created);
    } finally {
      runtimeCapabilities.mobile = previousMobile;
    }
  });

  it("周五记录的下周一回看是三天后，未写日期保留空白", () => {
    expect(parseWaitFromText("下周一回看报价", "2026-11-27").review).toBe("2026-11-30");
    expect(parseWaitFromText("本周五回看报价", "2026-11-27").review).toBe("2026-11-27");
    expect(parseWaitFromText("等供应商补报告", "2026-11-27").review).toBe("");
  });
  it("切换到单库后快速新建只写当前库", async () => {
    const libraries = [dida, { ...dida, id: "second", name: "第二库" }];
    const writes: string[] = [];
    vi.mocked(invoke).mockImplementation(async (cmd, params) => {
      if (workbenchAction(params) === "createTask") {
        writes.push((params as { args: { libraryId: string } }).args.libraryId);
        return { state: "confirmed", task: { ...t, libraryId: "second" } };
      }
      if (cmd === "list_quick_journal") return { items: [] };
      return [];
    });
    await render(<TaskWorkspace libraries={libraries} desktopSidebarVisible />);
    const select = host.querySelector<HTMLSelectElement>('[aria-label="新建目标资料库"]')!;
    await act(async () => { select.value = dida.id; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await render(<TaskWorkspace libraries={libraries} selectedLibraryIds={["second"]} desktopSidebarVisible />);
    const input = host.querySelector<HTMLInputElement>('[aria-label="新建行动"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "核对试装");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(writes).toEqual(["second"]);
  });
  it("滴答已建而本地计划未保存时，保留原请求并使用同一个回执恢复", async () => {
    const ids: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, params) => {
      if (command === "list_quick_journal") return { items: [], error: "" };
      if (command === "get_quick_journal_settings") return { settings: { libraryId: "notes" } };
      if (workbenchAction(params) === "createTask") {
        ids.push((params as { args: { requestId: string } }).args.requestId);
        dashboard.tasks = [t];
        if (ids.length === 1) flush.mockRejectedValueOnce(new Error("本地保存失败"));
        return { state: "confirmed", task: t };
      }
      return [];
    });
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="新建行动"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, t.title);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(host.textContent).toContain("本地保存失败");
    expect(Object.keys(read("quick.requests", {}))).toHaveLength(1);
    await click(button("核对原请求"));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(read("quick.requests", {})).toEqual({});
    expect(host.querySelector('section[aria-label="今日计划（额外自选）"]')?.textContent).toContain(t.title);
  });

  it("今日计划满五项时不再排入，快捷输入仍可采纳到待办", async () => {
    dashboard.tasks = Array.from({ length: 6 }, (_, i) => ({
      ...t,
      id: "hub-" + i,
      sourceId: "source-" + i,
      title: "工程检查 " + i,
    }));
    const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
    for (const task of dashboard.tasks.slice(0, 5)) {
      await write("task." + identity(task), { ...emptyMeta(), day: today });
    }
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    expect(host.textContent).toContain("计划 5/5");
    expect(button("AI 安排今天").disabled).toBe(true);
    expect(host.querySelector('input[aria-label="新建行动"]')?.getAttribute("placeholder")).toBe(
      "随手记一条行动，回车同步滴答…",
    );
  });

  it("同一行动只进一组；按到期、今日计划、未来等待的顺序展示", () => {
    const m = { ...emptyMeta(), day, waits: [wait, parallel] };
    const a = { ...t, dueAt: day },
      b = { ...t, id: "b", sourceId: "b" },
      c = { ...t, id: "c", sourceId: "c" };
    const g = groupsFor(
      [a, b, c],
      (task) => (task === a ? m : task === b ? { ...m, waits: [parallel] } : { ...m, day: "", waits: [parallel] }),
      day,
    );
    expect(g.due).toEqual([a]);
    expect(g.plan).toEqual([b]);
    expect(g.waiting).toEqual([c]);
  });
  it("已完成和已放弃的任务不会因旧催办重返今日", () => {
    const m = { ...emptyMeta(), day, waits: [wait] };
    const done = { ...t, completed: true, status: "completed" as const },
      abandoned = { ...t, status: "abandoned" as const };
    const g = groupsFor([done, abandoned], () => m, day);
    expect(g.done).toEqual([done]);
    expect(g.due).toEqual([]);
  });
  it("不必在日志里打 TODO 就能捕捉口语里的后续承诺", () => {
    const implicit = "VX74 防水接头耐温偏低，周一得找结构组复核报告";
    const text =
      "待确认：验证 VX74 水密探头安装间距。\n" +
      implicit +
      "。规范不得确认缺失信息。明天要问结构组验收时间。周五得催供应商。";
    const clues = extractClues([{ id: "sample", title: "试装", text }]).map((clue) => clue.material.text);
    expect(clues).toEqual([
      "待确认：验证 VX74 水密探头安装间距",
      implicit,
      "明天要问结构组验收时间",
      "周五得催供应商",
    ]);
  });
  it("专题按每项行动检索，不遗漏靠后的任务，也不叠加不同标题的泛词", () => {
    const late = { ...journal, body: "记录 VX74 水密探头的实测间距" };
    const irrelevant = { ...journal, record: { ...journal.record, id: "other" }, body: "外观报告填写规则" };
    const subjects = [
      "BEV",
      "左门检查外观",
      "核对试验报告",
      "电池接线",
      "更新管路",
      "检查支架",
      "验收 VX74 水密探头",
    ];
    expect(assembleMaterials(subjects, [irrelevant, late], [], [], day).recent.map((item) => item.text)).toEqual([
      late.body,
    ]);
  });
  it("检索靠后行动的独有型号，其他检索失败时保留已取得的结果", async () => {
    const late = {
      id: "late-spec",
      documentId: "late",
      provider: "craft",
      libraryId: "lib",
      spaceId: "lib",
      title: "VX74 水密探头规范",
      snippet: "实测水密探头",
      contentType: "document",
    };
    vi.mocked(invoke).mockImplementation(async (_, params) => {
      const query = (params as { query: string }).query;
      if (query === "bev") throw Error("本地检索暂不可用");
      return query === "vx74" ? [late] : [];
    });
    const tasks = Array.from({ length: 27 }, (_, index) => "QA" + index + " 安装复核");
    tasks.push("VX74 水密探头");
    expect((await queryMaterials("BEV", null, tasks)).items.map((material) => material.title)).toEqual([
      late.title,
    ]);
  });
  it("同一日志已关联的不同摘录分别保留，不额外显示自动召回的重复卡片", () => {
    const original = { id: JSON.stringify(["journal", journal.libraryId, journal.record.id]), text: journal.body };
    const excerpts = ["待确认：验证 VX74 间距", "周一得找结构组提供耐温报告"].map((text, index) => ({
      id: "quote-" + index,
      originId: original.id,
      journalId: journal.record.id,
      title: "试装",
      text,
      date: day,
    }));
    const result = assembleMaterials("VX74", [{ ...journal, body: "VX74 试装" }], [], excerpts, day);
    expect(result.recent.map((material) => material.text)).toEqual(excerpts.map((quote) => quote.text));
  });
  it("原段落稳定去重，具体尺寸可匹配不同措辞的滴答任务", () => {
    const source = { id: "src", title: "试装", text: journal.body + "。\n- [x] 完成试装。" };
    const clues = extractClues([source, source]);
    expect(clues).toHaveLength(1);
    expect(matchExisting(clues[0], [t])).toEqual([t]);
  });
  it("同型号但交付对象不同的线索不推荐关联到同一任务", () => {
    const [clue] = extractClues([{ id: "log", title: "现场", text: "VX74 售后工位，周二得复核绝缘夹具" }]);
    const differentTask = { ...t, title: "VX74 防水接头耐温偏低，周一得找结构组复核报告" };
    expect(matchExisting(clue, [differentTask])).toEqual([]);
    const [sameWeekday] = extractClues([{ id: "log2", title: "现场", text: "VX74 售后工位，周一得复核绝缘夹具" }]);
    expect(matchExisting(sameWeekday, [differentTask])).toEqual([]);
    const [sameVerb] = extractClues([{ id: "log3", title: "现场", text: "待确认：VX74 绝缘夹具需要明天提供" }]);
    const differentDeliverable = { ...t, title: "VX74 耐温报告需要明天提供" };
    expect(matchExisting(sameVerb, [differentDeliverable])).toEqual([]);
  });
  it("拒绝虚构引用，对原话未包含的数值标记待核实", async () => {
    const sources: Material[] = [{ id: "rec", title: "录音", text: "基本满足要求" }];
    vi.mocked(invoke).mockResolvedValue({
      items: [
        { source: "1", text: "实测 210mm", quote: "基本满足要求" },
        { source: "1", text: "其他结论", quote: "没有说过" },
      ],
    });
    expect(await generate("draft", sources)).toEqual([
      { source: "rec", text: "实测 210mm", quote: "基本满足要求", verify: true },
    ]);
  });
  it("工程尺寸单位发生变化时标记待核实", async () => {
    const sources: Material[] = [
      { id: "record", title: "实测", text: "实测间距为 120 mm，温度为 30 °C，低温上限 ≤ −30 ℃" },
    ];
    vi.mocked(invoke).mockResolvedValue({
      items: [
        { source: "1", text: "间距为 120cm", quote: "实测间距为 120 mm" },
        { source: "1", text: "间距为 120mm", quote: "实测间距为 120 mm" },
        { source: "1", text: "间距为 120 ㎝", quote: "实测间距为 120 mm" },
        { source: "1", text: "温度为 −30 ℃", quote: "温度为 30 °C" },
        { source: "1", text: "温度为 30 ℃", quote: "温度为 30 °C" },
        { source: "1", text: "间距须 ≤ 120mm", quote: "实测间距为 120 mm" },
        { source: "1", text: "≥ −30 ℃", quote: "低温上限 ≤ −30 ℃" },
        { source: "1", text: "−30 ℃", quote: "低温上限 ≤ −30 ℃" },
        { source: "1", text: "<= -30 °C", quote: "低温上限 ≤ −30 ℃" },
      ],
    });
    expect((await generate("draft", sources)).map((item) => item.verify)).toEqual([
      true,
      false,
      true,
      true,
      false,
      true,
      true,
      true,
      false,
    ]);
  });
  it("备料排除只共享泛词的日志，保留同型号现场记录与早期规范", () => {
    const docs = [
      { id: "bios", title: "BIOS 更新", text: "整理开发流程经验", date: day },
      { id: "field", title: "T29 尾盖检查", text: "T29 现场", date: day },
      { id: "spec", title: "T29 尾盖设计标准", text: "T29 线束", date: "2024-01-01" },
    ];
    const pack = assembleMaterials("T29 加速度传感器尾盖供应商开发流程沉淀", [], docs, [], day);
    expect(pack.recent.map((m) => m.id)).toEqual(["field"]);
    expect(pack.long.map((m) => m.id)).toEqual(["spec"]);
  });
  it("默认收合线索，关联已有任务先预览再追加来源，不创建任务或改变排期，并分开回执", async () => {
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      const action = workbenchAction(params);
      if (action === "prepareNote") {
        return { state: "prepared", id: "receipt", before: "原任务备注", after: "原任务备注\n\n---\nHub 建议\n120mm" };
      }
      if (action === "submitNote") return { state: "confirmed", id: "receipt", before: "原任务备注", after: "原任务备注\n\n---\nHub 建议\n120mm" };
      return [];
    });
    let meta = emptyMeta();
    await render(
      <ActionHarvester
        tasks={[t]}
        journals={[journal]}
        scope={null}
        libraries={[]}
        day={day}
        onUpdate={async (_, f) => {
          meta = f(meta);
        }}
        onRefresh={async () => {}}
        onSelect={() => {}}
        revision={0}
      />,
    );
    const toggle = button("行动捕手 · 1 条");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    await click(button("关联并补充至已有任务"));
    // Preview must open BEFORE submitNote or local mutation
    expect(host.querySelector('[aria-label="滴答远端追加预览"]')).not.toBeNull();
    expect(meta.links.length).toBe(0);
    expect(vi.mocked(invoke).mock.calls.map((call) => (call[1] as any)?.args?.action)).not.toContain("submitNote");

    await click(button("确认追加到滴答"));
    expect(meta.links.length).toBe(1);
    expect(meta.note).toContain("120mm");
    expect(meta.day).toBeUndefined();
    expect(vi.mocked(invoke).mock.calls.map((call) => (call[1] as any)?.args?.action)).not.toContain("createTask");
    const splitReceipt = host.querySelector('[aria-label="行动捕手分开回执"]');
    expect(splitReceipt?.textContent).toContain("本地回执");
    expect(splitReceipt?.textContent).toContain("滴答远端回执");
  });
  it("线索只展示来源标签，点开后才挂载日志照片预览", async () => {
    const item = {
      ...journal,
      record: {
        ...journal.record,
        attachments: [{ hash: "photo", name: "照片.jpg", size: 24, image: true }],
      },
    };
    const material: Material = {
      id: "quote",
      originId: JSON.stringify(["journal", item.libraryId, item.record.id]),
      journalId: item.record.id,
      title: "现场日志",
      text: item.body,
    };
    await render(<Materials items={[material]} journals={[item]} appearance="clue" />);
    const source = button("现场日志");
    expect(source.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".aw-media-strip")).toBeNull();
    await click(source);
    expect(source.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".aw-media-strip")).not.toBeNull();
    await click(source);
    expect(host.querySelector(".aw-media-strip")).toBeNull();
  });
  it("跨清单同名任务要求明确选择，选项标明清单", async () => {
    const sameTitle = {
      ...t,
      id: "same-id",
      sourceId: "same-source",
      collectionId: "second",
      collectionName: "第二清单",
    };
    await render(
      <ActionHarvester
        tasks={[t, sameTitle]}
        journals={[journal]}
        scope={null}
        libraries={[dida]}
        day={day}
        onUpdate={async () => {}}
        onRefresh={async () => {}}
        onSelect={() => {}}
        revision={0}
      />,
    );
    await click(button("行动捕手"));
    expect(button("关联并补充至已有任务")).toBeUndefined();
    expect(host.querySelector('select[aria-label="关联已有任务"]')).toBeNull();
    await click(button("发现 2 项相似任务"));
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="关联已有任务"]')!;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "选择已有任务",
      t.title + " · T29 · 工作",
      t.title + " · 第二清单 · 工作",
    ]);
    await act(async () => {
      select.value = identity(sameTitle);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(button("关联并补充至已有任务")).toBeDefined();
  });
  it("从跨库笔记保留复选框和行边界，只有未完成原句进入候选", async () => {
    vi.mocked(invoke).mockResolvedValue([
      {
        id: "block",
        spaceId: "craft",
        provider: "craft",
        title: "试装笔记",
        snippet: "- [ ] 将图纸交给结构组\n- [x] 提交扭矩表",
      },
    ]);
    await render(
      <ActionHarvester
        tasks={[]}
        journals={[]}
        scope={null}
        libraries={[dida]}
        day={day}
        onUpdate={async () => {}}
        onRefresh={async () => {}}
        onSelect={() => {}}
        revision={0}
      />,
    );
    expect(button("行动捕手 · 1 条")).toBeDefined();
    await click(button("行动捕手"));
    const title = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="候选行动标题"]');
    expect(title?.value).toBe("将图纸交给结构组");
    expect(host.textContent).toContain("- [ ] 将图纸交给结构组");
    expect(host.textContent).not.toContain("提交扭矩表");
  });
  it("临时状态无法确认时用原请求恢复排期，不重复采纳", async () => {
    const ids: string[] = [];
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      if (workbenchAction(params) === "createTask") {
        ids.push((params as { args: { requestId: string } }).args.requestId);
        return ids.length === 1 ? { state: "unknown" } : { state: "confirmed", task: t };
      }
      return [];
    });
    let meta = emptyMeta();
    await render(
      <ActionHarvester
        tasks={[]}
        journals={[journal]}
        scope={null}
        libraries={[dida]}
        day={day}
        onUpdate={async (_, update) => {
          meta = update(meta);
        }}
        onRefresh={async () => {}}
        onSelect={() => {}}
        revision={0}
      />,
    );
    await click(button("行动捕手"));
    await click(button("采纳并排入今天"));
    await click(button("确认采纳并排入今天"));
    expect(button("采纳并排入今天")).toBeUndefined();
    expect(button("关联并补充至已有任务")).toBeUndefined();
    await click(button("核对采纳回执"));
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect(meta.day).toBe(day);
    expect(meta.links).toHaveLength(1);
  });
  it("已知远端任务 ID 的核对抛错后，仍只允许采用同一个来源", async () => {
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      if (workbenchAction(params) === "createTask") return { state: "unknown", sourceId: "new" };
      return [];
    });
    const props = {
      journals: [journal],
      scope: null,
      libraries: [dida],
      day,
      onUpdate: async () => {},
      onRefresh: async () => {},
      onSelect: () => {},
      revision: 0,
    };
    await render(<ActionHarvester {...props} tasks={[]} />);
    await click(button("行动捕手"));
    await click(button("＋ 采纳到待办"));
    await click(button("确认采纳到待办"));
    const matchingTitle = extractClues([{ id: "j", title: "日志", text: journal.body }])[0].title;
    await render(
      <ActionHarvester
        {...props}
        tasks={[
          { ...t, title: matchingTitle, sourceId: "old" },
          { ...t, id: "new-id", title: matchingTitle, sourceId: "new" },
        ]}
      />,
    );
    vi.mocked(invoke).mockRejectedValueOnce(new Error("网络中断"));
    await click(button("核对采纳回执"));
    const adopt = [...host.querySelectorAll("button")].filter((b) => b.textContent?.includes("采用已同步的任务"));
    expect(adopt).toHaveLength(1);
    expect(adopt[0].textContent).toMatch(/new$/);
  });
  it("临近编号不会误入备料，近期固定现场保留在近期分组", () => {
    const recent = { id: "field", title: "现场记录", text: "T29 120mm", date: day, journalId: "record" };
    const wrong = { id: "wrong", title: "其他图纸", text: "T290 1120mm", date: day };
    const old = { id: "old", title: "旧日志", text: "原文", date: "2024-02-01", journalId: "old-record" };
    const pack = assembleMaterials("T29 核对 120mm 安装间距", [], [wrong], [recent, old], day);
    expect(pack.recent).toEqual([recent]);
    expect(pack.long).toEqual([]);
    expect(pack.related).toEqual([old]);
  });

  it("PDF 引用读取指定原页，绕过通用文档打开入口", async () => {
    const result = { id: "attachment-p5", title: "图纸", pageNumber: 5, contentType: "pdf_page" } as SearchResult;
    const open = vi.fn();
    vi.mocked(invoke).mockResolvedValue({ pageNumber: 5, text: "原页文字" });
    await render(
      <Materials items={[{ id: "m", title: "现场图纸", text: "摘要", result }]} journals={[]} onOpen={open} />,
    );
    await click(button("打开来源 · 第 5 页"));
    expect(invoke).toHaveBeenCalledWith("local_pdf_page_preview", { resultId: result.id, pageNumber: 5 });
    expect(host.textContent).toContain("原页文字");
    expect(open).not.toHaveBeenCalled();
  });
  it("同一日相同进展重复记入使用同一个回执 ID，显示同步警告", async () => {
    const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>("node:crypto");
    vi.stubGlobal("crypto", webcrypto);
    const ids: string[] = [];
    vi.mocked(invoke).mockImplementation(((_command: string, params: { record: { id: string } }) => {
      ids.push(params.record.id);
      return Promise.resolve({ id: params.record.id, warning: "同步等待网络" });
    }) as typeof invoke);
    expect(await archiveAction("task-1", "已核对现场照片", day)).toContain("同步等待网络");
    await archiveAction("task-1", "已核对现场照片", day);
    await archiveAction("task-1", "已收到结构回复", day);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[1]).not.toBe(ids[2]);
  });
  it("只有并行等待的任务仍显示在专题下一步行动", async () => {
    dashboard.tasks = [t];
    await write("task." + identity(t), { ...emptyMeta(), waits: [{ ...wait, resolved: day }, parallel] });
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await click(button("T29"));
    expect(host.querySelector('section[aria-label="下一步行动"]')?.textContent).toContain(t.title);
    expect(host.querySelector('section[aria-label="当前外部阻塞"]')?.textContent).not.toContain(t.title);
    expect(host.textContent).toContain("当前无阻塞项，仍有 1 项并行等回复");
  });
  it("旧催办草稿在对应等待未明时不能追加，标记收到时撤下", async () => {
    let meta: ActionMeta = {
      ...emptyMeta(),
      waits: [wait, parallel],
      draft: { mode: "followup", claims: [{ source: "w", text: "请回复", quote: "支架数模" }], sources: [] },
    };
    await render(
      <ActionDetail
        {...{ task: t, meta, journals: [], scope: null, day, onClose: () => {} }}
        update={async (fn) => {
          meta = fn(meta);
        }}
      />,
    );
    expect(button("复制草稿").disabled).toBe(true);
    await click(button("标记已收到"));
    expect(meta.draft).toBeUndefined();
    expect(meta.waits[1].resolved).toBeUndefined();
  });
  it("两个交付独立收件，专题的阻塞与并行数立即变化", async () => {
    let meta: ActionMeta = { ...emptyMeta(), waits: [wait, parallel] };
    const props = {
      task: t,
      meta,
      update: async (f: (m: ActionMeta) => ActionMeta) => {
        meta = f(meta);
      },
      journals: [],
      scope: null,
      day,
      onClose: () => {},
    };
    await render(<ActionDetail {...props} />);
    await click(button("标记已收到"));
    expect(meta.waits[0].resolved).toBeTruthy();
    expect(meta.waits[1].resolved).toBeUndefined();
    await render(
      <ActionTopic
        topic={{ key: "p", name: "T29", libraryId: "lib", collection: "project" }}
        tasks={[t]}
        meta={() => meta}
        journals={[]}
        scope={null}
        day={day}
      >
        {null}
      </ActionTopic>,
    );
    expect(host.textContent).toContain("当前无阻塞项，仍有 1 项并行等回复（供应商 · 耐温报告）");
    expect(identity(t)).toBe(JSON.stringify(["lib", "a"]));
    await render(<ActionDetail {...props} meta={meta} />);
    await click(button("恢复等待"));
    expect(meta.waits[0].resolved).toBeUndefined();
    expect(meta.waits[1]).toEqual(parallel);
  });
  it("专题证据墙在部分跨库检索失败时，同时保留已找到材料并显示错误提示", async () => {
    const lateSpec = {
      id: "late-spec",
      documentId: "late",
      provider: "craft",
      libraryId: "notes",
      spaceId: "notes",
      title: "VX74 水密探头规范",
      snippet: "实测水密探头间距",
      contentType: "document",
    };
    vi.mocked(invoke).mockImplementation(async (command, params) => {
      if (command === "local_search") {
        const query = (params as { query: string }).query;
        if (query === "bev") throw new Error("本地检索暂不可用");
        return query === "vx74" ? [lateSpec] : [];
      }
      return [];
    });
    const probeTask = { ...t, id: "vx", sourceId: "vx", title: "VX74 水密探头" };
    await render(
      <ActionTopic
        topic={{ key: "bev", name: "BEV", libraryId: "lib", collection: "bev" }}
        tasks={[probeTask]}
        meta={() => emptyMeta()}
        journals={[]}
        scope={null}
        day={day}
      >
        {null}
      </ActionTopic>,
    );
    await click(button("专题素材与证据墙"));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("部分跨库检索失败");
    expect(alert?.textContent).toContain("本地检索暂不可用");
    expect(host.textContent).toContain("VX74 水密探头规范");
  });
  it("已完成任务的旧等待项不触发等待催办红点，也不在已闭环列表显示今天回看", async () => {
    const completedTask = { ...t, completed: true, status: "completed" as const };
    dashboard.tasks = [completedTask];
    const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
    await write("task." + identity(completedTask), {
      ...emptyMeta(),
      waits: [{ ...wait, review: today }],
    });
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    const waitingNav = button("等待催办");
    expect(waitingNav.querySelector(".aw-alert-dot")).toBeNull();
    await click(button("已闭环"));
    expect(host.textContent).toContain(completedTask.title);
    expect(host.textContent).not.toContain("今天回看");
  });
  it("等待催办视图按最早回看日升序排列", async () => {
    const laterTask = { ...t, id: "later", sourceId: "later", title: "Alpha 晚回看任务" };
    const urgentTask = { ...t, id: "urgent", sourceId: "urgent", title: "Zeta 今天回看任务" };
    dashboard.tasks = [laterTask, urgentTask];
    const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
    await write("task." + identity(laterTask), {
      ...emptyMeta(),
      waits: [{ ...wait, id: "w-later", review: "2099-12-31" }],
    });
    await write("task." + identity(urgentTask), {
      ...emptyMeta(),
      waits: [{ ...wait, id: "w-urgent", review: today }],
    });
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await click(button("等待催办"));
    const titles = Array.from(host.querySelectorAll('section[aria-label="等待催办"] .aw-row strong')).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual([urgentTask.title, laterTask.title]);
  });
  it("行动捕手在刷新时保留已有跨库笔记线索不闪烁，且关联筛选不区分大小写", async () => {
    let calls = 0;
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      if (workbenchAction(params) === "workbenchPassages") {
        calls += 1;
        if (calls === 1) {
          return [
            {
              id: "block-1",
              spaceId: "craft",
              provider: "craft",
              title: "试装笔记",
              snippet: "- [ ] 将图纸交给结构组",
            },
          ];
        }
        return new Promise(() => {});
      }
      return [];
    });
    const upperTask = { ...t, id: "bev-1", sourceId: "bev-1", title: "BEV 电池包支架复核" };
    const props = {
      tasks: [upperTask],
      journals: [],
      scope: null,
      libraries: [dida],
      day,
      onUpdate: async () => {},
      onRefresh: async () => {},
      onSelect: () => {},
    };
    await render(<ActionHarvester {...props} revision={0} />);
    await click(button("行动捕手 · 1 条"));
    expect(host.querySelector('input[aria-label="筛选可关联任务"]')).toBeNull();
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="关联已有任务"]')!);
    const filterInput = host.querySelector<HTMLInputElement>('input[aria-label="筛选可关联任务"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filterInput, "bev");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="关联已有任务"]')!;
    expect([...select.options].some((option) => option.textContent?.includes("BEV 电池包支架复核"))).toBe(true);
    await render(<ActionHarvester {...props} revision={1} />);
    expect(host.textContent).toContain("- [ ] 将图纸交给结构组");
  });
  it("同一工作台会话内切回同一专题时复用跨库检索缓存，不重复查询 local_search", async () => {
    let searchCalls = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "list_quick_journal") return { items: [], error: "" };
      if (command === "get_quick_journal_settings") return { settings: { libraryId: "notes" } };
      if (command === "local_search") {
        searchCalls += 1;
        return [];
      }
      return [];
    });
    dashboard.tasks = [t];
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await click(button("T29"));
    const afterFirstVisit = searchCalls;
    expect(afterFirstVisit).toBeGreaterThan(0);
    await click(button("← 今日聚焦"));
    await click(button("T29"));
    expect(searchCalls).toBe(afterFirstVisit);

    // Refocusing invalidates the cache even when the topic stays on screen.
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(searchCalls).toBeGreaterThan(afterFirstVisit);
  });
  it("专题证据墙在部分跨库检索失败时，同时保留已找到材料并显示错误提示", async () => {
    const lateSpec = {
      id: "late-spec",
      documentId: "late",
      provider: "craft",
      libraryId: "notes",
      spaceId: "notes",
      title: "VX74 水密探头规范",
      snippet: "实测水密探头间距",
      contentType: "document",
    };
    vi.mocked(invoke).mockImplementation(async (command, params) => {
      if (command === "local_search") {
        const query = (params as { query: string }).query;
        if (query === "bev") throw new Error("本地检索暂不可用");
        return query === "vx74" ? [lateSpec] : [];
      }
      return [];
    });
    const probeTask = { ...t, id: "vx", sourceId: "vx", title: "VX74 水密探头" };
    await render(
      <ActionTopic
        topic={{ key: "bev", name: "BEV", libraryId: "lib", collection: "bev" }}
        tasks={[probeTask]}
        meta={() => emptyMeta()}
        journals={[]}
        scope={null}
        day={day}
      >
        {null}
      </ActionTopic>,
    );
    await click(button("专题素材与证据墙"));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("部分跨库检索失败");
    expect(alert?.textContent).toContain("本地检索暂不可用");
    expect(host.textContent).toContain("VX74 水密探头规范");
  });
  it("已完成任务的旧等待项不触发等待催办红点，也不在已闭环列表显示今天回看", async () => {
    const completedTask = { ...t, completed: true, status: "completed" as const };
    dashboard.tasks = [completedTask];
    const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
    await write("task." + identity(completedTask), {
      ...emptyMeta(),
      waits: [{ ...wait, review: today }],
    });
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    const waitingNav = button("等待催办");
    expect(waitingNav.querySelector(".aw-alert-dot")).toBeNull();
    await click(button("已闭环"));
    expect(host.textContent).toContain(completedTask.title);
    expect(host.textContent).not.toContain("今天回看");
  });
  it("等待催办视图按最早回看日升序排列", async () => {
    const laterTask = { ...t, id: "later", sourceId: "later", title: "Alpha 晚回看任务" };
    const urgentTask = { ...t, id: "urgent", sourceId: "urgent", title: "Zeta 今天回看任务" };
    dashboard.tasks = [laterTask, urgentTask];
    const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
    await write("task." + identity(laterTask), {
      ...emptyMeta(),
      waits: [{ ...wait, id: "w-later", review: "2099-12-31" }],
    });
    await write("task." + identity(urgentTask), {
      ...emptyMeta(),
      waits: [{ ...wait, id: "w-urgent", review: today }],
    });
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await click(button("等待催办"));
    const titles = Array.from(host.querySelectorAll('section[aria-label="等待催办"] .aw-row strong')).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual([urgentTask.title, laterTask.title]);
  });
  it("行动捕手在刷新时保留已有跨库笔记线索不闪烁，且关联筛选不区分大小写", async () => {
    let calls = 0;
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      if (workbenchAction(params) === "workbenchPassages") {
        calls += 1;
        if (calls === 1) {
          return [
            {
              id: "block-1",
              spaceId: "craft",
              provider: "craft",
              title: "试装笔记",
              snippet: "- [ ] 将图纸交给结构组",
            },
          ];
        }
        return new Promise(() => {});
      }
      return [];
    });
    const upperTask = { ...t, id: "bev-1", sourceId: "bev-1", title: "BEV 电池包支架复核" };
    const props = {
      tasks: [upperTask],
      journals: [],
      scope: null,
      libraries: [dida],
      day,
      onUpdate: async () => {},
      onRefresh: async () => {},
      onSelect: () => {},
    };
    await render(<ActionHarvester {...props} revision={0} />);
    await click(button("行动捕手 · 1 条"));
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="关联已有任务"]')!);
    const filterInput = host.querySelector<HTMLInputElement>('input[aria-label="筛选可关联任务"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filterInput, "bev");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="关联已有任务"]')!;
    expect([...select.options].some((option) => option.textContent?.includes("BEV 电池包支架复核"))).toBe(true);
    await render(<ActionHarvester {...props} revision={1} />);
    expect(host.textContent).toContain("- [ ] 将图纸交给结构组");
  });
  it("同一工作台会话内切回同一专题时复用跨库检索缓存，不重复查询 local_search", async () => {
    let searchCalls = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "list_quick_journal") return { items: [], error: "" };
      if (command === "get_quick_journal_settings") return { settings: { libraryId: "notes" } };
      if (command === "local_search") {
        searchCalls += 1;
        return [];
      }
      return [];
    });
    dashboard.tasks = [t];
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await click(button("T29"));
    const afterFirstVisit = searchCalls;
    expect(afterFirstVisit).toBeGreaterThan(0);
    await click(button("← 今日聚焦"));
    await click(button("T29"));
    expect(searchCalls).toBe(afterFirstVisit);
  });
  it("推进台支持删除步骤、撤销已收件等待项，并在保存失败时以 alert 展示错误", async () => {
    let meta: ActionMeta = {
      ...emptyMeta(),
      waits: [{ ...wait, resolved: day }],
      steps: [{ id: "step-1", text: "核对安装间隙", done: false }],
    };
    const renderDetail = (shouldFail = false) =>
      render(
        <ActionDetail
          task={t}
          meta={meta}
          update={async (fn) => {
            if (shouldFail) throw new Error("保存失败：今日计划已满");
            meta = fn(meta);
          }}
          journals={[]}
          scope={null}
          day={day}
          onClose={() => {}}
        />,
      );
    await renderDetail();
    await click(button("恢复等待"));
    expect(meta.waits[0].resolved).toBeUndefined();
    await renderDetail();
    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="删除步骤：核对安装间隙"]')!;
    await click(removeBtn);
    expect(meta.steps).toEqual([]);
    await renderDetail(true);
    await click(button("加入今日计划"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存失败：今日计划已满");
  });
  it("顶部搜索框提供清空按钮，可一键恢复列表", async () => {
    dashboard.tasks = [t, { ...t, id: "other", sourceId: "other", title: "无关任务" }];
    await render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await click(button("全部行动"));
    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="搜索行动"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "120mm");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).not.toContain("无关任务");
    const clearBtn = host.querySelector<HTMLButtonElement>('button[aria-label="清空搜索"]')!;
    await click(clearBtn);
    expect(searchInput.value).toBe("");
    expect(host.textContent).toContain("无关任务");
  });
  it("全部行动可搜索首批之外的任务，清空后复用原行并继续分页", async () => {
    dashboard.tasks = Array.from({ length: 123 }, (_, index) => {
      const id = String(index + 1).padStart(3, "0");
      return { ...t, id, sourceId: id, documentId: id, title: `巡检 ${id}` };
    });
    const firstTitle = dashboard.tasks[0].title;
    const lastTitle = dashboard.tasks[122].title;
    const renderWorkspace = () => render(<TaskWorkspace libraries={[dida]} desktopSidebarVisible />);
    await renderWorkspace();
    await click(button("全部行动"));
    const input = host.querySelector<HTMLInputElement>('input[aria-label="搜索行动"]')!;
    const search = async (query: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const hidden = '[hidden], [aria-hidden="true"], [inert]';
    const visibleRows = () => [...host.querySelectorAll(".aw-list .aw-row")].filter(row => !row.closest(hidden));
    const titleOf = (row: Element) => row.querySelector("strong")?.textContent;
    const firstPage = visibleRows();
    expect(firstPage).toHaveLength(60);
    expect(titleOf(firstPage[0])).toBe(firstTitle);
    expect(firstPage.map(titleOf)).not.toContain(lastTitle);

    await search(lastTitle);
    expect(visibleRows().map(titleOf)).toEqual([lastTitle]);
    expect(firstPage[0].closest(hidden)).toBeTruthy();
    await search("没有对应的巡检项目");
    expect(visibleRows()).toHaveLength(0);

    const updatedTitle = firstTitle + "（已复核）";
    dashboard.tasks = dashboard.tasks.map((task, index) => index === 0 ? { ...task, title: updatedTitle } : task);
    await renderWorkspace();
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="清空搜索"]')!);
    expect(visibleRows()).toHaveLength(60);
    expect(visibleRows()[0]).toBe(firstPage[0]);
    expect(titleOf(firstPage[0])).toBe(updatedTitle);
    const more = button("显示更多（已显示 60 / 123）");
    more.focus();
    expect(document.activeElement).toBe(more);
    await click(more);
    expect(visibleRows()).toHaveLength(120);
    expect(visibleRows()[0]).toBe(firstPage[0]);
    expect(button("显示更多（已显示 120 / 123）")).toBe(more);
    expect(document.activeElement).toBe(more);
    await click(more);
    expect(visibleRows()).toHaveLength(123);
    expect(titleOf(visibleRows()[122])).toBe(lastTitle);
    expect(button("显示更多")).toBeUndefined();
  });
  it("推进台支持原地编辑等待项并更新回看日，以及删除错录等待项并清理关联催办草稿", async () => {
    let meta: ActionMeta = {
      ...emptyMeta(),
      waits: [wait, parallel],
      draft: {
        mode: "followup",
        waitId: wait.id,
        claims: [{ source: "w", text: "请更新支架数模", quote: "支架数模" }],
        sources: [],
      },
    };
    const renderDetail = () =>
      render(
        <ActionDetail
          task={t}
          meta={meta}
          update={async (fn) => {
            meta = fn(meta);
          }}
          journals={[]}
          scope={null}
          day={day}
          onClose={() => {}}
        />,
      );
    await renderDetail();
    await click(button("编辑"));
    const dateInput = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(dateInput, "2026-11-30");
      dateInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => dateInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(meta.waits[0].id).toBe(wait.id);
    expect(meta.waits[0].review).toBe("2026-11-30");
    expect(meta.draft).toBeUndefined();
    await renderDetail();
    await click(button("删除"));
    expect(meta.waits.map((item) => item.id)).toEqual([parallel.id]);
  });
  it("等待四元组解析、工程参数冲突雷达与多源引用联合数值校验准确生效", async () => {
    const parsed = parseWaitFromText("等密封件供应商明天补发批次 #12A 耐温报告，否则卡住试装", "2026-11-26");
    expect(parsed.who).toBe("密封件供应商");
    expect(parsed.review).toBe("2026-11-27");
    expect(parsed.blocking).toBe(true);
    expect(parsed.what).toContain("耐温报告");

    const spec: Material = { id: "spec", title: "Q/CAR-308 规范.pdf", text: "管夹间距应 ≥ 125 mm" };
    const field: Material = { id: "field", title: "11-25 现场日志", text: "现场实测管夹间距 120 mm" };
    const conflicts = detectMeasurementConflicts([field], [spec]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].unit).toBe("mm");

    vi.mocked(invoke).mockResolvedValue({
      items: [
        {
          source: "1",
          quote: "管夹间距应 ≥ 125 mm",
          text: "规范要求 ≥ 125mm，实测 120mm",
          citations: [
            { source: "1", quote: "管夹间距应 ≥ 125 mm" },
            { source: "2", quote: "现场实测管夹间距 120 mm" },
          ],
        },
      ],
    });
    const claims = await generate("draft", [spec, field]);
    expect(claims).toHaveLength(1);
    expect(claims[0].verify).toBe(false);
    expect(claims[0].citations).toHaveLength(2);
    vi.mocked(invoke).mockResolvedValue({
      items: [
        {
          source: "1",
          quote: spec.text,
          text: "规范要求 ≥ 125mm，实测 120mm",
          citations: [{ source: "1", quote: spec.text }, { source: "2", quote: "模型编造的原文" }],
        },
      ],
    });
    const [unverified] = await generate("draft", [spec, field]);
    expect(unverified).toMatchObject({ source: "spec", quote: spec.text, verify: true });
    expect(unverified.citations).toBeUndefined();
  });
  it("等待项支持 +1天 快捷顺延并自动撤下过时催办草稿", async () => {
    let meta: ActionMeta = {
      ...emptyMeta(),
      waits: [{ ...wait, review: "2026-11-26" }],
      draft: {
        mode: "followup",
        waitId: wait.id,
        claims: [{ source: "w", text: "请回复", quote: "支架数模" }],
        sources: [],
      },
    };
    await render(
      <ActionDetail
        task={t}
        meta={meta}
        update={async (fn) => {
          meta = fn(meta);
        }}
        journals={[]}
        scope={null}
        day="2026-11-26"
        onClose={() => {}}
      />,
    );
    await click(button("+1天"));
    expect(meta.waits[0].review).toBe("2026-11-27");
    expect(meta.draft).toBeUndefined();
  });
  it("AI 安排今天仅排除阻塞项，保留并行等待任务参与排期", async () => {
    const blockedTask = { ...t, id: "blk", sourceId: "blk", title: "被阻塞任务" };
    const parallelTask = { ...t, id: "par", sourceId: "par", title: "并行等待任务" };
    let sentMaterials: Array<{ title: string }> = [];
    vi.mocked(invoke).mockImplementation(async (_cmd, params) => {
      const args = (params as { args?: { action?: string; materials?: Array<{ title: string }> } })?.args;
      if (args?.action === "workbenchModel") {
        sentMaterials = args.materials || [];
        return { items: [{ source: "1", text: "并行等待任务可先推进", quote: "并行等待任务" }] };
      }
      return [];
    });
    await render(
      <ActionTodayPlan
        tasks={[blockedTask, parallelTask]}
        day={day}
        meta={(task) =>
          task.id === "blk" ? { ...emptyMeta(), waits: [wait] } : { ...emptyMeta(), waits: [parallel] }
        }
        onPlan={async () => {}}
      />,
    );
    await click(button("AI 安排今天"));
    expect(sentMaterials.map((m) => m.title)).toEqual(["并行等待任务"]);
  });
  it("日终复盘支持一键将未完今日计划顺延至明天", async () => {
    const deferred: Array<{ id: string; nextDay: string }> = [];
    await render(
      <ActionEodReview
        tasks={[t]}
        day="2026-11-26"
        meta={() => ({ ...emptyMeta(), day: "2026-11-26" })}
        onDeferTask={async (task, nextDay) => {
          deferred.push({ id: task.id, nextDay });
        }}
      />,
    );
    await click(button("日终复盘"));
    await click(button("一键顺延未完计划至明天"));
    expect(deferred).toEqual([{ id: t.id, nextDay: "2026-11-27" }]);
  });
  it("行动捕手先确认采纳去向，核对回执时恢复原请求和各项选择", async () => {
    const payloads: Record<string, unknown>[] = [];
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      if (workbenchAction(params) === "createTask") {
        payloads.push((params as { args: Record<string, unknown> }).args);
        if (payloads.length === 1) return { state: "unknown", sourceId: "created" };
        return { state: "confirmed", task: { ...t, id: "created", sourceId: "created" } };
      }
      return [];
    });
    let savedMeta = emptyMeta();
    await render(
      <ActionHarvester
        tasks={[t]}
        journals={[journal]}
        scope={null}
        libraries={[dida]}
        day={day}
        onUpdate={async (_, fn) => {
          savedMeta = fn(savedMeta);
        }}
        onRefresh={async () => {}}
        onSelect={() => {}}
        revision={0}
      />,
    );
    await click(button("行动捕手"));
    await click(button("采纳并排入今天"));
    expect(payloads).toHaveLength(0);
    const drawer = host.querySelector<HTMLFormElement>(".aw-clue-drawer")!;
    const selects = drawer.querySelectorAll("select");
    await act(async () => {
      selects[0].value = "project";
      selects[0].dispatchEvent(new Event("change", { bubbles: true }));
      selects[1].value = "5";
      selects[1].dispatchEvent(new Event("change", { bubbles: true }));
    });
    const [, todayMode, waitMode] = drawer.querySelectorAll<HTMLButtonElement>(".aw-clue-drawer-tabs button");
    await click(waitMode);
    await click(button("+3天"));
    await click(todayMode);
    await click(waitMode);
    expect(drawer.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe("2026-11-28");
    await click(todayMode);
    expect(payloads).toHaveLength(0);
    await click(button("确认采纳并排入今天"));
    expect(payloads[0]).toMatchObject({ projectId: "project", priority: 5 });
    await click(button("核对采纳回执"));
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).toEqual(payloads[0]);
    expect(savedMeta.day).toBe(day);
  });

  it("今日聚焦优先今日计划与今日到期、折叠历史逾期，并区分异步加载与真实 0 项", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "model_runtime") return defaultSuiteSnapshot;
      if (command === "shared_memory") return { projects: [], entries: [] };
      return [];
    });
    const todayStr = new Date().toISOString().slice(0, 10);
    const localToday = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`;
    // 1. Async loading must NOT show true zero
    dashboard.tasks = [];
    dashboard.loading = true;
    dashboard.ready = false;
    await render(
      <TaskWorkspace
        libraries={[dida]}
        selectedLibraryIds={null}
        desktopSidebarVisible={true}
      />,
    );
    expect(host.querySelector('[aria-label="异步读取滴答任务"]')).not.toBeNull();
    expect(host.textContent).not.toContain("真实 0 项");

    // 2. Loaded with 0 tasks explicitly indicates Dida scope and true zero
    dashboard.loading = false;
    dashboard.ready = true;
    await render(
      <TaskWorkspace
        libraries={[dida]}
        selectedLibraryIds={null}
        desktopSidebarVisible={true}
      />,
    );
    expect(host.textContent).toContain("滴答范围");
    expect(host.textContent).toContain("真实 0 项");

    // 3. With today commitment + historical overdue: historical overdue is collapsed inside <details>
    const dueTodayTask: UnifiedTask = {
      ...t,
      id: "task-due-today",
      sourceId: "task-due-today",
      documentId: "task-due-today",
      title: "今日到期的核心评审",
      dueAt: `${localToday}T10:00:00`,
    };
    const overdueTask: UnifiedTask = {
      ...t,
      id: "task-old-overdue",
      sourceId: "task-old-overdue",
      documentId: "task-old-overdue",
      title: "十天前的历史逾期任务",
      dueAt: "2020-01-05T10:00:00",
    };
    dashboard.tasks = [dueTodayTask, overdueTask];
    expect(todayStr).toBeTruthy();
    await render(
      <TaskWorkspace
        libraries={[dida]}
        selectedLibraryIds={null}
        desktopSidebarVisible={true}
      />,
    );
    const todaySection = host.querySelector('section[aria-label="今日到期与到点催办"]');
    expect(todaySection?.textContent).toContain("今日到期的核心评审");
    expect(todaySection?.textContent).not.toContain("十天前的历史逾期任务");
    const overdueDetails = host.querySelector<HTMLDetailsElement>('details[aria-label="历史逾期"]');
    expect(overdueDetails).not.toBeNull();
    expect(overdueDetails!.open).toBe(false);
    expect(overdueDetails!.textContent).toContain("十天前的历史逾期任务");
  });

  it("行动捕手远端追加预览支持取消与仅保留本地关联，均调用 cancelNote 并分开回执", async () => {
    const cancelledIds: string[] = [];
    vi.mocked(invoke).mockImplementation(async (_command, params) => {
      const action = workbenchAction(params);
      if (action === "prepareNote") return { state: "prepared", id: "note-preview-1", before: "原内容", after: "原内容\n\n---\nHub 建议\n新线索" };
      if (action === "cancelNote") {
        cancelledIds.push((params as { args: { id: string } }).args.id);
        return { state: "cancelled", id: "note-preview-1", before: "原内容", after: "原内容" };
      }
      if (action === "submitNote") throw new Error("should not submit when cancelled or local-only");
      return [];
    });
    let meta = emptyMeta();
    await render(
      <ActionHarvester
        tasks={[t]}
        journals={[journal]}
        scope={null}
        libraries={[]}
        day={day}
        onUpdate={async (_, f) => {
          meta = f(meta);
        }}
        onRefresh={async () => {}}
        onSelect={() => {}}
        revision={0}
      />,
    );
    await click(button("行动捕手 · 1 条"));
    await click(button("关联并补充至已有任务"));
    expect(host.querySelector('[aria-label="滴答远端追加预览"]')).not.toBeNull();

    // Cancel leaves local & remote untouched
    await click(button("取消"));
    expect(cancelledIds).toEqual(["note-preview-1"]);
    expect(meta.links).toHaveLength(0);
    expect(host.querySelector('[aria-label="行动捕手分开回执"]')?.textContent).toContain("已取消关联");
    expect(host.querySelector('[aria-label="行动捕手分开回执"]')?.textContent).toContain("已取消滴答远端追加预览");

    // Open preview again and choose local-only
    await click(button("关联并补充至已有任务"));
    await click(button("仅保留本地关联"));
    expect(cancelledIds).toEqual(["note-preview-1", "note-preview-1"]);
    expect(meta.links).toHaveLength(1);
    expect(host.querySelector('[aria-label="行动捕手分开回执"]')?.textContent).toContain("已关联至");
    expect(host.querySelector('[aria-label="行动捕手分开回执"]')?.textContent).toContain("原任务内容未改动");
  });

  it("每周回顾集中展示到期等待、长期逾期与无下一步重点专题，支持直接处理与设回看", async () => {
    vi.mocked(invoke).mockImplementation(async (command, params) => {
      if (command === "model_runtime") return defaultSuiteSnapshot;
      if (command === "shared_memory") return { projects: [], entries: [] };
      const action = workbenchAction(params);
      if (action === "createTask") {
        const args = (params as { args: { title: string; libraryId: string; projectId?: string } }).args;
        return {
          state: "confirmed",
          id: "req-weekly-1",
          libraryId: args.libraryId,
          projectId: args.projectId || "",
          projectName: "尾盖项目",
          taskId: "created-next-step",
          title: args.title,
          priority: 0,
          updatedAt: Date.now(),
        };
      }
      return [];
    });
    const dueWaitTask: UnifiedTask = {
      ...t,
      id: "task-wait-due",
      sourceId: "task-wait-due",
      documentId: "task-wait-due",
      title: "等待客户确认端子型号",
      collectionId: "col-a",
      collectionName: "尾盖项目",
    };
    const longOverdueTask: UnifiedTask = {
      ...t,
      id: "task-long-overdue",
      sourceId: "task-long-overdue",
      documentId: "task-long-overdue",
      title: "补齐旧版试验报告",
      dueAt: "2020-02-01T10:00:00",
      collectionId: "col-a",
      collectionName: "尾盖项目",
    };
    await write("task." + identity(dueWaitTask), {
      ...emptyMeta(),
      waits: [{ id: "w-due-1", who: "客户", what: "端子型号确认", review: "2020-01-01", blocking: true }],
    });
    dashboard.tasks = [dueWaitTask, longOverdueTask];
    dashboard.loading = false;
    dashboard.ready = true;
    await render(
      <TaskWorkspace
        libraries={[dida]}
        selectedLibraryIds={null}
        desktopSidebarVisible={true}
      />,
    );
    await click(button("每周回顾"));
    expect(host.querySelector('[aria-label="每周回顾"]')).not.toBeNull();
    expect(host.querySelector('section[aria-label="到期等待"]')?.textContent).toContain("等待客户确认端子型号");
    expect(host.querySelector('section[aria-label="长期逾期"]')?.textContent).toContain("补齐旧版试验报告");
    expect(host.querySelector('section[aria-label="无下一步的重点专题"]')?.textContent).toContain("尾盖项目");

    // Mark due waiting as received directly
    await click(button("标记已收到"));
    const savedWaitMeta = read<ActionMeta>("task." + identity(dueWaitTask), emptyMeta());
    expect(savedWaitMeta.waits[0].resolved).toBeTruthy();

    // Set local review date on long overdue task
    const reviewBtn = host.querySelector('section[aria-label="长期逾期"]')?.querySelectorAll("button");
    const nextMonBtn = Array.from(reviewBtn || []).find((b) => b.textContent?.includes("下周一"))!;
    await click(nextMonBtn);
    const savedOverdueMeta = read<ActionMeta>("task." + identity(longOverdueTask), emptyMeta());
    expect(savedOverdueMeta.reviewDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("任务详情读取关联洞察并支持点击回跳到对应洞察详情", async () => {
    const onOpenInsight = vi.fn();
    profile.set(
      'hub.tasks.insight-link.v1.["dida","task-1","ins-99"]',
      JSON.stringify({ insightId: "ins-99", taskId: t.id, libraryId: t.libraryId }),
    );
    vi.mocked(invoke).mockImplementation(async (command, params) => {
      if (command === "agent_investigation" && (params as any)?.args?.action === "insightDetail") {
        return {
          id: "ins-99",
          workTitle: "台架专项",
          processingState: "attention",
          validity: "available",
          snapshot: { text: "图纸已完成静态核对，需补台架验证。" },
        };
      }
      return [];
    });
    await render(
      <ActionDetail
        task={t}
        topicClick={() => {}}
        completion={null}
        topics={[]}
        meta={emptyMeta()}
        update={async () => {}}
        journals={[]}
        scope={null}
        day={day}
        onOpenInsight={onOpenInsight}
        onClose={() => {}}
      />,
    );
    const section = host.querySelector('section[aria-label="关联洞察"]');
    expect(section?.textContent).toContain("图纸已完成静态核对，需补台架验证。");
    await click(button("回到洞察详情"));
    expect(onOpenInsight).toHaveBeenCalledWith("ins-99");
  });
});
