import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { SearchResult } from "./SearchTypes";
import "./LibraryPaper.css";

export function LibraryPaper({ result }: { result: SearchResult }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [excerpt, setExcerpt] = useState("");
  const { spaceId, documentId, pageId, id, snippet, modifiedAt, provider } = result;
  useEffect(() => {
    setExcerpt("");
    if (snippet || !ref.current || typeof IntersectionObserver === "undefined") return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void invoke<string>("local_document", { spaceId, documentId, pageId, resultId: id }).then(text => {
        if (active && typeof text === "string") setExcerpt(text.slice(0, 1400).replace(/^#{1,6}\s+/gm, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim());
      }).catch(() => {});
    });
    observer.observe(ref.current);
    return () => { active = false; observer.disconnect(); };
  }, [spaceId, documentId, pageId, id, snippet, modifiedAt]);
  const format = result.contentType?.includes("sheet") ? "表格" : pageId && pageId !== documentId ? "子页" : provider === "obsidian" ? "MD" : provider === "dida365" ? "任务" : "文档";
  return <span ref={ref} className="library-paper">
    <i aria-hidden="true" className="library-paper-thumb" />
    <strong>{result.title}</strong>
    <span className="library-paper-text">{snippet || excerpt || result.path}</span>
    <small>{format}{modifiedAt ? " · " + new Date(modifiedAt < 1e12 ? modifiedAt * 1000 : modifiedAt).toLocaleDateString() : ""}</small>
  </span>;
}
