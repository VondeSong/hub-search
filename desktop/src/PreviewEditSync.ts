import { mergeCraft, type Conflict } from "./PreviewCraftMerge";
import { invoke } from "@tauri-apps/api/core";
import {
  flushUserProfileStorage,
  USER_PROFILE_PREPARE_FLUSH_EVENT,
  userProfileKeys,
  userProfileStorage,
} from "./UserProfileStorage";

export type Row = { id: number; text: string; group: number | null };
export type Draft = {
  identity: string;
  version: string;
  rows: Row[];
  base?: { id: string; markdown?: string }[];
  originalRows?: Row[];
  conflicts?: Record<string, Conflict>;
  desiredOrder?: string[];
  structureConflict?: string;
};
export type Target = {
  provider: "craft" | "obsidian";
  libraryId: string;
  documentId: string;
  pageId: string;
};
type Job = {
  reviewedVersion?: string;
  noteRejections?: number;
  pausedMessage?: string;
  target: Target;
  draft: Draft;
  revision: number;
  inFlight?: {
    draft: Draft;
    revision: number;
    plan?: Draft;
    step?: Draft;
    observedTextIds?: string[];
    returned?: boolean;
  };
  confirmed?: Draft;
  confirmedConflicts?: Record<string, Conflict>;
  confirmedTextIds?: string[];
  confirmedRevision?: number;
  confirmedIntent?: Draft;
};
const prefix = "hub.preview-outbox.";
const maxNoteRejections = 3;
export const editKey = (t: Target) =>
  JSON.stringify([t.provider, t.libraryId, t.documentId, t.pageId]);
export const readSource = (
  t: Target,
  refreshCache = false,
  knownVersion?: string,
) =>
  invoke<Draft>(
    t.provider === "craft"
      ? "load_craft_preview_blocks"
      : "load_preview_blocks",
    { ...t, refreshCache, knownVersion },
  ).then((d) =>
    t.provider === "obsidian" ? { ...d, originalRows: d.rows } : d,
  );
type Slot = {
  job: Job;
  dirty: boolean;
  busy: boolean;
  failure: number;
  paused: boolean;
  localAt: number;
  remoteAt: number;
  local?: ReturnType<typeof setTimeout>;
  remote?: ReturnType<typeof setTimeout>;
};
const slots = new Map<string, Slot>();
const changed = (key: string, message: string, draft?: Draft) =>
  window.dispatchEvent(
    new CustomEvent("hub:preview-sync", { detail: { key, message, draft } }),
  );
const errorMessage = (e: unknown) => String(e);
function persist(key: string, s: Slot) {
  if (!s.dirty) return;
  userProfileStorage.setItem(prefix + key, JSON.stringify(s.job));
  const legacyKey = "hub.preview-edit." + key;
  if (userProfileStorage.getItem(legacyKey) !== null)
    userProfileStorage.removeItem(legacyKey);
  s.dirty = false;
  s.localAt = 0;
}
function later(key: string, s: Slot, delay: number) {
  clearTimeout(s.remote);
  s.remote = setTimeout(() => void deliver(key, s), delay);
}
function checkpoint(key: string, s: Slot) {
  try {
    persist(key, s);
    const revision = s.job.revision;
    void flushUserProfileStorage()
      .then(() => {
        if (slots.get(key) === s && s.job.revision === revision && !s.paused)
          changed(
            key,
            navigator.onLine ? "本机已保存 · 待同步" : "离线 · 本机已保存",
          );
      })
      .catch((e) => changed(key, errorMessage(e)));
  } catch (e) {
    changed(key, "本机保存失败 " + errorMessage(e));
  }
}
export function queueEdit(target: Target, draft: Draft) {
  const key = editKey(target);
  let s = slots.get(key);
  if (!s) {
    s = {
      job: { target, draft, revision: 0 },
      busy: false,
      dirty: false,
      failure: 0,
      paused: false,
      localAt: 0,
      remoteAt: 0,
    };
    slots.set(key, s);
  }
  if (s.job.draft.identity !== draft.identity) throw Error("文件身份已变更");
  if ((s.job.noteRejections ?? 0) >= maxNoteRejections)
    s.job = { ...s.job, noteRejections: undefined };
  s.job = { ...s.job, pausedMessage: undefined, draft, revision: s.job.revision + 1 };
  s.dirty = true;
  s.paused = false;
  const now = Date.now();
  s.localAt ||= now;
  s.remoteAt ||= now;
  clearTimeout(s.local);
  const slot = s;
  s.local = setTimeout(
    () => checkpoint(key, slot),
    Math.max(0, Math.min(1000, s.localAt + 5000 - now)),
  );
  if (!s.busy && !s.paused)
    later(key, s, Math.max(0, Math.min(3000, s.remoteAt + 15000 - now)));
  changed(key, "待同步");
}
export function pendingMessage(t: Target) {
  return slots.get(editKey(t))?.job.pausedMessage ?? "本机已保存 · 待同步";
}
export function pendingDraft(t: Target) {
  return slots.get(editKey(t))?.job.draft;
}
export function noteNeedsReview(t: Target) {
  return t.provider === "obsidian" && !!slots.get(editKey(t))?.paused;
}
export function refreshPausedCraft(t: Target) {
  const key = editKey(t),
    slot = slots.get(key);
  if (
    t.provider === "craft" &&
    slot?.paused &&
    !slot.busy &&
    (slot.job.draft.conflicts || slot.job.draft.structureConflict)
  ) {
    slot.paused = false;
    later(key, slot, 0);
  }
}
export function flushDocument(t: Target) {
  const key = editKey(t),
    s = slots.get(key);
  if (s) checkpoint(key, s);
}
export function resolveFromSource(t: Target) {
  const key = editKey(t),
    s = slots.get(key);
  if (s?.busy) throw Error("正在核对来源");
  clearTimeout(s?.remote);
  clearTimeout(s?.local);
  slots.delete(key);
  userProfileStorage.removeItem(prefix + key);
}
function sameLayout(a: Draft, b: Draft) {
  return (
    a.identity === b.identity &&
    a.rows.length === b.rows.length &&
    a.rows.every(
      (r, i) => r.text === b.rows[i].text && r.group === b.rows[i].group,
    )
  );
}
function sameCraftOrder(a: Draft, b: Draft) {
  return (
    a.identity === b.identity &&
    a.rows.length === b.rows.length &&
    a.rows.every((r, i) => a.base![r.id].id === b.base![b.rows[i].id].id)
  );
}
function craftTextStep(step: Draft) {
  return step.rows.find(
    (r) => r.group !== null && step.base![r.id].markdown !== r.text,
  );
}
function verifyCraftStep(step: Draft, fresh: Draft) {
  if (step.identity !== fresh.identity) throw Error("冲突：来源身份已变化");
  const textEdit = craftTextStep(step);
  if (textEdit) {
    const id = step.base![textEdit.id].id;
    if (
      fresh.rows.find((r) => fresh.base![r.id].id === id)?.text !==
      textEdit.text
    )
      throw Error("冲突：提交后来源段落已变化，本机目标已保留");
  } else if (!sameCraftOrder(step, fresh))
    throw Error("冲突：提交后来源顺序已变化，本机目标已保留");
}
// Reindex the outstanding plan only after observing this specific move's result.
function alignOrder(plan: Draft, order: string[]): Draft {
  const ids = new Map(order.map((id, i) => [id, i]));
  if (
    plan.base!.length !== order.length ||
    !plan.base!.every((b) => ids.has(b.id))
  )
    return plan;
  const base = plan
    .base!.slice()
    .sort((a, b) => ids.get(a.id)! - ids.get(b.id)!);
  return {
    ...plan,
    base,
    rows: plan.rows.map((r) => ({ ...r, id: ids.get(plan.base![r.id].id)! })),
  };
}
function mergeNote(local: Draft, remote: Draft): Draft {
  const base = local.originalRows!;
  if (
    base.length !== remote.rows.length ||
    base.some((r, i) => r.group !== remote.rows[i].group)
  )
    throw Error("冲突：原件结构已变化");
  if (
    local.rows.some((r, i) => r.id !== base[i].id) &&
    base.some((r, i) => r.text !== remote.rows[i].text)
  )
    throw Error("冲突：排序期间原件发生变化，本机目标已保留");
  const positions = new Map(base.map((r, i) => [r.id, i]));
  const rows = local.rows.map((r) => {
    const i = positions.get(r.id)!;
    const current = remote.rows[i];
    if (
      !current ||
      (r.text !== base[i].text &&
        current.text !== base[i].text &&
        current.text !== r.text)
    )
      throw Error("冲突：同一段落已修改");
    return {
      ...current,
      text: r.text === base[i].text ? current.text : r.text,
    };
  });
  return { ...remote, rows };
}
function orderedNote(d: Draft) {
  return !!d.originalRows && d.rows.length === d.originalRows.length &&
    d.rows.every((r, i) => r.id === d.originalRows![i].id && r.group === d.originalRows![i].group);
}
function sameNoteShape(a: Draft, b: Draft) {
  return a.identity === b.identity && a.rows.length === b.rows.length &&
    a.rows.every((r, i) => r.group === b.rows[i].group);
}
function retainedNoteEdits(ack: Draft, fresh: Draft) {
  return orderedNote(ack) && sameNoteShape(ack, fresh) &&
    ack.rows.every((r, i) => r.text === ack.originalRows![i].text || r.text === fresh.rows[i].text);
}
export async function reviewNoteRecovery(t: Target) {
  const slot = slots.get(editKey(t));
  if (t.provider !== "obsidian" || !slot?.paused || slot.busy) throw Error("请等待来源核对完成");
  const job = slot.job;
  const fresh = await readSource(t);
  if (slot.job !== job || !slot.paused) throw Error("草稿已变化，请重新查看差异");
  const local = job.draft;
  const ack = job.confirmed ?? job.inFlight?.step;
  const intent = job.confirmedIntent && job.confirmed ? job.confirmedIntent : job.inFlight?.draft ?? local;
  const aligned = orderedNote(local) && sameNoteShape(local, fresh) &&
    (!ack || (orderedNote(ack) && orderedNote(intent) && sameNoteShape(local, ack) &&
      sameNoteShape(local, intent) && intent.rows.every((r, i) => r.id === local.rows[i].id)));
  const differences = [];
  const rows = fresh.rows.slice();
  const baseline = (ack ?? local).originalRows ?? [];
  // Markdown offsets change after an external save. Match a unique known
  // paragraph at the destination before offering to replace its text.
  const uniqueAt = (list: Draft["rows"], text: string, i: number) =>
    list[i]?.text === text && list.findIndex(r => r.text === text) === i &&
    !list.slice(i + 1).some(r => r.text === text);
  let canApply = aligned;
  for (let i = 0; i < Math.max(local.rows.length, fresh.rows.length); i++) {
    const base = (ack ?? local).originalRows?.[i]?.text;
    const remote = fresh.rows[i]?.text;
    const typed = local.rows[i]?.text;
    const wanted = ack && typed === intent.rows[i]?.text ? ack.rows[i]?.text : typed;
    const restore = wanted !== base || (!!ack && typed !== intent.rows[i]?.text);
    if (wanted !== remote || remote !== base)
      differences.push({ paragraph: i + 1, base, remote, local: wanted });
    if (canApply && restore && wanted !== remote) {
      canApply = remote !== undefined && uniqueAt(fresh.rows, remote, i) &&
        (uniqueAt(baseline, remote, i) || (!!ack && uniqueAt(ack.rows, remote, i)));
      if (canApply) rows[i] = { ...rows[i], text: wanted! };
    }
  }
  return { differences, merged: canApply ? { ...fresh, rows } : undefined, job };
}
export function applyNoteRecovery(t: Target, review: Awaited<ReturnType<typeof reviewNoteRecovery>>) {
  const slot = slots.get(editKey(t));
  if (!review.merged || !slot?.paused || slot.busy || slot.job !== review.job)
    throw Error("草稿已变化，请重新查看差异");
  slot.job = { target: t, revision: slot.job.revision, draft: review.merged, reviewedVersion: review.merged.version };
  queueEdit(t, review.merged);
  flushDocument(t);
  changed(editKey(t), "待同步", review.merged);
}
async function deliver(key: string, s: Slot) {
  if (
    s.busy || s.paused || slots.get(key) !== s ||
    (s.job.noteRejections ?? 0) >= maxNoteRejections
  ) return;
  s.busy = true;
  s.remoteAt = 0;
  const sent = s.job,
    t = sent.target;
  let rejectedBeforeWrite = false;
  try {
    persist(key, s);
    await flushUserProfileStorage();
    if (t.provider === "craft" && !navigator.onLine)
      throw Error("离线 · 待同步");
    const batch = sent.inFlight ?? {
      draft: sent.draft,
      revision: sent.revision,
    };
    let ack = sent.confirmed ?? batch.draft;
    const observedTextIds = new Set(sent.inFlight?.observedTextIds);
    let conflictDraft: Draft | undefined;
    let verified: Draft | undefined;
    let needsWrite = true;
    if (!sent.confirmed) {
      let remote: Draft | undefined;
      if (t.provider === "craft") {
        remote = await readSource(t, !!sent.inFlight);
        let plan = sent.inFlight?.plan ?? batch.draft;
        let step = sent.inFlight?.step;
        if (step && sent.inFlight?.returned) verifyCraftStep(step, remote);
        while (true) {
          // A text receipt covers only the native block changed by this step.
          if (step) {
            const edited = craftTextStep(step);
            if (edited && remote.identity === step.identity) {
              const id = step.base![edited.id].id;
              if (remote.base!.some(b => b.id === id && b.markdown === edited.text))
                observedTextIds.add(id);
            }
          }
          // A move may have succeeded even when its response was lost.
          if (step && sameCraftOrder(step, remote))
            plan = alignOrder(
              plan,
              remote.base!.map((b) => b.id),
            );
          const merged = mergeCraft(plan, remote);
          ack = merged.proposal;
          conflictDraft = merged.conflicted ? merged.draft : undefined;
          const change = ack.rows.find(
            (r) => remote!.rows[r.id].text !== r.text,
          );
          const order = remote.rows.slice();
          const i = ack.rows.findIndex((r, index) => r.id !== index);
          if (change) order[change.id] = change;
          else if (i >= 0)
            order.splice(i, 0, ...order.splice(ack.rows[i].id, 1));
          else break;
          step = { ...remote, rows: order };
          plan = merged.draft;
          s.job = {
            ...s.job,
            inFlight: {
              draft: batch.draft,
              revision: batch.revision,
              plan,
              step,
              observedTextIds: [...observedTextIds],
            },
          };
          s.dirty = true;
          persist(key, s);
          await flushUserProfileStorage();
          await invoke("commit_craft_preview_blocks", {
            ...t,
            ...step,
            proposal: order,
          });
          s.job = {
            ...s.job,
            inFlight: { ...s.job.inFlight!, returned: true },
          };
          s.dirty = true;
          persist(key, s);
          await flushUserProfileStorage();
          const fresh = await readSource(t, true);
          verifyCraftStep(step, fresh);
          remote = fresh;
        }
      } else {
        ack = sent.inFlight?.step ?? batch.draft;
        if (ack.originalRows) {
          remote = await readSource(t);
          if (ack.identity !== remote.identity)
            throw Error("冲突：文件身份已变化，提交状态待核对");
          if (!sent.inFlight && sent.reviewedVersion && sent.reviewedVersion !== remote.version)
            throw Error("冲突：核对差异后原件又有修改，请重新查看差异");
          if (sent.inFlight && sameLayout(ack, remote)) needsWrite = false;
          else if (sent.inFlight)
            throw Error("冲突：写入结果未知，原件已有其他版本");
          else if (remote.version !== ack.version) ack = mergeNote(ack, remote);
        }
        s.job = { ...s.job, inFlight: { ...batch, step: ack } };
        s.dirty = true;
        persist(key, s);
        await flushUserProfileStorage();
        if (needsWrite) {
          try {
            await invoke("commit_preview_blocks", {
              ...t,
              ...ack,
              proposal: ack.rows,
            });
          } catch (e) {
            // Both native preconditions return before any bytes are written.
            rejectedBeforeWrite = !sent.inFlight && !!ack.originalRows && [
              "原件内容已变化，草稿已保留",
              "原笔记已变化或被替换；草稿已保留，请重新准备修改",
            ].includes(e instanceof Error ? e.message : String(e));
            throw e;
          }
        }
      }
      if (conflictDraft && s.job.revision === batch.revision) {
        s.job = { ...s.job, draft: conflictDraft, pausedMessage: "冲突 · 请核对来源", inFlight: undefined };
        s.paused = true;
        s.dirty = true;
        persist(key, s);
        await flushUserProfileStorage();
        if (s.job.revision === batch.revision)
          changed(key, "冲突 · 请核对来源", conflictDraft);
        else later(key, s, 100);
        return;
      }
      s.job = {
        ...s.job,
        confirmed: ack,
        reviewedVersion: undefined,
        noteRejections: undefined,
        inFlight: undefined,
        confirmedConflicts: conflictDraft?.conflicts,
        confirmedTextIds: t.provider === "craft" ? [...observedTextIds] : undefined,
        confirmedRevision: batch.revision,
        confirmedIntent: batch.draft,
      };
      s.dirty = true;
      persist(key, s);
      await flushUserProfileStorage();
      if (remote && t.provider === "craft") verified = remote;
    }
    const fresh = verified ?? (await readSource(t, true));
    const newer = s.job.revision !== (s.job.confirmedRevision ?? sent.revision);
    if (t.provider === "obsidian" && !sameLayout(ack, fresh) && !retainedNoteEdits(ack, fresh))
      throw Error(
        ack.identity !== fresh.identity
          ? "冲突：提交返回成功，回读文件身份已变化"
          : "冲突：提交返回成功，回读正文已有后续修改",
      );
    if (t.provider === "craft" && !newer && !verified) {
      const check = mergeCraft(ack, fresh);
      if (
        check.conflicted ||
        !sameCraftOrder(check.proposal, fresh) ||
        !sameLayout(check.proposal, fresh)
      )
        throw Error("冲突：来源与已提交的合并目标不符");
    }
    if (newer) {
      if (t.provider === "craft") {
        const local = s.job.draft;
        const previousIntent = s.job.confirmedIntent ?? sent.draft;
        const prior = new Map(
          previousIntent.rows.map((r) => [
            previousIntent.base![r.id].id,
            r.text,
          ]),
        );
        const observedText = new Map(
          ack.rows.map(r => [ack.base![r.id].id, r.text]),
        );
        const written = new Set(s.job.confirmedTextIds);
        const acknowledgedBase = local.base!.map((b) =>
          prior.has(b.id) && observedText.has(b.id) &&
          (written.has(b.id) || observedText.get(b.id) === prior.get(b.id)) &&
          !s.job.confirmedConflicts?.[b.id]
            ? { ...b, markdown: prior.get(b.id) }
            : b,
        );
        const latest = { ...local, base: acknowledgedBase };
        const aligned = sameCraftOrder(previousIntent, ack)
          ? alignOrder(
              latest,
              previousIntent.rows.map((r) => previousIntent.base![r.id].id),
            )
          : latest;
        const draft = mergeCraft(aligned, fresh).draft;
        s.job = { ...s.job, draft, confirmed: undefined };
        s.dirty = true;
        persist(key, s);
        changed(key, "待同步", draft);
        later(key, s, 3000);
        return;
      }
      // Obsidian offsets change after writing. Rebind only to the verified written layout.
      const intent = s.job.confirmedIntent ?? ack;
      const mapping = new Map(
        intent.rows.map((row, i) => [row.id, { row, fresh: fresh.rows[i], written: ack.rows[i] }]),
      );
      const draft = {
        ...fresh,
        rows: s.job.draft.rows.map((r) => {
          const aligned = mapping.get(r.id);
          if (!aligned) throw Error("冲突：待提交段落身份变化");
          if (r.text !== aligned.row.text && aligned.fresh.text !== r.text &&
              (aligned.fresh.text !== aligned.written.text || aligned.written.text !== aligned.row.text))
            throw Error("冲突：继续输入期间同一段落已修改");
          return {
            ...aligned.fresh,
            text: r.text === aligned.row.text ? aligned.fresh.text : r.text,
          };
        }),
      };
      s.job = { ...s.job, draft, confirmed: undefined };
      s.dirty = true;
      persist(key, s);
      changed(key, "待同步", draft);
      later(key, s, 3000);
    } else {
      clearTimeout(s.local);
      slots.delete(key);
      userProfileStorage.removeItem(prefix + key);
      changed(key, "已同步", fresh);
      window.dispatchEvent(new Event("hub:preview-blocks-committed"));
    }
    s.failure = 0;
  } catch (e) {
    const rejectionCount = rejectedBeforeWrite
      ? (sent.noteRejections ?? 0) + 1
      : 0;
    const rejectionLimit = rejectionCount >= maxNoteRejections;
    const message = rejectionLimit
      ? "冲突：原件连续变化，已暂停重试，草稿已保留"
      : errorMessage(e);
    const invalid =
      /无法应用跨结构修改|仅支持单行纯文本段落|改变了 Markdown 结构|段落数量不匹配|无法跨越只读块|只读块发生变化/.test(
        message,
      );
    const conflict = /冲突|身份已变化|原件内容已变化/.test(message);
    const rejectedRevision = s.job.inFlight?.revision ?? sent.revision;
    const craftRecheck =
      t.provider === "craft" &&
      s.job.inFlight?.step &&
      /来源段落已变化|来源顺序或同父锚点已变化|移动结果与预期不同/.test(
        message,
      ) &&
      !message.includes("提交后");
    s.paused = invalid || (rejectedBeforeWrite ? rejectionLimit : conflict && !craftRecheck);
    if ((invalid || rejectedBeforeWrite) && s.job.inFlight) {
      s.job = { ...s.job, noteRejections: rejectionCount, inFlight: undefined };
      s.dirty = true;
      persist(key, s);
    }
    if (invalid && s.job.revision > rejectedRevision) s.paused = false;
    const status = conflict ? message : (t.provider === "obsidian" && s.job.inFlight
      ? "提交结果待核对 · " : "待同步 · ") + message;
    if (s.paused) {
      s.job = { ...s.job, pausedMessage: status };
      s.dirty = true;
      persist(key, s);
    }
    changed(key, status);
    if (!s.paused)
      later(key, s, Math.min(120000, 3000 * 2 ** Math.min(6, s.failure++)));
  } finally {
    s.busy = false;
  }
}
export function checkpointPreviewEdits() {
  for (const [key, slot] of slots) persist(key, slot);
}
let started = false;
export function startPreviewSync() {
  if (started) return;
  started = true;
  for (const k of userProfileKeys(prefix)) {
    try {
      const job: Job = JSON.parse(userProfileStorage.getItem(k)!);
      if (k !== prefix + editKey(job.target)) continue;
      const s: Slot = {
        job,
        busy: false,
        dirty: false,
        paused: !!job.pausedMessage,
        failure: 0,
        localAt: 0,
        remoteAt: 0,
      };
      slots.set(editKey(job.target), s);
      if (!s.paused) later(editKey(job.target), s, 500);
    } catch {
      /* Keep unreadable records for recovery. */
    }
  }
  window.addEventListener(
    USER_PROFILE_PREPARE_FLUSH_EVENT,
    checkpointPreviewEdits,
  );
  window.addEventListener("online", () => {
    for (const [key, s] of slots) if (!s.paused) later(key, s, 100);
  });
}
