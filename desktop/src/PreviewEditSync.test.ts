// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { mergeCraft, mergeText } from "./PreviewCraftMerge";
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
describe("双端编辑", () => {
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
