use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use std::ops::Range;

// Share the Hub v3/v4 grammar and opt into the standalone v5 extensions here.
#[path = "../../src-tauri/src/preview_block_edit/obsidian.rs"]
mod obsidian;

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    id: usize,
    text: String,
    group: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soft_break_before: Option<bool>,
    // The shared test fixtures also initialize the host's Craft-only fields.
    #[cfg(test)]
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    move_group: Option<()>,
    #[cfg(test)]
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    edit_kind: Option<()>,
    #[cfg(test)]
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    rich: Option<()>,
}

fn row(id: usize, text: &str, group: Option<usize>) -> Block {
    Block {
        id,
        text: text.into(),
        group,
        ..Block::default()
    }
}

fn blocks(body: &str, layout_version: Option<u8>) -> Vec<Block> {
    let mut rows = Vec::new();
    let mut end = 0;
    let mut group = 0;
    let spans = if layout_version == Some(5) {
        obsidian::spans_for_layout(body, 5)
    } else {
        obsidian::spans(body, layout_version == Some(4))
    };
    for span in spans {
        let gap = &body[end..span.start];
        if !gap.trim().is_empty() {
            rows.push(row(end, gap, None));
            group += 1;
        }
        let mut block = row(span.start, &body[span.clone()], Some(group));
        block.soft_break_before = (end != 0 && matches!(gap, "\n" | "\r\n")).then_some(true);
        rows.push(block);
        end = span.end;
    }
    if !body[end..].trim().is_empty() {
        rows.push(row(end, &body[end..], None));
    }
    if rows.is_empty() {
        rows.push(row(body.len(), "", Some(0)));
    }
    rows
}

pub(crate) fn split(content: &str) -> Result<(&str, &str), String> {
    let plain = content.strip_prefix('\u{feff}').unwrap_or(content);
    let bom_len = content.len() - plain.len();
    if !plain.starts_with("---\n") && !plain.starts_with("---\r\n") {
        return Ok(content.split_at(bom_len));
    }
    let mut end = bom_len;
    for (i, line) in plain.split_inclusive('\n').enumerate() {
        end += line.len();
        if i > 0 && matches!(line.trim_end_matches(['\r', '\n']), "---" | "...") {
            return Ok(content.split_at(end));
        }
    }
    Err("frontmatter 缺少结束标记，请在源码模式编辑。".into())
}

fn editable_parts(content: &str) -> Result<(&str, &str), String> {
    if content
        .as_bytes()
        .iter()
        .enumerate()
        .any(|(i, &b)| b == b'\r' && content.as_bytes().get(i + 1) != Some(&b'\n'))
    {
        return Err("此文档含独立 CR 换行，请在源码模式编辑。".into());
    }
    split(content)
}

pub fn parse(content: &str) -> Vec<Block> {
    parse_layout(content, 5)
}

fn check_version(version: u8) -> Result<(), String> {
    match version {
        4 | 5 => Ok(()),
        _ => Err("无法识别此草稿的正文布局版本。".into()),
    }
}

pub fn parse_version(content: &str, version: u8) -> Result<Vec<Block>, String> {
    check_version(version)?;
    Ok(parse_layout(content, version))
}

fn parse_layout(content: &str, version: u8) -> Vec<Block> {
    match editable_parts(content) {
        Ok((_, body)) => blocks(body, Some(version)),
        Err(_) => vec![row(0, content, None)],
    }
}

pub(crate) fn attachment_references(content: &str) -> std::collections::BTreeSet<String> {
    let body = split(content).map(|(_, body)| body).unwrap_or(content);
    let comments = obsidian::comment_ranges(body);
    Parser::new_ext(body, Options::all())
        .into_offset_iter()
        .filter_map(|(event, span)| {
            let Event::Start(Tag::Image { dest_url, .. } | Tag::Link { dest_url, .. }) = event
            else {
                return None;
            };
            let hidden = comments
                .get(comments.partition_point(|r| r.end <= span.start))
                .is_some_and(|r| r.start < span.end);
            (!hidden && crate::editor_attachments::leaf(&dest_url).is_some())
                .then(|| dest_url.into_string())
        })
        .collect()
}

pub(crate) fn page_excerpt(content: &str) -> Option<String> {
    let (_, body) = split(content).ok()?;
    // Remove Obsidian comments before collecting visible paragraph text.
    let mut visible = String::with_capacity(body.len());
    let mut end = 0;
    for span in obsidian::comment_ranges(body) {
        visible.push_str(&body[end..span.start]);
        visible.push(' ');
        end = span.end;
    }
    visible.push_str(&body[end..]);
    let mut paragraph = None;
    for event in Parser::new_ext(&visible, Options::all()) {
        match event {
            Event::Start(Tag::Paragraph) => paragraph = Some(String::new()),
            Event::Text(s) | Event::Code(s) if paragraph.is_some() => {
                paragraph.as_mut()?.push_str(&s);
            }
            Event::SoftBreak | Event::HardBreak if paragraph.is_some() => {
                paragraph.as_mut()?.push(' ')
            }
            Event::End(TagEnd::Paragraph) => {
                let value = paragraph
                    .take()
                    .unwrap_or_default()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if !value.is_empty() {
                    return Some(value.chars().take(180).collect());
                }
            }
            _ => {}
        }
    }
    None
}

pub fn compose(content: &str, rows: &[Block]) -> Result<String, String> {
    compose_version(content, rows, 5)
}

pub fn compose_version(content: &str, rows: &[Block], version: u8) -> Result<String, String> {
    check_version(version)?;
    let (prefix, body) = match editable_parts(content) {
        Ok(parts) => parts,
        Err(_) if matches!(rows, [block] if block.id == 0 && block.group.is_none() && block.text == content) =>
        {
            return Ok(content.into());
        }
        Err(message) => return Err(message),
    };
    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let changed = if version == 4 {
        obsidian::compose(body, rows, eol, true)?
    } else {
        obsidian::compose_for_layout(body, rows, eol, version)?
    };
    Ok(with_prefix(prefix, body, &changed, eol))
}

fn with_prefix(prefix: &str, body: &str, changed: &str, eol: &str) -> String {
    let separator = if body.is_empty()
        && !changed.is_empty()
        && prefix.trim_start_matches('\u{feff}').starts_with("---")
        && !prefix.ends_with('\n')
    {
        eol
    } else {
        ""
    };
    format!("{prefix}{separator}{changed}")
}

/// Hand an unsupported inline edit back to the source editor without rewriting any gaps.
pub fn source_draft(content: &str, rows: &[Block]) -> Result<String, String> {
    source_draft_version(content, rows, 5)
}

pub fn source_draft_version(content: &str, rows: &[Block], version: u8) -> Result<String, String> {
    check_version(version)?;
    let error = match compose_version(content, rows, version) {
        Ok(s) => return Ok(s),
        Err(error) => error,
    };
    let (prefix, body) = editable_parts(content)?;
    let original = blocks(body, Some(version));
    if original.len() != rows.len() {
        return Err(error);
    }
    let mut changed = String::new();
    let mut end = 0;
    for (old, row) in original.into_iter().zip(rows) {
        if old.id != row.id
            || old.group != row.group
            || old.soft_break_before != row.soft_break_before
            || (old.group.is_none() && old.text != row.text)
            || (version == 5 && old.text != row.text && row.text.contains(['\r', '\n'])
                && !obsidian::structured_row(&row.text))
        {
            return Err(error);
        }
        changed.push_str(&body[end..old.id]);
        changed.push_str(&row.text);
        end = old.id + old.text.len();
    }
    changed.push_str(&body[end..]);
    Ok(with_prefix(
        prefix,
        body,
        &changed,
        if content.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        },
    ))
}

#[cfg(test)]
#[path = "../tests/extended_layout/mod.rs"]
mod extended_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_rows_save_and_reopen_through_a_new_document_session() {
        use crate::document::Session;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("笔记.md");
        let original = "\u{feff}---\r\ntitle: 保留\n---\r\n旧文\r\n\r\n<!-- 原文 -->\n";
        std::fs::write(&path, original).unwrap();
        let session = Session::default();
        let before = session.open(&path).unwrap();
        let mut rows = parse(&before.content);
        let added = [
            "---",
            "> [!NOTE]",
            "> ==正文==",
            "[[资料/笔记]]",
            "[[资料/笔记|别名]]",
        ];
        for (i, text) in added.iter().enumerate() {
            let mut added = row(1_000_000_000 + i, text, rows[0].group);
            added.soft_break_before = (i == 2).then_some(true);
            rows.insert(i + 1, added);
        }
        let content = compose(&before.content, &rows).unwrap();
        let written = session.save(&path, &content, &before.version).unwrap();
        let expected = original.replace("旧文", "旧文\r\n\r\n---\r\n\r\n> [!NOTE]\r\n> ==正文==\r\n\r\n[[资料/笔记]]\r\n\r\n[[资料/笔记|别名]]");
        assert_eq!(std::fs::read(&path).unwrap(), expected.as_bytes());
        let after = Session::default().open(&path).unwrap();
        assert_eq!(after.version, written.version);
        let reopened = parse(&after.content);
        for (i, text) in added.iter().enumerate() {
            assert_eq!(reopened[i + 1].text, *text);
            assert_eq!(reopened[i + 1].group, Some(0));
        }
        assert_eq!(compose(&after.content, &reopened).unwrap(), content);
        assert!(session
            .save(&path, &before.content, &before.version)
            .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), expected.as_bytes());
    }

    #[test]
    fn raw_transition_preserves_unrepresentable_inline_edits_and_source_gaps() {
        let source = "正文\r\n\r\n![[asset]]\n\n尾段\n";
        let mut rows = parse(source);
        rows[0].text.push_str("  ");
        assert!(compose(source, &rows).is_err());
        assert_eq!(
            source_draft(source, &rows).unwrap(),
            source.replace("正文", "正文  ")
        );
        rows[1].text = "accidental replacement".into();
        assert!(source_draft(source, &rows).is_err());
    }

    #[test]
    fn preserves_frontmatter_mixed_separators_and_unknown_syntax() {
        let original = "---\r\nfoo: bar\n---\r\nOne\r\n\r\nTwo\n\n```\nsource\r\n```\n";
        let mut rows = parse(original);
        assert_eq!(compose(original, &rows).unwrap(), original);
        rows[0].text = "Changed".into();
        assert_eq!(
            compose(original, &rows).unwrap(),
            original.replace("One", "Changed")
        );
    }

    #[test]
    fn editable_empty_body_after_unterminated_last_line() {
        let source = "---\r\ntitle: hello\r\n---";
        let mut rows = parse(source);
        rows[0].text = "正文".into();
        assert_eq!(compose(source, &rows).unwrap(), format!("{source}\r\n正文"));
    }
}
