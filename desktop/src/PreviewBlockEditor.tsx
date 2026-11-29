import { invoke } from "@tauri-apps/api/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import "./PreviewBlockEditor.css";
import {
  flushUserProfileStorage,
  userProfileStorage,
} from "./UserProfileStorage";

type Row = { id: number; text: string; group: number | null };
type Draft = {
  identity: string;
  version: string;
  rows: Row[];
  base?: { id: string }[];
};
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
}: {
  row: Row;
  sourceBlockId: string;
  change: (text: string) => void;
  finish: () => void;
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
      attributes: {
        role: "textbox",
        "aria-label": "编辑段落",
        "aria-multiline": "false",
      },
    },
    onUpdate: ({ editor }) => change(editor.getText()),
  });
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
  onClose: () => void;
}) {
  const key =
    "hub.preview-edit." +
    JSON.stringify([provider, libraryId, documentId, pageId]);
  const loadCommand =
    provider === "craft" ? "load_craft_preview_blocks" : "load_preview_blocks";
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const drag = useRef<number | null>(null);
  const history = useRef<Row[][]>([]);
  const composing = useRef(false);
  const current = useRef<Draft | null>(null);
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const stored = userProfileStorage.getItem(key);
        const next: Draft = stored
          ? JSON.parse(stored)
          : await invoke(loadCommand, { libraryId, documentId, pageId });
        if (live) {
          current.current = next;
          setDraft(next);
          if (stored) setMessage("已恢复草稿，提交时将核对原件");
        }
      } catch (error) {
        if (live) setMessage(String(error));
      }
    }
    void load();
    return () => {
      live = false;
    };
  }, [key, libraryId, documentId, pageId, loadCommand]);
  function apply(rows: Row[], undo = false) {
    const previous = current.current;
    if (!previous) return;
    if (!undo) history.current = [...history.current.slice(-49), previous.rows];
    const next = { ...previous, rows };
    current.current = next;
    setDraft(next);
    try {
      userProfileStorage.setItem(key, JSON.stringify(next));
    } catch (error) {
      setMessage("草稿仅保存在内存中：" + String(error));
    }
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
  }
  async function save() {
    if (!current.current || pending || composing.current) return;
    setActive(null);
    setPending(true);
    try {
      await flushUserProfileStorage();
      await invoke(
        provider === "craft"
          ? "commit_craft_preview_blocks"
          : "commit_preview_blocks",
        { libraryId, documentId, pageId, ...current.current },
      );
      window.dispatchEvent(new Event("hub:preview-blocks-committed"));
      userProfileStorage.removeItem(key);
      history.current = [];
      const fresh = await invoke<Draft>(loadCommand, {
        libraryId,
        documentId,
        pageId,
      });
      current.current = fresh;
      setDraft(fresh);
      setMessage("原件已回读，索引已刷新");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setPending(false);
    }
  }
  async function reload() {
    if (!confirmReload) {
      setConfirmReload(true);
      return;
    }
    setPending(true);
    try {
      const fresh = await invoke<Draft>(loadCommand, {
        libraryId,
        documentId,
        pageId,
      });
      userProfileStorage.removeItem(key);
      current.current = fresh;
      setDraft(fresh);
      setActive(null);
      history.current = [];
      setMessage("已读取最新来源");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setPending(false);
      setConfirmReload(false);
    }
  }
  function undo() {
    const previous = history.current.pop();
    if (previous) {
      setActive(null);
      apply(previous, true);
    }
  }
  return (
    <section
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
      }}
    >
      <fieldset disabled={pending}>
        <legend>编辑原件</legend>
        <button onClick={onClose}>返回阅读</button>
        <button disabled={!history.current.length} onClick={undo}>
          撤销
        </button>
        <button disabled={!draft} onClick={() => void save()}>
          提交修改
        </button>
        <button onClick={() => void reload()}>
          {confirmReload ? "确认用原件替换草稿" : "重新读取原件"}
        </button>
        {confirmReload && (
          <button onClick={() => setConfirmReload(false)}>保留草稿</button>
        )}
        <div role="status">{message || (!draft ? "正在读取原件…" : "")}</div>
        {draft?.rows.map((row, i) =>
          row.group === null ? (
            <pre
              key={row.id}
              aria-label="只读块"
              style={{ whiteSpace: "pre-wrap" }}
            >
              {row.text}
            </pre>
          ) : (
            <div
              className="preview-edit-row"
              key={row.id}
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
              onDragOver={(e) => {
                if (drag.current !== null && allowed(drag.current, i)) {
                  e.preventDefault();
                  setOver(i);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag.current !== null) move(drag.current, i);
                drag.current = null;
                setOver(null);
              }}
            >
              <button
                draggable
                aria-label="拖动段落"
                onDragStart={(e) => {
                  drag.current = i;
                  e.dataTransfer.setData("text/plain", String(row.id));
                }}
                onDragEnd={() => {
                  drag.current = null;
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
              {active === row.id ? (
                <ParagraphInput
                  row={row}
                  sourceBlockId={draft.base?.[row.id]?.id ?? String(row.id)}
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
                  onClick={() => setActive(row.id)}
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
