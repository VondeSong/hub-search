use super::*;
use std::collections::BTreeMap;

// Store fingerprints and identities, never a historical copy of the user's text.
type Inventory = BTreeMap<String, String>;
const MAX_ITEMS: usize = 20_000;
const RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;

impl EvidenceReader {
    pub(crate) fn changes_tool() -> Value {
        json!({"name":"hub_changes","description":"比较授权资料在本地两次观察之间的变化。首次省略 checkpoint 建立基线；下次带回 checkpoint。指定 libraryId 可只观察已授权的一座库。仅返回增量线索，按需用 hub_read 读取当前证据。remaining 大于零时可继续。observedAt 是观察时间。","inputSchema":{"type":"object","properties":{"libraryId":{"type":"string","minLength":1,"maxLength":1024},"checkpoint":{"type":"string","minLength":64,"maxLength":64},"limit":{"type":"integer","minimum":1,"maximum":50}},"required":[],"additionalProperties":false},"annotations":{"title":"查看资料变化","readOnlyHint":true,"destructiveHint":false,"openWorldHint":false}})
    }

    fn inventory_on(&self, c: &Connection) -> Result<Inventory, String> {
        let mut items = Inventory::new();
        for (locator, version) in self.scheduled_library_inventory(c)? {
            items.insert(json!(locator).to_string(), version);
        }
        let libraries = json!(self.scope.library_ids).to_string();
        // Checkboxes in ordinary Markdown are tracked through their parent document.
        // Native tasks have their own identity. Exclude transport-only sync timestamps.
        let mut stmt = c.prepare(
            "SELECT t.library_id,t.task_id,json_array(t.project_id,t.parent_id,t.title,t.evidence_revision,t.status,t.priority,t.start_at,t.due_at,t.completed_at,t.time_zone)
             FROM dida_tasks t WHERE t.library_id IN (SELECT value FROM json_each(?1)) AND UPPER(COALESCE(json_extract(CASE WHEN json_valid(t.raw_json) THEN t.raw_json ELSE '{}' END,'$.kind'),'TEXT'))<>'NOTE'
             UNION ALL SELECT b.space_id,b.block_id,json_array(b.document_id,b.parent_page_id,b.title,b.evidence_revision,b.completed,b.schedule_date,b.deadline_date,b.parent_task_id,b.created_at)
             FROM craft_task_blocks b JOIN documents d ON d.space_id=b.space_id AND d.id=b.document_id
             WHERE b.space_id IN (SELECT value FROM json_each(?1))
             AND NOT EXISTS(SELECT 1 FROM task_sync_craft_trash_documents x WHERE x.library_id=b.space_id AND x.document_id=b.document_id)
             LIMIT 20001"
        ).map_err(|e|e.to_string())?;
        let mut rows = stmt.query([libraries]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            self.checkpoint()?;
            let locator = EvidenceLocator::Task {
                library_id: row.get(0).map_err(|e| e.to_string())?,
                source_id: row.get(1).map_err(|e| e.to_string())?,
            };
            let fields: String = row.get(2).map_err(|e| e.to_string())?;
            items.insert(
                json!(locator).to_string(),
                format!("{:x}", Sha256::digest(fields)),
            );
            if items.len() > MAX_ITEMS {
                return Err("本次资料范围超过变化清单容量，请缩小范围".into());
            }
        }
        let mut selected = self.scope.notes.clone();
        selected.extend(self.scope.sources.iter().cloned());
        selected.extend(self.scope.reading_item_keys.iter().map(|item_key| {
            EvidenceLocator::Reading {
                item_key: item_key.clone(),
            }
        }));
        // Whole-library notes/tasks were collected above; their identity must have
        // the same fingerprint even if it was additionally selected as a seed.
        selected.retain(|v| !items.contains_key(&json!(v).to_string()));
        for chunk in selected.chunks(64) {
            let hints = self.change_hints_in_transaction(c, chunk)?;
            for entry in hints.as_array().ok_or("无法比较资料版本")? {
                if entry["available"] == true {
                    items.insert(
                        entry["locator"].to_string(),
                        entry["fingerprint"]
                            .as_str()
                            .ok_or("缺少资料版本")?
                            .to_owned(),
                    );
                }
            }
        }
        Ok(items)
    }

    pub(crate) fn changes(&self, args: &Value) -> Result<Value, String> {
        let schema = Self::changes_tool();
        crate::model_runtime::validate_capability_arguments(args, &schema["inputSchema"])?;
        if let Some(id) = args["libraryId"].as_str() {
            if !self.scope.library_ids.iter().any(|allowed| allowed == id) {
                return Err("这座资料库不在当前授权内".into());
            }
            let reader = Self {
                root: self.root.clone(),
                scope: EvidenceScope::new(vec![id.to_owned()], vec![])?,
                control: self.control.clone(),
            };
            return reader.compare_changes(args);
        }
        self.compare_changes(args)
    }

    fn compare_changes(&self, args: &Value) -> Result<Value, String> {
        let limit = args["limit"].as_u64().unwrap_or(12) as usize;
        let since = args["checkpoint"].as_str();
        let scope_identity = json!([
            self.scope.library_ids,
            self.scope.reading_item_keys,
            self.scope.notes,
            self.scope.sources,
            self.scope.attachment_library_ids
        ]);
        self.in_snapshot(|c, libraries| {
            let exclusions = path_exclusions::PathExclusions::load(c, libraries)?;
            let scope = if exclusions.rules().is_empty() {
                fingerprint(&scope_identity)
            } else {
                fingerprint(&json!([scope_identity, exclusions.rules()]))
            };
            let current = self.inventory_on(c)?;
            let stamp = chrono::Utc::now().timestamp_millis();
            let (mut cache, _guard) = crate::database::open_write_database(&self.root.join("craft-search.sqlite3"))?;
            let tx = cache.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch("CREATE TABLE IF NOT EXISTS axis_change_checkpoints(
                id TEXT PRIMARY KEY,scope TEXT NOT NULL,inventory TEXT NOT NULL,observed_at INTEGER NOT NULL
            )").map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM axis_change_checkpoints WHERE observed_at<?1", [stamp - RETENTION_MS])
                .map_err(|e| e.to_string())?;
            let (next, changes, remaining) = match since {
                Some(since) => {
                    let raw: String = tx.query_row(
                        "SELECT inventory FROM axis_change_checkpoints WHERE id=?1 AND scope=?2",
                        params![since, scope], |r| r.get(0),
                    ).optional().map_err(|e| e.to_string())?.ok_or("变化基线已失效或资料范围已改变，请建立新基线")?;
                    let before = serde_json::from_str(&raw).map_err(|_| "变化基线损坏")?;
                    advance_page(before, &current, limit)?
                }
                None => (current, Vec::new(), 0),
            };
            let raw = serde_json::to_string(&next).map_err(|e| e.to_string())?;
            let id = format!("{:x}", Sha256::digest(format!("{scope}:{raw}")));
            tx.execute("INSERT INTO axis_change_checkpoints(id,scope,inventory,observed_at) VALUES(?1,?2,?3,?4)
                        ON CONFLICT(id) DO UPDATE SET observed_at=excluded.observed_at
                        WHERE observed_at<excluded.observed_at-3600000", params![id,scope,raw,stamp])
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(json!({"checkpoint":id, "baseline":since.is_none(), "observedAt":stamp,
                "changes":changes, "remaining":remaining, "coverage":"authorizedLocalCache",
                "bodyRead":false, "sourceFreshness":"notVerifiedWithRemote",
                "coverageDetails":"已授权的笔记、原生任务和逐条授权资料；Markdown 复选项随其笔记比较。这里显示两次本地观察之间的净变化。"}))
        })
    }
}

fn advance_page(
    mut before: Inventory,
    current: &Inventory,
    limit: usize,
) -> Result<(Inventory, Vec<Value>, usize), String> {
    let keys: std::collections::BTreeSet<_> =
        before.keys().chain(current.keys()).cloned().collect();
    let mut changes = Vec::new();
    let mut remaining = 0;
    for key in keys {
        let new = current.get(&key);
        let old = before.get(&key);
        if old == new {
            continue;
        }
        if changes.len() == limit {
            remaining += 1;
            continue;
        }
        let kind = match (old, new) {
            (None, Some(_)) => "added",
            (_, None) => "missing",
            _ => "changed",
        };
        let locator: EvidenceLocator = serde_json::from_str(&key).map_err(|_| "变化定位损坏")?;
        changes.push(json!({"kind":kind, "locator":locator, "fingerprint":new}));
        if let Some(value) = new {
            before.insert(key, value.clone());
        } else {
            before.remove(&key);
        }
    }
    Ok((before, changes, remaining))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source_evidence::tests::Fixture;

    fn reader(f: &Fixture, libraries: &[&str]) -> EvidenceReader {
        EvidenceReader::new(
            &f.root,
            EvidenceScope::new(libraries.iter().map(|s| s.to_string()).collect(), vec![]).unwrap(),
        )
    }

    #[test]
    fn changes_baseline_pages_retries_scope_and_missing() {
        let f = Fixture::new();
        f.note("notes", "通知", "周六照常开馆");
        let reader = reader(&f, &["notes"]);
        let first = reader.changes(&json!({})).unwrap();
        assert_eq!(first["baseline"], true);
        assert_eq!(first["changes"], json!([]));
        f.note("notes", "通知", "周六闭馆");
        f.note("notes", "新安排", "周六还书");
        f.note("private", "隐私", "另一处安排");
        let request = json!({"checkpoint":first["checkpoint"],"limit":1});
        let page = reader.changes(&request).unwrap();
        assert_eq!(page["remaining"], 1);
        let replay = reader.changes(&request).unwrap();
        assert_eq!(replay["changes"], page["changes"]);
        assert_eq!(replay["checkpoint"], page["checkpoint"]);
        let next = reader
            .changes(&json!({"checkpoint":page["checkpoint"]}))
            .unwrap();
        assert_eq!(next["remaining"], 0);
        assert_ne!(next["changes"][0]["kind"], page["changes"][0]["kind"]);
        let repeat = reader
            .changes(&json!({"checkpoint":next["checkpoint"]}))
            .unwrap();
        assert_eq!(repeat["changes"], json!([]));
        let private = EvidenceReader::new(
            &f.root,
            EvidenceScope::new(vec!["private".into()], vec![]).unwrap(),
        );
        assert!(private.changes(&request).is_err());
        f.c()
            .execute("DELETE FROM documents WHERE id='通知'", [])
            .unwrap();
        let removed = reader
            .changes(&json!({"checkpoint":next["checkpoint"]}))
            .unwrap();
        assert_eq!(removed["changes"][0]["kind"], "missing");
        assert!(removed["changes"][0]["fingerprint"].is_null());
        f.c()
            .execute("UPDATE libraries SET enabled=0 WHERE id='notes'", [])
            .unwrap();
        assert!(reader.changes(&request).is_err());
    }

    #[test]
    fn changes_track_task_completion_without_repeating_sync_timestamps() {
        let f = Fixture::new();
        let reader = reader(&f, &["dida"]);
        let base = reader.changes(&json!({})).unwrap();
        f.c().execute("INSERT INTO dida_tasks(library_id,task_id,project_id,title,raw_json,last_seen_at) VALUES('dida','return','p','到图书馆还书','{}',1)",[]).unwrap();
        let added = reader
            .changes(&json!({"checkpoint":base["checkpoint"]}))
            .unwrap();
        assert_eq!(added["changes"][0]["locator"]["sourceId"], "return");
        f.c()
            .execute("UPDATE dida_tasks SET last_seen_at=2,missing_syncs=1", [])
            .unwrap();
        let request = json!({"checkpoint":added["checkpoint"]});
        assert_eq!(reader.changes(&request).unwrap()["changes"], json!([]));
        f.c().execute("INSERT INTO dida_tasks(library_id,task_id,project_id,title,raw_json,last_seen_at) VALUES('dida','journal','p','memo',?1,1)", [r#"{"kind":"NOTE"}"#]).unwrap();
        assert_eq!(reader.changes(&request).unwrap()["changes"], json!([]));
        f.c().execute("UPDATE dida_tasks SET status=2", []).unwrap();
        assert_eq!(
            reader.changes(&request).unwrap()["changes"][0]["kind"],
            "changed"
        );
    }
}
