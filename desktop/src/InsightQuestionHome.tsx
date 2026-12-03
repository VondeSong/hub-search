import { useRef, useState } from "react";
import { InsightDiscovery, type InsightQuestionIntent } from "./InsightDiscovery";
import type { Insight } from "./InsightTypes";
import type { useInsights } from "./useInsights";
import "./InsightQuestionHome.css";

export type QuestionSession = {
  key: number;
  intent: InsightQuestionIntent;
  target?: Insight;
};

type Props = {
  data: ReturnType<typeof useInsights>;
  session: QuestionSession;
  onReview: (item: Insight, draft: InsightQuestionIntent) => void;
  onOpenWork: (id: string, question?: string) => void;
  onView: (item: Insight) => void;
};

export function InsightQuestionHome({ data, session, onReview, onOpenWork, onView }: Props) {
  const [list, setList] = useState<"changes" | "choose" | null>(null);
  const draft = useRef(session.intent);
  const readable = data.items.filter(item => item.snapshot && !item.checking && item.validity !== "unavailable");
  const changes = readable.filter(item => item.followed && item.validity === "review");
  const rows = list === "changes" ? changes : readable;
  const fromMaterial = Boolean(session.intent.launchKey);
  const introduction = <header><h2>{fromMaterial ? "查找发现" : session.target ? "继续核对这条判断" : "你想从资料里弄清什么？"}</h2>
      {!fromMaterial && <div className="insight-question-links">
        <button type="button" aria-expanded={list === "changes"} onClick={() => setList(list === "changes" ? null : "changes")}>我关注的事情最近有什么变化？</button>
        <button type="button" aria-expanded={list === "choose"} onClick={() => setList(list === "choose" ? null : "choose")}>和已有判断对照</button>
      </div>}
    </header>;
  return <section className="insight-question-home" aria-label={fromMaterial ? "查找发现" : "洞察提问"}>
    {list && <section className="insight-question-findings" aria-label={list === "changes" ? "关注变化" : "选择原判断"}>
      <h3>{list === "changes" ? "关注且待复核的发现" : "选择要接着核对的发现"}</h3>
      {data.loading && <p role="status">正在核对来源…</p>}
      {data.error && <p role="alert">{data.error}</p>}
      {!data.loading && !data.error && !rows.length && <p>{list === "changes" ? "当前已载入的关注发现没有待复核项。" : "当前已载入的发现没有可用的判断。"}</p>}
      {rows.map(item => <button type="button" key={item.id} onClick={() => onReview(item, draft.current)}>
        <span>{item.snapshot!.text}</span><small>{item.workTitle} · v{item.headRevision}</small>
      </button>)}
      {data.more && <button type="button" disabled={data.loading} onClick={() => void data.refresh(true)}>加载更多发现</button>}
    </section>}
    <InsightDiscovery introduction={introduction} data={data} intent={session.intent} target={session.target} onDraftChange={value => { draft.current = value; }}
      onShowFollowedChanges={() => setList("changes")} onOpenWork={onOpenWork} onView={onView}/>
  </section>;
}
