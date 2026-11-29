use super::{plain, Block};
use crate::*;
use rusqlite::OptionalExtension;

fn target(
    c: &Connection,
    library: &str,
    document: &str,
    page: &str,
) -> Result<PendingDocumentFetch, String> {
    if !valid_craft_block_id(page) || !valid_craft_block_id(document) {
        return Err("页面身份无效".into());
    }
    c.query_row("SELECT d.title,d.path,d.folder_id,d.modified_at FROM documents d JOIN libraries l ON l.id=d.space_id WHERE l.enabled=1 AND d.provider='craft' AND l.provider='craft' AND d.space_id=? AND d.id=? AND (d.id=? COLLATE NOCASE OR EXISTS(SELECT 1 FROM content_items i WHERE i.space_id=d.space_id AND i.document_id=d.id AND i.page_id=? COLLATE NOCASE AND i.content_type='craft_subpage'))",params![library,document,page,page],|r|Ok(PendingDocumentFetch{request_id:81000,id:document.into(),title:r.get(0)?,path:r.get(1)?,folder_id:r.get(2)?,modified_at:r.get(3)?,unchanged_hash:None})).map_err(|_|"所选 Craft 页面已不可用".into())
}

async fn read(
    client: &reqwest::Client,
    session: &McpSession,
    document: &str,
    page: &str,
) -> Result<Vec<Value>, String> {
    let response = call_craft_read_raw(
        client,
        session,
        &format!(
            "blocks get --id {} --depth -1 --format json",
            craft_cli_quote(document)
        ),
        80000,
    )
    .await?;
    let value = tool_result_json(&response);
    if response["isError"] == true
        || [&response, &value]
            .iter()
            .any(|v| response_claims_more_pages(v) || next_page_cursor_from_value(v).is_some())
    {
        return Err("Craft 页面未完整读取".into());
    }
    let root = value.get("data").unwrap_or(&value);
    let root = match root.as_array() {
        Some(a) if a.len() == 1 => &a[0],
        Some(_) => return Err("页面不唯一".into()),
        None => root,
    };
    if !root["id"]
        .as_str()
        .is_some_and(|v| v.eq_ignore_ascii_case(document))
        || root["type"] != "page"
    {
        return Err("未识别的 Craft 页面".into());
    }
    let mut stack = vec![root];
    let mut found = None;
    while let Some(item) = stack.pop() {
        if item["id"]
            .as_str()
            .is_some_and(|v| v.eq_ignore_ascii_case(page))
        {
            if item["type"] != "page" || found.replace(item).is_some() {
                return Err("无法核对子页面身份".into());
            }
        }
        if let Some(children) = item["content"].as_array() {
            stack.extend(children);
        }
    }
    let children = found.ok_or("在来源文档中找不到此页面")?["content"]
        .as_array()
        .ok_or("未读取到同级块")?
        .clone();
    let mut seen = HashSet::new();
    for row in &children {
        if !row["id"]
            .as_str()
            .is_some_and(|id| valid_craft_block_id(id) && seen.insert(id))
        {
            return Err("块身份重复或缺失".into());
        }
    }
    Ok(children)
}
fn rows(children: &[Value]) -> Vec<Block> {
    let mut group = 0;
    children
        .iter()
        .enumerate()
        .map(|(id, r)| {
            let text = r["markdown"]
                .as_str()
                .or(r["title"].as_str())
                .unwrap_or_else(|| r["type"].as_str().unwrap_or("只读块"));
            let writable = r["type"] == "text"
                && r["markdown"].is_string()
                && matches!(r["textStyle"].as_str(), None | Some("body"))
                && (r["decorations"].is_null()
                    || r["decorations"].as_array().is_some_and(Vec::is_empty))
                && (r["indentationLevel"].is_null() || r["indentationLevel"].as_u64() == Some(0))
                && children.get(id + 1).is_none_or(|next| {
                    next["indentationLevel"].is_null()
                        || next["indentationLevel"].as_u64() == Some(0)
                })
                && r.as_object().is_some_and(|o| {
                    o.keys().all(|k| {
                        matches!(
                            k.as_str(),
                            "id" | "type"
                                | "markdown"
                                | "textStyle"
                                | "content"
                                | "decorations"
                                | "indentationLevel"
                        )
                    })
                })
                && (r["content"].is_null() || r["content"].as_array().is_some_and(Vec::is_empty))
                && craft_plain(text);
            let allowed = if writable {
                Some(group)
            } else {
                group += 1;
                None
            };
            Block {
                id,
                text: text.into(),
                group: allowed,
            }
        })
        .collect()
}
fn craft_plain(s: &str) -> bool {
    plain(s) && super::ranges(s) == [0..s.len()]
}
fn digest(value: &impl serde::Serialize) -> Result<String, String> {
    Ok(obsidian_edit::hash(
        &serde_json::to_vec(value).map_err(|e| e.to_string())?,
    ))
}
#[tauri::command]
pub(crate) async fn load_craft_preview_blocks(
    app: AppHandle,
    state: State<'_, AppState>,
    library_id: String,
    document_id: String,
    page_id: String,
) -> Result<Value, String> {
    let c = open_database(&database_path(&app)?)?;
    target(&c, &library_id, &document_id, &page_id)?;
    let session = session_for_space(&state, &library_id)?;
    let base = read(&reqwest::Client::new(), &session, &document_id, &page_id).await?;
    let version = digest(&base)?;
    Ok(json!({"identity":page_id,"version":version,"rows":rows(&base),"base":base}))
}
#[tauri::command]
pub(crate) async fn commit_craft_preview_blocks(
    app: AppHandle,
    state: State<'_, AppState>,
    library_id: String,
    document_id: String,
    page_id: String,
    version: String,
    base: Vec<Value>,
    rows: Vec<Block>,
) -> Result<(), String> {
    let _guard = state.sync_guard.lock().await;
    let db = database_path(&app)?;
    let c = open_database(&db)?;
    let candidate = target(&c, &library_id, &document_id, &page_id)?;
    if version != digest(&base)? {
        return Err("草稿基线损坏".into());
    }
    let original = self::rows(&base);
    let mut seen = HashSet::new();
    if original.len() != rows.len() {
        return Err("段落数量已变化".into());
    }
    for (slot, r) in original.iter().zip(&rows) {
        let old = original.get(r.id).ok_or("块身份无效")?;
        if !seen.insert(r.id)
            || old.group != r.group
            || slot.group != r.group
            || if r.group.is_none() {
                r.id != slot.id || r.text != old.text
            } else {
                !craft_plain(&r.text)
            }
        {
            return Err("草稿超出可编辑范围".into());
        }
    }
    let session = session_for_space(&state, &library_id)?;
    let client = reqwest::Client::new();
    let mut expected = base.clone();
    let mut operations = Vec::new();
    for (pos, r) in rows.iter().enumerate() {
        let id = base[r.id]["id"].as_str().ok_or("块身份无效")?;
        let index = expected
            .iter()
            .position(|v| v["id"] == id)
            .ok_or("来源块已移除")?;
        if index != pos {
            let anchor = expected[pos]["id"].as_str().ok_or("邻块身份无效")?;
            let cmd = format!(
                "blocks move --id {} --targetSiblingId {} --position before",
                craft_cli_quote(id),
                craft_cli_quote(anchor)
            );
            let before = digest(&expected)?;
            let moved = expected.remove(index);
            expected.insert(pos, moved);
            operations.push((before, cmd, digest(&expected)?));
        }
        if r.group.is_some() && expected[pos]["markdown"] != r.text {
            let cmd = format!(
                "blocks update --json {}",
                craft_cli_quote(&json!({"id":id,"markdown":r.text}).to_string())
            );
            let before = digest(&expected)?;
            expected[pos]["markdown"] = json!(r.text);
            operations.push((before, cmd, digest(&expected)?));
        }
    }
    let proposal = digest(&(&library_id, &document_id, &page_id, &version, &rows))?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS preview_craft_receipts(proposal TEXT,step INTEGER,before_hash TEXT,after_hash TEXT,status TEXT,PRIMARY KEY(proposal,step))").map_err(|e|e.to_string())?;
    for (step, (before, cmd, after)) in operations.iter().enumerate() {
        let status: Option<String> = c
            .query_row(
                "SELECT status FROM preview_craft_receipts WHERE proposal=? AND step=?",
                params![proposal, step],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if status.as_deref() == Some("confirmed") {
            continue;
        }
        target(&c, &library_id, &document_id, &page_id)?;
        let current = digest(&read(&client, &session, &document_id, &page_id).await?)?;
        if status.is_none() && current == *before {
            c.execute(
                "INSERT INTO preview_craft_receipts VALUES(?,?,?,?,'pending')",
                params![proposal, step, before, after],
            )
            .map_err(|e| e.to_string())?;
            let sent = call_craft_tool_raw(
                &client,
                &session,
                "craft_write",
                json!({"command":cmd}),
                82000 + step as u64,
            )
            .await;
            if digest(&read(&client, &session, &document_id, &page_id).await?)? != *after {
                return Err(format!(
                    "第 {} 项写入结果待核对，已保留草稿与回执。{}",
                    step + 1,
                    sent.err().unwrap_or_default()
                ));
            }
        } else if status.is_none() || current != *after {
            return Err(format!(
                "第 {} 项存在冲突或待确认请求，草稿已保留",
                step + 1
            ));
        }
        c.execute(
            "UPDATE preview_craft_receipts SET status='confirmed' WHERE proposal=? AND step=?",
            params![proposal, step],
        )
        .map_err(|e| e.to_string())?;
    }
    if read(&client, &session, &document_id, &page_id).await? != expected {
        return Err("最终回读不一致，草稿已保留".into());
    }
    let result = fetch_craft_document(&client, &session, library_id, candidate, true).await?;
    let doc = match result {
        CraftFetchedDocument::Content(d) | CraftFetchedDocument::AttachmentsOnly(d) => d,
    };
    persist_document_batch(&db, &blob_store_for(&app, &state)?, vec![doc])?;
    flush_index_jobs(&app, &state).await
}
