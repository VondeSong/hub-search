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
  conflicts?: Record<string, Conflict>;
  structureConflict?: string;
};
export type Target = {
  provider: "craft" | "obsidian";
  libraryId: string;
  documentId: string;
  pageId: string;
};
type Job = {
  target: Target;
  draft: Draft;
  revision: number;
  inFlight?: { draft: Draft; revision: number };
  confirmed?: Draft;
  confirmedRevision?: number;
  confirmedIntent?: Draft;
};
const prefix = "hub.preview-outbox.";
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
  s.job = { ...s.job, draft, revision: s.job.revision + 1 };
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
export function pendingDraft(t: Target) {
  return slots.get(editKey(t))?.job.draft;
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
async function deliver(key: string, s: Slot) {
  if (s.busy || s.paused || slots.get(key) !== s) return;
  s.busy = true;
  s.remoteAt = 0;
  const sent = s.job,
    t = sent.target;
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
    let conflictDraft: Draft | undefined;
    let needsWrite = true;
    if (!sent.confirmed) {
      if (t.provider === "craft") {
        const remote = await readSource(t);
        const merged = mergeCraft(ack, remote);
        ack = merged.proposal;
        needsWrite = ack.rows.some(
          (r, i) =>
            remote.rows[i]?.id !== r.id || remote.rows[i]?.text !== r.text,
        );
        if (merged.conflicted) conflictDraft = merged.draft;
      }
      if (!sent.inFlight) {
        s.job = { ...s.job, inFlight: batch };
        s.dirty = true;
        persist(key, s);
        await flushUserProfileStorage();
      }
      if (needsWrite)
        await invoke(
          t.provider === "craft"
            ? "commit_craft_preview_blocks"
            : "commit_preview_blocks",
          { ...t, ...ack, proposal: ack.rows },
        );
      if (conflictDraft) {
        s.job = { ...s.job, inFlight: undefined };
        s.dirty = true;
        if (s.job.revision === batch.revision) {
          s.job = { ...s.job, draft: conflictDraft };
          s.dirty = true;
          persist(key, s);
          changed(key, "冲突 · 其他段落已同步", conflictDraft);
          s.paused = true;
          return;
        }
        later(key, s, 100);
        return;
      }
      s.job = {
        ...s.job,
        confirmed: ack,
        inFlight: undefined,
        confirmedRevision: batch.revision,
        confirmedIntent: batch.draft,
      };
      s.dirty = true;
      persist(key, s);
      await flushUserProfileStorage();
    }
    const fresh = await readSource(t, true);
    const newer = s.job.revision !== (s.job.confirmedRevision ?? sent.revision);
    if (!newer && t.provider === "craft") {
      const desired = mergeCraft(s.job.confirmedIntent ?? batch.draft, fresh);
      if (
        desired.conflicted ||
        desired.proposal.rows.some(
          (r, i) =>
            r.id !== fresh.rows[i]?.id || r.text !== fresh.rows[i]?.text,
        )
      ) {
        const next = desired.draft;
        s.job = {
          ...s.job,
          draft: next,
          confirmed: undefined,
          confirmedIntent: undefined,
        };
        s.dirty = true;
        persist(key, s);
        changed(key, desired.conflicted ? "冲突 · 请核对来源" : "待同步", next);
        if (desired.conflicted) s.paused = true;
        else later(key, s, 3000);
        return;
      }
    }
    if (newer) {
      if (t.provider === "craft") {
        const local = s.job.draft;
        const prior = new Map(
          (s.job.confirmedIntent ?? sent.draft).rows.map((r) => [
            (s.job.confirmedIntent ?? sent.draft).base![r.id].id,
            r.text,
          ]),
        );
        const acknowledgedBase = local.base!.map((b) =>
          prior.has(b.id) ? { ...b, markdown: prior.get(b.id) } : b,
        );
        const draft = mergeCraft(
          { ...local, base: acknowledgedBase },
          fresh,
        ).draft;
        s.job = { ...s.job, draft, confirmed: undefined };
        s.dirty = true;
        persist(key, s);
        changed(key, "待同步", draft);
        later(key, s, 3000);
        return;
      }
      // Obsidian offsets change after writing. Rebind only to the verified written layout.
      const mapping = new Map<number, Row>();
      for (const [i, row] of ack.rows.entries()) {
        const aligned = fresh.rows[i];
        if (
          !aligned ||
          aligned.text !== row.text ||
          aligned.group !== row.group
        )
          throw Error("冲突：来源在确认期间变化");
        mapping.set(row.id, aligned);
      }
      if (fresh.rows.length !== mapping.size) throw Error("冲突：来源结构变化");
      const draft = {
        ...fresh,
        rows: s.job.draft.rows.map((r) => ({
          ...mapping.get(r.id)!,
          text: r.text,
        })),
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
    const message = errorMessage(e);
    const invalid =
      /无法应用跨结构修改|仅支持单行纯文本段落|改变了 Markdown 结构|段落数量不匹配|无法跨越只读块|只读块发生变化/.test(
        message,
      );
    const conflict = /冲突|身份已变化|原件内容已变化/.test(message);
    const rejectedRevision = s.job.inFlight?.revision ?? sent.revision;
    s.paused = invalid || conflict;
    if (s.paused && s.job.inFlight) {
      s.job = { ...s.job, inFlight: undefined };
      s.dirty = true;
      persist(key, s);
    }
    if (invalid && s.job.revision > rejectedRevision) s.paused = false;
    changed(key, conflict ? "冲突 · " + message : "待同步 · " + message);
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
        paused: false,
        failure: 0,
        localAt: 0,
        remoteAt: 0,
      };
      slots.set(editKey(job.target), s);
      later(editKey(job.target), s, 500);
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
