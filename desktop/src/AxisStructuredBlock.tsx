import { useState } from "react";
import { Check, Pencil } from "lucide-react";
import AxisProtectedMarkdown from "./AxisProtectedMarkdown";
import { changeTableCell, parseStructuredMarkdown } from "./AxisMarkdownStructure";
import { sourceInput } from "./standalone-editor/document";

export default function AxisStructuredBlock({ source, write, history }: {
  source: string; write: (source: string) => boolean; history: (redo: boolean) => boolean;
}) {
  const [editing, setEditing] = useState(false), [error, setError] = useState("");
  const data = parseStructuredMarkdown(source);
  if (!data) return null;
  const title = data.kind === "table" ? "表格" : "代码块";
  function commit(next: string | null) {
    if (next !== null && parseStructuredMarkdown(next) && write(next)) setError("");
    else setError(data?.kind === "table" ? "单元格仅支持单行内容，竖线、HTML 和注释请在源码模式中编辑。" :
      "语言标识或围栏包含特殊字符，请在源码模式中编辑。");
  }
  function inputCell(row: number, column: number, value: string) {
    return <input type="text" className="axis-md-cell-input" aria-label={`第 ${row + 1} 行第 ${column + 1} 列`}
      autoFocus={row === 0 && column === 0} value={value}
      onChange={e => { if (data?.kind === "table") commit(changeTableCell(source, data, row, column, e.target.value)); }} />;
  }
  return <div className="axis-md-structured" onDoubleClick={() => setEditing(true)} onKeyDown={e => {
    if (!editing || e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ["y", "z"].includes(e.key.toLowerCase())) {
      e.preventDefault(); e.stopPropagation(); history(e.shiftKey || e.key.toLowerCase() === "y");
    } else if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation(); setEditing(false); setError("");
    }
  }}>
    <button type="button" className="axis-md-structure-toggle" aria-label={(editing ? "完成编辑" : "编辑") + title}
      title={(editing ? "完成编辑" : "编辑") + title} onClick={() => { setEditing(!editing); setError(""); }}>
      {editing ? <Check /> : <Pencil />}</button>
    {!editing ? <AxisProtectedMarkdown source={source} /> : data.kind === "codeBlock" ? <>
      <label className="axis-md-code-language">语言
        <input aria-label="代码语言" value={data.language} onChange={e => commit(source.replace(/^`{3}[^\r\n]*/, () => "```" + e.target.value))} />
      </label>
      <div className="axis-md-code"><span className="axis-md-code-gutter" aria-hidden="true"
        data-numbers={data.code.split("\n").map((_, i) => i + 1).join("\n")} />
        <textarea autoFocus aria-label="代码内容" wrap="off" spellCheck={false} className="axis-md-code-input"
          value={data.code} rows={Math.max(1, data.code.split("\n").length)}
          onChange={e => commit(sourceInput(source, "```" + data.language + "\n" + e.target.value + "\n```", source))} />
      </div>
    </> : <div className="axis-md-table" role="region" aria-label="编辑表格"><table style={{ minWidth: data.cells[0].length * 6 + "em" }}>
      <thead><tr>{data.cells[0].map((value, c) => <th key={c}>{inputCell(0, c, value)}</th>)}</tr></thead>
      <tbody>{data.cells.slice(1).map((cells, r) => <tr key={r}>{cells.map((value, c) => <td key={c}>
        {inputCell(r + 1, c, value)}</td>)}</tr>)}</tbody></table></div>}
    {error && <span role="status">{error}</span>}
  </div>;
}
