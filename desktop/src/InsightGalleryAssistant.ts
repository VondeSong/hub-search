import {useContext, useRef, useState, useSyncExternalStore} from "react";
import {AgentPanelContext} from "./StandaloneAgentLauncher";
import {getCodexAccountSnapshot, refreshCodexAccounts, useCodexAccounts} from "./CodexAccounts";
import {startDiscoveryRun} from "./InsightDiscovery";
import {galleryCommand, questionWithFinding, readGalleryFinding, readGalleryScope, withinGalleryScope, type FindingRef} from "./InsightGalleryContext";
import type {Insight} from "./InsightTypes";
import {runtimeCapabilities} from "./RuntimePlatform";
import {subscribeUserProfileStorage, userProfileStorage} from "./UserProfileStorage";

type Status = Parameters<typeof startDiscoveryRun>[1] & {work:{grant:Parameters<typeof withinGalleryScope>[0]; authorizationVersion:number}};
type Session = {id:string; scope:string; finding?:FindingRef};
type Pending = {id:string; scope:string; fingerprint:string; clientMessageId:string; initial:boolean; queued:boolean};
type Stored = {last?:Session; pending?:Pending};
function storageKey() {
  const account = getCodexAccountSnapshot();
  return "hub.insights.gallery.chat.v1." + encodeURIComponent(account.selected) + "." + encodeURIComponent(account.current?.scopeId ?? "local");
}
function stored(key:string): Stored {
  const raw = userProfileStorage.getItem(key);
  try {
    const parsed = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    const isSession = (value?:Session) => typeof value?.id==="string" && typeof value.scope==="string";
    return {last:isSession(parsed.last) ? parsed.last : undefined,
      pending:isSession(parsed.pending) && typeof parsed.pending.clientMessageId==="string" && typeof parsed.pending.fingerprint==="string" ? parsed.pending : undefined};
  } catch {return {};}
}
async function fingerprint(text:string) {
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}

export function useInsightGalleryAssistant() {
  const open = useContext(AgentPanelContext);
  useCodexAccounts(runtimeCapabilities.desktop);
  const key = storageKey();
  const saved = useSyncExternalStore(subscribeUserProfileStorage, () => userProfileStorage.getItem(key));
  const lock = useRef(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");

  const enter = async (question:string, finding?:Insight, resume=false):Promise<boolean> => {
    const text = question.trim();
    if (lock.current || (!text && !finding && !resume)) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    let committed = false;
    try {
      if (!open) throw Error("无法打开助手，请重新进入洞察。");
      if (!getCodexAccountSnapshot().loaded || getCodexAccountSnapshot().loading) await refreshCodexAccounts();
      const account = storageKey();
      const ensureAccount = () => {if (getCodexAccountSnapshot().busy || account!==storageKey()) throw Error("助手账号已切换，请重新打开对话。");};
      ensureAccount();
      const scope = await readGalleryScope();
      const scopeKey = JSON.stringify(scope);
      const state = stored(account);
      const save = () => userProfileStorage.setItem(account,JSON.stringify(state));
      const selected = finding ? {id:finding.id,revision:finding.headRevision,workId:finding.workId} : undefined;
      const ref = selected ?? (state.last?.scope === scopeKey ? state.last.finding : undefined);
      let context:Awaited<ReturnType<typeof readGalleryFinding>>|undefined;
      if(ref) {
        try {context=await readGalleryFinding(ref,scope);}
        catch(reason) {
          if(selected || resume) throw reason;
          // A free question still works when its former context is no longer available.
          delete state.last;
          save();
        }
      }
      const show = (id:string) => {
        ensureAccount();
        open({workId:id, gallery:true, ...((selected || resume) && ref ? {question:{id:crypto.randomUUID(),text:"",finding:ref}} : {})});
      };
      if (selected || resume) {
        const id = selected?.workId ?? state.last?.id;
        if (!id || (!selected && state.last?.scope !== scopeKey)) throw Error("查找范围已变化，请从当前范围重新开聊。");
        if (!ref) {
          const status = await galleryCommand<Status>({action:"status",id});
          if(status.work.state==="revoked" || !withinGalleryScope(status.work.grant,scope)) throw Error("这段对话的资料已不在当前查找范围。");
        }
        show(id);
        if (selected) {state.last = {id,scope:scopeKey,finding:selected}; save();}
        return true;
      }
      const message = context ? questionWithFinding(text,context) : text;
      const identity = await fingerprint(message);
      const retry = state.pending?.scope===scopeKey && state.pending.fingerprint===identity ? state.pending : undefined;
      const id = retry?.id ?? (state.last?.scope===scopeKey ? state.last.id : undefined);
      if([...message].length > (id ? 4000 : 2000)) throw Error(id ? "这次提问有些长，请缩短到 4000 字以内。" : "开场的问题请放在 2000 字以内，其余内容可以接着聊。");
      ensureAccount();
      let status:Status;
      if(id) {
        try {status = await galleryCommand<Status>({action:"status",id});}
        catch(reason) {
          if(String(reason).includes("调查不存在")) { delete state.last; delete state.pending; save(); }
          throw reason;
        }
        if (status.work.state==="revoked" || !withinGalleryScope(status.work.grant,scope)) {
          delete state.last; delete state.pending; save();
          throw Error("这段对话的资料范围已改变，重新发送可以从当前资料开聊。");
        }
      } else {
        status = await galleryCommand<Status>({action:"create",goal:message,successCriteria:"",anchor:null,grant:{libraryIds:[],notes:[],readingItemKeys:[]}});
      }
      const pending = retry ?? {id:status.work.id,scope:scopeKey,initial:!id,fingerprint:identity,clientMessageId:crypto.randomUUID(),queued:!!id && !!(status.lifecycle?.activeRunId || status.runActive)};
      state.pending = pending;
      save();
      ensureAccount();
      const queued = pending.queued;
      const request = {id:pending.id,text:message,clientMessageId:pending.clientMessageId};
      status = await galleryCommand<Status>(queued
        ? {...request,action:"followup",deliveryMode:"queue",expectedAuthorizationVersion:status.work.authorizationVersion}
        : {...request,action:"message",expectedRevision:status.work.revision,...(pending.initial ? {initialRequest:true,setLibraryIds:scope.libraryIds,addSources:scope.readingItemKeys.map(itemKey=>({kind:"reading",itemKey}))} : {})});
      committed = true;
      state.last = {id:pending.id, scope:scopeKey};
      delete state.pending;
      save();
      show(pending.id);
      if (!queued && !status.lifecycle?.requiresExplicitResume) {
        void startDiscoveryRun(pending.id,status).catch(reason => {
          if(storageKey()===account) setError("提问已保存在这段对话里。"+String(reason));
        });
      }
      return true;
    } catch (reason) {
      setError((committed ? "提问已保存。":"")+(reason instanceof Error ? reason.message : String(reason)));
      return committed;
    } finally {lock.current=false;setBusy(false);}
  };
  let hasSession = false;
  try {hasSession = !!(saved && (JSON.parse(saved) as Stored).last?.id);} catch { /* Invalid preferences cannot open a conversation. */ }
  return {ask:(question:string,finding?:Insight)=>enter(question,finding), resume:hasSession ? ()=>{void enter("",undefined,true);} : undefined,busy,error};
}
