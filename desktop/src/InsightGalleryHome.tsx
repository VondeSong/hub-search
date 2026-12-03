import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEventHandler, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { userProfileStorage } from "./UserProfileStorage";
import { categories, lenses, type GalleryCategory, type InsightGalleryLens } from "./InsightGalleryHome.catalog";
import "./InsightGalleryHome.css";

export type { InsightGalleryLens } from "./InsightGalleryHome.catalog";
export type InsightGalleryFinding = { id: string; title: string; summary?: string };

type Props = {
  findings: readonly InsightGalleryFinding[];
  onAsk: (question: string) => void | boolean | Promise<void | boolean>;
  onFinding: (id: string) => void;
  onLens: (lens: InsightGalleryLens) => void;
  disabled?: boolean;
  loading?: boolean;
  assistantError?: string;
  findingsError?: string;
  onRetryFindings?: () => void;
  onResume?: () => void;
  headerActions?: ReactNode;
  onTitleMouseDown?: MouseEventHandler<HTMLDivElement>;
};

const draftKey = "hub.insights.gallery.draft";

export function InsightGalleryHome({
  findings, onAsk, onFinding, onLens, disabled, loading, assistantError, findingsError,
  onRetryFindings, onResume, headerActions, onTitleMouseDown,
}: Props) {
  const id = useId();
  const [draft, setDraft] = useState(() => {
    try { return userProfileStorage.getItem(draftKey) ?? ""; } catch { return ""; }
  });
  const [category, setCategory] = useState<GalleryCategory>("featured");
  const [explainedId, setExplainedId] = useState<string | null>(null);
  const [sendError, setSendError] = useState("");
  const [sending, setSending] = useState(false);
  const draftRevision = useRef(0);
  const pending = useRef(false);

  function changeDraft(text: string) {
    draftRevision.current += 1;
    setDraft(text);
    setSendError("");
    try {
      if (text) userProfileStorage.setItem(draftKey, text);
      else userProfileStorage.removeItem(draftKey);
    } catch { /* The draft remains available in this window's component state. */ }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    const submittedRevision = draftRevision.current;
    if (!question || disabled || pending.current) return;
    pending.current = true;
    setSending(true);
    try {
      const accepted = await onAsk(question);
      if (accepted !== false && submittedRevision === draftRevision.current) {
        // Another mounted home may already be editing a different draft.
        try {
          if (userProfileStorage.getItem(draftKey) === draft) userProfileStorage.removeItem(draftKey);
        } catch { /* An in-memory draft can still be cleared on successful send. */ }
        setDraft("");
        setSendError("");
      }
    } catch {
      setSendError("没能打开助手，可以再试一次。");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  function selectCategory(next: GalleryCategory) {
    setCategory(next);
    setExplainedId(null);
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = categories.length;
    const next = {
      ArrowRight: (index + 1) % count,
      ArrowLeft: (index + count - 1) % count,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const nextCategory = categories[next].id;
    selectCategory(nextCategory);
    document.getElementById(`${id}-tab-${nextCategory}`)?.focus();
  }

  const cards = lenses.filter(lens => category === "featured" ? lens.featured : lens.category === category);
  return <section className="insight-gallery-home" aria-labelledby={`${id}-title`}>
    <div className="gallery-heading" onMouseDown={onTitleMouseDown}>
      <span className="gallery-mark" aria-hidden="true">A</span>
      <h1 id={`${id}-title`}>Axis 洞察</h1>
      {headerActions && <div className="gallery-header-actions">{headerActions}</div>}
    </div>

    <form className="gallery-composer" onSubmit={submit}>
      <textarea rows={1} aria-label="给 Axis 助手发消息" placeholder="接着聊，或者问点别的…"
        value={draft} onChange={event => changeDraft(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}/>
      <button type="submit" className="gallery-send" disabled={disabled || sending || !draft.trim()}>发送</button>
    </form>
    {disabled && <p className="gallery-message" role="status">正在打开对话…</p>}
    {(assistantError || sendError) && <p className="gallery-message" role="alert">{assistantError || sendError}</p>}
    {onResume && <button type="button" className="gallery-resume" disabled={disabled} onClick={onResume}>继续这段对话</button>}

    <section className="gallery-findings" aria-labelledby={`${id}-recent`} aria-busy={loading}>
      <h2 id={`${id}-recent`}>最近的发现</h2>
      {findingsError && <div className="gallery-findings-error">
        <p className="gallery-message" role="alert">{findingsError}</p>
        {onRetryFindings && <button type="button" className="gallery-retry" onClick={onRetryFindings} disabled={loading}>再试一次</button>}
      </div>}
      {findings.length > 0
        ? <div className="gallery-capsules">{findings.map(finding =>
            <button type="button" className="gallery-capsule" key={finding.id} disabled={disabled}
              title={[finding.title, finding.summary].filter(Boolean).join("\n")} onClick={() => onFinding(finding.id)}>
              <span className="gallery-dot" aria-hidden="true"/>
              <span className="gallery-capsule-title">{finding.title}</span>
              {finding.summary && finding.summary !== finding.title && <small>{finding.summary}</small>}
            </button>)}</div>
        : !findingsError && <p className="gallery-message" role="status">{loading ? "正在读取最近的发现…" : "这里还没有新的发现。"}</p>}
    </section>

    <section className="gallery-lenses" aria-labelledby={`${id}-lenses`}>
      <h2 id={`${id}-lenses`}>AI 洞察视角</h2>
      <div className="gallery-tabs" role="tablist" aria-label="洞察视角分类">
        {categories.map((item, index) =>
          <button type="button" key={item.id} id={`${id}-tab-${item.id}`} role="tab" className="gallery-tab"
            aria-selected={item.id === category} aria-controls={`${id}-panel`} tabIndex={item.id === category ? 0 : -1}
            onKeyDown={event => navigateTabs(event, index)} onClick={() => selectCategory(item.id)}>{item.name}</button>)}
      </div>
      <div className="gallery-grid" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${category}`}>
        {cards.map(lens => {
          const Icon = lens.icon;
          const expanded = explainedId === lens.id;
          const moreId = `${id}-details-${lens.id}`;
          return <article key={lens.id} className={`gallery-card gallery-${lens.category}`}>
            <button type="button" className="gallery-card-open" disabled={disabled} onClick={() => onLens(lens)}>
              <Icon size={21} strokeWidth={1.8} className="gallery-lens-icon" aria-hidden="true"/>
              <strong>{lens.name}</strong>
              <span>{lens.description}</span>
            </button>
            <button type="button" className="gallery-card-more" aria-label={`了解「${lens.name}」`}
              title="看看会怎么问" aria-expanded={expanded} aria-controls={expanded ? moreId : undefined}
              onClick={() => setExplainedId(expanded ? null : lens.id)}
              onKeyDown={event => { if (event.key === "Escape") setExplainedId(null); }}>
              <Ellipsis size={16} aria-hidden="true"/>
            </button>
            {expanded && <p id={moreId} className="gallery-lens-preview"><b>开场问题</b>{lens.prompt}</p>}
          </article>;
        })}
      </div>
    </section>
  </section>;
}
