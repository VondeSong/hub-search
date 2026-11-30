/* Axis offline flashcard data, scheduling and transfer. Loaded as a classic script for file://. */
window.AxisReviewData = (() => {
  "use strict";

  const types = Object.freeze({qa:"问答卡", cloze:"填空卡", multiple_choice:"选择题",
    typed_answer:"输入答案", ordering:"排序卡", image_occlusion:"图片遮挡卡"});
  const ratings = ["重来", "吃力", "记得", "轻松"];
  const stages = {new:"新卡", due:"待复习", learning:"学习中", mastered:"长期复习", suspended:"已暂停"};
  const legacyLabels = ["重来","困难","良好","简单"];
  const legacyMinutes = [10,1440,5760,12960];
  const dayMs = 86400000;
  const id = () => crypto.randomUUID();
  const now = () => Date.now();
  const day = (date = new Date()) => [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
  const verified = ["reviewDecks","reviewFolders","reviewEvents","reviewTombstones","reviewQuality","reviewPrefs"];
  const keys = [...verified, "reviewTransfer", "reviewViews", "reviewTreeOpen", "reviewEditorDraft", "reviewRound", "inboxCards"];
  const array = value => Array.isArray(value) ? value : [];
  const record = value => value && typeof value==="object" && !Array.isArray(value);
  const initialView = () => ({name:"列表", layout:"list", density:"comfortable", showAll:true, subdecks:false, hidden:[], colorRules:[]});
  const sortName = (a,b) => a.name.localeCompare(b.name, "zh-CN");
  const searchText = value => String(value ?? "").normalize("NFKC").trim().replace(/\s+/g," ").toLocaleLowerCase();
  const contains = (text, query) => searchText(query).split(" ").every(term=>searchText(text).includes(term));
  const front = card => card.cardType==="cloze" ? card.front.replace(/\{\{c\d+::([^{}]+)\}\}|\{\{([^{}]+)\}\}/gi, (_,anki,simple) => {
    const hint = anki?.split("::")[1];
    return hint ? "［"+hint+"］" : "［…］";
  }) : card.front;
  const ordering = card => card.cardData.items?.length ? card.cardData.items : card.back.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const cleanCard = (value, draft = false) => ({
    ...value, front:String(value.front ?? value.question ?? ""), back:String(value.back ?? value.answer ?? ""),
    source:String(value.source ?? value.sourceTitle ?? ""), sourcePath:String(value.sourcePath ?? ""),
    docId:String(value.docId ?? value.sourceDocumentId ?? ""), explanation:String(value.explanation ?? ""),
    cardType:Object.hasOwn(types,value.cardType) ? value.cardType : "qa", cardData:record(value.cardData) ? value.cardData : {},
    media:array(value.media), tags:array(value.tags), generation:record(value.generation) ? value.generation : {},
    customFields:record(value.customFields) ? value.customFields : {},
    createdAt:value.createdAt || 0, updatedAt:value.updatedAt || value.createdAt || 0,
    ...(draft ? {} : {status:value.status==="suspended" ? "suspended" : "active",
      dueAt:value.dueAt ?? 0, repetitions:value.repetitions ?? 0, lapses:value.lapses ?? 0, intervalDays:value.intervalDays ?? 0})
  });
  const isNew = card => !card.repetitions && !card.lapses;
  const scheduleKey = card => card ? [card.dueAt,card.repetitions,card.lapses,card.lastReviewedAt ?? 0].join(":") : "";
  const isDue = (card, at=now()) => card.status!=="suspended" && card.dueAt<=at;
  const stage = (card, at=now()) => card.status==="suspended" ? "suspended" : isNew(card) ? "new" : isDue(card,at) ? "due" : card.intervalDays>=21 ? "mastered" : "learning";

  // FSRS-6 scalar equations from fsrs-rs 6.6.2 (BSD-3-Clause, see review-fsrs-license.txt).
  // Hub's frozen default profile, whole elapsed days and fixed 600-second Again step.
  const weights = [0.212,1.2931,2.3065,8.2956,6.4133,0.8334,3.0194,0.001,1.8722,
    0.1666,0.796,1.4835,0.0614,0.2629,1.6483,0.6014,1.8729,0.5425,0.0912,0.0658,0.1542];
  const decay = -weights[20];
  const factor = Math.expm1(Math.log(0.9)/decay);
  const clamp = (v,min,max) => Math.min(max, Math.max(min, v));
  const retrievability = (stability, elapsed) => (1 + factor * elapsed / stability) ** decay;
  const initialDifficulty = rating => weights[4] - Math.expm1(weights[5]*(rating-1));

  function nextSchedule(card, rating, at=now()) {
    let stability = weights[rating-1], difficulty = initialDifficulty(rating);
    if (card.memory) {
      const s = card.memory.stability, d = card.memory.difficulty;
      const elapsed = Math.floor(Math.max(0,at-card.lastReviewedAt)/dayMs);
      const r = retrievability(s,elapsed);
      const difficultyChange = d - weights[6]*(rating-3)*(10-d)/9;
      difficulty = difficultyChange + weights[7]*(initialDifficulty(4)-difficultyChange);
      if (!elapsed) {
        const growth = Math.exp(weights[17]*(rating-3+weights[18])) * s**(-weights[19]);
        stability = s * (rating>=2 ? Math.max(1,growth) : growth);
      } else if (rating===1) {
        const failure = weights[11] * d**(-weights[12]) * ((s+1)**weights[13]-1) * Math.exp((1-r)*weights[14]);
        stability = Math.min(failure,s/Math.exp(weights[17]*weights[18]));
      } else {
        const hard = rating===2 ? weights[15] : 1, easy = rating===4 ? weights[16] : 1;
        stability = s * (1+Math.exp(weights[8])*(11-d)*s**(-weights[9])*Math.expm1((1-r)*weights[10])*hard*easy);
      }
    }
    stability = clamp(stability,0.001,36500);
    const intervalDays = rating===1 ? 600000/dayMs : clamp(Math.round(stability),1,36500);
    return {dueAt:at+Math.round(intervalDays*dayMs), intervalDays, lastReviewedAt:at, status:card.status,
      memory:{stability,difficulty:clamp(difficulty,1,10)}, repetitions:rating===1 ? 0 : card.repetitions+1,
      lapses:card.lapses+(rating===1 ? 1 : 0)};
  }

  function legacySchedule(rating) {
    const rank = legacyLabels.indexOf(rating?.label)+1;
    if (!rank || !Number.isFinite(rating.next)) return {};
    const intervalDays = legacyMinutes[rank-1]/1440;
    const lastReviewedAt = rating.next-legacyMinutes[rank-1]*60000;
    const memory = nextSchedule({repetitions:0,lapses:0},rank,lastReviewedAt).memory;
    return {dueAt:rating.next, intervalDays, lastReviewedAt, repetitions:rank===1 ? 0 : 1, lapses:rank===1 ? 1 : 0, memory};
  }

  const defaults = () => ({reviewDecks:[], reviewFolders:[], reviewEvents:[], reviewTombstones:[], reviewQuality:[],
    reviewPrefs:{limit:10, session:20, extra:0, day:"", updatedAt:0},
    reviewTransfer:{lastExport:0,lastMerge:0,changedAt:0}, reviewViews:{}, reviewTreeOpen:[], reviewEditorDraft:null});

  function initialize(state,cards, fresh) {
    if (state.reviewSchema===1) return;
    const commonDeck = "UI 视觉与 Craft 交互细节";
    const date = now();
    const names = [...new Set([...cards.map(card=>card.deck || "未归组"),commonDeck])];
    const nameIds = new Map(names.map((name,index)=>[name,"deck-"+(index+1)]));
    Object.assign(state, defaults());
    state.reviewDecks = names.map(name=>({id:nameIds.get(name),name,parentId:"",folderId:"",updatedAt:0}));
    const demoQuestions = {
      "fc-1":{cardType:"multiple_choice",cardData:{options:["仅限定本机搜索范围","同时授权上传资料库"],correctIndex:0}},
      "fc-2":{cardType:"ordering",cardData:{items:["已存本机","已上传 OSS","已写入 OS"]}}
    };
    for (const card of cards) {
      const migrated = legacySchedule(state.reviewRatings?.[card.id]);
      Object.assign(card, cleanCard({...demoQuestions[card.id],...card,...migrated,
        updatedAt:Math.max(card.updatedAt ?? 0,migrated.lastReviewedAt ?? 0)}));
      card.deckId = nameIds.get(card.deck || "未归组");
      if (card.lastReviewedAt) state.reviewEvents.push({
        id:"legacy-"+card.id, cardId:card.id, rating:legacyLabels.indexOf(state.reviewRatings[card.id].label)+1,
        at:card.lastReviewedAt, elapsedMs:0, newCard:true, legacy:true, updatedAt:card.lastReviewedAt
      });
    }
    if (fresh) {
      const parentId = nameIds.get(commonDeck);
      const childId = "demo-review-types";
      state.reviewDecks.push({id:childId,name:"题型示例",parentId,folderId:"",updatedAt:0});
      const examples = [
        {id:"demo-cloze",front:"复习前先{{c1::主动回想}}，再翻面核对。",back:"主动回想",cardType:"cloze"},
        {id:"demo-typed",front:"Hub 使用哪种算法计算闪卡下次复习间隔？",back:"FSRS",cardType:"typed_answer"},
        {id:"demo-image",front:"观察工位照片，遮住的是检查区的哪个位置？",back:"工位照片左上方的设备区。",cardType:"image_occlusion",
          cardData:{occlusions:[{x:.04,y:.08,width:.38,height:.29,label:"设备区"}]},
          media:[{url:"media/journal/test-bench.jpg",title:"工位示例照片",mimeType:"image/jpeg",placement:"question"}]}
      ];
      cards.push(...examples.map(card=>cleanCard({...card,deck:"题型示例",deckId:childId,source:"Axis 本地题型示例",createdAt:0,dueAt:date})));
    }
    state.inboxCards = array(state.inboxCards).map(item=>cleanCard(item,true));
    const round = state.reviewRound;
    if (round && Array.isArray(round.queue)) {
      round.deck = nameIds.get(round.deck) || "";
      round.includeSubdecks = false;
      round.startedAt = date;
      round.elapsedMs = 0;
      round.ratedCount = Math.max(0,round.total-round.queue.length);
      const byId=new Map(cards.map(card=>[card.id,card]));
      const translate=(card,response)=>card?.cardType==="ordering" && Array.isArray(response) && response.every(Number.isInteger)
        ? response.map(index=>ordering(card)[index]).filter(Boolean) : response;
      round.scheduleKeys = Object.fromEntries(round.queue.map(key=>[key,scheduleKey(byId.get(key))]));
      round.response=translate(byId.get(round.queue[0]),round.response);
      const last = round.last;
      if (last) {
        last.before = {...legacySchedule(last.prior)};
        last.eventId = "legacy-"+last.id;
        last.response = translate(byId.get(last.id),last.response);
      }
    } else state.reviewRound=null;
    state.reviewSchema = 1;
  }

  function descendants(decks, root) {
    const pending = [root], found = new Set();
    const children = new Map();
    for (const deck of decks) {
      if (!children.has(deck.parentId)) children.set(deck.parentId,[]);
      children.get(deck.parentId).push(deck.id);
    }
    while (pending.length) {
      const current = pending.pop();
      if (found.has(current)) continue;
      found.add(current);
      for (const child of children.get(current) ?? []) pending.push(child);
    }
    return found;
  }

  function deckPath(decks, key) {
    const names = [], seen = new Set();
    while (key && !seen.has(key)) {
      seen.add(key);
      const deck = decks.find(d=>d.id===key);
      if (!deck) break;
      names.unshift(deck.name);
      key = deck.parentId;
    }
    return names.join(" / ");
  }

  function scopedCards(state,cards,deck,withChildren=false) {
    if (!deck) return cards;
    if (!withChildren) return cards.filter(card=>card.deckId===deck);
    const ids = descendants(state.reviewDecks,deck);
    return cards.filter(card=>ids.has(card.deckId));
  }

  function plan(state,cards,deck="",withChildren=false,at=now()) {
    const due = scopedCards(state,cards,deck,withChildren).filter(card=>isDue(card,at));
    const order = (a,b) => a.dueAt-b.dueAt || b.createdAt-a.createdAt || a.id.localeCompare(b.id);
    const matured = due.filter(c=>!isNew(c)).sort(order);
    const fresh = due.filter(isNew).sort(order);
    const today = day(new Date(at)), prefs=state.reviewPrefs;
    const studied = new Set(state.reviewEvents.filter(event=>event.newCard && day(new Date(event.at))===today).map(e=>e.cardId)).size;
    const dailyLimit = prefs.limit ? prefs.limit+(prefs.day===today ? prefs.extra : 0) : 0;
    const available = dailyLimit ? Math.max(0,dailyLimit-studied) : fresh.length;
    const eligible = [...matured,...fresh.slice(0,available)];
    return {cards:prefs.session ? eligible.slice(0,prefs.session) : eligible, eligible:eligible.length, mature:matured.length,
      newWaiting:Math.max(0,fresh.length-available), newAvailable:Math.min(fresh.length,available), studied,dailyLimit};
  }

  function initialResponse(card) {
    if (card.cardType!=="ordering") return null;
    const items = [...ordering(card)];
    if (items.length>1) items.push(items.shift());
    return items;
  }

  function makeRound(state,cards,deck,includeSubdecks) {
    const selected = plan(state,cards,deck,includeSubdecks).cards;
    if (!selected.length) return null;
    return {id:id(), deck, includeSubdecks, queue:selected.map(c=>c.id), total:selected.length,
      scheduleKeys:Object.fromEntries(selected.map(c=>[c.id,scheduleKey(c)])),
      face:"question", response:initialResponse(selected[0]), elapsedMs:0, startedAt:now(), ratedCount:0, last:null, paused:false};
  }

  function stats(state,cards,at=now()) {
    const events = state.reviewEvents;
    const cutoff = at-30*dayMs;
    const recent = events.filter(event=>event.at>=cutoff && event.at<=at);
    const timed = recent.filter(event=>event.elapsedMs>0 && event.elapsedMs<=300000);
    const counts = [0,0,0,0], daily = new Map();
    for (const event of events) {
      counts[event.rating-1]++;
      const date = day(new Date(event.at));
      daily.set(date,(daily.get(date) ?? 0)+1);
    }
    const active = cards.filter(card=>card.status!=="suspended");
    const scheduled = active.filter(card=>!isNew(card) && card.dueAt>at);
    const memory = active.filter(card=>card.memory);
    const future = new Map();
    for (const card of scheduled) {
      const date = day(new Date(card.dueAt));
      future.set(date,(future.get(date) ?? 0)+1);
    }
    const today = day(new Date(at));
    return {counts,daily,future, today, total:events.length,todayReviews:daily.get(today) ?? 0,
      meanMs:timed.length>=5 ? timed.reduce((sum,event)=>sum+event.elapsedMs,0)/timed.length : null,
      recentRetention:recent.length ? recent.filter(event=>event.rating>=3).length/recent.length : null,
      retention:events.length ? (counts[2]+counts[3])/events.length : null,
      nextDue:scheduled.reduce((min,c)=>Math.min(min,c.dueAt),Infinity),
      newCards:active.filter(isNew).length, suspended:cards.length-active.length,
      learned:active.filter(card=>!isNew(card)&&card.intervalDays>=21).length,
      learning:active.filter(card=>!isNew(card)&&card.intervalDays<21).length,
      leeches:active.filter(card=>card.lapses>=2).length,
      meanStability:memory.length ? memory.reduce((sum,card)=>sum+card.memory.stability,0)/memory.length : null,
      curve:memory.length ? [0,7,14,21,30,45].map(d=>[d,memory.reduce((sum,card)=>sum+retrievability(card.memory.stability,d),0)/memory.length]) : []};
  }

  const entityNames = {reviewDecks:"牌组",reviewFolders:"文件夹",cards:"卡片",inboxCards:"收件箱草稿",
    reviewEvents:"复习记录",reviewQuality:"质量记录"};
  const entities = Object.keys(entityNames);

  function snapshot(state,cards,kind) {
    return {format:"axis-flashcards",version:1,kind,createdAt:now(), data:structuredClone({
      ...Object.fromEntries(verified.map(key=>[key,state[key]])), cards,inboxCards:state.inboxCards,
      ...(kind==="backup" ? {reviewRound:state.reviewRound,reviewViews:state.reviewViews,reviewTreeOpen:state.reviewTreeOpen,reviewEditorDraft:state.reviewEditorDraft} : {})
    })};
  }

  const validTime = value => Number.isSafeInteger(value) && value>=0 && value<=8.64e15;
  const validMedia = item => record(item) && typeof item.title==="string" && typeof item.mimeType==="string"
    && typeof item.url==="string" && (/^data:[\w.+/-]+;base64,[a-z0-9+/=\r\n]+$/i.test(item.url)
      || /^media\/[\w./-]+$/i.test(item.url) && !item.url.includes("..") || /^https?:\/\//i.test(item.url));
  const safeId = value => typeof value==="string" && value.length>0 && value.length<=256
    && !["__proto__","constructor","prototype"].includes(value);
  const stringList = value => Array.isArray(value) && value.every(item=>typeof item==="string");
  const validBox = box => record(box) && ["x","y","width","height"].every(key=>Number.isFinite(box[key]) && box[key]>=0 && box[key]<=1)
    && box.width>0 && box.height>0 && box.x+box.width<=1.00001 && box.y+box.height<=1.00001;
  const validCard = value => record(value) && typeof value.front==="string" && typeof value.back==="string"
    && Object.hasOwn(types,value.cardType) && record(value.cardData) && Array.isArray(value.media) && value.media.every(validMedia)
    && stringList(value.tags) && record(value.generation) && record(value.customFields)
    && (value.cardData.options==null || stringList(value.cardData.options))
    && (value.cardData.items==null || stringList(value.cardData.items))
    && (value.cardData.occlusions==null || Array.isArray(value.cardData.occlusions) && value.cardData.occlusions.every(validBox));
  const validRule = value => record(value) && typeof value.text==="string" && ["global","deck","topic"].includes(value.scopeType);
  const validView = view => record(view) && safeId(view.id) && typeof view.name==="string"
    && ["list","grid","table","column"].includes(view.layout) && ["compact","comfortable","spacious"].includes(view.density)
    && stringList(view.hidden) && Array.isArray(view.colorRules) && view.colorRules.every(rule=>record(rule)
      && ["equals","contains","not_contains","is_empty","is_not_empty"].includes(rule.operator) && typeof rule.field==="string");

  function readSnapshot(text) {
    if (!text.trim().startsWith("{")) throw Error("请选择由此原型导出的 Axis 闪卡 JSON 文件");
    const file = JSON.parse(text);
    if (file?.format!=="axis-flashcards" || file.version!==1 || !["backup","transfer"].includes(file.kind)
        || !record(file.data) || !validTime(file.createdAt)) throw Error("无法识别 Axis 闪卡文件或文件版本");
    const data = file.data;
    for (const key of entities) {
      const values = data[key];
      if (!Array.isArray(values) || values.some(item=>!record(item) || !safeId(item.id) || !validTime(item.updatedAt))
          || new Set(values.map(item=>item.id)).size!==values.length) throw Error(entityNames[key]+"数据不完整或存在重复 ID");
    }
    if (data.cards.some(card=>!validCard(card) || typeof card.deckId!=="string" || !validTime(card.dueAt)
        || !Number.isFinite(card.intervalDays) || card.intervalDays<0 || !Number.isSafeInteger(card.repetitions) || card.repetitions<0
        || !Number.isSafeInteger(card.lapses) || card.lapses<0 || !["active","suspended"].includes(card.status)
        || (card.memory && (!validTime(card.lastReviewedAt) || !Number.isFinite(card.memory.stability) || card.memory.stability<=0
          || !Number.isFinite(card.memory.difficulty) || card.memory.difficulty<1 || card.memory.difficulty>10)))
        || data.inboxCards.some(item=>!validCard(item))) throw Error("卡片内容、附件或调度数据无效");
    if (data.reviewEvents.some(event=>!validTime(event.at) || !Number.isInteger(event.rating) || event.rating<1 || event.rating>4
        || typeof event.cardId!=="string" || !Number.isFinite(event.elapsedMs) || event.elapsedMs<0)) throw Error("评分记录无效");
    if (data.reviewDecks.some(deck=>typeof deck.name!=="string" || !deck.name.trim() || typeof deck.parentId!=="string" || typeof deck.folderId!=="string")
      || data.reviewFolders.some(folder=>typeof folder.name!=="string" || !folder.name.trim())) throw Error("牌组目录数据无效");
    if (data.reviewQuality.some(q=>q.kind==="rule" ? !validRule(q) : q.kind==="feedback" ? !validCard(q.snapshot)
      : q.kind==="proposal" ? q.type==="rule" ? !validRule(q.rule) : q.type!=="card" || !record(q.before) || !record(q.after)
      : !["request","history"].includes(q.kind))) throw Error("质量记录数据无效");
    if (!Array.isArray(data.reviewTombstones) || data.reviewTombstones.some(t=>!record(t)|| !entities.includes(t.kind) || !safeId(t.id) || !validTime(t.updatedAt)))
      throw Error("删除记录无效");
    const prefs = data.reviewPrefs;
    if (!record(prefs) || ![0,5,10,20,50].includes(prefs.limit) || ![0,10,20,50,100].includes(prefs.session)
        || !Number.isSafeInteger(prefs.extra) || prefs.extra<0 || typeof prefs.day!=="string" || !validTime(prefs.updatedAt)) throw Error("学习偏好数据无效");
    if (file.kind==="backup" && data.reviewViews!=null && (!record(data.reviewViews) ||
        Object.entries(data.reviewViews).some(([id,views])=>!(id==="*" || safeId(id)) || !record(views) || !Array.isArray(views.items)
          || !views.items.length || !views.items.every(validView) || !views.items.some(view=>view.id===views.active))))
      throw Error("牌库视图数据无效");
    if (file.kind==="backup" && data.reviewEditorDraft!=null && (!record(data.reviewEditorDraft)
        || !validCard(data.reviewEditorDraft.value))) throw Error("编辑草稿数据无效");
    if (file.kind==="backup" && data.reviewRound!=null) {
      const round = data.reviewRound;
      if (!record(round) || !safeId(round.id) || typeof round.deck!=="string" || !["question","answer"].includes(round.face)
          || !Array.isArray(round.queue) || !round.queue.every(safeId) || !Number.isSafeInteger(round.total)
          || round.total<round.queue.length || !record(round.scheduleKeys) || !Number.isFinite(round.elapsedMs)
          || !Number.isSafeInteger(round.ratedCount) || round.ratedCount<0
          || (round.last!=null && (!record(round.last) || !safeId(round.last.id) || !safeId(round.last.eventId)
            || !record(round.last.before)))) throw Error("进行中的复习队列无效");
    }
    return file;
  }

  function merge(state,cards,file) {
    const incoming=file.data;
    const deleted = new Map(), keyFor = (kind, id) => kind+":"+id;
    for (const item of [...state.reviewTombstones,...incoming.reviewTombstones]) {
      const key = keyFor(item.kind,item.id);
      if ((deleted.get(key)?.updatedAt ?? -1)<item.updatedAt) deleted.set(key,item);
    }
    const result = {reviewTombstones:[...deleted.values()]};
    const counts={added:0,updated:0,deleted:0};
    for (const kind of entities) {
      const current=kind==="cards" ? cards : state[kind];
      const originals=new Map(current.map(item=>[item.id,item]));
      const target=new Map(originals);
      for (const item of incoming[kind]) {
        const old=target.get(item.id);
        if (!old || old.updatedAt<item.updatedAt || old.updatedAt===item.updatedAt && JSON.stringify(old)<JSON.stringify(item))
          target.set(item.id,item);
      }
      for (const item of target.values()) if ((deleted.get(keyFor(kind,item.id))?.updatedAt ?? -1)>=item.updatedAt) target.delete(item.id);
      for (const item of current) if (!target.has(item.id)) counts.deleted++;
      for (const item of target.values()) {
        const old = originals.get(item.id);
        if (!old) counts.added++; else if (old!==item) counts.updated++;
      }
      result[kind]=[...target.values()];
    }
    const deckMap = new Map(result.reviewDecks.map(d=>[d.id,d]));
    const folderIds = new Set(result.reviewFolders.map(f=>f.id));
    for (const deck of deckMap.values()) {
      const path = new Set([deck.id]);
      for (let parent=deck.parentId; parent; parent=deckMap.get(parent)?.parentId) {
        if (!deckMap.has(parent) || path.has(parent)) {
          deckMap.set(deck.id,{...deck,parentId:""});
          break;
        }
        path.add(parent);
      }
      const normalized=deckMap.get(deck.id);
      if (normalized.folderId && !folderIds.has(normalized.folderId)) deckMap.set(deck.id,{...normalized,folderId:""});
    }
    result.reviewDecks=[...deckMap.values()];
    result.cards=result.cards.map(card=>{
      const deck=deckMap.get(card.deckId);
      if (!deck) throw Error("合并后有卡片指向不存在的牌组，文件未导入");
      return cleanCard(card.deck===deck.name ? card : {...card,deck:deck.name});
    });
    const cardsById=new Set(result.cards.map(c=>c.id));
    result.reviewEvents=result.reviewEvents.filter(event=>cardsById.has(event.cardId));
    result.inboxCards=result.inboxCards.map(item=>cleanCard(item,true));
    if (incoming.reviewPrefs.updatedAt>state.reviewPrefs.updatedAt || (file.kind==="backup" && !state.reviewPrefs.updatedAt)) {
      result.reviewPrefs = file.kind==="backup" ? {...incoming.reviewPrefs} :
        {...state.reviewPrefs,limit:incoming.reviewPrefs.limit,updatedAt:incoming.reviewPrefs.updatedAt};
    }
    if (file.kind==="backup") {
      if (!state.reviewRound && incoming.reviewRound?.queue?.length)
        result.reviewRound={...incoming.reviewRound,paused:true,startedAt:0};
      if (!state.reviewEditorDraft && record(incoming.reviewEditorDraft?.value)) result.reviewEditorDraft=incoming.reviewEditorDraft;
      if (record(incoming.reviewViews)) result.reviewViews={...incoming.reviewViews,...state.reviewViews};
      if (!state.reviewTreeOpen?.length && Array.isArray(incoming.reviewTreeOpen))
        result.reviewTreeOpen=incoming.reviewTreeOpen.filter(key=>typeof key==="string");
    }
    return {result,counts};
  }

  function markDeleted(state,kind,item) {
    state.reviewTombstones.push({kind,id:item.id,updatedAt:Math.max(now(),item.updatedAt+1)});
  }

  function download(name,content,type="application/json") {
    const url=URL.createObjectURL(new Blob([content],{type}));
    const a=document.createElement("a");
    a.href=url; a.download=name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),3000);
  }

  return {types,ratings,stages,keys,entityNames,id,now,day,dayMs,initialView,sortName,searchText,contains,front,ordering,cleanCard,isNew,isDue,stage,scheduleKey,validBox,
    nextSchedule,retrievability,defaults,initialize,descendants,deckPath,scopedCards,plan,initialResponse,makeRound,stats,snapshot,readSnapshot,merge,markDeleted,download};
})();
