// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { mergeCraft, mergeCraftComposition, mergeText } from "./PreviewCraftMerge";
import type { Draft } from "./PreviewEditSync";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const target = {
  provider: "obsidian" as const,
  libraryId: "vault",
  documentId: "doc",
  pageId: "page",
};
const draft = (text: string, version = "v1") => ({
  identity: "file",
  version,
  rows: [{ id: 0, text, group: 0 }],
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetModules();
  vi.resetAllMocks();
  localStorage.clear();
});
it("reports a verified write with an outstanding index without replaying the note", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const phases: string[] = [];
  const unsubscribe = sync.subscribePreviewSync(target, snapshot => phases.push(snapshot.phase));
  vi.mocked(invoke).mockImplementation(async name => name === "commit_preview_blocks"
    ? { version:"v2", cacheUpdated:true, indexFlushed:false, indexWarning:"索引待刷新" }
    : draft("new", "v2"));
  sync.queueEdit(target, draft("new"));
  await vi.advanceTimersByTimeAsync(1100);
  sync.syncNow(target);
  await vi.advanceTimersByTimeAsync(100);
  expect(phases).toEqual(["dirty", "saved_local", "syncing", "synced_index_warn"]);
  expect(sync.pendingDraft(target)).toBeUndefined();
  const reads = vi.mocked(invoke).mock.calls.filter(([name]) => name === "load_preview_blocks");
  expect(reads).toHaveLength(1);
  expect(reads[0][1]).toMatchObject({refreshCache:true, knownVersion:"v2"});
  sync.syncNow(target);
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "commit_preview_blocks")).toHaveLength(1);
  unsubscribe();
});

it("restores an offline Craft draft and confirms the source when connectivity returns", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const craft = {...target, provider:"craft" as const};
  const base = {identity:"page", version:"one", base:[{id:"native",markdown:"old"}], rows:[{id:0,text:"old",group:0}]};
  let source = base;
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "commit_craft_preview_blocks") {
      source = {...base, version:"two", base:[{id:"native",markdown:"new"}], rows:[{id:0,text:"new",group:0}]};
      return;
    }
    return source;
  });
  try {
    sync.startPreviewSync();
    sync.queueEdit(craft, {...base,rows:[{id:0,text:"new",group:0}]});
    await vi.advanceTimersByTimeAsync(3100);
    expect(sync.getSyncSnapshot(craft).phase).toBe("offline");
    expect(sync.pendingDraft(craft)?.rows[0].text).toBe("new");
    expect(invoke).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(200);
    expect(sync.getSyncSnapshot(craft).phase).toBe("synced");
    expect(sync.pendingDraft(craft)).toBeUndefined();
  } finally { online.mockRestore(); }
});

it.each(["removed", "reordered"])(
  "retains an unconfirmed Craft operation across receipt recovery and continued typing (%s)",
  async (kind) => {
    vi.useFakeTimers();
    let sync = await import("./PreviewEditSync");
    const t = { ...target, provider: "craft" as const };
    const snapshot = (ids: string[], texts = ids): Draft => ({
      identity: "page", version: texts.join("|"),
      base: ids.map((id, i) => ({ id, markdown: texts[i] })),
      rows: texts.map((text, id) => ({ id, text, group: 0 })),
    });
    const intent = snapshot(["A", "B", "C"]);
    intent.rows[1].text = "written B";
    if (kind === "removed") intent.rows[0].text = "orphan A";
    else intent.rows.unshift(intent.rows.pop()!);
    const ids = kind === "removed" ? ["B", "C"] : ["B", "A", "C"];
    let remote = snapshot(ids, ids.map(id => id === "B" ? "written B" : id));
    const edited = (d: Draft, text: string) => ({
      ...d, rows: d.rows.map(r => d.base![r.id].id === "C" ? { ...r, text } : r),
    });
    const key = "hub.preview-outbox." + sync.editKey(t);
    localStorage.setItem(key, JSON.stringify({
      target: t, revision: 2, draft: edited(intent, "new C"),
      confirmed: remote, confirmedIntent: intent, confirmedRevision: 1,
    }));
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "load_craft_preview_blocks") return remote;
      remote = snapshot(ids, (args as Draft).rows.map(r => r.text));
    });
    sync.startPreviewSync();
    await vi.advanceTimersByTimeAsync(4000);
    sync.queueEdit(t, edited(sync.pendingDraft(t)!, "newest C"));
    await vi.advanceTimersByTimeAsync(4000);
    vi.resetModules();
    sync = await import("./PreviewEditSync");
    sync.startPreviewSync();
    await vi.advanceTimersByTimeAsync(4000);
    expect(remote.rows[remote.rows.length - 1].text).toBe("newest C");
    const pending = sync.pendingDraft(t);
    if (kind === "removed") expect(pending?.structureConflict).toContain("orphan A");
    else expect(pending?.desiredOrder).toEqual(["C", "A", "B"]);
  },
);

it.each(["retained", "rollback", "same paragraph", "replacement", "swapped", "duplicate", "changed after review"])(
  "reconciles late full-note saves against the write receipt (%s)", async kind => {
    vi.useFakeTimers();
    let sync = await import("./PreviewEditSync");
    const snapshot = (a: string, b: string, version: string): Draft => ({
      identity: "file", version,
      rows: [{ id: 0, text: a, group: 0 }, { id: a.length + 2, text: b, group: 0 }],
    });
    let remote = snapshot("A", "B", "base");
    const local = { ...remote, originalRows: remote.rows, rows: remote.rows.map(
      (r, i) => i === 0 ? { ...r, text: "axis" } : r) };
    const writes: string[][] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "load_preview_blocks") return remote;
      const texts = (args as Draft).rows.map(r => r.text);
      writes.push(texts);
      if (writes.length === 1) {
        sync.queueEdit(target, { ...local, rows: [{ ...local.rows[0], text: "axis typing" }, local.rows[1]] });
        remote = snapshot(kind === "retained" ? "axis" : kind === "same paragraph" ? "external A" : "A", "external B", "late");
        if (kind === "replacement") remote.identity = "replacement";
        if (kind === "swapped") remote = snapshot("B", "A", "moved");
        if (kind === "duplicate") remote = snapshot("A", "A", "ambiguous");
      } else remote = snapshot(texts[0], texts[1], "merged");
    });
    sync.queueEdit(target, local);
    await vi.advanceTimersByTimeAsync(12000);
    if (kind !== "retained") {
      expect(writes).toEqual([["axis", "B"]]);
      vi.resetModules();
      sync = await import("./PreviewEditSync");
      sync.startPreviewSync();
      await vi.advanceTimersByTimeAsync(120000);
      const review = await sync.reviewNoteRecovery(target);
      expect(writes).toHaveLength(1);
      if (["replacement", "swapped", "duplicate", "same paragraph"].includes(kind)) {
        expect(review.merged).toBeUndefined();
        expect(review.differences.length).toBeGreaterThan(0);
        return;
      }
      expect(review.merged?.rows.map(r => r.text)).toEqual(["axis typing", "external B"]);
      if (kind === "changed after review") remote = snapshot("A", "newer B", "later");
      sync.applyNoteRecovery(target, review);
      await vi.advanceTimersByTimeAsync(6000);
      if (kind === "changed after review") {
        expect(writes).toHaveLength(1);
        expect(sync.pendingMessage(target)).toContain("重新查看差异");
        expect((await sync.reviewNoteRecovery(target)).merged?.rows.map(r => r.text))
          .toEqual(["axis typing", "newer B"]);
        return;
      }
    }
    expect(writes).toEqual([["axis", "B"], ["axis typing", "external B"]]);
    expect(sync.pendingDraft(target)).toBeUndefined();
  },
);

it("pauses after three proven pre-write rejections and retains the note", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const source = draft("base");
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "load_preview_blocks") return source;
    throw "原笔记已变化或被替换；草稿已保留，请重新准备修改";
  });
  const wanted = { ...draft("wanted"), originalRows: source.rows };
  sync.queueEdit(target, wanted);
  await vi.advanceTimersByTimeAsync(120000);
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "commit_preview_blocks")).toHaveLength(3);
  expect(sync.pendingDraft(target)).toEqual(wanted);
});

it("carries a verified merged Craft text into the next typing revision", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const t = { ...target, provider: "craft" as const };
  const page = (texts: string[]): Draft => ({
    identity: "page", version: texts.join("|"),
    base: texts.map((markdown, i) => ({ id: String(i), markdown })),
    rows: texts.map((text, id) => ({ id, text, group: 0 })),
  });
  const wanted = page(["中", "B"]);
  wanted.rows[0].text = "前中";
  let remote = page(["中后", "B"]);
  const writes: string[][] = [];
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "load_craft_preview_blocks") return remote;
    const texts = (args as Draft).rows.map(r => r.text);
    writes.push(texts);
    remote = page(texts);
    if (writes.length === 1)
      sync.queueEdit(t, { ...wanted, rows: [wanted.rows[0], { ...wanted.rows[1], text: "new B" }] });
  });
  sync.queueEdit(t, wanted);
  await vi.advanceTimersByTimeAsync(9000);
  expect(writes).toEqual([["前中后", "B"], ["前中后", "new B"]]);
  expect(sync.pendingDraft(t)).toBeUndefined();
});

it.each(["other paragraph", "same paragraph", "replacement"])(
  "rechecks the source after losing the note lock race (%s)",
  async (change) => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    let remote: Draft = {
      ...draft("base"),
      rows: ["one", "two"].map((text, id) => ({ id, text, group: 0 })),
    };
    let attempts = 0;
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "load_preview_blocks") return remote;
      if (++attempts === 1) {
        remote = {
          ...remote, version: "v2",
          identity: change === "replacement" ? "other file" : remote.identity,
          rows: remote.rows.map((r, i) => i === (change === "same paragraph" ? 1 : 0)
            ? { ...r, text: "external" } : r),
        };
        throw "原笔记已变化或被替换；草稿已保留，请重新准备修改";
      }
      remote = { ...remote, rows: (args as Draft).rows };
    });
    const wanted = {
      ...remote, originalRows: remote.rows,
      rows: [remote.rows[0], { ...remote.rows[1], text: "local" }],
    };
    sync.queueEdit(target, wanted);
    await vi.advanceTimersByTimeAsync(10000);
    if (change === "other paragraph") {
      expect(attempts).toBe(2);
      expect(remote.rows.map(r => r.text)).toEqual(["external", "local"]);
      expect(sync.pendingDraft(target)).toBeUndefined();
    } else {
      expect(attempts).toBe(1);
      expect(sync.pendingDraft(target)).toEqual(wanted);
    }
  },
);
describe("双端编辑", () => {
  function richPage(label: string, title: string, destination = "block://original"): Draft {
    const markdown = "[" + label + "](" + destination + ")";
    return {
      identity: "page", version: markdown + title,
      base: [{ id: "link", markdown }, { id: "child", title }],
      rows: [
        { id: 0, text: markdown, group: null, moveGroup: 0, editKind: "rich",
          rich: { runs: [{ start: 1, end: 1 + label.length, marks: ["link"] }] } },
        { id: 1, text: title, group: null, moveGroup: 0, editKind: "pageTitle" },
      ],
    };
  }
  it("keeps the remote link target and offers local labels only on compatible markup", () => {
    const before = richPage("旧名称", "子页");
    const wanted = { ...before, rows: richPage("新名称更长", "子页").rows };
    for (const [target, allowLocal] of [["block://original", true], ["block://other", false]] as const) {
      const remote = richPage("来源文字", "子页", target);
      const conflict = mergeCraft(wanted, remote);
      expect(conflict.proposal.rows[0]).toEqual(remote.rows[0]);
      expect(conflict.draft.rows[0]).toEqual(wanted.rows[0]);
      expect(conflict.draft.conflicts?.link).toMatchObject({allowLocal, remoteRich: remote.rows[0].rich});
    }
    const merged = mergeCraft(wanted, richPage("旧名称", "外部改子页"));
    expect(merged.conflicted).toBe(false);
    expect(merged.proposal.rows[0]).toEqual(wanted.rows[0]);
    expect(merged.proposal.rows[1].text).toBe("外部改子页");
  });
  it("puts composed text on its acknowledged native ID after rows move and preserves other remote edits", () => {
    const start = richPage("第一次", "子页");
    const typed = {...start, rows: richPage("第二次输入", "子页").rows};
    const remote = richPage("第一次", "远端子页");
    const receipt = {...remote, base: [...remote.base!].reverse(),
      rows: [...remote.rows].reverse().map((row, id) => ({...row, id}))};
    const merged = mergeCraftComposition(start, typed, receipt);
    expect(merged.base).toBe(receipt.base);
    expect(merged.rows).toEqual([receipt.rows[0], {...typed.rows[0], id: 1}]);
    expect(merged.conflicts).toEqual({});
  });
  it("checks page-title receipts by ID and preserves typing while a rich edit is saving", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const t = { ...target, provider: "craft" as const };
    const base = richPage("旧", "子页");
    const first = { ...base, rows: richPage("改", "新标题").rows };
    let remote = base;
    const writes: string[][] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "load_craft_preview_blocks") return remote;
      const rows = (args as Draft).rows;
      writes.push(rows.map(r => r.text));
      remote = richPage(rows[0].text.slice(1, rows[0].text.indexOf("]")), rows[1].text);
      if (writes.length === 2) sync.queueEdit(t, { ...first, rows: richPage("改", "继续输入").rows });
    });
    sync.queueEdit(t, first);
    sync.syncNow(t);
    await vi.advanceTimersByTimeAsync(10000);
    expect(writes.map(rows => rows[1])).toEqual(["子页", "新标题", "继续输入"]);
    expect(remote.rows).toEqual(richPage("改", "继续输入").rows);
    expect(sync.pendingDraft(t)).toBeUndefined();
  });
  it("combines disjoint Chinese edits and identifies overlapping edits", () => {
    expect(mergeText("第一段结尾", "甲第一段结尾", "第一段结尾乙")).toBe(
      "甲第一段结尾乙",
    );
    expect(mergeText("正文", "甲", "乙")).toBeNull();
  });
  it("keeps a conflicting block and propagates the other block", () => {
    const page = {
      identity: "page",
      version: "a",
      base: [
        { id: "A", markdown: "一" },
        { id: "B", markdown: "二" },
      ],
      rows: [
        { id: 0, group: 0, text: "甲" },
        { id: 1, group: 0, text: "乙" },
      ],
    };
    const latest = {
      ...page,
      version: "b",
      base: [
        { id: "A", markdown: "丙" },
        { id: "B", markdown: "二" },
      ],
      rows: [
        { id: 0, group: 0, text: "丙" },
        { id: 1, group: 0, text: "二" },
      ],
    };
    const merged = mergeCraft(page, latest);
    expect(merged.proposal.rows.map((r) => r.text)).toEqual(["丙", "乙"]);
    expect(merged.draft.conflicts?.A).toEqual({
      base: "一",
      local: "甲",
      remote: "丙",
    });
  });
  it("coalesces typing, retains new input while awaiting acknowledgement", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    let release!: () => void;
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === "commit_preview_blocks")
        return new Promise<void>((r) => {
          release = r;
        });
      return draft("第二次", "v2");
    });
    sync.queueEdit(target, draft("第一次"));
    await vi.advanceTimersByTimeAsync(600);
    sync.queueEdit(target, draft("第二次"));
    await vi.advanceTimersByTimeAsync(999);
    expect(localStorage.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(localStorage.length).toBe(1);
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    sync.queueEdit(target, draft("第三次"));
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(sync.pendingDraft(target)?.rows[0].text).toBe("第三次");
    expect(sync.pendingDraft(target)?.version).toBe("v2");
  });
  it("resumes on startup and retries only the read after a confirmed write", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const d = draft("在线后保存");
    localStorage.setItem(
      "hub.preview-outbox." + sync.editKey(target),
      JSON.stringify({ target, draft: d, revision: 6 }),
    );
    vi.mocked(invoke)
      .mockResolvedValueOnce("ok")
      .mockRejectedValueOnce("读取超时")
      .mockResolvedValueOnce({ ...d, version: "v2" });
    sync.startPreviewSync();
    await vi.advanceTimersByTimeAsync(3501);
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).toEqual([
      "commit_preview_blocks",
      "load_preview_blocks",
      "load_preview_blocks",
    ]);
    expect(sync.pendingDraft(target)).toBeUndefined();
  });
  it("reads the Craft block back before retrying a lost response", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const t = { ...target, provider: "craft" as const };
    let remote = "旧段落",
      changes = 0;
    const snapshot = () => ({
      ...draft(remote, remote),
      base: [{ id: "native-A", markdown: remote }],
    });
    const edit = snapshot();
    edit.rows[0].text = "新段落";
    const events: string[] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      events.push(name);
      if (name === "load_craft_preview_blocks") return snapshot();
      const a = args as { proposal: { text: string }[] };
      if (remote !== a.proposal[0].text) {
        remote = a.proposal[0].text;
        changes++;
        throw Error("timeout after applying");
      }
    });
    sync.queueEdit(t, edit);
    await vi.advanceTimersByTimeAsync(6001);
    expect(changes).toBe(1);
    expect(events.slice(0, 3)).toEqual([
      "load_craft_preview_blocks",
      "commit_craft_preview_blocks",
      "load_craft_preview_blocks",
    ]);
    expect(sync.pendingDraft(t)).toBeUndefined();
  });
  it("checkpoints continuous input at five seconds and starts a batch by fifteen", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    vi.mocked(invoke).mockImplementation(() => new Promise(() => {}));
    for (let i = 0; i < 30; i++) {
      sync.queueEdit(target, draft(String(i)));
      await vi.advanceTimersByTimeAsync(500);
      if (i === 9) expect(localStorage.length).toBe(1);
      if (i < 29) expect(invoke).not.toHaveBeenCalled();
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

it("rebinds note byte offsets and preserves external edits in another paragraph", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const originalRows = [
    { id: 0, group: 0, text: "one" },
    { id: 5, group: 0, text: "two" },
  ];
  let remote = {
    identity: "file",
    version: "v2",
    rows: [
      { id: 0, group: 0, text: "longer one" },
      { id: 12, group: 0, text: "two" },
    ],
  };
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "load_preview_blocks") return remote;
    const sent = args as typeof remote;
    expect(sent.version).toBe("v2");
    expect(sent.rows.map((r) => r.id)).toEqual([0, 12]);
    remote = { ...remote, rows: sent.rows, version: "v3" };
  });
  sync.queueEdit(target, {
    identity: "file",
    version: "v1",
    originalRows,
    rows: [originalRows[0], { ...originalRows[1], text: "updated two" }],
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(remote.rows.map((r) => r.text)).toEqual(["longer one", "updated two"]);
  expect(sync.pendingDraft(target)).toBeUndefined();
});

it("recovers the remaining Craft move after a lost reply and process restart", async () => {
  vi.useFakeTimers();
  let sync = await import("./PreviewEditSync");
  const t = { ...target, provider: "craft" as const };
  let ids = ["A", "B", "C"];
  const snapshot = () => ({
    identity: "page",
    version: ids.join(""),
    base: ids.map((id) => ({ id, markdown: id })),
    rows: ids.map((text, id) => ({ id, text, group: 0 })),
  });
  let count = 0;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "load_craft_preview_blocks") return snapshot();
    const { rows } = args as ReturnType<typeof snapshot>;
    ids = rows.map((r) => ids[r.id]);
    if (++count === 1) throw Error("connection lost");
  });
  const base = snapshot();
  sync.queueEdit(t, { ...base, rows: base.rows.slice().reverse() });
  await vi.advanceTimersByTimeAsync(3000);
  expect(ids).toEqual(["C", "A", "B"]);
  vi.clearAllTimers();
  vi.resetModules();
  sync = await import("./PreviewEditSync");
  sync.startPreviewSync();
  await vi.advanceTimersByTimeAsync(500);
  expect(ids).toEqual(["C", "B", "A"]);
  expect(count).toBe(2);
  expect(sync.pendingDraft(t)).toBeUndefined();
});

it.each(["file", "replacement"])(
  "keeps a legacy successful write receipt when readback differs (%s)",
  async (identity) => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const wanted = draft("local");
    const key = "hub.preview-outbox." + sync.editKey(target);
    localStorage.setItem(
      key,
      JSON.stringify({
        target,
        revision: 8,
        draft: wanted,
        confirmed: wanted,
        confirmedRevision: 8,
      }),
    );
    vi.mocked(invoke).mockResolvedValue({
      ...draft("external", "v2"),
      identity,
    });
    sync.startPreviewSync();
    await vi.advanceTimersByTimeAsync(501);
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).toEqual([
      "load_preview_blocks",
    ]);
    expect(sync.pendingDraft(target)).toEqual(wanted);
    expect(JSON.parse(localStorage.getItem(key)!).confirmed).toEqual(wanted);
  },
);

describe("Craft protected write receipts", () => {
  const t = {...target, provider: "craft" as const};
  function source(root = "文档", label = "旧", child = "子页", style = "h2", nested = "保留") : Draft {
    const md = "**" + label + "**";
    const base = [
      {id: "page", type: "page", title: root, markdown: root, __axisPageTitle: true},
      {id: "heading", type: "text", markdown: md, textStyle: style, decorations: {color: "purple"}},
      {id: "child", type: "page", title: child, content: [{id: "nested", markdown: nested}]}
    ];
    return {identity: "page", layoutVersion: 2, version: JSON.stringify(base), base, rows: [
      {id: 0, group: null, text: root, editKind: "pageTitle"},
      {id: 1, group: null, text: md, editKind: "rich", rich: {runs: [{start: 2, end: 2 + label.length, marks: ["bold"]}]}},
      {id: 2, group: null, text: child, editKind: "pageTitle"},
    ]};
  }
  it.each([
    ["returned", "heading"], ["lost", "child"], ["lost", "page"], ["native conflict", "page"]
  ])("preserves the protected baseline and requires a decision after %s for %s", async (receipt, id) => {
    vi.useFakeTimers();
    let sync = await import("./PreviewEditSync");
    const base = source();
    const values = [id === "page" ? "新文档" : "文档", id === "heading" ? "新" : "旧", id === "child" ? "新子页" : "子页"] as const;
    const wanted = {...base, rows: source(...values).rows};
    let remote = base;
    let writes = 0;
    vi.mocked(invoke).mockImplementation(async name => {
      if (name === "load_craft_preview_blocks") return remote;
      writes++;
      remote = source(...values, id === "heading" ? "h3" : "h2", id === "heading" ? "保留" : "子树变化");
      if (receipt === "lost") throw Error("connection lost");
      if (receipt === "native conflict") throw Error("冲突：写回后 Craft 原生结构变化，草稿已保留");
    });
    sync.queueEdit(t, wanted);
    sync.syncNow(t);
    await vi.advanceTimersByTimeAsync(100);
    if (receipt !== "returned") {
      vi.clearAllTimers();
      vi.resetModules();
      sync = await import("./PreviewEditSync");
      sync.startPreviewSync();
      await vi.advanceTimersByTimeAsync(1100);
    }
    expect(sync.getSyncSnapshot(t).phase).toBe("conflict");
    expect(sync.pendingDraft(t)?.conflicts?.[id]).toMatchObject({protectedStructure: true, allowLocal: false});
    sync.refreshPausedCraft(t);
    await vi.advanceTimersByTimeAsync(100);
    expect(sync.pendingDraft(t)?.conflicts?.[id]?.protectedStructure).toBe(true);
    expect(writes).toBe(1);
    const saved = sync.pendingDraft(t)!;
    sync.queueEdit(t, {...saved, conflicts: {}, rows: remote.rows});
    sync.syncNow(t);
    await vi.advanceTimersByTimeAsync(100);
    expect(sync.pendingDraft(t)).toBeUndefined();
    expect(writes).toBe(1);
  });
  it("recognizes subsequent authorized sibling edits after confirming a root title", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const base = source();
    const wanted = {...base, rows: source("新文档", "新", "新子页").rows};
    let remote = base;
    let writes = 0;
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "load_craft_preview_blocks") return remote;
      const rows = (args as Draft).rows;
      remote = source(rows[0].text, rows[1].text.slice(2, -2), rows[2].text);
      writes++;
    });
    sync.queueEdit(t, wanted);
    sync.syncNow(t);
    await vi.advanceTimersByTimeAsync(500);
    expect(writes).toBe(3);
    expect(sync.getSyncSnapshot(t).phase).toBe("synced");
  });
  it("checks protected fields when resuming an already acknowledged receipt", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const base = source(), ack = source("新文档", "新", "新子页");
    const wanted = {...base, rows: ack.rows};
    const key = "hub.preview-outbox." + sync.editKey(t);
    localStorage.setItem(key, JSON.stringify({target: t, revision: 1, draft: wanted, confirmedRevision: 1,
      confirmed: ack, confirmedIntent: wanted, confirmedTextIds: ["page", "heading", "child"]}));
    vi.mocked(invoke).mockResolvedValue(source("新文档", "新", "新子页", "h3", "已丢失"));
    sync.startPreviewSync();
    await vi.advanceTimersByTimeAsync(1000);
    const conflicts = sync.pendingDraft(t)?.conflicts;
    expect(Object.keys(conflicts ?? {}).sort()).toEqual(["child", "heading", "page"]);
    expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "commit_craft_preview_blocks")).toBe(false);
  });
  it("checks an old root receipt against pre-write children even when its saved readback already lost content", async () => {
    vi.useFakeTimers();
    const sync = await import("./PreviewEditSync");
    const before = source(), intended = source("新文档");
    const wanted = {...before, rows: intended.rows};
    const damaged = source("新文档", "旧", "子页", "h2", "已丢失");
    localStorage.setItem("hub.preview-outbox." + sync.editKey(t), JSON.stringify({
      target: t, revision: 1, draft: wanted, confirmedRevision: 1, confirmed: damaged,
      confirmedIntent: wanted, confirmedTextIds: ["page"],
    }));
    vi.mocked(invoke).mockResolvedValue(damaged);
    sync.startPreviewSync();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.pendingDraft(t)?.conflicts?.page).toMatchObject({protectedStructure: true, allowLocal: false});
  });
});
