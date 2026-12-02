// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {checkInsightChanges, discoveryNotice, setAutoDiscoveryEnabled, startInsightChangeMonitor} from "./InsightChangeMonitor";

const {invoke, run, listen, emitTo} = vi.hoisted(() => ({invoke: vi.fn(), run: vi.fn(), listen: vi.fn(async () => () => {}), emitTo: vi.fn(async () => {})}));
vi.mock("@tauri-apps/api/core", () => ({invoke}));
vi.mock("@tauri-apps/api/event", () => ({listen, emitTo}));
vi.mock("./InsightDiscovery", () => ({startDiscoveryRun: run}));
const scope = {libraryIds: ["周末"]};
const changes = [{kind: "changed", locator: {kind: "note", libraryId: "周末", documentId: "公交", pageId: null}, fingerprint: "周六改道"}];
let outcome: string | null, tried: boolean, failedImport: boolean, page: number;
const requests = (action: string) => invoke.mock.calls.map(([, p]) => p.args).filter(args => args.action === action);
const check = () => checkInsightChanges(scope, () => true);

beforeEach(() => {
  localStorage.clear(); invoke.mockReset(); run.mockReset(); emitTo.mockClear(); outcome = null; tried = false; failedImport = false; page = 0;
  setAutoDiscoveryEnabled(true);
  invoke.mockImplementation(async (command, {args}) => {
    expect(command).toBe("agent_investigation");
    switch (args.action) {
      case "insightChanges":
        page++;
        return args.checkpoint === "first" ? {baseline: false, checkpoint: "second", changes, remaining: 0} :
          {baseline: !args.checkpoint, checkpoint: args.checkpoint ?? "first", changes: [], remaining: 0};
      case "insightDiscoveryPrepare": return {workId: "work"};
      case "status": return {work: {id: "work", report: {summary: "原记录缺少发车时间。"}}, lifecycle: {runsUsed: Number(tried)}};
      case "insightDiscoveryRead": return {config: {operationId: requests("insightDiscoveryPrepare").pop()?.operationId}, discoveryOutcome: outcome, results: outcome === "found" ? {
        origin: {deliveryRecordId: "receipt", deliveryHash: "hash"},
        candidates: [{findingPointer: "/report/findings/0", eligibility: "verifiedSources"}],
      } : null};
      case "insightImport": if (failedImport) throw Error("保存回执未送达"); return {committed: true};
      default: throw Error(args.action);
    }
  });
  run.mockImplementation(async () => {tried = true;});
});
afterEach(() => {vi.useRealTimers();});

it("starts with a baseline and resumes the same batch across reloads and lost save receipts", async () => {
  expect(await check()).toBe("idle");
  expect(run).not.toHaveBeenCalled();
  expect(await check()).toBe("running");
  expect(requests("insightDiscoveryPrepare")[0]).toMatchObject({searchScope: scope, changeClues: changes});
  expect(run).toHaveBeenCalledOnce();
  outcome = "found"; failedImport = true;
  await check();
  expect(discoveryNotice(scope)).toContain("回执");
  failedImport = false; await check(); await check();
  expect(requests("insightImport")).toHaveLength(2);
  expect(requests("insightImport")[1]).toEqual(requests("insightImport")[0]);
  expect(emitTo).toHaveBeenCalledExactlyOnceWith("main", "agent-work-updated", {workId: "work", eventCategory: "insightSaved"});
  expect(requests("insightDiscoveryPrepare")).toHaveLength(1);
  expect(run).toHaveBeenCalledOnce();
  expect(discoveryNotice(scope)).toBeUndefined();
  expect(page).toBe(3);
});

it.each(["noFinding", "incomplete"])("finishes %s without an import and records only an incomplete explanation", async kind => {
  await check(); await check(); outcome = kind; await check(); await check();
  expect(requests("insightImport")).toEqual([]);
  expect(discoveryNotice(scope)).toBe(kind === "incomplete" ? "本轮核对未完成，可以打开原调查查看原因。" : undefined);
  expect(discoveryNotice({libraryIds: ["工作"]})).toBeUndefined();
  expect(run).toHaveBeenCalledOnce();
});

it("disabling monitoring while a change page is outstanding cannot start a work or import", async () => {
  vi.useFakeTimers();
  let resolve!: (value: unknown) => void;
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, payload) => payload.args.action === "insightChanges" && payload.args.checkpoint ?
    new Promise(r => {resolve = r;}) : original(command, payload));
  const stop = startInsightChangeMonitor(() => scope);
  try {
    await vi.advanceTimersByTimeAsync(100);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10_100);
    setAutoDiscoveryEnabled(false);
    resolve({baseline: false, checkpoint: "new", changes, remaining: 0});
    await vi.advanceTimersByTimeAsync(3000);
    expect(requests("insightDiscoveryPrepare")).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
    setAutoDiscoveryEnabled(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests("insightChanges").pop()).not.toHaveProperty("checkpoint");
  } finally {stop();}
});

it("keeps the first scheduled check during frequent events, and checks silent sources while the window stays open", async () => {
  vi.useFakeTimers();
  const stop = startInsightChangeMonitor(() => scope);
  try {
    await vi.advanceTimersByTimeAsync(50);
    for (let i = 0; i < 12; i++) {
      window.dispatchEvent(new Event("hub:preview-blocks-committed"));
      await vi.advanceTimersByTimeAsync(900);
    }
    expect(run).toHaveBeenCalledOnce();
    outcome = "noFinding";
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 12_000);
    expect(page).toBeGreaterThanOrEqual(3);
    expect(run).toHaveBeenCalledOnce();
  } finally {stop();}
});

it("shows that an expired observation interval was skipped and establishes a fresh baseline", async () => {
  await check();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, payload) => payload.args.action === "insightChanges" && payload.args.checkpoint ?
    Promise.reject(Error("变化基线已失效或资料范围已改变，请建立新基线")) : original(command, payload));
  await check();
  expect(discoveryNotice(scope)).toContain("重新开始观察");
  expect(run).not.toHaveBeenCalled();
});

it.each([
  "该事项的来源授权已撤回，不能读取洞察候选",
  "调查不存在",
  "资料范围已改变，请重新选择资料并核对；旧内容已隐藏",
  "原分析已收到其他问题，请重新准备本次发现，避免把其他答复当作本次结果",
  "another discovery",
])("continues with later changes when the old work is conclusively gone or superseded: %s", async reason => {
  await check(); await check();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, payload) => {
    if (payload.args.action === "insightDiscoveryRead") {
      if (reason !== "another discovery") throw Error(reason);
      return {config: {operationId: "manual"}, discoveryOutcome: "found", results: {}};
    }
    return original(command, payload);
  });
  await check();
  expect(discoveryNotice(scope)).toContain("后续变化");
  expect(requests("insightImport")).toHaveLength(0);
  await check();
  expect(requests("insightChanges").pop()).toMatchObject({checkpoint: "second"});
  expect(requests("insightDiscoveryPrepare")).toHaveLength(1);
  expect(run).toHaveBeenCalledOnce();
});

it.each(["database is locked", "这次调查使用的资料库已停用或不可访问"])("retains the exact batch across a retryable read failure: %s", async reason => {
  await check(); await check();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, payload) => payload.args.action === "insightDiscoveryRead" ?
    Promise.reject(Error(reason)) : original(command, payload));
  await check();
  invoke.mockImplementation(original);
  outcome = "found"; await check();
  expect(requests("insightChanges")).toHaveLength(2);
  expect(requests("insightDiscoveryPrepare")).toHaveLength(1);
  expect(requests("insightImport")).toHaveLength(1);
  expect(run).toHaveBeenCalledOnce();
});

it("retries an ambiguous prepare reply with the original identity and closes a confirmed terminal receipt", async () => {
  await check();
  const original = invoke.getMockImplementation()!;
  let answer: unknown = {};
  invoke.mockImplementation((command, payload) => payload.args.action === "insightDiscoveryPrepare" ?
    Promise.resolve(answer) : original(command, payload));
  await check();
  expect(requests("insightDiscoveryPrepare")).toHaveLength(1);
  answer = {prepareState: "committedUnavailable", workId: "work"};
  await check();
  const prepares = requests("insightDiscoveryPrepare");
  expect(prepares).toHaveLength(2);
  expect(prepares[1]).toEqual(prepares[0]);
  await check();
  expect(requests("insightChanges").pop()).toMatchObject({checkpoint: "second"});
  expect(run).not.toHaveBeenCalled();
});

it("reads the committed delivery after observing the run finish and never reads a running delivery", async () => {
  await check(); await check();
  const original = invoke.getMockImplementation()!;
  let active = true;
  let finishStatus: (() => void) | undefined;
  invoke.mockImplementation(async (command, payload) => {
    if (payload.args.action === "status") {
      if (active) return {work: {id: "work"}, runActive: true};
      await new Promise<void>(resolve => {finishStatus = resolve;});
      outcome = "found";
    }
    return original(command, payload);
  });
  const readsBefore = requests("insightDiscoveryRead").length;
  expect(await check()).toBe("running");
  expect(requests("insightDiscoveryRead")).toHaveLength(readsBefore);
  active = false;
  const pass = check();
  await vi.waitFor(() => expect(finishStatus).toBeTypeOf("function"));
  expect(requests("insightDiscoveryRead")).toHaveLength(readsBefore);
  finishStatus!();
  await pass;
  expect(requests("insightImport")).toHaveLength(1);
  expect(run).toHaveBeenCalledOnce();
});
