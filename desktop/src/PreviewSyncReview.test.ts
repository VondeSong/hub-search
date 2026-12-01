// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { Draft } from "./PreviewEditSync";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const obsidian = { provider: "obsidian" as const, libraryId: "vault", documentId: "file", pageId: "file" };
const craft = { ...obsidian, provider: "craft" as const };
function note(a: string, b: string, version: string): Draft {
  return { identity: "file", version, rows: [
    { id: 0, text: a, group: 0 },
    { id: a.length + 2, text: b, group: 0 },
  ] };
}
function editFirst(base: Draft, text: string) {
  return { ...base, originalRows: base.rows, rows: [{ ...base.rows[0], text }, ...base.rows.slice(1)] };
}
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetModules();
  vi.resetAllMocks();
  localStorage.clear();
});

it("retries a proven pre-write sharing violation once the Obsidian file is released", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const base = note("Alpha", "Beta", "base");
  let remote = base;
  let commits = 0;
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "load_preview_blocks") return remote;
    commits++;
    if (commits === 1) throw "笔记正在被其他程序使用，请关闭该文件的占用后重试";
    remote = note("Alpha revised", "Beta", "saved");
    return { version: "saved", indexFlushed: true };
  });
  sync.queueEdit(obsidian, editFirst(base, "Alpha revised"));
  sync.syncNow(obsidian);
  await vi.advanceTimersByTimeAsync(50);
  expect(sync.getSyncSnapshot(obsidian).phase).toBe("retry_scheduled");
  await vi.advanceTimersByTimeAsync(10000);
  expect({
    commits, phase: sync.getSyncSnapshot(obsidian).phase,
    text: remote.rows[0].text,
  }).toEqual({ commits: 2, phase: "synced", text: "Alpha revised" });
});

it("does not offer a positional manual proposal that can erase a reordered Obsidian paragraph", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const base = note("Alpha", "Beta", "base");
  let remote = note("Beta", "Alpha", "reordered");
  let commitCount = 0;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "load_preview_blocks") return remote;
    commitCount++;
    const rows = (args as Draft).rows;
    remote = note(rows[0].text, rows[1].text, "saved");
    return {version: "saved", indexFlushed: true};
  });
  sync.queueEdit(obsidian, editFirst(base, "Alpha revised"));
  sync.syncNow(obsidian);
  await vi.advanceTimersByTimeAsync(100);
  expect(sync.getSyncSnapshot(obsidian).phase).toBe("conflict");
  const review = await sync.reviewNoteRecovery(obsidian);
  expect(review.merged).toBeUndefined();
  expect(review).not.toHaveProperty("manual");
  expect(() => sync.applyNoteRecovery(obsidian, {...review, merged: remote})).toThrow();
  expect({ commits: commitCount, texts: remote.rows.map(row => row.text) })
    .toEqual({ commits: 0, texts: ["Beta", "Alpha"] });
});

it("exposes a Craft conflict for adjudication when the block changes after the write receipt", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const page = (text: string): Draft => ({
    identity: "page", version: text, base: [{ id: "native", markdown: text }],
    rows: [{ id: 0, text, group: 0 }],
  });
  const base = page("Alpha");
  let remote = base;
  let commits = 0;
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "load_craft_preview_blocks") return remote;
    commits++;
    remote = page("Remote revised");
  });
  sync.queueEdit(craft, { ...base, rows: [{ ...base.rows[0], text: "Local revised" }] });
  sync.syncNow(craft);
  await vi.advanceTimersByTimeAsync(4000);
  expect(sync.pendingDraft(craft)?.rows[0].text).toBe("Local revised");
  expect({ commits, phase: sync.getSyncSnapshot(craft).phase, adjudicable: sync.getSyncSnapshot(craft).hasCraftConflicts })
    .toEqual({ commits: 1, phase: "conflict", adjudicable: true });
  const pending = sync.pendingDraft(craft)!;
  expect(pending.conflicts?.native).toEqual({base:"Alpha", local:"Local revised", remote:"Remote revised"});
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "load_craft_preview_blocks") return remote;
    commits++;
    remote = page("Chosen");
  });
  sync.queueEdit(craft, {...pending, conflicts:{}, rows:[{...pending.rows[0], text:"Chosen"}]});
  await vi.advanceTimersByTimeAsync(4000);
  expect([commits, remote.version, sync.getSyncSnapshot(craft).phase]).toEqual([2, "Chosen", "synced"]);
});
it.each([true, false])("verifies an uncertain write before retrying (with original rows %s)", async hasBaseline => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const base = note("Alpha", "Beta", "base");
  const draft = editFirst(base, "Revised");
  let writes = 0;
  vi.mocked(invoke).mockImplementation(async name => {
    if (name === "load_preview_blocks") return base;
    writes++;
    throw Error("write acknowledgement unavailable");
  });
  sync.queueEdit(obsidian, {...draft, originalRows: hasBaseline ? base.rows : undefined});
  sync.syncNow(obsidian);
  await vi.advanceTimersByTimeAsync(12000);
  expect(writes).toBe(1);
  expect(sync.getSyncSnapshot(obsidian).phase).toBe("conflict");
  expect(sync.pendingDraft(obsidian)?.rows[0].text).toBe("Revised");
});

it("emits a version once per change and recognizes an external revert", async () => {
  const sync = await import("./PreviewEditSync");
  expect(sync.observeVersion(craft, "saved")).toBe(true);
  expect(sync.observeVersion(craft, "saved")).toBe(false);
  expect(sync.observeVersion(craft, "external")).toBe(true);
  expect(sync.observeVersion(craft, "saved")).toBe(true);
});

it("recovers the three versions of a confirmed Craft write across a restart", async () => {
  vi.useFakeTimers();
  const sync = await import("./PreviewEditSync");
  const page = (text:string): Draft => ({identity:"page", version:text, base:[{id:"native",markdown:text}], rows:[{id:0,text,group:0}]});
  const original = page("Baseline");
  const local = {...original, rows:page("Local").rows};
  localStorage.setItem("hub.preview-outbox." + sync.editKey(craft), JSON.stringify({
    target:craft, revision:1, draft:local, confirmed:page("Local"), confirmedIntent:local, confirmedRevision:1, confirmedTextIds:["native"]
  }));
  vi.mocked(invoke).mockResolvedValue(page("External"));
  sync.startPreviewSync();
  await vi.advanceTimersByTimeAsync(1000);
  expect(sync.pendingDraft(craft)?.conflicts?.native).toEqual({base:"Baseline", local:"Local", remote:"External"});
  expect(vi.mocked(invoke).mock.calls.map(([name])=>name)).toEqual(["load_craft_preview_blocks"]);
});
