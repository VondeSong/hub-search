use super::*;
use std::collections::BTreeMap;

pub(crate) const DESCRIPTION: &str = "搜索本次授权的本地笔记、任务和阅读，默认跨类型。query 填关键词；可仅凭任务状态或截止日期找任务。libraryId 将笔记和任务限定到一座已授权的库。taskStatus 使用 open、completed 或 abandoned；dueFrom、dueThrough 是来源所载截止日期（含首尾，YYYY-MM-DD），与安排日期、完成日期不同。任务筛选只查任务。coverage 说明查过哪些来源，摘要只用于定位。以相同条件带回 nextCursor 续页；每类至多 50 个候选，达到上限可缩小条件。";

pub(crate) fn schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":[],"properties":{
        "query":{"type":"string","maxLength":200},
        "sourceKind":{"type":"string","enum":["all","note","task","reading"]},
        "limit":{"type":"integer","minimum":1,"maximum":MAX_RESULTS},
        "cursor":{"type":"string","minLength":1,"maxLength":96},
        "libraryId":{"type":"string","minLength":1,"maxLength":1024},
        "taskStatus":{"type":"string","enum":["open","completed","abandoned"]},
        "dueFrom":{"type":"string","minLength":10,"maxLength":10},
        "dueThrough":{"type":"string","minLength":10,"maxLength":10}
    }})
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub(crate) struct SearchRequest {
    #[serde(skip_serializing_if = "String::is_empty")]
    query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) library_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    due_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    due_through: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchPage {
    pub(crate) candidates: Vec<EvidenceCandidate>,
    next_cursor: Option<String>,
    coverage: BTreeMap<&'static str, Value>,
    exhaustive: bool,
    body_read: bool,
    candidate_window_per_kind: usize,
    unavailable_libraries: Value,
    source_freshness: Value,
    // Preserve the old single-kind runner summary fields.
    retrieval: &'static str,
    limit_reached: bool,
    unavailable_candidates: usize,
}

impl SearchPage {
    pub(crate) fn checked_empty(&self) -> bool {
        self.candidates.is_empty()
            && !self.limit_reached
            && self.unavailable_candidates == 0
            && self.unavailable_libraries.as_u64() == Some(0)
            && self.coverage.values().any(|v| v["status"] == "searched")
            && self.coverage.values().all(|v| v["status"] != "unavailable")
    }
}

impl SearchRequest {
    pub(super) fn includes_library(&self, id: &str) -> bool {
        self.library_id
            .as_deref()
            .is_none_or(|selected| selected == id)
    }

    pub(super) fn has_task_filter(&self) -> bool {
        self.task_status.is_some() || self.due_from.is_some() || self.due_through.is_some()
    }

    fn validate(&self) -> Result<(), String> {
        if self
            .limit
            .is_some_and(|limit| !(1..=MAX_RESULTS).contains(&limit))
        {
            return Err(format!("每页候选数应在 1–{MAX_RESULTS} 之间"));
        }
        if self
            .library_id
            .as_deref()
            .is_some_and(|id| id.trim().is_empty() || id.chars().count() > 1024)
            || self
                .cursor
                .as_deref()
                .is_some_and(|cursor| cursor.is_empty() || cursor.len() > 96)
        {
            return Err("资料库标识或续页位置无效".into());
        }
        if self.query.chars().count() > 200
            || (self.query.trim().is_empty() && !self.has_task_filter())
        {
            return Err("请输入关键词，或给出任务状态、截止日期范围。".into());
        }
        if !matches!(
            self.source_kind.as_deref(),
            None | Some("all" | "note" | "task" | "reading")
        ) || !matches!(
            self.task_status.as_deref(),
            None | Some("open" | "completed" | "abandoned")
        ) {
            return Err("未知的来源类型或任务状态".into());
        }
        if self.has_task_filter() && matches!(self.source_kind.as_deref(), Some("note" | "reading"))
        {
            return Err("任务状态和截止日期只能用于任务。".into());
        }
        for date in [self.due_from.as_deref(), self.due_through.as_deref()]
            .into_iter()
            .flatten()
        {
            if date.len() != 10 || task_dates::valid_date(date).as_deref() != Some(date) {
                return Err("截止日期应为有效的 YYYY-MM-DD".into());
            }
        }
        if self
            .due_from
            .as_ref()
            .zip(self.due_through.as_ref())
            .is_some_and(|(from, to)| from > to)
        {
            return Err("截止日期范围的起点不能晚于终点".into());
        }
        Ok(())
    }

    pub(super) fn match_task(&self, mut snapshot: Snapshot, needle: &str) -> Option<Snapshot> {
        if self.library_id.is_none() && !self.has_task_filter() {
            return snapshot
                .body
                .to_lowercase()
                .contains(needle)
                .then_some(snapshot);
        }
        // A bound task may have several authorized source copies. All conditions
        // must hold on the same copy. Keep the full authorized version for read().
        let fact = snapshot.facts["sourceFacts"]
            .as_array()?
            .iter()
            .find(|fact| {
                if !fact["libraryId"]
                    .as_str()
                    .is_some_and(|library| self.includes_library(library))
                    || self
                        .task_status
                        .as_deref()
                        .is_some_and(|s| fact["status"].as_str() != Some(s))
                {
                    return false;
                }
                if self.due_from.is_some() || self.due_through.is_some() {
                    let Some(date) = fact["dueAt"].as_str().and_then(task_dates::valid_date) else {
                        return false;
                    };
                    let day = &date[..10];
                    if self.due_from.as_deref().is_some_and(|start| day < start)
                        || self.due_through.as_deref().is_some_and(|end| day > end)
                    {
                        return false;
                    }
                }
                needle.is_empty()
                    || ["title", "description", "documentTitle", "collectionName"]
                        .iter()
                        .filter_map(|key| fact[*key].as_str())
                        .any(|text| text.to_lowercase().contains(needle))
            })?;
        snapshot.locator = EvidenceLocator::Task {
            library_id: fact["libraryId"].as_str()?.into(),
            source_id: fact["sourceId"].as_str()?.into(),
        };
        snapshot.title = fact["title"].as_str()?.into();
        snapshot.body = [
            "title",
            "status",
            "dueAt",
            "description",
            "documentTitle",
            "collectionName",
        ]
        .iter()
        .filter_map(|key| fact[*key].as_str())
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
        Some(snapshot)
    }

    pub(crate) fn run(
        &self,
        reader: &EvidenceReader,
        max_page: usize,
    ) -> Result<SearchPage, String> {
        self.validate()?;
        if max_page == 0 {
            return Err("检索摘要预算已用尽".into());
        }
        let kind = self.source_kind.as_deref().unwrap_or("all");
        let query = self.query.trim();
        let scope = reader.catalog()?;
        let has = |key: &str| scope[key].as_array().is_some_and(|items| !items.is_empty());
        let permitted_id = |v: &Value| v.as_str().is_some_and(|s| self.includes_library(s));
        let whole = scope["wholeLibraryIds"]
            .as_array()
            .is_some_and(|ids| ids.iter().any(permitted_id));
        let exact = |key: &str, kind: &str| {
            scope[key].as_array().is_some_and(|a| {
                a.iter()
                    .any(|v| v["kind"] == kind && permitted_id(&v["libraryId"]))
            })
        };
        let mut coverage = BTreeMap::new();
        let mut batches = Vec::new();
        let mut retrieval = "local_lexical";
        let mut reached = false;
        let mut unavailable = 0;
        for (name, source, granted) in [
            (
                "note",
                EvidenceKind::Note,
                whole || exact("exactNotes", "note"),
            ),
            (
                "task",
                EvidenceKind::Task,
                whole || exact("exactSources", "task"),
            ),
            ("reading", EvidenceKind::Reading, has("readingItemKeys")),
        ] {
            if kind != "all" && kind != name {
                continue;
            }
            if (self.has_task_filter() && name != "task")
                || (self.library_id.is_some() && name == "reading")
            {
                coverage.insert(name, json!({"status":"notApplicableToFilter"}));
                continue;
            }
            if !granted {
                coverage.insert(name, json!({"status":"outsideGrantedScope"}));
                continue;
            }
            if self.library_id.as_deref().is_some_and(|id| {
                id != local_text::LIBRARY
                    && !scope["libraries"]
                        .as_array()
                        .is_some_and(|libs| libs.iter().any(|lib| lib["libraryId"] == id))
            }) {
                coverage.insert(
                    name,
                    json!({"status":"unavailable","reason":"本次授权中的资料库当前不可读取"}),
                );
                continue;
            }
            match reader.search_filtered(source, query, MAX_RESULTS, self) {
                Ok(found) => {
                    if kind != "all" || self.has_task_filter() {
                        retrieval = found.retrieval;
                    }
                    reached |= found.limit_reached;
                    unavailable += found.unavailable_candidates;
                    let mut checked = json!({"status":"searched","retrieval":found.retrieval,"candidateCount":found.candidates.len(),"limitReached":found.limit_reached,"unavailableCandidates":found.unavailable_candidates});
                    if name == "task" && (self.due_from.is_some() || self.due_through.is_some()) {
                        checked["dateCoverage"]=json!("仅比较来源明确记录的截止日期。没有截止日期或仅有安排日期的任务未计入。");
                    }
                    coverage.insert(name, checked);
                    batches.push(found.candidates.into_iter());
                }
                Err(reason) => {
                    reader.checkpoint()?;
                    coverage.insert(name, json!({"status":"unavailable","reason":reason}));
                }
            }
        }
        if reader.catalog()? != scope {
            return Err("检索期间可访问来源已改变，请重新检索".into());
        }
        let mut ordered = Vec::new();
        while batches.iter().any(|batch| batch.len() > 0) {
            ordered.extend(batches.iter_mut().filter_map(Iterator::next));
        }
        let digest = fingerprint(&json!([
            scope,
            kind,
            query,
            self.library_id,
            self.task_status,
            self.due_from,
            self.due_through,
            coverage,
            ordered
        ]));
        let offset = if let Some(cursor) = self.cursor.as_deref() {
            let (offset, key) = cursor.split_once('.').ok_or("检索续页位置无效")?;
            let n = offset.parse::<usize>().map_err(|_| "检索续页位置无效")?;
            if key != digest || n == 0 || n >= ordered.len() {
                return Err("检索范围、查询或候选已改变，请从第一页重新检索".into());
            }
            n
        } else {
            0
        };
        let limit = self.limit.unwrap_or(15).min(max_page);
        let end = (offset + limit).min(ordered.len());
        let next_cursor = (end < ordered.len()).then(|| format!("{end}.{digest}"));
        Ok(SearchPage {
            candidates: ordered.drain(offset..end).collect(),
            next_cursor,
            coverage,
            exhaustive: false,
            body_read: false,
            candidate_window_per_kind: MAX_RESULTS,
            unavailable_libraries: scope["unavailableLibraries"].clone(),
            source_freshness: scope["sourceFreshness"].clone(),
            retrieval,
            limit_reached: reached || end < ordered.len(),
            unavailable_candidates: unavailable,
        })
    }
}
