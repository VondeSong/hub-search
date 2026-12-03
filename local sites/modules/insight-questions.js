/* Shared by the two Insights prototypes. Only the host owns the finding and its history. */
window.AxisInsightQuestions = (() => {
  const examples = [
    {
      id: 'INS-01',
      question: '台架首轮试验改变了之前的判断吗？',
      topic: /台架|振动试验|40\s*hz|接线端子/i,
      vocabulary: /首轮|首次|台架|图纸|纸面|实机|实测|振动|试验|测试|验证|端子|接线|偏移|40\s*hz/gi,
      old: /无实机数据/,
      latest: /首轮振动试验.*40\s*Hz.*偏移/i,
      title: '首轮台架试验已完成，40 Hz 下观察到端子微幅偏移',
      body: '纸面字段已核对。11 月 21 日的首轮振动试验补上了实测依据，并记录到接线端子在 40 Hz 下出现微幅偏移。',
      unknown: '现有记录没有给出允许偏移量或复测结果，尚不能判断是否合格，也不能推广到其他工况。'
    },
    {
      id: 'INS-04',
      question: '上下文预算的提示阈值需要调整吗？',
      topic: /上下文预算|提示阈值|预算阈值|prompt\s*预算/i,
      vocabulary: /上下文|prompt|预算|提示|阈值|手选|引用|准确率|80%|70%/gi,
      old: /80%/,
      latest: /70%.*手动.*引用准确率提升 19%/,
      title: '70% 时提示并允许手选核心资料，实测引用准确率提高',
      body: '旧记录建议在 80% 时提示。新试验同时提前到 70% 并开放核心资料手选，记录中的引用准确率提升了 19%。',
      unknown: '这次试验同时改变了两项条件，记录没有单独测出提前提示的效果。'
    }
  ];

  function exampleFor(item) {
    if (!item || item.evidenceState === 'RESTRICTED') return null;
    return examples.find(e => e.id === item.id && e.old.test(item.diffOriginal) && e.latest.test(item.diffUpdated));
  }

  function revisionFor(item) {
    const e = exampleFor(item);
    return e ? { title: e.title, body: e.body + '\n\n' + e.unknown, unknown: e.unknown } : null;
  }

  function mount(root, { getItems, applyUpdate, openFinding, askAssistant }) {
    const followingQuestion = '我关注的事情最近有什么变化？';
    let source = null;
    let activeId = '';
    let precedingId = '';
    let lastQuestion = '';
    let turn = '';
    let sourceDiscovery = false;
    let savedMessage = '';

    root.classList.add('axis-question');
    root.innerHTML = `<div class="aq-page"><div class="aq-column">
      <h1 tabindex="-1">你想从资料里弄清什么？</h1>
      <section class="aq-answer" aria-live="polite" hidden></section>
      <form class="aq-form"><div class="aq-context" hidden></div>
        <textarea rows="2" maxlength="2000" aria-label="洞察问题" placeholder="问一件你在意的事，也可以比较一条判断前后的依据"></textarea>
        <div class="aq-form-foot"><span>示例分析 · 未连接模型</span><button class="aq-primary" type="submit">提问</button></div>
      </form><div class="aq-examples"></div>
    </div></div>`;
    const heading = root.querySelector('h1');
    const form = root.querySelector('form');
    const input = root.querySelector('textarea');
    const context = root.querySelector('.aq-context');
    const choices = root.querySelector('.aq-examples');
    const answer = root.querySelector('.aq-answer');
    const getItem = id => getItems().find(item => item.id === id);
    function element(tag, text, parent) {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    }
    function button(label, action, parent) {
      const b = element('button', label, parent);
      b.type = 'button';
      b.addEventListener('click', action);
      return b;
    }
    function refresh() {
      const followup = Boolean(turn) && !sourceDiscovery;
      heading.textContent = sourceDiscovery ? '从当前资料发现' : lastQuestion || '你想从资料里弄清什么？';
      input.setAttribute('aria-label', followup ? '继续追问' : '洞察问题');
      form.querySelector('button[type=submit]').textContent = followup ? '追问' : '提问';
      form.hidden = sourceDiscovery;
      context.replaceChildren();
      context.hidden = !source;
      if (source) {
        element('span', source.title, context);
        button('移除', () => receive({}), context).setAttribute('aria-label', '移除资料');
      }
      choices.replaceChildren();
      choices.hidden = Boolean(source || turn);
      if (!choices.hidden) {
        button(followingQuestion, () => submit(followingQuestion), choices);
        for (const e of examples.filter(e => exampleFor(getItem(e.id)))) {
          button(e.question, () => submit(e.question), choices);
        }
      }
      answer.replaceChildren();
      answer.hidden = !turn;
      if (!turn) return;
      if (sourceDiscovery) {
        element('p', source.title + ' · 原型示例', answer).className = 'aq-prompt';
        if (turn === 'miss') {
          element('h2', '暂时没有可核对的发现', answer);
          element('p', '当前原型的示例中，未找到这份资料与已有记录的联系。', answer);
          button('继续提问', () => receive({ source }), answer);
          return;
        }
      }
      if (turn === 'following') {
        const followed = getItems().filter(row => row.followed && row.evidenceState !== 'RESTRICTED');
        const changes = followed.filter(row => row.evidenceState === 'NEED_REVIEW' && row.diffOriginal &&
          row.diffUpdated && row.diffUpdated !== row.diffOriginal && row.diffUpdated !== row.quote);
        element('h2', changes.length ? changes.length + ' 条关注的发现有新依据' : '关注的发现暂无待核对的新依据', answer);
        if (!changes.length) element('p', followed.length ? '已检查当前可读的 ' + followed.length + ' 条关注记录。' : '当前没有可读的关注记录。', answer);
        for (const row of changes) {
          const article = element('article', '', answer);
          article.className = 'aq-change';
          element('h3', row.title, article);
          element('p', exampleFor(row)?.body || row.diffUpdated, article);
          button('核对这条变化', () => {
            const example = exampleFor(row);
            if (example) submit(example.question);
            else openFinding(row.id);
          }, article);
        }
        return;
      }
      const item = getItem(activeId);
      const e = exampleFor(item);
      if (turn === 'miss' || !e) {
        element('h2', '这份示例里没有足够依据', answer);
        if (e) {
          element('p', '可以带上刚才核对的《' + item.sourceNote.replace(/[《》]/g, '') + '》、前后引文和这条判断，继续问 Hub 助手。', answer);
        } else if (source) {
          element('p', '已带入《' + source.title + '》。要结合更多资料分析，可以把原问题和这份资料一起交给 Hub 助手。', answer);
          if (source.excerpt) element('blockquote', source.excerpt, answer);
        } else {
          element('p', askAssistant ? '可以换一个示例问题，或把这个问题带到 Hub 助手继续分析。' : '可以换一个示例问题，或从全部发现里查阅现有记录。', answer);
        }
        if (askAssistant) button('带到 Hub 助手', () => askAssistant({ question: lastQuestion, source, item: e ? item : null }), answer);
        const previous = getItem(precedingId);
        if (askAssistant && !e && !source && exampleFor(previous))
          button('携带上一条判断继续问', () => askAssistant({ question: lastQuestion, source: null, item: previous }), answer);
        return;
      }
      if (savedMessage) element('p', savedMessage, answer).className = 'aq-receipt';
      element('h2', turn === 'maintained' ? item.title : turn === 'unknown' ? '目前仍不能确定' : turn === 'evidence' ? '两次记录给出了不同的依据' : e.title, answer);
      if (turn !== 'unknown') element('p', turn === 'maintained' ? item.body : e.body, answer);
      element('p', e.unknown, answer);
      const refs = element('div', '', answer);
      refs.className = 'aq-evidence';
      for (const [label, quote] of [['原记录', item.diffOriginal], ['后续记录', item.diffUpdated]]) {
        const entry = element('details', '', refs);
        const summary = element('summary', '', entry);
        const note = String(item.sourceNote || '').replace(/^[《]|[》]$/g, '');
        element('small', label + ' · ' + note, summary);
        element('span', quote, summary);
        element('p', (label === '原记录' ? '变更前的来源快照' : '变更后的来源快照') + ' · ' +
          [item.sourcePath, note, item.lineRange].filter(Boolean).join(' / '), entry).className = 'aq-location';
        element('blockquote', quote, entry);
      }
      const actions = element('div', '', answer);
      actions.className = 'aq-actions';
      if (sourceDiscovery) {
        button('查看发现', () => openFinding(item.id), actions);
        button('继续提问', () => receive({ source }), actions);
        return;
      }
      if (item.quote !== item.diffUpdated) button('更新这条判断', () => submit('更新这条判断'), actions).className = 'aq-primary';
      if (item.evidenceState === 'NEED_REVIEW') button('维持原判断', () => submit('维持原判断'), actions);
      button('查看这条发现 · ' + item.revision, () => openFinding(item.id), actions);
      if (turn !== 'unknown') button('还有什么不能确定？', () => submit('还有什么不能确定？'), actions);
      if (turn !== 'evidence') button('依据是什么？', () => submit('依据是什么？'), actions);
    }
    const normalizeTitle = title => String(title || '').replace(/[《》]/g, '').replace(/\.md$/i, '').trim();
    function matchesSource(item) {
      if (!source || !exampleFor(item)) return false;
      const name = normalizeTitle(source.title);
      if (name !== normalizeTitle(item.sourceNote) && name !== normalizeTitle(item.title)) return false;
      if (source.id === item.id) return true;
      const excerpt = source.excerpt.replace(/\s/g, '');
      return [item.diffOriginal, item.diffUpdated].some(quote => excerpt.includes(quote.replace(/\s/g, '')));
    }
    const updateCommand = /^(?:请|帮我|请帮我)?(?:按(?:照)?(?:新|最新)(?:依据|记录|证据)[，, ]*)?(?:(?:采纳并)?(?:更新|修订|保存)(?:一下)?(?:这条|这个|当前|原有|原来|原)?(?:洞察|判断|结论|发现)?(?:一下|吧)?|把(?:这条|这个)(?:判断|洞察|发现|结论)?(?:更新|修订)(?:一下|吧)?)[。！!]?$/;
    const shortFollowup = /^(?:那|那么|还|还有|目前|现在|请问|这些|这个|这条|它|所以|再)?(?:依据是什么|有什么依据|为什么|有哪些依据|有何依据|原文怎么说|新旧依据有何不同|有什么变化|发生了什么变化|有什么不能确定|有什么不确定|什么不能确定|哪些还不确定|什么还不知道|能确定吗|能判定合格吗|能判断是否合格吗)[呢吗？?。]*$/;
    // Leave unmatched words to the assistant. A shared keyword alone cannot ground an answer.
    const questionWords = /请问|请|帮我|判断|调整|根据|结合|改变|变化|改动|更新|改写|修订|影响|说明|意味着|意味|是否|合格|通过|验收|不同|差异|区别|哪些|哪个|什么|还有|如何|怎么|为什[么麽]|以前|原先|原来|原本|之前|先前|上次|过去|以前|现在|目前|最近|最新|当前|新的|原有|结论|依据|证据|结果|进展|材料|记录|资料|笔记|数据|发现|这份|这条|这个|这次|那条|那次|新旧|原|新|旧|需要|还要|已经|仍然|还没|不能|可以|能否|确定|发生|仍|还|能|会|已|有|没|吗|了|与|和|及|的|对|我|这|在|是|要|呢|[，,。.!！？?\s]/g;
    const sourceQuestion = /^(?:请|帮我)?(?:结合|根据)?(?:这份|这条|当前)(?:资料|笔记|记录|材料|发现|判断)/;
    function submit(raw) {
      const q = String(raw || '').trim();
      if (!q) { input.focus(); return; }
      sourceDiscovery = false;
      lastQuestion = q;
      input.value = '';
      savedMessage = '';
      const active = getItem(activeId);
      precedingId = activeId;
      if (/^(?:我关注的(?:事情|事项|发现|主题)|关注的(?:事情|事项|发现|主题))(?:最近|近期)?(?:有什么变化|有哪些变化|有什么更新|有变化吗)[？?。]?$/.test(q)) {
        source = null;
        activeId = '';
        turn = 'following';
      } else if (exampleFor(active) && (updateCommand.test(q) || /^(?:维持原判断|保留原判断)[。！!]?$/.test(q))) {
        const keep = /^(?:维持|保留)/.test(q);
        savedMessage = applyUpdate(active.id, keep ? 'MAINTAIN' : 'UPGRADE');
        turn = keep ? 'maintained' : 'saved';
      } else {
        const named = examples.filter(e => e.topic.test(q));
        const attached = source && getItems().find(matchesSource);
        const direct = named.length === 1 && /判断|变化|改变|说明|意味|依据|证据|合格|调整|不确定|能否确定|影响|区别|差异|结果|进展/.test(q) &&
          !q.replace(named[0].vocabulary, '').replace(questionWords, '');
        let target = direct ? getItem(named[0].id) : null;
        if (!named.length && (shortFollowup.test(q) || /^这会改变我上次的判断吗[？?。]?$/.test(q))) target = active || attached;
        if (!named.length && attached && sourceQuestion.test(q) && !q.replace(questionWords, '')) target = attached;
        if (source && (!attached || target !== attached)) target = null;
        const related = exampleFor(active) && /刚才(?:的|说)|这条(?:判断|发现|结论)|这个(?:结果|现象)|据此|这些(?:依据|证据)|上述(?:判断|记录|结论)/.test(q);
        if (!target && !related && turn && !sourceQuestion.test(q)) source = null;
        activeId = exampleFor(target) ? target.id : related ? active.id : '';
        turn = !exampleFor(target) ? 'miss' : /不确定|不能确定|不知道|合格吗/.test(q) ? 'unknown' : /依据|证据|原文/.test(q) ? 'evidence' : 'answer';
      }
      refresh();
      input.placeholder = activeId ? '继续追问，或输入「更新这条」' : '继续追问，或补充想核对的变化';
      heading.focus();
    }
    function receive(payload = {}) {
      const incoming = payload.source;
      source = incoming && typeof incoming.title === 'string' && incoming.title.trim()
        ? { ...incoming, title: incoming.title.slice(0, 300), excerpt: String(incoming.excerpt || incoming.snippet || '').slice(0, 3500) } : null;
      activeId = ''; precedingId = ''; turn = ''; savedMessage = ''; lastQuestion = '';
      sourceDiscovery = Boolean(payload.discover && source);
      if (sourceDiscovery) {
        const match = getItems().find(matchesSource);
        activeId = match?.id || '';
        turn = match ? 'answer' : 'miss';
      }
      input.value = '';
      input.placeholder = source ? '想从这份资料弄清什么？' : '问一件你在意的事，也可以比较一条判断前后的依据';
      refresh();
      if (sourceDiscovery) {
        answer.tabIndex = -1;
        answer.focus({ preventScroll: true });
      } else if (payload.question) {
        submit(payload.question);
      } else {
        input.focus();
      }
    }
    form.addEventListener('submit', event => { event.preventDefault(); submit(input.value); });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault(); submit(input.value);
      }
    });
    refresh();
    return { receive, refresh };
  }
  return { mount, revisionFor };
})();
