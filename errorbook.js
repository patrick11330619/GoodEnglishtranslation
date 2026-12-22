/* =====================================================================
   學測翻譯練功坊 — Error Book Module v5 (errorbook.js)
   - 防跳位：掌握度評分不更動排序基準、保留當次篩選暫留與捲動錨點
   - 精簡瀏覽模式（預設）／精批編輯模式切換，弱點圖與進階篩選預設收合
   - 三分頁：用法／文法｜拼字地雷｜快速複習（預設：全句皆已精通，支援鍵盤操作）
   - 新批改紅點提醒（依 aiLogs.importedAt，首升不誤亮，單分頁標為已讀）
   - 獨立星號標註系統（句子／單筆用法／拼字皆可打星號，與熟練度分離）
   - 拼字難度分級（基礎／進階／困難自動估算＋手動覆寫、篩選與排序）
   - 5 秒浮動 Undo 復原列＋拼字膠囊快速 ✓ 連對＋CSV / MD 強化匯出
   - 完整相容主檔 state.usages / state.typos 與 gsat_translation_studio_v1
   ===================================================================== */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const UI_STORAGE_KEY = 'gsat_errorbook_ui_v1';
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

  const TYPO_DIFF_META = {
    easy: { label: '基礎', short: '易', rank: 0 },
    mid:  { label: '進階', short: '中', rank: 1 },
    hard: { label: '困難', short: '難', rank: 2 }
  };
  const TYPO_DIFF_CYCLE = ['auto', 'easy', 'mid', 'hard'];

  // Module-local UI state
  let initialized = false;
  let activeTab = 'usage'; // 'usage' | 'typos' | 'quick'
  let usageCatFilter = 'ALL';
  let usageSrsFilter = 'all'; // 'all' | 'due' | 'new' | 'hard' | 'mid' | 'done'
  let usageStarOnly = false;
  let usageSevFilter = 'ALL'; // 'ALL' | 'high' | 'mid' | 'low'
  let usageUnitFilter = 'ALL';
  let typoFilter = 'danger'; // 'danger' | 'cleared' | 'all'
  let typoDiffFilter = 'ALL'; // 'ALL' | 'easy' | 'mid' | 'hard'
  let typoStarOnly = false;
  let typoSort = 'mistakes'; // 'mistakes' | 'recent' | 'alpha' | 'streak' | 'diff_desc' | 'diff_asc'
  let quickStarOnly = false;
  let quickIdx = 0;
  let quickRevealed = false;
  let quickStats = { reviewed: 0, stuck: 0, warm: 0, mastered: 0 };
  let quickSessionOrder = []; // locked keys while staying on quick tab
  const quickListOpenState = new Map(); // groupKey -> boolean

  let manualRevealAll = false;
  const sentenceOpenState = new Map(); // groupKey -> boolean
  const sentenceActiveVer = new Map(); // groupKey -> 'corrected' | 'polished' | 'ref'

  // Anti-jump state (Problem 1)
  const sessionKeepIds = new Set(); // usage IDs kept visible after SRS change until filter changes
  let lockedGroupOrder = null;      // array of group keys preserved across SRS clicks
  let lockedFlatOrder = null;       // array of usage IDs preserved across SRS clicks

  // 5-second Undo state
  let undoTimer = null;
  let undoHandler = null;

  // Persistent ErrorBook UI preferences (kept separate from gsat_translation_studio_v1)
  function defaultUiState() {
    return {
      readLogBaselineAt: 0,
      lastReadUsageAt: 0,
      lastReadTypoAt: 0,
      readSentenceMap: {},
      readTypoMap: {},
      starredSentences: {},
      starredUsages: {},
      starredTypos: {},
      typoDifficulty: {},
      viewMode: 'compact',        // 'compact' | 'edit'
      chartOpen: false,
      advFilterOpen: false,
      quickThreshold: 'all_done', // 'all_done' | 'no_hard' | 'done_due'
      quickLayout: 'card'         // 'card' | 'list'
    };
  }

  let ui = loadUiState();

  function loadUiState() {
    const def = defaultUiState();
    try {
      const raw = localStorage.getItem(UI_STORAGE_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return def;
      return {
        ...def,
        ...parsed,
        readSentenceMap: parsed.readSentenceMap && typeof parsed.readSentenceMap === 'object' ? parsed.readSentenceMap : {},
        readTypoMap: parsed.readTypoMap && typeof parsed.readTypoMap === 'object' ? parsed.readTypoMap : {},
        starredSentences: parsed.starredSentences && typeof parsed.starredSentences === 'object' ? parsed.starredSentences : {},
        starredUsages: parsed.starredUsages && typeof parsed.starredUsages === 'object' ? parsed.starredUsages : {},
        starredTypos: parsed.starredTypos && typeof parsed.starredTypos === 'object' ? parsed.starredTypos : {},
        typoDifficulty: parsed.typoDifficulty && typeof parsed.typoDifficulty === 'object' ? parsed.typoDifficulty : {},
        viewMode: parsed.viewMode === 'edit' ? 'edit' : 'compact',
        quickThreshold: ['all_done', 'no_hard', 'done_due'].includes(parsed.quickThreshold) ? parsed.quickThreshold : 'all_done',
        quickLayout: parsed.quickLayout === 'list' ? 'list' : 'card'
      };
    } catch (_) {
      return def;
    }
  }

  function saveUiState() {
    try {
      localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(ui));
    } catch (_) {}
  }

  function ensureReadBaseline(state) {
    try {
      const exists = localStorage.getItem(UI_STORAGE_KEY);
      if (exists) return;
    } catch (_) {
      return;
    }
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    const maxAt = logs.reduce((m, l) => Math.max(m, Number(l?.importedAt) || 0), 0);
    const seedAt = maxAt || Date.now();
    ui.readLogBaselineAt = seedAt;
    ui.lastReadUsageAt = seedAt;
    ui.lastReadTypoAt = seedAt;
    saveUiState();
  }

  function clearStabilityLocks() {
    sessionKeepIds.clear();
    lockedGroupOrder = null;
    lockedFlatOrder = null;
  }

  function normZhKey(s) {
    return String(s || '')
      .replace(/\s+/g, '')
      .replace(/[。？！；，、,.?!;:'"“”‘’]/g, '')
      .toLowerCase();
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

  /* -------------------------------------------------------------------
     Spelling Difficulty Classifier (transparent lexical heuristic + manual override)
     ------------------------------------------------------------------- */
  function estimateTypoDifficulty(word) {
    const raw = String(word || '').trim();
    const w = raw.toLowerCase();
    const alpha = w.replace(/[^a-z]/g, '');
    const len = alpha.length;
    if (!len) return { level: 'easy', score: 0 };

    let score = 0;
    if (len <= 5) score += 18;
    else if (len <= 7) score += 34;
    else if (len <= 9) score += 50;
    else if (len <= 11) score += 64;
    else score += 78;

    // Double letters (common GSAT trap: accommodate, necessary, embarrass, occurred)
    const doubles = alpha.match(/([a-z])\1/g) || [];
    if (doubles.length >= 2) score += 26;
    else if (doubles.length === 1) score += 14;

    // Confusing vowel clusters & tricky endings
    const trapMatches = [
      /(ie|ei)/,
      /(ough|augh|eigh)/,
      /(eous|ious|uous|eous)/,
      /(ence|ance|ency|ancy)/,
      /(ible|able)/,
      /(tion|sion|cian|tial|cial|ssion)/,
      /(ary|ery|ory)$/,
      /(sch|chr|rh|ph|ps|pt|pn|gn|kn|wr)/,
      /(mb|mn|bt)$/,
      /sc(?=[eiy])/,
      /qu/
    ];
    let trapHits = 0;
    trapMatches.forEach(rx => { if (rx.test(alpha)) trapHits += 1; });
    score += Math.min(34, trapHits * 11);

    // Multi-word / hyphen / apostrophe phrase
    if (/[\s'-]/.test(w)) score += 10;

    let level = 'easy';
    if (score >= 72) level = 'hard';
    else if (score >= 45) level = 'mid';
    return { level, score };
  }

  function resolveTypoDifficulty(typoKey, word) {
    const k = String(typoKey || word || '').trim().toLowerCase();
    const manual = k && ui.typoDifficulty[k];
    if (manual === 'easy' || manual === 'mid' || manual === 'hard') {
      return { level: manual, manual: true, autoLevel: estimateTypoDifficulty(word).level };
    }
    const est = estimateTypoDifficulty(word);
    return { level: est.level, manual: false, autoLevel: est.level, score: est.score };
  }

  function cycleTypoDifficulty(typoKey, word) {
    const k = String(typoKey || word || '').trim().toLowerCase();
    if (!k) return null;
    const cur = ui.typoDifficulty[k] || 'auto';
    const next = TYPO_DIFF_CYCLE[(TYPO_DIFF_CYCLE.indexOf(cur) + 1) % TYPO_DIFF_CYCLE.length];
    if (next === 'auto') delete ui.typoDifficulty[k];
    else ui.typoDifficulty[k] = next;
    saveUiState();
    return resolveTypoDifficulty(k, word);
  }

  /* -------------------------------------------------------------------
     Starred Bookmark Helpers (completely independent from SRS mastery)
     ------------------------------------------------------------------- */
  function isSentenceStarred(sentKey) {
    return !!ui.starredSentences[sentKey];
  }
  function isUsageStarred(uid) {
    return !!ui.starredUsages[uid];
  }
  function isTypoStarred(typoKey) {
    const k = String(typoKey || '').trim().toLowerCase();
    return !!(k && ui.starredTypos[k]);
  }
  function toggleSentenceStar(sentKey) {
    if (!sentKey) return false;
    if (ui.starredSentences[sentKey]) delete ui.starredSentences[sentKey];
    else ui.starredSentences[sentKey] = true;
    saveUiState();
    return !!ui.starredSentences[sentKey];
  }
  function toggleUsageStar(uid) {
    if (!uid) return false;
    if (ui.starredUsages[uid]) delete ui.starredUsages[uid];
    else ui.starredUsages[uid] = true;
    saveUiState();
    return !!ui.starredUsages[uid];
  }
  function toggleTypoStar(typoKey) {
    const k = String(typoKey || '').trim().toLowerCase();
    if (!k) return false;
    if (ui.starredTypos[k]) delete ui.starredTypos[k];
    else ui.starredTypos[k] = true;
    saveUiState();
    return !!ui.starredTypos[k];
  }

  /* -------------------------------------------------------------------
     New AI Import Unread / Red-Dot Helpers
     ------------------------------------------------------------------- */
  function isSentenceUnread(g) {
    if (!g || !g.latestLogAt) return false;
    const seenAt = Math.max(
      Number(ui.readLogBaselineAt) || 0,
      Number(ui.lastReadUsageAt) || 0,
      Number(ui.readSentenceMap[g.key]) || 0
    );
    return g.latestLogAt > seenAt;
  }

  function markSentenceRead(sentKey, latestLogAt) {
    if (!sentKey || !latestLogAt) return false;
    const prev = Number(ui.readSentenceMap[sentKey]) || 0;
    if (latestLogAt <= Math.max(Number(ui.readLogBaselineAt) || 0, Number(ui.lastReadUsageAt) || 0, prev)) {
      return false;
    }
    ui.readSentenceMap[sentKey] = latestLogAt;
    saveUiState();
    return true;
  }

  function getLatestTypoLogMap(state) {
    const map = new Map(); // lower(correct) -> max importedAt
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    logs.forEach(l => {
      const ts = Number(l?.importedAt) || 0;
      if (!ts) return;
      (Array.isArray(l.typos) ? l.typos : []).forEach(t => {
        const k = String(t?.correct || '').trim().toLowerCase();
        if (!k) return;
        if (ts > (map.get(k) || 0)) map.set(k, ts);
      });
    });
    return map;
  }

  function isTypoUnread(typoKey, typoLogMap) {
    const k = String(typoKey || '').trim().toLowerCase();
    const latest = typoLogMap.get(k) || 0;
    if (!latest) return false;
    const seenAt = Math.max(
      Number(ui.readLogBaselineAt) || 0,
      Number(ui.lastReadTypoAt) || 0,
      Number(ui.readTypoMap[k]) || 0
    );
    return latest > seenAt;
  }

  function markTypoRead(typoKey, latestTs) {
    const k = String(typoKey || '').trim().toLowerCase();
    if (!k || !latestTs) return false;
    const prev = Number(ui.readTypoMap[k]) || 0;
    if (latestTs <= Math.max(Number(ui.readLogBaselineAt) || 0, Number(ui.lastReadTypoAt) || 0, prev)) return false;
    ui.readTypoMap[k] = latestTs;
    saveUiState();
    return true;
  }

  function getUnreadZeroErrLogs(state, allGroups) {
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    const seenGroupQIds = new Set();
    const seenGroupZhs = new Set();
    allGroups.forEach(g => {
      if (g.items.length > 0) {
        if (g.qId) seenGroupQIds.add(g.qId);
        const zk = normZhKey(g.zh);
        if (zk) seenGroupZhs.add(zk);
      }
    });
    const out = new Map();
    logs.forEach(l => {
      const ts = Number(l?.importedAt) || 0;
      if (!ts) return;
      const zk = normZhKey(l?.zh);
      if ((l?.id && seenGroupQIds.has(l.id)) || (zk && seenGroupZhs.has(zk))) return;
      const key = l?.id ? `zq:${l.id}` : `zz:${zk || l.uid}`;
      const seenAt = Math.max(
        Number(ui.readLogBaselineAt) || 0,
        Number(ui.lastReadUsageAt) || 0,
        Number(ui.readSentenceMap[key]) || 0
      );
      if (ts > seenAt) {
        const cur = out.get(key);
        if (!cur || ts > cur.importedAt) {
          out.set(key, { key, zh: l.zh || '（無標題句）', score: l.score, maxScore: l.maxScore || 4, typoCount: (l.typos || []).length, importedAt: ts });
        }
      }
    });
    return Array.from(out.values()).sort((a, b) => b.importedAt - a.importedAt);
  }

  function getUnreadCounts(state) {
    const usages = Array.isArray(state?.usages) ? state.usages : [];
    const allGroups = buildSentenceGroups(usages.map(normalizeUsageItem), state, { preserveOrder: true });
    const unreadUsageGroups = allGroups.filter(isSentenceUnread).length;
    const unreadZeroLogs = getUnreadZeroErrLogs(state, allGroups);
    const typoLogMap = getLatestTypoLogMap(state);
    const unreadTypos = Object.keys(state?.typos || {}).filter(tk => isTypoUnread(tk, typoLogMap)).length;
    return {
      usage: unreadUsageGroups,
      zeroErr: unreadZeroLogs.length,
      zeroLogs: unreadZeroLogs,
      typos: unreadTypos,
      total: unreadUsageGroups + unreadZeroLogs.length + unreadTypos,
      allGroups
    };
  }

  function syncNavRedDot(state) {
    const errNav = document.querySelector('.nav-item[data-view="errors"]');
    if (!errNav) return;
    const counts = getUnreadCounts(state || B()?.getState());
    let dot = document.getElementById('eb-nav-new-dot');
    if (!dot) {
      dot = document.createElement('span');
      dot.id = 'eb-nav-new-dot';
      dot.className = 'eb-nav-new-dot';
      dot.title = '有新匯入的批改紀錄';
      const labelSpan = errNav.querySelector('span');
      if (labelSpan) labelSpan.appendChild(dot);
      else errNav.appendChild(dot);
    }
    dot.style.display = counts.total > 0 ? 'inline-block' : 'none';
    const uDot = document.getElementById('eb-tab-dot-usage');
    if (uDot) uDot.style.display = (counts.usage + counts.zeroErr) > 0 ? 'inline-block' : 'none';
    const tDot = document.getElementById('eb-tab-dot-typos');
    if (tDot) tDot.style.display = counts.typos > 0 ? 'inline-block' : 'none';
    return counts;
  }

  /* -------------------------------------------------------------------
     5-second Floating Undo Bar
     ------------------------------------------------------------------- */
  function hideUndoBar() {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    undoHandler = null;
    const bar = document.getElementById('eb-undo-bar');
    if (bar) bar.classList.remove('show');
  }

  function showUndoBar(message, onUndo) {
    let bar = document.getElementById('eb-undo-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'eb-undo-bar';
      bar.className = 'eb-undo-bar';
      bar.innerHTML =
        '<span class="eb-undo-msg" id="eb-undo-msg"></span>' +
        '<button type="button" class="eb-undo-btn" id="eb-undo-act">復原</button>' +
        '<button type="button" class="eb-undo-close" id="eb-undo-close" aria-label="關閉">×</button>' +
        '<span class="eb-undo-prog" id="eb-undo-prog"></span>';
      document.body.appendChild(bar);
      bar.querySelector('#eb-undo-act').addEventListener('click', () => {
        const fn = undoHandler;
        hideUndoBar();
        if (typeof fn === 'function') fn();
      });
      bar.querySelector('#eb-undo-close').addEventListener('click', hideUndoBar);
    }
    if (undoTimer) clearTimeout(undoTimer);
    undoHandler = onUndo;
    const msgEl = bar.querySelector('#eb-undo-msg');
    if (msgEl) msgEl.textContent = message;
    const prog = bar.querySelector('#eb-undo-prog');
    if (prog) {
      prog.classList.remove('running');
      void prog.offsetWidth; // restart CSS transition
      prog.classList.add('running');
    }
    bar.classList.add('show');
    undoTimer = setTimeout(() => {
      hideUndoBar();
    }, 5000);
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

  function buildSentenceGroups(list, state, opts = {}) {
    const questions = Array.isArray(state.questions) ? state.questions : [];
    const logs = Array.isArray(state.aiLogs) ? state.aiLogs : [];
    const typosObj = state.typos || {};
    const now = opts.now || Date.now();

    const qById = new Map();
    const qByZh = new Map();
    questions.forEach(q => {
      if (q.id) qById.set(q.id, q);
      const zk = normZhKey(q.zh);
      if (zk && !qByZh.has(zk)) qByZh.set(zk, q);
    });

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
          latestLogAt: 0,
          sortRecentAt: 0,
          maxCount: 0,
          minSevRank: 9,
          totalDeduct: 0,
          minSrsRank: 9,
          anyDue: false,
          minNextReviewAt: Number.MAX_SAFE_INTEGER
        });
      }
      const g = groups.get(key);
      g.items.push(u);
      if (!g.unit && u.unit) g.unit = u.unit;
      if (!g.zh && u.zh) g.zh = u.zh;
      if (!g.userAnswer) g.userAnswer = resolveUserAnswer(u) || '';
      if ((u.updatedAt || 0) > g.updatedAt) g.updatedAt = u.updatedAt || 0;
      if ((u.count || 1) > g.maxCount) g.maxCount = u.count || 1;
      const sr = SEV_META[u.severity]?.rank ?? 2;
      if (sr < g.minSevRank) g.minSevRank = sr;
      g.totalDeduct += Number(u.deduct) || 0;
      const srsR = SRS_RANK[u.srs] ?? 0;
      if (srsR < g.minSrsRank) g.minSrsRank = srsR;
      if (isUsageDue(u, now)) g.anyDue = true;
      const nr = u.nextReviewAt || 0;
      if (nr < g.minNextReviewAt) g.minNextReviewAt = nr;
    });

    const visibleIds = new Set(list.map(u => u.id));
    (state.usages || []).forEach(raw => {
      if (visibleIds.has(raw.id)) return;
      const k = resolveKey(raw);
      if (groups.has(k)) groups.get(k).hiddenSiblingCount++;
    });

    groups.forEach(g => {
      const zKey = normZhKey(g.zh);
      g.logs = logs
        .filter(l => (g.qId && l.id === g.qId) || (zKey && normZhKey(l.zh) === zKey))
        .sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0));

      const latestLog = g.logs[0] || null;
      if (latestLog && latestLog.userAnswer) g.userAnswer = latestLog.userAnswer;
      g.latestLogAt = Number(latestLog?.importedAt) || 0;
      g.sortRecentAt = g.latestLogAt || g.updatedAt || 0;

      const typoMap = new Map();
      g.logs.forEach(l => {
        (Array.isArray(l.typos) ? l.typos : []).forEach(t => {
          const corr = String(t.correct || '').trim();
          if (!corr) return;
          const tk = corr.toLowerCase();
          if (!typoMap.has(tk)) {
            const stored = typosObj[tk] || null;
            typoMap.set(tk, {
              key: tk,
              hasStore: !!stored,
              correct: corr,
              wrong: String(t.wrong || '').trim(),
              meaning: t.meaning || stored?.meaning || '',
              pos: t.pos || stored?.pos || '',
              status: stored?.status || 'danger',
              correctStreak: stored ? (Number(stored.correctStreak) || 0) : 0
            });
          }
        });
      });
      Object.entries(typosObj).forEach(([tk, t]) => {
        if (!t || !zKey || normZhKey(t.context) !== zKey || typoMap.has(tk)) return;
        const wForms = Object.keys(t.wrongForms || {}).filter(w => w !== '(手動)');
        typoMap.set(tk, {
          key: tk,
          hasStore: true,
          correct: t.correct || tk,
          wrong: wForms[0] || '',
          meaning: t.meaning || '',
          pos: t.pos || '',
          status: t.status || 'danger',
          correctStreak: Number(t.correctStreak) || 0
        });
      });
      g.typos = Array.from(typoMap.values());
    });

    const arr = Array.from(groups.values());
    if (opts.preserveOrder) return arr;

    const sortMode = opts.sortMode || 'due';
    arr.sort((a, b) => {
      if (sortMode === 'due') {
        const ad = a.anyDue ? 0 : 1;
        const bd = b.anyDue ? 0 : 1;
        if (ad !== bd) return ad - bd;
        if (a.minNextReviewAt !== b.minNextReviewAt) return a.minNextReviewAt - b.minNextReviewAt;
        if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
        return b.sortRecentAt - a.sortRecentAt;
      }
      if (sortMode === 'severity') {
        if (a.minSevRank !== b.minSevRank) return a.minSevRank - b.minSevRank;
        if (b.totalDeduct !== a.totalDeduct) return b.totalDeduct - a.totalDeduct;
        if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
        return b.sortRecentAt - a.sortRecentAt;
      }
      if (sortMode === 'srs') {
        if (a.minSrsRank !== b.minSrsRank) return a.minSrsRank - b.minSrsRank;
        if (b.maxCount !== a.maxCount) return b.maxCount - a.maxCount;
        return b.sortRecentAt - a.sortRecentAt;
      }
      if (sortMode === 'recent') {
        return (b.sortRecentAt - a.sortRecentAt) || (b.maxCount - a.maxCount);
      }
      // default 'count'
      return (b.maxCount - a.maxCount) || (b.sortRecentAt - a.sortRecentAt);
    });
    return arr;
  }

  function applyLockedOrder(arr, keyFn, lockedList) {
    if (!lockedList || !lockedList.length) return arr;
    const rank = new Map();
    lockedList.forEach((k, i) => rank.set(k, i));
    return arr.slice().sort((a, b) => {
      const ra = rank.has(keyFn(a)) ? rank.get(keyFn(a)) : 999999;
      const rb = rank.has(keyFn(b)) ? rank.get(keyFn(b)) : 999999;
      return ra - rb;
    });
  }

  function getOrderedMixedMarks(g) {
    const marks = [];
    g.items.forEach((u, i) => marks.push({ key: `u:${i}`, type: 'usage', text: u.snippet }));
    g.typos.forEach((t, i) => marks.push({ key: `t:${i}`, type: 'typo', text: t.wrong }));
    const hl = g.userAnswer
      ? highlightMultiHtml(g.userAnswer, marks)
      : { html: '', matchedNums: new Set(), matchedKeys: new Set(), posMap: new Map() };
    const ordered = [];
    g.items.forEach((u, i) => {
      const key = `u:${i}`;
      ordered.push({ kind: 'usage', key, item: u, origOrder: i, pos: hl.posMap.get(key) || null });
    });
    g.typos.forEach((t, i) => {
      const key = `t:${i}`;
      ordered.push({ kind: 'typo', key, item: t, origOrder: g.items.length + i, pos: hl.posMap.get(key) || null });
    });
    ordered.sort((a, b) => {
      if (a.pos && b.pos) return (a.pos.start - b.pos.start) || (a.origOrder - b.origOrder);
      if (a.pos) return -1;
      if (b.pos) return 1;
      return a.origOrder - b.origOrder;
    });
    return { hl, ordered };
  }

  // Quick review pool builder
  function isGroupQualified(g, threshold, now) {
    if (!g.items.length) return false;
    if (threshold === 'no_hard') return g.items.every(u => u.srs === 'mid' || u.srs === 'done');
    if (threshold === 'done_due') return g.items.every(u => u.srs === 'done') && g.items.some(u => isUsageDue(u, now));
    // default 'all_done' (b2)
    return g.items.every(u => u.srs === 'done');
  }

  function getQuickReviewGroups(state, opts = {}) {
    const now = opts.now || Date.now();
    const threshold = opts.threshold || ui.quickThreshold || 'all_done';
    const starOnly = opts.starOnly != null ? opts.starOnly : quickStarOnly;
    const allGroups = buildSentenceGroups((state.usages || []).map(normalizeUsageItem), state, { sortMode: 'due', now });
    return allGroups.filter(g => {
      if (!isGroupQualified(g, threshold, now)) return false;
      if (starOnly) {
        const anyStar = isSentenceStarred(g.key) || g.items.some(u => isUsageStarred(u.id)) || g.typos.some(t => isTypoStarred(t.key));
        if (!anyStar) return false;
      }
      return true;
    });
  }

  // Legacy flash modal state (still exposed on window.ErrorBook.openFlashReview for compatibility)
  let flashQueue = [];
  let flashIdx = 0;
  let flashRevealed = false;
  let flashStats = { reviewed: 0, mastered: 0, hard: 0 };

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

  function applySrsUpdate(u, newLevel, save = true, touchSortAt = false) {
    normalizeUsageItem(u);
    const prev = {
      srs: u.srs,
      reviewCount: u.reviewCount,
      lastReviewedAt: u.lastReviewedAt,
      nextReviewAt: u.nextReviewAt,
      updatedAt: u.updatedAt
    };
    const now = Date.now();
    u.srs = newLevel;
    u.reviewCount = (u.reviewCount || 0) + 1;
    u.lastReviewedAt = now;
    const days = computeIntervalDays(newLevel, u.reviewCount);
    u.nextReviewAt = now + days * DAY_MS;
    if (touchSortAt) u.updatedAt = now; // kept false on review clicks to avoid jumping!
    if (save && B()) {
      B().commitSave();
    }
    return { days, prev };
  }

  function restoreUsageSnapshot(u, snap) {
    if (!u || !snap) return;
    u.srs = snap.srs;
    u.reviewCount = snap.reviewCount;
    u.lastReviewedAt = snap.lastReviewedAt;
    u.nextReviewAt = snap.nextReviewAt;
    u.updatedAt = snap.updatedAt;
  }

  function captureAnchor(anchorSelector) {
    const scroller = document.getElementById('main-scroll');
    const el = anchorSelector ? document.querySelector(anchorSelector) : null;
    if (!scroller || !el) return null;
    const scRect = scroller.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    return { selector: anchorSelector, relTop: elRect.top - scRect.top, scrollTop: scroller.scrollTop };
  }

  function restoreAnchor(anchor) {
    if (!anchor) return;
    const scroller = document.getElementById('main-scroll');
    const el = document.querySelector(anchor.selector);
    if (!scroller) return;
    if (el) {
      const scRect = scroller.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const delta = (elRect.top - scRect.top) - anchor.relTop;
      if (Math.abs(delta) > 1) scroller.scrollTop += delta;
    } else {
      scroller.scrollTop = anchor.scrollTop;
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

    // 1. Keep header ultra clean (b2: hide legacy #btn-eb-flash-review; quick review lives in tab 3)
    const legacyFlash = document.getElementById('btn-eb-flash-review');
    if (legacyFlash) legacyFlash.style.display = 'none';
    const printBtn = document.getElementById('btn-open-print-cfg');
    if (printBtn && printBtn.parentElement && !document.getElementById('eb-head-actions')) {
      const wrap = document.createElement('div');
      wrap.id = 'eb-head-actions';
      wrap.className = 'eb-head-actions';
      printBtn.parentElement.insertBefore(wrap, printBtn);
      wrap.appendChild(printBtn);
    }

    // 2. Upgrade .seg-tabs into 3 tabs: 用法／文法 | 拼字地雷 | 快速複習 (a1)
    const segTabs = view.querySelector('.seg-tabs');
    if (segTabs) {
      segTabs.classList.add('eb-seg-3');
      const uTab = segTabs.querySelector('[data-errtab="usage"]');
      if (uTab && !document.getElementById('eb-tab-dot-usage')) {
        uTab.innerHTML = '<span>用法／文法</span><span class="eb-tab-dot" id="eb-tab-dot-usage"></span>';
      }
      const tTab = segTabs.querySelector('[data-errtab="typos"]');
      if (tTab && !document.getElementById('eb-tab-dot-typos')) {
        tTab.innerHTML = '<span>拼字地雷</span><span class="eb-tab-dot" id="eb-tab-dot-typos"></span>';
      }
      if (!segTabs.querySelector('[data-errtab="quick"]')) {
        const qTab = document.createElement('button');
        qTab.type = 'button';
        qTab.className = 'seg-tab';
        qTab.dataset.errtab = 'quick';
        qTab.innerHTML = '<span>快速複習</span><span class="eb-tab-cnt" id="eb-tab-cnt-quick">0</span>';
        segTabs.appendChild(qTab);
      }

      // Slim single-row stats strip + thin mastery bar
      if (!document.getElementById('eb-compact-stats')) {
        const strip = document.createElement('div');
        strip.id = 'eb-compact-stats';
        strip.className = 'eb-compact-stats';
        segTabs.insertAdjacentElement('afterend', strip);

        const mastery = document.createElement('div');
        mastery.id = 'eb-mastery-wrap';
        mastery.className = 'eb-mastery-wrap';
        strip.insertAdjacentElement('afterend', mastery);
      }
    }

    // 3. Create 3rd panel #panel-quick
    const panelTypos = document.getElementById('panel-typos');
    if (panelTypos && !document.getElementById('panel-quick')) {
      const pq = document.createElement('div');
      pq.id = 'panel-quick';
      pq.style.display = 'none';
      pq.style.flexDirection = 'column';
      pq.style.gap = '10px';
      panelTypos.insertAdjacentElement('afterend', pq);
    }

    // 4. Zero-error newly graded banner inside #panel-usage
    const panelUsage = document.getElementById('panel-usage');
    if (panelUsage && !document.getElementById('eb-zero-new-banner')) {
      const zBanner = document.createElement('div');
      zBanner.id = 'eb-zero-new-banner';
      zBanner.className = 'eb-zero-new-banner';
      zBanner.style.display = 'none';
      panelUsage.insertBefore(zBanner, panelUsage.firstChild);
    }

    // 5. Collapse weakness chart card by default (slim layout)
    const chartEl = document.getElementById('usage-weak-chart');
    if (chartEl && !document.getElementById('eb-chart-details')) {
      const chartCard = chartEl.closest('.card');
      if (chartCard) {
        chartCard.classList.add('eb-chart-card');
        const oldHead = chartCard.querySelector('.card-header');
        const chkMask = document.getElementById('chk-mask-answers');
        const maskLabel = chkMask ? chkMask.closest('label') : null;

        const details = document.createElement('details');
        details.id = 'eb-chart-details';
        details.className = 'eb-chart-details';
        details.open = !!ui.chartOpen;

        const summary = document.createElement('summary');
        summary.className = 'eb-chart-summary';
        summary.innerHTML =
          '<span class="eb-chart-sum-left"><strong>弱點分佈圖</strong><span class="eb-chart-top-hint" id="eb-chart-top-hint"></span></span>' +
          '<span class="eb-chart-sum-right" id="eb-chart-sum-right"></span>';
        details.appendChild(summary);

        const body = document.createElement('div');
        body.className = 'eb-chart-body';
        body.appendChild(chartEl);
        details.appendChild(body);

        const rightSlot = summary.querySelector('#eb-chart-sum-right');
        const clearCatBtn = document.createElement('button');
        clearCatBtn.id = 'btn-eb-clear-cat';
        clearCatBtn.type = 'button';
        clearCatBtn.className = 'eb-link-btn';
        clearCatBtn.style.display = 'none';
        clearCatBtn.textContent = '清除類別';
        rightSlot.appendChild(clearCatBtn);
        if (maskLabel) {
          maskLabel.classList.add('eb-mask-pill');
          rightSlot.appendChild(maskLabel);
        }

        chartCard.innerHTML = '';
        chartCard.appendChild(details);
      }
    }

    // 6. Streamline filter card inside #panel-usage
    const searchInput = document.getElementById('usage-search');
    if (searchInput && !document.getElementById('btn-eb-search-clear')) {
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

      // Compact / Edit mode toggle pill
      const modeBtn = document.createElement('button');
      modeBtn.type = 'button';
      modeBtn.id = 'btn-eb-view-mode';
      modeBtn.className = 'eb-toolbar-btn';
      modeBtn.title = '切換精簡瀏覽／精批編輯模式';
      row.appendChild(modeBtn);

      // Advanced filter toggle
      const advBtn = document.createElement('button');
      advBtn.type = 'button';
      advBtn.id = 'btn-eb-adv-toggle';
      advBtn.className = 'eb-toolbar-btn';
      advBtn.innerHTML = '篩選<span class="eb-adv-cnt" id="eb-adv-cnt"></span>';
      row.appendChild(advBtn);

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
        // Make recent the gentle default so imported sentences stay in chronological order
        if (!srtSel.dataset.ebDefaultSet) {
          srtSel.value = 'recent';
          srtSel.dataset.ebDefaultSet = '1';
        }
      }

      const advPanel = document.createElement('div');
      advPanel.id = 'eb-adv-filters';
      advPanel.className = 'eb-adv-filters';
      advPanel.style.display = ui.advFilterOpen ? 'block' : 'none';

      const selRow = document.createElement('div');
      selRow.className = 'eb-select-row';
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

      selRow.appendChild(sevSel);
      selRow.appendChild(unitSel);
      if (grpSel) selRow.appendChild(grpSel);
      if (srtSel) selRow.appendChild(srtSel);
      advPanel.appendChild(selRow);
      row.insertAdjacentElement('afterend', advPanel);
    }

    // 7. Upgrade #usage-srs-filter chips with 今日到期, 新批改 (red dot), ★ 星號 (independent toggle)
    const srsRow = document.getElementById('usage-srs-filter');
    if (srsRow) {
      if (!srsRow.querySelector('[data-usrs="due"]')) {
        const dueChip = document.createElement('button');
        dueChip.type = 'button';
        dueChip.className = 'chip';
        dueChip.dataset.usrs = 'due';
        dueChip.textContent = '今日到期';
        const allChip = srsRow.querySelector('[data-usrs="all"]');
        if (allChip && allChip.nextSibling) srsRow.insertBefore(dueChip, allChip.nextSibling);
        else srsRow.appendChild(dueChip);
      }
      if (!srsRow.querySelector('[data-usrs="new"]')) {
        const newChip = document.createElement('button');
        newChip.type = 'button';
        newChip.className = 'chip';
        newChip.dataset.usrs = 'new';
        newChip.innerHTML = '新批改<span class="eb-chip-dot" id="eb-chip-dot-new"></span>';
        const dueChip = srsRow.querySelector('[data-usrs="due"]');
        if (dueChip && dueChip.nextSibling) srsRow.insertBefore(newChip, dueChip.nextSibling);
        else srsRow.appendChild(newChip);
      }
      if (!document.getElementById('btn-eb-usage-star-filter')) {
        const starChip = document.createElement('button');
        starChip.type = 'button';
        starChip.className = 'chip eb-chip-star';
        starChip.id = 'btn-eb-usage-star-filter';
        starChip.textContent = '★ 星號';
        const newChip = srsRow.querySelector('[data-usrs="new"]');
        if (newChip && newChip.nextSibling) srsRow.insertBefore(starChip, newChip.nextSibling);
        else srsRow.appendChild(starChip);
      }
    }

    // 8. Result Meta / Export Strip right before #usage-list
    const usageList = document.getElementById('usage-list');
    if (usageList && !document.getElementById('eb-result-meta')) {
      const meta = document.createElement('div');
      meta.id = 'eb-result-meta';
      meta.className = 'eb-result-meta';
      usageList.parentElement.insertBefore(meta, usageList);
    }

    // 9. Enhance #panel-typos with Star filter, Difficulty filter chips, Search, Sort & Meta/Export bar
    const typoList = document.getElementById('typo-list');
    if (typoList && !document.getElementById('eb-typo-search')) {
      const typoCard = typoList.previousElementSibling;
      if (typoCard) {
        const fRow = document.getElementById('typo-filter-row');
        if (fRow && !document.getElementById('btn-eb-typo-star-filter')) {
          const stChip = document.createElement('button');
          stChip.type = 'button';
          stChip.className = 'chip eb-chip-star';
          stChip.id = 'btn-eb-typo-star-filter';
          stChip.textContent = '★ 星號';
          fRow.appendChild(stChip);
        }

        const diffRow = document.createElement('div');
        diffRow.className = 'scroll-row eb-typo-diff-row';
        diffRow.id = 'eb-typo-diff-filter';
        diffRow.innerHTML =
          '<button type="button" class="chip active" data-tdiff="ALL">全部難度</button>' +
          '<button type="button" class="chip" data-tdiff="hard">困難</button>' +
          '<button type="button" class="chip" data-tdiff="mid">進階</button>' +
          '<button type="button" class="chip" data-tdiff="easy">基礎</button>';
        typoCard.appendChild(diffRow);

        const extra = document.createElement('div');
        extra.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;';
        extra.innerHTML =
          '<div class="eb-search-wrap">' +
          '<input class="input" id="eb-typo-search" placeholder="搜尋拼字、錯誤寫法或例句..." />' +
          '<button type="button" class="eb-search-clear" id="btn-eb-typo-clear" title="清除搜尋">×</button>' +
          '</div>' +
          '<select class="select" id="eb-typo-sort" style="width:auto; min-height:36px; padding:6px 8px; font-size:0.8rem;">' +
          '<option value="mistakes">錯最多次優先</option>' +
          '<option value="diff_desc">難度：困難→基礎</option>' +
          '<option value="diff_asc">難度：基礎→困難</option>' +
          '<option value="recent">最新錯誤優先</option>' +
          '<option value="alpha">字母 A→Z</option>' +
          '<option value="streak">連對進度優先</option>' +
          '</select>';
        typoCard.appendChild(extra);
      }

      if (!document.getElementById('eb-typo-meta')) {
        const tMeta = document.createElement('div');
        tMeta.id = 'eb-typo-meta';
        tMeta.className = 'eb-result-meta';
        typoList.parentElement.insertBefore(tMeta, typoList);
      }
    }

    syncViewModeBtn();
    return true;
  }

  function syncViewModeBtn() {
    const btn = document.getElementById('btn-eb-view-mode');
    if (!btn) return;
    const isEdit = ui.viewMode === 'edit';
    btn.classList.toggle('active', isEdit);
    btn.textContent = isEdit ? '精批編輯中' : '精簡瀏覽';
  }

  function syncAdvBtn() {
    const btn = document.getElementById('btn-eb-adv-toggle');
    const cntEl = document.getElementById('eb-adv-cnt');
    const panel = document.getElementById('eb-adv-filters');
    if (panel) panel.style.display = ui.advFilterOpen ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', !!ui.advFilterOpen);
    let activeCnt = 0;
    if (usageSevFilter !== 'ALL') activeCnt++;
    if (usageUnitFilter !== 'ALL') activeCnt++;
    if (usageCatFilter !== 'ALL') activeCnt++;
    if (cntEl) {
      cntEl.textContent = activeCnt ? String(activeCnt) : '';
      cntEl.style.display = activeCnt ? 'inline-flex' : 'none';
    }
  }

  /* -------------------------------------------------------------------
     Filtering & Sorting helpers
     ------------------------------------------------------------------- */
  function getFilteredUsages(stateOpt) {
    const state = stateOpt || B().getState();
    const now = Date.now();
    const kwEl = document.getElementById('usage-search');
    const kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
    const srtEl = document.getElementById('usage-sort-by');
    const srt = srtEl ? srtEl.value : 'recent';

    // Precompute sentence-level unread & star lookup for cross-item filtering
    const allGroups = buildSentenceGroups((state.usages || []).map(normalizeUsageItem), state, { preserveOrder: true, now });
    const unreadUsageIds = new Set();
    const starredGroupUsageIds = new Set();
    allGroups.forEach(g => {
      if (isSentenceUnread(g)) g.items.forEach(x => unreadUsageIds.add(x.id));
      const anyGrpStar = isSentenceStarred(g.key) || g.items.some(x => isUsageStarred(x.id)) || g.typos.some(t => isTypoStarred(t.key));
      if (anyGrpStar) g.items.forEach(x => starredGroupUsageIds.add(x.id));
    });

    const grpEl = document.getElementById('usage-group-by');
    const isSentMode = (grpEl ? grpEl.value : 'sentence') === 'sentence';

    const list = (state.usages || []).map(normalizeUsageItem).filter(u => {
      if (usageCatFilter !== 'ALL' && (u.category || '其他') !== usageCatFilter) return false;
      if (usageSevFilter !== 'ALL' && u.severity !== usageSevFilter) return false;
      if (usageUnitFilter !== 'ALL' && (u.unit || '未標註') !== usageUnitFilter) return false;
      if (kw) {
        const hay = `${u.zh || ''} ${u.snippet || ''} ${u.correction || ''} ${u.note || ''} ${u.category || ''} ${u.unit || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      if (usageStarOnly) {
        const okStar = isSentMode ? starredGroupUsageIds.has(u.id) : isUsageStarred(u.id);
        if (!okStar && !sessionKeepIds.has(u.id)) return false;
      }
      if (sessionKeepIds.has(u.id)) return true; // Anti-jump: keep just-reviewed item visible until filter changes
      if (usageSrsFilter === 'due' && !isUsageDue(u, now)) return false;
      if (usageSrsFilter === 'new' && !unreadUsageIds.has(u.id)) return false;
      if (usageSrsFilter !== 'all' && usageSrsFilter !== 'due' && usageSrsFilter !== 'new' && u.srs !== usageSrsFilter) return false;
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
        return b.count - a.count;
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
    document.querySelectorAll('#usage-srs-filter .chip[data-usrs]').forEach(c => {
      c.classList.toggle('active', c.dataset.usrs === usageSrsFilter);
    });
    const stBtn = document.getElementById('btn-eb-usage-star-filter');
    if (stBtn) stBtn.classList.toggle('active', usageStarOnly);
  }

  function syncTypoChipUI() {
    document.querySelectorAll('#typo-filter-row .chip[data-tfilter]').forEach(c => {
      c.classList.toggle('active', c.dataset.tfilter === typoFilter);
    });
    document.querySelectorAll('#eb-typo-diff-filter .chip[data-tdiff]').forEach(c => {
      c.classList.toggle('active', c.dataset.tdiff === typoDiffFilter);
    });
    const stBtn = document.getElementById('btn-eb-typo-star-filter');
    if (stBtn) stBtn.classList.toggle('active', typoStarOnly);
  }

  function switchErrTab(tab) {
    activeTab = (tab === 'typos' || tab === 'quick') ? tab : 'usage';
    clearStabilityLocks();
    document.querySelectorAll('#view-errors .seg-tab').forEach(x => {
      x.classList.toggle('active', x.dataset.errtab === activeTab);
    });
    const pu = document.getElementById('panel-usage');
    const pt = document.getElementById('panel-typos');
    const pq = document.getElementById('panel-quick');
    if (pu) pu.style.display = activeTab === 'usage' ? 'flex' : 'none';
    if (pt) pt.style.display = activeTab === 'typos' ? 'flex' : 'none';
    if (pq) pq.style.display = activeTab === 'quick' ? 'flex' : 'none';
    if (activeTab === 'usage') {
      renderUsageNotebook();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(autoResizeAllNotes);
    } else if (activeTab === 'typos') {
      renderTypoBoard();
    } else if (activeTab === 'quick') {
      quickSessionOrder = [];
      quickIdx = 0;
      quickRevealed = false;
      renderQuickReview();
    }
  }

  /* -------------------------------------------------------------------
     Render Compact Stats Strip, Mastery Bar & Red Dots
     ------------------------------------------------------------------- */
  function renderSummary() {
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureReadBaseline(state);
    const now = Date.now();
    const usages = (state.usages || []).map(normalizeUsageItem);
    const typos = Object.values(state.typos || {}).map(normalizeTypoItem);

    const dueCount = usages.filter(u => isUsageDue(u, now)).length;
    const hardCount = usages.filter(u => u.srs === 'hard').length;
    const midCount = usages.filter(u => u.srs === 'mid').length;
    const doneCount = usages.filter(u => u.srs === 'done').length;
    const activeTypoCount = typos.filter(t => t.status !== 'cleared').length;
    const totalU = usages.length;
    const masteryPct = totalU ? Math.round((doneCount / totalU) * 100) : 0;

    const unread = syncNavRedDot(state);
    const chipDotNew = document.getElementById('eb-chip-dot-new');
    if (chipDotNew) chipDotNew.style.display = unread.usage > 0 ? 'inline-block' : 'none';

    const quickCount = getQuickReviewGroups(state, { now }).length;
    const qCntEl = document.getElementById('eb-tab-cnt-quick');
    if (qCntEl) qCntEl.textContent = String(quickCount);

    const strip = document.getElementById('eb-compact-stats');
    if (strip) {
      strip.innerHTML = `
        <button type="button" class="eb-stat-pill is-due ${activeTab === 'usage' && usageSrsFilter === 'due' ? 'is-active' : ''}" data-eb-kpi="due">到期 <b>${dueCount}</b></button>
        <button type="button" class="eb-stat-pill is-hard ${activeTab === 'usage' && usageSrsFilter === 'hard' ? 'is-active' : ''}" data-eb-kpi="hard">還不熟 <b>${hardCount}</b></button>
        <button type="button" class="eb-stat-pill is-typo ${activeTab === 'typos' ? 'is-active' : ''}" data-eb-kpi="typos">拼字 <b>${activeTypoCount}</b></button>
        <button type="button" class="eb-stat-pill is-done ${activeTab === 'usage' && usageSrsFilter === 'done' ? 'is-active' : ''}" data-eb-kpi="done">熟練 <b>${masteryPct}%</b></button>`;

      strip.querySelectorAll('[data-eb-kpi]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.ebKpi;
          if (mode === 'typos') {
            switchErrTab('typos');
          } else {
            usageSrsFilter = (activeTab === 'usage' && usageSrsFilter === mode) ? 'all' : mode;
            clearStabilityLocks();
            switchErrTab('usage');
            syncSrsChipUI();
          }
          renderSummary();
        });
      });
    }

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

    // Zero-usage-error newly graded banner inside #panel-usage
    const zBanner = document.getElementById('eb-zero-new-banner');
    if (zBanner) {
      if (unread.zeroErr > 0) {
        zBanner.style.display = 'flex';
        const preview = unread.zeroLogs.slice(0, 2).map(x => esc(x.zh)).join('；');
        const more = unread.zeroLogs.length > 2 ? ` 等 ${unread.zeroLogs.length} 句` : '';
        zBanner.innerHTML = `
          <div class="eb-zero-new-info">
            <span class="eb-new-dot"></span>
            <span>新批改無用法錯題：<strong>${preview}</strong>${more}</span>
          </div>
          <button type="button" class="eb-link-btn" id="btn-eb-zero-read">標為已讀</button>`;
        zBanner.querySelector('#btn-eb-zero-read').addEventListener('click', () => {
          const prevMap = { ...ui.readSentenceMap };
          unread.zeroLogs.forEach(x => { ui.readSentenceMap[x.key] = x.importedAt; });
          saveUiState();
          renderSummary();
          showUndoBar(`已將 ${unread.zeroLogs.length} 句過關批改標為已讀`, () => {
            ui.readSentenceMap = prevMap;
            saveUiState();
            renderSummary();
          });
        });
      } else {
        zBanner.style.display = 'none';
      }
    }
  }

  /* -------------------------------------------------------------------
     Render Usage / Grammar Error Notebook
     ------------------------------------------------------------------- */
  function renderStarBtn(kind, key, starred, extraCls = '') {
    const label = starred ? '取消星號' : '加入星號';
    return `<button type="button" class="eb-star-btn ${starred ? 'is-starred' : ''} ${extraCls}" data-star-kind="${kind}" data-star-key="${esc(key)}" title="${label}" aria-label="${label}">${starred ? '★' : '☆'}</button>`;
  }

  function renderTypoChipHtml(t, num, matched, userAnswer, opts = {}) {
    const diff = resolveTypoDifficulty(t.key, t.correct);
    const dm = TYPO_DIFF_META[diff.level] || TYPO_DIFF_META.mid;
    const tStar = isTypoStarred(t.key);
    const wrongTrim = String(t.wrong || '').trim();
    const unMatchedTip = (!opts.hideUnmatched && userAnswer && wrongTrim && wrongTrim !== '(手動)' && !matched)
      ? '<span class="eb-unmatched-tip">（原句未直接比對到此片段）</span>' : '';
    const isCleared = t.status === 'cleared';
    const streak = Math.min(2, Number(t.correctStreak) || 0);
    return `
      <div class="eb-typo-row" style="align-items:center;">
        <div class="eb-typo-chip ${isCleared ? 'is-cleared' : ''}">
          ${num != null ? `<span class="eb-num-dot is-typo">${num}</span>` : ''}
          ${renderStarBtn('typo', t.key, tStar, 'is-mini')}
          <button type="button" class="eb-diff-mini is-${diff.level}" data-typo-diff="${esc(t.key)}" data-typo-word="${esc(t.correct)}" title="拼字難度：${dm.label}${diff.manual ? '（手動）' : '（自動）'}，點擊切換">${dm.short}</button>
          ${t.wrong ? `<s class="eb-typo-wrong">${esc(t.wrong)}</s> →` : ''}
          <strong>${esc(t.correct)}</strong>
          ${t.meaning ? `<span class="muted">${esc(t.meaning)}</span>` : ''}
          <button type="button" class="speaker-btn" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
          <button type="button" class="eb-typo-check ${isCleared ? 'is-cleared' : ''}" data-typo-ok="${esc(t.key)}" data-typo-word="${esc(t.correct)}" title="${isCleared ? '已解除地雷（點擊放回危險區）' : `拼對一次（連對 ${streak}/2 解除）`}">${isCleared ? '已解' : `✓${streak ? streak : ''}`}</button>
        </div>
        ${unMatchedTip}
      </div>`;
  }

  function renderUsageNotebook() {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureReadBaseline(state);
    const now = Date.now();
    const isCompact = ui.viewMode === 'compact';

    state.usages.forEach(normalizeUsageItem);
    syncUnitOptions();
    syncSrsChipUI();
    syncViewModeBtn();
    syncAdvBtn();

    // Weakness distribution bar chart (collapsible)
    const counts = {};
    state.usages.forEach(u => {
      const cat = u.category || '其他';
      counts[cat] = (counts[cat] || 0) + (u.count || 1);
    });
    const total = Object.values(counts).reduce((s, v) => s + v, 0) || 1;
    const sortedCats = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const topHint = document.getElementById('eb-chart-top-hint');
    if (topHint) {
      if (sortedCats.length) {
        const top2 = sortedCats.slice(0, 2).map(([c, v]) => `${c} ${Math.round((v / total) * 100)}%`).join(' · ');
        topHint.textContent = usageCatFilter !== 'ALL' ? `已篩選：${usageCatFilter}` : `Top：${top2}`;
      } else {
        topHint.textContent = '尚無資料';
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
          usageCatFilter = usageCatFilter === r.dataset.wcat ? 'ALL' : r.dataset.wcat;
          clearStabilityLocks();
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

    let list = getFilteredUsages(state);
    const grpEl = document.getElementById('usage-group-by');
    const grp = grpEl ? grpEl.value : 'sentence';
    const srtEl = document.getElementById('usage-sort-by');
    const srt = srtEl ? srtEl.value : 'recent';

    if (grp !== 'sentence' && lockedFlatOrder) {
      list = applyLockedOrder(list, u => u.id, lockedFlatOrder);
    }

    const unreadCounts = getUnreadCounts(state);
    const hasUsageUnread = (unreadCounts.usage + unreadCounts.zeroErr) > 0;

    // Result meta bar with per-tab mark-read (c2), expand/collapse, export
    const metaEl = document.getElementById('eb-result-meta');
    if (metaEl) {
      const catText = usageCatFilter !== 'ALL' ? ` · 類別「${esc(usageCatFilter)}」` : '';
      const starText = usageStarOnly ? ' · ★星號' : '';
      metaEl.innerHTML = `
        <span>顯示 <strong>${list.length}</strong> / ${state.usages.length} 筆${catText}${starText}</span>
        <span class="eb-mini-actions">
          ${hasUsageUnread ? '<button type="button" class="eb-link-btn eb-link-danger" id="btn-eb-mark-usage-read">標為已讀</button>' : ''}
          ${masked && list.length ? `<button type="button" class="eb-link-btn" id="btn-eb-toggle-reveal">${manualRevealAll ? '全部遮蓋' : '全部揭曉'}</button>` : ''}
          ${grp === 'sentence' && list.length ? '<button type="button" class="eb-link-btn" id="btn-eb-expand-all">展開</button><button type="button" class="eb-link-btn" id="btn-eb-collapse-all">收合</button>' : ''}
          ${state.usages.length ? '<button type="button" class="eb-link-btn" id="btn-eb-export-csv">CSV</button>' : ''}
          ${state.usages.length ? '<button type="button" class="eb-link-btn" id="btn-eb-export-md">MD</button>' : ''}
          ${hasActiveUsageFilters() ? '<button type="button" class="eb-link-btn" id="btn-eb-reset-filters">重設</button>' : ''}
        </span>`;

      const mrBtn = metaEl.querySelector('#btn-eb-mark-usage-read');
      if (mrBtn) mrBtn.addEventListener('click', () => {
        const prevTs = ui.lastReadUsageAt;
        const prevMap = { ...ui.readSentenceMap };
        const maxLog = (state.aiLogs || []).reduce((m, l) => Math.max(m, Number(l?.importedAt) || 0), 0);
        ui.lastReadUsageAt = Math.max(ui.lastReadUsageAt || 0, maxLog || Date.now());
        saveUiState();
        renderUsageNotebook();
        showUndoBar('已清除「用法／文法」分頁紅點', () => {
          ui.lastReadUsageAt = prevTs;
          ui.readSentenceMap = prevMap;
          saveUiState();
          renderUsageNotebook();
        });
      });
      const revBtn = metaEl.querySelector('#btn-eb-toggle-reveal');
      if (revBtn) revBtn.addEventListener('click', () => {
        manualRevealAll = !manualRevealAll;
        renderUsageNotebook();
      });
      const csvBtn = metaEl.querySelector('#btn-eb-export-csv');
      if (csvBtn) csvBtn.addEventListener('click', () => exportUsagesCSV(list));
      const mdBtn = metaEl.querySelector('#btn-eb-export-md');
      if (mdBtn) mdBtn.addEventListener('click', () => exportUsagesMD(list));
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

    const container = document.getElementById('usage-list');
    if (!container) return;
    container.classList.toggle('is-compact', isCompact);

    const shouldMask = masked && !manualRevealAll;

    const renderFlatCard = u => {
      const due = formatDueBadge(u, now);
      const dueNow = isUsageDue(u, now);
      const sev = SEV_META[u.severity] || SEV_META.mid;
      const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
      const deductTxt = u.deduct > 0 ? `-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}分` : '';
      const isKept = sessionKeepIds.has(u.id);
      const starred = isUsageStarred(u.id);

      if (isCompact) {
        return `
          <div class="err-card eb-flat-compact sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${isKept ? 'is-session-kept' : ''}" data-uid="${esc(u.id)}">
            <div class="eb-card-top">
              <div class="eb-badges">
                ${renderStarBtn('usage', u.id, starred, 'is-mini')}
                <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
                ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}</span>` : ''}
                <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
                ${isKept ? '<span class="eb-session-pill">本次已標記</span>' : ''}
              </div>
              <div class="eb-mini-srs">
                <button type="button" class="eb-msrs ${u.srs === 'hard' ? 'active-hard' : ''}" data-srs="${esc(u.id)}|hard">不熟</button>
                <button type="button" class="eb-msrs ${u.srs === 'mid' ? 'active-mid' : ''}" data-srs="${esc(u.id)}|mid">印象</button>
                <button type="button" class="eb-msrs ${u.srs === 'done' ? 'active-done' : ''}" data-srs="${esc(u.id)}|done">精通</button>
              </div>
            </div>
            ${u.zh ? `<div class="eb-zh-quote is-tight">${esc(u.zh)}</div>` : ''}
            <div class="eb-compact-pair">
              ${u.snippet ? `<span class="eb-cp-wrong">${esc(u.snippet)}</span><span class="eb-cp-arrow">→</span>` : ''}
              <span class="eb-cp-right ${shouldMask ? 'masked' : ''}" data-reveal-strip="1" title="點擊遮蓋／揭曉">
                <span class="right-text">${esc(u.correction)}</span>
                <button type="button" class="speaker-btn" data-speak="${esc(u.correction)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              </span>
            </div>
          </div>`;
      }

      const resolvedUa = resolveUserAnswer(u);
      const snpClean = String(u.snippet || '').trim();
      const uaHasSnippet = !!(snpClean && resolvedUa && resolvedUa.toLowerCase().includes(snpClean.toLowerCase()));
      const ctxDetailsHtml = resolvedUa ? `
          <details class="eb-ctx-details">
            <summary>展開查看原句與錯處</summary>
            <div class="eb-ctx-body">
              <div class="eb-ctx-sentence">${highlightSnippetHtml(resolvedUa, u.snippet)}</div>
              ${(snpClean && !uaHasSnippet) ? `<div class="eb-ctx-tip">對應錯誤片段：<s>${esc(snpClean)}</s></div>` : ''}
            </div>
          </details>` : '';

      return `
        <div class="err-card sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${dueNow && u.srs !== 'done' ? 'is-due' : ''} ${isKept ? 'is-session-kept' : ''}" data-uid="${esc(u.id)}">
          <div class="eb-card-top">
            <div class="eb-badges">
              ${renderStarBtn('usage', u.id, starred, 'is-mini')}
              <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
              ${u.unit ? `<span class="badge badge-topic">${esc(u.unit)}</span>` : ''}
              <span class="eb-badge-sev ${esc(u.severity)}">${sev.label}</span>
              ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}</span>` : ''}
              <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
              <span class="eb-badge-due ${due.cls}">${esc(due.text)}</span>
              ${isKept ? '<span class="eb-session-pill">本次已標記</span>' : ''}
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
          <div class="eb-schedule-meta">
            <span>上次複習：${formatShortDate(u.lastReviewedAt)}｜累計複習 ${u.reviewCount || 0} 次</span>
            <span>下次排程：${u.nextReviewAt ? formatShortDate(u.nextReviewAt) : '立即'}</span>
          </div>
          <textarea class="note-textarea" data-unote="${esc(u.id)}" placeholder="寫下文法提示、易混比較或個人記憶口訣…">${esc(u.note || '')}</textarea>
        </div>`;
    };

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
      container.innerHTML = list.map(renderFlatCard).join('');
    } else if (grp === 'sentence') {
      let groups = buildSentenceGroups(list, state, { sortMode: srt, now });
      if (lockedGroupOrder) {
        groups = applyLockedOrder(groups, g => g.key, lockedGroupOrder);
      }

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
            ? `${oldestLog.score} → ${latestLog.score} / ${maxS}`
            : `${latestLog.score} / ${maxS}`;
        }
        const dueCnt = g.items.filter(x => isUsageDue(x, now)).length;
        const unread = isSentenceUnread(g);
        const sStarred = isSentenceStarred(g.key);
        const anyKept = g.items.some(x => sessionKeepIds.has(x.id));
        const { hl, ordered } = getOrderedMixedMarks(g);

        const versions = [];
        if (latestLog?.corrected) versions.push({ k: 'corrected', label: '修正版', text: latestLog.corrected });
        if (latestLog?.polished) versions.push({ k: 'polished', label: '進階佳句', text: latestLog.polished });
        if (g.question?.answer) versions.push({ k: 'ref', label: '參考答案', text: g.question.answer });
        const activeVer = versions.some(v => v.k === sentenceActiveVer.get(g.key))
          ? sentenceActiveVer.get(g.key)
          : (versions[0]?.k || '');

        const retryBtn = g.question
          ? `<button type="button" class="eb-icon-btn eb-btn-retry" data-retry-q="${esc(g.question.id)}" data-retry-zh="${esc(g.zh)}" title="帶回練習室清空草稿重練此句">重練</button>`
          : '';

        const mixedSubHtml = ordered.map((entry, idx) => {
          const num = entry.pos ? entry.pos.num : (idx + 1);
          const matched = !!entry.pos;
          if (entry.kind === 'usage') {
            const u = entry.item;
            const due = formatDueBadge(u, now);
            const sev = SEV_META[u.severity] || SEV_META.mid;
            const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
            const snpTrim = String(u.snippet || '').trim();
            const unMatchedTip = (g.userAnswer && snpTrim && snpTrim !== '(手動)' && !matched)
              ? '<span class="eb-unmatched-tip">（未直接比對）</span>' : '';
            const isKept = sessionKeepIds.has(u.id);
            const uStar = isUsageStarred(u.id);
            const deductTxt = u.deduct > 0 ? `-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}` : '';

            if (isCompact) {
              return `
                <div class="eb-sub-compact sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${isKept ? 'is-session-kept' : ''}" data-uid="${esc(u.id)}">
                  <div class="eb-sc-head">
                    <div class="eb-badges">
                      <span class="eb-num-dot is-usage">${num}</span>
                      ${renderStarBtn('usage', u.id, uStar, 'is-mini')}
                      <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
                      ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}</span>` : ''}
                      ${u.count >= 2 ? `<span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>` : ''}
                      ${isKept ? '<span class="eb-session-pill">已標記</span>' : ''}
                      ${unMatchedTip}
                    </div>
                    <div class="eb-mini-srs">
                      <button type="button" class="eb-msrs ${u.srs === 'hard' ? 'active-hard' : ''}" data-srs="${esc(u.id)}|hard">不熟</button>
                      <button type="button" class="eb-msrs ${u.srs === 'mid' ? 'active-mid' : ''}" data-srs="${esc(u.id)}|mid">印象</button>
                      <button type="button" class="eb-msrs ${u.srs === 'done' ? 'active-done' : ''}" data-srs="${esc(u.id)}|done">精通</button>
                    </div>
                  </div>
                  <div class="eb-compact-pair">
                    ${u.snippet ? `<span class="eb-cp-wrong">${esc(u.snippet)}</span><span class="eb-cp-arrow">→</span>` : ''}
                    <span class="eb-cp-right ${shouldMask ? 'masked' : ''}" data-reveal-strip="1" title="點擊遮蓋／揭曉">
                      <span class="right-text">${esc(u.correction)}</span>
                      <button type="button" class="speaker-btn" data-speak="${esc(u.correction)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
                    </span>
                  </div>
                </div>`;
            }

            return `
            <div class="eb-sub-err sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${isKept ? 'is-session-kept' : ''}" data-uid="${esc(u.id)}">
              <div class="eb-card-top">
                <div class="eb-badges">
                  <span class="eb-num-dot is-usage">${num}</span>
                  ${renderStarBtn('usage', u.id, uStar, 'is-mini')}
                  <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
                  <span class="eb-badge-sev ${esc(u.severity)}">${sev.label}</span>
                  ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}分</span>` : ''}
                  <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
                  <span class="eb-badge-due ${due.cls}">${esc(due.text)}</span>
                  ${isKept ? '<span class="eb-session-pill">本次已標記</span>' : ''}
                  ${unMatchedTip}
                </div>
                <div class="eb-card-btns">
                  <button type="button" class="eb-icon-btn eb-btn-plus" data-plus-u="${esc(u.id)}" title="再錯一次">+1</button>
                  <button type="button" class="eb-icon-btn" data-edit-u="${esc(u.id)}" title="編輯">編</button>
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
          return renderTypoChipHtml(entry.item, num, matched, g.userAnswer);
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
          <details class="eb-sent-card ${unread ? 'is-unread' : ''} ${anyKept ? 'has-session-kept' : ''}" data-sent-key="${esc(g.key)}" data-latest-log="${g.latestLogAt}" ${isOpen ? 'open' : ''}>
            <summary class="eb-sent-summary">
              <div class="eb-sent-head">
                <div class="eb-badges">
                  ${unread ? '<span class="eb-new-dot" title="新匯入的批改"></span>' : ''}
                  ${renderStarBtn('sentence', g.key, sStarred)}
                  ${lvBadge}
                  ${g.unit ? `<span class="badge badge-topic">${esc(g.unit)}</span>` : ''}
                  ${scoreTxt ? `<span class="eb-score-pill">${esc(scoreTxt)}</span>` : ''}
                  <span class="eb-err-count">${g.items.length + g.typos.length} 錯點</span>
                  ${dueCnt ? `<span class="eb-badge-due is-due">到期 ${dueCnt}</span>` : ''}
                </div>
                <div class="eb-card-btns">
                  ${unread ? `<button type="button" class="eb-icon-btn eb-btn-read" data-mark-read="${esc(g.key)}" data-read-ts="${g.latestLogAt}" title="標為已讀">已讀</button>` : ''}
                  ${retryBtn}
                </div>
              </div>
              <div class="eb-sent-zh">${esc(g.zh || '（手動新增項目）')}</div>
            </summary>
            <div class="eb-sent-body">
              ${hl.html ? `<div class="eb-sent-orig">${isCompact ? '' : '<span class="eb-sec-label">你的作答</span>'}<div class="eb-ctx-sentence">${hl.html}</div></div>` : ''}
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
          <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:10px;">${arr.map(renderFlatCard).join('')}</div>
        </details>`).join('');
    }

    bindUsageCardEvents(container, state, bridge, grp);
    if (!isCompact && typeof requestAnimationFrame === 'function') requestAnimationFrame(autoResizeAllNotes);
    renderSummary();
  }

  function snapshotCurrentDomOrder(container, grp) {
    if (grp === 'sentence') {
      lockedGroupOrder = Array.from(container.querySelectorAll('.eb-sent-card')).map(el => el.dataset.sentKey);
    } else {
      lockedFlatOrder = Array.from(container.querySelectorAll('[data-uid]')).map(el => el.dataset.uid);
    }
  }

  function handleTypoQuickCheck(tk, word, onDone) {
    const bridge = B();
    const state = bridge.getState();
    const key = String(tk || word || '').trim().toLowerCase();
    if (!key) return;
    let t = state.typos[key];
    const existed = !!t;
    const prevSnap = existed ? JSON.parse(JSON.stringify(t)) : null;
    if (!t) {
      t = normalizeTypoItem({
        correct: word || key,
        wrongForms: {},
        totalMistakes: 1,
        correctStreak: 0,
        status: 'danger',
        severity: 'low',
        updatedAt: Date.now()
      });
      state.typos[key] = t;
    } else {
      normalizeTypoItem(t);
    }
    let msg = '';
    if (t.status === 'cleared') {
      t.status = 'danger';
      t.correctStreak = 0;
      msg = `已將「${t.correct}」放回危險區`;
    } else {
      t.correctStreak = (Number(t.correctStreak) || 0) + 1;
      t.lastReviewedAt = Date.now();
      if (t.correctStreak >= 2) {
        t.correctStreak = 2;
        t.status = 'cleared';
        msg = `「${t.correct}」連對 2 次，已解除地雷！`;
      } else {
        msg = `「${t.correct}」連對 ${t.correctStreak}/2`;
      }
    }
    t.updatedAt = Date.now();
    bridge.commitSave();
    onDone();
    showUndoBar(msg, () => {
      if (existed) state.typos[key] = prevSnap;
      else delete state.typos[key];
      bridge.commitSave();
      onDone();
    });
  }

  function getCardAnchorSel(el) {
    if (!el || !el.closest) return null;
    const sent = el.closest('.eb-sent-card[data-sent-key]');
    if (sent) return `.eb-sent-card[data-sent-key="${safeCssEscape(sent.dataset.sentKey)}"]`;
    const flat = el.closest('[data-uid]');
    if (flat) return `[data-uid="${safeCssEscape(flat.dataset.uid)}"]`;
    return null;
  }

  function safeCssEscape(val) {
    const s = String(val ?? '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return safeCssEscape(s);
    return s.replace(/["\\]/g, '\\$&');
  }

  function bindStarAndTypoMiniEvents(root, refreshFn) {
    const bridge = B();
    root.querySelectorAll('[data-star-kind]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const sel = getCardAnchorSel(btn);
        const kind = btn.dataset.starKind;
        const key = btn.dataset.starKey;
        let on = false;
        if (kind === 'sentence') {
          on = toggleSentenceStar(key);
          const card = btn.closest('[data-sent-key]');
          if (card && Number(card.dataset.latestLog)) markSentenceRead(key, Number(card.dataset.latestLog));
        } else if (kind === 'usage') on = toggleUsageStar(key);
        else if (kind === 'typo') on = toggleTypoStar(key);
        bridge.showToast(on ? '★ 已加入星號標註' : '已取消星號標註');
        refreshFn(sel);
      });
    });
    root.querySelectorAll('[data-typo-diff]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const sel = getCardAnchorSel(btn);
        const res = cycleTypoDifficulty(btn.dataset.typoDiff, btn.dataset.typoWord);
        if (res) {
          const dm = TYPO_DIFF_META[res.level] || TYPO_DIFF_META.mid;
          bridge.showToast(`「${btn.dataset.typoWord}」難度：${dm.label}${res.manual ? '（手動）' : '（已恢復自動）'}`);
        }
        refreshFn(sel);
      });
    });
    root.querySelectorAll('[data-typo-ok]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const sel = getCardAnchorSel(btn);
        handleTypoQuickCheck(btn.dataset.typoOk, btn.dataset.typoWord, () => refreshFn(sel));
      });
    });
  }

  function bindUsageCardEvents(container, state, bridge, grp) {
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
    container.querySelectorAll('[data-mark-read]').forEach(b => {
      b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const key = b.dataset.markRead;
        const ts = Number(b.dataset.readTs) || 0;
        const prevVal = ui.readSentenceMap[key];
        markSentenceRead(key, ts);
        renderUsageNotebook();
        showUndoBar('已將此句標為已讀', () => {
          if (prevVal == null) delete ui.readSentenceMap[key];
          else ui.readSentenceMap[key] = prevVal;
          saveUiState();
          renderUsageNotebook();
        });
      });
    });

    bindStarAndTypoMiniEvents(container, sel => {
      const scroller = document.getElementById('main-scroll');
      const prevScroll = scroller ? scroller.scrollTop : 0;
      const anchor = sel ? captureAnchor(sel) : null;
      renderUsageNotebook();
      if (anchor) restoreAnchor(anchor);
      else if (scroller) scroller.scrollTop = prevScroll;
    });

    // Anti-jump SRS button handler (Problem 1 + 5s Undo)
    container.querySelectorAll('[data-srs]').forEach(b => {
      b.addEventListener('click', () => {
        const [id, lv] = b.dataset.srs.split('|');
        const it = state.usages.find(x => x.id === id);
        if (!it) return;
        const sentCard = b.closest('.eb-sent-card');
        const anchorSel = sentCard
          ? `.eb-sent-card[data-sent-key="${safeCssEscape(sentCard.dataset.sentKey)}"]`
          : `[data-uid="${safeCssEscape(id)}"]`;
        const anchor = captureAnchor(anchorSel);
        snapshotCurrentDomOrder(container, grp);
        sessionKeepIds.add(id);

        if (sentCard && Number(sentCard.dataset.latestLog)) {
          markSentenceRead(sentCard.dataset.sentKey, Number(sentCard.dataset.latestLog));
        }

        const { days, prev } = applySrsUpdate(it, lv, true, false);
        renderUsageNotebook();
        restoreAnchor(anchor);

        showUndoBar(`已標記「${SRS_LABEL[lv]}」（${days} 天後複習）`, () => {
          const cur = state.usages.find(x => x.id === id);
          if (!cur) return;
          const undoAnchor = captureAnchor(anchorSel);
          restoreUsageSnapshot(cur, prev);
          bridge.commitSave();
          renderUsageNotebook();
          restoreAnchor(undoAnchor);
        });
      });
    });

    container.querySelectorAll('[data-plus-u]').forEach(b => {
      b.addEventListener('click', () => {
        const it = state.usages.find(x => x.id === b.dataset.plusU);
        if (!it) return;
        const sentCard = b.closest('.eb-sent-card');
        const anchorSel = sentCard
          ? `.eb-sent-card[data-sent-key="${safeCssEscape(sentCard.dataset.sentKey)}"]`
          : `[data-uid="${safeCssEscape(it.id)}"]`;
        const anchor = captureAnchor(anchorSel);
        snapshotCurrentDomOrder(container, grp);
        const prev = { count: it.count, srs: it.srs, severity: it.severity, nextReviewAt: it.nextReviewAt, updatedAt: it.updatedAt };
        it.count = (Number(it.count) || 1) + 1;
        it.srs = 'hard';
        it.nextReviewAt = Date.now();
        if (it.count >= 3) it.severity = 'high';
        else if (it.count === 2 && it.severity === 'low') it.severity = 'mid';
        bridge.commitSave();
        renderUsageNotebook();
        restoreAnchor(anchor);
        showUndoBar(`錯誤次數 +1（目前 ×${it.count}）`, () => {
          Object.assign(it, prev);
          bridge.commitSave();
          renderUsageNotebook();
          restoreAnchor(anchor);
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
        const key = d.dataset.sentKey;
        sentenceOpenState.set(key, d.open);
        if (d.open) {
          const ts = Number(d.dataset.latestLog) || 0;
          if (ts && markSentenceRead(key, ts)) {
            d.classList.remove('is-unread');
            const dot = d.querySelector('.eb-sent-summary .eb-new-dot');
            if (dot) dot.remove();
            const rBtn = d.querySelector('[data-mark-read]');
            if (rBtn) rBtn.remove();
            renderSummary();
          }
          if (ui.viewMode === 'edit') autoResizeAllNotes();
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
  }

  function hasActiveUsageFilters() {
    const kwEl = document.getElementById('usage-search');
    const kw = kwEl ? kwEl.value.trim() : '';
    return usageCatFilter !== 'ALL' || usageSrsFilter !== 'all' || usageStarOnly || usageSevFilter !== 'ALL' || usageUnitFilter !== 'ALL' || kw.length > 0;
  }

  function resetUsageFilters() {
    usageCatFilter = 'ALL';
    usageSrsFilter = 'all';
    usageStarOnly = false;
    usageSevFilter = 'ALL';
    usageUnitFilter = 'ALL';
    clearStabilityLocks();
    const kwEl = document.getElementById('usage-search');
    if (kwEl) kwEl.value = '';
    const sevEl = document.getElementById('eb-sev-filter');
    if (sevEl) sevEl.value = 'ALL';
    const unitEl = document.getElementById('eb-unit-filter');
    if (unitEl) unitEl.value = 'ALL';
    syncSrsChipUI();
    renderUsageNotebook();
  }

  /* -------------------------------------------------------------------
     Render Quick Review Tab (#panel-quick — qualified mastered sentences)
     ------------------------------------------------------------------- */
  function renderQuickReview() {
    ensureEnhancedDOM();
    const bridge = B();
    const panel = document.getElementById('panel-quick');
    if (!bridge || !panel) return;
    const state = bridge.getState();
    const now = Date.now();
    const threshold = ui.quickThreshold || 'all_done';
    const layout = ui.quickLayout || 'card';

    let groups = getQuickReviewGroups(state, { threshold, starOnly: quickStarOnly, now });
    // Keep stable session queue order in card mode so grading a sentence doesn't jump mid-session
    if (layout === 'card') {
      if (!quickSessionOrder.length && groups.length) {
        quickSessionOrder = groups.map(g => g.key);
      }
      const map = new Map(groups.map(g => [g.key, g]));
      const ordered = [];
      quickSessionOrder.forEach(k => { if (map.has(k)) ordered.push(map.get(k)); });
      groups.forEach(g => { if (!quickSessionOrder.includes(g.key)) ordered.push(g); });
      groups = ordered;
    }

    const totalAllDone = getQuickReviewGroups(state, { threshold: 'all_done', starOnly: false, now }).length;
    const totalNoHard = getQuickReviewGroups(state, { threshold: 'no_hard', starOnly: false, now }).length;
    const totalDoneDue = getQuickReviewGroups(state, { threshold: 'done_due', starOnly: false, now }).length;

    const topControls = `
      <div class="card eb-quick-bar">
        <div class="eb-quick-bar-row">
          <div class="scroll-row" id="eb-quick-thresh">
            <button type="button" class="chip ${threshold === 'all_done' ? 'active' : ''}" data-qth="all_done">全句已精通 (${totalAllDone})</button>
            <button type="button" class="chip ${threshold === 'no_hard' ? 'active' : ''}" data-qth="no_hard">無「還不熟」 (${totalNoHard})</button>
            <button type="button" class="chip ${threshold === 'done_due' ? 'active' : ''}" data-qth="done_due">達標且到期 (${totalDoneDue})</button>
            <button type="button" class="chip eb-chip-star ${quickStarOnly ? 'active' : ''}" id="btn-eb-quick-star">★ 星號</button>
          </div>
          <div class="eb-quick-layout-tog">
            <button type="button" class="eb-toolbar-btn ${layout === 'card' ? 'active' : ''}" data-qlay="card">單句卡</button>
            <button type="button" class="eb-toolbar-btn ${layout === 'list' ? 'active' : ''}" data-qlay="list">列表快覽</button>
          </div>
        </div>
      </div>`;

    if (!groups.length) {
      const hintMsg = quickStarOnly
        ? '目前沒有符合條件且已打星號的句子，可取消「★ 星號」或放寬門檻。'
        : threshold === 'done_due'
          ? '目前沒有「已精通且今日到期」的保溫句，切到「全句已精通」可自由快刷。'
          : '目前尚無達標句子。先到「用法／文法」將整句所有錯點標記為「已精通」，就會自動出現在這裡！';
      panel.innerHTML = topControls + `
        <div class="eb-empty">
          <p class="muted" style="margin:0;">${hintMsg}</p>
          <div class="btn-row" style="justify-content:center; margin-top:4px;">
            ${threshold !== 'no_hard' ? '<button type="button" class="btn btn-sm btn-soft" id="eb-q-loosen">改看「無『還不熟』」</button>' : ''}
            <button type="button" class="btn btn-sm" id="eb-q-back-usage">回用法錯題本</button>
          </div>
        </div>`;
      bindQuickHeaderEvents(panel);
      const lo = panel.querySelector('#eb-q-loosen');
      if (lo) lo.addEventListener('click', () => {
        ui.quickThreshold = 'no_hard';
        saveUiState();
        quickSessionOrder = [];
        quickIdx = 0;
        quickRevealed = false;
        renderQuickReview();
      });
      const bk = panel.querySelector('#eb-q-back-usage');
      if (bk) bk.addEventListener('click', () => switchErrTab('usage'));
      renderSummary();
      return;
    }

    if (layout === 'list') {
      const listHtml = groups.map(g => {
        const latestLog = g.logs[0] || null;
        const ans = latestLog?.polished || latestLog?.corrected || g.question?.answer || '';
        const sStarred = isSentenceStarred(g.key);
        const { hl, ordered } = getOrderedMixedMarks(g);
        const dueCnt = g.items.filter(x => isUsageDue(x, now)).length;
        return `
          <details class="eb-qlist-card" data-qlist-key="${esc(g.key)}" ${quickListOpenState.get(g.key) ? 'open' : ''}>
            <summary class="eb-qlist-sum">
              <div class="eb-qlist-top">
                ${renderStarBtn('sentence', g.key, sStarred, 'is-mini')}
                <span class="eb-qlist-zh">${esc(g.zh || '（手動項目）')}</span>
              </div>
              <div class="eb-qlist-badges">
                ${g.unit ? `<span class="badge badge-topic">${esc(g.unit)}</span>` : ''}
                ${dueCnt ? `<span class="eb-badge-due is-due">保溫到期 ${dueCnt}</span>` : '<span class="eb-badge-due due-later">穩固中</span>'}
                <span class="faint">${g.items.length} 點</span>
              </div>
            </summary>
            <div class="eb-qlist-body">
              ${hl.html ? `<div class="eb-ctx-sentence">${hl.html}</div>` : ''}
              ${ans ? `
                <div class="strip-right" style="cursor:default;">
                  <span class="right-text">${esc(ans)}</span>
                  <button type="button" class="speaker-btn" data-speak="${esc(ans)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
                </div>` : ''}
              <div class="eb-sub-list">
                ${ordered.map((entry, i) => {
                  const num = entry.pos ? entry.pos.num : (i + 1);
                  if (entry.kind === 'usage') {
                    const u = entry.item;
                    return `<div class="eb-compact-pair is-row">
                      <span class="eb-num-dot is-usage">${num}</span>
                      ${renderStarBtn('usage', u.id, isUsageStarred(u.id), 'is-mini')}
                      ${u.snippet ? `<span class="eb-cp-wrong">${esc(u.snippet)}</span><span class="eb-cp-arrow">→</span>` : ''}
                      <span class="eb-cp-right"><span class="right-text">${esc(u.correction)}</span></span>
                    </div>`;
                  }
                  return renderTypoChipHtml(entry.item, num, !!entry.pos, g.userAnswer, { hideUnmatched: true });
                }).join('')}
              </div>
              ${g.question ? `<div class="btn-row" style="justify-content:flex-end; margin-top:4px;"><button type="button" class="eb-icon-btn eb-btn-retry" data-retry-q="${esc(g.question.id)}" data-retry-zh="${esc(g.zh)}">回練習室重練</button></div>` : ''}
            </div>
          </details>`;
      }).join('');
      panel.innerHTML = topControls + `<div class="eb-qlist-wrap">${listHtml}</div>`;
      bindQuickHeaderEvents(panel);
      panel.querySelectorAll('.eb-qlist-card').forEach(d => d.addEventListener('toggle', () => quickListOpenState.set(d.dataset.qlistKey, d.open)));
      bindStarAndTypoMiniEvents(panel, sel => {
        const sc = document.getElementById('main-scroll');
        const prev = sc ? sc.scrollTop : 0;
        renderQuickReview();
        if (sc) sc.scrollTop = prev;
      });
      panel.querySelectorAll('[data-speak]').forEach(b => b.addEventListener('click', ev => {
        ev.stopPropagation();
        bridge.speakText(b.dataset.speak);
      }));
      panel.querySelectorAll('.eb-btn-retry').forEach(b => b.addEventListener('click', () => {
        if (bridge.jumpToQuestion) bridge.jumpToQuestion(b.dataset.retryQ, { zh: b.dataset.retryZh, clearDraft: true });
      }));
      renderSummary();
      return;
    }

    // Card mode
    if (quickIdx >= groups.length) {
      panel.innerHTML = topControls + `
        <div class="card eb-quick-done">
          <div class="eb-qd-title">本輪快速複習完成！</div>
          <div class="muted" style="font-size:0.86rem;">共刷過 <strong>${quickStats.reviewed}</strong> 句｜完全反射 ${quickStats.mastered} · 順手保溫 ${quickStats.warm} · 退回重練 ${quickStats.stuck}</div>
          <div class="btn-row" style="justify-content:center; margin-top:10px;">
            <button type="button" class="btn btn-primary" id="eb-q-restart">再刷一輪</button>
            <button type="button" class="btn" id="eb-q-to-list">切換列表快覽</button>
          </div>
        </div>`;
      bindQuickHeaderEvents(panel);
      panel.querySelector('#eb-q-restart').addEventListener('click', () => {
        quickSessionOrder = [];
        quickIdx = 0;
        quickRevealed = false;
        quickStats = { reviewed: 0, stuck: 0, warm: 0, mastered: 0 };
        renderQuickReview();
      });
      panel.querySelector('#eb-q-to-list').addEventListener('click', () => {
        ui.quickLayout = 'list';
        saveUiState();
        renderQuickReview();
      });
      renderSummary();
      return;
    }

    const g = groups[quickIdx];
    const lv = (g.question && bridge.calcDifficulty) ? bridge.calcDifficulty(g.question) : 0;
    const latestLog = g.logs[0] || null;
    const bestAns = latestLog?.polished || latestLog?.corrected || g.question?.answer || '';
    const refAns = g.question?.answer || '';
    const sStarred = isSentenceStarred(g.key);
    const { hl, ordered } = getOrderedMixedMarks(g);
    const nextDoneIv = computeIntervalDays('done', (g.items[0]?.reviewCount || 0) + 1);

    panel.innerHTML = topControls + `
      <div class="card eb-quick-card">
        <div class="eb-quick-prog">
          <span>進度 <strong>${quickIdx + 1}</strong> / ${groups.length}</span>
          <span class="faint eb-kbd-hint">Space 翻面 · 1/2/3 評分 · ←/→ 換句</span>
        </div>
        <div class="eb-quick-head">
          <div class="eb-badges">
            ${renderStarBtn('sentence', g.key, sStarred)}
            ${lv ? `<span class="badge badge-l${lv}">L${lv}</span>` : ''}
            ${g.unit ? `<span class="badge badge-topic">${esc(g.unit)}</span>` : ''}
            <span class="eb-err-count">${g.items.length} 用法點${g.typos.length ? ` · ${g.typos.length} 拼字` : ''}</span>
          </div>
          ${g.question ? `<button type="button" class="eb-icon-btn eb-btn-retry" data-retry-q="${esc(g.question.id)}" data-retry-zh="${esc(g.zh)}">重練此句</button>` : ''}
        </div>
        <div class="eb-quick-zh">${esc(g.zh || '（手動新增項目）')}</div>

        ${quickRevealed ? `
          <div class="eb-quick-answer">
            ${hl.html ? `<div class="eb-sent-orig"><span class="eb-sec-label">當時作答</span><div class="eb-ctx-sentence">${hl.html}</div></div>` : ''}
            ${bestAns ? `
              <div class="strip-right" style="cursor:default;">
                <span class="right-text">${esc(bestAns)}</span>
                <button type="button" class="speaker-btn" data-speak="${esc(bestAns)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              </div>` : ''}
            ${(refAns && refAns !== bestAns) ? `<div class="eb-quick-ref"><span class="faint">參考答案：</span>${esc(refAns)}</div>` : ''}
            <div class="eb-sub-list">
              ${ordered.map((entry, i) => {
                const num = entry.pos ? entry.pos.num : (i + 1);
                if (entry.kind === 'usage') {
                  const u = entry.item;
                  return `<div class="eb-compact-pair is-row">
                    <span class="eb-num-dot is-usage">${num}</span>
                    ${renderStarBtn('usage', u.id, isUsageStarred(u.id), 'is-mini')}
                    <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
                    ${u.snippet ? `<span class="eb-cp-wrong">${esc(u.snippet)}</span><span class="eb-cp-arrow">→</span>` : ''}
                    <span class="eb-cp-right"><span class="right-text">${esc(u.correction)}</span></span>
                  </div>`;
                }
                return renderTypoChipHtml(entry.item, num, !!entry.pos, g.userAnswer, { hideUnmatched: true });
              }).join('')}
            </div>
          </div>
          <div class="eb-quick-grade">
            <button type="button" class="btn btn-danger" data-qgrade="hard"><span>1 還是卡住</span><span class="eb-sub-iv">退回 1 天後</span></button>
            <button type="button" class="btn btn-amber" data-qgrade="mid"><span>2 順手保溫</span><span class="eb-sub-iv">3 天後再看</span></button>
            <button type="button" class="btn btn-primary" data-qgrade="done"><span>3 完全反射</span><span class="eb-sub-iv">拉長至 ${nextDoneIv} 天</span></button>
          </div>
        ` : `
          <button type="button" class="btn btn-soft eb-quick-reveal-btn" id="eb-q-reveal">翻開原句與正解（Space）</button>
        `}

        <div class="eb-quick-nav">
          <button type="button" class="btn btn-sm" id="eb-q-prev" ${quickIdx <= 0 ? 'disabled' : ''}>← 上一句</button>
          <button type="button" class="btn btn-sm" id="eb-q-next">${quickIdx >= groups.length - 1 ? '完成本輪' : '下一句 →'}</button>
        </div>
      </div>`;

    bindQuickHeaderEvents(panel);
    bindStarAndTypoMiniEvents(panel, () => renderQuickReview());
    const rev = panel.querySelector('#eb-q-reveal');
    if (rev) rev.addEventListener('click', () => { quickRevealed = true; renderQuickReview(); });
    const prev = panel.querySelector('#eb-q-prev');
    if (prev) prev.addEventListener('click', () => { if (quickIdx > 0) { quickIdx--; quickRevealed = false; renderQuickReview(); } });
    const nxt = panel.querySelector('#eb-q-next');
    if (nxt) nxt.addEventListener('click', () => { quickIdx++; quickRevealed = false; renderQuickReview(); });
    panel.querySelectorAll('[data-speak]').forEach(b => b.addEventListener('click', () => bridge.speakText(b.dataset.speak)));
    panel.querySelectorAll('.eb-btn-retry').forEach(b => b.addEventListener('click', () => {
      if (bridge.jumpToQuestion) bridge.jumpToQuestion(b.dataset.retryQ, { zh: b.dataset.retryZh, clearDraft: true });
    }));
    panel.querySelectorAll('[data-qgrade]').forEach(btn => {
      btn.addEventListener('click', () => gradeQuickGroup(g, btn.dataset.qgrade));
    });

    renderSummary();
  }

  function gradeQuickGroup(g, lv) {
    const bridge = B();
    const state = bridge.getState();
    const prevList = g.items.map(u => ({
      id: u.id,
      snap: { srs: u.srs, reviewCount: u.reviewCount, lastReviewedAt: u.lastReviewedAt, nextReviewAt: u.nextReviewAt, updatedAt: u.updatedAt }
    }));
    g.items.forEach(u => applySrsUpdate(u, lv, false, false));
    bridge.commitSave();
    const prevIdx = quickIdx;
    const prevStats = { ...quickStats };
    quickStats.reviewed += 1;
    if (lv === 'hard') quickStats.stuck += 1;
    else if (lv === 'mid') quickStats.warm += 1;
    else quickStats.mastered += 1;
    quickIdx += 1;
    quickRevealed = false;
    renderQuickReview();

    const lbl = lv === 'hard' ? '退回「還不熟」重練' : lv === 'mid' ? '標記「順手保溫」' : '標記「完全反射」拉長間隔';
    showUndoBar(`已${lbl}（共 ${g.items.length} 個錯點）`, () => {
      prevList.forEach(({ id, snap }) => {
        const cur = state.usages.find(x => x.id === id);
        if (cur) restoreUsageSnapshot(cur, snap);
      });
      bridge.commitSave();
      quickIdx = prevIdx;
      quickStats = prevStats;
      quickRevealed = true;
      renderQuickReview();
    });
  }

  function bindQuickHeaderEvents(panel) {
    panel.querySelectorAll('[data-qth]').forEach(c => {
      c.addEventListener('click', () => {
        ui.quickThreshold = c.dataset.qth;
        saveUiState();
        quickSessionOrder = [];
        quickIdx = 0;
        quickRevealed = false;
        quickStats = { reviewed: 0, stuck: 0, warm: 0, mastered: 0 };
        renderQuickReview();
      });
    });
    const stBtn = panel.querySelector('#btn-eb-quick-star');
    if (stBtn) stBtn.addEventListener('click', () => {
      quickStarOnly = !quickStarOnly;
      quickSessionOrder = [];
      quickIdx = 0;
      quickRevealed = false;
      renderQuickReview();
    });
    panel.querySelectorAll('[data-qlay]').forEach(b => {
      b.addEventListener('click', () => {
        ui.quickLayout = b.dataset.qlay;
        saveUiState();
        quickIdx = 0;
        quickRevealed = false;
        renderQuickReview();
      });
    });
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
            <button type="button" class="btn btn-danger" data-fl-grade="hard"><span>還不熟</span><span class="eb-sub-iv">1 天後</span></button>
            <button type="button" class="btn btn-amber" data-fl-grade="mid"><span>有點印象</span><span class="eb-sub-iv">3 天後</span></button>
            <button type="button" class="btn btn-primary" data-fl-grade="done"><span>已精通</span><span class="eb-sub-iv">${doneIv} 天後</span></button>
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
          applySrsUpdate(it, lv, true, false);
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
     Render Spelling Typo Leaderboard (Difficulty + Stars + Red Dots + CSV)
     ------------------------------------------------------------------- */
  function renderTypoBoard() {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureReadBaseline(state);
    syncTypoChipUI();

    const searchEl = document.getElementById('eb-typo-search');
    const clearBtn = document.getElementById('btn-eb-typo-clear');
    const kw = searchEl ? searchEl.value.trim().toLowerCase() : '';
    if (clearBtn) clearBtn.classList.toggle('show', kw.length > 0);

    const typoLogMap = getLatestTypoLogMap(state);
    const allTypoEntries = Object.entries(state.typos || {})
      .map(([key, t]) => {
        const norm = normalizeTypoItem(t);
        const diff = resolveTypoDifficulty(key, norm.correct);
        return { key, ...norm, _diff: diff, _unread: isTypoUnread(key, typoLogMap), _starred: isTypoStarred(key) };
      });

    // Update difficulty counts in filter chips
    const baseForCounts = allTypoEntries.filter(t => {
      if (typoFilter === 'danger' && t.status === 'cleared') return false;
      if (typoFilter === 'cleared' && t.status !== 'cleared') return false;
      return true;
    });
    const dc = { hard: 0, mid: 0, easy: 0 };
    baseForCounts.forEach(t => { dc[t._diff.level] = (dc[t._diff.level] || 0) + 1; });
    const diffRow = document.getElementById('eb-typo-diff-filter');
    if (diffRow) {
      diffRow.querySelectorAll('[data-tdiff]').forEach(btn => {
        const k = btn.dataset.tdiff;
        if (k === 'ALL') btn.textContent = `全部難度 (${baseForCounts.length})`;
        else btn.textContent = `${TYPO_DIFF_META[k].label} (${dc[k] || 0})`;
      });
    }

    const items = allTypoEntries.filter(t => {
      if (typoFilter === 'danger' && t.status === 'cleared') return false;
      if (typoFilter === 'cleared' && t.status !== 'cleared') return false;
      if (typoDiffFilter !== 'ALL' && t._diff.level !== typoDiffFilter) return false;
      if (typoStarOnly && !t._starred) return false;
      if (kw) {
        const wf = Object.keys(t.wrongForms || {}).join(' ');
        const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
        const hay = `${t.correct} ${wf} ${t.meaning || ''} ${meta.meaning || ''} ${t.pos || ''} ${meta.pos || ''} ${t.context || ''} ${t.note || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    items.sort((a, b) => {
      const da = TYPO_DIFF_META[a._diff.level]?.rank ?? 1;
      const db = TYPO_DIFF_META[b._diff.level]?.rank ?? 1;
      if (typoSort === 'diff_desc') return (db - da) || (b.totalMistakes - a.totalMistakes);
      if (typoSort === 'diff_asc') return (da - db) || (b.totalMistakes - a.totalMistakes);
      if (typoSort === 'recent') return (b.updatedAt || 0) - (a.updatedAt || 0);
      if (typoSort === 'alpha') return String(a.correct).localeCompare(String(b.correct));
      if (typoSort === 'streak') return (b.correctStreak - a.correctStreak) || (b.totalMistakes - a.totalMistakes);
      return (b.totalMistakes - a.totalMistakes) || (db - da) || ((b.updatedAt || 0) - (a.updatedAt || 0));
    });

    const unreadTypoCount = allTypoEntries.filter(t => t._unread).length;
    const tMeta = document.getElementById('eb-typo-meta');
    if (tMeta) {
      tMeta.innerHTML = `
        <span>顯示 <strong>${items.length}</strong> / ${allTypoEntries.length} 字 · 困難 ${dc.hard} · 進階 ${dc.mid} · 基礎 ${dc.easy}</span>
        <span class="eb-mini-actions">
          ${unreadTypoCount > 0 ? '<button type="button" class="eb-link-btn eb-link-danger" id="btn-eb-mark-typo-read">標為已讀</button>' : ''}
          ${allTypoEntries.length ? '<button type="button" class="eb-link-btn" id="btn-eb-export-typos-csv">匯出 CSV</button>' : ''}
        </span>`;
      const mrBtn = tMeta.querySelector('#btn-eb-mark-typo-read');
      if (mrBtn) mrBtn.addEventListener('click', () => {
        const prevTs = ui.lastReadTypoAt;
        const prevMap = { ...ui.readTypoMap };
        const maxLog = (state.aiLogs || []).reduce((m, l) => Math.max(m, Number(l?.importedAt) || 0), 0);
        ui.lastReadTypoAt = Math.max(ui.lastReadTypoAt || 0, maxLog || Date.now());
        saveUiState();
        renderTypoBoard();
        showUndoBar('已清除「拼字地雷」分頁紅點', () => {
          ui.lastReadTypoAt = prevTs;
          ui.readTypoMap = prevMap;
          saveUiState();
          renderTypoBoard();
        });
      });
      const csvBtn = tMeta.querySelector('#btn-eb-export-typos-csv');
      if (csvBtn) csvBtn.addEventListener('click', () => exportTyposCSV(items));
    }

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
      const dm = TYPO_DIFF_META[t._diff.level] || TYPO_DIFF_META.mid;
      const wfEntries = Object.entries(t.wrongForms || {}).sort((a, b) => b[1] - a[1]);
      const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
      return `
        <div class="err-card eb-typo-card ${isCleared ? 'is-cleared' : ''} ${t._unread ? 'is-unread' : ''}">
          <div class="eb-card-top">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; flex:1; min-width:0;">
              ${t._unread ? '<span class="eb-new-dot" title="新匯入的拼字錯題"></span>' : ''}
              ${renderStarBtn('typo', t.key, t._starred)}
              <span class="eb-typo-word">${esc(t.correct)}</span>
              <button type="button" class="speaker-btn" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
              <button type="button" class="eb-diff-badge is-${t._diff.level}" data-typo-diff="${esc(t.key)}" data-typo-word="${esc(t.correct)}" title="點擊切換難度（目前：${dm.label}${t._diff.manual ? '·手動' : '·自動'}，可循序切回自動）">${dm.label}${t._diff.manual ? '·定' : ''}</button>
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
                : `<button type="button" class="eb-icon-btn eb-btn-ok" data-t-ok="${esc(t.key)}" data-t-word="${esc(t.correct)}" title="拼對一次（連對 2/2 解除）">✓</button>
                   <button type="button" class="eb-icon-btn eb-btn-plus" data-t-plus="${esc(t.key)}" title="錯次 +1">+1</button>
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
    listEl.querySelectorAll('[data-star-kind]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.starKey;
        const on = toggleTypoStar(key);
        const latest = typoLogMap.get(key) || 0;
        if (latest) markTypoRead(key, latest);
        bridge.showToast(on ? '★ 已加入星號標註' : '已取消星號標註');
        renderTypoBoard();
      });
    });
    listEl.querySelectorAll('[data-typo-diff]').forEach(btn => {
      btn.addEventListener('click', () => {
        const res = cycleTypoDifficulty(btn.dataset.typoDiff, btn.dataset.typoWord);
        if (res) {
          const dm = TYPO_DIFF_META[res.level] || TYPO_DIFF_META.mid;
          bridge.showToast(`「${btn.dataset.typoWord}」難度：${dm.label}${res.manual ? '（手動）' : '（已恢復自動）'}`);
        }
        renderTypoBoard();
      });
    });
    listEl.querySelectorAll('[data-t-ok]').forEach(b => b.addEventListener('click', () => {
      const latest = typoLogMap.get(b.dataset.tOk) || 0;
      if (latest) markTypoRead(b.dataset.tOk, latest);
      handleTypoQuickCheck(b.dataset.tOk, b.dataset.tWord, () => renderTypoBoard());
    }));
    listEl.querySelectorAll('[data-t-plus]').forEach(b => b.addEventListener('click', () => {
      const t = state.typos[b.dataset.tPlus];
      if (!t) return;
      const prev = { totalMistakes: t.totalMistakes, correctStreak: t.correctStreak, status: t.status, updatedAt: t.updatedAt };
      t.totalMistakes = (Number(t.totalMistakes) || 0) + 1;
      t.correctStreak = 0;
      t.status = 'danger';
      t.updatedAt = Date.now();
      bridge.commitSave();
      renderTypoBoard();
      showUndoBar(`「${t.correct}」錯次 +1（×${t.totalMistakes}）`, () => {
        Object.assign(t, prev);
        bridge.commitSave();
        renderTypoBoard();
      });
    }));
    listEl.querySelectorAll('[data-t-toggle]').forEach(b => b.addEventListener('click', () => {
      const key = b.dataset.tToggle;
      const t = state.typos[key];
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
      t.updatedAt = Date.now();
      const latest = typoLogMap.get(key) || 0;
      if (latest) markTypoRead(key, latest);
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
        <label>拼字難度分級</label>
        <select class="select" id="mt-diff">
          <option value="auto"${!existingKey || !ui.typoDifficulty[existingKey] ? ' selected' : ''}>自動判定（依字長與拼寫陷阱估算）</option>
          <option value="easy"${existingKey && ui.typoDifficulty[existingKey] === 'easy' ? ' selected' : ''}>基礎</option>
          <option value="mid"${existingKey && ui.typoDifficulty[existingKey] === 'mid' ? ' selected' : ''}>進階</option>
          <option value="hard"${existingKey && ui.typoDifficulty[existingKey] === 'hard' ? ' selected' : ''}>困難</option>
        </select>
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
        const diffSel = document.getElementById('mt-diff')?.value || 'auto';
        const saveDiffFor = key => {
          if (diffSel === 'auto') delete ui.typoDifficulty[key];
          else ui.typoDifficulty[key] = diffSel;
          saveUiState();
        };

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
        const finalDiffKey = c.toLowerCase();
        saveDiffFor(finalDiffKey);
        if (isEdit && finalDiffKey !== existingKey) delete ui.typoDifficulty[existingKey];
        saveUiState();
        bridge.commitSave();
        bridge.closeModal();
        renderTypoBoard();
      });
    });
  }

  /* -------------------------------------------------------------------
     Exports (CSV with UTF-8 BOM & Markdown for GitHub/Notion)
     ------------------------------------------------------------------- */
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
    const headers = ['星號', '類別', '單元', '嚴重度', '預估扣分', '錯誤次數', '掌握狀態', '中文原句', '作答原句', '錯誤寫法', '正確寫法', '備註', '上次複習', '下次排程'];
    const rows = list.map(u => [
      isUsageStarred(u.id) ? '★' : '',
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

  function exportTyposCSV(list) {
    const bridge = B();
    if (!list.length) { bridge.showToast('目前沒有可匯出的拼字資料'); return; }
    const headers = ['星號', '單字', '難度', '分級來源', '狀態', '錯誤次數', '連對進度', '錯誤拼法', '詞性', '中文詞義', '語境', '記憶提醒'];
    const rows = list.map(t => {
      const diff = t._diff || resolveTypoDifficulty(t.key, t.correct);
      const dm = TYPO_DIFF_META[diff.level] || TYPO_DIFF_META.mid;
      const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
      const wfs = Object.entries(t.wrongForms || {}).map(([w, c]) => `${w}(×${c})`).join(' / ');
      return [
        isTypoStarred(t.key) ? '★' : '',
        t.correct || '',
        dm.label,
        diff.manual ? '手動' : '自動',
        t.status === 'cleared' ? '已解除' : '危險區',
        t.totalMistakes || 0,
        `${Math.min(2, t.correctStreak || 0)}/2`,
        wfs,
        meta.pos || '',
        meta.meaning || '',
        t.context || '',
        t.note || ''
      ].map(csvCell).join(',');
    });
    const csv = '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\n');
    bridge.downloadFile(csv, `gsat-typos-${bridge.todayKey()}.csv`, 'text/csv;charset=utf-8');
    bridge.showToast(`已匯出 ${list.length} 筆拼字 CSV`);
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
      const star = isUsageStarred(u.id) ? '★ ' : '';
      lines.push(`### ${idx + 1}. ${star}[${u.category || '其他'}]${u.unit ? ` ${u.unit}` : ''} · ×${u.count} · ${SRS_LABEL[u.srs] || '還不熟'}`);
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
     Event Wiring & Public API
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

    const chartDet = document.getElementById('eb-chart-details');
    if (chartDet) chartDet.addEventListener('toggle', () => {
      ui.chartOpen = chartDet.open;
      saveUiState();
    });

    const clearCatBtn = document.getElementById('btn-eb-clear-cat');
    if (clearCatBtn) clearCatBtn.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      usageCatFilter = 'ALL';
      clearStabilityLocks();
      renderUsageNotebook();
    });

    const chkMask = document.getElementById('chk-mask-answers');
    if (chkMask) {
      chkMask.addEventListener('click', ev => ev.stopPropagation());
      chkMask.addEventListener('change', e => {
        bridge.getState().settings.maskUsageAnswers = e.target.checked;
        manualRevealAll = false;
        bridge.commitSave();
        renderUsageNotebook();
      });
    }
    const maskLabel = chkMask ? chkMask.closest('label') : null;
    if (maskLabel) maskLabel.addEventListener('click', ev => ev.stopPropagation());

    const viewModeBtn = document.getElementById('btn-eb-view-mode');
    if (viewModeBtn) viewModeBtn.addEventListener('click', () => {
      ui.viewMode = ui.viewMode === 'compact' ? 'edit' : 'compact';
      saveUiState();
      renderUsageNotebook();
    });

    const advBtn = document.getElementById('btn-eb-adv-toggle');
    if (advBtn) advBtn.addEventListener('click', () => {
      ui.advFilterOpen = !ui.advFilterOpen;
      saveUiState();
      syncAdvBtn();
    });

    const searchInput = document.getElementById('usage-search');
    if (searchInput) searchInput.addEventListener('input', () => {
      clearStabilityLocks();
      renderUsageNotebook();
    });

    const searchClear = document.getElementById('btn-eb-search-clear');
    if (searchClear && searchInput) searchClear.addEventListener('click', () => {
      searchInput.value = '';
      clearStabilityLocks();
      renderUsageNotebook();
      searchInput.focus();
    });

    ['eb-sev-filter', 'eb-unit-filter', 'usage-group-by', 'usage-sort-by'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (id === 'eb-sev-filter') usageSevFilter = el.value;
        if (id === 'eb-unit-filter') usageUnitFilter = el.value;
        clearStabilityLocks();
        renderUsageNotebook();
      });
    });

    document.querySelectorAll('#usage-srs-filter .chip[data-usrs]').forEach(c => {
      c.addEventListener('click', () => {
        usageSrsFilter = c.dataset.usrs;
        clearStabilityLocks();
        syncSrsChipUI();
        renderUsageNotebook();
      });
    });

    const uStarFilter = document.getElementById('btn-eb-usage-star-filter');
    if (uStarFilter) uStarFilter.addEventListener('click', () => {
      usageStarOnly = !usageStarOnly;
      clearStabilityLocks();
      syncSrsChipUI();
      renderUsageNotebook();
    });

    const addUsageBtn = document.getElementById('btn-add-usage');
    if (addUsageBtn) addUsageBtn.addEventListener('click', () => openUsageModal(null));

    // Typo board controls
    document.querySelectorAll('#typo-filter-row .chip[data-tfilter]').forEach(c => {
      c.addEventListener('click', () => {
        typoFilter = c.dataset.tfilter;
        syncTypoChipUI();
        renderTypoBoard();
      });
    });
    document.querySelectorAll('#eb-typo-diff-filter .chip[data-tdiff]').forEach(c => {
      c.addEventListener('click', () => {
        typoDiffFilter = c.dataset.tdiff;
        syncTypoChipUI();
        renderTypoBoard();
      });
    });
    const tStarFilter = document.getElementById('btn-eb-typo-star-filter');
    if (tStarFilter) tStarFilter.addEventListener('click', () => {
      typoStarOnly = !typoStarOnly;
      syncTypoChipUI();
      renderTypoBoard();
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

    // Refresh sidebar red dot immediately after committing AI batch import or opening menu drawer
    document.addEventListener('click', ev => {
      if (ev.target && ev.target.closest && ev.target.closest('#btn-commit-ai-imp')) {
        setTimeout(() => { syncNavRedDot(bridge.getState()); }, 80);
      }
      if (ev.target && ev.target.closest && ev.target.closest('#btn-menu')) {
        syncNavRedDot(bridge.getState());
      }
    });

    // Keyboard shortcuts for Quick Review card mode
    document.addEventListener('keydown', ev => {
      const view = document.getElementById('view-errors');
      if (!view || !view.classList.contains('active') || activeTab !== 'quick' || ui.quickLayout !== 'card') return;
      const modal = document.getElementById('modal-backdrop');
      if (modal && modal.classList.contains('open')) return;
      const tag = (ev.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (ev.code === 'Space') {
        const revBtn = document.getElementById('eb-q-reveal');
        if (revBtn && !quickRevealed) {
          ev.preventDefault();
          quickRevealed = true;
          renderQuickReview();
        }
      } else if (quickRevealed && (ev.key === '1' || ev.key === '2' || ev.key === '3')) {
        const map = { '1': 'hard', '2': 'mid', '3': 'done' };
        const btn = document.querySelector(`#panel-quick [data-qgrade="${map[ev.key]}"]`);
        if (btn) { ev.preventDefault(); btn.click(); }
      } else if (ev.key === 'ArrowLeft') {
        const p = document.getElementById('eb-q-prev');
        if (p && !p.disabled) { ev.preventDefault(); p.click(); }
      } else if (ev.key === 'ArrowRight') {
        const n = document.getElementById('eb-q-next');
        if (n) { ev.preventDefault(); n.click(); }
      }
    });

    window.addEventListener('resize', () => {
      if (activeTab === 'usage' && ui.viewMode === 'edit') autoResizeAllNotes();
    });
  }

  function init() {
    if (initialized) return;
    if (!ensureEnhancedDOM()) return;
    if (!B()) return;
    ensureSentenceGroupOption();
    ensureReadBaseline(B().getState());
    initialized = true;
    bindEvents();
    syncNavRedDot(B().getState());
  }

  function render() {
    init();
    if (activeTab === 'quick') renderQuickReview();
    else if (activeTab === 'typos') renderTypoBoard();
    else renderUsageNotebook();
    renderSummary();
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
    normalizeTypoItem,
    estimateTypoDifficulty,
    resolveTypoDifficulty
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

