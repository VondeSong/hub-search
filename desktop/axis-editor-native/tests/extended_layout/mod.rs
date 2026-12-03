use super::*;
use crate::document::Session;

fn editable(rows: &[Block]) -> Vec<&str> {
    rows.iter()
        .filter(|row| row.group.is_some())
        .map(|row| row.text.as_str())
        .collect()
}

#[test]
fn standalone_web_links_keep_exact_markdown_in_new_and_restored_drafts() {
    for source in [
        "https://platform.openai.com/home",
        "https://example.org/search?q=a%20b&item[]=2#part",
        "<https://example.org/path_(name)>",
        "[手册](https://example.org/path_(name))",
        r"[手册\[新版\]](<https://example.org/path_(name)>)",
        r#"[文档](https://example.org "提示")"#,
    ] {
        let file = format!("\u{feff}之前\r\n\r\n{source}\n\n之后\r\n");
        assert_eq!(editable(&parse(&file)), ["之前", source, "之后"]);
        let mut rows = parse("");
        rows[0].text = source.into();
        assert_eq!(compose("", &rows).unwrap(), source);
        assert_eq!(compose(&file, &parse(&file)).unwrap(), file);
    }
    let file = "正文\n\n<https://example.org>\n";
    let rows = [
        row(0, "更新", Some(0)),
        row("正文".len(), "\n\n<https://example.org>\n", None),
        row(file.len(), "", Some(1)),
    ];
    assert_eq!(compose(file, &rows).unwrap(), file.replace("正文", "更新"));
    assert!(editable(&parse("~~~\nhttps://example.org\n~~~"))
        .iter()
        .all(|s| *s != "https://example.org"));
}

#[test]
fn standalone_v5_exposes_whole_structures_and_exact_inline_marks() {
    let table = "| A |  | C |\r\n| :--- | ---: | :---: |\n|  | x |  |";
    let code = "```c++\n\r\nif (a < b) {\r\n\t// %%literal%%\n}\r\n```";
    let parts = [
        "# 1",
        "## 2",
        "### 3",
        "#### 4",
        "##### ~~5~~",
        "###### `6`",
        "~~删除~~ 和 `std::max(a, b)` 还有 `x == y`",
        table,
        code,
        "|  |\r\n| --- |",
        "```\n```",
    ];
    let content = parts.join("\r\n\r\n");
    let rows = parse(&content);
    assert_eq!(editable(&rows), parts);
    for row in &rows {
        assert_eq!(row.group, Some(0));
        assert_eq!(&content[row.id..row.id + row.text.len()], row.text);
    }
    assert_eq!(compose(&content, &rows).unwrap(), content);
    let old = parse_version(&content, 4).unwrap();
    assert_eq!(editable(&old), &parts[..3]);
    assert_eq!(compose_version(&content, &old, 4).unwrap(), content);
}

#[test]
fn unsupported_structures_and_overlapping_marks_remain_protected() {
    for source in [
        "| a | b |\n| --- | --- |\n| only one |",
        "| a |\n| :-- |",
        "| a |\n| --- |\n| x\\|y |",
        "| a |\n| --- |\n| <i>html</i> |",
        "| a |\n| --- |\n| %%hidden%% |",
        "a | b\n--- | ---",
        "| a |\n| --- |\ntext without pipes",
        "````\nx\n````",
        "~~~js\nx\n~~~",
        " ```js\nx\n```",
        "```rust extra\nx\n```",
        "```js\nx",
        "```js\nx\n ```",
        "```js\nx\n``` ",
        "> ```js\n> x\n> ```",
        "> | a |\n> | --- |",
        "%%\n\n| a |\n| --- |\n\n%%",
        "%%\n\n```\nx\n```\n\n%%",
        "#### title {#private}",
        "~~**nested**~~",
        "**~~nested~~**",
        "~~==nested==~~",
        "~~`nested`~~",
        "[~~nested~~](https://x.test)",
        "``two ticks``",
        "`across\nlines`",
        "~~across\nlines~~",
        "<b>raw</b>",
        "![[private]]",
    ] {
        let rows = parse(source);
        assert!(
            rows.iter()
                .filter(|r| r.group.is_some())
                .all(|r| r.text.is_empty() && r.id == source.len()),
            "unexpected editable row in {source:?}: {rows:?}"
        );
        assert_eq!(compose(source, &rows).unwrap(), source);
        assert!(
            compose("ok", &[row(0, source, Some(0))]).is_err(),
            "{source:?}"
        );
    }
}

#[test]
fn adding_prose_after_a_closed_protected_tail_preserves_its_bytes() {
    for (source, separator) in [
        ("\u{feff}正文\r\n\r\n<!--保护-->", "\r\n\r\n"),
        ("![[保留]]\n", "\n"),
        ("\u{feff}---\nf: y\n---\n<!-- 保留 -->\n\n", ""),
        ("~~~\nx\n~~~", "\n\n"),
    ] {
        let mut rows = parse(source);
        let eof = rows.last().unwrap();
        assert!(eof.text.is_empty() && eof.group.is_some(), "{source:?}");
        assert_eq!(compose(source, &rows).unwrap(), source);
        let old_draft = &rows[..rows.len() - 1];
        assert_eq!(compose(source, old_draft).unwrap(), source);
        assert_eq!(source_draft(source, old_draft).unwrap(), source);
        rows.last_mut().unwrap().text.push_str("下一段");
        let saved = format!("{source}{separator}下一段");
        assert_eq!(compose(source, &rows).unwrap(), saved);
        assert_eq!(source_draft(source, &rows).unwrap(), saved);
        assert_eq!(parse(&saved).last().unwrap().text, "下一段");
    }
}

#[test]
fn an_unclosed_construct_does_not_expose_an_insertion_point_inside_it() {
    for source in ["~~~\nopen", "x\n\n<!-- open", "%%\nhidden", "---\nx: y"] {
        let rows = parse(source);
        assert!(rows.last().unwrap().group.is_none(), "{source:?}: {rows:?}");
    }
}

#[test]
fn a_multi_line_payload_cannot_absorb_or_split_a_row_or_hide_a_bare_cr() {
    for text in [
        "one\ntwo",
        "```\na\n```\n```\nb\n```",
        "```\na\n   ````\t\nb\n```",
        "```\nabc\rdef\n```",
        "| A |\n|---|\n",
        "| A |\n|---|\n\n| B |\n|---|",
    ] {
        assert!(compose("ok", &[row(0, text, Some(0))]).is_err(), "{text:?}");
    }
    let source = "| A |\n|---|\n\n%%keep%%\n\n```\nx\n```";
    let mut rows = parse(source);
    rows.swap(0, 2);
    assert!(compose(source, &rows).is_err());
    assert!(source_draft(source, &rows).is_err());
    let mut rows = parse(source);
    rows[1].text = "%%altered%%".into();
    assert!(compose(source, &rows).is_err());
    assert!(source_draft(source, &rows).is_err());
}

#[test]
fn v4_draft_uses_original_row_identities_and_explicit_grammar() {
    let content = "old\r\n\r\n| H |\n| --- |\r\n\r\n#### heading\n\nsibling\r\n";
    let mut rows = parse_version(content, 4).unwrap();
    rows[0].text = "草稿".into();
    rows.push(row(1_000_000_000, "new row", Some(1)));
    let wire = serde_json::to_string(&rows).unwrap();
    let restored: Vec<Block> = serde_json::from_str(&wire).unwrap();
    let expected = content
        .replace("old", "草稿")
        .replace("sibling", "sibling\r\n\r\nnew row");
    assert_eq!(compose_version(content, &restored, 4).unwrap(), expected);
    assert_eq!(
        source_draft_version(content, &restored, 4).unwrap(),
        expected
    );
    assert!(compose_version(content, &restored, 5).is_err());
    assert!(source_draft_version(content, &restored, 5).is_err());
    assert!(parse_version(content, 99).is_err());
    assert!(compose_version(content, &restored, 99).is_err());
    assert!(source_draft_version(content, &restored, 99).is_err());
    let mut edited = parse_version(content, 4).unwrap();
    edited[0].text.push_str("  ");
    assert!(compose_version(content, &edited, 4).is_err());
    assert_eq!(
        source_draft_version(content, &edited, 4).unwrap(),
        content.replace("old", "old  ")
    );
    edited[1].text.push('x');
    assert!(source_draft_version(content, &edited, 4).is_err());
}

#[test]
fn structured_edits_save_reopen_and_undo_exact_file_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("扩展格式.md");
    let table = "| 左 | 中 | 右 |\r\n| :--- | :---: | ---: |\n| 原格 |  | 值 |";
    let code = "```rs\r\nlet a = 1;\n\r\n// 尾行\r\n```";
    let original = format!("\u{feff}---\r\ntitle: 保留\n---\r\n#### 开头\r\n\r\n{table}\n\n{code}\r\n\r\n%% 保护 %%\n\n原段\n");
    std::fs::write(&path, original.as_bytes()).unwrap();
    let first = Session::default();
    let doc = first.open(&path).unwrap();
    let mut rows = parse(&doc.content);
    assert_eq!(editable(&rows), ["#### 开头", table, code, "原段"]);
    rows[0].text = "###### ~~开头~~".into();
    rows[1].text = table.replace("原格", "新格");
    rows[2].text = code.replace("let a = 1;", "let a = 2;");
    rows.last_mut().unwrap().text = "`新段`".into();
    let expected = original
        .replace("#### 开头", "###### ~~开头~~")
        .replace("原格", "新格")
        .replace("let a = 1;", "let a = 2;")
        .replace("原段", "`新段`");
    let changed = compose(&doc.content, &rows).unwrap();
    let saved = first.save(&path, &changed, &doc.version).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), expected.as_bytes());
    assert!(first.save(&path, &doc.content, &doc.version).is_err());
    let second = Session::default();
    let reopened = second.open(&path).unwrap();
    assert_eq!(reopened.version, saved.version);
    let mut reverse = parse(&reopened.content);
    assert_eq!(editable(&reverse), editable(&rows));
    assert_eq!(compose(&reopened.content, &reverse).unwrap(), changed);
    reverse[0].text = "#### 开头".into();
    reverse[1].text = table.into();
    reverse[2].text = code.into();
    reverse.last_mut().unwrap().text = "原段".into();
    let undo = compose(&reopened.content, &reverse).unwrap();
    second.save(&path, &undo, &reopened.version).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), original.as_bytes());
    assert_eq!(Session::default().open(&path).unwrap().version, doc.version);
}

#[test]
fn pasted_columns_keep_literal_tabs_with_inserted_blocks_in_all_modes() {
    let original = "\u{feff}---\r\nkey: value\n---\r\n父页\n\n%% 只读 %%\r\n\r\n尾段\r\n";
    let mut rows = parse(original);
    let group = rows[0].group;
    let image = format!("![截图.png](axis-attachments/{}.png)", "7".repeat(64));
    let page = "[[./axis-pages/00000000-0000-4000-8000-000000000001.md]]";
    let table = "| 甲 | 乙 |\r\n| --- | --- |\n| 一 | 二 |";
    let inserted = [
        page,
        "项目\t尺寸\t说明",
        image.as_str(),
        "条件\t保留原值",
        table,
    ];
    rows.splice(
        1..1,
        inserted
            .iter()
            .enumerate()
            .map(|(i, s)| row(1_000_000_000 + i, s, group)),
    );
    let saved = compose(original, &rows).unwrap();
    assert_eq!(source_draft(original, &rows).unwrap(), saved);
    assert!(saved.starts_with("\u{feff}---\r\nkey: value\n---\r\n父页"));
    assert!(saved.ends_with("\n\n%% 只读 %%\r\n\r\n尾段\r\n"));
    assert_eq!(
        editable(&parse(&saved)),
        [
            "父页",
            page,
            inserted[1],
            &image,
            inserted[3],
            table,
            "尾段"
        ]
    );
    assert_eq!(compose(&saved, &parse(&saved)).unwrap(), saved);
    assert!(editable(&parse_version("甲\t乙", 4).unwrap()).is_empty());
    for invalid in ["\t缩进代码", "结尾\t", "甲\u{000b}乙", "甲\0乙"] {
        assert!(
            compose("", &[row(0, invalid, Some(0))]).is_err(),
            "{invalid:?}"
        );
    }
}

#[test]
fn restored_v5_protected_tab_slot_keeps_its_group_next_to_new_tabbed_prose() {
    let original = "前文\r\n\n列\t值\r\n\r\n后文\n";
    // Captured wire layout from the previous grammar, with byte offsets relative to the body.
    let mut rows = vec![
        row(0, "前文", Some(0)),
        row("前文".len(), "\r\n\n列\t值\r\n\r\n", None),
        row(original.find("后文").unwrap(), "后文", Some(1)),
    ];
    assert_eq!(editable(&parse(original)), ["前文", "列\t值", "后文"]);
    rows[0].text = "新前文".into();
    rows.push(row(1_000_000_000, "新列\t新值", Some(1)));
    let expected = original
        .replace("前文", "新前文")
        .replace("后文", "后文\n\n新列\t新值");
    assert_eq!(compose(original, &rows).unwrap(), expected);
    assert_eq!(source_draft(original, &rows).unwrap(), expected);
    rows.swap(0, 2);
    assert!(source_draft(original, &rows).is_err());
    rows.swap(0, 2);
    rows[1].text = rows[1].text.replace('\t', " ");
    assert!(compose(original, &rows).is_err());
    assert!(source_draft(original, &rows).is_err());
}

#[test]
fn source_handoff_keeps_inserted_rows_and_unknown_bytes_while_typing_unfinished_markdown() {
    let original = "\u{feff}---\r\ntitle: exact\n---\r\n之前\r\n\n%% 保留 %%\r\n\n之后\n";
    let mut rows = parse(original);
    rows.insert(1, row(1_000_000_000, "末尾两个空格  ", Some(0)));
    assert!(compose(original, &rows).is_err());
    let expected = original.replace("之前", "之前\r\n\r\n末尾两个空格  ");
    assert_eq!(source_draft(original, &rows).unwrap(), expected);
    rows[1].text = "未完成\n拆成多行".into();
    assert!(source_draft(original, &rows).is_err());
    rows[1].text = "末尾两个空格  ".into();
    rows.swap(1, 2);
    assert!(source_draft(original, &rows).is_err());
}
