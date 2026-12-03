// @vitest-environment jsdom
import {act,StrictMode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {InsightDiscovery} from "./InsightDiscovery";
import type {InsightQuestionIntent} from "./InsightQuestionComposer";
import type {Insight} from "./InsightTypes";
import type {useInsights} from "./useInsights";
import type {AgentMaterial} from "./AgentMaterials";

const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock("@tauri-apps/api/core",()=>({invoke}));
vi.mock("@tauri-apps/api/event",()=>({listen:async()=>()=>{}}));
const material:AgentMaterial={locator:{kind:"note",libraryId:"notes",documentId:"picnic",pageId:null},title:"周末野餐记录",path:"周末/野餐",libraryName:"周报"};
const excerpt={title:material.title,sourcePath:material.path,locator:material.locator,version:{digest:"original"},content:"公园周六下雨，场地改到活动室。",startChar:0,endChar:17,totalChars:17};
const origin={workId:"work",deliveryRecordId:"delivery",deliveryHash:"hash",runId:"run",generatedAt:1};
const citation={evidenceId:"e1",quote:"场地改到活动室",excerpt};
const saved={id:"picnic-finding",workId:"work",headRevision:3,rowRevision:5,validity:"available",snapshot:{text:"原计划在公园野餐。",sourceCitations:[citation],contextDependencies:[],origin,userContextRefs:[]}} as unknown as Insight;
const save=vi.fn(),followed=vi.fn();
let host:HTMLDivElement,root:Root,count:number,workConfig:Record<string,unknown>,items:Insight[],finished:boolean;

function buttons(name:string){return [...host.querySelectorAll("button")].filter(button=>button.textContent?.trim()===name);}
async function click(name:string){const b=buttons(name)[0];expect(b).toBeTruthy();await act(async()=>b.click());}
async function type(value:string){
 const area=host.querySelector<HTMLTextAreaElement>('textarea[aria-label="洞察问题"]')!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,value);
   area.dispatchEvent(new Event("input",{bubbles:true}));});
}
async function mount(intent:InsightQuestionIntent={},target?:Insight,onDraftChange?:(draft:InsightQuestionIntent)=>void){
 const data={items,more:null,unresolved:null,saveCandidate:save} as unknown as ReturnType<typeof useInsights>;
 await act(async()=>root.render(<StrictMode><InsightDiscovery data={data} target={target} intent={intent} onDraftChange={onDraftChange} onShowFollowedChanges={followed} onOpenWork={()=>{}} onView={()=>{}}/></StrictMode>));
}
beforeEach(()=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 localStorage.clear();items=[];finished=false;count=1;workConfig={};
 host=document.createElement("div");document.body.append(host);root=createRoot(host);
 save.mockReset().mockResolvedValue({item:saved});followed.mockClear();
 invoke.mockReset().mockImplementation(async(_cmd,{args})=>{
  const sources=[{title:material.title,path:material.path,locator:material.locator,version:excerpt.version}];
  const candidates=Array.from({length:count},(_,i)=>({eligibility:"verifiedSources",findingPointer:"/findings/"+i,
    text:"## 发现\n"+["野餐改在活动室","食物安排沿用原计划"][i]+"\n## 限制与未知\n人数尚未确认。",sourceCitations:[citation]}));
  const read=()=>({workId:"work",workRevision:7,config:workConfig,sources,results:finished?{origin,candidates,contextOptions:[]}:null});
  switch(args.action){
   case "insightDiscoveryPrepare":workConfig={...args,previousText:items.find(item=>item.id===args.targetInsightId)?.snapshot?.text??""};finished=false;return read();
   case "status":return {work:{id:"work",revision:7,report:finished?{summary:"正式分析回答"}:null},runActive:false,lifecycle:{requiresExplicitResume:false,executionModes:{quick:true}},assistantOptions:{model:{provider:"test"}}};
   case "respond":finished=true;return {};
   case "insightDiscoveryRead":return read();
   case "insightAnalysisScope":return {sources:sources.map(s=>({...s,sourcePath:s.path}))};
   case "insightDetail":return saved;
   case "insightDiscoverySource":return excerpt;
   case "insightHistoryLibraries":return {libraries:[]};
   case "materials":return {notes:[material],snapshot:"1",total:1,nextOffset:null};
   default:throw Error("Unexpected action "+args.action);
  }
 });
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
it("does not resume unrelated work or run a model to list changes",async()=>{
 localStorage.setItem("hub.insights.discovery.last.v1","other");
 await mount({question:"/关注"});await click("提问");
 expect(followed).toHaveBeenCalledOnce();expect(invoke).not.toHaveBeenCalled();
 await type("我关注的事情最近有什么变化？");await click("提问");
 expect(workConfig).toMatchObject({question:"我关注的事情最近有什么变化？",scopePolicy:"workspace",notes:[],id:""});
 expect(invoke.mock.calls.filter(([,v])=>v.args.action==="respond")).toHaveLength(1);
});
it("starts from a question in the remembered scope and keeps that Work's grant for follow-ups",async()=>{
 localStorage.setItem("hub.insights.search-scope.v1",JSON.stringify({libraries:[{id:"notes",name:"笔记"}],readings:[{id:"reading-1",name:"预约公告"}]}));
 await mount({question:"下周末的预约有变化吗？"});
 expect(invoke).not.toHaveBeenCalled();
 await click("提问");
 expect(workConfig).toMatchObject({notes:[],searchScope:{libraryIds:["notes"],readingItemKeys:["reading-1"]}});
 localStorage.setItem("hub.insights.search-scope.v1",JSON.stringify({libraries:[{id:"other",name:"其他库"}],readings:[]}));
 await type("再看看周六的安排");await click("发送");
 expect(workConfig.id).toBe("work");expect(workConfig.searchScope).toBeUndefined();
 const heading=host.querySelector('h2[aria-label="本次问题"]')!;
 const findings=host.querySelector('.idd-results')!, followup=host.querySelector('textarea')!;
 expect(heading.textContent).toBe("再看看周六的安排");
 expect(heading.compareDocumentPosition(findings)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(findings.compareDocumentPosition(followup)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

});
it("stops on an unreadable scope preference",async()=>{
 localStorage.setItem("hub.insights.search-scope.v1",'{"libraries":"all","readings":[]}');
 await mount({question:"这周有什么变化？"});await click("提问");
 expect(host.textContent).toContain("上次限定的资料范围无法读取");
 expect(invoke.mock.calls.some(([,v])=>v?.args?.action==="insightDiscoveryPrepare")).toBe(false);
});
it("lets the user correct a rejected scope but preserves an unanswered request for an exact retry",async()=>{
 await mount({question:"周末在哪里见？",materials:[material]});
 invoke.mockRejectedValueOnce("INSIGHT_PREPARE_REJECTED: 所选资料已停用");
 await click("提问");
 const key="hub.insights.discovery.prepare.v1";
 expect(localStorage.getItem(key)).toBeNull();
 expect(host.textContent).toContain("所选资料已停用");
 invoke.mockRejectedValueOnce("连接中断");
 await click("提问");
 const pending=JSON.parse(localStorage.getItem(key)!);
 expect(pending.question).toBe("周末在哪里见？");
 await click("核对上次准备并继续");
 const attempts=invoke.mock.calls.map(([,v])=>v.args).filter(a=>a.action==="insightDiscoveryPrepare");
 expect(attempts[1]).toEqual(attempts[2]);
 expect(localStorage.getItem(key)).toBeNull();
});
it("opens a newer investigation without starting another run or erasing another window's pending request",async()=>{
 const key="hub.insights.discovery.prepare.v1";
 localStorage.setItem(key,JSON.stringify({operationId:"older",action:"insightDiscoveryPrepare"}));
 await mount();
 localStorage.setItem(key,JSON.stringify({operationId:"other-window"}));
 invoke.mockResolvedValueOnce({prepareState:"superseded",workId:"work"});
 await click("核对上次准备并继续");
 expect(JSON.parse(localStorage.getItem(key)!)).toEqual({operationId:"other-window"});
 expect(invoke.mock.calls.some(([,v])=>v.args.action==="insightDiscoveryRead"&&v.args.id==="work")).toBe(true);
 expect(invoke.mock.calls.some(([,v])=>v.args.action==="respond")).toBe(false);
});
it("hides a committed preparation when its source grant has changed",async()=>{
 const key="hub.insights.discovery.prepare.v1";
 localStorage.setItem(key,JSON.stringify({operationId:"reopened",action:"insightDiscoveryPrepare"}));
 await mount();
 invoke.mockResolvedValueOnce({prepareState:"committedUnavailable",workId:"work"});
 await click("核对上次准备并继续");
 expect(localStorage.getItem(key)).toBeNull();
 expect(localStorage.getItem("hub.insights.discovery.last.v1")).toBe("work");
 expect(host.textContent).toContain("资料权限已改变");
 expect(invoke.mock.calls.some(([,v])=>v.args.action==="respond")).toBe(false);
});
it("compares a matched real locator in the original Work, exposes quotes, and updates once",async()=>{
 const oldText="## 发现\n原计划在公园野餐。\n## 适用条件\n天气晴朗时适用。";
 items=[{...saved,snapshot:{...saved.snapshot!,text:oldText}}];
 await mount({materials:[material],question:"这会改变我上次的判断吗？"},items[0]);
 expect(invoke.mock.calls.filter(([,v])=>v.args.action==="insightDiscoveryPrepare")).toHaveLength(0);await click("提问");
 expect(workConfig).toMatchObject({id:"work",targetInsightId:saved.id,targetRevision:5,notes:[material.locator]});
 expect(host.textContent).toContain("场地改到活动室");expect(host.textContent).toContain("人数尚未确认");
 expect(host.querySelector(".idd-compare-grid section")?.textContent).toContain("原计划在公园野餐");
 expect(host.querySelector(".idd-compare-grid section")?.textContent).not.toContain("天气晴朗时适用");
 await click("查看原文位置");expect(host.textContent).toContain(excerpt.content);await click("返回发现");
 await type("保留这条");await click("发送");expect(save).not.toHaveBeenCalled();
 expect(host.textContent).toContain("要保留原判断，还是采用本次结果");
 await type("更新这条");await click("发送");expect(save).toHaveBeenCalledOnce();
 expect(save.mock.calls[0]).toEqual([origin,expect.objectContaining({findingPointer:"/findings/0"}),saved,[],[],"revise"]);
 await type("更新这条");await click("发送");expect(save).toHaveBeenCalledOnce();
});
it("asks which candidate to retain, then carries the saved identity into a real follow-up",async()=>{
 count=2;await mount({materials:[material],question:"周六怎么安排？"});await click("提问");
 await type("保留这条");await click("发送");expect(save).not.toHaveBeenCalled();
 await click("食物安排沿用原计划");expect(save.mock.calls[0][1].findingPointer).toBe("/findings/1");
 await type("那人数有没有变化？");await click("发送");
 expect(workConfig).toMatchObject({id:"work",question:"那人数有没有变化？",targetInsightId:saved.id,targetRevision:5});
 expect(invoke.mock.calls.filter(([,v])=>v.args.action==="respond")).toHaveLength(2);
});
it("uses the selected page as the starting point exactly once for a shortcut",async()=>{
 const selected={...material,locator:{...material.locator,pageId:"chapter-2"}};
 await mount({materials:[selected],launchKey:"command-one"});
 const calls=invoke.mock.calls.map(([,v])=>v.args);
 expect(calls.filter(c=>c.action==="insightDiscoveryPrepare")).toHaveLength(1);
 expect(workConfig).toMatchObject({id:"",operationId:"command-one",notes:[selected.locator],scopePolicy:"workspace"});
 expect(workConfig.targetInsightId).toBeUndefined();
 expect(calls.filter(c=>c.action==="respond")).toHaveLength(1);
 expect(host.querySelector("textarea")).toBeNull();expect(host.textContent).toContain("野餐改在活动室");
 await click("进一步核对");expect(host.querySelector("textarea")).toBeTruthy();
});
it("continues a saved shortcut finding with the original work and sources",async()=>{
 await mount({materials:[material],launchKey:"follow-shortcut"});
 await click("保留这条发现");await click("加入后续记录");
 expect(host.querySelector("textarea")).toBeTruthy();
 await type("再核对一下集合地点");await click("提问");
 expect(workConfig).toMatchObject({id:"work",targetInsightId:saved.id,targetRevision:5,question:"再核对一下集合地点"});
 expect(workConfig.scopePolicy).toBeUndefined();
 expect(invoke.mock.calls.filter(([,v])=>v.args.action==="respond")).toHaveLength(2);
});
it("keeps a recovered investigation distinct and starts the requested shortcut in one click afterwards",async()=>{
 const deferred={...material,title:"新选中的笔记",locator:{...material.locator,documentId:"new-note"}};
 const oldQuestion="原先在核对哪一天？";
 localStorage.setItem("hub.insights.discovery.prepare.v1",JSON.stringify({operationId:"recover-A",action:"insightDiscoveryPrepare",id:"",question:oldQuestion,notes:[material.locator]}));
 await mount({materials:[deferred],launchKey:"start-B"});
 expect(invoke.mock.calls.some(([,v])=>v.args.action==="respond")).toBe(false);
 await click("核对上次准备并继续");
 expect(host.querySelector('[aria-label="本次问题"]')?.textContent).toBe(oldQuestion);
 expect(host.querySelector('[aria-label="查找起点"]')?.textContent).toBe(material.title);
 expect(workConfig.operationId).toBe("recover-A");
 await click("从「新选中的笔记」开始新发现");
 expect(workConfig).toMatchObject({id:"",operationId:"start-B",notes:[deferred.locator],scopePolicy:"workspace"});
 expect(invoke.mock.calls.filter(([,v])=>v.args.action==="respond")).toHaveLength(2);
});
it("does not infer a previous finding from a question or matching source",async()=>{
 items=[saved];await mount({materials:[material],question:"这会改变我上次的判断吗？"});await click("提问");
 expect(workConfig).toMatchObject({id:"",question:"这会改变我上次的判断吗？"});
 expect(workConfig.targetInsightId).toBeUndefined();
});
it("opens optional material selection with a command without running the model",async()=>{
 await mount({question:"/资料"});await click("提问");expect(host.querySelector(".idd-materials")).toBeTruthy();
 await type("/资料");await click("提问");expect(host.querySelector(".idd-materials")).toBeTruthy();
 expect(invoke.mock.calls.some(([,v])=>v.args.action==="respond")).toBe(false);
});
it("explicitly restores a delivered finding without running or duplicating an already saved origin",async()=>{
 localStorage.setItem("hub.insights.discovery.last.v1","work");finished=true;
 items=[{...saved,snapshot:{...saved.snapshot!,findingPointer:"/findings/0"} as Insight["snapshot"]}];
 await mount();expect(invoke).not.toHaveBeenCalled();await click("继续上次分析");
 expect(host.textContent).toContain("已保留，已进入发现列表");
 await type("保留这条");await click("发送");expect(host.textContent).toContain("已经保留");
 expect(save).not.toHaveBeenCalled();expect(invoke.mock.calls.filter(([,v])=>v.args.action==="respond")).toHaveLength(0);
});
it("reports the current question and selected notes for a host-selected comparison",async()=>{
 const listener=vi.fn();
 await mount({materials:[material]},undefined,listener);await type("和上周相比，集合地点变了吗？");
 expect(listener.mock.calls[listener.mock.calls.length-1][0]).toEqual({question:"和上周相比，集合地点变了吗？",materials:[material]});
 expect(invoke).not.toHaveBeenCalled();
});
