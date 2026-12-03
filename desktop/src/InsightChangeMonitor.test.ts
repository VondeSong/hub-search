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
const prefsKey = "hub.insights.gallery.preferences.v1";
const progressKey = "hub.insights.auto-discover.progress.v1";
const editedLens = {id: "weekly-review", baseId: "weekly-review", category: "review", name: "核对班次",
  description: "", prompt: "这次改道会影响我的返程吗？", recommendedSkills: ["compare-routes"]};

function originalReview(result: "found" | "noFinding" | "incomplete" | "different") {
  const original = invoke.getMockImplementation()!;
  const target = {id:"original-finding",workId:"original-work",rowRevision:3,workRevision:8};
  let requestId = "", ran = false, saved = false;
  run.mockImplementation(async (id:string) => {if(id===target.workId) ran=true;else tried=true;});
  invoke.mockImplementation(async (cmd,p) => {
    const args = p.args;
    if (args.action === "insightDiscoveryPrepare" && args.id === target.workId) {
      requestId=args.operationId;
      return {workId:target.workId};
    }
    if (args.action==="status" && args.id===target.workId) return {work:{id:target.workId},lifecycle:{runsUsed:3}};
    if (args.action==="insightDiscoveryRead" && args.id===target.workId) return {
      config:{operationId:requestId},turnAttempted:ran,discoveryOutcome:ran?(result==="different"?"found":result):null,
      results:ran?{origin:{deliveryRecordId:"original-fixed-result",deliveryHash:"original-hash"},
        candidates:[{findingPointer:"/report/findings/0",eligibility:"verifiedSources",...(result==="different"?{}:{reviewTarget:target})}]}:null,
    };
    if (args.action==="insightOperation") return {committed:saved};
    if (args.action==="insightUpdate") {saved=true;throw Error("保存回执未送达");}
    const response = await original(cmd,p);
    if(args.action==="insightDiscoveryRead" && args.id==="work") {
      // The source proposal still belongs to the requesting batch, even after
      // another work has received a formal review request.
      response.config.operationId=requests("insightDiscoveryPrepare").find(r=>!r.id)?.operationId;
      for(const row of response.results?.candidates??[]) row.reviewTarget=target;
    }
    return response;
  });
  return target;
}

it("re-checks a correction in its owning work and recovers the saved revision without another write", async () => {
  const target=originalReview("found");
  await check();await check();outcome="found";
  expect(await check()).toBe("more");
  expect(await check()).toBe("running");
  expect(requests("insightDiscoveryPrepare")[1]).toMatchObject({id:target.workId,targetInsightId:target.id,targetRevision:3,expectedRevision:8,searchScope:scope});
  expect(requests("insightDiscoveryPrepare")[1]).not.toHaveProperty("lensHints");
  expect(run.mock.calls.map(c=>c[0])).toEqual(["work",target.workId]);
  await check();await check();await check();await check();
  expect(requests("insightUpdate")).toHaveLength(1);
  expect(requests("insightUpdate")[0]).toMatchObject({id:target.workId,insightId:target.id,expectedRevision:3,deliveryRecordId:"original-fixed-result",reviewOutcome:"revise"});
  expect(requests("insightOperation")).toHaveLength(2);
  expect(requests("insightImport")).toHaveLength(0);
  expect(requests("insightDiscoveryPrepare")).toHaveLength(2);
});

it.each(["noFinding","incomplete","different"] as const)("leaves the original version intact after the second investigation returns %s",async result=>{
  originalReview(result);
  await check();await check();outcome="found";
  await check();await check();await check();await check();
  expect(requests("insightImport")).toHaveLength(0);
  expect(requests("insightUpdate")).toHaveLength(0);
  if(result==="noFinding") expect(discoveryNotice(scope)).toBeUndefined();
  else expect(discoveryNotice(scope)).toBeTruthy();
});

it("drops a late original-work response after observation is disabled or its scope changes",async ()=>{
  const target=originalReview("found");
  await check();await check();outcome="found";await check();
  const old=invoke.getMockImplementation()!;
  let finish!:(v:unknown)=>void;
  invoke.mockImplementation((cmd,p)=>p.args.action==="status"&&p.args.id===target.workId
    ? new Promise(resolve=>{finish=resolve;}) : old(cmd,p));
  let valid=true;
  const pending=checkInsightChanges(scope,()=>valid);
  await vi.waitFor(()=>expect(finish).toBeTypeOf("function"));
  valid=false;
  finish({work:{id:target.workId},lifecycle:{runsUsed:10}});
  expect(await pending).toBe("idle");
  expect(run.mock.calls.map(c=>c[0])).toEqual(["work"]);
  expect(requests("insightUpdate")).toHaveLength(0);
});

it("keeps a concurrent edit and consumes the conflicting proposal without inserting another card",async ()=>{
  originalReview("found");
  const old=invoke.getMockImplementation()!;
  invoke.mockImplementation((cmd,p)=>p.args.action==="insightUpdate"?
    Promise.reject(Error("发现已更新，请刷新并核对；未自动覆盖")):old(cmd,p));
  await check();await check();outcome="found";await check();await check();await check();await check();await check();await check();
  expect(requests("insightUpdate")).toHaveLength(1);
  expect(requests("insightImport")).toHaveLength(0);
  expect(discoveryNotice(scope)).toContain("未覆盖");
});

it("moves on when the original investigation has no remaining run budget",async ()=>{
  const target=originalReview("found");
  const old=invoke.getMockImplementation()!;
  invoke.mockImplementation((cmd,p)=>p.args.action==="status" && p.args.id===target.workId?
    Promise.resolve({work:{id:target.workId},lifecycle:{runsUsed:12,executionModes:{quick:false}}}):old(cmd,p));
  await check();await check();outcome="found";await check();await check();await check();await check();
  expect(run.mock.calls.map(c=>c[0])).toEqual(["work"]);
  expect(requests("insightUpdate")).toHaveLength(0);
  expect(discoveryNotice(scope)).toContain("额度");
});

it("does not write when a saved-operation lookup returns after a scope change",async ()=>{
  originalReview("found");
  await check();await check();outcome="found";await check();await check();await check();
  const old=invoke.getMockImplementation()!;
  let finish!:(v:unknown)=>void;
  invoke.mockImplementation((cmd,p)=>p.args.action==="insightOperation"?
    new Promise(resolve=>{finish=resolve;}):old(cmd,p));
  let valid=true;
  const pending=checkInsightChanges(scope,()=>valid);
  await vi.waitFor(()=>expect(finish).toBeTypeOf("function"));
  valid=false;
  finish({committed:false});
  expect(await pending).toBe("idle");
  expect(requests("insightUpdate")).toHaveLength(0);
});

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

it("includes edited and unfeatured lenses in the existing change request regardless of featured order", async () => {
  const copy = {...editedLens, id: "custom-return", name: "末班车", prompt: "还能赶上末班车吗？", recommendedSkills: []};
  const rows = [];
  outcome = "noFinding";
  for (const featured of [[], ["custom-return", "weekly-review"]]) {
    localStorage.removeItem(progressKey);
    localStorage.setItem(prefsKey, JSON.stringify({changes: [editedLens, copy], featured}));
    await check();
    expect(await check()).toBe("idle");
    const request = requests("insightDiscoveryPrepare").pop();
    expect(request).toEqual({action: "insightDiscoveryPrepare", operationId: expect.any(String), question:
      "看看这些变化，和我正在做的事有什么值得知道的联系？自行决定去哪里查、何时停。", searchScope: scope, changeClues: changes, lensHints: expect.any(Array)});
    rows.push(request.lensHints);
  }
  expect(rows[1]).toEqual(rows[0]);
  expect(rows[0]).toContainEqual([editedLens.name, editedLens.prompt, "compare-routes"]);
  expect(rows[0]).toContainEqual([copy.name, copy.prompt]);
  expect(rows[0]).toContainEqual(["上次的经验", expect.any(String)]);
  expect(rows[0].flat()).not.toContain("回看这几次");
});

it("editing a lens neither enables observation nor creates a change batch on a silent source", async () => {
  vi.useFakeTimers();
  setAutoDiscoveryEnabled(false);
  const stop = startInsightChangeMonitor(() => scope);
  try {
    localStorage.setItem(prefsKey, JSON.stringify({changes: [editedLens]}));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(invoke).not.toHaveBeenCalled();
    setAutoDiscoveryEnabled(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests("insightChanges")).toHaveLength(1);
    localStorage.removeItem(prefsKey);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(requests("insightChanges")).toHaveLength(1);
    expect(requests("insightDiscoveryPrepare")).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  } finally {stop();}
});

it("replays the journalled lens data after a lost prepare even when preferences have changed", async () => {
  localStorage.setItem(prefsKey, JSON.stringify({changes: [editedLens]}));
  await check();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, payload) => payload.args.action === "insightDiscoveryPrepare" ?
    Promise.reject(Error("回执未送达")) : original(command, payload));
  await check();
  localStorage.removeItem(prefsKey);
  invoke.mockImplementation(original);
  await check();
  const prepares = requests("insightDiscoveryPrepare");
  expect(prepares).toHaveLength(2);
  expect(prepares[0].lensHints).toContainEqual([editedLens.name, editedLens.prompt, "compare-routes"]);
  expect(prepares[1]).toEqual(prepares[0]);
  expect(run).toHaveBeenCalledOnce();
});

it("replays pre-upgrade batches without adding new fields and tolerates unreadable optional preferences", async () => {
  await check();
  const old = JSON.parse(localStorage.getItem(progressKey)!);
  old.pending = {changes, operationId: "old-prepare"};
  localStorage.setItem(progressKey, JSON.stringify(old));
  localStorage.setItem(prefsKey, JSON.stringify({changes: [editedLens]}));
  await check();
  expect(requests("insightDiscoveryPrepare")[0]).not.toHaveProperty("lensHints");
  outcome = "noFinding";
  await check();
  localStorage.removeItem(progressKey);
  localStorage.setItem(prefsKey, "{broken");
  await check(); await check();
  expect(requests("insightDiscoveryPrepare")[1]).not.toHaveProperty("lensHints");
  expect(localStorage.getItem(prefsKey)).toBe("{broken");
  expect(requests("insightImport")).toHaveLength(0);
});

it("bounds each batch and reaches later custom lenses on real changes using the host's admitted row count", async () => {
  const copies = Array.from({length: 40}, (_, i) => ({...editedLens, id: "copy-" + i, name: "线路" + i,
    prompt: "🌿".repeat(2000), recommendedSkills: ["bad name", "a".repeat(65), "compare", "compare", "trace", "check", "extra"]}));
  localStorage.setItem(prefsKey, JSON.stringify({changes: copies}));
  const original = invoke.getMockImplementation()!;
  let checkpoint = 0;
  invoke.mockImplementation((command, payload) => {
    if (payload.args.action === "insightChanges" && payload.args.checkpoint)
      return {baseline: false, checkpoint: String(++checkpoint), changes, remaining: 0};
    if (payload.args.action === "insightDiscoveryPrepare") return {workId: "work", config: {lensHintCount: 4}};
    return original(command, payload);
  });
  outcome = "noFinding";
  await check();
  const admitted = new Set<string>();
  for (let i = 0; i < copies.length / 4; i++) {
    await check();
    const rows: string[][] = requests("insightDiscoveryPrepare").pop().lensHints;
    expect(rows.reduce((sum, row) => sum + 1 + Array.from(JSON.stringify(row)).length, 0)).toBeLessThanOrEqual(1024);
    for (const [name, prompt, ...skills] of rows.slice(0, 4)) {
      admitted.add(name);
      expect(prompt).toBe("🌿".repeat(95) + "…");
      expect(skills).toEqual(["compare", "trace", "check"]);
    }
  }
  expect([...admitted]).toEqual(copies.map(copy => copy.name));
  expect(requests("insightImport")).toHaveLength(0);
});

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
