import { cleanSearchSnippet } from "./ResultExcerpt";
import "./ResultFavoriteToggle.css";
import { ChevronRight, Star } from "lucide-react";
import { memo, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { TaskCompletionIcon } from "./TaskCompletionIcon";
import {
  compactRecentPath,
  didaResultStatusLabel,
  formatDate,
  formatSemanticDate,
  recentDateGroup,
  resultDisplayTitle,
  sourceTypeLabel,
} from "./SearchResultPresentation";
import { providerName } from "./ProviderLabels";
import type { SearchResult } from "./SearchTypes";
import { pageFavoriteKey, snippetFavoriteKey } from "./PageFavorites";
import { journalEntryTitle } from "./JournalPresentation";

export type RecentGroup = {
  key: string;
  label: string;
  entries: Array<{ result: SearchResult; index: number }>;
  hideEntryDates?: boolean;
};

const MOBILE_RESULT_TIME = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function mobileRecentSourceLabel(result: SearchResult, path: string) {
  const type = sourceTypeLabel(result);
  const category = result.journalDate ? "日志" : ["页面", "子页面", "Markdown", "飞书文档"].includes(type) ? "资料" : type;
  const folder = path.split(" / ").pop();
  return [...new Set([category, result.libraryName, providerName(result.provider), folder].filter(Boolean))].join(" · ");
}

export type RecentResultListProps = {
  deferOffscreen?: boolean;
  recentGroups: RecentGroup[];
  selectedIndex: number;
  isMobileLayout: boolean;
  semanticRecentDates: boolean;
  onHoverResult: (index: number) => void;
  onSelectResult: (index: number) => void;
  onOpenResult: (result: SearchResult) => void;
  onContextResult: (event: ReactMouseEvent, result: SearchResult, index: number) => void;
  onPrepareResultLink: (result: SearchResult) => void;
  onDragResult: (event: ReactDragEvent, result: SearchResult) => void;
  renderLibraryIcon: (result: SearchResult, name: string) => ReactNode;
  favoriteIds?: Set<string>;
  snippetFavoriteIds?: Set<string>;
  onToggleFavorite?: (result: SearchResult) => void;
};

type RecentResultRowProps = {
  result: SearchResult;
  index: number;
  selected: boolean;
  hideEntryDate: boolean;
  isMobileLayout: boolean;
  mobileCard: boolean;
  semanticRecentDates: boolean;
  favorite: boolean;
  onHoverResult: (index: number) => void;
  onSelectResult: (index: number) => void;
  onOpenResult: (result: SearchResult) => void;
  onContextResult: (event: ReactMouseEvent, result: SearchResult, index: number) => void;
  onPrepareResultLink: (result: SearchResult) => void;
  onDragResult: (event: ReactDragEvent, result: SearchResult) => void;
  renderLibraryIcon: (result: SearchResult, name: string) => ReactNode;
  onToggleFavorite?: (result: SearchResult) => void;
};

const RecentResultRow = memo(function RecentResultRow({
  result, index, selected, hideEntryDate, isMobileLayout, mobileCard, semanticRecentDates, favorite,
  onHoverResult, onSelectResult, onOpenResult, onContextResult, onPrepareResultLink,
  onDragResult, renderLibraryIcon, onToggleFavorite,
}: RecentResultRowProps) {
  const absoluteDate = formatDate(result.modifiedAt);
  const mobileDay = mobileCard ? recentDateGroup(result.modifiedAt) : undefined;
  const displayedDate = result.modifiedAt && (mobileDay?.key === "today" || mobileDay?.key === "yesterday")
    ? `${mobileDay.label} ${MOBILE_RESULT_TIME.format(result.modifiedAt * 1000)}`
    : semanticRecentDates ? formatSemanticDate(result.modifiedAt) : absoluteDate;
  const contextPath = compactRecentPath(result).trim();
  const showContextPath = Boolean(contextPath) && contextPath !== resultDisplayTitle(result).trim();
  const mobileSourceLabel = mobileCard ? mobileRecentSourceLabel(result, showContextPath ? contextPath : "") : "";
  const canFavorite = !mobileCard && Boolean(onToggleFavorite) && result.provider !== "hub";
  const taskStatusLabel = didaResultStatusLabel(result);
  const taskCompleted = taskStatusLabel === "已完成";
  // Page favorites deliberately omit search snippets; that is not empty-page evidence.
  const dimEmptyContent = !favorite && !result.favoriteKind && !result.snippet.trim();
  const displayedTitle = hideEntryDate ? journalEntryTitle(result) : resultDisplayTitle(result);

  return (
    <div
      className={`recent-item ${result.favoriteKind === "snippet" ? "saved-snippet" : ""} ${result.provider} ${canFavorite ? "has-favorite-action" : ""} ${dimEmptyContent ? "empty-content" : ""} ${taskCompleted ? "task-completed" : ""} ${selected ? "selected" : ""}`}
      onMouseEnter={() => {
        if (!isMobileLayout) onHoverResult(index);
        if (result.provider !== "hub") onPrepareResultLink(result);
      }}
      onContextMenu={(event) => onContextResult(event, result, index)}
    >
      <button
        className="recent-row"
        role="option"
        aria-selected={selected}
        draggable={!isMobileLayout && result.provider !== "hub"}
        onPointerDown={() => { if (result.provider !== "hub") onPrepareResultLink(result); }}
        onDragStart={isMobileLayout || result.provider === "hub" ? undefined : (event) => onDragResult(event, result)}
        onClick={() => onSelectResult(index)}
        onDoubleClick={isMobileLayout ? undefined : () => onOpenResult(result)}
      >
        {renderLibraryIcon(result, result.libraryName)}
        <span className="recent-copy">
          {result.favoriteKind === "snippet" && <span className="saved-snippet-excerpt">「{result.snippet}」</span>}
          <strong className="recent-title" title={resultDisplayTitle(result)}>
            <span className="recent-title-text">{displayedTitle}</span>
            {taskStatusLabel && (taskCompleted
              ? <small className="dida-result-status completed" role="img" aria-label="已完成" title="已完成"><TaskCompletionIcon /></small>
              : <small className="dida-result-status abandoned">{taskStatusLabel}</small>)}
          </strong>
          {!isMobileLayout && showContextPath && <>
            <span className="recent-separator" aria-hidden="true">—</span>
            <span className="recent-path" title={`${result.libraryName} / ${result.path}`}>{contextPath}</span>
          </>}
          {isMobileLayout && result.favoriteKind!=="snippet" && result.snippet.trim() && <span className="mobile-result-summary">{cleanSearchSnippet(result.snippet).slice(0,120)}</span>}
          {isMobileLayout && <span className="mobile-recent-meta">
            {mobileCard
              ? <span className="mobile-recent-library" title={mobileSourceLabel}><span>{mobileSourceLabel}</span></span>
              : <>
                <span className="mobile-recent-library">{result.libraryName}</span>
                {showContextPath && <span className="recent-path" title={`${result.libraryName} / ${result.path}`}>{contextPath}</span>}
              </>}
            {result.modifiedAt && absoluteDate && !hideEntryDate && <time className="recent-date" dateTime={new Date(result.modifiedAt * 1000).toISOString()} title={absoluteDate}>{displayedDate}</time>}
          </span>}
        </span>
        {!isMobileLayout && result.modifiedAt && absoluteDate && !hideEntryDate && (
          <time className="recent-date" dateTime={new Date(result.modifiedAt * 1000).toISOString()} title={absoluteDate}>
            {displayedDate}
          </time>
        )}
        {mobileCard
          ? <span className="mobile-recent-details">详情与操作 <ChevronRight size={12} aria-hidden="true" /></span>
          : isMobileLayout && <span className="mobile-result-disclosure" aria-hidden="true">›</span>}
      </button>
      {canFavorite && onToggleFavorite && <button
        className={`result-favorite-toggle recent ${favorite ? "active" : ""}`}
        onClick={(event) => { event.stopPropagation(); onToggleFavorite(result); }}
        aria-label={result.favoriteKind === "snippet" ? "取消收藏此片段" : favorite ? "取消收藏页面" : "收藏页面"}
        title={result.favoriteKind === "snippet" ? "取消收藏此片段" : favorite ? "取消收藏页面" : "收藏整个页面"}
        aria-pressed={favorite}
      ><Star size={14} fill={favorite ? "currentColor" : "none"} /></button>}
    </div>
  );
});

export function RecentResultList({
  deferOffscreen = false,
  recentGroups,
  selectedIndex,
  isMobileLayout,
  semanticRecentDates,
  onHoverResult,
  onSelectResult,
  onOpenResult,
  onContextResult,
  onPrepareResultLink,
  onDragResult,
  renderLibraryIcon,
  favoriteIds,
  snippetFavoriteIds,
  onToggleFavorite,
}: RecentResultListProps) {
  const list = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());
  const defer = deferOffscreen && typeof IntersectionObserver !== "undefined";
  const firstScreen = defer ? Math.ceil(window.innerHeight / 32) + 6 : 0;
  useEffect(() => {
    if (!defer || !list.current) return;
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting);
      if (visible.length) setRevealed(previous => {
        const next = new Set(previous);
        for (const entry of visible) next.add(Number((entry.target as HTMLElement).dataset.recentIndex));
        return next;
      });
    }, { root: list.current.closest(".results-pane"), rootMargin: "320px 0px" });
    list.current.querySelectorAll("[data-recent-index]").forEach(row => observer.observe(row));
    return () => observer.disconnect();
  }, [defer, recentGroups, revealed, selectedIndex]);
  return (
    <div className={isMobileLayout ? "recent-list recent-list-compact" : "recent-list"} role="listbox" ref={list}>
      {recentGroups.map((group) => (
        <section className={`recent-group ${isMobileLayout && group.key === "recent" ? "mobile-recent-cards" : ""} ${group.hideEntryDates ? "journal-day-group" : ""}`} key={group.key}>
          {group.label && <h2 className="recent-group-label">{group.label}<small>{group.entries.length > 1 ? `${group.entries.length} ${isMobileLayout ? "项" : "个来源"}` : ""}</small></h2>}
          {group.entries.map(({ result, index }) => defer && index >= firstScreen && index !== selectedIndex && !revealed.has(index) ? (
              <div key={result.entityKey} className="recent-item" data-recent-index={index} aria-hidden="true"><span className="recent-row" /></div>
            ) : <RecentResultRow
              key={result.entityKey}
              result={result}
              index={index}
              selected={index === selectedIndex}
              hideEntryDate={Boolean(group.hideEntryDates)}
              isMobileLayout={isMobileLayout}
              mobileCard={isMobileLayout && group.key === "recent"}
              semanticRecentDates={semanticRecentDates}
              favorite={result.favoriteKind === "snippet" ? snippetFavoriteIds?.has(snippetFavoriteKey(result)) ?? false : favoriteIds?.has(pageFavoriteKey(result)) ?? false}
              onHoverResult={onHoverResult}
              onSelectResult={onSelectResult}
              onOpenResult={onOpenResult}
              onContextResult={onContextResult}
              onPrepareResultLink={onPrepareResultLink}
              onDragResult={onDragResult}
              renderLibraryIcon={renderLibraryIcon}
              onToggleFavorite={onToggleFavorite}
            />)}
        </section>
      ))}
    </div>
  );
}
