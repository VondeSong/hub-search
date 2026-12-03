import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isAxisAttachmentHref, nativeAxisAttachments, type AxisAttachmentBackend, type AxisAttachmentTarget } from "./AxisAttachmentSource";
import type { AxisPageLinks } from "./AxisPageLinks";
import { PreviewRenderer, type PreviewRendererProps } from "./PreviewRenderer";
import "./AxisMarkdownEditor.css";

export type AxisReadingHost = { standalone: false } | {
  standalone: true;
  pages?: AxisPageLinks;
  image: (href: string | undefined, alt: string | undefined) => ReactNode;
  link: (href: string | undefined, children: ReactNode, label: string, wikiTarget?: string) => ReactNode;
};
type ReadingProps = Pick<PreviewRendererProps, "markdown"> &
  Partial<Pick<PreviewRendererProps, "selected" | "matchTerms" | "hasSectionContext" | "libraryLayout" | "onOpenLink">> & {
    title?: string;
    pages?: AxisPageLinks;
    attachmentTarget?: AxisAttachmentTarget;
    attachmentBackend?: AxisAttachmentBackend;
  };

function FileLink({ target, backend, href, label, image }: {
  target: AxisAttachmentTarget; backend: AxisAttachmentBackend; href: string; label: string; image?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!image || !button.current) return;
    let active = true, objectUrl = "";
    let observer: IntersectionObserver | undefined;
    const read = () => {
      observer?.disconnect();
      void backend.readImage(target, href).then(blob => {
        if (active) setUrl(objectUrl = URL.createObjectURL(blob));
      }).catch(reason => { if (active) setError(String(reason)); });
    };
    if (typeof IntersectionObserver === "undefined") read();
    else {
      observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) read(); }, { rootMargin: "320px" });
      observer.observe(button.current);
    }
    return () => { active = false; observer?.disconnect(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [backend, target, href, image]);
  return <span className="axis-markdown-attachment">
    <button ref={button} type="button" title={error || "打开 " + label}
      onClick={() => { void backend.openFile(target, href).catch(reason => setError(String(reason))); }}>
      {url ? <img src={url} alt={label} decoding="async" onError={() => { setUrl(""); setError("无法预览图片"); }} /> : label}
    </button>{error && <small role="status">{error}</small>}
  </span>;
}

const embedded: AxisReadingHost = { standalone: false };
const noTerms: string[] = [];
const noLink = () => {};

export function HubPreviewDocument(props: PreviewRendererProps) {
  return props.selected.provider === "obsidian" ? <AxisMarkdownReading {...props} /> : <PreviewRenderer {...props} />;
}

function PageLink({ href, target, pages, children }: { href: string; target: string; pages: AxisPageLinks; children: ReactNode }) {
  const [error, setError] = useState("");
  return <><a className="axis-markdown-link" href={href} onClick={event => {
    event.preventDefault();
    setError("");
    void pages.open(target).catch(reason => setError(String(reason)));
  }}>{children}</a>{error && <small role="status">{error}</small>}</>;
}

export default function AxisMarkdownReading({ markdown, selected, title = "", matchTerms = noTerms, hasSectionContext = false,
  libraryLayout, onOpenLink, pages, attachmentTarget, attachmentBackend = nativeAxisAttachments }: ReadingProps) {
  const path = attachmentTarget && "path" in attachmentTarget ? attachmentTarget.path : undefined;
  const libraryId = attachmentTarget && "libraryId" in attachmentTarget ? attachmentTarget.libraryId : undefined;
  const documentId = attachmentTarget && "documentId" in attachmentTarget ? attachmentTarget.documentId : undefined;
  const standalone = !selected;
  const readingHost = useMemo<AxisReadingHost>(() => {
    if (!standalone) return embedded;
    const target = path ? { path } : libraryId && documentId ? { libraryId, documentId } : undefined;
    const file = (location: AxisAttachmentTarget, href: string, label: string, image = false) =>
      <FileLink key={JSON.stringify([location, href])} target={location} backend={attachmentBackend} href={href} label={label} image={image} />;
    return {
      standalone: true, pages,
      image: (href, alt) => target && href && isAxisAttachmentHref(href) ? file(target, href, alt || "图片", true) : <span>{alt || "图片"}</span>,
      link: (href, children, label, wikiTarget) => {
        if (target && href && isAxisAttachmentHref(href)) return file(target, href, label || "附件");
        if (href && wikiTarget && pages) return <PageLink href={href} target={wikiTarget} pages={pages}>{children}</PageLink>;
        if (!href || !onOpenLink) return <span title={href}>{children}</span>;
        return <a className="axis-markdown-link" href={href} onClick={event => {
          event.preventDefault();
          onOpenLink(href, label);
        }}>{children}</a>;
      },
    };
  }, [standalone, pages, path, libraryId, documentId, attachmentBackend, onOpenLink]);
  return <PreviewRenderer selected={selected ?? { provider: "obsidian", spaceId: "", documentId: path ?? "", title }}
    markdown={markdown} matchTerms={matchTerms} hasSectionContext={hasSectionContext} libraryLayout={libraryLayout}
    onOpenLink={onOpenLink ?? noLink} readingHost={readingHost} />;
}
