const axisInsightQuestions = (() => {
  let readyFrame = null;
  let pending = null;

  function sendPending() {
    const frame = mountedEmbeds.insights;
    if (!pending || !frame || frame !== readyFrame || state.view !== 'insights') return;
    const target = new URL(EMBED_MODULES.insights.src, location.href);
    if (frame.src !== target.href || target.origin !== location.origin) return;
    // Local files have an opaque origin. Only the registered module window may
    // announce readiness; served previews additionally pin the destination origin.
    frame.contentWindow.postMessage(pending, target.protocol === 'file:' ? '*' : target.origin);
    pending = null;
  }

  function ask(item, libraryId, kind, title = item.title) {
    pending = {
      type: 'axis-insight-question',
      source: {
        id: item.id,
        title,
        kind: kind || item.docType || item.kind || 'document',
        libraryId,
        excerpt: (getDocPlainText(item).trim() || item.quote || item.excerpt || item.snippet || '').slice(0, 1200)
      },
      question: '这份资料会改变我上次的判断吗？'
    };
    proModuleMode.insights = true;
    state.view = 'insights';
    renderAll();
    sendPending();
  }

  document.addEventListener('click', event => {
    const button = event.target.closest?.('[data-insight-source]');
    if (!button) return;
    const item = getSpaceNode(button.dataset.insightSource);
    if (item) ask(item, item.lib);
  });

  window.addEventListener('message', event => {
    const frame = mountedEmbeds.insights;
    if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin) return;
    if (event.data?.type === 'axis-insight-questions-ready') {
      readyFrame = frame;
      sendPending();
    } else if (event.data?.type === 'hub-insights-ask-assistant' && state.view === 'insights') {
      const { paper, draft } = event.data;
      if (paper !== null && (!paper || typeof paper.title !== 'string' || !paper.title.trim())) return;
      if (!paper && (typeof draft !== 'string' || !draft.trim())) return;
      openQuickAssistant({ type: 'mount', focus: true, draft: typeof draft === 'string' ? draft : '', papers: paper ? [paper] : [] });
    }
  });

  return {
    askFromPreview(ctx) {
      if (!ctx.insightSource) return;
      const isSubpage = ctx.scrollElId === 'search-reader-scroll' && ctx.insightSource.id !== ctx.docId;
      ask(ctx.insightSource, ctx.lib, isSubpage ? 'subpage' : undefined, ctx.title);
    },
    cancelPending() { pending = null; }
  };
})();
