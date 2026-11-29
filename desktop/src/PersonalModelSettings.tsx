import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent } from "react";

export type PersonalProvider = "deepseek" | "openai";
export type PersonalConnection = { endpoint: string; binding: string; provider: PersonalProvider; model: string };
export const personalCall = <T,>(op: string, fields: Record<string, unknown> = {}) =>
  invoke<T>("cloud_agents", { action: { op: "personal", request: { ...fields, op } } });
export const providerLabel = (value?: string) => value === "openai" ? "OpenAI" : "DeepSeek";
const defaults = { deepseek: "deepseek-flash", openai: "gpt-5.4-mini" };

export function PersonalModelSettings({ connection, onSaved, onLegacy, onCancel }: {
  connection?: PersonalConnection | null;
  onSaved: (connection: PersonalConnection) => void;
  onLegacy?: () => void;
  onCancel: () => void;
}) {
  const [provider, setProvider] = useState<PersonalProvider>(connection?.provider ?? "deepseek");
  const [model, setModel] = useState(connection?.model ?? defaults.deepseek);
  const [profiles, setProfiles] = useState<Partial<Record<PersonalProvider, string>>>({});
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void personalCall<typeof profiles>("profiles").then(value => { if (live) setProfiles(value); })
      .catch(() => { if (live) setError("无法读取已保存的模型配置。"); });
    return () => { live = false; };
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try {
      const value = await personalCall<PersonalConnection>("connect", { provider, model: model.trim(), key });
      setKey(""); window.dispatchEvent(new Event("hub:personal-model-changed"));
      onSaved(value);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <form className="cloud-agents-connect personal-model-form" onSubmit={save}>
    <h2>个人模型 API</h2>
    <label>提供商<select disabled={busy} value={provider} onChange={e => {
      const next = e.target.value as PersonalProvider;
      setProvider(next); setModel(profiles[next] ?? defaults[next]); setKey(""); setError("");
    }}><option value="deepseek">DeepSeek</option><option value="openai">OpenAI</option></select></label>
    <label>模型 ID<input value={model} disabled={busy} required maxLength={160} autoCapitalize="none" spellCheck={false} onChange={e => setModel(e.target.value)} /></label>
    <label>API Key<input type="password" disabled={busy} value={key} required={!profiles[provider]} onChange={e => setKey(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={profiles[provider] ? "已保存，留空沿用" : "输入此提供商的 API Key"} /></label>
    <small>发送时，手机会将当前对话和所附材料直接交给 {providerLabel(provider)}。会话按提供商保存在本机。</small>
    {error && <p role="alert">{error}</p>}
    <button className="cloud-agents-primary" disabled={busy}>{busy ? "正在保存…" : "保存模型配置"}</button>
    <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    {onLegacy && <button type="button" disabled={busy} onClick={onLegacy}>查看旧网关会话与草稿</button>}
  </form>;
}
