import type { Draft, Row } from "./PreviewEditSync";

export const movementGroup = (row: Row) => row.moveGroup ?? row.group;

function change(base: string, text: string) {
  const a = Array.from(base),
    b = Array.from(text);
  let start = 0,
    suffix = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    suffix < a.length - start &&
    suffix < b.length - start &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  return {
    start,
    end: a.length - suffix,
    value: b.slice(start, b.length - suffix),
  };
}
export function mergeText(base: string, local: string, remote: string) {
  if (local === base || local === remote) return remote;
  if (remote === base) return local;
  const edits = [change(base, local), change(base, remote)].sort(
    (a, b) => a.start - b.start,
  );
  const [first, second] = edits;
  if (first.start === second.start || first.end > second.start) return null;
  const result = Array.from(base);
  for (const e of edits.reverse())
    result.splice(e.start, e.end - e.start, ...e.value);
  return result.join("");
}
export type Conflict = { base: string; local: string; remote: string };
export function mergeCraft(local: Draft, remote: Draft) {
  if (!local.base || !remote.base || remote.identity !== local.identity)
    throw Error("冲突：来源身份已变化");
  const byNative = new Map(
    local.rows.map((row) => [local.base![row.id].id, row]),
  );
  const conflicts: Record<string, Conflict> = {};
  const proposal: Row[] = remote.rows.map((row) => {
    const id = remote.base![row.id].id,
      wanted = byNative.get(id);
    if (!wanted) return row;
    const prior = local.conflicts?.[id];
    const base = prior?.base ?? local.base![wanted.id].markdown;
    if (prior && row.text !== wanted.text) {
      conflicts[id] = { ...prior, local: wanted.text, remote: row.text };
      return row;
    }
    if (base === undefined || wanted.text === base) return row;
    const merged = mergeText(base, wanted.text, row.text);
    if (merged !== null && row.group !== null) return { ...row, text: merged };
    conflicts[id] = { base, local: wanted.text, remote: row.text };
    return row;
  });
  const remoteIds = new Map(remote.base.map((r, i) => [r.id, i]));
  let desiredOrder = local.desiredOrder;
  const issues = new Set(
    local.structureConflict ? [local.structureConflict] : [],
  );
  for (const [id, w] of byNative) {
    if (
      !remoteIds.has(id) &&
      w.group !== null &&
      local.base[w.id].markdown !== w.text
    )
      issues.add("段落已移出此页。本机保留的文字：" + w.text);
  }
  if (local.rows.some((r, i) => r.id !== i)) {
    const desired = local.rows.map((r) => local.base![r.id].id).join(",");
    const actual = remote.base.map((r) => r.id).join(",");
    if (desired !== actual) {
      const reordered = local.rows.map(
        (r) => proposal[remoteIds.get(local.base![r.id].id)!],
      );
      if (
        local.base.map((r) => r.id).join(",") !== actual ||
        reordered.some(
          (r, i) =>
            !r ||
            movementGroup(r) !== movementGroup(remote.rows[i]) ||
            (movementGroup(r) === null && r.id !== remote.rows[i].id),
        )
      ) {
        desiredOrder = local.rows.map((r) => local.base![r.id].id);
        issues.add("同父顺序或锚点已变化，请核对来源顺序。");
      } else {
        proposal.splice(0, proposal.length, ...reordered);
      }
    }
  }
  const draft: Draft = {
    ...remote,
    rows: proposal.map((r) => ({
      ...r,
      text: conflicts[remote.base![r.id].id]?.local ?? r.text,
    })),
    desiredOrder,
    conflicts,
    structureConflict: [...issues].join("\n") || undefined,
  };
  return {
    draft,
    proposal: { ...remote, rows: proposal },
    conflicted: issues.size > 0 || Object.keys(conflicts).length > 0,
  };
}
