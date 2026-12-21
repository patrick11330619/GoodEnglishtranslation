/* =====================================================================
   學測翻譯練功坊 — Error Book Module v5 (errorbook.js)
   - 防跳位：掌握度評分不再改寫排序基準 updatedAt，支援捲動錨點鎖定與暫留標記
   - 精簡瀏覽模式（預設）＋精批編輯模式切換；弱點圖與進階篩選預設收合
   - 句內錯誤嚴格依句中位置混排（① → ② → ③ → ④），支援多字片語邊界檢查
   - 第 3 分頁「快速複習」：預設全句皆「已精通」，支援單句卡（鍵盤操作）與列表快覽
   - 新批改紅點提醒（獨立 localStorage 鍵 gsat_errorbook_ui_v1，不改主檔結構）
   - 5 秒 Undo 浮動復原列、合併模式排序生效、拼字膠囊快速 ✓ 連對解除
   ===================================================================== */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const UI_STORE_KEY = 'gsat_errorbook_ui_v1';
  const CATEGORIES = [
    '介系詞', '單複數', '詞性', '時態', '句型結構',
    '中式英文', '冠詞', '主謂一致', '漏字', '搭配詞', '其他'
  ];
  const DEDUCT_OPTIONS = [0, 0.5, 1.0, 1.5, 2.0];
  const SEV_META = {
    high: { label: '高危', rank: 0 },
    mid:  { label: '中度', rank: 1 },
    low:  { label: '輕微', rank: 2 }
  };
  const SRS_LABEL = {
    hard: '還不熟',
    mid:  '有點印象',
    done: '已精通'
  };
  const SRS_RANK = { hard: 0, mid: 1, done: 2 };

  // Module-local UI state
  let initialized = false;
  let observerBound = false;
  let activeTab = 'usage'; // 'usage' | 'typos' | 'quick'
  let usageCatFilter = 'ALL';
  let usageSrsFilter = 'all'; // 'all' | 'unread' | 'due' | 'hard' | 'mid' | 'done'
  let usageSevFilter = 'ALL'; // 'ALL' | 'high' | 'mid' | 'low'
  let usageUnitFilter = 'ALL';
  let typoFilter = 'danger'; // 'danger' | 'cleared' | 'all'
  let typoSort = 'mistakes'; // 'mistakes' | 'recent' | 'alpha' | 'streak'
  let manualRevealAll = false;
  const sentenceOpenState = new Map(); // groupKey -> boolean
  const sentenceActiveVer = new Map(); // groupKey -> 'corrected' | 'polished' | 'ref'

  // Session sticky state (prevents cards from jumping or vanishing after SRS clicks)
  const sessionKeepIds = new Set();
  const sessionMarkedIds = new Set();
  let sessionOrderKeys = null; // Array<string> when order is locked during active review
  let sortDefaultApplied = false;

  // Quick Review tab state
  let quickQueueKeys = [];
  let quickIdx = 0;
  let quickRevealed = false;
  let quickDone = false;
  let quickShuffleSeed = false;
  let quickStats = { reviewed: 0, reflect: 0, warm: 0, stuck: 0 };

  // Flash modal session state (kept for public API compatibility)
  let flashQueue = [];
  let flashIdx = 0;
  let flashRevealed = false;
  let flashStats = { reviewed: 0, mastered: 0, hard: 0 };

  // Undo bar state (5 seconds)
  let undoTimer = null;
  let undoPayload = null;

  // Persisted UI state (separate localStorage key)
  let uiState = null;

  function defaultUiState(baselineAt) {
    return {
      v: 5,
      baselineAt,
      lastSeenUsageImportAt: baselineAt,
      lastSeenTypoImportAt: baselineAt,
      readSentences: {},
      readTypos: {},
      viewMode: 'compact',     // 'compact' | 'edit' (c1 default: compact)
      quickThreshold: 'all_done', // 'all_done' | 'no_hard' | 'due_done' (b2 default: all_done)
      quickDisplay: 'card',    // 'card' | 'list'
      chartOpen: false,
      advFilterOpen: false
    };
  }

  function getMaxImportTs(state) {
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    let mx = 0;
    logs.forEach(l => {
      const ts = Number(l?.importedAt) || 0;
      if (ts > mx) mx = ts;
    });
    return mx;
  }

  function loadUiState(state) {
    if (uiState) return uiState;
    const maxLogTs = getMaxImportTs(state);
    try {
      const raw = localStorage.getItem(UI_STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const base = Number(parsed.baselineAt) || maxLogTs || Date.now();
          uiState = {
            ...defaultUiState(base),
            ...parsed,
            readSentences: (parsed.readSentences && typeof parsed.readSentences === 'object') ? parsed.readSentences : {},
            readTypos: (parsed.readTypos && typeof parsed.readTypos === 'object') ? parsed.readTypos : {}
          };
          if (!['compact', 'edit'].includes(uiState.viewMode)) uiState.viewMode = 'compact';
          if (!['all_done', 'no_hard', 'due_done'].includes(uiState.quickThreshold)) uiState.quickThreshold = 'all_done';
          if (!['card', 'list'].includes(uiState.quickDisplay)) uiState.quickDisplay = 'card';
          return uiState;
        }
      }
    } catch (_) {}
    // First-time upgrade: baseline existing aiLogs so old records NEVER trigger false red dots
    const baseline = maxLogTs || Date.now();
    uiState = defaultUiState(baseline);
    saveUiState();
    return uiState;
  }

  function saveUiState() {
    if (!uiState) return;
    try {
      localStorage.setItem(UI_STORE_KEY, JSON.stringify(uiState));
    } catch (_) {}
  }

  function normZhKey(s) {
    return String(s || '')
      .replace(/\s+/g, '')
      .replace(/[。？！；，、,.?!;:'"“”‘’]/g, '')
      .toLowerCase();
  }

  function clearSessionLock() {
    sessionKeepIds.clear();
    sessionMarkedIds.clear();
    sessionOrderKeys = null;
  }

  function ensureSentenceGroupOption() {
    const grpSel = document.getElementById('usage-group-by');
    if (!grpSel) return;
    if (!grpSel.querySelector('option[value="sentence"]')) {
      const opt = document.createElement('option');
      opt.value = 'sentence';
      opt.textContent = '依句子合併（一次看全錯）';
      grpSel.insertBefore(opt, grpSel.firstChild);
      grpSel.value = 'sentence';
    }
  }

  function highlightMultiHtml(sentence, items) {
    const text = String(sentence || '');
    if (!text) return { html: '', matchedNums: new Set(), matchedKeys: new Set(), posMap: new Map() };
    const candidates = (items || [])
      .map((it, idx) => ({
        key: it.key != null ? it.key : (it.num != null ? it.num : idx),
        type: it.type || 'usage',
        clean: String(it.text || '').trim(),
        order: idx
      }))
      .filter(c => c.clean && c.clean !== '(手動)')
      .sort((a, b) => (b.clean.length - a.clean.length) || (a.order - b.order));

    const lower = text.toLowerCase();
    const occupied = [];
    const spans = [];

    const overlaps = (s, e) => occupied.some(o => s < o.end && e > o.start);
    const isWordEdge = ch => !!ch && /[a-z0-9]/i.test(ch);

    candidates.forEach(c => {
      const needle = c.clean.toLowerCase();
      const needLeft = isWordEdge(c.clean[0]);
      const needRight = isWordEdge(c.clean[c.clean.length - 1]);
      let from = 0;
      while (from < lower.length) {
        const idx = lower.indexOf(needle, from);
        if (idx === -1) break;
        const end = idx + needle.length;
        const prev = idx > 0 ? text[idx - 1] : '';
        const next = end < text.length ? text[end] : '';
        const okBoundary = (!needLeft || !isWordEdge(prev)) && (!needRight || !isWordEdge(next));
        if (okBoundary && !overlaps(idx, end)) {
          occupied.push({ start: idx, end });
          spans.push({ start: idx, end, key: c.key, type: c.type });
          break;
        }
        from = idx + 1;
      }
    });

    spans.sort((a, b) => a.start - b.start);
    const matchedNums = new Set();
    const matchedKeys = new Set();
    const posMap = new Map();
    let out = '';
    let cursor = 0;
    spans.forEach((sp, idx) => {
      const num = idx + 1;
      sp.num = num;
      matchedNums.add(num);
      matchedKeys.add(sp.key);
      posMap.set(sp.key, { start: sp.start, end: sp.end, num });
      if (sp.start > cursor) out += esc(text.slice(cursor, sp.start));
      const cls = sp.type === 'typo' ? 'eb-mark eb-mark-typo' : 'eb-mark eb-mark-usage';
      out += `<mark class="${cls}">${esc(text.slice(sp.start, sp.end))}<sup class="eb-mark-num">${num}</sup></mark>`;
      cursor = sp.end;
    });
    if (cursor < text.length) out += esc(text.slice(cursor));
    return { html: out, matchedNums, matchedKeys, posMap };
  }


  function resolveLogSentKey(l, qById, qByZh) {
    const zKey = normZhKey(l?.zh);
    if (l?.id && qById.has(l.id)) return `q:${l.id}`;
    if (zKey && qByZh.has(zKey)) return `q:${qByZh.get(zKey).id}`;
    if (l?.id) return `q:${l.id}`;
    if (zKey) return `z:${zKey}`;
    return `l:${l?.uid || zKey || 'unknown'}`;
  }

  function buildQuestionMaps(state) {
    const questions = Array.isArray(state?.questions) ? state.questions : [];
    const qById = new Map();
    const qByZh = new Map();
    questions.forEach(q => {
      if (q.id) qById.set(q.id, q);
      const zk = normZhKey(q.zh);
      if (zk && !qByZh.has(zk)) qByZh.set(zk, q);
    });
    return { qById, qByZh };
  }

  function getTypoLatestImportMap(state) {
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    const map = new Map();
    logs.forEach(l => {
      const ts = Number(l?.importedAt) || 0;
      if (!ts) return;
      (Array.isArray(l.typos) ? l.typos : []).forEach(t => {
        const corr = String(t?.correct || '').trim().toLowerCase();
        if (!corr) return;
        if (ts > (map.get(corr) || 0)) map.set(corr, ts);
      });
    });
    return map;
  }

  function isSentenceUnread(g, ui) {
    if (!g || !g.latestImportAt) return false;
    const seen = Math.max(Number(ui.lastSeenUsageImportAt) || 0, Number(ui.readSentences?.[g.key]) || 0);
    return g.latestImportAt > seen;
  }

  function isTypoUnread(tk, typoImportMap, ui) {
    const ts = typoImportMap.get(String(tk || '').toLowerCase()) || 0;
    if (!ts) return false;
    const seen = Math.max(Number(ui.lastSeenTypoImportAt) || 0, Number(ui.readTypos?.[tk]) || 0);
    return ts > seen;
  }

  function computeUnreadStats(state) {
    const ui = loadUiState(state);
    const { qById, qByZh } = buildQuestionMaps(state);
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    const typosObj = state?.typos || {};
    const typoImportMap = getTypoLatestImportMap(state);

    // Map all sentences that have at least one usage item
    const usageSentKeys = new Set();
    const sentLatestImport = new Map();
    const zhToKey = new Map();
    const usages = Array.isArray(state?.usages) ? state.usages : [];
    usages.forEach(u => { if (u.qId) resolveUKey(u); });
    function resolveUKey(u) {
      const zKey = normZhKey(u.zh);
      if (u.qId && qById.has(u.qId)) { const k = `q:${u.qId}`; if (zKey) zhToKey.set(zKey, k); return k; }
      if (zKey && qByZh.has(zKey)) { const k = `q:${qByZh.get(zKey).id}`; zhToKey.set(zKey, k); return k; }
      if (u.qId) { const k = `q:${u.qId}`; if (zKey) zhToKey.set(zKey, k); return k; }
      if (zKey) { if (zhToKey.has(zKey)) return zhToKey.get(zKey); const k = `z:${zKey}`; zhToKey.set(zKey, k); return k; }
      return `m:${u.id}`;
    }
    usages.forEach(u => usageSentKeys.add(resolveUKey(u)));

    let maxUsageLogTs = 0;
    const cleanLogMap = new Map(); // sentKey -> latest clean log
    logs.forEach(l => {
      const ts = Number(l?.importedAt) || 0;
      if (!ts) return;
      const sk = resolveLogSentKey(l, qById, qByZh);
      if (ts > (sentLatestImport.get(sk) || 0)) sentLatestImport.set(sk, ts);
      if (ts > maxUsageLogTs) maxUsageLogTs = ts;
      const hasUsage = usageSentKeys.has(sk) || (Array.isArray(l.usages) && l.usages.length > 0);
      if (!hasUsage) {
        const prev = cleanLogMap.get(sk);
        if (!prev || ts > (Number(prev.importedAt) || 0)) cleanLogMap.set(sk, l);
      }
    });

    const unreadUsageKeys = new Set();
    usageSentKeys.forEach(sk => {
      const ts = sentLatestImport.get(sk) || 0;
      if (!ts) return;
      const seen = Math.max(Number(ui.lastSeenUsageImportAt) || 0, Number(ui.readSentences?.[sk]) || 0);
      if (ts > seen) unreadUsageKeys.add(sk);
    });

    const unreadCleanLogs = [];
    cleanLogMap.forEach((log, sk) => {
      const ts = Number(log.importedAt) || 0;
      const seen = Math.max(Number(ui.lastSeenUsageImportAt) || 0, Number(ui.readSentences?.[sk]) || 0);
      if (ts > seen) unreadCleanLogs.push({ key: sk, log });
    });
    unreadCleanLogs.sort((a, b) => (Number(b.log.importedAt) || 0) - (Number(a.log.importedAt) || 0));

    const unreadTypoKeys = new Set();
    let maxTypoLogTs = 0;
    typoImportMap.forEach((ts, tk) => {
      if (ts > maxTypoLogTs) maxTypoLogTs = ts;
      if (typosObj[tk]) {
        const seen = Math.max(Number(ui.lastSeenTypoImportAt) || 0, Number(ui.readTypos?.[tk]) || 0);
        if (ts > seen) unreadTypoKeys.add(tk);
      }
    });

    return {
      unreadUsageKeys,
      unreadCleanLogs,
      unreadUsageTotal: unreadUsageKeys.size + unreadCleanLogs.length,
      unreadTypoKeys,
      unreadTypoTotal: unreadTypoKeys.size,
      hasAnyUnread: (unreadUsageKeys.size + unreadCleanLogs.length + unreadTypoKeys.size) > 0,
      maxUsageLogTs,
      maxTypoLogTs,
      typoImportMap
    };
  }

  function syncNavAndTabDots(stats) {
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    const st = stats || computeUnreadStats(state);

    // Sidebar "錯題本" red dot (distinct from #nav-count-err number)
    const navErr = document.querySelector('.nav-item[data-view="errors"]');
    if (navErr) {
      let dot = navErr.querySelector('.eb-nav-dot');
      const labelSpan = navErr.querySelector('span:first-child');
      if (!dot && labelSpan) {
        dot = document.createElement('span');
        dot.className = 'eb-nav-dot';
        dot.title = '有新匯入的批改紀錄';
        labelSpan.appendChild(dot);
      }
      if (dot) dot.classList.toggle('show', st.hasAnyUnread);
    }

    // Sub-tab red dots
    const tabUsage = document.querySelector('#view-errors .seg-tab[data-errtab="usage"]');
    const tabTypos = document.querySelector('#view-errors .seg-tab[data-errtab="typos"]');
    if (tabUsage) {
      let d = tabUsage.querySelector('.eb-tab-dot');
      if (!d) {
        d = document.createElement('span');
        d.className = 'eb-tab-dot';
        tabUsage.appendChild(d);
      }
      d.classList.toggle('show', st.unreadUsageTotal > 0);
    }
    if (tabTypos) {
      let d = tabTypos.querySelector('.eb-tab-dot');
      if (!d) {
        d = document.createElement('span');
        d.className = 'eb-tab-dot';
        tabTypos.appendChild(d);
      }
      d.classList.toggle('show', st.unreadTypoTotal > 0);
    }
    return st;
  }

  function buildSentenceGroups(list, state, sortKey = 'recent') {
    const ui = loadUiState(state);
    const { qById, qByZh } = buildQuestionMaps(state);
    const logs = Array.isArray(state.aiLogs) ? state.aiLogs : [];
    const typosObj = state.typos || {};
    const now = Date.now();

    const zhToKey = new Map();
    const resolveKey = u => {
      const zKey = normZhKey(u.zh);
      if (u.qId && qById.has(u.qId)) {
        const k = `q:${u.qId}`;
        if (zKey) zhToKey.set(zKey, k);
        return k;
      }
      if (zKey && qByZh.has(zKey)) {
        const k = `q:${qByZh.get(zKey).id}`;
        zhToKey.set(zKey, k);
        return k;
      }
      if (u.qId) {
        const k = `q:${u.qId}`;
        if (zKey) zhToKey.set(zKey, k);
        return k;
      }
      if (zKey) {
        if (zhToKey.has(zKey)) return zhToKey.get(zKey);
        const k = `z:${zKey}`;
        zhToKey.set(zKey, k);
        return k;
      }
      return `m:${u.id}`;
    };

    const groups = new Map();
    list.forEach(u => { if (u.qId) resolveKey(u); });

    list.forEach(u => {
      const key = resolveKey(u);
      if (!groups.has(key)) {
        const matchedQ = (u.qId && qById.get(u.qId)) || (normZhKey(u.zh) ? qByZh.get(normZhKey(u.zh)) : null) || null;
        groups.set(key, {
          key,
          qId: matchedQ ? matchedQ.id : (u.qId || null),
          question: matchedQ,
          zh: u.zh || (matchedQ ? matchedQ.zh : ''),
          unit: u.unit || '',
          userAnswer: resolveUserAnswer(u) || '',
          items: [],
          hiddenSiblingCount: 0,
          logs: [],
          typos: [],
          updatedAt: 0,
          latestImportAt: 0,
          baseTime: 0,
          hasUnread: false
        });
      }
      const g = groups.get(key);
      g.items.push(u);
      if (!g.unit && u.unit) g.unit = u.unit;
      if (!g.zh && u.zh) g.zh = u.zh;
      if (!g.userAnswer) g.userAnswer = resolveUserAnswer(u) || '';
      if ((u.updatedAt || 0) > g.updatedAt) g.updatedAt = u.updatedAt || 0;
    });

    // Count sibling usage items hidden by active filter
    const visibleIds = new Set(list.map(u => u.id));
    (state.usages || []).forEach(raw => {
      if (visibleIds.has(raw.id)) return;
      const k = resolveKey(raw);
      if (groups.has(k)) groups.get(k).hiddenSiblingCount++;
    });

    // Attach aiLogs, typos, metrics, unread state
    groups.forEach(g => {
      const zKey = normZhKey(g.zh);
      g.logs = logs
        .filter(l => (g.qId && l.id === g.qId) || (zKey && normZhKey(l.zh) === zKey))
        .sort((a, b) => (Number(b.importedAt) || 0) - (Number(a.importedAt) || 0));

      const latestLog = g.logs[0] || null;
      if (latestLog && latestLog.userAnswer) g.userAnswer = latestLog.userAnswer;
      g.latestImportAt = latestLog ? (Number(latestLog.importedAt) || 0) : 0;
      // Review-independent baseline timestamp so SRS clicks NEVER reshuffle cards!
      g.baseTime = g.latestImportAt || g.updatedAt || 0;
      g.hasUnread = isSentenceUnread(g, ui);

      const typoMap = new Map();
      g.logs.forEach(l => {
        (Array.isArray(l.typos) ? l.typos : []).forEach(t => {
          const corr = String(t.correct || '').trim();
          if (!corr) return;
          const tk = corr.toLowerCase();
          if (!typoMap.has(tk)) {
            const stored = typosObj[tk] || null;
            typoMap.set(tk, {
              key: stored ? tk : null,
              correct: corr,
              wrong: String(t.wrong || '').trim(),
              meaning: t.meaning || stored?.meaning || '',
              pos: t.pos || stored?.pos || ''
            });
          }
        });
      });
      Object.entries(typosObj).forEach(([tk, t]) => {
        if (!t || !zKey || normZhKey(t.context) !== zKey || typoMap.has(tk)) return;
        const wForms = Object.keys(t.wrongForms || {}).filter(w => w !== '(手動)');
        typoMap.set(tk, {
          key: tk,
          correct: t.correct || tk,
          wrong: wForms[0] || '',
          meaning: t.meaning || '',
          pos: t.pos || ''
        });
      });
      g.typos = Array.from(typoMap.values());

      // Aggregate metrics for sentence-level sorting
      g.maxCount = g.items.reduce((m, x) => Math.max(m, Number(x.count) || 1), 1);
      g.totalCount = g.items.reduce((s, x) => s + (Number(x.count) || 1), 0);
      g.totalDeduct = g.items.reduce((s, x) => s + (Number(x.deduct) || 0), 0);
      g.minSevRank = g.items.reduce((m, x) => Math.min(m, SEV_META[x.severity]?.rank ?? 2), 2);
      g.minSrsRank = g.items.reduce((m, x) => Math.min(m, SRS_RANK[x.srs] ?? 0), 2);
      g.hardCount = g.items.filter(x => x.srs === 'hard').length;
      const dueItems = g.items.filter(x => isUsageDue(x, now));
      g.dueCount = dueItems.length;
      g.earliestDueTs = dueItems.length
        ? dueItems.reduce((m, x) => Math.min(m, x.nextReviewAt || 0), Infinity)
        : Infinity;
    });

    const arr = Array.from(groups.values());
    arr.sort((a, b) => {
      if (sortKey === 'due') {
        const ad = a.dueCount > 0 ? 0 : 1;
        const bd = b.dueCount > 0 ? 0 : 1;
        if (ad !== bd) return ad - bd;
        if (a.earliestDueTs !== b.earliestDueTs) return a.earliestDueTs - b.earliestDueTs;
        if (b.totalDeduct !== a.totalDeduct) return b.totalDeduct - a.totalDeduct;
        return (b.baseTime - a.baseTime) || a.key.localeCompare(b.key);
      }
      if (sortKey === 'severity') {
        if (a.minSevRank !== b.minSevRank) return a.minSevRank - b.minSevRank;
        if (b.totalDeduct !== a.totalDeduct) return b.totalDeduct - a.totalDeduct;
        if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
        return (b.baseTime - a.baseTime) || a.key.localeCompare(b.key);
      }
      if (sortKey === 'srs') {
        if (a.minSrsRank !== b.minSrsRank) return a.minSrsRank - b.minSrsRank;
        if (b.hardCount !== a.hardCount) return b.hardCount - a.hardCount;
        if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
        return (b.baseTime - a.baseTime) || a.key.localeCompare(b.key);
      }
      if (sortKey === 'count') {
        if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
        if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
        return (b.baseTime - a.baseTime) || a.key.localeCompare(b.key);
      }
      // 'recent' (default): latest AI grading importAt first, fallback updatedAt
      if (b.baseTime !== a.baseTime) return b.baseTime - a.baseTime;
      if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
      return a.key.localeCompare(b.key);
    });
    return arr;
  }

  function buildAllSentenceGroups(state) {
    const usages = (state.usages || []).map(normalizeUsageItem);
    return buildSentenceGroups(usages, state, 'recent');
  }

  function B() {
    return window.GSAT_BRIDGE || null;
  }

  function esc(s) {
    const bridge = B();
    if (bridge && bridge.escHtml) return bridge.escHtml(s);
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const FALLBACK_SPEAKER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>';
  function speakerIcon() {
    return B()?.speakerSvg || FALLBACK_SPEAKER_SVG;
  }

  function resolveUserAnswer(u) {
    const direct = String(u?.userAnswer || '').trim();
    if (direct) return direct;
    const logs = B()?.getState()?.aiLogs;
    if (!Array.isArray(logs) || !logs.length) return '';
    const snp = String(u?.snippet || '').trim().toLowerCase();
    const cor = String(u?.correction || '').trim().toLowerCase();
    let fallback = '';
    for (const log of logs) {
      if (!log || !log.userAnswer || !String(log.userAnswer).trim()) continue;
      const sameQ = (u.qId && log.id === u.qId) || (u.zh && log.zh === u.zh);
      if (!sameQ) continue;
      const ua = String(log.userAnswer).trim();
      if (!fallback) fallback = ua;
      if (Array.isArray(log.usages)) {
        const exact = log.usages.some(lu => {
          const lw = String(lu?.wrong || '').trim().toLowerCase();
          const lc = String(lu?.correct || lu?.note || '').trim().toLowerCase();
          return (snp && lw && lw === snp) || (cor && lc && lc === cor);
        });
        if (exact) return ua;
      }
    }
    return fallback;
  }

  function highlightSnippetHtml(sentence, snippet) {
    const s = String(sentence || '');
    const q = String(snippet || '').trim();
    if (!q || !s) return esc(s);
    const idx = s.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return esc(s);
    return esc(s.slice(0, idx)) +
      `<mark class="eb-err-mark">${esc(s.slice(idx, idx + q.length))}</mark>` +
      esc(s.slice(idx + q.length));
  }

  function autoResizeTextarea(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    const next = Math.max(40, Math.min(260, ta.scrollHeight + 2));
    ta.style.height = `${next}px`;
  }

  function autoResizeAllNotes() {
    const root = document.getElementById('usage-list');
    if (!root) return;
    root.querySelectorAll('.note-textarea').forEach(autoResizeTextarea);
  }

  function inferSeverity(u) {
    if (u.severity && (u.severity === 'high' || u.severity === 'mid' || u.severity === 'low')) {
      return u.severity;
    }
    const d = Number(u.deduct);
    const c = Number(u.count) || 1;
    if ((!Number.isNaN(d) && d >= 1.0) || c >= 3) return 'high';
    if ((!Number.isNaN(d) && d >= 0.5) || c >= 2) return 'mid';
    return 'low';
  }

  function normalizeUsageItem(u) {
    if (!u || typeof u !== 'object') return u;
    if (!CATEGORIES.includes(u.category) && !u.category) u.category = '其他';
    u.count = Math.max(1, Number(u.count) || 1);
    u.srs = (u.srs === 'hard' || u.srs === 'mid' || u.srs === 'done') ? u.srs : 'hard';
    const d = Number(u.deduct);
    u.deduct = (!Number.isNaN(d) && d >= 0 && d <= 4) ? Math.round(d * 2) / 2 : 0.5;
    u.severity = inferSeverity(u);
    u.userAnswer = typeof u.userAnswer === 'string' ? u.userAnswer : '';
    u.reviewCount = Math.max(0, Number(u.reviewCount) || 0);
    u.lastReviewedAt = typeof u.lastReviewedAt === 'number' && u.lastReviewedAt > 0 ? u.lastReviewedAt : null;
    u.nextReviewAt = typeof u.nextReviewAt === 'number' && u.nextReviewAt > 0 ? u.nextReviewAt : null;
    u.updatedAt = typeof u.updatedAt === 'number' && u.updatedAt > 0 ? u.updatedAt : Date.now();
    return u;
  }

  function normalizeTypoItem(t) {
    if (!t || typeof t !== 'object') return t;
    t.totalMistakes = Math.max(0, Number(t.totalMistakes) || 0);
    t.correctStreak = Math.max(0, Number(t.correctStreak) || 0);
    t.status = t.status === 'cleared' ? 'cleared' : 'danger';
    t.meaning = typeof t.meaning === 'string' ? t.meaning : '';
    t.pos = typeof t.pos === 'string' ? t.pos : '';
    if (!t.wrongForms || typeof t.wrongForms !== 'object') t.wrongForms = {};
    if (!t.severity || !SEV_META[t.severity]) {
      t.severity = t.totalMistakes >= 3 ? 'high' : t.totalMistakes >= 2 ? 'mid' : 'low';
    }
    t.lastReviewedAt = typeof t.lastReviewedAt === 'number' && t.lastReviewedAt > 0 ? t.lastReviewedAt : null;
    t.nextReviewAt = typeof t.nextReviewAt === 'number' && t.nextReviewAt > 0 ? t.nextReviewAt : null;
    t.updatedAt = typeof t.updatedAt === 'number' && t.updatedAt > 0 ? t.updatedAt : Date.now();
    return t;
  }

  function computeIntervalDays(srs, reviewCount) {
    if (srs === 'hard') return 1;
    if (srs === 'mid') return 3;
    const step = Math.max(0, Math.min(3, (Number(reviewCount) || 1) - 1));
    return Math.min(60, 7 * Math.pow(2, step));
  }

  function isUsageDue(u, now = Date.now()) {
    if (!u) return false;
    if (u.nextReviewAt) return u.nextReviewAt <= now;
    return u.srs !== 'done';
  }

  function formatDueBadge(u, now = Date.now()) {
    if (!u.nextReviewAt) {
      if (u.srs === 'done') return { text: '已精通', cls: 'due-later' };
      return { text: '待複習', cls: 'due-now' };
    }
    const diffMs = u.nextReviewAt - now;
    const diffDays = Math.ceil(diffMs / DAY_MS);
    if (diffMs <= 0) {
      const overdueDays = Math.floor(Math.abs(diffMs) / DAY_MS);
      return overdueDays >= 1
        ? { text: `逾期 ${overdueDays} 天`, cls: 'due-now' }
        : { text: '今日到期', cls: 'due-now' };
    }
    if (diffDays <= 1) return { text: '明天複習', cls: 'due-soon' };
    if (diffDays <= 3) return { text: `${diffDays} 天後`, cls: 'due-soon' };
    return { text: `${diffDays} 天後`, cls: 'due-later' };
  }

  function formatShortDate(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}/${dd}`;
  }


  function applySrsUpdate(u, newLevel, save = true) {
    normalizeUsageItem(u);
    const now = Date.now();
    u.srs = newLevel;
    u.reviewCount = (u.reviewCount || 0) + 1;
    u.lastReviewedAt = now;
    const days = computeIntervalDays(newLevel, u.reviewCount);
    u.nextReviewAt = now + days * DAY_MS;
    // Intentionally do NOT mutate u.updatedAt here so reviewing never re-sorts or jumps sentences
    if (save && B()) {
      B().commitSave();
    }
    return days;
  }

  /* -------------------------------------------------------------------
     5-second Undo Floating Bar
     ------------------------------------------------------------------- */
  function ensureUndoBar() {
    let bar = document.getElementById('eb-undo-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'eb-undo-bar';
      bar.className = 'eb-undo-bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.innerHTML = `
        <span class="eb-undo-msg" id="eb-undo-msg"></span>
        <button type="button" class="eb-undo-btn" id="eb-undo-action">復原</button>
        <div class="eb-undo-track"><div class="eb-undo-fill" id="eb-undo-fill"></div></div>`;
      document.body.appendChild(bar);
      bar.querySelector('#eb-undo-action').addEventListener('click', () => {
        if (!undoPayload) return;
        const fn = undoPayload.undo;
        hideUndoBar();
        if (typeof fn === 'function') fn();
      });
    }
    return bar;
  }

  function hideUndoBar() {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    undoPayload = null;
    const bar = document.getElementById('eb-undo-bar');
    if (bar) bar.classList.remove('show');
  }

  function showUndoBar(msg, undoFn, durationMs = 5000) {
    const bar = ensureUndoBar();
    if (undoTimer) clearTimeout(undoTimer);
    undoPayload = { undo: undoFn };
    const msgEl = bar.querySelector('#eb-undo-msg');
    const fillEl = bar.querySelector('#eb-undo-fill');
    if (msgEl) msgEl.textContent = msg;
    bar.classList.remove('show');
    if (fillEl) {
      fillEl.style.transition = 'none';
      fillEl.style.width = '100%';
    }
    // Force reflow so bar and countdown animate fresh every time
    void bar.offsetWidth;
    bar.classList.add('show');
    if (fillEl) {
      fillEl.style.transition = `width ${durationMs}ms linear`;
      fillEl.style.width = '0%';
    }
    undoTimer = setTimeout(hideUndoBar, durationMs);
  }

  function getScrollEl() {
    return document.getElementById('main-scroll') || document.scrollingElement || document.documentElement;
  }

  function cssEsc(val) {
    const s = String(val ?? '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(s);
    return s.replace(/["\\]/g, '\\$&');
  }

  function captureAnchor(selector) {
    if (!selector) return null;
    const el = document.querySelector(selector);
    if (!el) return null;
    return { selector, top: el.getBoundingClientRect().top };
  }

  function restoreAnchor(anchor) {
    if (!anchor) return;
    const el = document.querySelector(anchor.selector);
    if (!el) return;
    const diff = el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(diff) > 0.5) {
      const scroller = getScrollEl();
      if (scroller) scroller.scrollTop += diff;
    }
  }

  /* -------------------------------------------------------------------
     DOM Enhancements (preserves every original DOM ID from index.html)
     ------------------------------------------------------------------- */
  function ensureEnhancedDOM() {
    const view = document.getElementById('view-errors');
    if (!view) return false;
    if (view.dataset.ebReady === '1') return true;
    view.dataset.ebReady = '1';

    const bridge = B();
    const ui = bridge ? loadUiState(bridge.getState()) : defaultUiState(Date.now());

    // 1. Hide modal flash review button in header (b2: handled by 3rd Quick Review tab)
    const oldFlashBtn = document.getElementById('btn-eb-flash-review');
    if (oldFlashBtn) oldFlashBtn.style.display = 'none';

    // 2. Upgrade seg-tabs to 3 columns and add 3rd tab "快速複習" (a1)
    const segTabs = view.querySelector('.seg-tabs');
    if (segTabs) {
      segTabs.classList.add('eb-seg-3');
      if (!segTabs.querySelector('[data-errtab="quick"]')) {
        const qt = document.createElement('button');
        qt.type = 'button';
        qt.className = 'seg-tab';
        qt.dataset.errtab = 'quick';
        qt.textContent = '快速複習';
        segTabs.appendChild(qt);
      }
      // Make tab labels concise so 3 tabs fit nicely on small phones
      const ut = segTabs.querySelector('[data-errtab="usage"]');
      const tt = segTabs.querySelector('[data-errtab="typos"]');
      if (ut) ut.textContent = '用法／文法';
      if (tt) tt.textContent = '拼字地雷';

      // Inject compact KPI stat strip + slim mastery bar (replaces bulky 4-box dashboard)
      if (!document.getElementById('eb-stat-strip')) {
        const strip = document.createElement('div');
        strip.id = 'eb-stat-strip';
        strip.className = 'eb-stat-strip';
        segTabs.insertAdjacentElement('afterend', strip);

        const mastery = document.createElement('div');
        mastery.id = 'eb-mastery-wrap';
        mastery.className = 'eb-mastery-wrap';
        strip.insertAdjacentElement('afterend', mastery);
      }
    }

    // 3. Slim Due / Unread Strip at top of #panel-usage
    const panelUsage = document.getElementById('panel-usage');
    if (panelUsage && !document.getElementById('eb-due-banner')) {
      const banner = document.createElement('div');
      banner.id = 'eb-due-banner';
      banner.className = 'eb-due-strip';
      panelUsage.insertBefore(banner, panelUsage.firstChild);
    }

    // 4. Make Weakness Chart collapsible (default CLOSED per c1)
    const weakChart = document.getElementById('usage-weak-chart');
    if (weakChart && !document.getElementById('eb-weak-fold')) {
      const chartCard = weakChart.closest('.card');
      if (chartCard) {
        chartCard.classList.add('eb-weak-card');
        const fold = document.createElement('details');
        fold.id = 'eb-weak-fold';
        fold.className = 'eb-fold-card';
        fold.open = !!ui.chartOpen;

        const sum = document.createElement('summary');
        sum.className = 'eb-fold-summary';
        sum.innerHTML = `
          <span class="eb-fold-title">弱點分佈</span>
          <span class="eb-fold-top" id="eb-weak-top"></span>
          <span class="eb-fold-right">
            <button type="button" class="eb-link-btn" id="btn-eb-clear-cat" style="display:none;">清除類別</button>
            <span class="eb-fold-caret" aria-hidden="true">▾</span>
          </span>`;
        const body = document.createElement('div');
        body.className = 'eb-fold-body';
        const chkMask = document.getElementById('chk-mask-answers');
        if (chkMask && chkMask.parentElement) {
          const optRow = document.createElement('div');
          optRow.className = 'eb-fold-opt-row';
          optRow.appendChild(chkMask.parentElement);
          body.appendChild(optRow);
        }
        body.appendChild(weakChart);
        fold.appendChild(sum);
        fold.appendChild(body);
        chartCard.innerHTML = '';
        chartCard.appendChild(fold);

        fold.addEventListener('toggle', () => {
          ui.chartOpen = fold.open;
          saveUiState();
        });
      }
    }

    // 5. Enhance Filter Card inside #panel-usage (layered & slim)
    const searchInput = document.getElementById('usage-search');
    if (searchInput && !document.getElementById('btn-eb-search-clear')) {
      const filterCard = searchInput.closest('.card');
      if (filterCard) filterCard.classList.add('eb-filter-card');
      const row = searchInput.parentElement;
      row.classList.add('eb-search-row');

      const sWrap = document.createElement('div');
      sWrap.className = 'eb-search-wrap';
      row.insertBefore(sWrap, searchInput);
      sWrap.appendChild(searchInput);

      const clr = document.createElement('button');
      clr.type = 'button';
      clr.id = 'btn-eb-search-clear';
      clr.className = 'eb-search-clear';
      clr.title = '清除搜尋';
      clr.textContent = '×';
      sWrap.appendChild(clr);

      // Compact / Edit mode segmented toggle right beside search
      const modeToggle = document.createElement('div');
      modeToggle.className = 'eb-mode-toggle';
      modeToggle.id = 'eb-mode-toggle';
      modeToggle.innerHTML = `
        <button type="button" class="eb-mode-btn ${ui.viewMode === 'compact' ? 'active' : ''}" data-eb-mode="compact" title="精簡瀏覽模式（隱藏備註與排程細節）">精簡</button>
        <button type="button" class="eb-mode-btn ${ui.viewMode === 'edit' ? 'active' : ''}" data-eb-mode="edit" title="精批編輯模式（顯示備註框與完整排程）">編輯</button>`;
      row.appendChild(modeToggle);

      // Build collapsible advanced filter drawer
      const grpSel = document.getElementById('usage-group-by');
      const srtSel = document.getElementById('usage-sort-by');

      if (grpSel && !grpSel.querySelector('option[value="severity"]')) {
        const opt = document.createElement('option');
        opt.value = 'severity';
        opt.textContent = '依嚴重度分組';
        grpSel.appendChild(opt);
      }
      if (srtSel) {
        if (!srtSel.querySelector('option[value="due"]')) {
          const optDue = document.createElement('option');
          optDue.value = 'due';
          optDue.textContent = '到期複習優先';
          srtSel.insertBefore(optDue, srtSel.firstChild);
        }
        if (!srtSel.querySelector('option[value="severity"]')) {
          const optSev = document.createElement('option');
          optSev.value = 'severity';
          optSev.textContent = '扣分與嚴重優先';
          srtSel.insertBefore(optSev, srtSel.children[1] || null);
        }
        const optRec = srtSel.querySelector('option[value="recent"]');
        if (optRec) optRec.textContent = '最新批改／加入';
        if (!sortDefaultApplied) {
          srtSel.value = 'recent';
          sortDefaultApplied = true;
        }
      }

      const advPanel = document.createElement('div');
      advPanel.id = 'eb-adv-filters';
      advPanel.className = 'eb-select-row eb-adv-filters';
      advPanel.style.display = ui.advFilterOpen ? 'grid' : 'none';

      const sevSel = document.createElement('select');
      sevSel.className = 'select';
      sevSel.id = 'eb-sev-filter';
      sevSel.innerHTML =
        '<option value="ALL">全部嚴重度</option>' +
        '<option value="high">高危</option>' +
        '<option value="mid">中度</option>' +
        '<option value="low">輕微</option>';

      const unitSel = document.createElement('select');
      unitSel.className = 'select';
      unitSel.id = 'eb-unit-filter';
      unitSel.innerHTML = '<option value="ALL">全部單元</option>';

      advPanel.appendChild(sevSel);
      advPanel.appendChild(unitSel);
      if (grpSel) advPanel.appendChild(grpSel);
      if (srtSel) advPanel.appendChild(srtSel);

      // Move action buttons beside chip row nicely
      const srsRow = document.getElementById('usage-srs-filter');
      if (srsRow && srsRow.parentElement) {
        const chipBar = srsRow.parentElement;
        chipBar.classList.add('eb-chip-bar');
        const btnAdd = document.getElementById('btn-add-usage');
        const rightAct = document.createElement('div');
        rightAct.className = 'eb-chip-actions';

        const advBtn = document.createElement('button');
        advBtn.type = 'button';
        advBtn.id = 'btn-eb-adv-toggle';
        advBtn.className = `btn btn-sm eb-btn-adv ${ui.advFilterOpen ? 'is-open' : ''}`;
        advBtn.innerHTML = '篩選 / 排序<span class="eb-adv-dot" id="eb-adv-dot"></span>';
        rightAct.appendChild(advBtn);

        if (btnAdd) {
          btnAdd.textContent = '+ 新增';
          rightAct.appendChild(btnAdd);
        }
        chipBar.appendChild(rightAct);
        chipBar.insertAdjacentElement('afterend', advPanel);
      } else {
        row.insertAdjacentElement('afterend', advPanel);
      }
    }

    // 6. Add "新批改" & "今日到期" chips to #usage-srs-filter
    const srsRow = document.getElementById('usage-srs-filter');
    if (srsRow) {
      const allChip = srsRow.querySelector('[data-usrs="all"]');
      if (allChip) allChip.textContent = '全部';
      if (!srsRow.querySelector('[data-usrs="due"]')) {
        const dueChip = document.createElement('button');
        dueChip.className = 'chip';
        dueChip.dataset.usrs = 'due';
        dueChip.textContent = '今日到期';
        if (allChip && allChip.nextSibling) srsRow.insertBefore(dueChip, allChip.nextSibling);
        else srsRow.appendChild(dueChip);
      }
      if (!srsRow.querySelector('[data-usrs="unread"]')) {
        const unChip = document.createElement('button');
        unChip.className = 'chip eb-chip-unread';
        unChip.dataset.usrs = 'unread';
        unChip.innerHTML = '<span class="eb-inline-dot"></span>新批改';
        if (allChip && allChip.nextSibling) srsRow.insertBefore(unChip, allChip.nextSibling);
        else srsRow.insertBefore(unChip, srsRow.firstChild);
      }
    }

    // 7. Add Result Meta / Export Strip & Unread Clean-Log Strip right before #usage-list
    const usageList = document.getElementById('usage-list');
    if (usageList && !document.getElementById('eb-result-meta')) {
      const cleanNotice = document.createElement('div');
      cleanNotice.id = 'eb-clean-unread-strip';
      cleanNotice.className = 'eb-clean-unread-strip';
      cleanNotice.style.display = 'none';
      usageList.parentElement.insertBefore(cleanNotice, usageList);

      const meta = document.createElement('div');
      meta.id = 'eb-result-meta';
      meta.className = 'eb-result-meta';
      usageList.parentElement.insertBefore(meta, usageList);
    }

    // 8. Enhance #panel-typos filter card with search + sort + mark-read bar
    const typoList = document.getElementById('typo-list');
    if (typoList && !document.getElementById('eb-typo-search')) {
      const typoCard = typoList.previousElementSibling;
      if (typoCard) {
        const extra = document.createElement('div');
        extra.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; align-items:center;';
        extra.innerHTML =
          '<div class="eb-search-wrap">' +
          '<input class="input" id="eb-typo-search" placeholder="搜尋拼字、錯誤寫法或例句..." />' +
          '<button type="button" class="eb-search-clear" id="btn-eb-typo-clear" title="清除搜尋">×</button>' +
          '</div>' +
          '<select class="select" id="eb-typo-sort" style="width:auto; min-height:36px; padding:6px 8px; font-size:0.8rem;">' +
          '<option value="mistakes">錯最多次優先</option>' +
          '<option value="recent">最新錯誤優先</option>' +
          '<option value="alpha">字母 A→Z</option>' +
          '<option value="streak">連對進度優先</option>' +
          '</select>';
        typoCard.appendChild(extra);
      }
      if (!document.getElementById('eb-typo-unread-strip')) {
        const tStrip = document.createElement('div');
        tStrip.id = 'eb-typo-unread-strip';
        tStrip.className = 'eb-due-strip eb-typo-unread-strip';
        tStrip.style.display = 'none';
        typoList.parentElement.insertBefore(tStrip, typoList);
      }
    }

    // 9. Inject 3rd panel #panel-quick ("快速複習", a1 + b2)
    if (!document.getElementById('panel-quick')) {
      const pq = document.createElement('div');
      pq.id = 'panel-quick';
      pq.style.cssText = 'display:none; flex-direction:column; gap:10px;';
      pq.innerHTML = `
        <div class="card eb-quick-bar-card">
          <div class="eb-quick-top-row">
            <div class="scroll-row" id="eb-quick-threshold-row">
              <button type="button" class="chip" data-qth="all_done">全句已精通</button>
              <button type="button" class="chip" data-qth="no_hard">無「還不熟」</button>
              <button type="button" class="chip" data-qth="due_done">達標且到期保溫</button>
            </div>
            <div class="eb-mode-toggle" id="eb-quick-display-toggle">
              <button type="button" class="eb-mode-btn" data-qdisp="card">單句卡</button>
              <button type="button" class="eb-mode-btn" data-qdisp="list">列表快覽</button>
            </div>
          </div>
          <div class="eb-quick-sub-hint">
            <span id="eb-quick-count-hint" class="faint"></span>
            <span class="eb-quick-kbd-hint">快捷鍵：Space 翻面 · 1/2/3 評分 · ←/→ 換句</span>
          </div>
        </div>
        <div id="eb-quick-stage"></div>`;
      view.appendChild(pq);
    }

    ensureUndoBar();
    return true;
  }


  /* -------------------------------------------------------------------
     Filtering & Sorting helpers
     ------------------------------------------------------------------- */
  function getFilteredUsages(opts = {}) {
    const keepSession = !!opts.keepSession;
    const bridge = B();
    const state = bridge.getState();
    const ui = loadUiState(state);
    const now = Date.now();
    const kwEl = document.getElementById('usage-search');
    const kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
    const srtEl = document.getElementById('usage-sort-by');
    const srt = srtEl ? srtEl.value : 'recent';

    let unreadUsageIds = null;
    if (usageSrsFilter === 'unread') {
      const st = computeUnreadStats(state);
      const { qById, qByZh } = buildQuestionMaps(state);
      const zhToKey = new Map();
      const resolveUKey = u => {
        const zk = normZhKey(u.zh);
        if (u.qId && qById.has(u.qId)) { const k = `q:${u.qId}`; if (zk) zhToKey.set(zk, k); return k; }
        if (zk && qByZh.has(zk)) { const k = `q:${qByZh.get(zk).id}`; zhToKey.set(zk, k); return k; }
        if (u.qId) { const k = `q:${u.qId}`; if (zk) zhToKey.set(zk, k); return k; }
        if (zk) { if (zhToKey.has(zk)) return zhToKey.get(zk); const k = `z:${zk}`; zhToKey.set(zk, k); return k; }
        return `m:${u.id}`;
      };
      state.usages.forEach(u => { if (u.qId) resolveUKey(u); });
      unreadUsageIds = new Set();
      state.usages.forEach(u => {
        if (st.unreadUsageKeys.has(resolveUKey(u))) unreadUsageIds.add(u.id);
      });
    }

    const list = state.usages.map(normalizeUsageItem).filter(u => {
      if (keepSession && sessionKeepIds.has(u.id)) return true;
      if (usageCatFilter !== 'ALL' && (u.category || '其他') !== usageCatFilter) return false;
      if (usageSevFilter !== 'ALL' && u.severity !== usageSevFilter) return false;
      if (usageUnitFilter !== 'ALL' && (u.unit || '未標註') !== usageUnitFilter) return false;
      if (usageSrsFilter === 'unread' && (!unreadUsageIds || !unreadUsageIds.has(u.id))) return false;
      if (usageSrsFilter === 'due' && !isUsageDue(u, now)) return false;
      if (usageSrsFilter !== 'all' && usageSrsFilter !== 'due' && usageSrsFilter !== 'unread' && u.srs !== usageSrsFilter) return false;
      if (kw) {
        const hay = `${u.zh || ''} ${u.snippet || ''} ${u.correction || ''} ${u.note || ''} ${u.category || ''} ${u.unit || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (srt === 'due') {
        const ad = isUsageDue(a, now) ? 0 : 1;
        const bd = isUsageDue(b, now) ? 0 : 1;
        if (ad !== bd) return ad - bd;
        const at = a.nextReviewAt || 0;
        const bt = b.nextReviewAt || 0;
        if (at !== bt) return at - bt;
        return (b.count - a.count);
      }
      if (srt === 'severity') {
        const sr = (SEV_META[a.severity]?.rank ?? 2) - (SEV_META[b.severity]?.rank ?? 2);
        if (sr !== 0) return sr;
        if ((b.deduct || 0) !== (a.deduct || 0)) return (b.deduct || 0) - (a.deduct || 0);
        return b.count - a.count;
      }
      if (srt === 'recent') return (b.updatedAt || 0) - (a.updatedAt || 0);
      if (srt === 'srs') {
        const r = (SRS_RANK[a.srs] ?? 0) - (SRS_RANK[b.srs] ?? 0);
        if (r !== 0) return r;
        return b.count - a.count;
      }
      return (b.count - a.count) || ((b.updatedAt || 0) - (a.updatedAt || 0));
    });

    return list;
  }

  function syncUnitOptions() {
    const unitSel = document.getElementById('eb-unit-filter');
    if (!unitSel) return;
    const state = B().getState();
    const units = Array.from(new Set(state.usages.map(u => u.unit || '未標註'))).sort();
    if (usageUnitFilter !== 'ALL' && !units.includes(usageUnitFilter)) usageUnitFilter = 'ALL';
    const prev = usageUnitFilter;
    unitSel.innerHTML =
      '<option value="ALL">全部單元</option>' +
      units.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
    unitSel.value = prev;
  }

  function syncSrsChipUI() {
    document.querySelectorAll('#usage-srs-filter .chip').forEach(c => {
      c.classList.toggle('active', c.dataset.usrs === usageSrsFilter);
    });
  }

  function syncModeUI() {
    const ui = loadUiState(B().getState());
    document.querySelectorAll('#eb-mode-toggle .eb-mode-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.ebMode === ui.viewMode);
    });
    const advDot = document.getElementById('eb-adv-dot');
    const grpEl = document.getElementById('usage-group-by');
    const srtEl = document.getElementById('usage-sort-by');
    const hasAdv = usageSevFilter !== 'ALL' || usageUnitFilter !== 'ALL' || (grpEl && grpEl.value !== 'sentence') || (srtEl && srtEl.value !== 'recent');
    if (advDot) advDot.classList.toggle('show', hasAdv);
  }

  function switchErrTab(tab) {
    activeTab = (tab === 'typos' || tab === 'quick') ? tab : 'usage';
    clearSessionLock();
    document.querySelectorAll('#view-errors .seg-tab').forEach(x => {
      x.classList.toggle('active', x.dataset.errtab === activeTab);
    });
    const pu = document.getElementById('panel-usage');
    const pt = document.getElementById('panel-typos');
    const pq = document.getElementById('panel-quick');
    if (pu) pu.style.display = activeTab === 'usage' ? 'flex' : 'none';
    if (pt) pt.style.display = activeTab === 'typos' ? 'flex' : 'none';
    if (pq) pq.style.display = activeTab === 'quick' ? 'flex' : 'none';
    if (activeTab === 'usage' && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(autoResizeAllNotes);
    }
    if (activeTab === 'quick') {
      renderQuickReview(true);
    }
  }

  /* -------------------------------------------------------------------
     Mark-read helpers (c2: ONLY clears current tab, with 5s Undo)
     ------------------------------------------------------------------- */
  function markCurrentTabRead() {
    const bridge = B();
    const state = bridge.getState();
    const ui = loadUiState(state);
    const st = computeUnreadStats(state);

    if (activeTab === 'usage') {
      if (!st.unreadUsageTotal) return;
      const prevSeen = ui.lastSeenUsageImportAt;
      const prevRead = { ...ui.readSentences };
      const targetTs = Math.max(prevSeen, st.maxUsageLogTs, Date.now());
      ui.lastSeenUsageImportAt = targetTs;
      st.unreadUsageKeys.forEach(k => { ui.readSentences[k] = targetTs; });
      st.unreadCleanLogs.forEach(item => { ui.readSentences[item.key] = targetTs; });
      saveUiState();
      if (usageSrsFilter === 'unread') usageSrsFilter = 'all';
      syncSrsChipUI();
      renderUsageNotebook();
      showUndoBar(`已將本頁 ${st.unreadUsageTotal} 句新批改標為已讀`, () => {
        ui.lastSeenUsageImportAt = prevSeen;
        ui.readSentences = prevRead;
        saveUiState();
        renderUsageNotebook();
      });
    } else if (activeTab === 'typos') {
      if (!st.unreadTypoTotal) return;
      const prevSeen = ui.lastSeenTypoImportAt;
      const prevRead = { ...ui.readTypos };
      const targetTs = Math.max(prevSeen, st.maxTypoLogTs, Date.now());
      ui.lastSeenTypoImportAt = targetTs;
      st.unreadTypoKeys.forEach(k => { ui.readTypos[k] = targetTs; });
      saveUiState();
      renderTypoBoard();
      showUndoBar(`已將 ${st.unreadTypoTotal} 筆新拼字標為已讀`, () => {
        ui.lastSeenTypoImportAt = prevSeen;
        ui.readTypos = prevRead;
        saveUiState();
        renderTypoBoard();
      });
    }
  }

  function markSentenceRead(sentKey, latestImportAt) {
    if (!sentKey || !latestImportAt) return false;
    const ui = loadUiState(B().getState());
    const seen = Math.max(Number(ui.lastSeenUsageImportAt) || 0, Number(ui.readSentences?.[sentKey]) || 0);
    if (latestImportAt <= seen) return false;
    ui.readSentences[sentKey] = latestImportAt;
    saveUiState();
    return true;
  }

  function markTypoRead(tk, latestTs) {
    if (!tk || !latestTs) return false;
    const ui = loadUiState(B().getState());
    const seen = Math.max(Number(ui.lastSeenTypoImportAt) || 0, Number(ui.readTypos?.[tk]) || 0);
    if (latestTs <= seen) return false;
    ui.readTypos[tk] = latestTs;
    saveUiState();
    return true;
  }

  /* -------------------------------------------------------------------
     Render Compact Stat Strip, Mastery Bar & Slim Due/Unread Strip
     ------------------------------------------------------------------- */
  function renderSummary() {
    const state = B().getState();
    const now = Date.now();
    const usages = state.usages.map(normalizeUsageItem);
    const typos = Object.values(state.typos || {}).map(normalizeTypoItem);
    const unread = syncNavAndTabDots(computeUnreadStats(state));

    const dueCount = usages.filter(u => isUsageDue(u, now)).length;
    const hardCount = usages.filter(u => u.srs === 'hard').length;
    const midCount = usages.filter(u => u.srs === 'mid').length;
    const doneCount = usages.filter(u => u.srs === 'done').length;
    const activeTypoCount = typos.filter(t => t.status !== 'cleared').length;
    const totalU = usages.length;
    const masteryPct = totalU ? Math.round((doneCount / totalU) * 100) : 0;

    // Update compact top strip
    const strip = document.getElementById('eb-stat-strip');
    if (strip) {
      strip.innerHTML = `
        <button type="button" class="eb-stat-pill is-due ${activeTab === 'usage' && usageSrsFilter === 'due' ? 'is-active' : ''}" data-eb-kpi="due">
          <span class="eb-sp-lbl">到期</span><strong class="eb-sp-num">${dueCount}</strong>
        </button>
        <button type="button" class="eb-stat-pill is-hard ${activeTab === 'usage' && usageSrsFilter === 'hard' ? 'is-active' : ''}" data-eb-kpi="hard">
          <span class="eb-sp-lbl">不熟</span><strong class="eb-sp-num">${hardCount}</strong>
        </button>
        <button type="button" class="eb-stat-pill is-typo ${activeTab === 'typos' ? 'is-active' : ''}" data-eb-kpi="typos">
          <span class="eb-sp-lbl">拼字</span><strong class="eb-sp-num">${activeTypoCount}</strong>
        </button>
        <button type="button" class="eb-stat-pill is-done ${activeTab === 'quick' ? 'is-active' : ''}" data-eb-kpi="quick" title="前往快速複習">
          <span class="eb-sp-lbl">熟練</span><strong class="eb-sp-num">${masteryPct}%</strong>
        </button>`;
      strip.querySelectorAll('[data-eb-kpi]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.ebKpi;
          if (mode === 'typos') {
            switchErrTab('typos');
            renderTypoBoard();
          } else if (mode === 'quick') {
            switchErrTab('quick');
          } else {
            clearSessionLock();
            switchErrTab('usage');
            usageSrsFilter = usageSrsFilter === mode ? 'all' : mode;
            syncSrsChipUI();
            renderUsageNotebook();
          }
          renderSummary();
        });
      });
    }

    // Update slim 4px mastery bar
    const mastery = document.getElementById('eb-mastery-wrap');
    if (mastery) {
      const hPct = totalU ? (hardCount / totalU) * 100 : 0;
      const mPct = totalU ? (midCount / totalU) * 100 : 0;
      const dPct = totalU ? (doneCount / totalU) * 100 : 0;
      mastery.innerHTML = `
        <div class="eb-mastery-bar" title="還不熟 ${hardCount} / 有點印象 ${midCount} / 已精通 ${doneCount}">
          <div class="eb-mastery-seg seg-hard" style="width:${hPct.toFixed(1)}%"></div>
          <div class="eb-mastery-seg seg-mid" style="width:${mPct.toFixed(1)}%"></div>
          <div class="eb-mastery-seg seg-done" style="width:${dPct.toFixed(1)}%"></div>
        </div>`;
    }

    // Update "新批改" chip dot/label inside usage filter row
    const unChip = document.querySelector('#usage-srs-filter [data-usrs="unread"]');
    if (unChip) {
      unChip.innerHTML = unread.unreadUsageTotal > 0
        ? `<span class="eb-inline-dot show"></span>新批改 ${unread.unreadUsageTotal}`
        : '新批改';
      unChip.style.display = (unread.unreadUsageTotal > 0 || usageSrsFilter === 'unread') ? 'inline-flex' : 'none';
    }

    // Update slim due/unread strip on Usage panel
    const banner = document.getElementById('eb-due-banner');
    if (banner) {
      const showDue = dueCount > 0;
      const showUnread = unread.unreadUsageTotal > 0;
      if (!showDue && !showUnread) {
        banner.style.display = 'none';
      } else {
        banner.style.display = 'flex';
        const parts = [];
        if (showUnread) parts.push(`<span class="eb-ds-item"><span class="eb-inline-dot show"></span>新批改 <strong>${unread.unreadUsageTotal}</strong> 句</span>`);
        if (showDue) parts.push(`<span class="eb-ds-item">今日到期 <strong>${dueCount}</strong> 筆</span>`);
        banner.innerHTML = `
          <div class="eb-ds-left">${parts.join('<span class="eb-ds-sep">·</span>')}</div>
          <div class="eb-ds-actions">
            ${showUnread ? `<button type="button" class="eb-link-btn" id="btn-eb-filter-unread">${usageSrsFilter === 'unread' ? '顯示全部' : '只看新批改'}</button>` : ''}
            ${showDue ? `<button type="button" class="eb-link-btn" id="btn-eb-banner-filter">${usageSrsFilter === 'due' ? '顯示全部' : '只看到期'}</button>` : ''}
            ${showUnread ? `<button type="button" class="eb-link-btn eb-link-markread" id="btn-eb-mark-usage-read">標記本頁已讀</button>` : ''}
          </div>`;
        const bUnread = banner.querySelector('#btn-eb-filter-unread');
        if (bUnread) bUnread.addEventListener('click', () => {
          clearSessionLock();
          usageSrsFilter = usageSrsFilter === 'unread' ? 'all' : 'unread';
          syncSrsChipUI();
          renderUsageNotebook();
        });
        const bDue = banner.querySelector('#btn-eb-banner-filter');
        if (bDue) bDue.addEventListener('click', () => {
          clearSessionLock();
          usageSrsFilter = usageSrsFilter === 'due' ? 'all' : 'due';
          syncSrsChipUI();
          renderUsageNotebook();
        });
        const bRead = banner.querySelector('#btn-eb-mark-usage-read');
        if (bRead) bRead.addEventListener('click', markCurrentTabRead);
      }
    }

    // Update clean (0-usage) newly graded notice inside Usage panel
    const cleanStrip = document.getElementById('eb-clean-unread-strip');
    if (cleanStrip) {
      if (unread.unreadCleanLogs.length > 0) {
        const preview = unread.unreadCleanLogs.slice(0, 2).map(x => esc((x.log.zh || '').slice(0, 18))).join('、');
        const more = unread.unreadCleanLogs.length > 2 ? ` 等 ${unread.unreadCleanLogs.length} 句` : '';
        cleanStrip.style.display = 'flex';
        cleanStrip.innerHTML = `
          <span><span class="eb-inline-dot show"></span>另有 <strong>${unread.unreadCleanLogs.length}</strong> 句新批改無用法錯題（全對或僅拼字）：${preview}${more}</span>
          <button type="button" class="eb-link-btn" id="btn-eb-clear-clean-unread">知道了</button>`;
        cleanStrip.querySelector('#btn-eb-clear-clean-unread').addEventListener('click', () => {
          const ui = loadUiState(state);
          const prevRead = { ...ui.readSentences };
          unread.unreadCleanLogs.forEach(x => { ui.readSentences[x.key] = Number(x.log.importedAt) || Date.now(); });
          saveUiState();
          renderSummary();
          showUndoBar('已標記無錯題新批改為已讀', () => {
            ui.readSentences = prevRead;
            saveUiState();
            renderSummary();
          });
        });
      } else {
        cleanStrip.style.display = 'none';
      }
    }

    // Update typo unread strip
    const tStrip = document.getElementById('eb-typo-unread-strip');
    if (tStrip) {
      if (unread.unreadTypoTotal > 0) {
        tStrip.style.display = 'flex';
        tStrip.innerHTML = `
          <div class="eb-ds-left"><span class="eb-inline-dot show"></span>新匯入拼字地雷 <strong>${unread.unreadTypoTotal}</strong> 字</div>
          <div class="eb-ds-actions"><button type="button" class="eb-link-btn eb-link-markread" id="btn-eb-mark-typo-read">標記拼字已讀</button></div>`;
        tStrip.querySelector('#btn-eb-mark-typo-read').addEventListener('click', markCurrentTabRead);
      } else {
        tStrip.style.display = 'none';
      }
    }
  }


  /* -------------------------------------------------------------------
     Render Usage / Grammar Error Notebook (Compact & Edit modes)
     ------------------------------------------------------------------- */
  function renderUsageNotebook(opts = {}) {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    const ui = loadUiState(state);
    const now = Date.now();
    const anchor = opts.anchor || null;

    state.usages.forEach(normalizeUsageItem);
    syncUnitOptions();
    syncModeUI();

    // Weakness distribution chart + collapsed summary preview
    const counts = {};
    state.usages.forEach(u => {
      const cat = u.category || '其他';
      counts[cat] = (counts[cat] || 0) + (u.count || 1);
    });
    const total = Object.values(counts).reduce((s, v) => s + v, 0) || 1;
    const sortedCats = Object.entries(counts).sort((a, b) => b[1] - a[1]);

    const weakTop = document.getElementById('eb-weak-top');
    if (weakTop) {
      if (sortedCats.length) {
        weakTop.innerHTML = sortedCats.slice(0, 2).map(([cat, c]) =>
          `<span class="eb-weak-chip ${usageCatFilter === cat ? 'active' : ''}">${esc(cat)} ${Math.round((c / total) * 100)}%</span>`
        ).join('');
      } else {
        weakTop.textContent = '尚無資料';
      }
    }

    const chart = document.getElementById('usage-weak-chart');
    if (chart) {
      chart.innerHTML = sortedCats.length
        ? sortedCats.map(([cat, c], idx) => {
            const pct = Math.round((c / total) * 100);
            const rankCls = idx === 0 ? '' : idx === 1 ? 'rank-2' : idx === 2 ? 'rank-3' : 'rank-other';
            return `<div class="wc-row ${usageCatFilter === cat ? 'active' : ''}" data-wcat="${esc(cat)}">
              <span class="wc-label">${esc(cat)}</span>
              <div class="wc-track"><div class="wc-fill ${rankCls}" style="width:${pct}%;"></div></div>
              <span class="wc-val">${pct}% (${c})</span>
            </div>`;
          }).join('')
        : '<div class="faint">尚無用法錯題資料，批改或匯入 AI 結果後將自動繪製弱點圖。</div>';
      chart.querySelectorAll('.wc-row').forEach(r => {
        r.addEventListener('click', () => {
          clearSessionLock();
          usageCatFilter = usageCatFilter === r.dataset.wcat ? 'ALL' : r.dataset.wcat;
          renderUsageNotebook();
        });
      });
    }

    const clearCatBtn = document.getElementById('btn-eb-clear-cat');
    if (clearCatBtn) clearCatBtn.style.display = usageCatFilter !== 'ALL' ? 'inline-block' : 'none';

    const masked = !!state.settings.maskUsageAnswers;
    const chkMask = document.getElementById('chk-mask-answers');
    if (chkMask) chkMask.checked = masked;

    const searchInput = document.getElementById('usage-search');
    const clearSearchBtn = document.getElementById('btn-eb-search-clear');
    if (clearSearchBtn && searchInput) {
      clearSearchBtn.classList.toggle('show', searchInput.value.trim().length > 0);
    }

    const isCompact = ui.viewMode === 'compact';
    const list = getFilteredUsages({ keepSession: true });
    const grpEl = document.getElementById('usage-group-by');
    const grp = grpEl ? grpEl.value : 'sentence';
    const srtEl = document.getElementById('usage-sort-by');
    const srtKey = srtEl ? srtEl.value : 'recent';

    // Result meta bar
    const metaEl = document.getElementById('eb-result-meta');
    if (metaEl) {
      const catText = usageCatFilter !== 'ALL' ? ` · 類別「${esc(usageCatFilter)}」` : '';
      const keptCount = sessionKeepIds.size;
      metaEl.innerHTML = `
        <span>顯示 <strong>${list.length}</strong> / ${state.usages.length} 筆${catText}${keptCount ? ` · <button type="button" class="eb-link-btn" id="btn-eb-apply-refilter" title="清除暫留並依目前篩選重排">暫留 ${keptCount}（重篩）</button>` : ''}</span>
        <span class="eb-mini-actions">
          ${masked && list.length ? `<button type="button" class="eb-link-btn" id="btn-eb-toggle-reveal">${manualRevealAll ? '全部遮蓋' : '全部揭曉'}</button>` : ''}
          ${grp === 'sentence' && list.length ? `<button type="button" class="eb-link-btn" id="btn-eb-expand-all">展開</button><button type="button" class="eb-link-btn" id="btn-eb-collapse-all">收合</button>` : ''}
          ${state.usages.length ? `<button type="button" class="eb-link-btn" id="btn-eb-export-csv">CSV</button>` : ''}
          ${state.usages.length ? `<button type="button" class="eb-link-btn" id="btn-eb-export-md">MD</button>` : ''}
          ${hasActiveUsageFilters() ? `<button type="button" class="eb-link-btn" id="btn-eb-reset-filters">重設</button>` : ''}
        </span>`;

      const rfBtn = metaEl.querySelector('#btn-eb-apply-refilter');
      if (rfBtn) rfBtn.addEventListener('click', () => { clearSessionLock(); renderUsageNotebook(); });
      const revBtn = metaEl.querySelector('#btn-eb-toggle-reveal');
      if (revBtn) revBtn.addEventListener('click', () => { manualRevealAll = !manualRevealAll; renderUsageNotebook(); });
      const csvBtn = metaEl.querySelector('#btn-eb-export-csv');
      if (csvBtn) csvBtn.addEventListener('click', () => exportUsagesCSV(getFilteredUsages({ keepSession: false })));
      const mdBtn = metaEl.querySelector('#btn-eb-export-md');
      if (mdBtn) mdBtn.addEventListener('click', () => exportUsagesMD(getFilteredUsages({ keepSession: false })));
      const rstBtn = metaEl.querySelector('#btn-eb-reset-filters');
      if (rstBtn) rstBtn.addEventListener('click', resetUsageFilters);
      const expBtn = metaEl.querySelector('#btn-eb-expand-all');
      if (expBtn) expBtn.addEventListener('click', () => {
        const listEl = document.getElementById('usage-list');
        if (!listEl) return;
        listEl.querySelectorAll('.eb-sent-card').forEach(d => {
          d.open = true;
          sentenceOpenState.set(d.dataset.sentKey, true);
        });
        if (!isCompact) autoResizeAllNotes();
      });
      const colBtn = metaEl.querySelector('#btn-eb-collapse-all');
      if (colBtn) colBtn.addEventListener('click', () => {
        const listEl = document.getElementById('usage-list');
        if (!listEl) return;
        listEl.querySelectorAll('.eb-sent-card').forEach(d => {
          d.open = false;
          sentenceOpenState.set(d.dataset.sentKey, false);
        });
      });
    }

    const renderCard = u => {
      const due = formatDueBadge(u, now);
      const dueNow = isUsageDue(u, now);
      const sev = SEV_META[u.severity] || SEV_META.mid;
      const shouldMask = masked && !manualRevealAll;
      const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
      const deductTxt = u.deduct > 0 ? `-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}分` : '';
      const keptTag = sessionMarkedIds.has(u.id) ? '<span class="eb-kept-tag">本次已標記</span>' : '';
      const resolvedUa = resolveUserAnswer(u);
      const snpClean = String(u.snippet || '').trim();
      const uaHasSnippet = !!(snpClean && resolvedUa && resolvedUa.toLowerCase().includes(snpClean.toLowerCase()));
      const ctxDetailsHtml = resolvedUa && !isCompact ? `
          <details class="eb-ctx-details">
            <summary>展開查看原句與錯處</summary>
            <div class="eb-ctx-body">
              <div class="eb-ctx-sentence">${highlightSnippetHtml(resolvedUa, u.snippet)}</div>
              ${(snpClean && !uaHasSnippet) ? `<div class="eb-ctx-tip">對應錯誤片段：<s>${esc(snpClean)}</s></div>` : ''}
            </div>
          </details>` : '';

      return `
        <div class="err-card sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${dueNow && u.srs !== 'done' ? 'is-due' : ''} ${sessionMarkedIds.has(u.id) ? 'is-session-marked' : ''}" data-uid="${esc(u.id)}">
          <div class="eb-card-top">
            <div class="eb-badges">
              <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
              ${u.unit ? `<span class="badge badge-topic">${esc(u.unit)}</span>` : ''}
              <span class="eb-badge-sev ${esc(u.severity)}">${sev.label}</span>
              ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}</span>` : ''}
              <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
              ${!isCompact ? `<span class="eb-badge-due ${due.cls}">${esc(due.text)}</span>` : ''}
              ${keptTag}
            </div>
            <div class="eb-card-btns">
              <button type="button" class="eb-icon-btn eb-btn-plus" data-plus-u="${esc(u.id)}" title="再錯一次">+1</button>
              <button type="button" class="eb-icon-btn" data-edit-u="${esc(u.id)}" title="編輯">編</button>
              <button type="button" class="eb-icon-btn eb-btn-del" data-del-u="${esc(u.id)}" title="刪除">刪</button>
            </div>
          </div>
          ${u.zh ? `<div class="eb-zh-quote">${esc(u.zh)}</div>` : ''}
          ${u.snippet ? `<div class="strip-wrong">${esc(u.snippet)}</div>` : ''}
          <div class="strip-right ${shouldMask ? 'masked' : ''}" data-reveal-strip="1" title="點擊遮蓋／揭曉答案">
            <span class="right-text">${esc(u.correction)}</span>
            <button type="button" class="speaker-btn" data-speak="${esc(u.correction)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
          </div>
          ${ctxDetailsHtml}
          <div class="srs-row">
            <span class="faint">掌握度：</span>
            <button type="button" class="srs-btn ${u.srs === 'hard' ? 'active-hard' : ''}" data-srs="${esc(u.id)}|hard">還不熟 (1天)</button>
            <button type="button" class="srs-btn ${u.srs === 'mid' ? 'active-mid' : ''}" data-srs="${esc(u.id)}|mid">有點印象 (3天)</button>
            <button type="button" class="srs-btn ${u.srs === 'done' ? 'active-done' : ''}" data-srs="${esc(u.id)}|done">已精通 (${doneIv}天)</button>
          </div>
          ${!isCompact ? `
          <div class="eb-schedule-meta">
            <span>上次複習：${formatShortDate(u.lastReviewedAt)}｜累計複習 ${u.reviewCount || 0} 次</span>
            <span>下次排程：${u.nextReviewAt ? formatShortDate(u.nextReviewAt) : '立即'}</span>
          </div>
          <textarea class="note-textarea" data-unote="${esc(u.id)}" placeholder="寫下文法提示、易混比較或個人記憶口訣…">${esc(u.note || '')}</textarea>` : ''}
        </div>`;
    };

    const container = document.getElementById('usage-list');
    if (!container) return;
    container.classList.toggle('eb-mode-compact', isCompact);
    container.classList.toggle('eb-mode-edit', !isCompact);

    if (!list.length) {
      container.innerHTML = `
        <div class="eb-empty">
          <p class="muted" style="margin:0;">${state.usages.length ? '沒有符合目前篩選條件的用法錯題。' : '目前還沒有用法／文法錯題，批改練習或按「+ 新增」就能開始累積。'}</p>
          ${hasActiveUsageFilters() ? '<button type="button" class="btn btn-sm btn-soft" id="btn-eb-empty-reset">清除所有篩選</button>' : ''}
        </div>`;
      const er = container.querySelector('#btn-eb-empty-reset');
      if (er) er.addEventListener('click', resetUsageFilters);
      renderSummary();
      return;
    }

    if (grp === 'none') {
      container.innerHTML = list.map(renderCard).join('');
    } else if (grp === 'sentence') {
      let groups = buildSentenceGroups(list, state, srtKey);
      // Respect locked visual order while reviewing inside current view
      if (sessionOrderKeys && sessionOrderKeys.length) {
        const idxMap = new Map(sessionOrderKeys.map((k, i) => [k, i]));
        groups.sort((a, b) => {
          const ia = idxMap.has(a.key) ? idxMap.get(a.key) : 999999;
          const ib = idxMap.has(b.key) ? idxMap.get(b.key) : 999999;
          return ia - ib;
        });
      }
      const shouldMask = masked && !manualRevealAll;
      const typosObj = state.typos || {};

      container.innerHTML = groups.map(g => {
        const isOpen = sentenceOpenState.has(g.key) ? sentenceOpenState.get(g.key) : true;
        const lv = (g.question && bridge.calcDifficulty) ? bridge.calcDifficulty(g.question) : 0;
        const lvBadge = lv ? `<span class="badge badge-l${lv}">L${lv}</span>` : '';
        const latestLog = g.logs[0] || null;
        const oldestLog = g.logs.length > 1 ? g.logs[g.logs.length - 1] : null;
        let scoreTxt = '';
        if (latestLog && latestLog.score != null) {
          const maxS = latestLog.maxScore || 4;
          scoreTxt = oldestLog && oldestLog.score != null
            ? `${oldestLog.score} → ${latestLog.score}/${maxS}`
            : `${latestLog.score}/${maxS}`;
        }
        const dueCnt = g.items.filter(x => isUsageDue(x, now)).length;
        const allDone = g.items.length > 0 && g.items.every(x => x.srs === 'done');
        const marks = [];
        g.items.forEach((u, i) => marks.push({ key: `u:${i}`, type: 'usage', text: u.snippet }));
        g.typos.forEach((t, i) => marks.push({ key: `t:${i}`, type: 'typo', text: t.wrong }));
        const hl = g.userAnswer
          ? highlightMultiHtml(g.userAnswer, marks)
          : { html: '', matchedNums: new Set(), matchedKeys: new Set(), posMap: new Map() };

        const versions = [];
        if (latestLog?.corrected) versions.push({ k: 'corrected', label: '修正版', text: latestLog.corrected });
        if (latestLog?.polished) versions.push({ k: 'polished', label: '佳句', text: latestLog.polished });
        if (g.question?.answer) versions.push({ k: 'ref', label: '參考', text: g.question.answer });
        const activeVer = versions.some(v => v.k === sentenceActiveVer.get(g.key))
          ? sentenceActiveVer.get(g.key)
          : (versions[0]?.k || '');

        const retryBtn = g.question
          ? `<button type="button" class="eb-icon-btn eb-btn-retry" data-retry-q="${esc(g.question.id)}" data-retry-zh="${esc(g.zh)}" title="帶回練習室清空草稿重練此句">重練</button>`
          : '';

        const orderedEntries = [];
        g.items.forEach((u, i) => {
          const key = `u:${i}`;
          orderedEntries.push({ kind: 'usage', key, item: u, origOrder: i, pos: hl.posMap.get(key) || null });
        });
        g.typos.forEach((t, i) => {
          const key = `t:${i}`;
          orderedEntries.push({ kind: 'typo', key, item: t, origOrder: g.items.length + i, pos: hl.posMap.get(key) || null });
        });
        orderedEntries.sort((a, b) => {
          if (a.pos && b.pos) return (a.pos.start - b.pos.start) || (a.origOrder - b.origOrder);
          if (a.pos) return -1;
          if (b.pos) return 1;
          return a.origOrder - b.origOrder;
        });

        const mixedSubHtml = orderedEntries.map((entry, idx) => {
          const num = entry.pos ? entry.pos.num : (idx + 1);
          const matched = !!entry.pos;
          if (entry.kind === 'usage') {
            const u = entry.item;
            const due = formatDueBadge(u, now);
            const sev = SEV_META[u.severity] || SEV_META.mid;
            const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
            const snpTrim = String(u.snippet || '').trim();
            const unMatchedTip = (g.userAnswer && snpTrim && snpTrim !== '(手動)' && !matched)
              ? '<span class="eb-unmatched-tip">（原句未直接比對到此片段）</span>' : '';
            const isMarked = sessionMarkedIds.has(u.id);

            if (isCompact) {
              return `
              <div class="eb-c-row sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${isMarked ? 'is-session-marked' : ''}" data-uid="${esc(u.id)}">
                <span class="eb-num-dot is-usage">${num}</span>
                <div class="eb-c-main">
                  <div class="eb-c-meta">
                    <span class="eb-c-cat">${esc(u.category || '其他')}</span>
                    ${u.count >= 2 ? `<span class="eb-c-cnt">×${u.count}</span>` : ''}
                    ${u.deduct > 0 ? `<span class="eb-c-ded">-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}</span>` : ''}
                    ${u.note ? `<span class="eb-c-note-dot" title="備註：${esc(u.note)}">✎</span>` : ''}
                    ${isMarked ? '<span class="eb-kept-tag">已標記</span>' : ''}
                    ${unMatchedTip}
                  </div>
                  <div class="eb-c-pair">
                    ${u.snippet ? `<s class="eb-c-wrong">${esc(u.snippet)}</s><span class="eb-c-arrow">→</span>` : ''}
                    <span class="eb-c-right ${shouldMask ? 'masked' : ''}" data-reveal-strip="1" title="點擊遮蓋／揭曉">
                      <span class="right-text">${esc(u.correction)}</span>
                    </span>
                    <button type="button" class="speaker-btn eb-c-spk" data-speak="${esc(u.correction)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
                  </div>
                </div>
                <div class="eb-mini-srs">
                  <button type="button" class="eb-ms-btn ${u.srs === 'hard' ? 'active-hard' : ''}" data-srs="${esc(u.id)}|hard" title="還不熟 (1天)">不熟</button>
                  <button type="button" class="eb-ms-btn ${u.srs === 'mid' ? 'active-mid' : ''}" data-srs="${esc(u.id)}|mid" title="有點印象 (3天)">印象</button>
                  <button type="button" class="eb-ms-btn ${u.srs === 'done' ? 'active-done' : ''}" data-srs="${esc(u.id)}|done" title="已精通 (${doneIv}天)">精通</button>
                </div>
              </div>`;
            }

            return `
            <div class="eb-sub-err sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${isMarked ? 'is-session-marked' : ''}" data-uid="${esc(u.id)}">
              <div class="eb-card-top">
                <div class="eb-badges">
                  <span class="eb-num-dot is-usage">${num}</span>
                  <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
                  <span class="eb-badge-sev ${esc(u.severity)}">${sev.label}</span>
                  ${u.deduct > 0 ? `<span class="eb-badge-deduct">-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}分</span>` : ''}
                  <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
                  <span class="eb-badge-due ${due.cls}">${esc(due.text)}</span>
                  ${isMarked ? '<span class="eb-kept-tag">本次已標記</span>' : ''}
                  ${unMatchedTip}
                </div>
                <div class="eb-card-btns">
                  <button type="button" class="eb-icon-btn eb-btn-plus" data-plus-u="${esc(u.id)}" title="再錯一次（次數+1 並排入今日複習）">+1</button>
                  <button type="button" class="eb-icon-btn" data-edit-u="${esc(u.id)}" title="編輯這筆錯題">編</button>
                  <button type="button" class="eb-icon-btn eb-btn-del" data-del-u="${esc(u.id)}" title="刪除">刪</button>
                </div>
              </div>
              ${u.snippet ? `<div class="strip-wrong">${esc(u.snippet)}</div>` : ''}
              <div class="strip-right ${shouldMask ? 'masked' : ''}" data-reveal-strip="1" title="點擊遮蓋／揭曉答案">
                <span class="right-text">${esc(u.correction)}</span>
                <button type="button" class="speaker-btn" data-speak="${esc(u.correction)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              </div>
              <div class="srs-row">
                <span class="faint">掌握度：</span>
                <button type="button" class="srs-btn ${u.srs === 'hard' ? 'active-hard' : ''}" data-srs="${esc(u.id)}|hard">還不熟 (1天)</button>
                <button type="button" class="srs-btn ${u.srs === 'mid' ? 'active-mid' : ''}" data-srs="${esc(u.id)}|mid">有點印象 (3天)</button>
                <button type="button" class="srs-btn ${u.srs === 'done' ? 'active-done' : ''}" data-srs="${esc(u.id)}|done">已精通 (${doneIv}天)</button>
              </div>
              <textarea class="note-textarea" data-unote="${esc(u.id)}" placeholder="寫下文法提示或記憶口訣…">${esc(u.note || '')}</textarea>
            </div>`;
          }

          // Typo chip inside mixed-order list + quick ✓ button (e1)
          const t = entry.item;
          const wrongTrim = String(t.wrong || '').trim();
          const unMatchedTip = (g.userAnswer && wrongTrim && wrongTrim !== '(手動)' && !matched)
            ? '<span class="eb-unmatched-tip">（原句未直接比對到此片段）</span>' : '';
          const storedT = t.key ? typosObj[t.key] : null;
          let quickTypoBtn = '';
          if (storedT) {
            const normT = normalizeTypoItem(storedT);
            const isCleared = normT.status === 'cleared';
            const streak = Math.min(2, normT.correctStreak || 0);
            quickTypoBtn = isCleared
              ? `<button type="button" class="eb-typo-ok-btn is-cleared" data-t-chip-reset="${esc(t.key)}" title="已解除地雷（點此放回危險區）">已✓</button>`
              : `<button type="button" class="eb-typo-ok-btn" data-t-chip-check="${esc(t.key)}" title="標記拼對 +1（目前連對 ${streak}/2，滿 2 次自動解除）">✓ ${streak}/2</button>`;
          }
          return `
          <div class="eb-typo-row eb-typo-mixed-row">
            <div class="eb-typo-chip">
              <span class="eb-num-dot is-typo">${num}</span>
              ${t.wrong ? `<s class="eb-typo-wrong">${esc(t.wrong)}</s> →` : ''}
              <strong>${esc(t.correct)}</strong>
              ${t.meaning ? `<span class="muted">${esc(t.meaning)}</span>` : ''}
              <button type="button" class="speaker-btn" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              ${quickTypoBtn}
            </div>
            ${unMatchedTip}
          </div>`;
        }).join('');

        const histHtml = (!isCompact && g.logs.length > 1) ? `
          <details class="eb-ctx-details">
            <summary>歷次作答與得分紀錄（共 ${g.logs.length} 次）</summary>
            <div class="eb-hist-list">
              ${g.logs.map(l => `
                <div class="eb-hist-item">
                  <span class="faint">${formatShortDate(l.importedAt)}｜${l.score ?? '-'} / ${l.maxScore || 4}</span>
                  <div>${esc(l.userAnswer || '')}</div>
                  ${l.corrected ? `<div class="muted">→ ${esc(l.corrected)}</div>` : ''}
                </div>`).join('')}
            </div>
          </details>` : '';

        return `
          <details class="eb-sent-card ${isCompact ? 'is-compact' : ''} ${allDone ? 'is-all-done' : ''}" data-sent-key="${esc(g.key)}" data-import-ts="${g.latestImportAt || 0}" ${isOpen ? 'open' : ''}>
            <summary class="eb-sent-summary">
              <div class="eb-sent-head">
                <div class="eb-badges">
                  ${g.hasUnread ? '<span class="eb-card-dot" title="新批改未讀"></span>' : ''}
                  ${lvBadge}
                  ${g.unit ? `<span class="badge badge-topic">${esc(g.unit)}</span>` : ''}
                  ${scoreTxt ? `<span class="eb-score-pill">${esc(scoreTxt)}</span>` : ''}
                  <span class="eb-err-count">錯點 ${g.items.length + g.typos.length}${g.typos.length ? `（拼${g.typos.length}）` : ''}</span>
                  ${dueCnt ? `<span class="eb-badge-due is-due">到期 ${dueCnt}</span>` : (allDone ? '<span class="eb-badge-due due-later">已精通</span>' : '')}
                </div>
                <div class="eb-card-btns">${retryBtn}</div>
              </div>
              <div class="eb-sent-zh">${esc(g.zh || '（手動新增項目）')}</div>
            </summary>
            <div class="eb-sent-body">
              ${hl.html ? `<div class="eb-sent-orig"><span class="eb-sec-label">你的作答</span><div class="eb-ctx-sentence">${hl.html}</div></div>` : ''}
              ${versions.length ? `
                <div class="eb-ver-wrap">
                  <div class="eb-ver-tabs">
                    ${versions.map(v => `<button type="button" class="eb-ver-tab ${v.k === activeVer ? 'active' : ''}" data-ver-key="${esc(g.key)}" data-ver-k="${v.k}">${v.label}</button>`).join('')}
                  </div>
                  ${versions.map(v => `
                    <div class="eb-ver-panel strip-right ${v.k === activeVer ? 'is-shown' : ''} ${shouldMask ? 'masked' : ''}" data-ver-panel="${esc(g.key)}|${v.k}" data-reveal-strip="1" title="點擊遮蓋／揭曉答案">
                      <span class="right-text">${esc(v.text)}</span>
                      <button type="button" class="speaker-btn" data-speak="${esc(v.text)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
                    </div>`).join('')}
                </div>` : ''}
              ${g.hiddenSiblingCount ? `<div class="eb-hidden-note">另有 ${g.hiddenSiblingCount} 筆同句錯題被目前篩選隱藏</div>` : ''}
              <div class="eb-sub-list">${mixedSubHtml}</div>
              ${histHtml}
            </div>
          </details>`;
      }).join('');
    } else {
      const map = new Map();
      list.forEach(u => {
        let k = '未分類';
        if (grp === 'category') k = u.category || '其他';
        else if (grp === 'unit') k = u.unit || '未標註';
        else if (grp === 'severity') k = SEV_META[u.severity]?.label || '中度';
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(u);
      });
      const entries = Array.from(map.entries());
      if (grp === 'severity') {
        const order = { '高危': 0, '中度': 1, '輕微': 2 };
        entries.sort((a, b) => (order[a[0]] ?? 9) - (order[b[0]] ?? 9));
      }
      container.innerHTML = entries.map(([k, arr]) => `
        <details class="group-accordion" open>
          <summary>
            <span class="eb-group-title">${esc(k)}</span>
            <span class="faint">${arr.length} 筆 · 到期 ${arr.filter(x => isUsageDue(x, now)).length} · 高危 ${arr.filter(x => x.severity === 'high').length}</span>
          </summary>
          <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:10px;">${arr.map(renderCard).join('')}</div>
        </details>`).join('');
    }

    // Bind card interactions
    container.querySelectorAll('[data-reveal-strip]').forEach(el => {
      el.addEventListener('click', ev => {
        if (ev.target.closest('.speaker-btn')) return;
        el.classList.toggle('masked');
      });
    });
    container.querySelectorAll('[data-speak]').forEach(b => {
      b.addEventListener('click', ev => {
        ev.stopPropagation();
        bridge.speakText(b.dataset.speak);
      });
    });
    container.querySelectorAll('[data-srs]').forEach(b => {
      b.addEventListener('click', () => {
        const [id, lv] = b.dataset.srs.split('|');
        const it = state.usages.find(x => x.id === id);
        if (!it) return;

        // Lock current card order before mutating so nothing jumps!
        if (grp === 'sentence' && !sessionOrderKeys) {
          sessionOrderKeys = Array.from(container.querySelectorAll('.eb-sent-card')).map(el => el.dataset.sentKey);
        }
        const sentCard = b.closest('.eb-sent-card');
        const sentKey = sentCard ? sentCard.dataset.sentKey : null;
        const sentImportTs = sentCard ? (Number(sentCard.dataset.importTs) || 0) : 0;
        const anc = captureAnchor(sentKey ? `.eb-sent-card[data-sent-key="${cssEsc(sentKey)}"]` : `[data-uid="${cssEsc(id)}"]`);

        const prevSnap = {
          srs: it.srs,
          reviewCount: it.reviewCount || 0,
          lastReviewedAt: it.lastReviewedAt || null,
          nextReviewAt: it.nextReviewAt || null
        };
        const prevKept = sessionKeepIds.has(id);
        const prevMarked = sessionMarkedIds.has(id);

        const days = applySrsUpdate(it, lv, true);
        sessionKeepIds.add(id);
        sessionMarkedIds.add(id);
        if (sentKey && sentImportTs) markSentenceRead(sentKey, sentImportTs);

        renderUsageNotebook({ anchor: anc });
        showUndoBar(`已標記「${SRS_LABEL[lv]}」（${days} 天後）`, () => {
          const restoreAnc = captureAnchor(sentKey ? `.eb-sent-card[data-sent-key="${cssEsc(sentKey)}"]` : `[data-uid="${cssEsc(id)}"]`);
          Object.assign(it, prevSnap);
          if (!prevKept) sessionKeepIds.delete(id);
          if (!prevMarked) sessionMarkedIds.delete(id);
          bridge.commitSave();
          renderUsageNotebook({ anchor: restoreAnc });
        });
      });
    });

    // Quick typo checkmark inside mixed sentence list (e1)
    container.querySelectorAll('[data-t-chip-check]').forEach(b => {
      b.addEventListener('click', ev => {
        ev.stopPropagation();
        const tk = b.dataset.tChipCheck;
        const t = state.typos[tk];
        if (!t) return;
        const sentCard = b.closest('.eb-sent-card');
        const anc = sentCard ? captureAnchor(`.eb-sent-card[data-sent-key="${cssEsc(sentCard.dataset.sentKey)}"]`) : null;
        const prev = { status: t.status, correctStreak: t.correctStreak || 0, lastReviewedAt: t.lastReviewedAt || null, updatedAt: t.updatedAt };
        normalizeTypoItem(t);
        t.correctStreak = Math.min(2, (t.correctStreak || 0) + 1);
        t.lastReviewedAt = Date.now();
        const cleared = t.correctStreak >= 2;
        if (cleared) t.status = 'cleared';
        const impMap = getTypoLatestImportMap(state);
        if (impMap.has(tk)) markTypoRead(tk, impMap.get(tk));
        bridge.commitSave();
        renderUsageNotebook({ anchor: anc });
        showUndoBar(
          cleared ? `「${t.correct}」連對 2/2，已解除地雷` : `「${t.correct}」連對 ${t.correctStreak}/2`,
          () => {
            Object.assign(t, prev);
            bridge.commitSave();
            renderUsageNotebook({ anchor: anc });
          }
        );
      });
    });
    container.querySelectorAll('[data-t-chip-reset]').forEach(b => {
      b.addEventListener('click', ev => {
        ev.stopPropagation();
        const tk = b.dataset.tChipReset;
        const t = state.typos[tk];
        if (!t) return;
        const sentCard = b.closest('.eb-sent-card');
        const anc = sentCard ? captureAnchor(`.eb-sent-card[data-sent-key="${cssEsc(sentCard.dataset.sentKey)}"]`) : null;
        const prev = { status: t.status, correctStreak: t.correctStreak || 0, updatedAt: t.updatedAt };
        t.status = 'danger';
        t.correctStreak = 0;
        bridge.commitSave();
        renderUsageNotebook({ anchor: anc });
        showUndoBar(`已將「${t.correct}」放回危險區`, () => {
          Object.assign(t, prev);
          bridge.commitSave();
          renderUsageNotebook({ anchor: anc });
        });
      });
    });

    container.querySelectorAll('[data-plus-u]').forEach(b => {
      b.addEventListener('click', () => {
        const it = state.usages.find(x => x.id === b.dataset.plusU);
        if (!it) return;
        const anc = captureAnchor(`[data-uid="${cssEsc(it.id)}"]`);
        const prev = { count: it.count, srs: it.srs, severity: it.severity, nextReviewAt: it.nextReviewAt };
        it.count = (Number(it.count) || 1) + 1;
        it.srs = 'hard';
        it.nextReviewAt = Date.now();
        if (it.count >= 3) it.severity = 'high';
        else if (it.count === 2 && it.severity === 'low') it.severity = 'mid';
        bridge.commitSave();
        renderUsageNotebook({ anchor: anc });
        showUndoBar(`錯誤次數 +1（目前 ×${it.count}）`, () => {
          Object.assign(it, prev);
          bridge.commitSave();
          renderUsageNotebook({ anchor: anc });
        });
      });
    });
    container.querySelectorAll('[data-edit-u]').forEach(b => {
      b.addEventListener('click', () => {
        const it = state.usages.find(x => x.id === b.dataset.editU);
        if (it) openUsageModal(it);
      });
    });
    container.querySelectorAll('[data-del-u]').forEach(b => {
      b.addEventListener('click', () => {
        const it = state.usages.find(x => x.id === b.dataset.delU);
        if (!it) return;
        bridge.openModal('確認刪除這筆錯題？', `
          <p class="muted" style="margin:0 0 10px;">確定要刪除 <strong>[${esc(it.category)}]</strong>「${esc(it.correction.slice(0, 60))}」嗎？</p>
          <div class="btn-row" style="justify-content:flex-end;">
            <button type="button" class="btn" id="eb-del-no">取消</button>
            <button type="button" class="btn btn-danger" id="eb-del-ok">刪除</button>
          </div>`, () => {
          document.getElementById('eb-del-no').addEventListener('click', bridge.closeModal);
          document.getElementById('eb-del-ok').addEventListener('click', () => {
            state.usages = state.usages.filter(x => x.id !== it.id);
            bridge.commitSave();
            bridge.closeModal();
            bridge.showToast('已刪除錯題');
            renderUsageNotebook();
          });
        });
      });
    });
    container.querySelectorAll('[data-unote]').forEach(ta => {
      autoResizeTextarea(ta);
      ta.addEventListener('input', () => {
        autoResizeTextarea(ta);
        const it = state.usages.find(x => x.id === ta.dataset.unote);
        if (it) {
          it.note = ta.value;
          // Intentionally keep updatedAt untouched so typing notes doesn't jump cards
          bridge.scheduleSave(400);
        }
      });
    });
    container.querySelectorAll('.eb-btn-retry').forEach(b => {
      b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (bridge.jumpToQuestion) {
          bridge.jumpToQuestion(b.dataset.retryQ, { zh: b.dataset.retryZh, clearDraft: true });
        }
      });
    });
    container.querySelectorAll('.eb-sent-card').forEach(d => {
      d.addEventListener('toggle', () => {
        sentenceOpenState.set(d.dataset.sentKey, d.open);
        if (d.open) {
          if (!isCompact) autoResizeAllNotes();
          // Expanding an unread sentence clears its red dot seamlessly
          const ts = Number(d.dataset.importTs) || 0;
          if (markSentenceRead(d.dataset.sentKey, ts)) {
            const dot = d.querySelector('.eb-card-dot');
            if (dot) dot.remove();
            renderSummary();
          }
        }
      });
    });
    container.querySelectorAll('.eb-ver-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const gKey = tab.dataset.verKey;
        const ver = tab.dataset.verK;
        sentenceActiveVer.set(gKey, ver);
        const card = tab.closest('.eb-sent-card');
        if (!card) return;
        card.querySelectorAll('.eb-ver-tab').forEach(x => x.classList.toggle('active', x.dataset.verK === ver));
        card.querySelectorAll('.eb-ver-panel').forEach(p => p.classList.toggle('is-shown', p.dataset.verPanel === `${gKey}|${ver}`));
      });
    });

    if (!isCompact && typeof requestAnimationFrame === 'function') requestAnimationFrame(autoResizeAllNotes);
    if (anchor) restoreAnchor(anchor);

    renderSummary();
  }

  function hasActiveUsageFilters() {
    const kwEl = document.getElementById('usage-search');
    const kw = kwEl ? kwEl.value.trim() : '';
    return usageCatFilter !== 'ALL' || usageSrsFilter !== 'all' || usageSevFilter !== 'ALL' || usageUnitFilter !== 'ALL' || kw.length > 0;
  }

  function resetUsageFilters() {
    clearSessionLock();
    usageCatFilter = 'ALL';
    usageSrsFilter = 'all';
    usageSevFilter = 'ALL';
    usageUnitFilter = 'ALL';
    const kwEl = document.getElementById('usage-search');
    if (kwEl) kwEl.value = '';
    const sevEl = document.getElementById('eb-sev-filter');
    if (sevEl) sevEl.value = 'ALL';
    const unitEl = document.getElementById('eb-unit-filter');
    if (unitEl) unitEl.value = 'ALL';
    syncSrsChipUI();
    renderUsageNotebook();
  }

  function openUsageModal(existing = null) {
    const bridge = B();
    const state = bridge.getState();
    const isEdit = !!existing;
    const item = existing ? normalizeUsageItem(existing) : null;
    const catOpts = CATEGORIES.map(c =>
      `<option value="${esc(c)}" ${item && item.category === c ? 'selected' : ''}>${esc(c)}</option>`
    ).join('');
    const customCat = item && !CATEGORIES.includes(item.category)
      ? `<option value="${esc(item.category)}" selected>${esc(item.category)}</option>` : '';
    const deductOpts = DEDUCT_OPTIONS.map(d =>
      `<option value="${d}" ${(item ? item.deduct : 0.5) === d ? 'selected' : ''}>${d === 0 ? '不扣分 (提醒)' : `-${d} 分`}</option>`
    ).join('');

    bridge.openModal(isEdit ? '編輯用法錯題' : '新增用法錯題', `
      <div class="eb-form-grid">
        <div class="field">
          <label>錯誤類別</label>
          <select class="select" id="mu-c">${catOpts}${customCat}</select>
        </div>
        <div class="field">
          <label>來源單元（選填）</label>
          <input class="input" id="mu-unit" placeholder="例如：Unit 21 / 113學測" value="${esc(item?.unit || '')}" />
        </div>
      </div>
      <div class="field">
        <label>中文原句（選填）</label>
        <textarea class="input" id="mu-zh" rows="2" placeholder="貼上題目原句方便複習語境">${esc(item?.zh || '')}</textarea>
      </div>
      <div class="field">
        <label>錯誤寫法（選填）</label>
        <input class="input" id="mu-w" style="font-family:var(--font-en);" value="${esc(item?.snippet || '')}" placeholder="原本誤寫的片語或句子" />
      </div>
      <div class="field">
        <label>正確寫法（必填）</label>
        <input class="input" id="mu-r" style="font-family:var(--font-en);" value="${esc(item?.correction || '')}" placeholder="標準或更道地的英文寫法" />
      </div>
      <div class="field">
        <label>當時作答原句（選填，用於折疊對照錯處）</label>
        <textarea class="input" id="mu-ua" rows="2" style="font-family:var(--font-en);" placeholder="貼上當時寫的完整英文句子">${esc(item?.userAnswer || '')}</textarea>
      </div>
      <div class="eb-form-grid">
        <div class="field">
          <label>嚴重度</label>
          <select class="select" id="mu-sev">
            <option value="high" ${(item?.severity || 'mid') === 'high' ? 'selected' : ''}>高危（常犯／關鍵句型）</option>
            <option value="mid" ${(item?.severity || 'mid') === 'mid' ? 'selected' : ''}>中度（易忽略細節）</option>
            <option value="low" ${(item?.severity || 'mid') === 'low' ? 'selected' : ''}>輕微（潤飾／進階替換）</option>
          </select>
        </div>
        <div class="field">
          <label>預估扣分</label>
          <select class="select" id="mu-deduct">${deductOpts}</select>
        </div>
      </div>
      ${isEdit ? `
      <div class="eb-form-grid">
        <div class="field">
          <label>掌握狀態</label>
          <select class="select" id="mu-srs">
            <option value="hard" ${item.srs === 'hard' ? 'selected' : ''}>還不熟</option>
            <option value="mid" ${item.srs === 'mid' ? 'selected' : ''}>有點印象</option>
            <option value="done" ${item.srs === 'done' ? 'selected' : ''}>已精通</option>
          </select>
        </div>
        <div class="field">
          <label>累計錯誤次數</label>
          <input class="input" id="mu-cnt" type="number" min="1" max="999" value="${item.count}" />
        </div>
      </div>` : ''}
      <div class="field">
        <label>備註／口訣</label>
        <textarea class="input" id="mu-n" rows="2" placeholder="記錄為什麼錯、下次怎麼避免">${esc(item?.note || '')}</textarea>
      </div>
      <div class="btn-row" style="justify-content:flex-end;">
        <button type="button" class="btn" id="mu-no">取消</button>
        <button type="button" class="btn btn-primary" id="mu-ok">${isEdit ? '儲存變更' : '新增錯題'}</button>
      </div>`, () => {
      document.getElementById('mu-no').addEventListener('click', bridge.closeModal);
      document.getElementById('mu-ok').addEventListener('click', () => {
        const corr = document.getElementById('mu-r').value.trim();
        if (!corr) { bridge.showToast('請填入正確寫法'); return; }
        const cat = document.getElementById('mu-c').value;
        const unit = document.getElementById('mu-unit').value.trim();
        const zh = document.getElementById('mu-zh').value.trim();
        const snippet = document.getElementById('mu-w').value.trim();
        const ua = (document.getElementById('mu-ua')?.value || '').trim();
        const sev = document.getElementById('mu-sev').value;
        const deduct = Number(document.getElementById('mu-deduct').value) || 0;
        const note = document.getElementById('mu-n').value.trim();

        if (isEdit) {
          item.category = cat;
          item.unit = unit;
          item.zh = zh;
          item.snippet = snippet;
          item.userAnswer = ua;
          item.correction = corr;
          item.severity = sev;
          item.deduct = deduct;
          item.note = note;
          const cntEl = document.getElementById('mu-cnt');
          if (cntEl) item.count = Math.max(1, Number(cntEl.value) || 1);
          const srsEl = document.getElementById('mu-srs');
          if (srsEl && srsEl.value !== item.srs) {
            applySrsUpdate(item, srsEl.value, false);
          }
          item.updatedAt = Date.now();
          bridge.showToast('已更新錯題內容');
        } else {
          bridge.recordUsage({
            zh, unit, category: cat, snippet, userAnswer: ua, correction: corr, note,
            severity: sev, deduct, nextReviewAt: Date.now()
          });
          bridge.showToast('已新增至用法錯題本');
        }
        bridge.commitSave();
        bridge.closeModal();
        renderUsageNotebook();
      });
    });
  }

  /* -------------------------------------------------------------------
     Flashcard SRS Review Modal (Usage Errors)
     ------------------------------------------------------------------- */
  function openFlashReview(dueOnly = true) {
    const bridge = B();
    const state = bridge.getState();
    const now = Date.now();
    const all = state.usages.map(normalizeUsageItem);
    if (!all.length) {
      bridge.showToast('目前尚無用法錯題可供複習');
      return;
    }
    let pool = dueOnly ? all.filter(u => isUsageDue(u, now)) : all.filter(u => u.srs !== 'done');
    if (!pool.length) pool = all.slice();

    // Sort: high severity & hard first
    pool.sort((a, b) =>
      (SRS_RANK[a.srs] - SRS_RANK[b.srs]) ||
      ((SEV_META[a.severity]?.rank ?? 2) - (SEV_META[b.severity]?.rank ?? 2)) ||
      (b.count - a.count)
    );
    flashQueue = pool.slice(0, 20);
    flashIdx = 0;
    flashRevealed = false;
    flashStats = { reviewed: 0, mastered: 0, hard: 0 };
    renderFlashModal();
  }

  function renderFlashModal() {
    const bridge = B();
    if (flashIdx >= flashQueue.length) {
      bridge.openModal('快閃複習完成', `
        <div class="eb-flash-wrap" style="text-align:center; padding:10px 4px;">
          <div style="font-size:1.1rem; font-weight:800; color:var(--success);">本次完成 ${flashStats.reviewed} 題複習</div>
          <div class="muted" style="font-size:0.86rem;">已精通 +${flashStats.mastered} 筆｜需再加強 ${flashStats.hard} 筆</div>
          <div class="btn-row" style="justify-content:center; margin-top:8px;">
            <button type="button" class="btn btn-primary" id="eb-fl-done">返回錯題本</button>
          </div>
        </div>`, () => {
        document.getElementById('eb-fl-done').addEventListener('click', () => {
          bridge.closeModal();
          renderUsageNotebook();
        });
      });
      return;
    }

    const it = flashQueue[flashIdx];
    const sev = SEV_META[it.severity] || SEV_META.mid;
    const doneIv = computeIntervalDays('done', (it.reviewCount || 0) + (it.srs === 'done' ? 0 : 1));

    bridge.openModal('用法錯題 · 快閃複習', `
      <div class="eb-flash-wrap">
        <div class="eb-flash-progress">
          <span>進度 ${flashIdx + 1} / ${flashQueue.length}</span>
          <span>×${it.count} · ${esc(sev.label)}${it.deduct ? ` · -${it.deduct}分` : ''}</span>
        </div>
        <div class="eb-flash-card">
          <div style="display:flex; gap:5px; flex-wrap:wrap;">
            <span class="badge badge-grammar">${esc(it.category || '其他')}</span>
            ${it.unit ? `<span class="badge badge-topic">${esc(it.unit)}</span>` : ''}
          </div>
          ${it.zh ? `<div class="eb-flash-zh">${esc(it.zh)}</div>` : '<div class="muted">請回想此錯誤片段的正確寫法：</div>'}
          ${it.snippet ? `<div class="strip-wrong">${esc(it.snippet)}</div>` : ''}
          ${flashRevealed ? `
            <div class="eb-flash-answer">
              <div class="strip-right" style="cursor:default;">
                <span class="right-text">${esc(it.correction)}</span>
                <button type="button" class="speaker-btn" id="eb-fl-speak" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              </div>
              ${it.note ? `<div class="muted" style="font-size:0.82rem; line-height:1.5;">提醒：${esc(it.note)}</div>` : ''}
            </div>
          ` : `
            <button type="button" class="btn btn-soft" id="eb-fl-reveal" style="margin-top:auto;">顯示正確寫法與解析</button>
          `}
        </div>
        ${flashRevealed ? `
          <div class="eb-flash-grade">
            <button type="button" class="btn btn-danger" data-fl-grade="hard">
              <span>還不熟</span><span class="eb-sub-iv">1 天後</span>
            </button>
            <button type="button" class="btn btn-amber" data-fl-grade="mid">
              <span>有點印象</span><span class="eb-sub-iv">3 天後</span>
            </button>
            <button type="button" class="btn btn-primary" data-fl-grade="done">
              <span>已精通</span><span class="eb-sub-iv">${doneIv} 天後</span>
            </button>
          </div>
        ` : `
          <div class="btn-row" style="justify-content:space-between;">
            <button type="button" class="btn btn-sm" id="eb-fl-skip">先跳過</button>
            <button type="button" class="btn btn-sm" id="eb-fl-exit">結束複習</button>
          </div>
        `}
      </div>`, () => {
      const rev = document.getElementById('eb-fl-reveal');
      if (rev) rev.addEventListener('click', () => { flashRevealed = true; renderFlashModal(); });
      const spk = document.getElementById('eb-fl-speak');
      if (spk) spk.addEventListener('click', () => bridge.speakText(it.correction));
      const skip = document.getElementById('eb-fl-skip');
      if (skip) skip.addEventListener('click', () => { flashIdx++; flashRevealed = false; renderFlashModal(); });
      const exit = document.getElementById('eb-fl-exit');
      if (exit) exit.addEventListener('click', () => { bridge.closeModal(); renderUsageNotebook(); });

      document.querySelectorAll('[data-fl-grade]').forEach(btn => {
        btn.addEventListener('click', () => {
          const lv = btn.dataset.flGrade;
          applySrsUpdate(it, lv, true);
          flashStats.reviewed += 1;
          if (lv === 'done') flashStats.mastered += 1;
          if (lv === 'hard') flashStats.hard += 1;
          flashIdx += 1;
          flashRevealed = false;
          renderFlashModal();
        });
      });
    });
  }


  /* -------------------------------------------------------------------
     3rd Tab: Whole-Sentence Quick Review (a1 + b2 default: all_done)
     ------------------------------------------------------------------- */
  function filterQuickEligible(allGroups, threshold, now) {
    return allGroups.filter(g => {
      if (!g.items || !g.items.length) return false;
      if (threshold === 'no_hard') return g.items.every(u => u.srs !== 'hard');
      if (threshold === 'due_done') return g.items.every(u => u.srs === 'done') && g.items.some(u => isUsageDue(u, now));
      // default 'all_done' (b2)
      return g.items.every(u => u.srs === 'done');
    });
  }

  function renderQuickReview(resetQueue = false) {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    const ui = loadUiState(state);
    const now = Date.now();
    const allGroups = buildAllSentenceGroups(state);
    const byKey = new Map(allGroups.map(g => [g.key, g]));

    const counts = {
      all_done: filterQuickEligible(allGroups, 'all_done', now).length,
      no_hard: filterQuickEligible(allGroups, 'no_hard', now).length,
      due_done: filterQuickEligible(allGroups, 'due_done', now).length
    };

    document.querySelectorAll('#eb-quick-threshold-row .chip').forEach(c => {
      const th = c.dataset.qth;
      c.classList.toggle('active', th === ui.quickThreshold);
      const lbl = th === 'all_done' ? '全句已精通' : th === 'no_hard' ? '無「還不熟」' : '達標且到期保溫';
      c.textContent = `${lbl} (${counts[th] || 0})`;
    });
    document.querySelectorAll('#eb-quick-display-toggle .eb-mode-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.qdisp === ui.quickDisplay);
    });

    const eligible = filterQuickEligible(allGroups, ui.quickThreshold, now);
    if (resetQueue || !quickQueueKeys.length) {
      quickQueueKeys = eligible.map(g => g.key);
      if (quickShuffleSeed) {
        for (let i = quickQueueKeys.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [quickQueueKeys[i], quickQueueKeys[j]] = [quickQueueKeys[j], quickQueueKeys[i]];
        }
      }
      quickIdx = 0;
      quickRevealed = false;
      quickDone = false;
      quickStats = { reviewed: 0, reflect: 0, warm: 0, stuck: 0 };
    }

    const countHint = document.getElementById('eb-quick-count-hint');
    if (countHint) {
      countHint.textContent = `符合門檻共 ${eligible.length} 句（只收錄已達標整句，供考前快速掃視保溫）`;
    }

    const stage = document.getElementById('eb-quick-stage');
    if (!stage) return;

    if (!eligible.length && !quickQueueKeys.length) {
      const altHint = ui.quickThreshold === 'all_done' && counts.no_hard > 0
        ? `<button type="button" class="btn btn-sm btn-primary" id="eb-qk-switch-nohard">改看「無『還不熟』」(${counts.no_hard} 句)</button>`
        : '';
      const msg = ui.quickThreshold === 'due_done'
        ? '目前沒有「已達標且今日到期」的句子，真棒！'
        : ui.quickThreshold === 'all_done'
        ? '目前尚無整句皆標記「已精通」的句子，到用法頁掌握後就會自動出現在這裡。'
        : '目前尚無符合「無『還不熟』」的句子，可先回用法錯題本練習。';
      stage.innerHTML = `
        <div class="eb-empty card">
          <p class="muted" style="margin:0;">${msg}</p>
          <div class="btn-row" style="justify-content:center;">
            ${altHint}
            <button type="button" class="btn btn-sm" id="eb-qk-back-usage">回用法錯題本</button>
          </div>
        </div>`;
      const sw = stage.querySelector('#eb-qk-switch-nohard');
      if (sw) sw.addEventListener('click', () => { ui.quickThreshold = 'no_hard'; saveUiState(); renderQuickReview(true); });
      stage.querySelector('#eb-qk-back-usage').addEventListener('click', () => { switchErrTab('usage'); renderSummary(); });
      renderSummary();
      return;
    }

    // List view mode
    if (ui.quickDisplay === 'list') {
      stage.innerHTML = `
        <div class="eb-qk-list">
          ${eligible.map(g => {
            const latestLog = g.logs[0] || null;
            const bestAns = latestLog?.corrected || latestLog?.polished || g.question?.answer || '';
            const marks = [];
            g.items.forEach((u, i) => marks.push({ key: `u:${i}`, type: 'usage', text: u.snippet }));
            g.typos.forEach((t, i) => marks.push({ key: `t:${i}`, type: 'typo', text: t.wrong }));
            const hl = g.userAnswer ? highlightMultiHtml(g.userAnswer, marks) : { html: '', posMap: new Map() };
            const ord = [];
            g.items.forEach((u, i) => ord.push({ kind: 'usage', item: u, orig: i, pos: hl.posMap.get(`u:${i}`) || null }));
            g.typos.forEach((t, i) => ord.push({ kind: 'typo', item: t, orig: g.items.length + i, pos: hl.posMap.get(`t:${i}`) || null }));
            ord.sort((a, b) => (a.pos && b.pos) ? (a.pos.start - b.pos.start) : a.pos ? -1 : b.pos ? 1 : (a.orig - b.orig));
            return `
              <details class="eb-qk-list-row">
                <summary class="eb-qk-list-sum">
                  <span class="eb-qk-list-zh">${esc(g.zh || '（手動新增項目）')}</span>
                  <span class="eb-err-count">${g.items.length}重點${g.typos.length ? `·${g.typos.length}拼` : ''}</span>
                </summary>
                <div class="eb-qk-list-body">
                  ${hl.html ? `<div class="eb-ctx-sentence">${hl.html}</div>` : ''}
                  ${bestAns ? `<div class="eb-qk-ref"><span>${esc(bestAns)}</span><button type="button" class="speaker-btn" data-speak="${esc(bestAns)}" title="朗讀">${speakerIcon()}</button></div>` : ''}
                  <div class="eb-qk-mini-errs">
                    ${ord.map((e, idx) => {
                      const num = e.pos ? e.pos.num : (idx + 1);
                      if (e.kind === 'usage') {
                        return `<div class="eb-qk-err-line"><span class="eb-num-dot is-usage">${num}</span>${e.item.snippet ? `<s>${esc(e.item.snippet)}</s> → ` : ''}<strong>${esc(e.item.correction)}</strong></div>`;
                      }
                      return `<div class="eb-qk-err-line"><span class="eb-num-dot is-typo">${num}</span>${e.item.wrong ? `<s>${esc(e.item.wrong)}</s> → ` : ''}<strong>${esc(e.item.correct)}</strong></div>`;
                    }).join('')}
                  </div>
                  ${g.question ? `<div style="margin-top:6px;"><button type="button" class="eb-link-btn" data-qk-retry="${esc(g.question.id)}" data-qk-zh="${esc(g.zh)}">帶回練習室重練</button></div>` : ''}
                </div>
              </details>`;
          }).join('')}
        </div>`;
      stage.querySelectorAll('[data-speak]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); bridge.speakText(b.dataset.speak); }));
      stage.querySelectorAll('[data-qk-retry]').forEach(b => b.addEventListener('click', () => {
        if (bridge.jumpToQuestion) bridge.jumpToQuestion(b.dataset.qkRetry, { zh: b.dataset.qkZh, clearDraft: true });
      }));
      renderSummary();
      return;
    }

    // Single-card view completed state
    if (quickDone || quickIdx >= quickQueueKeys.length) {
      stage.innerHTML = `
        <div class="card eb-qk-done">
          <div style="font-size:1.12rem; font-weight:800; color:var(--success);">本輪快速複習完成！</div>
          <div class="muted" style="font-size:0.86rem;">共刷過 <strong>${quickStats.reviewed}</strong> 句｜完全反射 ${quickStats.reflect} · 順手保溫 ${quickStats.warm} · 退回加強 ${quickStats.stuck}</div>
          <div class="btn-row" style="justify-content:center; margin-top:6px;">
            <button type="button" class="btn btn-primary" id="eb-qk-again">再刷一輪</button>
            <button type="button" class="btn" id="eb-qk-shuffle-again">隨機洗牌再刷</button>
            <button type="button" class="btn btn-soft" id="eb-qk-to-usage">回錯題本</button>
          </div>
        </div>`;
      stage.querySelector('#eb-qk-again').addEventListener('click', () => { quickShuffleSeed = false; renderQuickReview(true); });
      stage.querySelector('#eb-qk-shuffle-again').addEventListener('click', () => { quickShuffleSeed = true; renderQuickReview(true); });
      stage.querySelector('#eb-qk-to-usage').addEventListener('click', () => { switchErrTab('usage'); renderSummary(); });
      renderSummary();
      return;
    }

    const g = byKey.get(quickQueueKeys[quickIdx]);
    if (!g) {
      quickIdx++;
      renderQuickReview(false);
      return;
    }
    const latestLog = g.logs[0] || null;
    const versions = [];
    if (latestLog?.corrected) versions.push({ k: 'corrected', label: '修正版', text: latestLog.corrected });
    if (latestLog?.polished) versions.push({ k: 'polished', label: '佳句', text: latestLog.polished });
    if (g.question?.answer) versions.push({ k: 'ref', label: '參考', text: g.question.answer });
    const activeVer = versions.some(v => v.k === sentenceActiveVer.get(g.key)) ? sentenceActiveVer.get(g.key) : (versions[0]?.k || '');

    const marks = [];
    g.items.forEach((u, i) => marks.push({ key: `u:${i}`, type: 'usage', text: u.snippet }));
    g.typos.forEach((t, i) => marks.push({ key: `t:${i}`, type: 'typo', text: t.wrong }));
    const hl = g.userAnswer ? highlightMultiHtml(g.userAnswer, marks) : { html: '', posMap: new Map() };
    const ord = [];
    g.items.forEach((u, i) => ord.push({ kind: 'usage', item: u, orig: i, pos: hl.posMap.get(`u:${i}`) || null }));
    g.typos.forEach((t, i) => ord.push({ kind: 'typo', item: t, orig: g.items.length + i, pos: hl.posMap.get(`t:${i}`) || null }));
    ord.sort((a, b) => (a.pos && b.pos) ? (a.pos.start - b.pos.start) : a.pos ? -1 : b.pos ? 1 : (a.orig - b.orig));

    const pct = quickQueueKeys.length ? Math.round(((quickIdx + 1) / quickQueueKeys.length) * 100) : 0;
    const lv = (g.question && bridge.calcDifficulty) ? bridge.calcDifficulty(g.question) : 0;

    stage.innerHTML = `
      <div class="card eb-qk-card-wrap">
        <div class="eb-qk-prog-row">
          <div class="eb-qk-prog-track"><div class="eb-qk-prog-fill" style="width:${pct}%"></div></div>
          <span class="eb-qk-prog-txt">${quickIdx + 1} / ${quickQueueKeys.length}</span>
          <button type="button" class="eb-icon-btn" id="eb-qk-shuffle" title="隨機洗牌">洗牌</button>
          ${g.question ? `<button type="button" class="eb-icon-btn eb-btn-retry" id="eb-qk-retry" title="帶回練習室重練">重練</button>` : ''}
        </div>
        <div class="eb-qk-face ${quickRevealed ? 'is-revealed' : ''}" id="eb-qk-face">
          <div class="eb-badges" style="margin-bottom:8px;">
            ${lv ? `<span class="badge badge-l${lv}">L${lv}</span>` : ''}
            ${g.unit ? `<span class="badge badge-topic">${esc(g.unit)}</span>` : ''}
            <span class="eb-err-count">用法 ${g.items.length}${g.typos.length ? ` · 拼字 ${g.typos.length}` : ''}</span>
          </div>
          <div class="eb-qk-zh">${esc(g.zh || '（手動新增項目）')}</div>
          ${quickRevealed ? `
            <div class="eb-qk-back">
              ${hl.html ? `<div class="eb-sent-orig"><span class="eb-sec-label">你的作答</span><div class="eb-ctx-sentence">${hl.html}</div></div>` : ''}
              ${versions.length ? `
                <div class="eb-ver-wrap">
                  <div class="eb-ver-tabs">
                    ${versions.map(v => `<button type="button" class="eb-ver-tab ${v.k === activeVer ? 'active' : ''}" data-qk-ver="${v.k}">${v.label}</button>`).join('')}
                  </div>
                  ${versions.map(v => `
                    <div class="eb-ver-panel strip-right ${v.k === activeVer ? 'is-shown' : ''}" data-qk-panel="${v.k}">
                      <span class="right-text">${esc(v.text)}</span>
                      <button type="button" class="speaker-btn" data-speak="${esc(v.text)}" title="朗讀">${speakerIcon()}</button>
                    </div>`).join('')}
                </div>` : ''}
              <div class="eb-qk-mini-errs">
                ${ord.map((e, idx) => {
                  const num = e.pos ? e.pos.num : (idx + 1);
                  if (e.kind === 'usage') {
                    const u = e.item;
                    return `<div class="eb-qk-err-line">
                      <span class="eb-num-dot is-usage">${num}</span>
                      <div style="flex:1; min-width:0;">
                        <div>${u.snippet ? `<s>${esc(u.snippet)}</s> → ` : ''}<strong>${esc(u.correction)}</strong></div>
                        ${u.note ? `<div class="faint" style="font-size:0.76rem; margin-top:1px;">${esc(u.note)}</div>` : ''}
                      </div>
                      <button type="button" class="speaker-btn" data-speak="${esc(u.correction)}" title="朗讀">${speakerIcon()}</button>
                    </div>`;
                  }
                  const t = e.item;
                  return `<div class="eb-qk-err-line">
                    <span class="eb-num-dot is-typo">${num}</span>
                    <div style="flex:1; min-width:0;">${t.wrong ? `<s>${esc(t.wrong)}</s> → ` : ''}<strong>${esc(t.correct)}</strong>${t.meaning ? ` <span class="muted">${esc(t.meaning)}</span>` : ''}</div>
                    <button type="button" class="speaker-btn" data-speak="${esc(t.correct)}" title="朗讀">${speakerIcon()}</button>
                  </div>`;
                }).join('')}
              </div>
            </div>
          ` : `
            <button type="button" class="btn btn-soft eb-qk-reveal-btn" id="eb-qk-reveal">點擊或按 Space 翻看解答與重點</button>
          `}
        </div>
        ${quickRevealed ? `
          <div class="eb-qk-grade-row">
            <button type="button" class="btn btn-danger" data-qk-grade="hard"><span>還是卡住</span><span class="eb-sub-iv">1 · 退回 1 天後</span></button>
            <button type="button" class="btn btn-amber" data-qk-grade="mid"><span>順手保溫</span><span class="eb-sub-iv">2 · 3 天後</span></button>
            <button type="button" class="btn btn-primary" data-qk-grade="done"><span>完全反射</span><span class="eb-sub-iv">3 · 拉長間隔</span></button>
          </div>
        ` : `
          <div class="eb-qk-nav-row">
            <button type="button" class="btn btn-sm" id="eb-qk-prev" ${quickIdx <= 0 ? 'disabled' : ''}>← 上一句</button>
            <button type="button" class="btn btn-sm" id="eb-qk-next">${quickIdx >= quickQueueKeys.length - 1 ? '結束' : '跳過 →'}</button>
          </div>
        `}
      </div>`;

    const faceRev = stage.querySelector('#eb-qk-reveal');
    if (faceRev) faceRev.addEventListener('click', ev => { ev.stopPropagation(); quickRevealed = true; renderQuickReview(false); });
    const faceBox = stage.querySelector('#eb-qk-face');
    if (faceBox && !quickRevealed) {
      faceBox.style.cursor = 'pointer';
      faceBox.addEventListener('click', ev => {
        if (ev.target.closest('button')) return;
        quickRevealed = true;
        renderQuickReview(false);
      });
    }
    const shufBtn = stage.querySelector('#eb-qk-shuffle');
    if (shufBtn) shufBtn.addEventListener('click', () => { quickShuffleSeed = true; renderQuickReview(true); });
    const retryBtn = stage.querySelector('#eb-qk-retry');
    if (retryBtn) retryBtn.addEventListener('click', () => {
      if (bridge.jumpToQuestion) bridge.jumpToQuestion(g.question.id, { zh: g.zh, clearDraft: true });
    });
    const prevBtn = stage.querySelector('#eb-qk-prev');
    if (prevBtn) prevBtn.addEventListener('click', () => {
      if (quickIdx > 0) { quickIdx--; quickRevealed = false; renderQuickReview(false); }
    });
    const nextBtn = stage.querySelector('#eb-qk-next');
    if (nextBtn) nextBtn.addEventListener('click', () => {
      if (quickIdx < quickQueueKeys.length - 1) { quickIdx++; quickRevealed = false; renderQuickReview(false); }
      else { quickDone = true; renderQuickReview(false); }
    });
    stage.querySelectorAll('[data-speak]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); bridge.speakText(b.dataset.speak); }));
    stage.querySelectorAll('[data-qk-ver]').forEach(tab => tab.addEventListener('click', () => {
      const ver = tab.dataset.qkVer;
      sentenceActiveVer.set(g.key, ver);
      stage.querySelectorAll('[data-qk-ver]').forEach(x => x.classList.toggle('active', x.dataset.qkVer === ver));
      stage.querySelectorAll('[data-qk-panel]').forEach(p => p.classList.toggle('is-shown', p.dataset.qkPanel === ver));
    }));
    stage.querySelectorAll('[data-qk-grade]').forEach(btn => btn.addEventListener('click', () => gradeQuickSentence(g, btn.dataset.qkGrade)));

    renderSummary();
  }

  function gradeQuickSentence(g, level) {
    const bridge = B();
    if (!g || !g.items.length) return;
    const prevSnaps = g.items.map(u => ({
      ref: u,
      srs: u.srs,
      reviewCount: u.reviewCount || 0,
      lastReviewedAt: u.lastReviewedAt || null,
      nextReviewAt: u.nextReviewAt || null
    }));
    const prevIdx = quickIdx;
    const prevStats = { ...quickStats };
    const prevDone = quickDone;

    let maxDays = 1;
    g.items.forEach(u => {
      const d = applySrsUpdate(u, level, false);
      if (d > maxDays) maxDays = d;
    });
    bridge.commitSave();

    quickStats.reviewed += 1;
    if (level === 'done') quickStats.reflect += 1;
    else if (level === 'mid') quickStats.warm += 1;
    else quickStats.stuck += 1;

    quickIdx += 1;
    quickRevealed = false;
    if (quickIdx >= quickQueueKeys.length) quickDone = true;
    renderQuickReview(false);

    const lbl = level === 'done' ? '完全反射' : level === 'mid' ? '順手保溫' : '還是卡住（退回加強）';
    showUndoBar(`已將此句標記「${lbl}」（${maxDays} 天後）`, () => {
      prevSnaps.forEach(s => {
        s.ref.srs = s.srs;
        s.ref.reviewCount = s.reviewCount;
        s.ref.lastReviewedAt = s.lastReviewedAt;
        s.ref.nextReviewAt = s.nextReviewAt;
      });
      quickIdx = prevIdx;
      quickStats = prevStats;
      quickDone = prevDone;
      quickRevealed = true;
      bridge.commitSave();
      renderQuickReview(false);
    });
  }

  /* -------------------------------------------------------------------
     Render Spelling Typo Leaderboard (with unread red dots & Undo)
     ------------------------------------------------------------------- */
  function renderTypoBoard() {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    const ui = loadUiState(state);
    const typoImportMap = getTypoLatestImportMap(state);

    const searchEl = document.getElementById('eb-typo-search');
    const clearBtn = document.getElementById('btn-eb-typo-clear');
    const kw = searchEl ? searchEl.value.trim().toLowerCase() : '';
    if (clearBtn) clearBtn.classList.toggle('show', kw.length > 0);

    const items = Object.entries(state.typos || {})
      .map(([key, t]) => ({ key, ...normalizeTypoItem(t) }))
      .filter(t => {
        if (typoFilter === 'danger' && t.status === 'cleared') return false;
        if (typoFilter === 'cleared' && t.status !== 'cleared') return false;
        if (kw) {
          const wf = Object.keys(t.wrongForms || {}).join(' ');
          const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
          const hay = `${t.correct} ${wf} ${t.meaning || ''} ${meta.meaning || ''} ${t.pos || ''} ${meta.pos || ''} ${t.context || ''} ${t.note || ''}`.toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });

    items.sort((a, b) => {
      if (typoSort === 'recent') return (b.updatedAt || 0) - (a.updatedAt || 0);
      if (typoSort === 'alpha') return String(a.correct).localeCompare(String(b.correct));
      if (typoSort === 'streak') return (b.correctStreak - a.correctStreak) || (b.totalMistakes - a.totalMistakes);
      return (b.totalMistakes - a.totalMistakes) || ((b.updatedAt || 0) - (a.updatedAt || 0));
    });

    const listEl = document.getElementById('typo-list');
    if (!listEl) return;

    if (!items.length) {
      listEl.innerHTML = '<div class="eb-empty"><p class="muted" style="margin:0;">目前沒有符合條件的拼字地雷紀錄。</p></div>';
      renderSummary();
      return;
    }

    listEl.innerHTML = items.map(t => {
      const streak = Math.min(2, t.correctStreak || 0);
      const isCleared = t.status === 'cleared';
      const unread = isTypoUnread(t.key, typoImportMap, ui);
      const wfEntries = Object.entries(t.wrongForms || {}).sort((a, b) => b[1] - a[1]);
      const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
      return `
        <div class="err-card eb-typo-card ${isCleared ? 'is-cleared' : ''}" data-tkey="${esc(t.key)}">
          <div class="eb-card-top">
            <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap; flex:1; min-width:0;">
              ${unread ? '<span class="eb-card-dot" title="新匯入拼字"></span>' : ''}
              <span class="eb-typo-word">${esc(t.correct)}</span>
              <button type="button" class="speaker-btn" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              <span class="badge ${isCleared ? 'badge-l1' : 'badge-l3'}">${isCleared ? '已解除' : `×${t.totalMistakes}`}</span>
              <span class="eb-streak-dots" title="連對 2 次即解除地雷">
                <i class="eb-streak-dot ${streak >= 1 ? 'filled' : ''}"></i>
                <i class="eb-streak-dot ${streak >= 2 ? 'filled' : ''}"></i>
                <span>${streak}/2</span>
              </span>
            </div>
            <div class="eb-card-btns">
              ${isCleared
                ? `<button type="button" class="eb-icon-btn eb-btn-plus" data-t-toggle="${esc(t.key)}" title="放回危險區">重練</button>`
                : `<button type="button" class="eb-icon-btn eb-btn-plus" data-t-plus="${esc(t.key)}" title="錯次 +1">+1</button>
                   <button type="button" class="eb-icon-btn eb-btn-ok" data-t-toggle="${esc(t.key)}" title="標記已解除">解除</button>`}
              <button type="button" class="eb-icon-btn" data-t-edit="${esc(t.key)}" title="編輯拼字地雷">編</button>
              <button type="button" class="eb-icon-btn eb-btn-del" data-del-t="${esc(t.key)}" title="刪除">刪</button>
            </div>
          </div>
          ${wfEntries.length ? `
            <div class="eb-wrong-forms">
              ${wfEntries.map(([w, c]) => `<span class="eb-wrong-chip"><s>${esc(w)}</s><span class="eb-wf-cnt">×${c}</span></span>`).join('')}
            </div>` : ''}
          ${(meta.meaning || meta.pos) ? `<div class="eb-typo-meaning">${meta.pos ? `<span class="badge badge-grammar" style="padding:1px 6px; font-size:0.7rem;">${esc(meta.pos)}</span>` : ''}${meta.meaning ? `<span>${esc(meta.meaning)}</span>` : ''}</div>` : ''}
          ${t.context ? `<div class="muted" style="margin-top:5px; font-size:0.8rem;">語境：${esc(t.context)}</div>` : ''}
          ${t.note ? `<div class="muted" style="margin-top:3px; font-size:0.8rem;">提醒：${esc(t.note)}</div>` : ''}
        </div>`;
    }).join('');

    listEl.querySelectorAll('[data-speak]').forEach(b => b.addEventListener('click', () => bridge.speakText(b.dataset.speak)));
    listEl.querySelectorAll('[data-t-plus]').forEach(b => b.addEventListener('click', () => {
      const tk = b.dataset.tPlus;
      const t = state.typos[tk];
      if (!t) return;
      const prev = { totalMistakes: t.totalMistakes, correctStreak: t.correctStreak, status: t.status, updatedAt: t.updatedAt };
      t.totalMistakes = (Number(t.totalMistakes) || 0) + 1;
      t.correctStreak = 0;
      t.status = 'danger';
      if (typoImportMap.has(tk)) markTypoRead(tk, typoImportMap.get(tk));
      bridge.commitSave();
      renderTypoBoard();
      showUndoBar(`「${t.correct}」錯次 +1（×${t.totalMistakes}）`, () => {
        Object.assign(t, prev);
        bridge.commitSave();
        renderTypoBoard();
      });
    }));
    listEl.querySelectorAll('[data-t-toggle]').forEach(b => b.addEventListener('click', () => {
      const tk = b.dataset.tToggle;
      const t = state.typos[tk];
      if (!t) return;
      const prev = { status: t.status, correctStreak: t.correctStreak, lastReviewedAt: t.lastReviewedAt, updatedAt: t.updatedAt };
      let msg = '';
      if (t.status === 'cleared') {
        t.status = 'danger';
        t.correctStreak = 0;
        msg = `已將「${t.correct}」放回危險區`;
      } else {
        t.status = 'cleared';
        t.correctStreak = 2;
        t.lastReviewedAt = Date.now();
        msg = `已解除「${t.correct}」地雷`;
      }
      if (typoImportMap.has(tk)) markTypoRead(tk, typoImportMap.get(tk));
      bridge.commitSave();
      renderTypoBoard();
      showUndoBar(msg, () => {
        Object.assign(t, prev);
        bridge.commitSave();
        renderTypoBoard();
      });
    }));
    listEl.querySelectorAll('[data-t-edit]').forEach(b => b.addEventListener('click', () => {
      openTypoModal(b.dataset.tEdit);
    }));
    listEl.querySelectorAll('[data-del-t]').forEach(b => b.addEventListener('click', () => {
      const t = state.typos[b.dataset.delT];
      if (!t) return;
      bridge.openModal('確認刪除拼字地雷？', `
        <p class="muted" style="margin:0 0 10px;">確定要刪除單字「<strong>${esc(t.correct)}</strong>」嗎？</p>
        <div class="btn-row" style="justify-content:flex-end;">
          <button type="button" class="btn" id="eb-dt-no">取消</button>
          <button type="button" class="btn btn-danger" id="eb-dt-ok">刪除</button>
        </div>`, () => {
        document.getElementById('eb-dt-no').addEventListener('click', bridge.closeModal);
        document.getElementById('eb-dt-ok').addEventListener('click', () => {
          delete state.typos[b.dataset.delT];
          bridge.commitSave();
          bridge.closeModal();
          renderTypoBoard();
        });
      });
    }));

    renderSummary();
  }

  function openTypoModal(existingKey = null) {
    const bridge = B();
    const state = bridge.getState();
    const existing = existingKey ? state.typos[existingKey] : null;
    if (existingKey && !existing) return;
    const isEdit = !!existing;
    const wfDraft = existing ? { ...(existing.wrongForms || {}) } : {};

    bridge.openModal(isEdit ? '編輯拼字地雷' : '新增拼字地雷', `
      <div class="field">
        <label>正確拼法（必填）</label>
        <input class="input" id="mt-c" style="font-family:var(--font-en);" value="${esc(existing?.correct || '')}" placeholder="例如：environment" />
      </div>
      <div class="eb-form-grid">
        <div class="field">
          <label>中文詞義（選填）</label>
          <input class="input" id="mt-meaning" value="${esc(existing?.meaning || '')}" placeholder="例如：環境" />
        </div>
        <div class="field">
          <label>詞性（選填）</label>
          <input class="input" id="mt-pos" value="${esc(existing?.pos || '')}" placeholder="例如：n. / v. / adj." />
        </div>
      </div>
      <div class="field">
        <label>${isEdit ? '補記常誤拼（選填）' : '常誤拼寫法（選填）'}</label>
        <input class="input" id="mt-w" style="font-family:var(--font-en);" placeholder="例如：enviroment" />
      </div>
      ${isEdit && Object.keys(wfDraft).length ? `
      <div class="field">
        <label>已記錄的錯誤拼法（點 × 移除）</label>
        <div class="eb-wf-edit-list" id="mt-wf-list">
          ${Object.entries(wfDraft).map(([w, c]) =>
            `<span class="eb-wf-edit-pill" data-wf-item="${esc(w)}"><s>${esc(w)}</s> ×${c}<button type="button" data-wf-rm="${esc(w)}">×</button></span>`
          ).join('')}
        </div>
      </div>` : ''}
      <div class="field">
        <label>例句／題目語境（選填）</label>
        <input class="input" id="mt-ctx" value="${esc(existing?.context || '')}" placeholder="方便快閃重測時提示語意" />
      </div>
      <div class="field">
        <label>記憶提醒（選填）</label>
        <input class="input" id="mt-note" value="${esc(existing?.note || '')}" placeholder="例如：n 後面要接 m！" />
      </div>
      <div class="btn-row" style="justify-content:flex-end;">
        <button type="button" class="btn" id="mt-no">取消</button>
        <button type="button" class="btn btn-primary" id="mt-ok">${isEdit ? '儲存' : '新增'}</button>
      </div>`, () => {
      document.querySelectorAll('[data-wf-rm]').forEach(rmBtn => {
        rmBtn.addEventListener('click', () => {
          const w = rmBtn.dataset.wfRm;
          delete wfDraft[w];
          const pill = rmBtn.closest('[data-wf-item]');
          if (pill) pill.remove();
        });
      });
      document.getElementById('mt-no').addEventListener('click', bridge.closeModal);
      document.getElementById('mt-ok').addEventListener('click', () => {
        const c = document.getElementById('mt-c').value.trim();
        if (!c) { bridge.showToast('請填入正確拼法'); return; }
        const meaning = document.getElementById('mt-meaning').value.trim();
        const pos = document.getElementById('mt-pos').value.trim();
        const w = document.getElementById('mt-w').value.trim();
        const ctx = document.getElementById('mt-ctx').value.trim();
        const note = document.getElementById('mt-note').value.trim();

        if (isEdit) {
          const newKey = c.toLowerCase();
          const now = Date.now();
          if (w) wfDraft[w] = (wfDraft[w] || 0) + 1;
          if (newKey !== existingKey && state.typos[newKey]) {
            const target = normalizeTypoItem(state.typos[newKey]);
            const mergedWf = { ...(target.wrongForms || {}) };
            Object.entries(wfDraft).forEach(([wk, wc]) => {
              mergedWf[wk] = (Number(mergedWf[wk]) || 0) + (Number(wc) || 0);
            });
            const mergedMistakes = (Number(target.totalMistakes) || 0) + (Number(existing.totalMistakes) || 0);
            const mergedStatus = (target.status === 'danger' || existing.status === 'danger') ? 'danger' : 'cleared';
            const mergedLastRev = (target.lastReviewedAt && existing.lastReviewedAt)
              ? Math.max(target.lastReviewedAt, existing.lastReviewedAt)
              : (target.lastReviewedAt || existing.lastReviewedAt || null);
            const mergedNextRev = mergedStatus === 'danger'
              ? ((target.nextReviewAt && existing.nextReviewAt) ? Math.min(target.nextReviewAt, existing.nextReviewAt) : (target.nextReviewAt || existing.nextReviewAt || now))
              : (target.nextReviewAt || existing.nextReviewAt || null);
            state.typos[newKey] = {
              ...target,
              correct: target.correct || c,
              wrongForms: mergedWf,
              totalMistakes: mergedMistakes,
              correctStreak: mergedStatus === 'cleared' ? Math.max(Number(target.correctStreak) || 0, Number(existing.correctStreak) || 0) : Math.min(Number(target.correctStreak) || 0, Number(existing.correctStreak) || 0),
              status: mergedStatus,
              severity: mergedMistakes >= 3 ? 'high' : mergedMistakes >= 2 ? 'mid' : 'low',
              meaning: meaning || target.meaning || '',
              pos: pos || target.pos || '',
              context: ctx || target.context || '',
              note: note || target.note || '',
              lastReviewedAt: mergedLastRev,
              nextReviewAt: mergedNextRev,
              updatedAt: now
            };
            delete state.typos[existingKey];
            bridge.showToast(`已合併至既有地雷「${state.typos[newKey].correct}」`);
          } else {
            const updated = {
              ...existing,
              correct: c,
              meaning,
              pos,
              wrongForms: wfDraft,
              context: ctx,
              note: note,
              updatedAt: now
            };
            if (newKey !== existingKey) delete state.typos[existingKey];
            state.typos[newKey] = updated;
            bridge.showToast('已更新拼字地雷');
          }
        } else {
          bridge.recordTypo(w || '(手動)', c, ctx, note, meaning, pos);
          bridge.showToast('已加入拼字地雷榜');
        }
        bridge.commitSave();
        bridge.closeModal();
        renderTypoBoard();
      });
    });
  }

  /* -------------------------------------------------------------------
     Exports (CSV with UTF-8 BOM & Markdown for GitHub/Notion)
     ------------------------------------------------------------------- */
  function csvCell(val) {
    const s = String(val ?? '').replace(/"/g, '""');
    return `"${s}"`;
  }

  function exportUsagesCSV(list) {
    const bridge = B();
    if (!list.length) { bridge.showToast('目前沒有可匯出的資料'); return; }
    const headers = ['類別', '單元', '嚴重度', '預估扣分', '錯誤次數', '掌握狀態', '中文原句', '作答原句', '錯誤寫法', '正確寫法', '備註', '上次複習', '下次排程'];
    const rows = list.map(u => [
      u.category || '其他',
      u.unit || '',
      SEV_META[u.severity]?.label || '中度',
      u.deduct ?? 0.5,
      u.count || 1,
      SRS_LABEL[u.srs] || '還不熟',
      u.zh || '',
      resolveUserAnswer(u),
      u.snippet || '',
      u.correction || '',
      u.note || '',
      u.lastReviewedAt ? formatShortDate(u.lastReviewedAt) : '',
      u.nextReviewAt ? formatShortDate(u.nextReviewAt) : ''
    ].map(csvCell).join(','));
    const csv = '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\n');
    bridge.downloadFile(csv, `gsat-errorbook-${bridge.todayKey()}.csv`, 'text/csv;charset=utf-8');
    bridge.showToast(`已匯出 ${list.length} 筆 CSV`);
  }

  function exportUsagesMD(list) {
    const bridge = B();
    if (!list.length) { bridge.showToast('目前沒有可匯出的資料'); return; }
    const lines = [
      `# 學測翻譯練功坊 · 錯題本 (${bridge.todayKey()})`,
      '',
      `共 ${list.length} 筆（依目前篩選條件匯出）`,
      ''
    ];
    list.forEach((u, idx) => {
      lines.push(`### ${idx + 1}. [${u.category || '其他'}]${u.unit ? ` ${u.unit}` : ''} · ×${u.count} · ${SRS_LABEL[u.srs] || '還不熟'}`);
      const ua = resolveUserAnswer(u);
      if (u.zh) lines.push(`- **原句**：${u.zh}`);
      if (ua) lines.push(`- **作答原句**：${ua}`);
      if (u.snippet) lines.push(`- **誤**：~~${u.snippet}~~`);
      lines.push(`- **正**：**${u.correction}**`);
      if (u.note) lines.push(`- **提醒**：${u.note}`);
      lines.push('');
    });
    bridge.downloadFile(lines.join('\n'), `gsat-errorbook-${bridge.todayKey()}.md`, 'text/markdown;charset=utf-8');
    bridge.showToast(`已匯出 ${list.length} 筆 Markdown`);
  }


  /* -------------------------------------------------------------------
     Event Wiring, Keyboard Shortcuts & Live Import Watcher
     ------------------------------------------------------------------- */
  function bindEvents() {
    const bridge = B();
    if (!bridge) return;

    document.querySelectorAll('#view-errors .seg-tab').forEach(t => {
      t.addEventListener('click', () => {
        switchErrTab(t.dataset.errtab);
        renderSummary();
      });
    });

    const printBtn = document.getElementById('btn-open-print-cfg');
    if (printBtn) printBtn.addEventListener('click', () => bridge.openPrintConfigModal());

    const clearCatBtn = document.getElementById('btn-eb-clear-cat');
    if (clearCatBtn) clearCatBtn.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      clearSessionLock();
      usageCatFilter = 'ALL';
      renderUsageNotebook();
    });

    const chkMask = document.getElementById('chk-mask-answers');
    if (chkMask) chkMask.addEventListener('change', e => {
      bridge.getState().settings.maskUsageAnswers = e.target.checked;
      manualRevealAll = false;
      bridge.commitSave();
      renderUsageNotebook();
    });

    // Compact / Edit mode toggle
    document.querySelectorAll('#eb-mode-toggle .eb-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const ui = loadUiState(bridge.getState());
        ui.viewMode = btn.dataset.ebMode === 'edit' ? 'edit' : 'compact';
        saveUiState();
        renderUsageNotebook();
      });
    });

    // Advanced filter drawer toggle
    const advBtn = document.getElementById('btn-eb-adv-toggle');
    if (advBtn) advBtn.addEventListener('click', () => {
      const ui = loadUiState(bridge.getState());
      ui.advFilterOpen = !ui.advFilterOpen;
      saveUiState();
      const panel = document.getElementById('eb-adv-filters');
      if (panel) panel.style.display = ui.advFilterOpen ? 'grid' : 'none';
      advBtn.classList.toggle('is-open', ui.advFilterOpen);
    });

    const searchInput = document.getElementById('usage-search');
    if (searchInput) searchInput.addEventListener('input', () => {
      clearSessionLock();
      renderUsageNotebook();
    });

    const searchClear = document.getElementById('btn-eb-search-clear');
    if (searchClear && searchInput) searchClear.addEventListener('click', () => {
      searchInput.value = '';
      clearSessionLock();
      renderUsageNotebook();
      searchInput.focus();
    });

    ['eb-sev-filter', 'eb-unit-filter', 'usage-group-by', 'usage-sort-by'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (id === 'eb-sev-filter') usageSevFilter = el.value;
        if (id === 'eb-unit-filter') usageUnitFilter = el.value;
        clearSessionLock();
        renderUsageNotebook();
      });
    });

    document.querySelectorAll('#usage-srs-filter .chip').forEach(c => {
      c.addEventListener('click', () => {
        clearSessionLock();
        usageSrsFilter = c.dataset.usrs;
        syncSrsChipUI();
        renderUsageNotebook();
      });
    });

    const addUsageBtn = document.getElementById('btn-add-usage');
    if (addUsageBtn) addUsageBtn.addEventListener('click', () => openUsageModal(null));

    // Typo board controls
    document.querySelectorAll('#typo-filter-row .chip').forEach(c => {
      c.addEventListener('click', () => {
        document.querySelectorAll('#typo-filter-row .chip').forEach(x => x.classList.remove('active'));
        c.classList.add('active');
        typoFilter = c.dataset.tfilter;
        renderTypoBoard();
      });
    });
    const typoSearch = document.getElementById('eb-typo-search');
    if (typoSearch) typoSearch.addEventListener('input', renderTypoBoard);
    const typoClear = document.getElementById('btn-eb-typo-clear');
    if (typoClear && typoSearch) typoClear.addEventListener('click', () => {
      typoSearch.value = '';
      renderTypoBoard();
      typoSearch.focus();
    });
    const typoSortSel = document.getElementById('eb-typo-sort');
    if (typoSortSel) typoSortSel.addEventListener('change', () => {
      typoSort = typoSortSel.value;
      renderTypoBoard();
    });

    const drillBtn = document.getElementById('btn-start-typo-drill');
    if (drillBtn) drillBtn.addEventListener('click', () => bridge.startDrill());

    const addTypoBtn = document.getElementById('btn-add-typo');
    if (addTypoBtn) addTypoBtn.addEventListener('click', () => openTypoModal(null));

    // Quick Review tab controls
    document.querySelectorAll('#eb-quick-threshold-row .chip').forEach(c => {
      c.addEventListener('click', () => {
        const ui = loadUiState(bridge.getState());
        ui.quickThreshold = c.dataset.qth;
        saveUiState();
        quickShuffleSeed = false;
        renderQuickReview(true);
      });
    });
    document.querySelectorAll('#eb-quick-display-toggle .eb-mode-btn').forEach(b => {
      b.addEventListener('click', () => {
        const ui = loadUiState(bridge.getState());
        ui.quickDisplay = b.dataset.qdisp === 'list' ? 'list' : 'card';
        saveUiState();
        renderQuickReview(false);
      });
    });

    // Keyboard shortcuts for Quick Review single-card mode
    document.addEventListener('keydown', ev => {
      if (activeTab !== 'quick') return;
      const view = document.getElementById('view-errors');
      if (!view || !view.classList.contains('active')) return;
      const modal = document.getElementById('modal-backdrop');
      if (modal && modal.classList.contains('open')) return;
      const tag = (ev.target && ev.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const ui = loadUiState(bridge.getState());
      if (ui.quickDisplay !== 'card' || quickDone || !quickQueueKeys.length) return;

      if (ev.code === 'Space' || ev.key === 'Enter') {
        if (!quickRevealed) {
          ev.preventDefault();
          quickRevealed = true;
          renderQuickReview(false);
        }
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        if (quickIdx < quickQueueKeys.length - 1) { quickIdx++; quickRevealed = false; renderQuickReview(false); }
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        if (quickIdx > 0) { quickIdx--; quickRevealed = false; renderQuickReview(false); }
      } else if (quickRevealed && (ev.key === '1' || ev.key === '2' || ev.key === '3')) {
        ev.preventDefault();
        const allGroups = buildAllSentenceGroups(bridge.getState());
        const g = allGroups.find(x => x.key === quickQueueKeys[quickIdx]);
        if (g) gradeQuickSentence(g, ev.key === '1' ? 'hard' : ev.key === '2' ? 'mid' : 'done');
      }
    });

    // Live watcher so sidebar red dot appears immediately after AI batch import
    if (!observerBound) {
      observerBound = true;
      document.addEventListener('click', ev => {
        if (ev.target && ev.target.closest && ev.target.closest('#btn-commit-ai-imp')) {
          setTimeout(() => { syncNavAndTabDots(); }, 60);
        }
      });
    }

    window.addEventListener('resize', () => {
      if (activeTab === 'usage' && loadUiState(bridge.getState()).viewMode === 'edit') {
        autoResizeAllNotes();
      }
    });
  }

  function init() {
    if (initialized) return;
    if (!ensureEnhancedDOM()) return;
    if (!B()) return;
    ensureSentenceGroupOption();
    loadUiState(B().getState());
    initialized = true;
    bindEvents();
    syncNavAndTabDots();
  }

  function render() {
    init();
    clearSessionLock();
    renderUsageNotebook();
    renderTypoBoard();
    if (activeTab === 'quick') renderQuickReview(true);
    syncNavAndTabDots();
  }

  window.ErrorBook = {
    init,
    render,
    renderUsage: renderUsageNotebook,
    renderTypos: renderTypoBoard,
    renderQuick: renderQuickReview,
    openUsageModal,
    openTypoModal,
    openFlashReview,
    normalizeUsageItem,
    normalizeTypoItem
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
