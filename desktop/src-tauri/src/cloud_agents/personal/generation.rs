use super::{http_error, Profile, ReplySpeed, Result};
use reqwest::{Client, Response};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};
use tokio::time::Instant;

const MAX_JSON: usize = 8 * 1024 * 1024;
const MAX_STREAM: usize = 64 * 1024 * 1024;
const FORMAT: &str = "模型返回了无效的回复格式。";
const INCOMPLETE: &str = "模型回复未完整结束。";
const TOO_LARGE: &str = "模型回复超出大小限制。";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Api {
    DeepSeek,
    Responses,
    Chat,
}

impl Api {
    pub(super) fn select(provider: &str, model: &str) -> Result<Self> {
        match provider {
            "deepseek" => Ok(Self::DeepSeek),
            // Older chat and fine-tuned models retain their original request contract.
            "openai"
                if ["gpt-5", "gpt-6", "o3", "o4-mini"].iter().any(|family| {
                    model
                        .strip_prefix(family)
                        .is_some_and(|tail| tail.is_empty() || tail.starts_with(['.', '-']))
                }) && !model.contains("-chat") =>
            {
                Ok(Self::Responses)
            }
            "openai" => Ok(Self::Chat),
            _ => Err("请选择 DeepSeek 或 OpenAI。".into()),
        }
    }

    pub(super) fn url(self) -> &'static str {
        match self {
            Self::DeepSeek => "https://api.deepseek.com/chat/completions",
            Self::Responses => "https://api.openai.com/v1/responses",
            Self::Chat => "https://api.openai.com/v1/chat/completions",
        }
    }

    pub(super) fn body(self, profile: &Profile, messages: &[Value]) -> Value {
        let mut body = if self == Self::Responses {
            let mut input = messages.to_vec();
            for message in &mut input {
                if let Some(parts) = message["content"].as_array_mut() {
                    for part in parts {
                        if part["type"] == "image_url" {
                            *part =
                                json!({"type":"input_image","image_url":part["image_url"]["url"]});
                        } else {
                            part["type"] = json!("input_text");
                        }
                    }
                }
            }
            json!({"model":profile.model,"input":input,"reasoning":{"summary":"auto"},"stream":true,"store":false})
        } else {
            json!({"model":profile.model,"messages":messages,"stream":self == Self::DeepSeek})
        };
        match (self, profile.speed) {
            (Self::DeepSeek, Some(ReplySpeed::Fast)) => {
                body["thinking"] = json!({"type":"disabled"})
            }
            (Self::Responses | Self::Chat, Some(speed)) => {
                body["service_tier"] = json!(if speed == ReplySpeed::Fast {
                    "fast"
                } else {
                    "default"
                });
            }
            _ => {}
        }
        body
    }
}

#[derive(Default)]
pub(super) struct Output {
    summary: BTreeMap<(u64, u64), String>,
    answer: BTreeMap<(u64, u64), String>,
    commentary: BTreeSet<u64>,
    stopped: bool,
    complete: bool,
}

impl Output {
    pub(super) fn progress(&self, api: Api) -> Value {
        let kind = if api == Api::DeepSeek {
            "thinking"
        } else {
            "summary"
        };
        let entries: BTreeMap<_, _> = self
            .summary
            .iter()
            .map(|(key, text)| (key, (kind, text)))
            .chain(
                self.answer
                    .iter()
                    .filter(|((i, _), _)| self.commentary.contains(i))
                    .map(|(key, text)| (key, ("update", text))),
            )
            .filter(|(_, (_, text))| !text.trim().is_empty())
            .collect();
        json!({"entries":entries.values().map(|(kind,text)|json!({"kind":kind,"text":text})).collect::<Vec<_>>()})
    }
    pub(super) fn answer(&self) -> String {
        self.answer
            .iter()
            .filter(|((i, _), _)| !self.commentary.contains(i))
            .map(|(_, s)| s.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn chat_choice(&mut self, api: Api, choice: &Value, message: &Value) -> Result<bool> {
        let reasoning = (api == Api::DeepSeek)
            .then(|| message["reasoning_content"].as_str())
            .flatten();
        let content = message["content"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| message["refusal"].as_str());
        if let Some(text) = reasoning {
            self.summary.entry((0, 0)).or_default().push_str(text);
        }
        if let Some(text) = content {
            self.answer.entry((0, 0)).or_default().push_str(text);
        }
        match choice["finish_reason"].as_str() {
            Some("stop") => self.stopped = true,
            Some("length") => return Err("回复超过模型长度限制，请缩小问题范围。".into()),
            Some(_) => return Err(INCOMPLETE.into()),
            None => {}
        }
        Ok(reasoning.is_some() || content.is_some())
    }

    fn response_item(&mut self, index: u64, item: &Value) {
        if item["type"] == "message" && item["phase"] == "commentary" {
            self.commentary.insert(index);
        }
        let parts = match item["type"].as_str() {
            Some("reasoning") => item["summary"].as_array(),
            Some("message") if item["role"] == "assistant" => item["content"].as_array(),
            _ => None,
        };
        for (part_index, part) in parts.into_iter().flatten().enumerate() {
            let key = (index, part_index as u64);
            match (item["type"].as_str(), part["type"].as_str()) {
                (Some("reasoning"), Some("summary_text")) => {
                    if let Some(text) = part["text"].as_str() {
                        self.summary.insert(key, text.into());
                    }
                }
                (Some("message"), Some("output_text" | "refusal")) => {
                    if let Some(text) = part["text"].as_str().or_else(|| part["refusal"].as_str()) {
                        self.answer.insert(key, text.into());
                    }
                }
                _ => {}
            }
        }
    }

    fn response(&mut self, response: &Value) -> Result<()> {
        let items = response["output"].as_array().ok_or(FORMAT)?;
        if response["status"] == "completed" {
            // Only the provider's terminal assistant messages are eligible for history.
            self.answer.clear();
            self.commentary.clear();
        }
        for (i, item) in items.iter().enumerate() {
            self.response_item(i as u64, item);
        }
        if response["status"] != "completed" {
            return Err(INCOMPLETE.into());
        }
        self.complete = true;
        Ok(())
    }

    fn event(&mut self, api: Api, data: &str) -> Result<bool> {
        if self.complete {
            return Ok(false);
        }
        if data == "[DONE]" {
            if !self.stopped {
                return Err(INCOMPLETE.into());
            }
            self.complete = true;
            return Ok(false);
        }
        let e: Value = serde_json::from_str(data).map_err(|_| FORMAT)?;
        if !e["error"].is_null() {
            return Err("模型服务中断了本轮回复。".into());
        }
        if api != Api::Responses {
            let choices = e["choices"].as_array().ok_or(FORMAT)?;
            let Some(choice) = choices.iter().find(|c| c["index"] == 0) else {
                return Ok(false);
            };
            return self.chat_choice(api, choice, &choice["delta"]);
        }
        let kind = e["type"].as_str().ok_or(FORMAT)?;
        match kind {
            "response.completed" | "response.incomplete" | "response.failed" => {
                self.response(&e["response"])?
            }
            "error" => return Err("模型服务中断了本轮回复。".into()),
            "response.output_item.added" | "response.output_item.done" => {
                self.response_item(e["output_index"].as_u64().ok_or(FORMAT)?, &e["item"])
            }
            "response.reasoning_summary_part.done" if e["part"]["type"] == "summary_text" => {
                self.summary.insert(
                    (
                        e["output_index"].as_u64().ok_or(FORMAT)?,
                        e["summary_index"].as_u64().ok_or(FORMAT)?,
                    ),
                    e["part"]["text"].as_str().ok_or(FORMAT)?.to_owned(),
                );
            }
            "response.reasoning_summary_text.delta"
            | "response.reasoning_summary_text.done"
            | "response.output_text.delta"
            | "response.output_text.done"
            | "response.refusal.delta"
            | "response.refusal.done" => {
                let summary = kind.starts_with("response.reasoning_summary_text.");
                let key = (
                    e["output_index"].as_u64().ok_or(FORMAT)?,
                    e[if summary {
                        "summary_index"
                    } else {
                        "content_index"
                    }]
                    .as_u64()
                    .ok_or(FORMAT)?,
                );
                let text = if summary {
                    &mut self.summary
                } else {
                    &mut self.answer
                }
                .entry(key)
                .or_default();
                if kind.ends_with(".delta") {
                    text.push_str(e["delta"].as_str().ok_or(FORMAT)?);
                } else {
                    *text = e[if kind == "response.refusal.done" {
                        "refusal"
                    } else {
                        "text"
                    }]
                    .as_str()
                    .ok_or(FORMAT)?
                    .to_owned();
                }
            }
            _ => return Ok(false),
        }
        Ok(true)
    }
}

#[derive(Default)]
struct Events {
    line: Vec<u8>,
    data: String,
}
impl Events {
    fn feed(&mut self, chunk: &[u8], mut event: impl FnMut(&str) -> Result<bool>) -> Result<bool> {
        let mut changed = false;
        for bytes in chunk.split_inclusive(|b| *b == b'\n') {
            if self.line.len() + self.data.len() + bytes.len() > MAX_JSON {
                return Err(TOO_LARGE.into());
            }
            self.line.extend_from_slice(bytes);
            if bytes.last() != Some(&b'\n') {
                continue;
            }
            let line = std::str::from_utf8(&self.line)
                .map_err(|_| FORMAT)?
                .trim_end_matches(['\n', '\r']);
            if line.is_empty() && !self.data.is_empty() {
                changed |= event(self.data.trim_end_matches('\n'))?;
                self.data.clear();
            } else if let Some(data) = line.strip_prefix("data:") {
                self.data.push_str(data.strip_prefix(' ').unwrap_or(data));
                self.data.push('\n');
            }
            self.line.clear();
        }
        Ok(changed)
    }
}

async fn bounded_json(mut response: Response, limit: usize) -> Result<Value> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| INCOMPLETE)? {
        if bytes.len() + chunk.len() > limit {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&bytes).map_err(|_| FORMAT)?)
}

fn summary_rejected(error: &Value) -> bool {
    let error = &error["error"];
    let message = error["message"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let summary = matches!(
        error["param"].as_str(),
        Some("reasoning.summary" | "reasoning[summary]" | "reasoning")
    ) || [
        "reasoning summar",
        "reasoning.summary",
        "reasoning[summary]",
        "reasoning tokens with summaries",
    ]
    .iter()
    .any(|s| message.contains(s));
    summary
        && (matches!(
            error["code"].as_str(),
            Some("unsupported_parameter" | "unsupported_value" | "unknown_parameter")
        ) || [
            "not support",
            "unsupported",
            "doesn't support",
            "only supported",
            "must be verified",
            "not available",
            "not enabled",
            "unrecognized",
            "not allowed",
            "do not have access",
        ]
        .iter()
        .any(|s| message.contains(s)))
}

pub(super) async fn generate(
    api: Api,
    profile: Profile,
    messages: Vec<Value>,
    output: &mut Output,
    active: impl Fn() -> Result<bool> + Send,
    publish: impl FnMut(&Output) -> Result<()> + Send,
) -> Result<()> {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(240))
        .build()?;
    let (api, response) = request(api, active, |api| {
        client
            .post(api.url())
            .bearer_auth(&profile.key)
            .json(&api.body(&profile, &messages))
            .send()
    })
    .await?;
    read_response(response, api, output, publish).await
}

async fn request<F>(
    mut api: Api,
    active: impl Fn() -> Result<bool>,
    mut send: impl FnMut(Api) -> F,
) -> Result<(Api, Response)>
where
    F: std::future::Future<Output = reqwest::Result<Response>>,
{
    loop {
        if !active()? {
            return Err("这次请求已结束。".into());
        }
        let response = send(api)
            .await
            .map_err(|_| "模型 API 连接失败或超时，请检查网络。")?;
        let status = response.status().as_u16();
        if response.status().is_success() {
            return Ok((api, response));
        }
        // Only an explicit rejection before generation permits the original chat request.
        if api == Api::Responses
            && matches!(status, 400 | 403 | 422)
            && bounded_json(response, 32 * 1024)
                .await
                .is_ok_and(|e| summary_rejected(&e))
        {
            api = Api::Chat;
            continue;
        }
        return Err(http_error(status).into());
    }
}

async fn read_response(
    mut response: Response,
    api: Api,
    output: &mut Output,
    mut publish: impl FnMut(&Output) -> Result<()> + Send,
) -> Result<()> {
    if response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"))
    {
        let mut events = Events::default();
        let mut received = 0;
        let mut dirty = false;
        let mut next_write = Instant::now();
        while !output.complete {
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(next_write), if dirty => {
                    publish(output)?;
                    dirty = false;
                    next_write = Instant::now() + Duration::from_millis(200);
                }
                chunk = response.chunk() => {
                    let chunk = chunk.map_err(|_| INCOMPLETE)?.ok_or(INCOMPLETE)?;
                    received += chunk.len();
                    if received > MAX_STREAM { return Err(TOO_LARGE.into()); }
                    dirty |= events.feed(&chunk, |data| output.event(api,data))?;
                }
            }
        }
    } else {
        let body = bounded_json(response, MAX_JSON).await?;
        if api == Api::Responses {
            output.response(&body)?;
        } else {
            let choice = &body["choices"][0];
            output.chat_choice(api, choice, &choice["message"])?;
            if !output.stopped {
                return Err(INCOMPLETE.into());
            }
        }
    }
    if output.answer().trim().is_empty() {
        return Err("模型没有返回文字回复。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
