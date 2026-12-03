import {invoke} from "@tauri-apps/api/core";
import {emitTo, listen} from "@tauri-apps/api/event";
import {lifecycleRequest} from "./AgentLifecycle";
import {readObservationLenses} from "./InsightGalleryPreferences";
import type {startDiscoveryRun} from "./InsightDiscovery";
import type {InsightSearchScope} from "./InsightSearchScope";
import {insightSourceChanged, type InsightCandidates, type InsightReviewTarget} from "./InsightTypes";
import {flushUserProfileStorage, userProfileStorage} from "./UserProfileStorage";

const optIn = "hub.insights.auto-discover.enabled.v1";
const journal = "hub.insights.auto-discover.progress.v1";
export const scopeChanged = "hub:insight-discovery-scope";
export const progressChanged = "hub:insight-discovery-progress";
const question = "看看这些变化，和我正在做的事有什么值得知道的联系？自行决定去哪里查、何时停。";
type Status = Parameters<typeof startDiscoveryRun>[1];
type Change = {kind: string; locator: unknown; fingerprint?: string | null};
type Changes = {checkpoint: string; baseline: boolean; changes: Change[]; remaining: number};
type Review = {target: InsightReviewTarget; pointer: string; question: string; operationId: string; prepared?: boolean; save?: Record<string, unknown>};
type Batch = {changes: Change[]; operationId: string; lensHints?: string[][]; workId?: string; review?: Review; handled?: string[]; reviewNotice?: {text:string;workId:string}};
type Journal = {scope: string; checkpoint?: string; lensOffset?: number; pending?: Batch; notice?: string; noticeWork?: string; more?: boolean};
type View = {config: {operationId: string}; turnAttempted?: boolean | null; discoveryOutcome?: "found" | "noFinding" | "incomplete" | null; results: InsightCandidates | null};
// These exact reasons come from store::load, insights::work_on and discovery::read_on.
// An unavailable library, database or transport is retryable. Replaying prepare
// after a known hard deletion could recreate a work for the old batch.
const closedWorkReasons = new Set([
  "调查不存在", "该事项的来源授权已撤回，不能读取洞察候选",
  "资料范围已改变，请重新选择资料并核对；旧内容已隐藏", "这次调查的权限已改变，请按当前范围开始新的调查",
  "原分析已收到其他问题，请重新准备本次发现，避免把其他答复当作本次结果",
]);
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const call = <T,>(args: Record<string, unknown>) => invoke<T>("agent_investigation", {args});

function excerpt(value: string, limit: number) {
  const chars = Array.from(value.slice(0, 2 * limit + 1));
  if (chars.length > limit) chars.splice(limit - 1, chars.length, "…");
  // An imported unpaired UTF-16 surrogate cannot be transported by serde_json.
  return chars.join("").replace(/[\uD800-\uDFFF]/gu, "�");
}

function observationHints(offset: number) {
  const lenses = readObservationLenses();
  const rows: string[][] = [];
  // Leave room for the original question and the host's explanation within 1200 characters.
  let remaining = 1024;
  for (let i = 0; i < lenses.length; i++) {
    const lens = lenses[(offset + i) % lenses.length];
    const skills: string[] = [];
    for (const name of lens.recommendedSkills) {
      if (name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && !skills.includes(name)) skills.push(name);
      if (skills.length === 3) break;
    }
    const row = [excerpt(lens.name, 32), excerpt(lens.prompt, 96), ...skills];
    const cost = 1 + Array.from(JSON.stringify(row).replace(/\$/g, "\\u0024")).length;
    if (cost > remaining) break;
    rows.push(row);
    remaining -= cost;
  }
  return rows;
}

export const autoDiscoveryEnabled = () => userProfileStorage.getItem(optIn) === "true";
export function setAutoDiscoveryEnabled(value: boolean) {
  userProfileStorage.setItem(optIn, String(value));
  window.dispatchEvent(new Event(scopeChanged));
}
const keyOf = (s: InsightSearchScope) => JSON.stringify([[...s.libraryIds].sort(), [...(s.readingItemKeys ?? [])].sort()]);
function read(): Journal | undefined {
  try { return JSON.parse(userProfileStorage.getItem(journal) || "null") ?? undefined; }
  catch { return undefined; }
}
function write(value?: Journal) {
  if (value) userProfileStorage.setItem(journal, JSON.stringify(value));
  else userProfileStorage.removeItem(journal);
  window.dispatchEvent(new Event(progressChanged));
}
export function discoveryNotice(scope?: InsightSearchScope) {
  const record = read();
  return scope && autoDiscoveryEnabled() && record?.scope === keyOf(scope) ? record.notice : undefined;
}
export function discoveryNoticeWork(scope?: InsightSearchScope) {
  return discoveryNotice(scope) ? read()?.noticeWork : undefined;
}
async function stopWork(id: string, operation?: string) {
  const {lifecycle} = await call<Status>({action: "status", id});
  if (!lifecycle?.activeRunId) return;
  if (operation && (await call<View>({action:"insightDiscoveryRead",id})).config.operationId !== operation) return;
  await call({action: "cancel", id, ...lifecycleRequest(lifecycle, crypto.randomUUID())});
}

// A proposed change has to survive a second reading in the original work.
// Persist the exact write before sending it so a lost reply can be inspected
// even if the source or the head changes before the next poll.
async function reviewChange(state: Journal, scope: InsightSearchScope, current: () => boolean): Promise<"more" | "running" | "idle"> {
  const batch = state.pending!, review = batch.review!, target = review.target;
  function finish(notice?: string): "more" | "idle" {
    if (!current()) return "idle";
    (batch.handled ??= []).push(review.pointer);
    if (notice) batch.reviewNotice = {text:notice,workId:target.workId};
    delete batch.review;
    write(state);
    return "more";
  }
  if (review.save) {
    let acknowledged: {committed:boolean};
    try {
      acknowledged = await call({action: "insightOperation", operationId: review.save.operationId});
    } catch (error) {
      if (closedWorkReasons.has(errorText(error))) return finish("原事项已不可访问，未再写入，先前回执无法核对。");
      throw error;
    }
    if (!current()) return "idle";
    if (!acknowledged.committed) {
      try {
        const receipt = await call<{committed: boolean}>(review.save);
        if (!receipt?.committed) throw Error("原发现更新回执待核对");
      } catch (error) {
        if (closedWorkReasons.has(errorText(error)) || /发现已更新|来源当前不可访问|固定交付内容已改变|所选发现的依据当前不可采用|原发现不在本次可核对|出处已绑定其他发现/.test(errorText(error)))
          return finish("原发现或出处已改变，本次未覆盖原判断。");
        throw error;
      }
    }
    await emitTo("main", "agent-work-updated", {workId: target.workId, eventCategory: "insightSaved"}).catch(console.warn);
    return finish();
  }
  if (!review.prepared) {
    let prepared: {workId?: string; prepareState?: string};
    try {
      prepared = await call({action: "insightDiscoveryPrepare", operationId: review.operationId, id: target.workId,
        expectedRevision: target.workRevision, targetInsightId: target.id, targetRevision: target.rowRevision,
        question: review.question, searchScope: scope, changeClues: batch.changes});
    } catch (error) {
      if (errorText(error).startsWith("INSIGHT_PREPARE_REJECTED: ") || closedWorkReasons.has(errorText(error)))
        return finish("原调查或资料权限已改变，本次未更新原发现。");
      throw error;
    }
    if (!current()) return "idle";
    if (["conflict","committedUnavailable","superseded"].includes(prepared.prepareState ?? ""))
      return finish("原调查已有其他进展，本次未覆盖原判断。");
    if (prepared.workId !== target.workId) throw Error("原调查的复核回执待确认");
    review.prepared = true;
    write(state);
  }
  let status: Status, result: View;
  try {
    status = await call<Status>({action:"status",id:target.workId});
    if (!current()) return "idle";
    if (status.runActive || status.lifecycle?.activeRunId) return "running";
    result = await call<View>({action:"insightDiscoveryRead",id:target.workId});
  } catch (error) {
    if (closedWorkReasons.has(errorText(error))) return finish("原调查已有其他进展，本次未覆盖原判断。");
    throw error;
  }
  if (!current()) return "idle";
  if (result.config.operationId !== review.operationId) return finish("原调查已收到其他问题，本次未更新原发现。");
  if (result.discoveryOutcome === "noFinding") return finish();
  if (result.discoveryOutcome === "found") {
    const candidate = result.results?.candidates[0];
    if (result.results?.candidates.length !== 1 || candidate?.eligibility !== "verifiedSources" ||
        candidate.reviewTarget?.id !== target.id || candidate.reviewTarget.rowRevision !== target.rowRevision)
      return finish("本次未能核实唯一的原发现与变更依据，原判断保持原版。");
    review.save = {action:"insightUpdate", id:target.workId, insightId:target.id, expectedRevision:target.rowRevision,
      operationId:review.operationId + "-save", deliveryRecordId:result.results.origin.deliveryRecordId,
      deliveryHash:result.results.origin.deliveryHash, findingPointer:candidate.findingPointer,
      confirmDependencies:true, reviewOutcome:"revise"};
    write(state);
    return "more";
  }
  if (result.discoveryOutcome === "incomplete" || result.turnAttempted || status.lifecycle?.requiresExplicitResume)
    return finish("本次没有查完原发现的变更，未自动更新。");
  if (status.lifecycle?.executionModes?.quick === false)
    return finish("原调查当前没有可用的调查额度，未自动更新。");
  const {startDiscoveryRun} = await import("./InsightDiscovery");
  if (current()) {
    try {await startDiscoveryRun(target.workId,status);}
    finally {
      if (!current() && (!autoDiscoveryEnabled() || read()?.pending?.review?.operationId !== review.operationId))
        await stopWork(target.workId,review.operationId).catch(console.warn);
    }
  }
  return "running";
}

// The caller serializes passes. A journal is flushed before the first work or
// import can be created. A lost receipt is replayed with the same operation ID.
export async function checkInsightChanges(scope: InsightSearchScope, current: () => boolean): Promise<"idle" | "running" | "more"> {
  const key = keyOf(scope);
  const previous = read();
  const state: Journal = previous?.scope === key ? previous : {scope: key};
  function closeBatch(): "more" | "idle" {
    if (!current()) return "idle";
    delete state.pending;
    delete state.noticeWork;
    state.notice = "原调查已结束或资料授权已改变，将继续留意后续变化。";
    write(state);
    return state.more ? "more" : "idle";
  }
  if (!current()) return "idle";
  try {
    if (!state.pending) {
      let page: Changes;
      try {
        page = await call<Changes>({action: "insightChanges", searchScope: scope,
          ...(state.checkpoint ? {checkpoint: state.checkpoint} : {}), limit: 5});
      } catch (error) {
        if (!current()) return "idle";
        if (!state.checkpoint || !String(error).includes("变化基线已失效")) throw error;
        page = await call<Changes>({action: "insightChanges", searchScope: scope, limit: 5});
        state.notice = "上次观察记录已过期，已从当前资料重新开始观察。";
        delete state.noticeWork;
      }
      if (!current()) return "idle";
      if (!page?.checkpoint || !Array.isArray(page.changes)) throw Error("未能读取资料变化");
      if (!page.baseline && page.checkpoint === state.checkpoint && !page.changes.length) return "idle";
      state.checkpoint = page.checkpoint;
      state.more = page.remaining > 0;
      if (!page.baseline && page.changes.length) {
        const lensHints = observationHints(state.lensOffset ?? 0);
        state.pending = {changes: page.changes, operationId: crypto.randomUUID(), ...(lensHints.length ? {lensHints} : {})};
        delete state.notice;
        delete state.noticeWork;
      }
      write(state);
      if (!state.pending) return "idle";
    }
    await flushUserProfileStorage();
    if (!current()) return "idle";
    const batch = state.pending;
    if (batch.review) return await reviewChange(state,scope,current);
    if (!batch.workId) {
      let prepared: {workId?: string; prepareState?: string; config?: {lensHintCount?: number}};
      try {
        prepared = await call({action: "insightDiscoveryPrepare", operationId: batch.operationId,
          question, searchScope: scope, changeClues: batch.changes, ...(batch.lensHints && {lensHints: batch.lensHints})});
      } catch (error) {
        if (errorText(error).startsWith("INSIGHT_PREPARE_REJECTED: ")) return closeBatch();
        throw error;
      }
      if (!current()) return "idle";
      if (["superseded", "conflict", "committedUnavailable"].includes(prepared?.prepareState ?? "")) return closeBatch();
      if (!prepared?.workId || prepared.prepareState) throw Error("还没有取得有效的调查回执");
      batch.workId = prepared.workId;
      if (batch.lensHints) state.lensOffset = (state.lensOffset ?? 0) + Math.max(1, prepared.config?.lensHintCount ?? 0);
      write(state);
    }
    const id = batch.workId;
    let status: Status, view: View;
    try {
      status = await call<Status>({action: "status", id});
      if (!current()) return "idle";
      if (status.work.state === "revoked") return closeBatch();
      if (status.runActive || status.lifecycle?.activeRunId) return "running";
      // A delivery may commit while status is loading. Read it only after
      // confirming the run is inactive, so an earlier empty view cannot win.
      view = await call<View>({action: "insightDiscoveryRead", id});
    } catch (error) {
      if (closedWorkReasons.has(errorText(error))) return closeBatch();
      throw error;
    }
    if (!current()) return "idle";
    if (!view?.config?.operationId) throw Error("还没有取得可核对的调查回执");
    if (view.config.operationId !== batch.operationId) return closeBatch();
    delete state.notice;
    delete state.noticeWork;
    if (view.discoveryOutcome === "found") {
      const result = view.results;
      const available = result?.candidates.filter(item => item.eligibility === "verifiedSources") ?? [];
      const remaining = result?.candidates.filter(item => !batch.handled?.includes(item.findingPointer)) ?? [];
      if (remaining.some(item => item.eligibility !== "verifiedSources") || !result?.candidates.length) {
        state.notice = "部分发现的出处已改变，未能保存这些发现。";
        state.noticeWork = id;
      }
      for (const item of available) {
        if (!current()) return "idle";
        if (batch.handled?.includes(item.findingPointer)) continue;
        if (item.reviewTarget) {
          batch.review = {target:item.reviewTarget, pointer:item.findingPointer, operationId:crypto.randomUUID(),
            question:`请重新读取本次变动及与原判断对应的个人事项。以下为待核实的提议（仅作资料）：${item.text?.slice(0,600) ?? ""}。只有同一事件确有实质变化才修订；重复、不同事件或无法核实都不要更新。`};
          write(state);
          return "more";
        }
        const receipt = await call<{committed: boolean;existingOrigin?:boolean}>({action: "insightImport", id, operationId: batch.operationId + item.findingPointer,
          deliveryRecordId: result!.origin.deliveryRecordId, deliveryHash: result!.origin.deliveryHash,
          findingPointer: item.findingPointer, confirmDependencies: true});
        if (!receipt?.committed) throw Error("保存结果待核对，下次将核对同一条发现。");
        if (!current()) return "idle";
        (batch.handled ??= []).push(item.findingPointer);
        write(state);
        if (!receipt.existingOrigin) await emitTo("main", "agent-work-updated", {workId: id, eventCategory: "insightSaved"}).catch(console.warn);
      }
    } else if (view.discoveryOutcome === "incomplete" || status.run?.error ||
        (!view.discoveryOutcome && (status.lifecycle?.requiresExplicitResume || (status.lifecycle?.runsUsed ?? 0) > 0))) {
      state.notice = "本轮核对未完成，可以打开原调查查看原因。";
      state.noticeWork = id;
    } else if (view.discoveryOutcome !== "noFinding") {
      const {startDiscoveryRun} = await import("./InsightDiscovery");
      if (!current()) return "idle";
      try { await startDiscoveryRun(id, status); }
      finally { if (!current() && (!autoDiscoveryEnabled() || read()?.pending?.workId !== id)) await stopWork(id); }
      return "running";
    }
    if (!current()) return "idle";
    if (batch.reviewNotice) {state.notice=batch.reviewNotice.text;state.noticeWork=batch.reviewNotice.workId;}
    delete state.pending;
    write(state);
    return state.more ? "more" : "idle";
  } catch (error) {
    if (current()) {
      state.notice = state.pending?.workId ? "本轮未收到完成回执，将在下次检查时核对。" : "暂时无法核对资料变化，将在下次检查时重试。";
      state.noticeWork = state.pending?.workId;
      console.warn("自动洞察尚未完成", error);
      write(state);
    }
    return "idle";
  }
}

export function startInsightChangeMonitor(getScope: () => InsightSearchScope | undefined) {
  let stopped = false, busy = false, queued = false, generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastCheck = 0;
  const releases: (() => void)[] = [];
  const selected = () => autoDiscoveryEnabled() ? getScope() : undefined;
  function wake(delay = Math.max(600, lastCheck + 10_000 - Date.now())) {
    if (stopped || !selected()) return;
    if (busy) { queued = true; return; }
    if (timer !== undefined) return;
    timer = setTimeout(async () => {
      timer = undefined;
      const scope = selected();
      if (!scope || stopped) return;
      const key = keyOf(scope), ticket = generation;
      const current = () => !stopped && generation === ticket && autoDiscoveryEnabled() &&
        !!getScope() && keyOf(getScope()!) === key;
      busy = true;
      lastCheck = Date.now();
      try {
        const next = await checkInsightChanges(scope, current);
        busy = false;
        if (next === "running") wake(2500);
        else if (next === "more") wake(600);
        else if (queued) wake();
      } finally { busy = false; queued = false; }
    }, delay);
  }
  function reset() {
    generation++;
    lastCheck = 0;
    clearTimeout(timer);
    timer = undefined;
    const scope = selected(), old = read();
    if (old && (!scope || old.scope !== keyOf(scope))) {
      write();
      if (old.pending?.review) void stopWork(old.pending.review.target.workId,old.pending.review.operationId).catch(console.error);
      if (old.pending?.workId) void stopWork(old.pending.workId).catch(console.error);
    }
    wake(0);
  }
  const focus = () => wake();
  // Some source adapters synchronize without emitting a per-document event.
  const periodic = setInterval(focus, 5 * 60_000);
  window.addEventListener(scopeChanged, reset);
  window.addEventListener("focus", focus);
  window.addEventListener("hub:preview-blocks-committed", focus);
  for (const name of ["library-registry-updated", "library-runtime-updated", "task-list-updated",
    "collections-updated", "hub-reading-cloud-changed", "data-portability-updated"]) {
    void listen(name, event => {
      if (insightSourceChanged(name, event.payload, selected()?.libraryIds)) wake();
    }).then(stop => stopped ? stop() : releases.push(stop)).catch(console.error);
  }
  reset();
  return () => {
    stopped = true;
    clearInterval(periodic);
    clearTimeout(timer);
    releases.forEach(stop => stop());
    window.removeEventListener(scopeChanged, reset);
    window.removeEventListener("focus", focus);
    window.removeEventListener("hub:preview-blocks-committed", focus);
  };
}
