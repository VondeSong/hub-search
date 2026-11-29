use super::{plain, Block};
use crate::*;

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
// Craft exposes no atomic version/parent precondition for block updates or moves.
#[tauri::command]
pub(crate) async fn commit_craft_preview_blocks() -> Result<(), String> {
    Err("请打开 Craft 原文核对并应用本地草稿".into())
}
