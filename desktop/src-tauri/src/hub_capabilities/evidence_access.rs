use super::*;
use crate::source_evidence::{identity_schemas, EvidenceVersion, MAX_RESULTS};

pub(super) fn tools() -> [Value; 2] {
    let (locator, version) = identity_schemas();
    let spec = |name: &str, description: &str, properties: Value, required: Value| {
        json!({"name":name,"description":description,
            "inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
            "annotations":{"title":name,"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":false}})
    };
    [
        spec(
            "hub_search",
            "在当前授权的本地资料中按词搜索笔记、任务及阅读收藏。默认跨类型，按类型交替展示；coverage 说明实际查了什么。摘要只用于定位。用 nextCursor 续页，每类最多提供 50 条候选；到达上限后可缩小查询。把候选 locator、version 交给 hub_read 核对原文。",
            json!({"query":{"type":"string","minLength":1,"maxLength":200},"sourceKind":{"type":"string","enum":["all","note","task","reading"]},"limit":{"type":"integer","minimum":1,"maximum":50},"cursor":{"type":"string","minLength":1,"maxLength":96}}),
            json!(["query"]),
        ),
        spec(
            "hub_read",
            "按当前授权和 locator 读取原文、状态或已提取的附件片段。返回来源路径、版本与字符区间。核对搜索候选时传 expectedVersion，续读可直接使用 next；来源变化需重新检索。原文来自本地缓存。",
            json!({"locator":locator,"startChar":{"type":"integer","minimum":0},"maxChars":{"type":"integer","minimum":1,"maximum":20000},"expectedVersion":{"anyOf":[version,{"type":"null"}]}}),
            json!(["locator"]),
        ),
    ]
}

pub(super) fn search(reader: &EvidenceReader, args: &Value) -> Result<Value, String> {
    let query = args["query"].as_str().ok_or("缺少查询")?.trim();
    if query.is_empty() || query.chars().count() > 200 {
        return Err("取证查询需要 1–200 个字符".into());
    }
    let kind = args["sourceKind"].as_str().unwrap_or("all");
    let limit = args["limit"]
        .as_u64()
        .unwrap_or(15)
        .clamp(1, MAX_RESULTS as u64) as usize;
    let scope = reader.catalog()?;
    let nonempty = |key: &str| scope[key].as_array().is_some_and(|items| !items.is_empty());
    let scoped_task = scope["exactSources"]
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item["kind"] == "task"));
    let mut coverage = serde_json::Map::new();
    let mut batches = Vec::new();
    for (name, source, granted) in [
        (
            "note",
            EvidenceKind::Note,
            nonempty("wholeLibraryIds") || nonempty("exactNotes"),
        ),
        (
            "task",
            EvidenceKind::Task,
            nonempty("wholeLibraryIds") || scoped_task,
        ),
        (
            "reading",
            EvidenceKind::Reading,
            nonempty("readingItemKeys"),
        ),
    ] {
        if kind != "all" && kind != name {
            continue;
        }
        if !granted {
            coverage.insert(name.into(), json!({"status":"outsideGrantedScope"}));
            continue;
        }
        match reader.search(source, query, MAX_RESULTS) {
            Ok(found) => {
                coverage.insert(name.into(), json!({"status":"searched","retrieval":found.retrieval,"candidateCount":found.candidates.len(),"limitReached":found.limit_reached,"unavailableCandidates":found.unavailable_candidates}));
                batches.push(found.candidates);
            }
            Err(error) => {
                coverage.insert(name.into(), json!({"status":"unavailable","reason":error}));
            }
        }
    }
    if reader.catalog()? != scope {
        return Err("检索期间可访问来源已改变，请重新检索".into());
    }
    let mut ordered = Vec::new();
    for index in 0..batches.iter().map(Vec::len).max().unwrap_or(0) {
        ordered.extend(batches.iter().filter_map(|batch| batch.get(index)));
    }
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&(&scope, kind, query, &coverage, &ordered))
                .map_err(|e| e.to_string())?
        )
    );
    let offset = if let Some(cursor) = args["cursor"].as_str() {
        let (offset, original) = cursor.split_once('.').ok_or("检索续页位置无效")?;
        let offset: usize = offset.parse().map_err(|_| "检索续页位置无效")?;
        if original != fingerprint || offset == 0 || offset >= ordered.len() {
            return Err("检索范围、查询或候选已改变，请从第一页重新检索".into());
        }
        offset
    } else {
        0
    };
    let end = (offset + limit).min(ordered.len());
    let next = (end < ordered.len()).then(|| format!("{end}.{fingerprint}"));
    Ok(
        json!({"candidates":ordered[offset..end],"nextCursor":next,"coverage":coverage,"exhaustive":false,"bodyRead":false,
        "candidateWindowPerKind":MAX_RESULTS,"unavailableLibraries":scope["unavailableLibraries"],"sourceFreshness":scope["sourceFreshness"]}),
    )
}

pub(super) fn read(
    reader: &EvidenceReader,
    args: &Value,
) -> Result<(EvidenceLocator, Value), String> {
    let locator: EvidenceLocator =
        serde_json::from_value(args["locator"].clone()).map_err(|_| "来源定位无效")?;
    let version: Option<EvidenceVersion> =
        serde_json::from_value(args["expectedVersion"].clone()).map_err(|_| "证据版本无效")?;
    let start =
        usize::try_from(args["startChar"].as_u64().unwrap_or(0)).map_err(|_| "读取起点无效")?;
    let max_chars = args["maxChars"].as_u64().unwrap_or(4000) as usize;
    if start > 0 && version.is_none() {
        return Err("按位置读取原文时请提供候选或前一页的 expectedVersion".into());
    }
    let excerpt = reader.read(&locator, start, max_chars, version.as_ref())?;
    let next = (excerpt.end_char < excerpt.total_chars).then(|| json!({"locator":locator,"expectedVersion":excerpt.version,"startChar":excerpt.end_char,"maxChars":max_chars}));
    let mut result = json!(excerpt);
    result["next"] = json!(next);
    Ok((locator, result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source_evidence::tests::Fixture;

    #[test]
    fn ordinary_evidence_search_paginates_sources_and_read_binds_each_excerpt() {
        let f = Fixture::new();
        f.note("notes", "shopping", "ShoppingMarker 周六去买菜");
        f.note("notes", "market", "ShoppingMarker 周日菜市休息");
        f.note("private", "hidden", "ShoppingMarker private-note");
        f.reading("private-reading", "ShoppingMarker private-reading-body");
        f.c()
            .execute_batch(
                "UPDATE libraries SET enabled=0 WHERE id='private';
            INSERT INTO documents(space_id,id,title,path,markdown,indexed_at,content_hash,provider)
            VALUES('craft','list','清单','Root','待办',1,'hash','craft');
            INSERT INTO craft_task_blocks(space_id,document_id,block_id,title,completed,source_hash)
            VALUES('craft','list','buy','ShoppingMarker 记得带菜篮',0,'hash');",
            )
            .unwrap();
        f.index();
        let mut host = Session::new(&f.root, None).unwrap();
        let page = host
            .call(
                "hub_search",
                &json!({"query":"ShoppingMarker","limit":1}),
                "",
            )
            .unwrap();
        assert_eq!(page["coverage"]["reading"]["status"], "outsideGrantedScope");
        assert_eq!(page["coverage"]["task"]["candidateCount"], 1);
        assert_eq!(page["coverage"]["note"]["candidateCount"], 2);
        assert_eq!(page["bodyRead"], false);
        let second = host
            .call(
                "hub_search",
                &json!({"query":"ShoppingMarker","limit":1,"cursor":page["nextCursor"]}),
                "",
            )
            .unwrap();
        let task = &second["candidates"][0];
        assert_eq!(task["locator"]["kind"], "task");
        let detail = host
            .call(
                "hub_read",
                &json!({"locator":task["locator"],"expectedVersion":task["version"],"maxChars":3}),
                "",
            )
            .unwrap();
        let next = host.call("hub_read", &detail["next"], "").unwrap();
        assert_eq!(detail["endChar"], next["startChar"]);
        assert_eq!(detail["version"], next["version"]);
        assert_eq!(next["content"].as_str().unwrap().chars().count(), 3);
        assert!(host
            .call(
                "hub_search",
                &json!({"query":"different","cursor":page["nextCursor"]}),
                ""
            )
            .is_err());
        let mut stale = detail["next"].clone();
        stale["expectedVersion"]["fingerprint"] = json!("stale");
        assert!(host.call("hub_read", &stale, "").is_err());
        for locator in [
            json!({"kind":"reading","itemKey":"private-reading"}),
            json!({"kind":"note","libraryId":"private","documentId":"hidden","pageId":null}),
            json!({"kind":"attachment","libraryId":"notes","documentId":"shopping","sourceItemId":"x","chunkId":"x","pageNumber":null}),
        ] {
            assert!(host
                .call("hub_read", &json!({"locator":locator}), "")
                .is_err());
        }
        f.note("notes", "shopping", "ShoppingMarker 改成周五去买菜");
        assert!(host
            .call(
                "hub_search",
                &json!({"query":"ShoppingMarker","cursor":page["nextCursor"]}),
                ""
            )
            .is_err());
    }

    #[test]
    fn exact_reading_grant_searches_only_selected_items_and_work_keeps_native_dispatch() {
        let f = Fixture::new();
        f.reading("selected", "桥边咖啡店");
        f.reading("other", "桥边面包店");
        let scope = EvidenceScope::new(vec![], vec!["selected".into()]).unwrap();
        let reader = EvidenceReader::new(&f.root, scope.clone());
        let page = search(&reader, &json!({"query":"桥边"})).unwrap();
        assert_eq!(page["coverage"]["note"]["status"], "outsideGrantedScope");
        assert_eq!(page["candidates"].as_array().unwrap().len(), 1);
        let found = &page["candidates"][0];
        let (_, excerpt) = read(
            &reader,
            &json!({"locator":found["locator"],"expectedVersion":found["version"]}),
        )
        .unwrap();
        assert!(excerpt["content"].as_str().unwrap().contains("桥边咖啡店"));
        assert!(read(
            &reader,
            &json!({"locator":{"kind":"reading","itemKey":"other"}})
        )
        .is_err());
        let mut work = Session::new(&f.root, Some(scope)).unwrap();
        for name in ["hub_search", "hub_read"] {
            assert!(work
                .call(name, &json!({}), "")
                .unwrap_err()
                .contains("内置同名取证工具"));
        }
    }
}
