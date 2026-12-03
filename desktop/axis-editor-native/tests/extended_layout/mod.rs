use super::*;
use crate::document::Session;

fn editable(rows: &[Block]) -> Vec<&str> {
    rows.iter()
        .filter(|row| row.group.is_some())
        .map(|row| row.text.as_str())
        .collect()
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
            editable(&rows).is_empty(),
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
