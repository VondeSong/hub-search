import { useState } from "react";
import { createRoot } from "react-dom/client";
import AxisMarkdownEditor from "./AxisMarkdownEditor";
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
    <header><h1>Markdown 编辑体验</h1><p>示例笔记 · 修改仅在本页保留</p></header>
    <AxisMarkdownEditor documentKey="local-prototype" rows={rows} onChange={setRows} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<MarkdownEditorPrototype />);
