import type { ActivityEvent, ActivityRun } from "./AgentActivity";
import { formatMaterialKb, parseMaterialBundle, type DraftTurn, type MaterialSnapshot } from "./CloudAgentMedia";

export type MobileModelStep = { kind: "update" | "summary" | "thinking"; text: string };
export type MobileAgentProgress = {
  startedAt?: number;
  answerStartedAt?: number;
  finishedAt?: number;
  recall?: DraftTurn["recall"];
  sourceRecallCount?: number;
  requests?: Array<{ elapsedMs: number } & ({ status: number; error?: string; requestId?: string } | { failure: "timeout" | "connection" })>;
  entries?: MobileModelStep[];
  summary?: string[];
  updates?: string[];
};

type MobileTurn = {
  id: string;
  seq: number;
  attempt?: string;
  created?: number;
  answer: string;
  status: "queued" | "running" | "stopping" | "completed" | "failed" | "stopped";
  material?: MaterialSnapshot;
  progress?: MobileAgentProgress;
};

export function mobileModelSteps(progress?: MobileAgentProgress): MobileModelStep[] {
  const entries = progress?.entries ?? [
    ...(progress?.updates ?? []).map(text => ({ kind: "update" as const, text })),
    ...(progress?.summary ?? []).map(text => ({ kind: "summary" as const, text })),
  ];
  return entries.filter(entry => entry.text.trim());
}

export function mobileAgentActivity(
  turn: MobileTurn, provider?: "openai" | "deepseek",
): ActivityRun {
  const { progress } = turn;
  const running = turn.status === "queued" || turn.status === "running" || turn.status === "stopping";
  const state = turn.status === "stopped" ? "interrupted" : turn.status;
  // Older records have ordered entries but no per-entry clocks. Sequence orders them;
  // the run start is only an anchor and is never presented as an individual duration.
  const startedAt = progress?.startedAt ?? turn.created ?? 0;
  const events: ActivityEvent[] = [];
  const recall = progress?.recall;
  const bundle = parseMaterialBundle(turn.material);
  if (recall || bundle?.items.length) {
    const count = recall?.count ?? bundle?.items.length ?? 0;
    const titles = bundle?.items.map(item => `《${item.title}》`).join("、");
    const size = bundle ? `（${formatMaterialKb(bundle.totalBytes)} KB）` : "";
    const detail = count === 0 ? "已检索当前范围，未找到相关资料。" :
      `${recall ? "召回" : "随本轮附带"} ${count} 篇${size}${titles ? ` · ${titles}` : ""}`;
    events.push({
      id: "material", sequence: events.length, kind: "context", origin: "hub-context", state: "completed",
      label: recall ? "检索本机资料" : bundle?.mode === "auto-rag" ? "已附带召回资料" : "附带指定材料",
      detail: recall ? `${detail} · 检索耗时 ${recall.elapsedMs} 毫秒` : detail,
      createdAt: startedAt,
    });
  }

  const origin = progress?.entries && (provider === "openai" ? "openai-responses" : provider);
  for (const [index, step] of mobileModelSteps(progress).entries()) {
    events.push({
      id: `model-${index}-${step.kind}`, sequence: events.length, kind: step.kind === "update" ? "message" : "reasoning",
      origin, state: "completed", label: step.text, createdAt: startedAt,
    });
  }
  if (turn.answer.trim()) {
    events.push({
      id: "answer", sequence: events.length, kind: "answer", state, label: turn.answer,
      createdAt: progress?.answerStartedAt ?? progress?.finishedAt ?? startedAt,
    });
  }
  const hasEnd = running ? !turn.answer.trim() || progress?.answerStartedAt != null : progress?.finishedAt != null;
  return {
    runId: `${turn.id}/${turn.attempt ?? ""}`, revision: turn.seq, state, running, native: true, events,
    startedAt, finishedAt: progress?.finishedAt, steps: recall || bundle?.items.length ? 1 : 0,
    timingUnavailable: progress?.startedAt == null || !hasEnd,
  };
}
