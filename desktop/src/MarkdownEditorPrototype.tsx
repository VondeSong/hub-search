import { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import AxisMarkdownEditor from "./AxisMarkdownEditor";
import { maximumAttachmentSize, type AxisAttachmentBackend } from "./AxisAttachmentSource";
import type { Row } from "./PreviewEditSync";

// Local prototype only. The desktop host supplies its own source rows and save queue.
const sample = [
  "## 核对报价",
  "请复核 **报价**，见 [[线束方案|方案]]。",
  "明天确认运输费用。",
  "把核对结果补到清单。",
  "> 保留供应商发来的原始报价。",
  "- [ ] 更新核对记录",
];

function MarkdownEditorPrototype() {
  const picker = useRef<HTMLInputElement>(null);
  const attachments = useMemo(() => {
    const files = new Map<string, File>();
    const backend: AxisAttachmentBackend = {
      async importFile(_target, file) {
        if (file.size > maximumAttachmentSize) throw new Error("单个附件最大 32 MiB。");
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        const sha = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
        const name = file.name.replace(/[^\p{L}\p{N}. -]/gu, "-").trim().slice(0, 120) || "附件";
        const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "bin";
        const image = /^(png|jpe?g|gif|webp)$/.test(extension) && /^image\/(png|jpeg|gif|webp)$/.test(file.type);
        const href = `axis-attachments/${sha}.${extension}`;
        files.set(href, file);
        return { href, name, image, markdown: `${image ? "!" : ""}[${name}](${href})` };
      },
      async readImage(_target, href) {
        const file = files.get(href);
        if (!file) throw new Error("附件已随原型页面关闭。");
        return file;
      },
      async openFile(_target, href) {
        const file = files.get(href);
        if (!file) throw new Error("附件已随原型页面关闭。");
        const url = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = url;
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
    };
    return { target: () => ({ path: "local-prototype.md" }), picker, backend };
  }, []);
  const [rows, setRows] = useState<Row[]>(() => {
    let offset = 0;
    const encoder = new TextEncoder();
    return sample.map(text => {
      const row: Row = { id: offset, group: 0, text };
      offset += encoder.encode(text).length + 2;
      return row;
    });
  });
  return <main>
    <header><h1>Markdown 编辑体验</h1><p>示例笔记 · 正文和附件仅在本页保留</p>
      <button type="button" onClick={() => picker.current?.click()}>插入附件</button>
    </header>
    <AxisMarkdownEditor documentKey="local-prototype" rows={rows} onChange={setRows} attachments={attachments} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<MarkdownEditorPrototype />);
