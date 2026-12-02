import {useRef} from "react";
import {ArrowUp, FileText, Plus} from "lucide-react";
import type {AgentMaterial} from "./AgentMaterials";
import type {Insight,InsightCandidate,InsightSource} from "./InsightTypes";
import {findingSections} from "./InsightFindingText";
import "./InsightQuestionComposer.css";

export type InsightQuestionIntent = {question?: string; materials?: AgentMaterial[]};
export type FindingCommand = "keep" | "maintain" | "revise";

// Only explicit save requests take action. Questions and ordinary prose always go to the model.
export function findingCommand(value: string): FindingCommand | undefined {
  const command = value.trim().replace(/[。！!]$/, "").replace(/^请(?:帮我)?|^帮我/, "");
  if (/^(更新这条(?:判断|发现|洞察)?|采用这次修订|采纳这次修订)$/.test(command)) return "revise";
  if (/^(维持原判断|维持这条判断|维持判断并留记录)$/.test(command)) return "maintain";
  if (/^(保留(?:这条(?:发现|判断|洞察)?)?|保存这条(?:发现|判断|洞察)?)$/.test(command)) return "keep";
}

export function previousFindings(items:Insight[], materials:AgentMaterial[]) {
  return items.filter(item=>item.snapshot&&!item.checking&&item.validity!=="unavailable" &&
    [...item.snapshot.sourceCitations,...item.snapshot.contextDependencies].some(({excerpt})=>{
      const note=excerpt.locator as Partial<AgentMaterial["locator"]>|null;
      return note?.kind==="note"&&materials.some(({locator})=>note.libraryId===locator.libraryId&&
        note.documentId===locator.documentId&&(note.pageId??null)===(locator.pageId??null));
    }));
}

export function QuestionCitations({items,label,onRead}:{
  items:InsightSource[];label:string;onRead:(source:InsightSource["excerpt"])=>void;
}) {
  return <>{items.map((s,index)=><details className="insight-question-result" key={s.evidenceId+index} open>
    <summary>{label} · {s.excerpt.title}</summary>
    <blockquote>{s.quote||s.excerpt.content.slice(0,280)}</blockquote>
    <button type="button" onClick={()=>onRead(s.excerpt)}>查看原文位置</button>
  </details>)}</>;
}

export function InsightQuestionComposer({value, setValue, busy, hasAnswer, hasTarget, sources,
  onMaterials, onSubmit, message, choices, onChoose}: {
  value: string; setValue: (v:string)=>void; busy:boolean; hasAnswer:boolean; hasTarget:boolean;
  sources:string[]; onMaterials:()=>void; onSubmit:()=>void; message:string;
  choices:InsightCandidate[]; onChoose:(candidate:InsightCandidate)=>void;
}) {
  const composing = useRef(false);
  return <section className="insight-question-panel" aria-label="向资料提问">
    <label htmlFor="insight-question-input">{hasAnswer ? "继续追问" : hasTarget ? "想核对这条判断的哪一点？" : "你的问题"}</label>
    <form onSubmit={event=>{event.preventDefault();if (!busy && value.trim()) onSubmit();}}>
      <textarea id="insight-question-input" aria-label="洞察问题" rows={2} maxLength={1200} value={value} disabled={busy}
        placeholder={hasAnswer ? "继续问，也可以输入「保留这条」或「更新这条」" : "输入你关心的问题"}
        onChange={event=>setValue(event.target.value)}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
        onKeyDown={event=>{if(event.key==="Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current && event.keyCode!==229) {
          event.preventDefault();if(!busy&&value.trim()) onSubmit();
        }}}/>
      <div className="insight-question-actions">
        <button type="button" disabled={busy} onClick={onMaterials}><Plus size={14}/>选择资料</button>
        <button type="submit" className="insights-primary" disabled={busy||!value.trim()}><ArrowUp size={14}/>{hasAnswer ? "发送" : "提问"}</button>
      </div>
    </form>
    {sources.length>0&&<ul aria-label="本次资料">{sources.map((title,i)=><li key={i}><FileText size={13}/>{title}</li>)}</ul>}
    {message&&<p role="status">{message}</p>}
    {choices.length>0&&<div className="insight-question-options">{choices.map(candidate=><button type="button"
      disabled={busy} key={candidate.findingPointer} onClick={()=>onChoose(candidate)}>
      {(findingSections(candidate.text??"").body || candidate.text || "选择发现").slice(0,100)}
    </button>)}</div>}
  </section>;
}
