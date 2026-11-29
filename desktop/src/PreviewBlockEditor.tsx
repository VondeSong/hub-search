import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import "./PreviewBlockEditor.css";
import { userProfileStorage } from "./UserProfileStorage";
import {
  editKey,
  queueEdit,
  pendingDraft,
  pendingMessage,
  flushDocument,
  readSource,
  resolveFromSource,
  refreshPausedCraft,
  reviewNoteRecovery,
  noteNeedsReview,
  applyNoteRecovery,
  type Draft,
  type Row,
} from "./PreviewEditSync";
const schema = [
  Document.extend({ content: "paragraph" }),
  Paragraph.extend({
    addAttributes() {
      return { sourceBlockId: { default: null, rendered: false } };
    },
  }),
  Text,
];

function ParagraphInput({
  row,
  sourceBlockId,
  change,
  finish,
  report,
}: {
  row: Row;
  sourceBlockId: string;
  change: (text: string) => void;
  finish: () => void;
  report: (message: string) => void;
}) {
  const editor = useEditor({
    extensions: schema,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { sourceBlockId },
          content: row.text ? [{ type: "text", text: row.text }] : [],
        },
      ],
    },
    autofocus: "end",
    editorProps: {
      handlePaste: (_view, event, slice) => {
        const data = event.clipboardData;
        const html = data?.getData("text/html") || "";
        if (
          slice.content.childCount > 1 ||
          /[\r\n]/.test(data?.getData("text/plain") || "") ||
          (html.match(/<(?:p|div|li|h[1-6])\b/gi)?.length ?? 0) > 1 ||
          /<(?:br|hr)\b/i.test(html)
        ) {
          report("每个块只支持一段文字，请分段粘贴。");
          return true;
        }
        return false;
      },
      attributes: {
        role: "textbox",
        "aria-label": "编辑段落",
        "aria-multiline": "false",
      },
    },
    onUpdate: ({ editor }) => change(editor.getText()),
  });
  useEffect(() => {
    if (!editor || editor.isDestroyed || editor.view.composing) return;
    const previous = editor.getText();
    if (previous === row.text) return;
    let start = 0,
      end = 0;
    while (
      start < previous.length &&
      start < row.text.length &&
      previous[start] === row.text[start]
    )
      start++;
    while (
      end < previous.length - start &&
      end < row.text.length - start &&
      previous[previous.length - 1 - end] ===
        row.text[row.text.length - 1 - end]
    )
      end++;
    editor.view.dispatch(
      editor.state.tr
        .insertText(
          row.text.slice(start, row.text.length - end),
          start + 1,
          previous.length - end + 1,
        )
        .setMeta("preventUpdate", true),
    );
  }, [editor, row.text]);
  return (
    <>
      <EditorContent editor={editor} />
      <button onClick={finish}>结束输入</button>
    </>
  );
}

export default function PreviewBlockEditor({
  libraryId,
  documentId,
  pageId,
  provider,
  onClose,
}: {
  libraryId: string;
  documentId: string;
  pageId: string;
  provider: "craft" | "obsidian";
  onOpenOriginal: () => void | Promise<void>;
  onClose: () => void;
}) {
  const key =
    "hub.preview-edit." +
    JSON.stringify([provider, libraryId, documentId, pageId]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState("");
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewNoteRecovery>>>();
  const [pending, setPending] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const region = useRef<HTMLElement>(null);
  const dragDraft = useRef<Draft | null>(null);
  const drag = useRef<number | null>(null);
  const history = useRef<Row[][]>([]);
  const composing = useRef(false);
  const current = useRef<Draft | null>(null);
  const target = { provider, libraryId, documentId, pageId };
  const viewKeys = useRef(new Map<number, string>());
  const edited = useRef(false);
  useEffect(() => {
    let live = true,
      reading = false,
      failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const t = { provider, libraryId, documentId, pageId };
    function show(next: Draft) {
      const old = current.current;
      if (old && provider === "obsidian" && old.version !== next.version) {
        const oldKeys = viewKeys.current;
        const sameShape =
          old.identity === next.identity &&
          old.rows.length === next.rows.length &&
          old.rows.every((r, i) => r.group === next.rows[i].group);
        viewKeys.current = new Map(
          next.rows.map((r, i) => [
            r.id,
            sameShape
              ? (oldKeys.get(old.rows[i].id) ?? String(old.rows[i].id))
              : next.version + "/" + r.id,
          ]),
        );
        setActive((id) => {
          const index = old.rows.findIndex((r) => String(r.id) === id);
          return sameShape &&
            index >= 0 &&
            next.rows[index]?.text === old.rows[index].text
            ? String(next.rows[index].id)
            : null;
        });
      }
      current.current = next;
      setDraft(next);
    }
    function update(e: Event) {
      const d = (e as CustomEvent).detail;
      if (d.key !== editKey(t)) return;
      if (d.draft && !composing.current) {
        show(d.draft);
        history.current = [];
        userProfileStorage.removeItem(key);
      }
      setMessage(d.message);
      setReview(undefined);
    }
    async function pull() {
      clearTimeout(timer);
      if (reading) return;
      reading = true;
      if (!document.hidden && !composing.current) refreshPausedCraft(t);
      try {
        if (
          !pendingDraft(t) &&
          !composing.current &&
          (!document.hidden || !current.current) &&
          (!userProfileStorage.getItem(key) || edited.current)
        ) {
          const before = current.current;
          const fresh = await readSource(t);
          if (
            live &&
            !composing.current &&
            current.current === before &&
            !pendingDraft(t) &&
            (fresh.version !== before?.version ||
              fresh.identity !== before?.identity)
          )
            show(fresh);
          failures = 0;
        }
      } catch (e) {
        if (live) setMessage(String(e));
        failures++;
      } finally {
        reading = false;
        if (live)
          timer = setTimeout(
            pull,
            Math.min(120000, 10000 * 2 ** Math.min(failures, 4)),
          );
      }
    }
    const restored = pendingDraft(t);
    const old = userProfileStorage.getItem(key);
    if (restored) {
      show(restored);
      setMessage(pendingMessage(t));
    } else if (old) {
      try {
        show(JSON.parse(old));
        setMessage("已恢复旧版草稿，继续编辑后自动同步");
      } catch (e) {
        setMessage(String(e));
      }
    }
    if (!old || restored) void pull();
    window.addEventListener("hub:preview-sync", update);
    window.addEventListener("focus", pull);
    document.addEventListener("visibilitychange", pull);
    return () => {
      live = false;
      clearTimeout(timer);
      flushDocument(t);
      window.removeEventListener("hub:preview-sync", update);
      window.removeEventListener("focus", pull);
      document.removeEventListener("visibilitychange", pull);
    };
  }, [key, libraryId, documentId, pageId, provider]);
  function apply(rows: Row[], undo = false) {
    const previous = current.current;
    if (!previous) return;
    if (!undo) history.current = [...history.current.slice(-49), previous.rows];
    const next = { ...previous, rows };
    current.current = next;
    setDraft(next);
    edited.current = true;
    if (!composing.current) queueEdit(target, next);
  }
  function rowAt(x: number, y: number) {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-row-index]");
    return row && region.current?.contains(row) ? Number(row.dataset.rowIndex) : null;
  }
  function allowed(from: number, to: number) {
    const rows = current.current?.rows;
    return (
      rows &&
      from !== to &&
      rows[from]?.group != null &&
      rows[from].group === rows[to]?.group
    );
  }
  function move(from: number, to: number) {
    if (!allowed(from, to) || composing.current) return;
    const rows = current.current!.rows.slice();
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    apply(rows);
    region.current?.focus();
  }
  async function reload() {
    if (!confirmReload) {
      setConfirmReload(true);
      return;
    }
    setPending(true);
    try {
      const fresh = await readSource(target);
      resolveFromSource(target);
      userProfileStorage.removeItem(key);
      current.current = fresh;
      setDraft(fresh);
      setActive(null);
      history.current = [];
      setMessage("已读取最新来源");
      setReview(undefined);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setPending(false);
      setConfirmReload(false);
    }
  }
  function undo() {
    if (composing.current) return;
    const previous = history.current.pop();
    if (previous) {
      setActive(null);
      apply(previous, true);
    }
  }
  return (
    <section
      ref={region}
      tabIndex={-1}
      className="preview-block-editor"
      aria-label="原件块编辑"
      onKeyDownCapture={(event) => {
        if (
          pending ||
          composing.current ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.shiftKey &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          event.stopPropagation();
          undo();
        }
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        if (edited.current && current.current)
          queueEdit(target, current.current);
      }}
    >
      <fieldset disabled={pending}>
        <legend>
          {provider === "craft" ? "编辑 Craft 原文" : "编辑 Obsidian 原件"}
        </legend>
        <button onClick={onClose}>返回阅读</button>
        <button disabled={!history.current.length} onClick={undo}>
          撤销
        </button>
        <button onClick={() => void reload()}>
          {confirmReload ? "确认用原件替换草稿" : "重新读取原件"}
        </button>
        {confirmReload && (
          <button onClick={() => setConfirmReload(false)}>保留草稿</button>
        )}
        <div role="status">{message || (!draft ? "正在读取原件…" : "")}</div>
        {noteNeedsReview(target) && (
          <button onClick={async () => {
            try { setReview(await reviewNoteRecovery(target)); }
            catch (error) { setMessage(String(error)); }
          }}>查看原件与草稿差异</button>
        )}
        {review && (
          <aside>
            {review.differences.map(d => <div key={d.paragraph}>
              <strong>第 {d.paragraph} 段</strong>
              <p>基线：{d.base ?? "无"}</p><p>原件：{d.remote ?? "无"}</p>
              <p>本机：{d.local ?? "无"}</p>
              {review.merged && <p>合并结果：{review.merged.rows[d.paragraph - 1]?.text}</p>}
            </div>)}
            {review.merged ? <button onClick={() => {
              try { applyNoteRecovery(target, review); }
              catch (error) { setMessage(String(error)); setReview(undefined); }
            }}>应用此合并结果</button> : <p>文件身份或段落结构已变化，请按上述差异在原件中核对。</p>}
          </aside>
        )}
        {draft?.structureConflict && (
          <aside>
            <p>{draft.structureConflict}</p>
            {draft.desiredOrder && (
              <p>
                本机目标顺序：
                {draft.desiredOrder
                  .map(
                    (id) =>
                      draft.rows.find((r) => draft.base?.[r.id]?.id === id)
                        ?.text ?? id,
                  )
                  .join(" → ")}
              </p>
            )}
            <button
              onClick={() => {
                const next = {
                  ...draft,
                  structureConflict: undefined,
                  desiredOrder: undefined,
                };
                current.current = next;
                setDraft(next);
                queueEdit(target, next);
              }}
            >
              已核对，采用来源位置
            </button>
          </aside>
        )}
        {draft?.rows.map((row, i) =>
          row.group === null ? (
            <pre
              key={
                draft.base?.[row.id]?.id ??
                viewKeys.current.get(row.id) ??
                String(row.id)
              }
              aria-label="只读块"
              style={{ whiteSpace: "pre-wrap" }}
            >
              {row.text}
            </pre>
          ) : (
            <div
              className="preview-edit-row"
              key={
                draft.base?.[row.id]?.id ??
                viewKeys.current.get(row.id) ??
                String(row.id)
              }
              style={{
                borderTop:
                  over === i && drag.current! > i
                    ? "2px solid currentColor"
                    : "2px solid transparent",
                borderBottom:
                  over === i && drag.current! < i
                    ? "2px solid currentColor"
                    : "2px solid transparent",
              }}
              data-row-index={i}
            >
              <button
                style={{ touchAction: "none" }}
                aria-label="拖动段落"
                onPointerDown={(event) => {
                  if (!event.isPrimary || event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = i;
                  dragDraft.current = current.current;
                }}
                onPointerMove={(event) => {
                  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                  const to = rowAt(event.clientX, event.clientY);
                  setOver(to !== null && allowed(i, to) ? to : null);
                }}
                onPointerUp={(event) => {
                  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                  const to = rowAt(event.clientX, event.clientY);
                  if (to !== null && drag.current === i && dragDraft.current === current.current) move(i, to);
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }}
                onLostPointerCapture={() => {
                  drag.current = null;
                  dragDraft.current = null;
                  setOver(null);
                }}
              >
                ⠿
              </button>
              <button
                disabled={!allowed(i, i - 1)}
                onClick={() => move(i, i - 1)}
              >
                上移
              </button>
              <button
                disabled={!allowed(i, i + 1)}
                onClick={() => move(i, i + 1)}
              >
                下移
              </button>
              {draft.conflicts?.[draft.base?.[row.id]?.id ?? ""] &&
                (() => {
                  const id = draft.base![row.id].id,
                    conflict = draft.conflicts![id];
                  function choose(text: string) {
                    const next = {
                      ...draft!,
                      conflicts: { ...draft!.conflicts },
                      rows: draft!.rows.map((r) =>
                        r.id === row.id ? { ...r, text } : r,
                      ),
                    };
                    delete next.conflicts[id];
                    current.current = next;
                    setDraft(next);
                    queueEdit(target, next);
                  }
                  return (
                    <aside>
                      来源版本：{conflict.remote}
                      <button onClick={() => choose(row.text)}>
                        保留此段本机修改
                      </button>
                      <button onClick={() => choose(conflict.remote)}>
                        采用此段来源版本
                      </button>
                    </aside>
                  );
                })()}
              {active === (draft.base?.[row.id]?.id ?? String(row.id)) ? (
                <ParagraphInput
                  row={row}
                  sourceBlockId={draft.base?.[row.id]?.id ?? String(row.id)}
                  report={setMessage}
                  finish={() => setActive(null)}
                  change={(text) =>
                    apply(
                      current.current!.rows.map((r) =>
                        r.id === row.id ? { ...r, text } : r,
                      ),
                    )
                  }
                />
              ) : (
                <button
                  className="preview-edit-text"
                  onClick={() =>
                    setActive(draft.base?.[row.id]?.id ?? String(row.id))
                  }
                >
                  {row.text || "空段落"}
                </button>
              )}
            </div>
          ),
        )}
      </fieldset>
    </section>
  );
}
