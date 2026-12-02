//! A direct entry into the existing Work runner, with replayable preparation.
use super::*;

const PERMISSION_CHANGED: &str = "这次调查的权限已改变，请按当前范围开始新的调查";
const LIBRARIES_UNAVAILABLE: &str = "这次调查使用的资料库已停用或不可访问";

fn rejected(reason: impl std::fmt::Display) -> String {
    format!("INSIGHT_PREPARE_REJECTED: {reason}")
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SearchScope {
    library_ids: Vec<String>,
    #[serde(default)]
    reading_item_keys: Vec<String>,
}

impl SearchScope {
    fn parse(raw: Option<&Value>) -> Result<Option<Self>, String> {
        let Some(raw) = raw.filter(|v| !v.is_null()) else {
            return Ok(None);
        };
        let mut scope: Self =
            serde_json::from_value(raw.clone()).map_err(|_| "洞察查找范围无效")?;
        EvidenceScope::new(scope.library_ids.clone(), scope.reading_item_keys.clone())?;
        if scope
            .library_ids
            .iter()
            .any(|id| id == crate::source_evidence::local_text::LIBRARY)
        {
            return Err("本地临时文件只能逐份选择".into());
        }
        scope.library_ids.sort();
        scope.library_ids.dedup();
        scope.reading_item_keys.sort();
        scope.reading_item_keys.dedup();
        Ok((!scope.library_ids.is_empty() || !scope.reading_item_keys.is_empty()).then_some(scope))
    }

    fn verify_grant(&self, work: &Work, config: &Value) -> Result<(), String> {
        if self.library_ids != work.grant.library_ids
            || self.reading_item_keys != work.grant.reading_item_keys
            || config["seedNotes"] != json!(work.grant.notes)
            || !work.grant.attachment_library_ids.is_empty()
            || !work.grant.sources.is_empty()
            || work.grant.manifest.is_some()
            || !work.grant.images.is_empty()
        {
            return Err(PERMISSION_CHANGED.into());
        }
        Ok(())
    }

    pub(super) fn seeds(&self, root: &Path, work: &Work) -> Result<Vec<Value>, String> {
        // Catalog checks visibility from the registry without enumerating a library's documents.
        if current_reader(root, work)?.catalog()?["unavailableLibraries"]
            .as_u64()
            .ok_or("无法确认资料库可用状态")?
            > 0
        {
            return Err(LIBRARIES_UNAVAILABLE.into());
        }
        analysis::source_headers(root, work, &work.grant.notes)
    }
}

pub(super) fn search_scope_on(c: &Connection, work: &Work) -> Result<Option<SearchScope>, String> {
    let saved: Option<String> = c.query_row(
        "SELECT body_json FROM agent_records WHERE work_id=?1 AND kind='insightDiscovery' ORDER BY rowid DESC LIMIT 1",
        [&work.id], |r| r.get(0)
    ).optional().map_err(|e|e.to_string())?;
    let Some(raw) = saved else {
        return Ok(None);
    };
    let config: Value = serde_json::from_str(&raw).map_err(|_| "发现记录损坏")?;
    if config["authorizationVersion"] != work.authorization_version {
        return Err(PERMISSION_CHANGED.into());
    }
    let scope = SearchScope::parse(config.get("searchScope"))?;
    if let Some(scope) = &scope {
        scope.verify_grant(work, &config)?;
    }
    Ok(scope)
}

pub(in crate::agent_work) fn is_scoped_discovery_turn(
    root: &Path,
    work: &Work,
) -> Result<bool, String> {
    let c = crate::source_evidence::open_read_database(root)?;
    let current: bool = c.query_row(
        "SELECT COALESCE((SELECT kind='insightDiscovery' AND json_type(body_json,'$.searchScope')='object'
         FROM agent_records WHERE work_id=?1 AND kind IN ('insightDiscovery','userMessage','steering') ORDER BY rowid DESC LIMIT 1),0)",
        [&work.id], |r|r.get(0)
    ).map_err(|e|e.to_string())?;
    if current {
        // The host prepared this request after the last user message, with this grant.
        // Later ordinary assistant messages use the normal tools again.
        return Ok(search_scope_on(&c, work)?.is_some());
    }
    Ok(false)
}

fn superseded(c: &Connection, id: &str, row: i64, scoped: bool) -> Result<bool, String> {
    c.query_row("SELECT EXISTS(SELECT 1 FROM agent_records WHERE work_id=?1 AND (kind IN ('insightDiscovery','userMessage') OR (?3 AND kind='steering')) AND rowid>?2)",params![id,row,scoped],|r|r.get(0)).map_err(|e|e.to_string())
}

fn read_on(root: &Path, c: &Connection, id: &str) -> Result<Value, String> {
    let work = work_on(c, id)?;
    let (row, raw): (i64, String) = c.query_row("SELECT rowid,body_json FROM agent_records WHERE work_id=?1 AND kind='insightDiscovery' ORDER BY rowid DESC LIMIT 1",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"这项分析不是从洞察开始的")?;
    let config: Value = serde_json::from_str(&raw).map_err(|_| "发现记录损坏")?;
    if config["authorizationVersion"].as_i64() != Some(work.authorization_version) {
        return Err("资料范围已改变，请重新选择资料并核对；旧内容已隐藏".into());
    }
    if superseded(c, id, row, config["searchScope"].is_object())? {
        return Err("原分析已收到其他问题，请重新准备本次发现，避免把其他答复当作本次结果".into());
    }
    let sources = if let Some(scope) = SearchScope::parse(config.get("searchScope"))? {
        scope.verify_grant(&work, &config)?;
        scope.seeds(root, &work)?
    } else {
        analysis::scope(root, &work)?
    };
    let sources = sources.into_iter().map(|s|
        json!({"title":s["title"],"path":s["sourcePath"],"locator":s["locator"],"version":s["version"]})
    ).collect::<Vec<_>>();
    let delivery: Option<String> = c.query_row("SELECT id FROM agent_records WHERE work_id=?1 AND kind='delivery' AND rowid>?2 ORDER BY rowid DESC LIMIT 1",params![id,row],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let results = delivery
        .map(|record| candidates_on(root, c, &work, &record))
        .transpose()?;
    Ok(
        json!({"workId":id,"workRevision":work.revision,"config":config,"sources":sources,"results":results}),
    )
}

pub(super) fn ui(root: &Path, args: &Value) -> Result<Value, String> {
    let permit = crate::library_runtime::cached_read_permit(root)?;
    let result = store::write(root, |c| {
        if args["action"] == "insightDiscoveryPreview" {
            let locator: EvidenceLocator =
                serde_json::from_value(args["locator"].clone()).map_err(|_| "资料身份无效")?;
            if !matches!(locator, EvidenceLocator::Note { .. }) {
                return Err("只能预览明确的本地笔记".into());
            }
            let locator = crate::source_evidence::resolve_note_page(root, c, locator)?;
            let version = args
                .get("version")
                .filter(|v| !v.is_null())
                .map(|v| serde_json::from_value(v.clone()).map_err(|_| "资料版本无效"))
                .transpose()?;
            let grant = Grant {
                notes: vec![locator.clone()],
                ..Default::default()
            };
            return serde_json::to_value(grant.reader(root)?.read(
                &locator,
                args["startChar"].as_u64().unwrap_or(0) as usize,
                3000,
                version.as_ref(),
            )?)
            .map_err(|e| e.to_string());
        }
        if args["action"] == "insightDiscoverySource" {
            let w = work_on(c, &text(args, "id", 150)?)?;
            search_scope_on(c, &w)?;
            let locator: EvidenceLocator =
                serde_json::from_value(args["locator"].clone()).map_err(|_| "资料身份无效")?;
            let version: crate::source_evidence::EvidenceVersion =
                serde_json::from_value(args["version"].clone()).map_err(|_| "资料版本无效")?;
            return serde_json::to_value(current_reader(root, &w)?.read(
                &locator,
                args["startChar"].as_u64().unwrap_or(0) as usize,
                3000,
                Some(&version),
            )?)
            .map_err(|e| e.to_string());
        }
        if args["action"] == "insightDiscoveryRead" {
            return read_on(root, c, &text(args, "id", 150)?);
        }
        let op = text(args, "operationId", 100).map_err(rejected)?;
        let hash = digest(&args.to_string());
        let previous: Option<(i64,String,String)> = c.query_row("SELECT rowid,work_id,body_json FROM agent_records WHERE kind='insightDiscovery' AND json_extract(body_json,'$.operationId')=?1 ORDER BY rowid DESC LIMIT 1",[&op],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
        if let Some((row, id, raw)) = previous {
            let config: Value = serde_json::from_str(&raw).map_err(|_| "发现记录损坏")?;
            if config["requestHash"].as_str().ok_or("发现记录损坏")? != hash {
                return Ok(json!({"prepareState":"conflict"}));
            }
            let work = store::load(c, &id)?;
            let authorization = config["authorizationVersion"]
                .as_i64()
                .ok_or("发现记录损坏")?;
            if work.state == "revoked" || authorization != work.authorization_version {
                return Ok(json!({"prepareState":"committedUnavailable","workId":id}));
            }
            if superseded(c, &id, row, config["searchScope"].is_object())? {
                return Ok(json!({"prepareState":"superseded","workId":id}));
            }
            return read_on(root, c, &id);
        }
        // Only explicit domain refusals after the receipt check release pending preparation.
        // Transport, SQLite, and post-commit checkpoint errors must preserve the operation ID.
        let question = text(args, "question", 1200).map_err(rejected)?;
        let notes: Vec<EvidenceLocator> =
            serde_json::from_value(args.get("notes").cloned().unwrap_or_else(|| json!([])))
                .map_err(|_| rejected("请选择本地笔记"))?;
        if notes.len() > 32
            || notes
                .iter()
                .any(|n| !matches!(n, EvidenceLocator::Note { .. }))
        {
            return Err(rejected("一次最多选择32份明确的本地笔记"));
        }
        let mut work = args["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(|id| {
                store::load(c, id).map_err(|e| {
                    if e == "调查不存在" {
                        rejected(e)
                    } else {
                        e
                    }
                })
            })
            .transpose()?;
        let requested = SearchScope::parse(args.get("searchScope")).map_err(rejected)?;
        let mut grant = work.as_ref().map(|w| w.grant.clone()).unwrap_or_default();
        let search_scope = if let Some(w) = &work {
            if w.state == "revoked" {
                return Err(rejected("该事项的来源授权已撤回，请开始新的调查"));
            }
            if w.active_run.is_some() || args["expectedRevision"].as_i64() != Some(w.revision) {
                return Err(rejected("分析仍在运行或资料已更新，请刷新后重试"));
            }
            let saved = search_scope_on(c, w).map_err(|e| {
                if e == PERMISSION_CHANGED {
                    rejected(e)
                } else {
                    e
                }
            })?;
            if args.get("searchScope").is_some() && requested != saved {
                return Err(rejected("新的查找范围适用于新调查；这次调查仍使用原范围"));
            }
            if (saved.is_none() && !w.grant.library_ids.is_empty())
                || !w.grant.attachment_library_ids.is_empty()
                || w.grant.manifest.is_some()
                || !w.grant.images.is_empty()
            {
                return Err(rejected(
                    "本轮直接发现只使用明确选择的文字资料，请在原事项核对其他范围",
                ));
            }
            saved
        } else {
            if let Some(scope) = &requested {
                grant.library_ids = scope.library_ids.clone();
                grant.reading_item_keys = scope.reading_item_keys.clone();
            }
            requested
        };
        let mut added = Vec::new();
        for note in notes {
            let note = crate::source_evidence::resolve_note_page(root, c, note)?;
            if !grant.notes.contains(&note) {
                added.push(note.clone());
                grant.notes.push(note);
            }
        }
        let count = grant.notes.len() + grant.sources.len() + grant.reading_item_keys.len();
        if (count == 0 && search_scope.is_none()) || count > 32 {
            return Err(rejected("请选择1–32份明确资料"));
        }
        let reader = grant.reader(root)?;
        if search_scope.is_some() && work.is_none() {
            for key in &grant.reading_item_keys {
                reader
                    .read(
                        &EvidenceLocator::Reading {
                            item_key: key.clone(),
                        },
                        0,
                        1,
                        None,
                    )
                    .map_err(|e| {
                        if e == "阅读条目已不存在或不可读取" {
                            rejected(e)
                        } else {
                            e
                        }
                    })?;
            }
        }
        for note in &grant.notes {
            if let Err(error) = reader.read(note, 0, 1, None) {
                if matches!(
                    error.as_str(),
                    "资料库不在本次有效授权范围"
                        | "该笔记不支持页面定位"
                        | "Craft 页面已不存在或无法精确定位"
                ) {
                    return Err(rejected(error));
                }
                // document_record also uses this message for storage failures. Only a
                // successful independent absence check establishes a rejected selection.
                if error == "内容已不存在或资料库未启用" {
                    if let EvidenceLocator::Note {
                        library_id,
                        document_id,
                        ..
                    } = note
                    {
                        let present:bool = c.query_row("SELECT EXISTS(SELECT 1 FROM documents d JOIN libraries l ON l.id=d.space_id WHERE d.space_id=?1 AND d.id=?2 AND l.enabled=1)", params![library_id,document_id], |r|r.get(0)).map_err(|e|e.to_string())?;
                        if !present {
                            return Err(rejected(error));
                        }
                    }
                }
                return Err(error);
            }
        }
        let target = if args["targetInsightId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
        {
            let target = state::discovery_target(root, c, args).map_err(|e| {
                if matches!(e.as_str(), "发现不存在" | "原发现已更新，请重新打开核对")
                {
                    rejected(e)
                } else {
                    e
                }
            })?;
            if work.as_ref().is_none_or(|w| target["workId"] != w.id) {
                return Err(rejected("只能接续这条发现的原分析"));
            }
            Some(target)
        } else {
            None
        };
        if work.is_none() {
            let anchor = grant.notes.first().cloned();
            let id = store::create_on(
                c,
                question.clone(),
                "找到有用的联系，说明适用条件、未知和精确出处；没有合格发现可以为空".into(),
                anchor,
                grant,
            )?;
            work = Some(store::load(c, &id)?);
            added.clear(); // Initial seeds are already present in the newly created grant.
        }
        let w = work.unwrap();
        let previous_text = target
            .as_ref()
            .map(|v| v["snapshot"]["text"].as_str().unwrap_or_default())
            .unwrap_or_default();
        if previous_text.chars().count() > 6000 {
            return Err(rejected("原判断超过本轮核对容量，请回原事项处理"));
        }
        let direction = if search_scope.is_some() {
            "从问题和随附的线索出发，自己决定搜索词、来源类型与下一步。可通过本次授权的工具搜索笔记、任务以及明确授权的阅读条目，只按需要读取命中对象的原文。优先核对对象、日期、较新记录与反例。搜不到不能断言不存在，无法读取或用量耗尽要说明未查完。"
        } else {
            "请读取本次明确选择的资料正文，寻找当前事情可以采用的旧经验，或记录之间有实际依据的变化。"
        };
        let instruction=format!("本次问题：{question}\n{direction}不能只因词相同就判相关。区分当前需求、旧经验、实际观察、计划、自述和未知。发现应说明为什么这次有关、适用条件与限制；未知的反例不要编造。没有有用联系可以不产生发现。\n{}\n请用正式取证工具读取原文，交付带精确引用的结构化 findings（可以为空），每条 finding.text 使用这些 Markdown 小标题组织：## 发现、## 为什么现在有关、## 适用条件、## 限制与未知；后续核对另写 ## 核对说明。每节写有原文支持的自然文字；未明确的条件写未明确，不推测补全。图片未读取的标记及访问地址不作为图片内容证据。不要固定发现条数。先回答实际问题，普通说明仍可保留。不要改写来源、任务状态或已保存发现，不启用后台观察。",if previous_text.is_empty(){String::new()}else{format!("以下是已保留的旧判断，仅供比较，不作为新的独立事实：\n{previous_text}\n请明确比较新旧依据，说明支持、削弱、反例或无关及理由；旧判断仍适用时明确说明维持。")});
        if instruction.chars().count() > 4000 {
            return Err(rejected(
                "本次问题与原判断超过单轮容量，请收窄问题或回原分析核对",
            ));
        }
        store::conversation::message_on(
            root,
            c,
            &w.id,
            &json!({"text":instruction,"clientMessageId":op,"expectedRevision":w.revision,"addNotes":added}),
        )?;
        let current = store::load(c, &w.id)?;
        let mut config = json!({"authorizationVersion":current.authorization_version,"operationId":op,"requestHash":hash,"question":question,"targetInsightId":args["targetInsightId"],"targetRevision":target.as_ref().map(|t|t["rowRevision"].clone()),"previousText":previous_text,"createdAt":store::stamp()});
        if let Some(scope) = search_scope {
            config["searchScope"] = json!(scope);
            config["seedNotes"] = json!(current.grant.notes);
        }
        store::insert(c, &w.id, None, "insightDiscovery", &config)?;
        read_on(root, c, &w.id).map_err(|e| {
            if e == LIBRARIES_UNAVAILABLE {
                rejected(e)
            } else {
                e
            }
        })
    })?;
    permit.checkpoint()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source_evidence::tests::Fixture;
    #[test]
    fn preparation_replays_and_keeps_explicit_scope() {
        let f = Fixture::new();
        f.note("notes", "one", "先验证一个样本，再决定是否扩批。");
        let preview = ui(
            &f.root,
            &json!({"action":"insightDiscoveryPreview","locator":super::super::tests::note("one")}),
        )
        .unwrap();
        assert!(preview["content"]
            .as_str()
            .unwrap()
            .contains("先验证一个样本"));
        assert_eq!(
            f.c()
                .query_row::<i64, _, _>("SELECT COUNT(*) FROM agent_works", [], |r| r.get(0))
                .unwrap(),
            0
        );
        let mut request = json!({"action":"insightDiscoveryPrepare","question":"哪些旧经验适合当前工作？","notes":[super::super::tests::note("one")],"operationId":"discovery-start"});
        let first = ui(&f.root, &request).unwrap();
        assert_eq!(first, ui(&f.root, &request).unwrap());
        let w = store::load(&f.c(), first["workId"].as_str().unwrap()).unwrap();
        assert_eq!(w.grant.notes.len(), 1);
        assert!(w.active_run.is_none());
        assert!(first["results"].is_null());
        let original = request.clone();
        request["question"] = json!("不同问题");
        assert_eq!(
            ui(&f.root, &request).unwrap(),
            json!({"prepareState":"conflict"})
        );
        store::write(&f.root, |c| {
            store::insert(c, &w.id, None, "userMessage", &json!({"text":"另一个问题"}))?;
            Ok(())
        })
        .unwrap();
        assert!(ui(&f.root, &json!({"action":"insightDiscoveryRead","id":w.id})).is_err());
        assert_eq!(
            ui(&f.root, &original).unwrap(),
            json!({"prepareState":"superseded","workId":w.id})
        );
    }
    #[test]
    fn rejects_missing_sources_and_non_note_inputs() {
        let f = Fixture::new();
        assert!(ui(&f.root,&json!({"action":"insightDiscoveryPrepare","question":"找联系","notes":[],"operationId":"empty"})).is_err());
        assert!(ui(&f.root,&json!({"action":"insightDiscoveryPrepare","question":"找联系","notes":[{"kind":"reading","itemKey":"bad"}],"operationId":"bad"})).is_err());
    }

    #[test]
    fn scope_changes_hide_configuration_and_previous_text() {
        let f = Fixture::new();
        f.note("notes", "one", "原始材料");
        let first=ui(&f.root,&json!({"action":"insightDiscoveryPrepare","question":"找联系","notes":[super::super::tests::note("one")],"operationId":"scope"})).unwrap();
        let id = first["workId"].as_str().unwrap();
        f.c()
            .execute(
                "UPDATE agent_works SET authorization_version=authorization_version+1 WHERE id=?1",
                [id],
            )
            .unwrap();
        assert!(ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).is_err());
    }

    #[test]
    fn a_question_can_search_only_its_selected_libraries_and_reading_items() {
        let f = Fixture::new();
        f.note("notes", "meeting", "- [ ] 把蓝色画笔带到东馆。");
        f.note("private", "secret", "蓝色画笔的位置不公开。");
        f.reading("selected", "蓝色画笔要装在盒子里。");
        f.reading("other", "蓝色画笔的私人采购记录。");
        f.index();
        let request = json!({"action":"insightDiscoveryPrepare","question":"东馆的活动要准备什么？",
            "searchScope":{"libraryIds":["notes"],"readingItemKeys":["selected"]},"operationId":"search"});
        let prepared = ui(&f.root, &request).unwrap();
        assert_eq!(prepared["sources"], json!([]));
        assert_eq!(prepared["config"]["searchScope"], request["searchScope"]);
        assert_eq!(ui(&f.root, &request).unwrap(), prepared);
        let id = prepared["workId"].as_str().unwrap();
        let work = work_on(&f.c(), id).unwrap();
        let reader = work.grant.reader(&f.root).unwrap();
        let mut citations = Vec::new();
        for kind in [
            EvidenceKind::Note,
            EvidenceKind::Task,
            EvidenceKind::Reading,
        ] {
            let found = reader.search(kind, "蓝色画笔", 10).unwrap();
            assert_eq!(found.candidates.len(), 1);
            let hit = &found.candidates[0];
            let excerpt = reader
                .read(&hit.locator, 0, 1000, Some(&hit.version))
                .unwrap();
            assert!(excerpt.content.contains("蓝色画笔"));
            citations.push(excerpt);
        }
        let forbidden: EvidenceLocator = serde_json::from_value(
            json!({"kind":"note","libraryId":"private","documentId":"secret","pageId":null}),
        )
        .unwrap();
        assert!(reader.read(&forbidden, 0, 200, None).is_err());
        assert!(reader
            .read(
                &EvidenceLocator::Reading {
                    item_key: "other".into()
                },
                0,
                200,
                None
            )
            .is_err());
        let run = "scoped-finding";
        let started = store::claim(&f.root, id, run).unwrap();
        let report: runner::Report = serde_json::from_value(json!({"status":"completed","summary":"活动要带画笔",
            "findings":[{"text":"活动要准备蓝色画笔。","citations":[{"evidenceId":"e1","quote":"蓝色画笔"},{"evidenceId":"e2","quote":"蓝色画笔"},{"evidenceId":"e3","quote":"蓝色画笔"}]}],
            "nextSteps":[],"questions":[],"limitations":[],"waitCondition":""})).unwrap();
        store::publish(
            &f.root,
            &started,
            run,
            &report,
            &citations,
            &[],
            &json!([]),
            &json!({}),
            &Control::default(),
        )
        .unwrap();
        let read = ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap();
        let candidate = &read["results"]["candidates"][0];
        assert_eq!(candidate["eligibility"], "verifiedSources");
        assert_eq!(candidate["sourceCitations"].as_array().unwrap().len(), 3);
        let origin = &read["results"]["origin"];
        let save = json!({"action":"insightImport","id":id,"deliveryRecordId":origin["deliveryRecordId"],"deliveryHash":origin["deliveryHash"],"findingPointer":candidate["findingPointer"],"confirmDependencies":true,"operationId":"accept-search"});
        assert_eq!(super::super::ui(&f.root, &save).unwrap()["committed"], true);
        f.note("notes", "meeting", "活动取消了。");
        let changed = ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap();
        assert_ne!(
            changed["results"]["candidates"][0]["eligibility"],
            "verifiedSources"
        );
    }

    #[test]
    fn only_the_prepared_discovery_turn_uses_evidence_tools() {
        let f = Fixture::new();
        let prepared=ui(&f.root,&json!({"action":"insightDiscoveryPrepare","question":"活动改期了吗？","searchScope":{"libraryIds":["notes"]},"operationId":"tools"})).unwrap();
        let id = prepared["workId"].as_str().unwrap();
        let run = "scoped-tools";
        let work = store::claim(&f.root, id, run).unwrap();
        assert!(is_scoped_discovery_turn(&f.root, &work).unwrap());
        let mut turns = 0;
        runner::investigate(&f.root,&work,run,&Control::default(),|_,schema|{
            turns+=1;
            if turns==1 {
                assert!(schema["properties"]["requests"]["items"]["anyOf"].as_array().unwrap().iter().all(|s|matches!(s["properties"]["operation"]["enum"][0].as_str(),Some("search"|"read"))));
                return Ok(json!({"rationale":"尝试归档","requests":[{"operation":"prepareArchive","instruction":"归档","libraryId":"notes","baseActionId":""}],"report":null}));
            }
            Ok(json!({"rationale":"","requests":[],"report":{"status":"insufficientEvidence","summary":"资料不足","findings":[],"nextSteps":[],"questions":[],"limitations":["活动日期未知"],"waitCondition":""}}))
        }).unwrap();
        assert_eq!(turns, 2);
        assert!(store::records(&f.root, id, "toolCall", 10)
            .unwrap()
            .is_empty());
        assert_eq!(
            ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap()["results"]
                ["candidates"],
            json!([])
        );
        store::write(&f.root, |c| {
            store::conversation::message_on(
                &f.root,
                c,
                id,
                &json!({"text":"接下来帮我写一份通知。","clientMessageId":"ordinary"}),
            )
        })
        .unwrap();
        assert!(!is_scoped_discovery_turn(&f.root, &work_on(&f.c(), id).unwrap()).unwrap());
    }

    #[test]
    fn scoped_discovery_preserves_seeds_and_refuses_silent_scope_changes() {
        let f = Fixture::new();
        f.note("notes", "one", "活动初稿");
        f.note("notes", "two", "活动更新");
        let request = json!({"action":"insightDiscoveryPrepare","notes":[super::super::tests::note("one")],"question":"活动改了吗？","searchScope":{"libraryIds":["notes"]},"operationId":"seeded"});
        let first = ui(&f.root, &request).unwrap();
        let id = first["workId"].as_str().unwrap();
        assert_eq!(first["sources"].as_array().unwrap().len(), 1);
        let mut follow = json!({"action":"insightDiscoveryPrepare","id":id,"expectedRevision":first["workRevision"],"question":"又有什么变化？","notes":[super::super::tests::note("two")],"operationId":"follow"});
        follow["searchScope"] = json!({"libraryIds":["private"]});
        assert!(ui(&f.root, &follow).is_err());
        follow["searchScope"] = json!({"libraryIds":[]});
        assert!(ui(&f.root, &follow).is_err());
        follow.as_object_mut().unwrap().remove("searchScope");
        let second = ui(&f.root, &follow).unwrap();
        assert_eq!(
            second["config"]["searchScope"],
            first["config"]["searchScope"]
        );
        assert_eq!(second["sources"].as_array().unwrap().len(), 2);
        let scope =
            super::super::ui(&f.root, &json!({"action":"insightAnalysisScope","id":id})).unwrap();
        assert_eq!(scope["sources"].as_array().unwrap().len(), 2);
        assert_eq!(scope["searchScope"], first["config"]["searchScope"]);
        assert_eq!(
            ui(&f.root, &request).unwrap(),
            json!({"prepareState":"superseded","workId":id})
        );
        f.c()
            .execute(
                "UPDATE agent_works SET authorization_version=authorization_version+1 WHERE id=?1",
                [id],
            )
            .unwrap();
        assert!(ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).is_err());
        assert_eq!(
            ui(&f.root, &follow).unwrap(),
            json!({"prepareState":"committedUnavailable","workId":id})
        );
        let seed = &second["sources"][0];
        assert!(ui(&f.root,&json!({"action":"insightDiscoverySource","id":id,"locator":seed["locator"],"version":seed["version"]})).is_err());
        let obsolete = json!({"action":"insightDiscoveryPrepare","id":id,"notes":[],"expectedRevision":second["workRevision"],"question":"沿用旧范围？","operationId":"obsolete"});
        assert!(ui(&f.root, &obsolete).is_err());
    }

    #[test]
    fn starting_denies_missing_or_disabled_scopes_and_preserves_legacy_grants() {
        let f = Fixture::new();
        f.note("notes", "one", "周六的安排");
        let mut request = json!({"action":"insightDiscoveryPrepare","question":"周六做什么？","notes":[],"operationId":"new"});
        for scope in [
            json!({"libraryIds":[]}),
            json!({"libraryIds":["unknown-library"]}),
            json!({"libraryIds":[],"readingItemKeys":["missing"]}),
            json!({"libraryIds":["notes"],"images":["one"]}),
        ] {
            request["searchScope"] = scope;
            assert!(ui(&f.root, &request)
                .unwrap_err()
                .starts_with("INSIGHT_PREPARE_REJECTED: "));
        }
        assert_eq!(
            f.c()
                .query_row("SELECT COUNT(*) FROM agent_works", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        request.as_object_mut().unwrap().remove("searchScope");
        request["notes"] = json!([super::super::tests::note("one")]);
        let old = ui(&f.root, &request).unwrap();
        request["operationId"] = json!("cannot-expand");
        request["id"] = old["workId"].clone();
        request["expectedRevision"] = old["workRevision"].clone();
        request["searchScope"] = json!({"libraryIds":["notes"]});
        assert!(ui(&f.root, &request).is_err());
        request.as_object_mut().unwrap().remove("id");
        let scoped = ui(&f.root, &request).unwrap();
        f.c()
            .execute("UPDATE libraries SET enabled=0 WHERE id='notes'", [])
            .unwrap();
        assert!(ui(
            &f.root,
            &json!({"action":"insightDiscoveryRead","id":scoped["workId"]})
        )
        .is_err());
    }

    #[test]
    fn uncertain_database_failure_keeps_the_same_prepare_id_for_recovery() {
        let f = Fixture::new();
        let request = json!({"action":"insightDiscoveryPrepare","question":"周六有活动吗？","searchScope":{"libraryIds":["notes"]},"operationId":"retry-db"});
        f.c().execute_batch("CREATE TRIGGER simulate_busy_storage BEFORE INSERT ON agent_records WHEN NEW.kind='insightDiscovery' BEGIN SELECT RAISE(ABORT,'simulated storage failure'); END;").unwrap();
        let error = ui(&f.root, &request).unwrap_err();
        assert!(error.contains("simulated storage failure"));
        assert!(!error.starts_with("INSIGHT_PREPARE_REJECTED: "));
        assert_eq!(
            f.c()
                .query_row("SELECT COUNT(*) FROM agent_works", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        f.c()
            .execute_batch("DROP TRIGGER simulate_busy_storage")
            .unwrap();
        let prepared = ui(&f.root, &request).unwrap();
        f.c()
            .execute("UPDATE libraries SET enabled=0 WHERE id='notes'", [])
            .unwrap();
        let hidden = ui(&f.root, &request).unwrap_err();
        assert!(!hidden.starts_with("INSIGHT_PREPARE_REJECTED: "));
        f.c()
            .execute("UPDATE libraries SET enabled=1 WHERE id='notes'", [])
            .unwrap();
        assert_eq!(ui(&f.root, &request).unwrap(), prepared);
    }

    #[test]
    fn maintaining_preserves_text_and_tracks_new_evidence() {
        let case = super::super::tests::Case::new();
        let candidates = case.read();
        let mut request = json!({"action":"insightImport","id":case.work,"deliveryRecordId":case.record,"deliveryHash":candidates["origin"]["deliveryHash"],"findingPointer":"/report/findings/0","confirmDependencies":true,"operationId":"first"});
        let saved = super::super::ui(&case.f.root, &request).unwrap();
        let before = saved["item"]["snapshot"]["text"].clone();
        request["action"] = json!("insightUpdate");
        request["operationId"] = json!("keep");
        request["insightId"] = saved["item"]["id"].clone();
        request["expectedRevision"] = saved["item"]["rowRevision"].clone();
        request["findingPointer"] = json!("/report/findings/1");
        request["reviewOutcome"] = json!("maintain");
        let kept = super::super::ui(&case.f.root, &request).unwrap();
        assert_eq!(kept["item"]["snapshot"]["text"], before);
        assert_eq!(
            kept["item"]["snapshot"]["reviewOutcome"]["kind"],
            "maintain"
        );
        assert_eq!(
            kept["item"]["snapshot"]["contextDependencies"][0]["excerpt"]["locator"]["documentId"],
            "progress"
        );
        assert_eq!(kept["item"]["headRevision"], 2);
        assert_eq!(
            super::super::ui(&case.f.root, &request).unwrap()["item"]["headRevision"],
            2
        );
        case.f.note("notes", "progress", "新的文字");
        let detail = super::super::ui(
            &case.f.root,
            &json!({"action":"insightDetail","insightId":saved["item"]["id"]}),
        )
        .unwrap();
        assert_eq!(detail["validity"], "review");
    }
}
