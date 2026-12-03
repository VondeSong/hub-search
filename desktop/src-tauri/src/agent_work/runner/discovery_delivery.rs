use super::*;

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Outcome {
    Found,
    NoFinding,
    Incomplete,
}

pub(super) const GUIDE: &str = "交付时选择 outcome：found 表示有值得保留的发现，每条填写 text 与支持它的本轮 quoteIds；noFinding 表示查过但没有值得提示的联系；incomplete 表示关键来源未查到、不能读取或调查未完成。后两种用 summary 简短说明原因，findings 填空数组。不要猜测缺少的事实。";

pub(super) fn conversation(source: &Value) -> Value {
    json!({"currentRequest":source["currentRequest"],"messages":source["messages"],
        "earlierMessagesOmitted":source["earlierMessagesOmitted"]})
}

pub(super) fn schema() -> Value {
    let finding = object(json!({
        "text":{"type":"string","minLength":1,"maxLength":6000},
        "quoteIds":{"type":"array","minItems":1,"maxItems":40,
            "items":{"type":"string","minLength":1,"maxLength":180}}
    }));
    let mut revision = finding.clone();
    revision["properties"]["revises"] = json!({"type":"string","minLength":1,"maxLength":100,"description":"仅用于实质更正同一个事件，填写本次调查提供的原发现编号。"});
    revision["required"]
        .as_array_mut()
        .unwrap()
        .push(json!("revises"));
    object(json!({
        "outcome":{"type":"string","enum":["found","noFinding","incomplete"]},
        "summary":{"type":"string","minLength":1,"maxLength":4000,
            "description":"简短回答问题，或说明为何没有发现、为何还不能下结论。"},
        "findings":{"type":"array","maxItems":12,"items":{"anyOf":[finding,revision]}}
    }))
}

/// Resolve quote IDs once against this run. The stored report stays readable by
/// existing Work, citation, and insight-save paths.
pub(super) fn normalize(
    mut turn: Value,
    catalog: &[quotes::Choice],
    checked_sources: bool,
) -> Result<Value, String> {
    if turn["report"].is_null() {
        return Ok(turn);
    }
    let input = turn["report"].take();
    crate::model_runtime::validate_capability_arguments(&input, &schema())?;
    let outcome: Outcome =
        serde_json::from_value(input["outcome"].clone()).map_err(|_| "请选择本轮洞察结果")?;
    let summary = input["summary"].as_str().unwrap_or("").trim();
    let findings = input["findings"].as_array().ok_or("发现清单格式无效")?;
    if summary.is_empty() || (outcome == Outcome::Found) == findings.is_empty() {
        return Err(
            "有发现时请填写有依据的发现；没有发现或未查完时请简述原因，保留空的发现清单。".into(),
        );
    }
    if outcome == Outcome::NoFinding && !checked_sources {
        return Err(
            "本轮还没有读到原文或查明没有命中。请查阅相关资料，或用 incomplete 说明未查完的原因。"
                .into(),
        );
    }
    let findings: Vec<_> = findings
        .iter()
        .map(|finding| {
            let citations: Vec<_> = finding["quoteIds"]
                .as_array()
                .ok_or("发现缺少本轮引用")?
                .iter()
                .map(|id| json!({"quoteId":id}))
                .collect();
            let mut stored = json!({"text":finding["text"],"citations":citations});
            if let Some(target) = finding.get("revises") {
                stored["revises"] = target.clone();
            }
            Ok::<_, String>(stored)
        })
        .collect::<Result<_, _>>()?;
    turn["report"] = json!({
        "status":if outcome == Outcome::Incomplete {"insufficientEvidence"} else {"completed"},
        "discoveryOutcome":outcome,"summary":summary,"findings":findings,"nextSteps":[],"questions":[],
        "limitations":[],"waitCondition":"","prose":{"markdown":summary,"citations":[]}
    });
    quotes::resolve(turn, catalog)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_no_finding_requires_an_actual_lookup_but_incomplete_can_stop_immediately() {
        let turn = |outcome| json!({"report":{"outcome":outcome,"summary":"这次没有找到活动日期。","findings":[]}});
        assert!(normalize(turn("noFinding"), &[], false).is_err());
        for (outcome, checked, status) in [
            ("noFinding", true, "completed"),
            ("incomplete", false, "insufficientEvidence"),
        ] {
            let stored = normalize(turn(outcome), &[], checked).unwrap();
            let report: Report = serde_json::from_value(stored["report"].clone()).unwrap();
            validate(&report, &[]).unwrap();
            assert_eq!(stored["report"]["status"], status);
            assert_eq!(json!(report)["discoveryOutcome"], outcome);
        }
    }

    #[test]
    fn discovery_rejects_unread_quotes_inconsistent_outcomes_and_generic_completion() {
        let finding = json!({"text":"活动已经改期。","quoteIds":["e99:q1"]});
        let turn = |outcome, findings| json!({"report":{"outcome":outcome,"summary":"活动日期","findings":findings}});
        assert!(normalize(turn("found", json!([finding])), &[], true)
            .unwrap_err()
            .contains("本轮已读原文"));
        for rejected in [
            turn("found", json!([])),
            turn("noFinding", json!([finding])),
            turn("incomplete", json!([finding])),
            turn("found", json!([{"text":"改期","quoteIds":[]}])),
            turn(
                "found",
                json!([{"text":"改期","reviewRef":"r1","quoteIds":["e1:q1"]}]),
            ),
            json!({"report":{"outcome":"incomplete","summary":"查阅受阻","findings":[],"completion":null}}),
        ] {
            assert!(normalize(rejected, &[], true).is_err());
        }
    }
}
