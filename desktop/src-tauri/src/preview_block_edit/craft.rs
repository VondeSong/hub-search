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
    let mut move_group = 0;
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
            // Reorder native siblings by ID. Labels, formatted text, dividers and
            // page subtrees travel intact; an indented run stays with its anchor.
            let top_level = |item: &Value| {
                item["indentationLevel"].is_null() || item["indentationLevel"].as_u64() == Some(0)
            };
            let movable = matches!(r["type"].as_str(), Some("text" | "page" | "line"))
                && top_level(r)
                && children.get(id + 1).is_none_or(top_level);
            let movement = if movable {
                Some(move_group)
            } else {
                move_group += 1;
                None
            };
            Block {
                id,
                text: text.into(),
                group: allowed,
                move_group: movement,
            }
        })
        .collect()
}
fn craft_plain(s: &str) -> bool {
    plain(s) && super::ranges(s) == [0..s.len()]
}
fn validate_proposal(original: &[Block], proposal: &[Block]) -> Result<(), String> {
    if original.len() != proposal.len() {
        return Err("基线无效".into());
    }
    let mut used = HashSet::new();
    for (slot, wanted) in original.iter().zip(proposal) {
        let old = original.get(wanted.id).ok_or("段落身份无效")?;
        if !used.insert(wanted.id)
            || old.group != wanted.group
            || (old.id != slot.id
                && (old.move_group.is_none() || old.move_group != slot.move_group))
            || (old.text != wanted.text && (old.group.is_none() || !craft_plain(&wanted.text)))
        {
            return Err("无法应用跨结构修改".into());
        }
    }
    Ok(())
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
    refresh_cache: Option<bool>,
    known_version: Option<String>,
) -> Result<Value, String> {
    let path = database_path(&app)?;
    let candidate = target(&open_database(&path)?, &library_id, &document_id, &page_id)?;
    let mut session = match session_for_space(&state, &library_id) {
        Ok(session) => session,
        Err(_) => {
            refresh_craft_session(&library_id, &state).await?;
            session_for_space(&state, &library_id)?
        }
    };
    let client = reqwest::Client::new();
    let base = match read(&client, &session, &document_id, &page_id).await {
        Err(e) if is_remote_authentication_error(&e) => {
            refresh_craft_session(&library_id, &state).await?;
            session = session_for_space(&state, &library_id)?;
            read(&client, &session, &document_id, &page_id).await?
        }
        other => other?,
    };
    let version = digest(&base)?;
    let mut index_warning = None;
    let mut cache_updated = false;
    if refresh_cache == Some(true) && known_version.as_ref() != Some(&version) {
        let refresh = async {
            let blobs = blob_store_for(&app, &state)?;
            if let CraftFetchedDocument::Content(content) =
                fetch_craft_document(&client, &session, library_id.clone(), candidate, true).await?
            {
                tokio::task::spawn_blocking(move || {
                    persist_document_batch(&path, &blobs, vec![content])
                })
                .await
                .map_err(|e| e.to_string())??;
            } else {
                return Err("未取得完整 Craft 缓存".to_string());
            }
            cache_updated = true;
            super::flush_preview_index(&app, &state, &library_id, &document_id).await
        }
        .await;
        index_warning = refresh.err();
    }
    Ok(
        json!({"identity":page_id,"version":version,"rows":rows(&base),"base":base,"cacheUpdated":cache_updated,"indexWarning":index_warning,"indexFlushed":refresh_cache == Some(true) && index_warning.is_none()}),
    )
}
// Craft exposes no atomic version/parent precondition for block updates or moves.
#[tauri::command]
pub(crate) async fn commit_craft_preview_blocks(
    app: AppHandle,
    state: State<'_, AppState>,
    library_id: String,
    document_id: String,
    page_id: String,
    version: String,
    base: Vec<Value>,
    proposal: Vec<Block>,
) -> Result<(), String> {
    target(
        &open_database(&database_path(&app)?)?,
        &library_id,
        &document_id,
        &page_id,
    )?;
    if digest(&base)? != version {
        return Err("基线无效".into());
    }
    let original = rows(&base);
    validate_proposal(&original, &proposal)?;
    let mut session = match session_for_space(&state, &library_id) {
        Ok(session) => session,
        Err(_) => {
            refresh_craft_session(&library_id, &state).await?;
            session_for_space(&state, &library_id)?
        }
    };
    let client = reqwest::Client::new();
    let mut live = match read(&client, &session, &document_id, &page_id).await {
        Err(e) if is_remote_authentication_error(&e) => {
            refresh_craft_session(&library_id, &state).await?;
            session = session_for_space(&state, &library_id)?;
            read(&client, &session, &document_id, &page_id).await?
        }
        result => result?,
    };
    let mut conflicts = Vec::new();
    for wanted in &proposal {
        let old = &original[wanted.id];
        if wanted.text == old.text {
            continue;
        }
        let id = &base[wanted.id]["id"];
        let Some(i) = live.iter().position(|r| &r["id"] == id) else {
            conflicts.push(id);
            continue;
        };
        let current = &rows(&live)[i];
        if current.group.is_none() {
            conflicts.push(id);
            continue;
        }
        if current.text == wanted.text {
            continue;
        }
        if current.text != old.text {
            conflicts.push(id);
            continue;
        }
        let command = format!(
            "blocks update --json {}",
            craft_cli_quote(&json!({"id":id,"markdown":wanted.text}).to_string())
        );
        let result = call_craft_tool_raw(
            &client,
            &session,
            "craft_write",
            json!({"command":command}),
            81100,
        )
        .await;
        live = read(&client, &session, &document_id, &page_id).await?;
        if !live
            .iter()
            .any(|r| &r["id"] == id && r["markdown"].as_str() == Some(wanted.text.as_str()))
        {
            result?;
            return Err("写入未获来源确认，等待重新核对".into());
        }
    }
    let ids = |items: &[Value]| {
        items
            .iter()
            .map(|r| r["id"].as_str().unwrap_or_default().to_owned())
            .collect::<Vec<_>>()
    };
    let initial = ids(&base);
    let desired: Vec<_> = proposal.iter().map(|b| initial[b.id].clone()).collect();
    if desired != initial && desired != ids(&live) {
        let mut expected = initial;
        for (i, id) in desired.iter().enumerate() {
            if expected[i] == *id {
                continue;
            }
            live = read(&client, &session, &document_id, &page_id).await?;
            let Some(from) = expected.iter().position(|v| v == id) else {
                return Err("冲突：移动目标已变化".into());
            };
            let checked = rows(&live);
            if ids(&live) != expected
                || checked[i].move_group.is_none()
                || checked[i].move_group != checked[from].move_group
            {
                return Err("冲突：来源顺序或同父锚点已变化".into());
            }
            let command = format!(
                "blocks move --id {} --targetSiblingId {} --position before",
                craft_cli_quote(id),
                craft_cli_quote(&expected[i])
            );
            let result = call_craft_tool_raw(
                &client,
                &session,
                "craft_write",
                json!({"command":command}),
                81200,
            )
            .await;
            expected.remove(from);
            expected.insert(i, id.clone());
            live = read(&client, &session, &document_id, &page_id).await?;
            if ids(&live) != expected {
                result?;
                return Err("冲突：移动结果与预期不同".into());
            }
        }
    }
    if conflicts.is_empty() {
        Ok(())
    } else {
        Err(format!("冲突：来源段落已变化 {}", json!(conflicts)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_siblings_move_without_rewriting_structured_content() {
        let children = vec![
            json!({"type":"text","textStyle":"h1","markdown":"# <highlight>标题</highlight>"}),
            json!({"type":"page","title":"子页","content":[{"type":"text","markdown":"正文"}]}),
            json!({"type":"line","markdown":"***"}),
            json!({"type":"text","markdown":"[文档](block://id)"}),
            json!({"type":"text","markdown":"普通段"}),
            json!({"type":"text","markdown":"缩进父段"}),
            json!({"type":"text","markdown":"嵌套段","indentationLevel":1}),
            json!({"type":"attachment"}),
            json!({"type":"text","markdown":"尾段"}),
        ];
        let original = rows(&children);
        let mut proposal = rows(&children);
        proposal[0..5].rotate_left(1);
        assert!(validate_proposal(&original, &proposal).is_ok());
        let saved = proposal[0].text.clone();
        proposal[0].text = "篡改子页标题".into();
        assert!(validate_proposal(&original, &proposal).is_err());
        proposal[0].text = saved;
        for boundary in 5..9 {
            proposal.swap(0, boundary);
            proposal[0].move_group = Some(0);
            assert!(validate_proposal(&original, &proposal).is_err());
            proposal.swap(0, boundary);
        }
    }

    #[test]
    #[ignore = "requires a selected daily Craft library; source reads only"]
    fn live_root_and_subpage_blocks() {
        let database = std::env::var("HUB_PREVIEW_READONLY_DB").expect("daily database");
        let library = std::env::var("HUB_PREVIEW_CRAFT_LIBRARY").expect("selected Craft library");
        let c = Connection::open_with_flags(database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        let (document,page):(String,String)=c.query_row(
            "SELECT i.document_id,i.page_id FROM content_items i JOIN documents d ON d.space_id=i.space_id AND d.id=i.document_id WHERE i.space_id=? AND i.content_type='craft_subpage' AND i.page_id IS NOT NULL AND length(d.markdown)>0 ORDER BY length(d.markdown),i.document_id,i.page_id LIMIT 1",
            [&library],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        target(&c, &library, &document, &page).unwrap();
        tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(35))
                .build()
                .unwrap();
            let mut credential = load_credential(&library).expect("existing Craft connection");
            let token = restore_credential_access_token(&client, &library, &mut credential)
                .await
                .expect("renew existing connection");
            let auth = initialize_authenticated_connection(&client, &credential.mcp_url, token)
                .await
                .expect("connect to Craft");
            assert_eq!(auth.session.space_id, library);
            for id in [&document, &page] {
                let blocks = read(&client, &auth.session, &document, id)
                    .await
                    .expect("read native Craft blocks");
                println!(
                    "{} native children, {} editable",
                    blocks.len(),
                    rows(&blocks).iter().filter(|r| r.group.is_some()).count()
                );
            }
        });
    }
}
