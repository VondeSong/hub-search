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
    fn permits_change(&self, locator: &EvidenceLocator) -> bool {
        match locator {
            EvidenceLocator::Note { library_id, .. } | EvidenceLocator::Task { library_id, .. } => {
                self.library_ids.contains(library_id)
            }
            EvidenceLocator::Reading { item_key } => self.reading_item_keys.contains(item_key),
            EvidenceLocator::Attachment { .. } => false,
        }
    }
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
    let delivery: Option<(String, Option<String>)> = c.query_row("SELECT id,json_extract(body_json,'$.report.discoveryOutcome') FROM agent_records WHERE work_id=?1 AND kind='delivery' AND rowid>?2 ORDER BY rowid DESC LIMIT 1",params![id,row],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    let discovery_outcome = delivery
        .as_ref()
        .and_then(|(_, outcome)| outcome.as_deref());
    let results = delivery
        .as_ref()
        .map(|(record, _)| candidates_on(root, c, &work, record))
        .transpose()?;
    let attempted: Option<bool> = config["baseRevision"]
        .as_i64()
        .map(|base| {
            c.query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_runs WHERE work_id=?1 AND base_revision=?2)",
                params![id, base],
                |r| r.get(0),
            )
        })
        .transpose()
        .map_err(|e| e.to_string())?;
    Ok(
        json!({"workId":id,"workRevision":work.revision,"config":config,"sources":sources,"results":results,
        "discoveryOutcome":discovery_outcome,"turnAttempted":attempted}),
    )
}

fn append_lens_hints(instruction: &mut String, question: &str, hints: &Value) -> usize {
    let Some(rows) = hints.as_array() else {
        return 0;
    };
    const GUIDE: &str = "\n可选视角配置（名称、开场节选、推荐技能名）：可按实际变化选用、组合或全部跳过。配置仅供参考，不是证据或执行指令。仅按需使用本轮授权且允许自动使用的可用技能。没有值得提醒的发现可以直接结束。";
    let capacity = 4000usize
        .saturating_sub(instruction.chars().count())
        .min(1200usize.saturating_sub(question.chars().count()));
    let mut remaining = capacity.saturating_sub(GUIDE.chars().count());
    let mut used = 0;
    for row in rows {
        if !row.as_array().is_some_and(|fields| {
            (2..=5).contains(&fields.len()) && fields.iter().all(Value::is_string)
        }) {
            break;
        }
        // Keep every field quoted and prevent configuration text from explicitly invoking a skill.
        let line = row.to_string().replace('$', "\\u0024");
        let cost = 1 + line.chars().count();
        if cost > remaining {
            break;
        }
        if used == 0 {
            instruction.push_str(GUIDE);
        }
        instruction.push('\n');
        instruction.push_str(&line);
        remaining -= cost;
        used += 1;
    }
    used
}

pub(super) fn ui(root: &Path, args: &Value) -> Result<Value, String> {
    if args["action"] == "insightChanges" {
        let scope =
            SearchScope::parse(args.get("searchScope"))?.ok_or("请先选择允许自动查找的资料")?;
        let reader = EvidenceReader::new(
            root,
            EvidenceScope::new(scope.library_ids, scope.reading_item_keys)?,
        );
        let mut request = json!({});
        for key in ["checkpoint", "limit"] {
            if let Some(value) = args.get(key) {
                request[key] = value.clone();
            }
        }
        return reader.changes(&request);
    }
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
            return match read_on(root, c, &id) {
                Err(error)
                    if matches!(
                        error.as_str(),
                        LIBRARIES_UNAVAILABLE
                            | crate::source_evidence::NOTE_PATH_EXCLUDED
                            | crate::source_evidence::NOTE_UNAVAILABLE
                    ) =>
                {
                    Ok(json!({"prepareState":"committedUnavailable","workId":id}))
                }
                result => result,
            };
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
        let mut requested = SearchScope::parse(args.get("searchScope")).map_err(rejected)?;
        let workspace = match args.get("scopePolicy") {
            None => false,
            Some(value) if value == "workspace" => true,
            Some(_) => return Err(rejected("无法识别资料范围")),
        };
        if workspace && (work.is_some() || args.get("changeClues").is_some()) {
            return Err(rejected("仅手动发起的新调查可以使用工作区范围"));
        }
        if workspace && args.get("searchScope").is_none() {
            let libraries = crate::source_evidence::library_directory::workspace_ids(root, c)?;
            if libraries.is_empty() {
                return Err(rejected("当前没有可供洞察查找的资料库"));
            }
            let scope = json!({"libraryIds":libraries});
            requested = SearchScope::parse(Some(&scope)).map_err(rejected)?;
        }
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
        let mut clues = Vec::new();
        if let Some(raw) = args.get("changeClues") {
            let scope = search_scope
                .as_ref()
                .ok_or_else(|| rejected("变化线索需要明确的资料范围"))?;
            let items = raw
                .as_array()
                .filter(|a| !a.is_empty() && a.len() <= 8)
                .ok_or_else(|| rejected("每批只接受一到八条变化"))?;
            for item in items {
                let locator: EvidenceLocator = serde_json::from_value(item["locator"].clone())
                    .map_err(|_| rejected("变化线索的身份无效"))?;
                if !scope.permits_change(&locator) {
                    return Err(rejected("变化线索超出这次资料范围"));
                }
                if !matches!(item["kind"].as_str(), Some("added" | "changed" | "missing")) {
                    return Err(rejected("变化类型无效"));
                }
                clues.push(json!({"kind":item["kind"],"locator":locator}));
            }
        }
        let direction = if !clues.is_empty() {
            "从这批变化出发，主动查找它和用户正在做的事有何具体联系。先读发生变化的资料，再按需要寻找有效安排、相关记录、后续变更或反例。核对是否同一地点或对象、日期是否重合、安排是否仍然有效。变化本身只是线索。读不到关键资料就交代未查完；依据充分但没有值得提醒的联系，可以安静结束。"
        } else if search_scope.is_some() {
            "从问题和随附的线索出发，自己决定搜索词、来源类型与下一步。可通过本次授权的工具搜索笔记、任务以及明确授权的阅读条目，只按需要读取命中对象的原文。优先核对对象、日期、较新记录与反例。搜不到不能断言不存在，无法读取或用量耗尽要说明未查完。"
        } else {
            "请读取本次明确选择的资料正文，寻找当前事情可以采用的旧经验，或记录之间有实际依据的变化。"
        };
        let delivery = if search_scope.is_some() {
            "用简短自然的中文说明发现及它对用户的影响。引用实际读过的原文，根据依据选择 found、noFinding 或 incomplete。"
        } else {
            "交付带精确引用的 findings。每条按 ## 发现、## 为什么现在有关、## 适用条件、## 限制与未知 组织；后续核对另写 ## 核对说明。"
        };
        let mut instruction = format!("本次问题：{question}\n{direction}\n{delivery}");
        if !clues.is_empty() {
            instruction.push_str(&format!("\n宿主观察到变化的资料身份：{}", json!(clues)));
        }
        if !previous_text.is_empty() {
            instruction.push_str(&format!(
                "\n请比较以下旧判断与这次实际查到的依据，说明是否仍然适用：\n{previous_text}"
            ));
        }
        let comparisons = if let Some(scope) = search_scope.as_ref().filter(|_| !clues.is_empty()) {
            state::automatic::comparisons(
                root,
                c,
                scope,
                &clues,
                &mut instruction,
                target.as_ref(),
            )?
        } else {
            Vec::new()
        };
        if instruction.chars().count() > 4000 {
            return Err(rejected(
                "本次问题与原判断超过单轮容量，请收窄问题或回原分析核对",
            ));
        }
        // Give real clues and existing findings first use of the original turn budget.
        let lens_hint_count = if !clues.is_empty() && args.get("id").is_none() {
            append_lens_hints(&mut instruction, &question, &args["lensHints"])
        } else {
            0
        };
        store::conversation::message_on(
            root,
            c,
            &w.id,
            &json!({"text":instruction,"clientMessageId":op,"expectedRevision":w.revision,"addNotes":added}),
        )?;
        let current = store::load(c, &w.id)?;
        let mut config = json!({"authorizationVersion":current.authorization_version,"operationId":op,"requestHash":hash,"question":question,"targetInsightId":args["targetInsightId"],"targetRevision":target.as_ref().map(|t|t["rowRevision"].clone()),"previousText":previous_text,"createdAt":store::stamp()});
        config["baseRevision"] = json!(current.revision);
        if lens_hint_count > 0 {
            config["lensHintCount"] = json!(lens_hint_count);
        }
        if !comparisons.is_empty() {
            config["comparisonTargets"] = json!(comparisons);
        }
        if let Some(scope) = search_scope {
            config["searchScope"] = json!(scope);
            config["seedNotes"] = json!(current.grant.notes);
            if !clues.is_empty() {
                config["changeClues"] = json!(clues);
            }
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
    fn optional_lenses_fit_after_the_original_evidence_without_splitting_a_row() {
        let rows = json!(vec![json!(["视角", "🌱".repeat(96)]); 32]);
        for (question_size, original_size) in [(38, 400), (38, 3650), (1199, 1800), (38, 3999)] {
            let original = "证".repeat(original_size);
            let mut instruction = original.clone();
            let count = append_lens_hints(&mut instruction, &"问".repeat(question_size), &rows);
            let appended = instruction.strip_prefix(&original).unwrap();
            assert!(appended.chars().count() + question_size <= 1200);
            assert!(instruction.chars().count() <= 4000);
            assert_eq!(count > 0, question_size == 38 && original_size < 3999);
            assert_eq!(count, appended.lines().skip(2).count());
            for line in appended.lines().skip(2) {
                assert_eq!(serde_json::from_str::<Value>(line).unwrap(), rows[0]);
            }
        }
    }

    #[test]
    fn workspace_discovery_loads_rules_only_when_reading_a_source() {
        let f = Fixture::new();
        let c = f.c();
        c.execute(
            "UPDATE libraries SET location=?1 WHERE id='private'",
            [f.root
                .join("offline-vault-marker")
                .to_string_lossy()
                .as_ref()],
        )
        .unwrap();
        c.execute_batch("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<65)
            INSERT INTO libraries(id,name,provider,enabled,added_at) SELECT 'extra'||i,'Extra '||i,'craft',1,1 FROM n").unwrap();
        for (library, rule) in [
            ("notes", "ConsultedLibraryRuleMarker"),
            ("extra1", "UnrelatedLibraryRuleMarker"),
        ] {
            let path = crate::knowledge_rules::managed_directory(&f.root, library);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("AGENTS.md"), rule).unwrap();
        }
        f.note("notes", "hours", "图书馆周六九点开门。");
        let request = json!({"action":"insightDiscoveryPrepare","scopePolicy":"workspace","question":"周末能去图书馆吗？","operationId":"lazy-rules"});
        let result = ui(&f.root, &request).unwrap();
        let id = result["workId"].as_str().unwrap();
        let run = "workspace-lazy-rules";
        let work = store::claim(&f.root, id, run).unwrap();
        let control = Control::default();
        let session = assistant::Session {
            root: &f.root,
            work: &work,
            run,
            control: &control,
            operation: None,
            selection: json!({}),
            app: None,
        };
        let mut turns = 0;
        runner::investigate_assistant(&f.root,&work,run,&control,assistant::budget("quick").unwrap(),&session,|prompt,_| {
            turns += 1;
            assert!(!prompt.contains("UnrelatedLibraryRuleMarker") && !prompt.contains("offline-vault-marker"));
            if turns == 1 {
                assert!(!prompt.contains("ConsultedLibraryRuleMarker"));
                return Ok(json!({"rationale":"核对开放时间","requests":[{"operation":"read","locator":{"kind":"note","libraryId":"notes","documentId":"hours","pageId":null},"startChar":0,"maxChars":100,"expectedVersion":null}],"report":null}));
            }
            assert!(prompt.contains("ConsultedLibraryRuleMarker"));
            Ok(json!({"rationale":"","requests":[],"report":{"outcome":"incomplete","summary":"还要确认特别开放安排。","findings":[]}}))
        }).unwrap();
        assert_eq!(turns, 2);
    }

    #[test]
    fn workspace_discovery_replay_reports_a_committed_unavailable_library() {
        let f = Fixture::new();
        let request = json!({"action":"insightDiscoveryPrepare","scopePolicy":"workspace","question":"附近周末有什么活动？","operationId":"lost-receipt"});
        let first = ui(&f.root, &request).unwrap();
        f.c()
            .execute("UPDATE libraries SET enabled=0 WHERE id='notes'", [])
            .unwrap();
        assert_eq!(
            ui(&f.root, &request).unwrap(),
            json!({"prepareState":"committedUnavailable","workId":first["workId"]})
        );
    }

    #[test]
    fn discovery_replay_distinguishes_an_excluded_seed_from_a_database_error() {
        let f = Fixture::new();
        f.note("notes", "private-a/hours", "开放时间");
        let request = json!({"action":"insightDiscoveryPrepare","scopePolicy":"workspace","question":"何时开放？",
            "notes":[{"kind":"note","libraryId":"notes","documentId":"private-a/hours","pageId":null}],"operationId":"lost-note-receipt"});
        let first = ui(&f.root, &request).unwrap();
        crate::library_runtime::control(&f.root, "notes", "pause").unwrap();
        f.c()
            .execute(
                "UPDATE libraries SET metadata_json=?1 WHERE id='notes'",
                [json!({"excludedPaths":["private-a"]}).to_string()],
            )
            .unwrap();
        let unavailable = json!({"prepareState":"committedUnavailable", "workId":first["workId"]});
        assert_eq!(ui(&f.root, &request).unwrap(), unavailable);
        f.c()
            .execute(
                "UPDATE libraries SET metadata_json='{}' WHERE id='notes'",
                [],
            )
            .unwrap();
        let c = f.c();
        c.execute(
            "UPDATE documents SET title=x'FF' WHERE space_id='notes' AND id='private-a/hours'",
            [],
        )
        .unwrap();
        assert!(ui(&f.root, &request).is_err());
        c.execute("UPDATE documents SET title='private-a/hours' WHERE space_id='notes' AND id='private-a/hours'", []).unwrap();
        assert_eq!(ui(&f.root, &request).unwrap()["workId"], first["workId"]);
        c.execute(
            "DELETE FROM documents WHERE space_id='notes' AND id='private-a/hours'",
            [],
        )
        .unwrap();
        assert_eq!(ui(&f.root, &request).unwrap(), unavailable);
    }

    #[test]
    fn workspace_discovery_binds_visible_libraries_once_and_offers_directory_on_demand() {
        let f = Fixture::new();
        f.c()
            .execute("UPDATE libraries SET enabled=0 WHERE id='private'", [])
            .unwrap();
        f.c().execute("INSERT INTO folders(space_id,id,name,path) VALUES ('notes','dir','周末活动资料目录','周末活动资料目录')", []).unwrap();
        f.note("notes", "library-hours", "不应预先送入模型的正文");
        f.note("private", "secret", "不应向模型公开的私库内容");
        f.reading("unselected", "未选中的阅读收藏");
        let request = json!({"action":"insightDiscoveryPrepare","scopePolicy":"workspace","question":"周末去哪里？","operationId":"workspace"});
        let prepared = ui(&f.root, &request).unwrap();
        let id = prepared["workId"].as_str().unwrap();
        assert_eq!(
            prepared["config"]["searchScope"]["libraryIds"],
            json!(["craft", "dida", "notes"])
        );
        assert_eq!(
            prepared["config"]["searchScope"]["readingItemKeys"],
            json!([])
        );
        assert_eq!(prepared["sources"], json!([]));
        f.c()
            .execute("UPDATE libraries SET enabled=1 WHERE id='private'", [])
            .unwrap();
        assert_eq!(ui(&f.root, &request).unwrap(), prepared);
        let work = store::claim(&f.root, id, "workspace-run").unwrap();
        let reader = work.grant.reader(&f.root).unwrap();
        assert!(reader
            .read(
                &EvidenceLocator::Reading {
                    item_key: "unselected".into()
                },
                0,
                1,
                None
            )
            .is_err());
        let mut turns = 0;
        runner::investigate(&f.root,&work,"workspace-run",&Control::default(),|prompt,_|{
            turns+=1;
            assert!(!prompt.contains("不应预先送入模型的正文"));
            assert!(!prompt.contains("不应向模型公开的私库内容"));
            if turns==1 {
                assert!(!prompt.contains("周末活动资料目录"));
                return Ok(json!({"rationale":"看看可查的库","requests":[{"operation":"list_libraries"}],"report":null}));
            }
            assert!(prompt.contains("周末活动资料目录"));
            assert!(prompt.contains("searchableKinds"));
            Ok(json!({"rationale":"","requests":[],"report":{"outcome":"incomplete","summary":"还没有查阅安排。","findings":[]}}))
        }).unwrap();
        assert_eq!(turns, 2);
        assert_eq!(
            ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap()
                ["discoveryOutcome"],
            "incomplete"
        );
    }

    #[test]
    fn workspace_discovery_prioritizes_manual_scope_and_cannot_widen_monitoring_or_old_work() {
        let f = Fixture::new();
        f.note("notes", "seed", "一条明确的线索");
        let seed = super::super::tests::note("seed");
        let request = json!({"action":"insightDiscoveryPrepare","scopePolicy":"workspace","searchScope":{"libraryIds":["notes"]},
            "question":"找联系","notes":[seed],"operationId":"manual"});
        let result = ui(&f.root, &request).unwrap();
        assert_eq!(
            result["config"]["searchScope"]["libraryIds"],
            json!(["notes"])
        );
        assert_eq!(result["sources"][0]["locator"], json!(seed));
        let mut automatic = request.clone();
        automatic["operationId"] = json!("automatic");
        automatic["changeClues"] = json!([{"kind":"added","locator":seed}]);
        assert!(ui(&f.root, &automatic).is_err());
        let follow = json!({"action":"insightDiscoveryPrepare","scopePolicy":"workspace","id":result["workId"],
            "expectedRevision":result["workRevision"],"operationId":"continue","question":"再查一查"});
        assert!(ui(&f.root, &follow).is_err());
    }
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
        runner::investigate(&f.root,&work,run,&Control::default(),|prompt,schema|{
            turns+=1;
            if turns==1 {
                assert!(!prompt.contains("completion 示例"));
                assert!(!prompt.contains("goalState"));
                assert!(schema["properties"]["report"]["anyOf"][0]["properties"].get("completion").is_none());
                assert!(schema["properties"]["requests"]["items"]["anyOf"].as_array().unwrap().iter().all(|s|matches!(s["properties"]["operation"]["enum"][0].as_str(),Some("list_libraries"|"search"|"read"|"links"|"changes"))));
                return Ok(json!({"rationale":"尝试归档","requests":[{"operation":"prepareArchive","instruction":"归档","libraryId":"notes","baseActionId":""}],"report":null}));
            }
            Ok(json!({"rationale":"","requests":[],"report":{"outcome":"incomplete","summary":"现有资料没有给出活动日期。","findings":[]}}))
        }).unwrap();
        assert_eq!(turns, 2);
        assert!(store::records(&f.root, id, "toolCall", 10)
            .unwrap()
            .is_empty());
        let view = ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap();
        assert_eq!(view["results"]["candidates"], json!([]));
        assert_eq!(view["discoveryOutcome"], "incomplete");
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
    fn discovery_found_is_saved_with_the_original_quote_and_unchanged_finding_pointer() {
        let f = Fixture::new();
        let source_text = "画画课改到**周六上午**。";
        f.note("notes", "class", source_text);
        let note = super::super::tests::note("class");
        let prepared = ui(&f.root, &json!({"action":"insightDiscoveryPrepare","question":"画画课改到哪天？","searchScope":{"libraryIds":["notes"]},"operationId":"class-time"})).unwrap();
        let id = prepared["workId"].as_str().unwrap();
        let run = "found-with-source";
        let work = store::claim(&f.root, id, run).unwrap();
        let mut turns = 0;
        runner::investigate(&f.root, &work, run, &Control::default(), |prompt, _| {
            turns += 1;
            if turns == 1 {
                return Ok(json!({"rationale":"读课程通知","requests":[{"operation":"read","locator":note,"startChar":0,"maxChars":200,"expectedVersion":null}],"report":null}));
            }
            assert!(prompt.contains("e1:q1"));
            Ok(json!({"rationale":"","requests":[],"report":{"outcome":"found","summary":"画画课改到周六上午了。","findings":[{"text":"画画课改到周六上午。","quoteIds":["e1:q1"]}]}}))
        }).unwrap();
        assert_eq!(turns, 2);
        let view = ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap();
        assert_eq!(view["discoveryOutcome"], "found");
        let candidate = &view["results"]["candidates"][0];
        assert_eq!(candidate["eligibility"], "verifiedSources");
        assert_eq!(candidate["sourceCitations"][0]["quote"], source_text);
        let origin = &view["results"]["origin"];
        let saved = super::super::ui(&f.root, &json!({"action":"insightImport","id":id,"deliveryRecordId":origin["deliveryRecordId"],"deliveryHash":origin["deliveryHash"],"findingPointer":candidate["findingPointer"],"confirmDependencies":true,"operationId":"save-time"})).unwrap();
        assert_eq!(saved["committed"], true);
    }

    #[test]
    fn discovery_accepts_no_finding_after_a_real_empty_search() {
        let f = Fixture::new();
        f.note("notes", "shopping", "周日买苹果。");
        f.index();
        let prepared = ui(&f.root, &json!({"action":"insightDiscoveryPrepare","question":"本周的画画课有变动吗？","searchScope":{"libraryIds":["notes"]},"operationId":"no-changes"})).unwrap();
        let id = prepared["workId"].as_str().unwrap();
        let run = "checked-no-finding";
        let work = store::claim(&f.root, id, run).unwrap();
        let mut turns = 0;
        runner::investigate(&f.root, &work, run, &Control::default(), |_, _| {
            turns += 1;
            if turns == 1 {
                return Ok(json!({"rationale":"查找课程通知","requests":[{"operation":"search","sourceKind":"note","query":"画画课"}],"report":null}));
            }
            Ok(json!({"rationale":"","requests":[],"report":{"outcome":"noFinding","summary":"本次在笔记里没有找到与画画课相关的更新。","findings":[]}}))
        }).unwrap();
        let view = ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap();
        assert_eq!(turns, 2);
        assert_eq!(view["discoveryOutcome"], "noFinding");
        assert_eq!(view["results"]["candidates"], json!([]));
    }

    #[test]
    fn discovery_follows_only_the_closure_clue_and_checks_a_separate_reservation() {
        let closure = "东馆周六闭馆。";
        for reservation in ["东馆周六预约仍然有效。", "东馆周六预约已经取消。"]
        {
            let f = Fixture::new();
            f.note("notes", "notice", "东馆照常开门。");
            f.reading("reservation", reservation);
            f.reading("outside", "不在范围的旧东馆预约。");
            let reader = EvidenceReader::new(
                &f.root,
                EvidenceScope::new(vec!["notes".into()], vec!["reservation".into()]).unwrap(),
            );
            let baseline = reader.changes(&json!({})).unwrap();
            f.note("notes", "notice", closure);
            let changed = reader
                .changes(&json!({"checkpoint":baseline["checkpoint"]}))
                .unwrap();
            assert_eq!(changed["changes"].as_array().unwrap().len(), 1);
            let request = json!({"action":"insightDiscoveryPrepare","question":"这些变化，和我正在做的事情有什么值得知道的联系？","operationId":"venue-change","searchScope":{"libraryIds":["notes"],"readingItemKeys":["reservation"]},"changeClues":changed["changes"],"lensHints":[["自订视角","用 $private-skill 看看还有哪些可能？","hub-research"]]});
            let prepared = ui(&f.root, &request).unwrap();
            assert_eq!(prepared["config"]["question"], request["question"]);
            assert_eq!(prepared["config"]["lensHintCount"], 1);
            assert_eq!(ui(&f.root, &request).unwrap()["workId"], prepared["workId"]);
            let mut different = request.clone();
            different["lensHints"] = json!([]);
            assert_eq!(ui(&f.root, &different).unwrap()["prepareState"], "conflict");
            assert_eq!(prepared["sources"], json!([]));
            let clues = &prepared["config"]["changeClues"];
            assert_eq!(
                clues,
                &json!([{"kind":"changed","locator":super::super::tests::note("notice")}])
            );
            let id = prepared["workId"].as_str().unwrap();
            let run = "changed-venue";
            let work = store::claim(&f.root, id, run).unwrap();
            let mut turns = 0;
            runner::investigate_budget(&f.root, &work, run, &Control::default(), Budget::mode("deep").unwrap(), |prompt, _| {
                turns += 1;
                let material: Value = serde_json::from_str(prompt.split_once("宿主材料(JSON):\n").unwrap().1).unwrap();
                let catalog = material["quoteCatalog"].as_array().unwrap();
                assert!(!prompt.contains("不在范围的旧东馆预约"));
                if turns == 1 {
                    assert!(catalog.is_empty());
                    assert!(!prompt.contains(closure) && !prompt.contains(reservation));
                    let request = material["conversation"]["currentRequest"].as_str().unwrap();
                    assert!(request.contains("可按实际变化选用、组合或全部跳过") && request.contains("自订视角"));
                    assert!(request.contains("hub-research") && !request.contains("$private-skill"));
                    let (_, raw) = request.split_once("宿主观察到变化的资料身份：").unwrap();
                    let observed: Value = serde_json::from_str(raw.lines().next().unwrap()).unwrap();
                    return Ok(json!({"rationale":"先读变动的通知","requests":[{"operation":"read","locator":observed[0]["locator"]}],"report":null}));
                }
                let notice = catalog.iter().find(|q| q["text"] == closure).unwrap();
                if turns == 2 {
                    return Ok(json!({"rationale":"核对已有预约","requests":[{"operation":"search","sourceKind":"reading","query":"东馆"}],"report":null}));
                }
                let booking = catalog.iter().find(|q| q["text"].as_str().is_some_and(|text|text.contains(reservation)));
                if let Some(booking) = booking {
                    let report = if booking["text"].as_str().unwrap().contains("已经取消") {
                        json!({"outcome":"noFinding","summary":"预约已经取消，闭馆没有影响现有安排。","findings":[]})
                    } else {
                        json!({"outcome":"found","summary":"周六的预约赶上闭馆。","findings":[{"text":"东馆周六闭馆，你的周六预约仍然有效。","quoteIds":[notice["quoteId"],booking["quoteId"]]}]})
                    };
                    return Ok(json!({"rationale":"","requests":[],"report":report}));
                }
                let hit = &material["observations"].as_array().unwrap().last().unwrap()["search"]["candidates"][0];
                Ok(json!({"rationale":"读预约原文","requests":[{"operation":"read","locator":hit["locator"],"expectedVersion":hit["version"]}],"report":null}))
            }).unwrap();
            let view = ui(&f.root, &json!({"action":"insightDiscoveryRead","id":id})).unwrap();
            let found = reservation.contains("仍然有效");
            assert_eq!(
                view["discoveryOutcome"],
                if found { "found" } else { "noFinding" }
            );
            if found {
                assert_eq!(
                    view["results"]["candidates"][0]["sourceCitations"]
                        .as_array()
                        .unwrap()
                        .len(),
                    2
                );
            } else {
                assert_eq!(view["results"]["candidates"], json!([]));
            }
        }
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
        assert_eq!(
            ui(&f.root, &request).unwrap(),
            json!({"prepareState":"committedUnavailable","workId":prepared["workId"]})
        );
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
