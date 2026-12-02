import { useEffect, useRef, useState } from "react";
import type { AxisPageChoice, AxisPageLinks } from "./AxisPageLinks";
import "./AxisMarkdownSidebar.css";

const waiting = new Map<Element, () => void>();
let observer: IntersectionObserver | undefined;
function observePage(element: Element, load: () => void) {
  if (typeof IntersectionObserver === "undefined") { load(); return; }
  const remove = (row: Element) => {
    waiting.delete(row);
    observer?.unobserve(row);
    if (!waiting.size) { observer?.disconnect(); observer = undefined; }
  };
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      const run = entry.isIntersecting && waiting.get(entry.target);
      if (run) { remove(entry.target); run(); }
    }
  }, { rootMargin: "320px" });
  waiting.set(element, load);
  observer.observe(element);
  return () => { if (waiting.get(element) === load) remove(element); };
}

type ResolvePage = AxisPageLinks["resolve"];
const inFlight = new WeakMap<ResolvePage, Map<string, Promise<AxisPageChoice | null>>>();
function readPage(resolve: ResolvePage, target: string) {
  const requests = inFlight.get(resolve) ?? new Map<string, Promise<AxisPageChoice | null>>();
  inFlight.set(resolve, requests);
  const pending = requests.get(target);
  if (pending) return pending;
  const next = resolve(target).finally(() => requests.delete(target));
  requests.set(target, next);
  return next;
}

export default function AxisMarkdownPageRow({ target, alias, pages }: {
  target: string;
  alias?: string | null;
  pages?: AxisPageLinks;
}) {
  const [page, setPage] = useState<AxisPageChoice | null>(null);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const resolve = pages?.resolve;
  useEffect(() => {
    let live = true;
    setPage(null);
    setError("");
    if (!resolve || !button.current) return;
    const stop = observePage(button.current, () => {
      void readPage(resolve, target).then(result => {
        if (live) setPage(result);
      }).catch(() => { if (live) setError("无法读取目标摘要"); });
    });
    return () => { live = false; stop?.(); };
  }, [resolve, target]);
  const title = alias || page?.title || target;
  const description = error || page?.excerpt?.trim() || (title === target ? "暂无正文摘要" : target);
  return <button ref={button} type="button" className="axis-md-page-link" title={target} disabled={!pages}
    onClick={() => {
      if (pages) void pages.open(target).catch(cause => setError(cause instanceof Error ? cause.message : String(cause)));
    }}>
    <span className="axis-md-page-paper" aria-hidden="true" />
    <span className="axis-md-page-copy"><strong>{title}</strong><span>{description}</span></span>
  </button>;
}
