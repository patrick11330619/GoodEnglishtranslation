/* =====================================================================
   學測翻譯練功坊 — Error Book Module v5 (errorbook.js)
   獨立錯題本模組（無需修改 index.html，相容既有 gsat_translation_studio_v1）
   v5 核心更新：
   - 問題 1 修復：applySrsUpdate 不再改寫 updatedAt；捲動錨點補償＋sessionKeepIds 暫留不跳位
   - 合併句子模式支援完整排序（最新批改／到期優先／嚴重度／錯次／熟練度／星號優先）
   - 精簡版面：單列 KPI＋弱點圖與進階篩選預設收合＋預設「精簡瀏覽模式」（可切「精批編輯」）
   - 第 3 子分頁「快速複習」：預設全句皆「已精通」，支援單句快刷／列表快覽／快捷鍵
   - 完整新批改紅點提醒（側欄＋子分頁＋單句／拼字卡＋只看新批改＋標記本頁已讀，含無用法錯題提示）
   - 獨立標註／星號系統（句級＋錯點級＋拼字級，與 SRS 熟練度完全分離）
   - 拼字難度分級（L1 基礎／L2 進階／L3 高難，自動推算＋一鍵／彈窗手動覆寫＋篩選排序）
   - 5 秒 Undo 復原浮動列＋句內拼字膠囊快速 ✓（連對 2 次自動解除）
   - 標題列隱藏彈窗版「單點快閃」按鈕（統一由「快速複習」分頁承接）
   ===================================================================== */
(function () {
  'use strict';

  const DAY_MS = 86400000;
  const UI_STORE_KEY = 'gsat_errorbook_ui_v1';

  const SEVERITY_META = {
    high: { label: '高風險', short: '高', rank: 3, cls: 'sev-high' },
    mid:  { label: '中度',   short: '中', rank: 2, cls: 'sev-mid'  },
    low:  { label: '輕微',   short: '低', rank: 1, cls: 'sev-low'  }
  };
  const SRS_META = {
    hard: { label: '還不熟',   short: '難', days: 1, cls: 'badge-l3' },
    mid:  { label: '有點印象', short: '印', days: 3, cls: 'badge-l2' },
    done: { label: '已精通',   short: '精', days: 7, cls: 'badge-l1' }
  };
  const DIFF_META = {
    1: { level: 1, label: '基礎', short: 'L1', cls: 'diff-1' },
    2: { level: 2, label: '進階', short: 'L2', cls: 'diff-2' },
    3: { level: 3, label: '高難', short: 'L3', cls: 'diff-3' }
  };

  let initialized = false;
  let activeTab = 'usage';         // 'usage' | 'typos' | 'quick'
  let usageCatFilter = 'ALL';
  let usageSrsFilter = 'all';      // 'all' | 'new' | 'star' | 'due' | 'hard' | 'mid' | 'done'
  let usageSevFilter = 'all';
  let usageUnitFilter = 'ALL';
  let typoFilter = 'danger';       // 'danger' | 'cleared' | 'star' | 'all'
  let typoDiffFilter = 'all';      // 'all' | '1' | '2' | '3'
  let typoSort = 'mistakes';       // 'mistakes' | 'diff_desc' | 'diff_asc' | 'star' | 'recent' | 'alpha' | 'streak'
  let manualRevealAll = false;
  let quickRevealListAll = false;
  let ui = null;

  // 防跳位暫留集合（切換篩選或離開時清空）
  const sessionKeepIds = new Set();
  const sessionKeepSentKeys = new Set();

  // 句子展開與版本切換狀態
  const sentenceOpenState = new Map();
  const sentenceActiveVer = new Map();
  const expandedNoteIds = new Set();

  // 快速複習 Session 狀態
  let quickQueueKeys = [];
  let quickIdx = 0;
  let quickRevealed = false;
  let quickQueueSignature = '';

  // 5 秒 Undo 狀態
  let undoTimer = null;
  let undoRestoreFn = null;

  /* -------------------------------------------------------------------
     UI Preferences, Red-Dot Baseline, Stars & Typo Difficulty Storage
     ------------------------------------------------------------------- */
  function defaultUiState(baselineTs) {
    return {
      initializedBaseline: true,
      usageSeenAt: baselineTs,
      typoSeenAt: baselineTs,
      zeroUsageDismissedAt: 0,
      sentReadMap: {},
      typoReadMap: {},
      viewMode: 'compact',         // 'compact' | 'edit'
      quickThreshold: 'all_done',  // 'all_done' | 'no_hard' | 'due_done' | 'starred'
      quickDisplay: 'card',        // 'card' | 'list'
      sortPref: 'recent',
      starredSents: {},
      starredUsages: {},
      starredTypos: {},
      typoDiffMap: {},
      chartOpen: false,
      advFilterOpen: false
    };
  }

  function getMaxAiLogTs(state) {
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    let mx = 0;
    for (let i = 0; i < logs.length; i++) {
      const ts = Number(logs[i]?.importedAt) || 0;
      if (ts > mx) mx = ts;
    }
    return mx;
  }

  function saveUiState() {
    if (!ui) return;
    try { localStorage.setItem(UI_STORE_KEY, JSON.stringify(ui)); } catch (_) {}
  }

  function ensureUiState(state) {
    if (ui && ui.initializedBaseline) return ui;
    let parsed = null;
    try {
      const raw = localStorage.getItem(UI_STORE_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (_) { parsed = null; }
    const maxLogTs = getMaxAiLogTs(state);
    const baseline = maxLogTs > 0 ? maxLogTs : Date.now();
    if (!parsed || typeof parsed !== 'object' || !parsed.initializedBaseline) {
      ui = defaultUiState(baseline);
      saveUiState();
      return ui;
    }
    ui = Object.assign(defaultUiState(baseline), parsed);
    if (!ui.sentReadMap || typeof ui.sentReadMap !== 'object') ui.sentReadMap = {};
    if (!ui.typoReadMap || typeof ui.typoReadMap !== 'object') ui.typoReadMap = {};
    if (!ui.starredSents || typeof ui.starredSents !== 'object') ui.starredSents = {};
    if (!ui.starredUsages || typeof ui.starredUsages !== 'object') ui.starredUsages = {};
    if (!ui.starredTypos || typeof ui.starredTypos !== 'object') ui.starredTypos = {};
    if (!ui.typoDiffMap || typeof ui.typoDiffMap !== 'object') ui.typoDiffMap = {};
    if (ui.viewMode !== 'compact' && ui.viewMode !== 'edit') ui.viewMode = 'compact';
    if (!['all_done', 'no_hard', 'due_done', 'starred'].includes(ui.quickThreshold)) ui.quickThreshold = 'all_done';
    if (ui.quickDisplay !== 'card' && ui.quickDisplay !== 'list') ui.quickDisplay = 'card';
    return ui;
  }

  function isSentStarred(key) { return !!(ui && key && ui.starredSents[key]); }
  function isUsageStarred(id) { return !!(ui && id && ui.starredUsages[id]); }
  function isTypoStarred(key) { return !!(ui && key && ui.starredTypos[String(key).toLowerCase()]); }

  function toggleSentStar(key) {
    if (!ui || !key) return false;
    if (ui.starredSents[key]) { delete ui.starredSents[key]; saveUiState(); return false; }
    ui.starredSents[key] = 1; saveUiState(); return true;
  }
  function toggleUsageStar(id) {
    if (!ui || !id) return false;
    if (ui.starredUsages[id]) { delete ui.starredUsages[id]; saveUiState(); return false; }
    ui.starredUsages[id] = 1; saveUiState(); return true;
  }
  function toggleTypoStar(key) {
    if (!ui || !key) return false;
    const k = String(key).toLowerCase();
    if (ui.starredTypos[k]) { delete ui.starredTypos[k]; saveUiState(); return false; }
    ui.starredTypos[k] = 1; saveUiState(); return true;
  }

  /* -------------------------------------------------------------------
     Typo Lexical Difficulty Classifier (L1 基礎 / L2 進階 / L3 高難)
     ------------------------------------------------------------------- */
  function inferTypoDifficulty(word, typoKey) {
    const raw = String(word || typoKey || '').trim();
    const k = String(typoKey || raw).trim().toLowerCase();
    if (ui && k && [1, 2, 3].includes(Number(ui.typoDiffMap[k]))) {
      return { level: Number(ui.typoDiffMap[k]), manual: true };
    }
    const lower = raw.toLowerCase();
    const alpha = lower.replace(/[^a-z]/g, '');
    const len = alpha.length;
    if (!len) return { level: 1, manual: false };

    let score = 0;
    // Word length
    if (len >= 11) score += 3.0;
    else if (len >= 9) score += 2.2;
    else if (len >= 7) score += 1.1;
    else if (len >= 6) score += 0.5;

    // Multi-word / hyphen / apostrophe
    if (/[\s\-']/.test(lower)) score += 0.7;

    // Double letters (repeated consonants or tricky medial pairs)
    const doubleMatches = alpha.match(/([a-z])\1/g) || [];
    const hardDoubles = doubleMatches.filter(p => !/^(ee|oo)$/.test(p));
    if (doubleMatches.length >= 2) score += 1.5;
    else if (hardDoubles.length >= 1 && len >= 6) score += 0.8;
    else if (doubleMatches.length >= 1 && len >= 8) score += 0.6;

    // Tricky silent letters / rare digraphs / French-Latin roots
    if (/(ph|gh|gn|kn|wr|ps|mb$|bt|sc[ei]|dg|tch|ough|augh|que|gue|rh|mn|xc)/.test(alpha)) score += 1.1;
    if (/(cious|tious|eous|cial|tial|ible|ence|ance|ary$|ery$|ory$|sophy|logy|cracy|eu|eau|iety|ient|ience|eous|rnm|nm)/.test(alpha)) score += 1.2;
    if (/(ei|ie|tion|sion|able|ally|ically|ious|ure|ary|ory)/.test(alpha)) score += 0.5;
    if (/[a-z]y[a-z]/.test(alpha)) score += 0.5; // medial y (rhythm, symbol, bicycle, mystery)
    // Hard consonant clusters
    if (/[bcdfghjklmnpqrstvwxyz]{4,}/.test(alpha)) score += 0.8;

    const level = score >= 2.8 ? 3 : score >= 1.2 ? 2 : 1;
    return { level, manual: false };
  }

  function setTypoDifficulty(typoKey, level) {
    if (!ui || !typoKey) return;
    const k = String(typoKey).trim().toLowerCase();
    if ([1, 2, 3].includes(Number(level))) ui.typoDiffMap[k] = Number(level);
    else delete ui.typoDiffMap[k];
    saveUiState();
  }

  function renderDiffBadgeHtml(word, typoKey, clickable = true) {
    const { level, manual } = inferTypoDifficulty(word, typoKey);
    const meta = DIFF_META[level] || DIFF_META[1];
    const title = manual
      ? `難度：${meta.label}（${meta.short}・手動設定，點一下切換）`
      : `難度：${meta.label}（${meta.short}・自動推算，點一下切換）`;
    if (clickable && typoKey) {
      return `<button type="button" class="eb-diff-pill ${meta.cls} ${manual ? 'is-manual' : ''}" data-t-diff="${esc(typoKey)}" title="${esc(title)}">${meta.short}${manual ? '·' : ''}</button>`;
    }
    return `<span class="eb-diff-pill ${meta.cls} ${manual ? 'is-manual' : ''}" title="${esc(title)}">${meta.short}</span>`;
  }

  /* -------------------------------------------------------------------
     String Normalization & Strict Left-to-Right Highlight Helpers
     ------------------------------------------------------------------- */
  function normZhKey(s) {
    return String(s || '')
      .replace(/[\s\u3000]+/g, '')
      .replace(/[，,。.！!？?；;：:「」『』（）()、]/g, '')
      .trim()
      .toLowerCase();
  }

  function findRangeInText(haystack, needle, used) {
    const h = String(haystack || '');
    const n = String(needle || '').trim();
    if (!h || !n) return null;
    const hl = h.toLowerCase();
    const nl = n.toLowerCase();
    let from = 0;
    while (from < hl.length) {
      const idx = hl.indexOf(nl, from);
      if (idx === -1) break;
      const end = idx + n.length;
      const overlaps = used.some(r => idx < r.end && end > r.start);
      if (!overlaps) return { start: idx, end };
      from = idx + 1;
    }
    return null;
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

  /* -------------------------------------------------------------------
     Unread Red-Dot Computations (AI Logs Baseline & Zero-Usage Alerts)
     ------------------------------------------------------------------- */
  function buildTypoLogTsMap(state) {
    const map = new Map();
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    for (const l of logs) {
      const ts = Number(l?.importedAt) || 0;
      if (!ts) continue;
      const typos = Array.isArray(l?.typos) ? l.typos : [];
      for (const tp of typos) {
        const k = String(tp?.correct || '').trim().toLowerCase();
        if (!k) continue;
        if (!map.has(k) || ts > map.get(k)) map.set(k, ts);
      }
    }
    return map;
  }

  function isSentUnread(g) {
    if (!ui || !g) return false;
    const latest = Number(g.latestLogTs) || 0;
    if (!latest) return false;
    const seen = Math.max(Number(ui.usageSeenAt) || 0, Number(ui.sentReadMap[g.key]) || 0);
    return latest > seen;
  }

  function isTypoUnread(typoKey, typoLogTsMap) {
    if (!ui || !typoKey) return false;
    const k = String(typoKey).trim().toLowerCase();
    const latest = typoLogTsMap.get(k) || 0;
    if (!latest) return false;
    const seen = Math.max(Number(ui.typoSeenAt) || 0, Number(ui.typoReadMap[k]) || 0);
    return latest > seen;
  }

  function getUnreadZeroUsageLogs(state) {
    if (!ui) return [];
    const seen = Math.max(Number(ui.usageSeenAt) || 0, Number(ui.zeroUsageDismissedAt) || 0);
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];
    const byKey = new Map();
    for (const l of logs) {
      const ts = Number(l?.importedAt) || 0;
      if (!ts || ts <= seen) continue;
      const us = Array.isArray(l?.usages) ? l.usages : [];
      if (us.length > 0) continue;
      const key = normZhKey(l?.zh) || String(l?.zh || '').trim();
      if (!key) continue;
      const prev = byKey.get(key);
      if (!prev || ts > prev.ts) {
        byKey.set(key, {
          key,
          zh: l.zh || '（無題幹）',
          ts,
          score: Number(l?.score) || 0,
          typoCount: Array.isArray(l?.typos) ? l.typos.length : 0
        });
      }
    }
    return Array.from(byKey.values()).sort((a, b) => b.ts - a.ts);
  }

  function markSentenceRead(sentKey, ts = Date.now()) {
    if (!ui || !sentKey) return;
    const prev = Number(ui.sentReadMap[sentKey]) || 0;
    if (ts > prev) {
      ui.sentReadMap[sentKey] = ts;
      saveUiState();
    }
  }

  function computeUnreadStats(state) {
    ensureUiState(state);
    const allUsages = (state.usages || []).map(normalizeUsageItem);
    const allGroups = buildSentenceGroups(allUsages, state, 'recent');
    let unreadSents = 0;
    for (const g of allGroups) {
      if (isSentUnread(g)) unreadSents++;
    }
    const zeroLogs = getUnreadZeroUsageLogs(state);
    const typoLogTsMap = buildTypoLogTsMap(state);
    let unreadTypos = 0;
    Object.keys(state.typos || {}).forEach(tk => {
      if (isTypoUnread(tk, typoLogTsMap)) unreadTypos++;
    });
    return {
      unreadSents,
      zeroLogs,
      unreadUsageTotal: unreadSents + zeroLogs.length,
      unreadTypos,
      total: unreadSents + zeroLogs.length + unreadTypos,
      typoLogTsMap,
      allGroups
    };
  }

  function syncAllUnreadDots(state) {
    if (!state) {
      const b = B();
      if (!b) return null;
      state = b.getState();
    }
    const stats = computeUnreadStats(state);

    // Sidebar nav button red dot
    const navBtn = document.querySelector('.nav-item[data-view="errors"]');
    if (navBtn) {
      let navDot = document.getElementById('eb-nav-dot');
      if (!navDot) {
        navDot = document.createElement('span');
        navDot.id = 'eb-nav-dot';
        navDot.className = 'eb-nav-dot';
        navDot.title = '有新批改內容未讀';
        const cntEl = navBtn.querySelector('#nav-count-err');
        if (cntEl && cntEl.parentNode) {
          cntEl.parentNode.insertBefore(navDot, cntEl);
        } else {
          navBtn.appendChild(navDot);
        }
      }
      navDot.classList.toggle('show', stats.total > 0);
      navDot.title = stats.total > 0 ? `有 ${stats.total} 項新批改未讀` : '';
    }

    // Sub-tab dots
    const uDot = document.getElementById('eb-tab-dot-usage');
    if (uDot) {
      uDot.classList.toggle('show', stats.unreadUsageTotal > 0);
      uDot.textContent = stats.unreadUsageTotal > 99 ? '99+' : (stats.unreadUsageTotal > 0 ? String(stats.unreadUsageTotal) : '');
    }
    const tDot = document.getElementById('eb-tab-dot-typos');
    if (tDot) {
      tDot.classList.toggle('show', stats.unreadTypos > 0);
      tDot.textContent = stats.unreadTypos > 99 ? '99+' : (stats.unreadTypos > 0 ? String(stats.unreadTypos) : '');
    }
    const qCnt = document.getElementById('eb-tab-cnt-quick');
    if (qCnt) {
      const qc = getQuickGroups(stats.allGroups, ui.quickThreshold).length;
      qCnt.textContent = qc > 0 ? String(qc) : '';
    }
    return stats;
  }

  /* -------------------------------------------------------------------
     Sentence Grouping (with Left-to-Right Mixed Ordering + Full Sort)
     ------------------------------------------------------------------- */
  function buildSentenceGroups(usagesList, state, sortKey = 'recent') {
    const groupsMap = new Map();
    const logs = Array.isArray(state?.aiLogs) ? state.aiLogs : [];

    const logsByZh = new Map();
    logs.forEach(l => {
      const k = normZhKey(l?.zh);
      if (!k) return;
      if (!logsByZh.has(k)) logsByZh.set(k, []);
      logsByZh.get(k).push(l);
    });
    logsByZh.forEach(arr => arr.sort((a, b) => (Number(b.importedAt) || 0) - (Number(a.importedAt) || 0)));

    const getGroup = (key, seed) => {
      if (!groupsMap.has(key)) {
        const matchedLogs = logsByZh.get(key) || [];
        const latestLog = matchedLogs[0] || null;
        groupsMap.set(key, {
          key,
          zh: seed.zh || latestLog?.zh || '（未綁定中文題幹）',
          unit: seed.unit || '綜合練習',
          diff: latestLog?.diff || inferDifficultyByZh(seed.zh || latestLog?.zh || '', state),
          logs: matchedLogs,
          items: [],
          typos: [],
          orderedErrors: [],
          originalText: '',
          latestLogTs: Number(latestLog?.importedAt) || 0,
          latestTs: Number(latestLog?.importedAt) || 0,
          dueCount: 0,
          earliestDue: Infinity,
          maxSevRank: 1,
          totalDeduct: 0,
          totalCount: 0,
          minSrsRank: 3,
          hasStar: false,
          hasUnread: false
        });
      }
      return groupsMap.get(key);
    };

    usagesList.forEach(u => {
      const k = normZhKey(u.zh) || `__id_${u.id}`;
      const g = getGroup(k, u);
      g.items.push(u);
      const itemTs = Number(u.createdAt) || Number(u.updatedAt) || 0;
      if (itemTs > g.latestTs) g.latestTs = itemTs;
      if (!g.unit || g.unit === '綜合練習') {
        if (u.unit) g.unit = u.unit;
      }
    });

    groupsMap.forEach(g => {
      // Find original answer from latest log or matching practice log or usage context
      let origText = g.logs[0]?.userAnswer || '';
      if (!origText && g.items[0]?.originalAnswer) origText = g.items[0].originalAnswer;
      if (!origText && state?.practiceLogs) {
        const pHit = state.practiceLogs.find(pl => normZhKey(pl.zh) === g.key && pl.userAnswer);
        if (pHit) origText = pHit.userAnswer;
      }
      g.originalText = origText || '';

      // Attach typos recorded in the latest log (or union matching sentence)
      const typoSrc = g.logs[0]?.typos || [];
      const seenT = new Set();
      typoSrc.forEach(tp => {
        const wrong = String(tp?.wrong || '').trim();
        const correct = String(tp?.correct || '').trim();
        if (!wrong && !correct) return;
        const tk = correct.toLowerCase();
        if (tk && seenT.has(tk)) return;
        if (tk) seenT.add(tk);
        const stateTypo = tk && state?.typos?.[tk] ? normalizeTypoItem(state.typos[tk]) : null;
        g.typos.push({
          wrong,
          correct,
          key: tk,
          note: tp?.note || stateTypo?.note || '',
          meaning: tp?.meaning || stateTypo?.meaning || '',
          pos: tp?.pos || stateTypo?.pos || '',
          status: stateTypo?.status || 'danger',
          correctStreak: stateTypo ? (stateTypo.correctStreak || 0) : 0,
          existsInBoard: !!stateTypo
        });
      });

      // Compute exact left-to-right positions in originalText for BOTH usages and typos
      const used = [];
      const candidates = [];

      g.items.forEach(u => {
        const range = findRangeInText(g.originalText, u.wrongPhrase, used);
        if (range) used.push(range);
        candidates.push({
          kind: 'usage',
          pos: range ? range.start : Infinity,
          end: range ? range.end : Infinity,
          range,
          item: u,
          text: u.wrongPhrase || '',
          fallbackOrder: u.wrongPhrase ? 0 : 1
        });
      });

      g.typos.forEach(t => {
        const range = findRangeInText(g.originalText, t.wrong, used);
        if (range) used.push(range);
        candidates.push({
          kind: 'typo',
          pos: range ? range.start : Infinity,
          end: range ? range.end : Infinity,
          range,
          item: t,
          text: t.wrong || '',
          fallbackOrder: 2
        });
      });

      // Sort strictly left-to-right inside the sentence!
      candidates.sort((a, b) => {
        if (a.pos !== b.pos) return a.pos - b.pos;
        if (a.fallbackOrder !== b.fallbackOrder) return a.fallbackOrder - b.fallbackOrder;
        return String(a.item?.id || a.item?.correct || '').localeCompare(String(b.item?.id || b.item?.correct || ''));
      });

      candidates.forEach((c, idx) => {
        c.num = idx + 1;
        if (c.range) c.range.num = idx + 1;
      });
      g.orderedErrors = candidates;

      // Aggregate metrics for sentence-level sorting & filtering
      const srsOrder = { hard: 1, mid: 2, done: 3 };
      g.dueCount = 0;
      g.earliestDue = Infinity;
      g.maxSevRank = 1;
      g.totalDeduct = 0;
      g.totalCount = 0;
      g.minSrsRank = 3;
      g.items.forEach(u => {
        if (isUsageDue(u)) g.dueCount++;
        if (u.srs !== 'done' && (u.nextReviewAt || 0) < g.earliestDue) {
          g.earliestDue = u.nextReviewAt || 0;
        }
        const sr = SEVERITY_META[u.severity]?.rank || 1;
        if (sr > g.maxSevRank) g.maxSevRank = sr;
        g.totalDeduct += Number(u.deduct) || 0;
        g.totalCount += Number(u.count) || 1;
        const r = srsOrder[u.srs] || 2;
        if (r < g.minSrsRank) g.minSrsRank = r;
      });

      g.hasStar = isSentStarred(g.key)
        || g.items.some(u => isUsageStarred(u.id))
        || g.typos.some(t => t.key && isTypoStarred(t.key));
      g.hasUnread = isSentUnread(g);
    });

    const groups = Array.from(groupsMap.values());
    groups.sort((a, b) => {
      if (sortKey === 'star') {
        if (a.hasStar !== b.hasStar) return a.hasStar ? -1 : 1;
      } else if (sortKey === 'due') {
        const ad = a.dueCount > 0 ? 0 : 1;
        const bd = b.dueCount > 0 ? 0 : 1;
        if (ad !== bd) return ad - bd;
        if (a.dueCount !== b.dueCount) return b.dueCount - a.dueCount;
        if (a.earliestDue !== b.earliestDue) return a.earliestDue - b.earliestDue;
      } else if (sortKey === 'severity') {
        if (a.maxSevRank !== b.maxSevRank) return b.maxSevRank - a.maxSevRank;
        if (a.totalDeduct !== b.totalDeduct) return b.totalDeduct - a.totalDeduct;
      } else if (sortKey === 'count') {
        if (a.totalCount !== b.totalCount) return b.totalCount - a.totalCount;
      } else if (sortKey === 'srs') {
        if (a.minSrsRank !== b.minSrsRank) return a.minSrsRank - b.minSrsRank;
      }
      // Default tie-break / 'recent': latest AI import or creation timestamp (NOT review time!)
      return (b.latestTs - a.latestTs) || (b.latestLogTs - a.latestLogTs) || a.zh.localeCompare(b.zh);
    });
    return groups;
  }

  function inferDifficultyByZh(zh, state) {
    const key = normZhKey(zh);
    if (!key || !Array.isArray(state?.questions)) return 0;
    const q = state.questions.find(it => normZhKey(it.zh) === key);
    if (!q) return 0;
    const b = B();
    if (b && typeof b.calcDifficulty === 'function') return b.calcDifficulty(q);
    return Number(q.difficulty) || 0;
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

  function applySrsUpdate(u, newLevel, save = true, touchUpdatedAt = false) {
    const now = Date.now();
    u.srs = newLevel;
    u.lastReviewedAt = now;
    if (newLevel === 'hard') {
      u.reviewCount = 0;
      u.nextReviewAt = now + DAY_MS;
    } else if (newLevel === 'mid') {
      u.reviewCount = Math.max(1, u.reviewCount || 1);
      u.nextReviewAt = now + 3 * DAY_MS;
    } else {
      u.reviewCount = (u.reviewCount || 0) + 1;
      const days = u.reviewCount === 1 ? 7 : u.reviewCount === 2 ? 14 : 30;
      u.nextReviewAt = now + days * DAY_MS;
    }
    if (touchUpdatedAt) u.updatedAt = now;
    if (save) {
      const b = B();
      if (b) b.commitSave();
    }
  }

  /* -------------------------------------------------------------------
     5-Second Undo Floating Bar & Scroll Anchor Helpers
     ------------------------------------------------------------------- */
  function ensureUndoBar() {
    let bar = document.getElementById('eb-undo-bar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'eb-undo-bar';
    bar.className = 'eb-undo-bar';
    bar.innerHTML = `
      <span class="eb-undo-msg" id="eb-undo-msg"></span>
      <button type="button" class="eb-undo-btn" id="eb-undo-act">復原</button>
      <button type="button" class="eb-undo-close" id="eb-undo-close" aria-label="關閉">×</button>
      <div class="eb-undo-prog" id="eb-undo-prog"></div>`;
    document.body.appendChild(bar);
    bar.querySelector('#eb-undo-act').addEventListener('click', () => {
      const fn = undoRestoreFn;
      hideUndoBar();
      if (typeof fn === 'function') {
        fn();
        const b = B();
        if (b) {
          b.commitSave();
          b.showToast('已復原');
        }
        renderUsageNotebook();
        renderTypoBoard();
        if (activeTab === 'quick') renderQuickReview();
      }
    });
    bar.querySelector('#eb-undo-close').addEventListener('click', hideUndoBar);
    return bar;
  }

  function hideUndoBar() {
    if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; }
    undoRestoreFn = null;
    const bar = document.getElementById('eb-undo-bar');
    if (bar) bar.classList.remove('show');
  }

  function showUndo(msg, restoreFn) {
    const bar = ensureUndoBar();
    if (undoTimer) clearTimeout(undoTimer);
    undoRestoreFn = restoreFn;
    bar.querySelector('#eb-undo-msg').textContent = msg;
    const prog = bar.querySelector('#eb-undo-prog');
    prog.style.animation = 'none';
    // Force reflow to restart progress bar animation cleanly
    void prog.offsetWidth;
    prog.style.animation = 'ebUndoProg 5s linear forwards';
    bar.classList.add('show');
    undoTimer = setTimeout(hideUndoBar, 5200);
  }

  function captureAnchor(triggerEl) {
    const scroller = document.getElementById('main-scroll');
    if (!scroller || !triggerEl) return null;
    const card = triggerEl.closest('.eb-sent-card[data-sent-key], .err-card[data-uid], .eb-typo-card[data-tkey]');
    if (!card) return null;
    let selector = null;
    if (card.dataset.sentKey) selector = `.eb-sent-card[data-sent-key="${CSS.escape ? CSS.escape(card.dataset.sentKey) : card.dataset.sentKey.replace(/"/g, '\\"')}"]`;
    else if (card.dataset.uid) selector = `.err-card[data-uid="${card.dataset.uid}"]`;
    else if (card.dataset.tkey) selector = `.eb-typo-card[data-tkey="${CSS.escape ? CSS.escape(card.dataset.tkey) : card.dataset.tkey.replace(/"/g, '\\"')}"]`;
    if (!selector) return null;
    const sr = scroller.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    return { selector, relTop: cr.top - sr.top, scrollerTop: scroller.scrollTop };
  }

  function restoreAnchor(anchor) {
    const scroller = document.getElementById('main-scroll');
    if (!scroller || !anchor) return;
    const el = document.querySelector(anchor.selector);
    if (!el) return;
    const sr = scroller.getBoundingClientRect();
    const cr = el.getBoundingClientRect();
    const diff = (cr.top - sr.top) - anchor.relTop;
    if (Math.abs(diff) > 1) {
      scroller.scrollTop += diff;
    }
  }

  function snapshotUsage(u) {
    return {
      srs: u.srs,
      reviewCount: u.reviewCount,
      lastReviewedAt: u.lastReviewedAt,
      nextReviewAt: u.nextReviewAt,
      updatedAt: u.updatedAt
    };
  }
  function snapshotTypo(t) {
    return {
      totalMistakes: t.totalMistakes,
      correctStreak: t.correctStreak,
      status: t.status,
      lastReviewedAt: t.lastReviewedAt,
      nextReviewAt: t.nextReviewAt,
      updatedAt: t.updatedAt
    };
  }

  /* -------------------------------------------------------------------
     DOM Enhancement (3-Tab Segmented Header, Slim KPI, Foldable Chart,
     Layered Filters, Compact/Edit Toggle, Quick Review Panel)
     ------------------------------------------------------------------- */
  function ensureEnhancedDOM() {
    const viewErrors = document.getElementById('view-errors');
    if (!viewErrors) return false;
    const bridge = B();
    if (bridge) ensureUiState(bridge.getState());
    if (document.getElementById('eb-summary-card')) return true;

    const headerCard = viewErrors.firstElementChild;
    const panelUsage = document.getElementById('panel-usage');
    const panelTypos = document.getElementById('panel-typos');
    if (!headerCard || !panelUsage || !panelTypos) return false;

    // 1. Expand .seg-tabs to 3 tabs: 用法／文法 | 拼字地雷 | 快速複習
    const segTabs = headerCard.querySelector('.seg-tabs');
    if (segTabs) {
      segTabs.classList.add('eb-seg-tabs-3');
      const tabUsage = segTabs.querySelector('[data-errtab="usage"]');
      const tabTypos = segTabs.querySelector('[data-errtab="typos"]');
      if (tabUsage && !tabUsage.querySelector('#eb-tab-dot-usage')) {
        tabUsage.innerHTML = '<span>用法／文法</span><span class="eb-tab-dot" id="eb-tab-dot-usage"></span>';
      }
      if (tabTypos && !tabTypos.querySelector('#eb-tab-dot-typos')) {
        tabTypos.innerHTML = '<span>拼字地雷</span><span class="eb-tab-dot" id="eb-tab-dot-typos"></span>';
      }
      if (!segTabs.querySelector('[data-errtab="quick"]')) {
        const qTab = document.createElement('button');
        qTab.type = 'button';
        qTab.className = 'seg-tab';
        qTab.dataset.errtab = 'quick';
        qTab.innerHTML = '<span>快速複習</span><span class="eb-tab-cnt" id="eb-tab-cnt-quick"></span>';
        segTabs.appendChild(qTab);
      }
    }

    // 2. Keep header clean (b2: do NOT inject #btn-eb-flash-review; keep #btn-open-print-cfg only)
    const oldFlash = document.getElementById('btn-eb-flash-review');
    if (oldFlash) oldFlash.style.display = 'none';

    // 3. Inject Slim Summary Card (compact single-row KPI + thin mastery bar + due notice)
    const summaryCard = document.createElement('div');
    summaryCard.className = 'card eb-summary-card';
    summaryCard.id = 'eb-summary-card';
    summaryCard.innerHTML = `
      <div class="eb-kpi-strip" id="eb-kpi-grid"></div>
      <div class="eb-mastery-wrap" id="eb-mastery-wrap"></div>
      <div class="eb-due-banner" id="eb-due-banner"></div>
    `;
    headerCard.insertAdjacentElement('afterend', summaryCard);

    // 4. Wrap Weakness Chart inside collapsible <details> (closed by default!)
    const chartEl = document.getElementById('usage-weak-chart');
    if (chartEl && chartEl.parentElement && !document.getElementById('eb-chart-fold')) {
      const oldChartCard = chartEl.parentElement;
      const maskChk = document.getElementById('chk-mask-answers');
      const maskLabel = maskChk ? maskChk.closest('label') : null;

      const fold = document.createElement('details');
      fold.className = 'card eb-fold-card';
      fold.id = 'eb-chart-fold';
      if (ui?.chartOpen) fold.open = true;
      fold.innerHTML = `
        <summary class="eb-fold-summary">
          <span class="eb-fold-title">弱點分佈圖</span>
          <span class="eb-fold-hint" id="eb-chart-summary-hint">點開檢視分類統計</span>
          <span class="eb-fold-chev" aria-hidden="true">▾</span>
        </summary>
        <div class="eb-fold-body">
          <div class="eb-chart-head-right" style="margin-bottom:6px; justify-content:space-between;">
            <span class="muted" style="font-size:0.74rem;">點擊長條可篩選特定類別</span>
            <button type="button" class="btn btn-sm" id="btn-eb-clear-cat" style="display:none; padding:2px 8px; min-height:24px; font-size:0.74rem;">清除分類</button>
          </div>
          <div class="weak-chart" id="usage-weak-chart"></div>
        </div>
      `;
      oldChartCard.parentElement.replaceChild(fold, oldChartCard);
      fold.addEventListener('toggle', () => {
        if (ui) { ui.chartOpen = fold.open; saveUiState(); }
      });

      // Keep mask label handy so we can move it into advanced filter drawer
      if (maskLabel) {
        fold.dataset.hadMask = '1';
        window.__ebTempMaskLabel = maskLabel;
      }
    }

    // 5. Add zero-usage new-grading banner placeholder right above filter card in #panel-usage
    if (!document.getElementById('eb-zero-banner')) {
      const zb = document.createElement('div');
      zb.id = 'eb-zero-banner';
      zb.className = 'eb-zero-banner';
      zb.style.display = 'none';
      const searchEl = document.getElementById('usage-search');
      const filterCard = searchEl ? searchEl.closest('.card') : null;
      if (filterCard && filterCard.parentElement) {
        filterCard.parentElement.insertBefore(zb, filterCard);
      }
    }

    // 6. Rebuild Filter Card into clean layered controls (Search + Mode Toggle + Adv Toggle + +新增 | Chips | Collapsible Adv Drawer)
    const searchInput = document.getElementById('usage-search');
    const groupSel = document.getElementById('usage-group-by');
    const sortSel = document.getElementById('usage-sort-by');
    const srsFilter = document.getElementById('usage-srs-filter');
    const addUsageBtn = document.getElementById('btn-add-usage');

    if (searchInput && groupSel && sortSel && srsFilter && addUsageBtn) {
      const filterCard = searchInput.closest('.card');
      filterCard.classList.add('eb-filter-card');

      // Add extra group & sort options cleanly
      if (!groupSel.querySelector('option[value="sentence"]')) {
        const opt = document.createElement('option');
        opt.value = 'sentence';
        opt.textContent = '依原句合併';
        groupSel.insertBefore(opt, groupSel.firstChild);
      }
      if (!groupSel.querySelector('option[value="severity"]')) {
        const opt = document.createElement('option');
        opt.value = 'severity';
        opt.textContent = '依嚴重度分組';
        groupSel.appendChild(opt);
      }
      groupSel.value = 'sentence';

      // Ensure sort options: recent (default), due, severity, count, srs, star
      sortSel.innerHTML = `
        <option value="recent">最新批改優先</option>
        <option value="due">到期複習優先</option>
        <option value="severity">扣分與嚴重優先</option>
        <option value="count">錯最多次優先</option>
        <option value="srs">尚未熟練優先</option>
        <option value="star">星號重點優先</option>
      `;
      sortSel.value = (ui && sortSel.querySelector(`option[value="${ui.sortPref}"]`)) ? ui.sortPref : 'recent';

      // Build Top Row (Search + Compact/Edit + Adv Filters + +新增)
      const topRow = document.createElement('div');
      topRow.className = 'eb-toolbar-row';
      const searchWrap = document.createElement('div');
      searchWrap.className = 'eb-search-wrap';
      searchInput.style.flex = '';
      searchInput.style.minWidth = '';
      searchInput.style.padding = '';
      searchInput.placeholder = '搜尋錯句、中文、正解、備註...';
      searchWrap.appendChild(searchInput);
      const clearSearchBtn = document.createElement('button');
      clearSearchBtn.type = 'button';
      clearSearchBtn.className = 'eb-search-clear';
      clearSearchBtn.id = 'btn-eb-search-clear';
      clearSearchBtn.textContent = '×';
      clearSearchBtn.setAttribute('aria-label', '清除搜尋');
      searchWrap.appendChild(clearSearchBtn);

      const modeBtn = document.createElement('button');
      modeBtn.type = 'button';
      modeBtn.className = 'btn btn-sm eb-mode-toggle';
      modeBtn.id = 'btn-eb-mode-toggle';
      modeBtn.title = '切換精簡瀏覽 / 精批編輯模式';

      const advBtn = document.createElement('button');
      advBtn.type = 'button';
      advBtn.className = 'btn btn-sm eb-adv-toggle';
      advBtn.id = 'btn-eb-adv-toggle';
      advBtn.innerHTML = '篩選 <span class="eb-adv-cnt" id="eb-adv-cnt"></span>';

      addUsageBtn.textContent = '+ 新增';

      topRow.appendChild(searchWrap);
      topRow.appendChild(modeBtn);
      topRow.appendChild(advBtn);
      topRow.appendChild(addUsageBtn);

      // Build Chips Row (All / 新批改 / ★ 星號 / 今日到期 / 還不熟 / 有點印象 / 已精通)
      srsFilter.innerHTML = `
        <button type="button" class="chip active" data-usrs="all">全部</button>
        <button type="button" class="chip eb-chip-new" data-usrs="new">新批改</button>
        <button type="button" class="chip eb-chip-star" data-usrs="star">★ 星號</button>
        <button type="button" class="chip" data-usrs="due">今日到期</button>
        <button type="button" class="chip" data-usrs="hard">還不熟</button>
        <button type="button" class="chip" data-usrs="mid">有點印象</button>
        <button type="button" class="chip" data-usrs="done">已精通</button>
      `;

      // Build Collapsible Advanced Drawer
      const advDrawer = document.createElement('div');
      advDrawer.className = 'eb-adv-filters';
      advDrawer.id = 'eb-adv-filters';
      advDrawer.style.display = ui?.advFilterOpen ? 'flex' : 'none';

      const sevSel = document.createElement('select');
      sevSel.className = 'select eb-mini-sel';
      sevSel.id = 'eb-sev-filter';
      sevSel.innerHTML = `
        <option value="all">全部嚴重度</option>
        <option value="high">高風險</option>
        <option value="mid">中度</option>
        <option value="low">輕微</option>`;

      const unitSel = document.createElement('select');
      unitSel.className = 'select eb-mini-sel';
      unitSel.id = 'eb-unit-filter';
      unitSel.innerHTML = '<option value="ALL">全部單元</option>';

      groupSel.className = 'select eb-mini-sel';
      sortSel.className = 'select eb-mini-sel';

      const advSelGrid = document.createElement('div');
      advSelGrid.className = 'eb-adv-sel-grid';
      advSelGrid.appendChild(groupSel);
      advSelGrid.appendChild(sortSel);
      advSelGrid.appendChild(sevSel);
      advSelGrid.appendChild(unitSel);
      advDrawer.appendChild(advSelGrid);

      const advFoot = document.createElement('div');
      advFoot.className = 'eb-adv-foot';
      if (window.__ebTempMaskLabel) {
        window.__ebTempMaskLabel.className = 'eb-mask-inline';
        advFoot.appendChild(window.__ebTempMaskLabel);
        delete window.__ebTempMaskLabel;
      } else {
        advFoot.innerHTML = `<label class="eb-mask-inline"><input type="checkbox" id="chk-mask-answers" /> 遮答案模式</label>`;
      }
      const expRow = document.createElement('div');
      expRow.className = 'eb-adv-exp-row';
      expRow.innerHTML = `
        <button type="button" class="btn btn-sm" id="btn-eb-export-csv">匯出 CSV</button>
        <button type="button" class="btn btn-sm" id="btn-eb-export-md">匯出 MD</button>`;
      advFoot.appendChild(expRow);
      advDrawer.appendChild(advFoot);

      filterCard.innerHTML = '';
      filterCard.appendChild(topRow);
      filterCard.appendChild(srsFilter);
      filterCard.appendChild(advDrawer);

      // Meta Bar directly before #usage-list
      const usageList = document.getElementById('usage-list');
      if (usageList && !document.getElementById('eb-result-meta')) {
        const meta = document.createElement('div');
        meta.id = 'eb-result-meta';
        meta.className = 'eb-result-meta';
        usageList.parentElement.insertBefore(meta, usageList);
      }
    }

    // 7. Upgrade Typo Board Controls (add ★ 星號 chip + 難度篩選 + 難度/星號排序 + search + 標記已讀)
    const typoFilterRow = document.getElementById('typo-filter-row');
    if (typoFilterRow) {
      const typoCard = typoFilterRow.closest('.card');
      // Add star chip
      if (!typoFilterRow.querySelector('[data-tfilter="star"]')) {
        const starChip = document.createElement('button');
        starChip.type = 'button';
        starChip.className = 'chip eb-chip-star';
        starChip.dataset.tfilter = 'star';
        starChip.textContent = '★ 星號';
        typoFilterRow.insertBefore(starChip, typoFilterRow.querySelector('[data-tfilter="all"]'));
      }
      if (typoCard && !document.getElementById('eb-typo-toolbar')) {
        const tBar = document.createElement('div');
        tBar.id = 'eb-typo-toolbar';
        tBar.className = 'eb-typo-toolbar';
        tBar.innerHTML = `
          <div class="eb-search-wrap" style="flex:1; min-width:140px;">
            <input class="input" id="eb-typo-search" placeholder="搜尋單字、詞義或誤拼..." />
            <button type="button" class="eb-search-clear" id="btn-eb-typo-clear" aria-label="清除搜尋">×</button>
          </div>
          <select class="select eb-mini-sel" id="eb-typo-diff-filter" aria-label="依難度篩選">
            <option value="all">全部難度</option>
            <option value="1">L1 基礎</option>
            <option value="2">L2 進階</option>
            <option value="3">L3 高難</option>
          </select>
          <select class="select eb-mini-sel" id="eb-typo-sort" aria-label="拼字排序">
            <option value="mistakes">錯次多→少</option>
            <option value="diff_desc">難度高→低</option>
            <option value="diff_asc">難度低→高</option>
            <option value="star">星號優先</option>
            <option value="recent">最新紀錄</option>
            <option value="alpha">字母 A–Z</option>
            <option value="streak">連對進度</option>
          </select>
        `;
        typoCard.appendChild(tBar);

        const diffStrip = document.createElement('div');
        diffStrip.id = 'eb-typo-meta';
        diffStrip.className = 'eb-typo-meta';
        const typoList = document.getElementById('typo-list');
        if (typoList) typoList.parentElement.insertBefore(diffStrip, typoList);
      }
    }

    // 8. Inject 3rd Panel: #panel-quick (快速複習分頁)
    if (!document.getElementById('panel-quick')) {
      const panelQuick = document.createElement('div');
      panelQuick.id = 'panel-quick';
      panelQuick.style.display = 'none';
      panelQuick.className = 'eb-panel-quick';
      panelQuick.innerHTML = `
        <div class="card eb-quick-bar">
          <div class="eb-quick-bar-top">
            <div class="scroll-row" id="eb-quick-thresholds">
              <button type="button" class="chip" data-qthr="all_done">全句已精通</button>
              <button type="button" class="chip" data-qthr="no_hard">無「還不熟」</button>
              <button type="button" class="chip" data-qthr="due_done">達標且到期</button>
              <button type="button" class="chip eb-chip-star" data-qthr="starred">★ 星號句</button>
            </div>
            <div class="eb-quick-mode-btns">
              <button type="button" class="btn btn-sm" id="btn-eb-quick-card">單句快刷</button>
              <button type="button" class="btn btn-sm" id="btn-eb-quick-list">列表快覽</button>
              <button type="button" class="btn btn-sm" id="btn-eb-quick-shuffle" title="隨機洗牌">洗牌</button>
            </div>
          </div>
          <div class="eb-quick-subinfo" id="eb-quick-subinfo"></div>
        </div>
        <div id="eb-quick-stage"></div>
      `;
      panelTypos.insertAdjacentElement('afterend', panelQuick);
    }

    ensureUndoBar();
    return true;
  }

  function syncModeAndFilterButtons() {
    const modeBtn = document.getElementById('btn-eb-mode-toggle');
    if (modeBtn) {
      const isCompact = !ui || ui.viewMode === 'compact';
      modeBtn.textContent = isCompact ? '精簡' : '編輯';
      modeBtn.classList.toggle('is-edit', !isCompact);
      modeBtn.title = isCompact ? '目前：精簡瀏覽（點擊切換為精批編輯）' : '目前：精批編輯（點擊切換為精簡瀏覽）';
    }
    const advDrawer = document.getElementById('eb-adv-filters');
    const advBtn = document.getElementById('btn-eb-adv-toggle');
    const advCnt = document.getElementById('eb-adv-cnt');
    const activeAdv = (usageSevFilter !== 'all' ? 1 : 0) + (usageUnitFilter !== 'ALL' ? 1 : 0);
    if (advCnt) {
      advCnt.textContent = activeAdv > 0 ? String(activeAdv) : '';
      advCnt.style.display = activeAdv > 0 ? 'inline-flex' : 'none';
    }
    if (advDrawer && advBtn) {
      advDrawer.style.display = ui?.advFilterOpen ? 'flex' : 'none';
      advBtn.classList.toggle('is-open', !!ui?.advFilterOpen);
    }
  }

  function syncSrsChipUI() {
    document.querySelectorAll('#usage-srs-filter .chip').forEach(c => {
      c.classList.toggle('active', c.dataset.usrs === usageSrsFilter);
    });
  }

  function switchErrTab(tab) {
    if (!['usage', 'typos', 'quick'].includes(tab)) tab = 'usage';
    activeTab = tab;
    sessionKeepIds.clear();
    sessionKeepSentKeys.clear();
    document.querySelectorAll('#view-errors .seg-tab').forEach(x => {
      x.classList.toggle('active', x.dataset.errtab === tab);
    });
    const pu = document.getElementById('panel-usage');
    const pt = document.getElementById('panel-typos');
    const pq = document.getElementById('panel-quick');
    if (pu) pu.style.display = tab === 'usage' ? 'flex' : 'none';
    if (pt) pt.style.display = tab === 'typos' ? 'flex' : 'none';
    if (pq) pq.style.display = tab === 'quick' ? 'flex' : 'none';
    if (tab === 'usage') autoResizeAllNotes();
    if (tab === 'quick') renderQuickReview();
    syncAllUnreadDots();
  }

  /* -------------------------------------------------------------------
     Compact KPI Summary Strip & Foldable Weakness Chart
     ------------------------------------------------------------------- */
  function renderSummary() {
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureUiState(state);

    const usages = (state.usages || []).map(normalizeUsageItem);
    const typos = Object.values(state.typos || {}).map(normalizeTypoItem);
    const totalU = usages.length;
    const dueU = usages.filter(isUsageDue).length;
    const hardU = usages.filter(u => u.srs === 'hard').length;
    const midU = usages.filter(u => u.srs === 'mid').length;
    const doneU = usages.filter(u => u.srs === 'done').length;
    const activeTypos = typos.filter(t => t.status !== 'cleared').length;
    const masteredPct = totalU ? Math.round((doneU / totalU) * 100) : 0;

    const kpiGrid = document.getElementById('eb-kpi-grid');
    if (kpiGrid) {
      kpiGrid.innerHTML = `
        <button type="button" class="eb-kpi-pill kpi-due ${usageSrsFilter === 'due' && activeTab === 'usage' ? 'is-active' : ''}" data-kpi="due">
          <span class="eb-kpi-label">到期</span><strong class="eb-kpi-num">${dueU}</strong>
        </button>
        <button type="button" class="eb-kpi-pill kpi-active ${usageSrsFilter === 'hard' && activeTab === 'usage' ? 'is-active' : ''}" data-kpi="hard">
          <span class="eb-kpi-label">還不熟</span><strong class="eb-kpi-num">${hardU}</strong>
        </button>
        <button type="button" class="eb-kpi-pill kpi-typo ${activeTab === 'typos' ? 'is-active' : ''}" data-kpi="typos">
          <span class="eb-kpi-label">拼字</span><strong class="eb-kpi-num">${activeTypos}</strong>
        </button>
        <button type="button" class="eb-kpi-pill kpi-done ${activeTab === 'quick' ? 'is-active' : ''}" data-kpi="quick">
          <span class="eb-kpi-label">精通</span><strong class="eb-kpi-num">${masteredPct}%</strong>
        </button>`;
      kpiGrid.querySelectorAll('[data-kpi]').forEach(btn => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.kpi;
          sessionKeepIds.clear();
          sessionKeepSentKeys.clear();
          if (act === 'typos') { switchErrTab('typos'); renderTypoBoard(); }
          else if (act === 'quick') { switchErrTab('quick'); }
          else {
            switchErrTab('usage');
            usageSrsFilter = (usageSrsFilter === act) ? 'all' : act;
            syncSrsChipUI();
            renderUsageNotebook();
          }
        });
      });
    }

    const masteryWrap = document.getElementById('eb-mastery-wrap');
    if (masteryWrap) {
      if (!totalU) {
        masteryWrap.innerHTML = '';
      } else {
        const hp = (hardU / totalU) * 100;
        const mp = (midU / totalU) * 100;
        const dp = (doneU / totalU) * 100;
        masteryWrap.innerHTML = `
          <div class="eb-mastery-bar" title="還不熟 ${hardU}｜有點印象 ${midU}｜已精通 ${doneU}">
            <div class="eb-mastery-seg seg-hard" style="width:${hp.toFixed(1)}%"></div>
            <div class="eb-mastery-seg seg-mid" style="width:${mp.toFixed(1)}%"></div>
            <div class="eb-mastery-seg seg-done" style="width:${dp.toFixed(1)}%"></div>
          </div>
          <div class="eb-mastery-legend">
            <span class="eb-legend-items">
              <span><i class="eb-dot hard"></i>還不熟 ${hardU}</span>
              <span><i class="eb-dot mid"></i>印象 ${midU}</span>
              <span><i class="eb-dot done"></i>精通 ${doneU}</span>
            </span>
            <span class="eb-mono-cnt">共 ${totalU} 筆</span>
          </div>`;
      }
    }

    const dueBanner = document.getElementById('eb-due-banner');
    if (dueBanner) {
      if (dueU > 0) {
        dueBanner.className = 'eb-due-banner';
        dueBanner.innerHTML = `
          <span class="eb-due-inline">今日到期複習 <strong>${dueU}</strong> 筆${hardU ? `（含還不熟 ${hardU}）` : ''}</span>
          <button type="button" class="btn btn-sm btn-primary" id="btn-eb-only-due" style="min-height:26px; padding:2px 10px; font-size:0.76rem;">篩選到期</button>`;
        dueBanner.querySelector('#btn-eb-only-due').addEventListener('click', () => {
          sessionKeepIds.clear();
          sessionKeepSentKeys.clear();
          switchErrTab('usage');
          usageSrsFilter = 'due';
          syncSrsChipUI();
          renderUsageNotebook();
        });
      } else {
        dueBanner.className = 'eb-due-banner all-clear';
        dueBanner.innerHTML = `<span class="eb-due-inline">${totalU ? '今日到期複習已清空，可前往「快速複習」保溫！' : '尚無錯題紀錄，完成批改後會自動彙整至此。'}</span>`;
      }
    }

    // Zero-usage newly graded sentences banner
    const stats = syncAllUnreadDots(state);
    const zeroBanner = document.getElementById('eb-zero-banner');
    if (zeroBanner && stats) {
      if (stats.zeroLogs.length > 0) {
        const preview = stats.zeroLogs.slice(0, 2).map(z => esc(z.zh.length > 20 ? z.zh.slice(0, 20) + '…' : z.zh)).join('、');
        const extra = stats.zeroLogs.length > 2 ? ` 等 ${stats.zeroLogs.length} 句` : '';
        zeroBanner.style.display = 'flex';
        zeroBanner.innerHTML = `
          <span class="eb-zero-text"><span class="eb-unread-dot"></span>新批改有 <strong>${stats.zeroLogs.length}</strong> 句無用法錯題：${preview}${extra}</span>
          <button type="button" class="btn btn-sm" id="btn-eb-zero-ok" style="min-height:24px; padding:2px 8px; font-size:0.74rem;">已看過</button>`;
        zeroBanner.querySelector('#btn-eb-zero-ok').addEventListener('click', () => {
          const prevDismiss = ui.zeroUsageDismissedAt;
          ui.zeroUsageDismissedAt = Date.now();
          saveUiState();
          showUndo('已關閉無用法錯題提醒', () => { ui.zeroUsageDismissedAt = prevDismiss; saveUiState(); });
          renderSummary();
        });
      } else {
        zeroBanner.style.display = 'none';
      }
    }
  }

  function populateUnitFilter(usages) {
    const unitSel = document.getElementById('eb-unit-filter');
    if (!unitSel) return;
    const units = Array.from(new Set(usages.map(u => u.unit || '綜合練習'))).sort();
    const cur = usageUnitFilter;
    unitSel.innerHTML = '<option value="ALL">全部單元</option>' +
      units.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
    unitSel.value = (cur !== 'ALL' && units.includes(cur)) ? cur : 'ALL';
    if (unitSel.value !== cur) usageUnitFilter = 'ALL';
  }

  function renderWeakChart(usages) {
    const chartEl = document.getElementById('usage-weak-chart');
    const clearBtn = document.getElementById('btn-eb-clear-cat');
    const hintEl = document.getElementById('eb-chart-summary-hint');
    if (!chartEl) return;

    const total = usages.length;
    const map = {};
    usages.forEach(u => {
      const cat = u.category || '其他';
      if (!map[cat]) map[cat] = { cat, count: 0, due: 0, deduct: 0 };
      map[cat].count += (Number(u.count) || 1);
      if (isUsageDue(u)) map[cat].due += 1;
      map[cat].deduct += (Number(u.deduct) || 0);
    });
    const entries = Object.values(map).sort((a, b) => b.count - a.count);
    const totalOcc = entries.reduce((s, x) => s + x.count, 0) || 1;

    if (hintEl) {
      if (!entries.length) {
        hintEl.textContent = '尚無統計資料';
      } else {
        const top = entries.slice(0, 2).map(e => `${e.cat} ${Math.round((e.count / totalOcc) * 100)}%`).join(' · ');
        hintEl.textContent = usageCatFilter !== 'ALL' ? `已選：${usageCatFilter}` : `Top：${top}`;
      }
    }
    if (clearBtn) clearBtn.style.display = usageCatFilter !== 'ALL' ? 'inline-flex' : 'none';

    if (!entries.length) {
      chartEl.innerHTML = '<div class="muted" style="font-size:0.8rem;">尚無錯題統計資料。</div>';
      return;
    }
    const maxCount = Math.max(1, entries[0].count);
    chartEl.innerHTML = entries.slice(0, 8).map(e => {
      const pct = Math.max(6, Math.round((e.count / maxCount) * 100));
      const share = Math.round((e.count / totalOcc) * 100);
      const active = usageCatFilter === e.cat;
      return `
        <button type="button" class="weak-row ${active ? 'is-active' : ''}" data-cat="${esc(e.cat)}">
          <span class="weak-lbl">${esc(e.cat)}</span>
          <span class="weak-bar-bg"><span class="weak-bar-fill" style="width:${pct}%"></span></span>
          <span class="weak-val">${e.count} <small style="opacity:.7">(${share}%)</small></span>
        </button>`;
    }).join('');

    chartEl.querySelectorAll('.weak-row').forEach(row => {
      row.addEventListener('click', () => {
        const c = row.dataset.cat;
        usageCatFilter = (usageCatFilter === c) ? 'ALL' : c;
        sessionKeepIds.clear();
        sessionKeepSentKeys.clear();
        renderUsageNotebook();
      });
    });
  }

  /* -------------------------------------------------------------------
     Filtering & Sorting Usage Notebook
     ------------------------------------------------------------------- */
  function getFilteredUsages(allUsages, state) {
    const searchEl = document.getElementById('usage-search');
    const clearBtn = document.getElementById('btn-eb-search-clear');
    const kw = searchEl ? searchEl.value.trim().toLowerCase() : '';
    if (clearBtn) clearBtn.classList.toggle('show', kw.length > 0);

    // Pre-compute sentence unread & star sets for fast group-aware filtering
    const unreadSentKeys = new Set();
    const starredSentKeys = new Set();
    if (usageSrsFilter === 'new' || usageSrsFilter === 'star') {
      const fullGroups = buildSentenceGroups(allUsages, state, 'recent');
      fullGroups.forEach(g => {
        if (isSentUnread(g)) unreadSentKeys.add(g.key);
        if (g.hasStar) starredSentKeys.add(g.key);
      });
    }

    const filtered = allUsages.filter(u => {
      // Keep items explicitly rated during this filter session so cards do NOT vanish!
      if (sessionKeepIds.has(u.id)) return true;

      if (usageCatFilter !== 'ALL' && u.category !== usageCatFilter) return false;
      if (usageSevFilter !== 'all' && u.severity !== usageSevFilter) return false;
      if (usageUnitFilter !== 'ALL' && (u.unit || '綜合練習') !== usageUnitFilter) return false;

      const sk = normZhKey(u.zh) || `__id_${u.id}`;
      if (usageSrsFilter === 'new' && !unreadSentKeys.has(sk)) return false;
      if (usageSrsFilter === 'star' && !(isUsageStarred(u.id) || starredSentKeys.has(sk))) return false;
      if (usageSrsFilter === 'due' && !isUsageDue(u)) return false;
      if (['hard', 'mid', 'done'].includes(usageSrsFilter) && u.srs !== usageSrsFilter) return false;

      if (kw) {
        const hay = `${u.category} ${u.unit} ${u.wrongPhrase} ${u.rightPhrase} ${u.zh} ${u.note} ${u.rule} ${u.originalAnswer}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    const sortBy = document.getElementById('usage-sort-by')?.value || 'recent';
    const srsOrder = { hard: 1, mid: 2, done: 3 };
    filtered.sort((a, b) => {
      if (sortBy === 'star') {
        const sa = isUsageStarred(a.id) ? 0 : 1;
        const sb = isUsageStarred(b.id) ? 0 : 1;
        if (sa !== sb) return sa - sb;
      } else if (sortBy === 'due') {
        const ad = isUsageDue(a) ? 0 : 1;
        const bd = isUsageDue(b) ? 0 : 1;
        if (ad !== bd) return ad - bd;
        return ((a.nextReviewAt || 0) - (b.nextReviewAt || 0)) || ((b.deduct || 0) - (a.deduct || 0));
      } else if (sortBy === 'severity') {
        const diff = (SEVERITY_META[b.severity]?.rank || 1) - (SEVERITY_META[a.severity]?.rank || 1);
        if (diff !== 0) return diff;
        return ((b.deduct || 0) - (a.deduct || 0)) || ((b.count || 0) - (a.count || 0));
      } else if (sortBy === 'count') {
        if ((b.count || 0) !== (a.count || 0)) return (b.count || 0) - (a.count || 0);
      } else if (sortBy === 'srs') {
        const diff = (srsOrder[a.srs] || 2) - (srsOrder[b.srs] || 2);
        if (diff !== 0) return diff;
      }
      return ((b.updatedAt || 0) - (a.updatedAt || 0));
    });
    return filtered;
  }

  /* -------------------------------------------------------------------
     HTML Builders: Compact & Edit Modes + Sentence Cards
     ------------------------------------------------------------------- */
  function buildUsageItemHtml(it, mask, numPrefix = null, compact = true) {
    const sm = SRS_META[it.srs] || SRS_META.mid;
    const sev = SEVERITY_META[it.severity] || SEVERITY_META.low;
    const dueInfo = formatDueBadge(it);
    const starred = isUsageStarred(it.id);
    const isKept = sessionKeepIds.has(it.id);
    const isNoteOpen = expandedNoteIds.has(it.id);
    const maskedClass = (mask && !manualRevealAll) ? 'is-masked' : '';
    const nextDoneDays = (it.reviewCount || 0) === 0 ? 7 : (it.reviewCount || 0) === 1 ? 14 : 30;
    const numHtml = numPrefix ? `<span class="eb-err-num">${numPrefix}</span>` : '';

    if (compact) {
      return `
        <div class="err-card eb-item-compact ${isKept ? 'is-session-kept' : ''}" data-uid="${it.id}">
          <div class="eb-cmp-main">
            <div class="eb-cmp-left">
              ${numHtml}
              <span class="eb-cmp-cat">${esc(it.category || '未分類')}</span>
              ${it.severity === 'high' ? `<span class="eb-sev-dot ${sev.cls}" title="高風險"></span>` : ''}
              ${it.count > 1 ? `<span class="eb-cmp-cnt">×${it.count}</span>` : ''}
              ${isKept ? `<span class="eb-kept-pill">本次已標記</span>` : ''}
            </div>
            <div class="eb-cmp-actions">
              <button type="button" class="eb-star-btn ${starred ? 'is-starred' : ''}" data-u-star="${it.id}" title="標記星號（獨立於熟練度）" aria-label="標記星號">${starred ? '★' : '☆'}</button>
              ${it.rightPhrase ? `<button type="button" class="speaker-btn eb-spk-sm" data-speak="${esc(it.rightPhrase)}" title="朗讀正確寫法" aria-label="朗讀">${speakerIcon()}</button>` : ''}
              ${it.note ? `<button type="button" class="eb-note-dot-btn ${isNoteOpen ? 'is-open' : ''}" data-toggle-note="${it.id}" title="檢視備註">註</button>` : ''}
              <span class="eb-srs-mini">
                <button type="button" class="eb-srs-m ${it.srs === 'hard' ? 'act-hard' : ''}" data-srs="hard" data-uid="${it.id}" title="還不熟（1天後）">難</button>
                <button type="button" class="eb-srs-m ${it.srs === 'mid' ? 'act-mid' : ''}" data-srs="mid" data-uid="${it.id}" title="有點印象（3天後）">印</button>
                <button type="button" class="eb-srs-m ${it.srs === 'done' ? 'act-done' : ''}" data-srs="done" data-uid="${it.id}" title="已精通（${nextDoneDays}天後）">精</button>
              </span>
            </div>
          </div>
          <div class="eb-cmp-diff">
            ${it.wrongPhrase ? `<span class="err-wrong">${esc(it.wrongPhrase)}</span>` : '<span class="muted" style="font-size:0.78rem;">（漏譯／補充）</span>'}
            <span class="err-arrow">→</span>
            <span class="err-right ${maskedClass}" data-reveal>${esc(it.rightPhrase || '（未填）')}</span>
          </div>
          ${(it.note && isNoteOpen) ? `<div class="eb-cmp-note">${esc(it.note)}</div>` : ''}
        </div>`;
    }

    // Full Edit Mode Card (all v4 controls + star button + kept badge)
    return `
      <div class="err-card eb-item-edit ${isKept ? 'is-session-kept' : ''}" data-uid="${it.id}">
        <div class="eb-card-top">
          <div class="eb-card-badges">
            ${numHtml}
            <span class="badge badge-grammar">${esc(it.category || '未分類')}</span>
            <span class="eb-sev-badge ${sev.cls}">${sev.label}</span>
            ${it.deduct ? `<span class="badge badge-l3">-${it.deduct}</span>` : ''}
            <span class="badge ${sm.cls}">錯 ×${it.count}</span>
            <span class="eb-due-badge ${dueInfo.cls}">${dueInfo.text}</span>
            ${isKept ? `<span class="eb-kept-pill">本次已標記</span>` : ''}
          </div>
          <div class="eb-card-btns">
            <button type="button" class="eb-star-btn ${starred ? 'is-starred' : ''}" data-u-star="${it.id}" title="標記星號（獨立於熟練度）" aria-label="標記星號">${starred ? '★' : '☆'}</button>
            <button type="button" class="eb-icon-btn eb-btn-plus" data-plus-u="${it.id}" title="錯次 +1">+1</button>
            <button type="button" class="eb-icon-btn" data-edit-u="${it.id}" title="編輯錯題">編</button>
            <button type="button" class="eb-icon-btn eb-btn-del" data-del-u="${it.id}" title="刪除錯題">刪</button>
          </div>
        </div>
        ${it.unit ? `<div class="eb-meta-line">單元：${esc(it.unit)}</div>` : ''}
        ${(!numPrefix && it.zh) ? `<div class="err-zh">${esc(it.zh)}</div>` : ''}
        <div class="err-diff-row">
          ${it.wrongPhrase ? `<span class="err-wrong">${esc(it.wrongPhrase)}</span>` : '<span class="muted" style="font-size:0.8rem;">（漏譯／整體修正）</span>'}
          <span class="err-arrow">→</span>
          <span class="err-right ${maskedClass}" data-reveal>
            ${esc(it.rightPhrase || '（未填正解）')}
            ${it.rightPhrase ? `<button type="button" class="speaker-btn" data-speak="${esc(it.rightPhrase)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>` : ''}
          </span>
        </div>
        <div class="eb-note-wrap">
          <textarea class="eb-note-input" data-note-u="${it.id}" rows="1" placeholder="補記個人筆記／文法盲點（自動儲存）...">${esc(it.note || '')}</textarea>
        </div>
        <div class="eb-srs-row">
          <div class="eb-srs-btns">
            <button type="button" class="eb-srs-btn ${it.srs === 'hard' ? 'active-hard' : ''}" data-srs="hard" data-uid="${it.id}">還不熟 <small>(1天)</small></button>
            <button type="button" class="eb-srs-btn ${it.srs === 'mid' ? 'active-mid' : ''}" data-srs="mid" data-uid="${it.id}">有點印象 <small>(3天)</small></button>
            <button type="button" class="eb-srs-btn ${it.srs === 'done' ? 'active-done' : ''}" data-srs="done" data-uid="${it.id}">已精通 <small>(${nextDoneDays}天)</small></button>
          </div>
          <span class="eb-srs-meta">${it.lastReviewedAt ? `上次複習 ${formatShortDate(it.lastReviewedAt)}` : '尚未複習'}</span>
        </div>
      </div>`;
  }

  function buildTypoChipHtml(t, numPrefix = null) {
    const isCleared = t.status === 'cleared';
    const streak = Math.min(2, Number(t.correctStreak) || 0);
    const starred = t.key ? isTypoStarred(t.key) : false;
    const diffBadge = renderDiffBadgeHtml(t.correct, t.key || '', !!t.existsInBoard);
    const numHtml = numPrefix ? `<span class="eb-err-num is-typo">${numPrefix}</span>` : '';
    const checkBtn = t.existsInBoard
      ? `<button type="button" class="eb-chip-check ${isCleared ? 'is-cleared' : ''}" data-chip-check="${esc(t.key)}" title="${isCleared ? '已解除（點此放回危險區）' : `拼字練習記對一次（目前 ${streak}/2，滿 2 次解除）`}">${isCleared ? '✓' : `${streak}/2 ✓`}</button>`
      : '';
    return `
      <div class="eb-typo-chip ${isCleared ? 'is-cleared' : ''}">
        ${numHtml}
        ${diffBadge}
        ${t.wrong ? `<s class="eb-tc-wrong">${esc(t.wrong)}</s><span class="err-arrow">→</span>` : ''}
        <strong class="eb-tc-right">${esc(t.correct || '')}</strong>
        ${t.correct ? `<button type="button" class="speaker-btn eb-spk-sm" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>` : ''}
        ${t.key ? `<button type="button" class="eb-star-btn eb-star-sm ${starred ? 'is-starred' : ''}" data-t-star="${esc(t.key)}" title="標記星號">${starred ? '★' : '☆'}</button>` : ''}
        ${checkBtn}
      </div>`;
  }

  function buildVersionTabsHtml(g, ver, mask) {
    const log = g.logs[0];
    if (!log) return '';
    const hasCorr = !!log.corrected;
    const hasPol = !!log.polished;
    const hasRef = !!log.refAnswer;
    if (!hasCorr && !hasPol && !hasRef) return '';
    const activeVer = (ver === 'corrected' && hasCorr) || (ver === 'polished' && hasPol) || (ver === 'ref' && hasRef)
      ? ver
      : (hasCorr ? 'corrected' : hasPol ? 'polished' : 'ref');
    const txt = activeVer === 'corrected' ? log.corrected : activeVer === 'polished' ? log.polished : log.refAnswer;
    const lbl = activeVer === 'corrected' ? '修正版' : activeVer === 'polished' ? '進階佳句' : '參考答案';
    const maskedClass = (mask && !manualRevealAll) ? 'is-masked' : '';
    return `
      <div class="eb-ver-box">
        <div class="eb-ver-tabs">
          ${hasCorr ? `<button type="button" class="eb-ver-tab ${activeVer === 'corrected' ? 'active' : ''}" data-ver="corrected" data-skey="${esc(g.key)}">修正版</button>` : ''}
          ${hasPol ? `<button type="button" class="eb-ver-tab ${activeVer === 'polished' ? 'active' : ''}" data-ver="polished" data-skey="${esc(g.key)}">進階佳句</button>` : ''}
          ${hasRef ? `<button type="button" class="eb-ver-tab ${activeVer === 'ref' ? 'active' : ''}" data-ver="ref" data-skey="${esc(g.key)}">參考答案</button>` : ''}
        </div>
        <div class="eb-ver-content ${maskedClass}" data-reveal>
          <span class="eb-ver-lbl">${lbl}</span>
          <span class="eb-ver-en">${esc(txt)}</span>
          <button type="button" class="speaker-btn eb-spk-sm" data-speak="${esc(txt)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
        </div>
      </div>`;
  }

  function buildSentenceCardHtml(g, mask, compact) {
    const isOpen = sentenceOpenState.has(g.key) ? sentenceOpenState.get(g.key) : true;
    const activeVer = sentenceActiveVer.get(g.key) || 'corrected';
    const starred = isSentStarred(g.key);
    const unread = isSentUnread(g);
    const score = g.logs[0]?.score;
    const totalErrs = g.orderedErrors.length;
    const ranges = g.orderedErrors.map(e => e.range).filter(Boolean);
    const origHtml = g.originalText
      ? highlightMultiHtml(g.originalText, ranges)
      : '<span class="muted">（無原始作答文字紀錄）</span>';

    const mixedHtml = g.orderedErrors.map(e => {
      if (e.kind === 'usage') {
        return buildUsageItemHtml(e.item, mask, e.num, compact);
      }
      return buildTypoChipHtml(e.item, e.num);
    }).join('');

    const historyHtml = (!compact && g.logs.length > 0) ? `
      <details class="eb-sent-hist">
        <summary>歷次批改與得分（${g.logs.length} 次）</summary>
        <div class="eb-hist-list">
          ${g.logs.map(l => `
            <div class="eb-hist-row">
              <span class="eb-hist-date">${formatShortDate(l.importedAt)}</span>
              <span class="badge ${Number(l.score) >= 3 ? 'badge-l1' : Number(l.score) >= 2 ? 'badge-l2' : 'badge-l3'}">${l.score ?? '-'} 分</span>
              <span class="eb-hist-ans">${esc(l.userAnswer || '')}</span>
            </div>`).join('')}
        </div>
      </details>` : '';

    return `
      <details class="eb-sent-card ${unread ? 'is-unread' : ''} ${compact ? 'is-compact' : 'is-edit'}" data-sent-key="${esc(g.key)}" ${isOpen ? 'open' : ''}>
        <summary class="eb-sent-summary">
          <div class="eb-sent-head">
            <div class="eb-sent-head-left">
              ${unread ? `<span class="eb-unread-dot" title="新批改未讀"></span>` : ''}
              <button type="button" class="eb-star-btn ${starred ? 'is-starred' : ''}" data-s-star="${esc(g.key)}" title="整句標記星號（獨立於熟練度）" aria-label="整句標記星號">${starred ? '★' : '☆'}</button>
              ${g.diff ? `<span class="badge badge-l${g.diff}">L${g.diff}</span>` : ''}
              ${score !== undefined && score !== null ? `<span class="badge ${Number(score) >= 3 ? 'badge-l1' : Number(score) >= 2 ? 'badge-l2' : 'badge-l3'}">${score}分</span>` : ''}
              <span class="eb-sent-cnt">${totalErrs}錯</span>
              ${g.dueCount > 0 ? `<span class="eb-due-pill">到期 ${g.dueCount}</span>` : ''}
              ${!compact && g.unit ? `<span class="eb-unit-pill">${esc(g.unit)}</span>` : ''}
            </div>
            <div class="eb-sent-head-right">
              ${unread ? `<button type="button" class="eb-mini-act" data-s-read="${esc(g.key)}" title="標為已讀">已讀</button>` : ''}
              <button type="button" class="eb-mini-act eb-mini-practice" data-s-practice="${esc(g.zh)}" title="前往重練此句">重練</button>
              <span class="eb-fold-chev" aria-hidden="true">▾</span>
            </div>
          </div>
          <div class="eb-sent-zh">${esc(g.zh)}</div>
        </summary>
        <div class="eb-sent-body">
          <div class="eb-sent-orig">${origHtml}</div>
          ${buildVersionTabsHtml(g, activeVer, mask)}
          <div class="eb-sent-errs ${compact ? 'is-compact' : ''}">
            ${mixedHtml}
          </div>
          ${historyHtml}
        </div>
      </details>`;
  }

  /* -------------------------------------------------------------------
     Main Usage Notebook Render + Event Binding (Anchor-Safe!)
     ------------------------------------------------------------------- */
  function autoResizeAllNotes() {
    document.querySelectorAll('.eb-note-input').forEach(ta => {
      ta.style.height = 'auto';
      ta.style.height = Math.max(34, ta.scrollHeight) + 'px';
    });
  }

  function renderUsageNotebook(anchor = null) {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureUiState(state);

    const compact = ui.viewMode === 'compact';
    syncModeAndFilterButtons();

    const listEl = document.getElementById('usage-list');
    const metaEl = document.getElementById('eb-result-meta');
    if (!listEl) return;

    const allUsages = (state.usages || []).map(normalizeUsageItem);
    populateUnitFilter(allUsages);
    renderWeakChart(allUsages);

    const maskChk = document.getElementById('chk-mask-answers');
    if (maskChk) maskChk.checked = !!state.settings?.maskUsageAnswers;
    const mask = !!state.settings?.maskUsageAnswers;

    const stats = syncAllUnreadDots(state);
    // Update 新批改 chip badge count
    const newChip = document.querySelector('#usage-srs-filter .chip[data-usrs="new"]');
    if (newChip) {
      newChip.textContent = stats && stats.unreadSents > 0 ? `新批改 (${stats.unreadSents})` : '新批改';
    }

    const filtered = getFilteredUsages(allUsages, state);
    const groupBy = document.getElementById('usage-group-by')?.value || 'sentence';
    const sortBy = document.getElementById('usage-sort-by')?.value || 'recent';

    const sentGroups = groupBy === 'sentence' ? buildSentenceGroups(filtered, state, sortBy) : [];

    // Result meta strip (count + Apply Filter if kept items + Mark Page Read + Expand/Collapse + Reset)
    if (metaEl) {
      const hasAnyFilter = usageCatFilter !== 'ALL' || usageSrsFilter !== 'all' || usageSevFilter !== 'all' || usageUnitFilter !== 'ALL' || (document.getElementById('usage-search')?.value.trim());
      const countText = groupBy === 'sentence'
        ? `顯示 <strong>${sentGroups.length}</strong> 句 / ${filtered.length} 筆（共 ${allUsages.length}）`
        : `顯示 <strong>${filtered.length}</strong> / ${allUsages.length} 筆`;
      const keepBtn = sessionKeepIds.size > 0
        ? `<button type="button" class="eb-meta-link is-warn" id="btn-eb-reapply">套用篩選 (${sessionKeepIds.size})</button>` : '';
      const readBtn = (stats && stats.unreadUsageTotal > 0)
        ? `<button type="button" class="eb-meta-link is-dot" id="btn-eb-mark-usage-read">標記本頁已讀 (${stats.unreadUsageTotal})</button>` : '';
      const foldBtns = groupBy === 'sentence' && sentGroups.length > 0
        ? `<button type="button" class="eb-meta-link" id="btn-eb-expand-all">全展</button>
           <button type="button" class="eb-meta-link" id="btn-eb-collapse-all">全收</button>` : '';
      const revealBtn = (mask && filtered.length)
        ? `<button type="button" class="eb-meta-link" id="btn-eb-reveal-all">${manualRevealAll ? '遮蓋答案' : '揭曉全部'}</button>` : '';
      const resetBtn = hasAnyFilter
        ? `<button type="button" class="eb-meta-link" id="btn-eb-reset-filters">重設</button>` : '';
      metaEl.innerHTML = `<span class="eb-meta-cnt">${countText}</span><span class="eb-meta-acts">${keepBtn}${readBtn}${revealBtn}${foldBtns}${resetBtn}</span>`;

      metaEl.querySelector('#btn-eb-reapply')?.addEventListener('click', () => {
        sessionKeepIds.clear();
        sessionKeepSentKeys.clear();
        renderUsageNotebook();
      });
      metaEl.querySelector('#btn-eb-mark-usage-read')?.addEventListener('click', () => {
        const prevSeen = ui.usageSeenAt;
        const prevMap = { ...ui.sentReadMap };
        const prevZero = ui.zeroUsageDismissedAt;
        ui.usageSeenAt = Date.now();
        ui.zeroUsageDismissedAt = Date.now();
        saveUiState();
        showUndo('已標記用法錯題本為已讀', () => {
          ui.usageSeenAt = prevSeen;
          ui.sentReadMap = prevMap;
          ui.zeroUsageDismissedAt = prevZero;
          saveUiState();
        });
        renderUsageNotebook();
      });
      metaEl.querySelector('#btn-eb-expand-all')?.addEventListener('click', () => {
        sentGroups.forEach(g => sentenceOpenState.set(g.key, true));
        renderUsageNotebook();
      });
      metaEl.querySelector('#btn-eb-collapse-all')?.addEventListener('click', () => {
        sentGroups.forEach(g => sentenceOpenState.set(g.key, false));
        renderUsageNotebook();
      });
      metaEl.querySelector('#btn-eb-reveal-all')?.addEventListener('click', () => {
        manualRevealAll = !manualRevealAll;
        renderUsageNotebook();
      });
      metaEl.querySelector('#btn-eb-reset-filters')?.addEventListener('click', () => {
        usageCatFilter = 'ALL';
        usageSrsFilter = 'all';
        usageSevFilter = 'all';
        usageUnitFilter = 'ALL';
        sessionKeepIds.clear();
        sessionKeepSentKeys.clear();
        const s = document.getElementById('usage-search');
        if (s) s.value = '';
        const sv = document.getElementById('eb-sev-filter');
        if (sv) sv.value = 'all';
        const un = document.getElementById('eb-unit-filter');
        if (un) un.value = 'ALL';
        syncSrsChipUI();
        renderUsageNotebook();
      });
    }

    if (!filtered.length) {
      listEl.innerHTML = `<div class="eb-empty"><p class="muted" style="margin:0 0 8px;">${allUsages.length ? '目前沒有符合篩選條件的錯題。' : '目前尚無用法錯題紀錄，完成批改後會自動彙整至此！'}</p>${usageSrsFilter === 'new' ? '<span class="muted" style="font-size:0.78rem;">提示：目前沒有未讀的新批改句子。</span>' : ''}</div>`;
      renderSummary();
      return;
    }

    if (groupBy === 'sentence') {
      listEl.innerHTML = sentGroups.map(g => buildSentenceCardHtml(g, mask, compact)).join('');
    } else if (groupBy === 'none') {
      listEl.innerHTML = filtered.map(it => buildUsageItemHtml(it, mask, null, compact)).join('');
    } else {
      const buckets = {};
      filtered.forEach(it => {
        const key = groupBy === 'category'
          ? (it.category || '未分類')
          : groupBy === 'unit'
            ? (it.unit || '綜合練習')
            : (SEVERITY_META[it.severity]?.label || '輕微');
        if (!buckets[key]) buckets[key] = [];
        buckets[key].push(it);
      });
      const keys = Object.keys(buckets).sort((a, b) => {
        if (groupBy === 'severity') {
          const order = { '高風險': 3, '中度': 2, '輕微': 1 };
          return (order[b] || 0) - (order[a] || 0);
        }
        return buckets[b].length - buckets[a].length;
      });
      listEl.innerHTML = keys.map(k => `
        <details class="eb-group-acc" open>
          <summary>${esc(k)} <span class="badge">${buckets[k].length}</span></summary>
          <div class="eb-group-body">${buckets[k].map(it => buildUsageItemHtml(it, mask, null, compact)).join('')}</div>
        </details>`).join('');
    }

    wireUsageListEvents(listEl, state, bridge);
    if (!compact) autoResizeAllNotes();
    renderSummary();
    if (anchor) restoreAnchor(anchor);
  }

  function wireUsageListEvents(listEl, state, bridge) {
    // Track sentence fold toggle (and auto-mark read on explicit interact)
    listEl.querySelectorAll('.eb-sent-card').forEach(det => {
      det.addEventListener('toggle', () => {
        const k = det.dataset.sentKey;
        if (k) sentenceOpenState.set(k, det.open);
      });
    });

    // Version tabs switcher
    listEl.querySelectorAll('.eb-ver-tab').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const k = btn.dataset.skey;
        if (!k) return;
        sentenceActiveVer.set(k, btn.dataset.ver);
        const anchor = captureAnchor(btn);
        renderUsageNotebook(anchor);
      });
    });

    // Sentence Star toggle
    listEl.querySelectorAll('[data-s-star]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const anchor = captureAnchor(btn);
        const nowOn = toggleSentStar(btn.dataset.sStar);
        btn.classList.toggle('is-starred', nowOn);
        btn.textContent = nowOn ? '★' : '☆';
        if (activeTab === 'quick') renderQuickReview();
        if (usageSrsFilter === 'star' || (document.getElementById('usage-sort-by')?.value === 'star')) {
          renderUsageNotebook(anchor);
        } else {
          syncAllUnreadDots(state);
        }
      });
    });

    // Usage Item Star toggle
    listEl.querySelectorAll('[data-u-star]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const anchor = captureAnchor(btn);
        const nowOn = toggleUsageStar(btn.dataset.uStar);
        btn.classList.toggle('is-starred', nowOn);
        btn.textContent = nowOn ? '★' : '☆';
        if (usageSrsFilter === 'star') renderUsageNotebook(anchor);
        else syncAllUnreadDots(state);
      });
    });

    // Typo Chip Star toggle
    listEl.querySelectorAll('[data-t-star]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const nowOn = toggleTypoStar(btn.dataset.tStar);
        btn.classList.toggle('is-starred', nowOn);
        btn.textContent = nowOn ? '★' : '☆';
      });
    });

    // Typo Chip Difficulty Cycle
    listEl.querySelectorAll('[data-t-diff]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.dataset.tDiff;
        const cur = inferTypoDifficulty(key, key).level;
        const next = cur === 1 ? 2 : cur === 2 ? 3 : 1;
        const anchor = captureAnchor(btn);
        setTypoDifficulty(key, next);
        bridge.showToast(`「${key}」難度設為 ${DIFF_META[next].short} ${DIFF_META[next].label}`);
        renderUsageNotebook(anchor);
      });
    });

    // Typo Chip Quick ✓ (increment correctStreak; 2/2 clears!)
    listEl.querySelectorAll('[data-chip-check]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.dataset.chipCheck;
        const t = state.typos?.[key];
        if (!t) return;
        const prev = snapshotTypo(t);
        const anchor = captureAnchor(btn);
        if (t.status === 'cleared') {
          t.status = 'danger';
          t.correctStreak = 0;
          t.updatedAt = Date.now();
          bridge.commitSave();
          showUndo(`已將「${t.correct}」放回危險區`, () => { Object.assign(t, prev); });
        } else {
          t.correctStreak = (Number(t.correctStreak) || 0) + 1;
          t.lastReviewedAt = Date.now();
          if (t.correctStreak >= 2) {
            t.status = 'cleared';
            t.correctStreak = 2;
            showUndo(`已解除「${t.correct}」拼字地雷（2/2）`, () => { Object.assign(t, prev); });
          } else {
            showUndo(`「${t.correct}」拼字連對 ${t.correctStreak}/2`, () => { Object.assign(t, prev); });
          }
          bridge.commitSave();
        }
        renderUsageNotebook(anchor);
      });
    });

    // Mark single sentence read
    listEl.querySelectorAll('[data-s-read]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const k = btn.dataset.sRead;
        const prevRead = ui.sentReadMap[k] || 0;
        const anchor = captureAnchor(btn);
        markSentenceRead(k, Date.now());
        showUndo('已標記此句為已讀', () => {
          if (prevRead) ui.sentReadMap[k] = prevRead; else delete ui.sentReadMap[k];
          saveUiState();
        });
        renderUsageNotebook(anchor);
      });
    });

    // Re-practice single sentence
    listEl.querySelectorAll('[data-s-practice]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const zh = btn.dataset.sPractice;
        const k = normZhKey(zh);
        if (k) markSentenceRead(k, Date.now());
        const q = (state.questions || []).find(item => normZhKey(item.zh) === k);
        if (q && typeof bridge.practiceQuestion === 'function') {
          bridge.practiceQuestion(q.id);
        } else if (typeof bridge.openFreePractice === 'function') {
          bridge.openFreePractice(zh);
        } else {
          bridge.showToast('可至「練功房」搜尋此題進行重練');
        }
      });
    });

    // Expand compact note inline
    listEl.querySelectorAll('[data-toggle-note]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const id = btn.dataset.toggleNote;
        if (expandedNoteIds.has(id)) expandedNoteIds.delete(id);
        else expandedNoteIds.add(id);
        renderUsageNotebook(captureAnchor(btn));
      });
    });

    // Reveal masked text
    listEl.querySelectorAll('[data-reveal]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('button')) return;
        el.classList.toggle('revealed');
      });
    });

    // Speak buttons
    listEl.querySelectorAll('[data-speak]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        bridge.speakText(btn.dataset.speak);
      });
    });

    // SRS Mastery Update (Problem 1 Fix: Anchor + Keep in Place + 5s Undo + No updatedAt bump!)
    listEl.querySelectorAll('[data-srs]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const uid = btn.dataset.uid;
        const level = btn.dataset.srs;
        const it = (state.usages || []).find(x => x.id === uid);
        if (!it) return;

        const anchor = captureAnchor(btn);
        const prevSnap = snapshotUsage(it);
        const sKey = normZhKey(it.zh) || `__id_${it.id}`;
        const prevReadTs = ui.sentReadMap[sKey] || 0;
        const wasKept = sessionKeepIds.has(uid);

        // Keep item visibly in place during active status filters
        if (usageSrsFilter !== 'all') {
          sessionKeepIds.add(uid);
          sessionKeepSentKeys.add(sKey);
        }
        markSentenceRead(sKey, Date.now());
        applySrsUpdate(it, level, true, false); // touchUpdatedAt = false!

        const lbl = SRS_META[level]?.label || level;
        showUndo(`已標為「${lbl}」`, () => {
          Object.assign(it, prevSnap);
          if (!wasKept) sessionKeepIds.delete(uid);
          if (prevReadTs) ui.sentReadMap[sKey] = prevReadTs;
          else delete ui.sentReadMap[sKey];
          saveUiState();
        });
        renderUsageNotebook(anchor);
      });
    });

    // Edit-mode Note textarea auto-resize & auto-save
    listEl.querySelectorAll('.eb-note-input').forEach(ta => {
      ta.addEventListener('input', () => {
        ta.style.height = 'auto';
        ta.style.height = Math.max(34, ta.scrollHeight) + 'px';
      });
      ta.addEventListener('change', () => {
        const it = (state.usages || []).find(x => x.id === ta.dataset.noteU);
        if (it) {
          it.note = ta.value;
          bridge.commitSave();
          bridge.showToast('已儲存筆記');
        }
      });
    });

    // +1 / Edit / Delete (Edit Mode)
    listEl.querySelectorAll('[data-plus-u]').forEach(btn => {
      btn.addEventListener('click', () => {
        const it = (state.usages || []).find(x => x.id === btn.dataset.plusU);
        if (!it) return;
        const prevCount = it.count;
        const prevUpd = it.updatedAt;
        const anchor = captureAnchor(btn);
        it.count = (Number(it.count) || 1) + 1;
        it.updatedAt = Date.now();
        bridge.commitSave();
        showUndo(`錯次 +1（×${it.count}）`, () => { it.count = prevCount; it.updatedAt = prevUpd; });
        renderUsageNotebook(anchor);
      });
    });
    listEl.querySelectorAll('[data-edit-u]').forEach(btn => {
      btn.addEventListener('click', () => openUsageModal(btn.dataset.editU));
    });
    listEl.querySelectorAll('[data-del-u]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = (state.usages || []).findIndex(x => x.id === btn.dataset.delU);
        if (idx === -1) return;
        const target = state.usages[idx];
        bridge.openModal('確認刪除錯題？', `
          <p class="muted" style="margin:0 0 10px;">確定刪除「<strong>${esc(target.wrongPhrase || target.rightPhrase || target.category)}</strong>」嗎？</p>
          <div class="btn-row" style="justify-content:flex-end;">
            <button type="button" class="btn" id="eb-du-no">取消</button>
            <button type="button" class="btn btn-danger" id="eb-du-ok">刪除</button>
          </div>`, () => {
          document.getElementById('eb-du-no').addEventListener('click', bridge.closeModal);
          document.getElementById('eb-du-ok').addEventListener('click', () => {
            const removed = state.usages.splice(idx, 1)[0];
            bridge.commitSave();
            bridge.closeModal();
            showUndo('已刪除錯題', () => {
              state.usages.splice(Math.min(idx, state.usages.length), 0, removed);
            });
            renderUsageNotebook();
          });
        });
      });
    });
  }

  /* -------------------------------------------------------------------
     3rd Tab: 快速複習 (Quick Review Panel — Independent of Usage Filters)
     ------------------------------------------------------------------- */
  function getQuickGroups(allGroups, threshold) {
    return allGroups.filter(g => {
      if (!g.items.length) return false;
      if (threshold === 'all_done') return g.items.every(u => u.srs === 'done');
      if (threshold === 'no_hard') return g.items.every(u => u.srs !== 'hard');
      if (threshold === 'due_done') return g.items.every(u => u.srs === 'done') && g.items.some(isUsageDue);
      if (threshold === 'starred') return g.hasStar;
      return true;
    });
  }

  function ensureQuickQueue(qualifyingGroups, forceReset = false) {
    const sig = `${ui.quickThreshold}:${qualifyingGroups.map(g => g.key).sort().join('|')}`;
    if (forceReset || sig !== quickQueueSignature) {
      // Only rebuild if threshold changed or force reset — keep rated items inside active session!
      const thrChanged = !quickQueueSignature.startsWith(`${ui.quickThreshold}:`);
      if (forceReset || thrChanged || !quickQueueKeys.length) {
        quickQueueKeys = qualifyingGroups.map(g => g.key);
        quickIdx = 0;
        quickRevealed = false;
      }
      quickQueueSignature = sig;
    }
    if (quickIdx >= quickQueueKeys.length) quickIdx = Math.max(0, quickQueueKeys.length - 1);
  }

  function renderQuickReview() {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureUiState(state);

    const allUsages = (state.usages || []).map(normalizeUsageItem);
    const allGroups = buildSentenceGroups(allUsages, state, 'recent');

    const cntMap = {
      all_done: getQuickGroups(allGroups, 'all_done').length,
      no_hard:  getQuickGroups(allGroups, 'no_hard').length,
      due_done: getQuickGroups(allGroups, 'due_done').length,
      starred:  getQuickGroups(allGroups, 'starred').length
    };
    const lblMap = {
      all_done: '全句已精通',
      no_hard:  '無「還不熟」',
      due_done: '達標且到期',
      starred:  '★ 星號句'
    };

    document.querySelectorAll('#eb-quick-thresholds .chip').forEach(c => {
      const k = c.dataset.qthr;
      c.classList.toggle('active', k === ui.quickThreshold);
      c.textContent = `${lblMap[k]} (${cntMap[k]})`;
    });

    const btnCard = document.getElementById('btn-eb-quick-card');
    const btnList = document.getElementById('btn-eb-quick-list');
    const btnShuf = document.getElementById('btn-eb-quick-shuffle');
    if (btnCard) btnCard.classList.toggle('btn-primary', ui.quickDisplay === 'card');
    if (btnList) btnList.classList.toggle('btn-primary', ui.quickDisplay === 'list');
    if (btnShuf) btnShuf.style.display = ui.quickDisplay === 'card' ? 'inline-flex' : 'none';

    const qualifying = getQuickGroups(allGroups, ui.quickThreshold);
    const groupByKey = new Map(allGroups.map(g => [g.key, g]));
    ensureQuickQueue(qualifying, false);

    const subinfo = document.getElementById('eb-quick-subinfo');
    const stage = document.getElementById('eb-quick-stage');
    if (!stage) return;

    if (!qualifying.length) {
      if (subinfo) subinfo.textContent = '';
      const altKey = ['no_hard', 'starred', 'due_done', 'all_done'].find(k => k !== ui.quickThreshold && cntMap[k] > 0);
      stage.innerHTML = `
        <div class="card eb-quick-empty">
          <p style="margin:0 0 8px; font-weight:700;">目前沒有符合「${lblMap[ui.quickThreshold]}」的句子</p>
          <p class="muted" style="margin:0 0 12px; font-size:0.84rem;">
            ${ui.quickThreshold === 'all_done'
              ? '當一個句子裡的所有用法錯題都標記為「已精通」後，就會自動出現在這裡供考前保溫！'
              : ui.quickThreshold === 'starred'
                ? '在用法錯題或句子卡片上點 ☆ 即可將重點句子收進星號複習區。'
                : '可先切換其他門檻繼續快刷。'}
          </p>
          ${altKey ? `<button type="button" class="btn btn-primary btn-sm" id="btn-eb-q-alt">改刷「${lblMap[altKey]}」(${cntMap[altKey]} 句)</button>` : ''}
        </div>`;
      stage.querySelector('#btn-eb-q-alt')?.addEventListener('click', () => {
        ui.quickThreshold = altKey;
        saveUiState();
        quickQueueKeys = [];
        renderQuickReview();
      });
      syncAllUnreadDots(state);
      return;
    }

    if (ui.quickDisplay === 'list') {
      if (subinfo) {
        subinfo.innerHTML = `<span>共 <strong>${qualifying.length}</strong> 句達標（快速掃讀）</span>
          <button type="button" class="eb-meta-link" id="btn-eb-q-toggle-all">${quickRevealListAll ? '全部遮蓋' : '全部揭曉'}</button>`;
        subinfo.querySelector('#btn-eb-q-toggle-all')?.addEventListener('click', () => {
          quickRevealListAll = !quickRevealListAll;
          renderQuickReview();
        });
      }
      stage.innerHTML = `<div class="eb-qlist">${qualifying.map((g, idx) => {
        const log = g.logs[0];
        const bestAns = log?.polished || log?.refAnswer || log?.corrected || '';
        const starred = isSentStarred(g.key);
        const errsInline = g.orderedErrors.map(e => {
          if (e.kind === 'usage') {
            return `<span class="eb-qchip"><b>${e.num}</b> ${esc(e.item.wrongPhrase || '漏')} → <em>${esc(e.item.rightPhrase || '')}</em></span>`;
          }
          return `<span class="eb-qchip is-typo"><b>${e.num}</b> <s>${esc(e.item.wrong || '')}</s> → <em>${esc(e.item.correct || '')}</em></span>`;
        }).join('');
        return `
          <div class="card eb-qlist-item">
            <div class="eb-qlist-top">
              <span class="eb-qlist-idx">${idx + 1}</span>
              <button type="button" class="eb-star-btn eb-star-sm ${starred ? 'is-starred' : ''}" data-qs-star="${esc(g.key)}" title="標記星號">${starred ? '★' : '☆'}</button>
              <span class="eb-qlist-zh">${esc(g.zh)}</span>
              <button type="button" class="eb-mini-act eb-mini-practice" data-qs-practice="${esc(g.zh)}">重練</button>
            </div>
            ${bestAns ? `<div class="eb-qlist-ans ${quickRevealListAll ? 'revealed' : 'is-masked'}" data-reveal>${esc(bestAns)}</div>` : ''}
            <div class="eb-qlist-errs">${errsInline}</div>
          </div>`;
      }).join('')}</div>`;
      stage.querySelectorAll('[data-reveal]').forEach(el => el.addEventListener('click', () => el.classList.toggle('revealed')));
      stage.querySelectorAll('[data-qs-star]').forEach(btn => btn.addEventListener('click', () => {
        toggleSentStar(btn.dataset.qsStar);
        renderQuickReview();
      }));
      stage.querySelectorAll('[data-qs-practice]').forEach(btn => btn.addEventListener('click', () => {
        const zh = btn.dataset.qsPractice;
        const q = (state.questions || []).find(item => normZhKey(item.zh) === normZhKey(zh));
        if (q && typeof bridge.practiceQuestion === 'function') bridge.practiceQuestion(q.id);
        else bridge.showToast('可至「練功房」搜尋此題進行重練');
      }));
      syncAllUnreadDots(state);
      return;
    }

    // Single-Card Quick Flash Mode
    const queue = quickQueueKeys.map(k => groupByKey.get(k)).filter(Boolean);
    if (!queue.length) {
      ensureQuickQueue(qualifying, true);
      return renderQuickReview();
    }
    if (quickIdx >= queue.length) quickIdx = 0;
    const g = queue[quickIdx];
    const starred = isSentStarred(g.key);
    const activeVer = sentenceActiveVer.get(g.key) || 'corrected';
    const ranges = g.orderedErrors.map(e => e.range).filter(Boolean);
    const origHtml = g.originalText ? highlightMultiHtml(g.originalText, ranges) : '<span class="muted">（無原始作答）</span>';
    const progPct = Math.round(((quickIdx + 1) / queue.length) * 100);

    if (subinfo) {
      subinfo.innerHTML = `<span>第 <strong>${quickIdx + 1}</strong> / ${queue.length} 句</span><span class="eb-q-kbd">Space 翻面 · 1/2/3 判定 · ←/→ 換句 · S 星號</span>`;
    }

    stage.innerHTML = `
      <div class="eb-q-prog"><div class="eb-q-prog-fill" style="width:${progPct}%"></div></div>
      <div class="card eb-qcard">
        <div class="eb-qcard-top">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            ${isSentUnread(g) ? '<span class="eb-unread-dot" title="新批改未讀"></span>' : ''}
            ${g.diff ? `<span class="badge badge-l${g.diff}">L${g.diff}</span>` : ''}
            <span class="badge">${g.items.length} 個用法點${g.typos.length ? ` · ${g.typos.length} 拼字` : ''}</span>
            ${g.dueCount > 0 ? `<span class="eb-due-pill">到期 ${g.dueCount}</span>` : ''}
          </div>
          <button type="button" class="eb-star-btn ${starred ? 'is-starred' : ''}" id="btn-eb-q-star" title="標記星號（快捷鍵 S）">${starred ? '★' : '☆'}</button>
        </div>
        <div class="eb-qcard-zh">${esc(g.zh)}</div>
        ${!quickRevealed ? `
          <button type="button" class="btn btn-primary eb-qcard-reveal" id="btn-eb-q-reveal">顯示原句與解答（Space）</button>
        ` : `
          <div class="eb-qcard-back">
            <div class="eb-sent-orig">${origHtml}</div>
            ${buildVersionTabsHtml(g, activeVer, false)}
            <div class="eb-qcard-errs">
              ${g.orderedErrors.map(e => {
                if (e.kind === 'usage') {
                  return `<div class="eb-qerr-row"><span class="eb-err-num">${e.num}</span><span class="eb-cmp-cat">${esc(e.item.category || '')}</span><s class="eb-tc-wrong">${esc(e.item.wrongPhrase || '漏譯')}</s><span class="err-arrow">→</span><strong class="eb-tc-right">${esc(e.item.rightPhrase || '')}</strong></div>`;
                }
                return `<div class="eb-qerr-row"><span class="eb-err-num is-typo">${e.num}</span>${renderDiffBadgeHtml(e.item.correct, e.item.key || '', false)}<s class="eb-tc-wrong">${esc(e.item.wrong || '')}</s><span class="err-arrow">→</span><strong class="eb-tc-right">${esc(e.item.correct || '')}</strong></div>`;
              }).join('')}
            </div>
            <div class="eb-qrate-row">
              <button type="button" class="eb-qrate q-hard" data-qrate="hard"><strong>1 還是卡住</strong><small>退回 1 天</small></button>
              <button type="button" class="eb-qrate q-mid" data-qrate="mid"><strong>2 有點生疏</strong><small>3 天保溫</small></button>
              <button type="button" class="eb-qrate q-done" data-qrate="done"><strong>3 完全反射</strong><small>拉長間隔</small></button>
            </div>
          </div>
        `}
        <div class="eb-qcard-nav">
          <button type="button" class="btn btn-sm" id="btn-eb-q-prev" ${queue.length <= 1 ? 'disabled' : ''}>← 上一句</button>
          <button type="button" class="btn btn-sm" id="btn-eb-q-practice">練功房重練</button>
          <button type="button" class="btn btn-sm" id="btn-eb-q-next" ${queue.length <= 1 ? 'disabled' : ''}>下一句 →</button>
        </div>
      </div>`;

    stage.querySelector('#btn-eb-q-star')?.addEventListener('click', () => {
      toggleSentStar(g.key);
      renderQuickReview();
    });
    stage.querySelector('#btn-eb-q-reveal')?.addEventListener('click', () => {
      quickRevealed = true;
      renderQuickReview();
    });
    stage.querySelectorAll('.eb-ver-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        sentenceActiveVer.set(btn.dataset.skey, btn.dataset.ver);
        renderQuickReview();
      });
    });
    stage.querySelectorAll('[data-speak]').forEach(btn => {
      btn.addEventListener('click', () => bridge.speakText(btn.dataset.speak));
    });
    stage.querySelectorAll('[data-qrate]').forEach(btn => {
      btn.addEventListener('click', () => rateQuickSentence(g, btn.dataset.qrate, queue.length));
    });
    stage.querySelector('#btn-eb-q-prev')?.addEventListener('click', () => {
      quickIdx = (quickIdx - 1 + queue.length) % queue.length;
      quickRevealed = false;
      renderQuickReview();
    });
    stage.querySelector('#btn-eb-q-next')?.addEventListener('click', () => {
      quickIdx = (quickIdx + 1) % queue.length;
      quickRevealed = false;
      renderQuickReview();
    });
    stage.querySelector('#btn-eb-q-practice')?.addEventListener('click', () => {
      markSentenceRead(g.key, Date.now());
      const q = (state.questions || []).find(item => normZhKey(item.zh) === g.key);
      if (q && typeof bridge.practiceQuestion === 'function') bridge.practiceQuestion(q.id);
      else bridge.showToast('可至「練功房」搜尋此題進行重練');
    });

    syncAllUnreadDots(state);
  }

  function rateQuickSentence(g, level, queueLen) {
    const bridge = B();
    if (!bridge || !g) return;
    const prevSnaps = g.items.map(u => ({ u, snap: snapshotUsage(u) }));
    const prevRead = ui.sentReadMap[g.key] || 0;
    const prevIdx = quickIdx;

    markSentenceRead(g.key, Date.now());
    g.items.forEach(u => applySrsUpdate(u, level, false, false));
    bridge.commitSave();

    const lbl = level === 'hard' ? '還是卡住（退回1天）' : level === 'mid' ? '有點生疏（3天）' : '完全反射（拉長間隔）';
    showUndo(`整句判定為「${lbl}」`, () => {
      prevSnaps.forEach(({ u, snap }) => Object.assign(u, snap));
      if (prevRead) ui.sentReadMap[g.key] = prevRead;
      else delete ui.sentReadMap[g.key];
      saveUiState();
      quickIdx = prevIdx;
    });

    quickIdx = (quickIdx + 1) % Math.max(1, queueLen);
    quickRevealed = false;
    renderQuickReview();
    renderSummary();
  }

  /* -------------------------------------------------------------------
     Typo Leaderboard (Difficulty Grading L1–L3 + Stars + Red Dots + Undo)
     ------------------------------------------------------------------- */
  function renderTypoBoard(anchor = null) {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    ensureUiState(state);

    const searchEl = document.getElementById('eb-typo-search');
    const clearBtn = document.getElementById('btn-eb-typo-clear');
    const kw = searchEl ? searchEl.value.trim().toLowerCase() : '';
    if (clearBtn) clearBtn.classList.toggle('show', kw.length > 0);

    const stats = syncAllUnreadDots(state);
    const typoLogTsMap = stats ? stats.typoLogTsMap : new Map();

    const allTypoEntries = Object.entries(state.typos || {}).map(([key, t]) => {
      const norm = normalizeTypoItem(t);
      const diffInfo = inferTypoDifficulty(norm.correct, key);
      return {
        key,
        ...norm,
        diffLevel: diffInfo.level,
        diffManual: diffInfo.manual,
        starred: isTypoStarred(key),
        unread: isTypoUnread(key, typoLogTsMap)
      };
    });

    // Difficulty distribution counts (based on danger/cleared tab filter before diff filter)
    const poolByStatus = allTypoEntries.filter(t => {
      if (typoFilter === 'danger' && t.status === 'cleared') return false;
      if (typoFilter === 'cleared' && t.status !== 'cleared') return false;
      if (typoFilter === 'star' && !t.starred) return false;
      return true;
    });
    const d1Cnt = poolByStatus.filter(t => t.diffLevel === 1).length;
    const d2Cnt = poolByStatus.filter(t => t.diffLevel === 2).length;
    const d3Cnt = poolByStatus.filter(t => t.diffLevel === 3).length;

    const metaStrip = document.getElementById('eb-typo-meta');
    if (metaStrip) {
      const readBtn = (stats && stats.unreadTypos > 0)
        ? `<button type="button" class="eb-meta-link is-dot" id="btn-eb-mark-typo-read">標記本頁已讀 (${stats.unreadTypos})</button>` : '';
      metaStrip.innerHTML = `
        <span class="eb-diff-dist">
          <button type="button" class="eb-diff-stat diff-1 ${typoDiffFilter === '1' ? 'is-active' : ''}" data-qd="1">L1 基礎 ${d1Cnt}</button>
          <button type="button" class="eb-diff-stat diff-2 ${typoDiffFilter === '2' ? 'is-active' : ''}" data-qd="2">L2 進階 ${d2Cnt}</button>
          <button type="button" class="eb-diff-stat diff-3 ${typoDiffFilter === '3' ? 'is-active' : ''}" data-qd="3">L3 高難 ${d3Cnt}</button>
        </span>
        <span class="eb-meta-acts">${readBtn}</span>`;
      metaStrip.querySelectorAll('[data-qd]').forEach(btn => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.qd;
          typoDiffFilter = (typoDiffFilter === val) ? 'all' : val;
          const sel = document.getElementById('eb-typo-diff-filter');
          if (sel) sel.value = typoDiffFilter;
          renderTypoBoard();
        });
      });
      metaStrip.querySelector('#btn-eb-mark-typo-read')?.addEventListener('click', () => {
        const prevSeen = ui.typoSeenAt;
        const prevMap = { ...ui.typoReadMap };
        ui.typoSeenAt = Date.now();
        saveUiState();
        showUndo('已標記拼字地雷榜為已讀', () => {
          ui.typoSeenAt = prevSeen;
          ui.typoReadMap = prevMap;
          saveUiState();
        });
        renderTypoBoard();
      });
    }

    const items = poolByStatus.filter(t => {
      if (typoDiffFilter !== 'all' && String(t.diffLevel) !== typoDiffFilter) return false;
      if (kw) {
        const wf = Object.keys(t.wrongForms || {}).join(' ');
        const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
        const hay = `${t.correct} ${wf} ${t.meaning || ''} ${meta.meaning || ''} ${t.pos || ''} ${meta.pos || ''} ${t.context || ''} ${t.note || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    items.sort((a, b) => {
      if (typoSort === 'diff_desc') return (b.diffLevel - a.diffLevel) || (b.totalMistakes - a.totalMistakes);
      if (typoSort === 'diff_asc')  return (a.diffLevel - b.diffLevel) || (b.totalMistakes - a.totalMistakes);
      if (typoSort === 'star')      return ((b.starred ? 1 : 0) - (a.starred ? 1 : 0)) || (b.totalMistakes - a.totalMistakes);
      if (typoSort === 'recent')    return (b.updatedAt || 0) - (a.updatedAt || 0);
      if (typoSort === 'alpha')     return String(a.correct).localeCompare(String(b.correct));
      if (typoSort === 'streak')    return (b.correctStreak - a.correctStreak) || (b.totalMistakes - a.totalMistakes);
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
      const wfEntries = Object.entries(t.wrongForms || {}).sort((a, b) => b[1] - a[1]);
      const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
      return `
        <div class="err-card eb-typo-card ${isCleared ? 'is-cleared' : ''} ${t.unread ? 'is-unread' : ''}" data-tkey="${esc(t.key)}">
          <div class="eb-card-top">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; flex:1; min-width:0;">
              ${t.unread ? '<span class="eb-unread-dot" title="新匯入拼字錯誤"></span>' : ''}
              <button type="button" class="eb-star-btn eb-star-sm ${t.starred ? 'is-starred' : ''}" data-t-star="${esc(t.key)}" title="標記重點拼字（獨立於解除狀態）">${t.starred ? '★' : '☆'}</button>
              ${renderDiffBadgeHtml(t.correct, t.key, true)}
              <span class="eb-typo-word">${esc(t.correct)}</span>
              <button type="button" class="speaker-btn eb-spk-sm" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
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
          ${t.context ? `<div class="muted" style="margin-top:4px; font-size:0.78rem;">語境：${esc(t.context)}</div>` : ''}
          ${t.note ? `<div class="muted" style="margin-top:2px; font-size:0.78rem;">提醒：${esc(t.note)}</div>` : ''}
        </div>`;
    }).join('');

    listEl.querySelectorAll('[data-speak]').forEach(b => b.addEventListener('click', () => bridge.speakText(b.dataset.speak)));
    listEl.querySelectorAll('[data-t-star]').forEach(b => b.addEventListener('click', () => {
      const anchor = captureAnchor(b);
      toggleTypoStar(b.dataset.tStar);
      renderTypoBoard(anchor);
    }));
    listEl.querySelectorAll('[data-t-diff]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.tDiff;
      const cur = inferTypoDifficulty(k, k).level;
      const next = cur === 1 ? 2 : cur === 2 ? 3 : 1;
      const anchor = captureAnchor(b);
      setTypoDifficulty(k, next);
      bridge.showToast(`「${k}」難度設為 ${DIFF_META[next].short} ${DIFF_META[next].label}`);
      renderTypoBoard(anchor);
    }));
    listEl.querySelectorAll('[data-t-plus]').forEach(b => b.addEventListener('click', () => {
      const t = state.typos[b.dataset.tPlus];
      if (!t) return;
      const prev = snapshotTypo(t);
      const anchor = captureAnchor(b);
      t.totalMistakes = (Number(t.totalMistakes) || 0) + 1;
      t.correctStreak = 0;
      t.status = 'danger';
      t.updatedAt = Date.now();
      ui.typoReadMap[b.dataset.tPlus] = Date.now();
      saveUiState();
      bridge.commitSave();
      showUndo(`「${t.correct}」錯次 +1（×${t.totalMistakes}）`, () => { Object.assign(t, prev); });
      renderTypoBoard(anchor);
    }));
    listEl.querySelectorAll('[data-t-toggle]').forEach(b => b.addEventListener('click', () => {
      const key = b.dataset.tToggle;
      const t = state.typos[key];
      if (!t) return;
      const prev = snapshotTypo(t);
      const anchor = captureAnchor(b);
      ui.typoReadMap[key] = Date.now();
      saveUiState();
      if (t.status === 'cleared') {
        t.status = 'danger';
        t.correctStreak = 0;
        showUndo(`已將「${t.correct}」放回危險區`, () => { Object.assign(t, prev); });
      } else {
        t.status = 'cleared';
        t.correctStreak = 2;
        t.lastReviewedAt = Date.now();
        showUndo(`已解除「${t.correct}」地雷`, () => { Object.assign(t, prev); });
      }
      t.updatedAt = Date.now();
      bridge.commitSave();
      renderTypoBoard(anchor);
    }));
    listEl.querySelectorAll('[data-t-edit]').forEach(b => b.addEventListener('click', () => {
      openTypoModal(b.dataset.tEdit);
    }));
    listEl.querySelectorAll('[data-del-t]').forEach(b => b.addEventListener('click', () => {
      const key = b.dataset.delT;
      const t = state.typos[key];
      if (!t) return;
      bridge.openModal('確認刪除拼字地雷？', `
        <p class="muted" style="margin:0 0 10px;">確定要刪除單字「<strong>${esc(t.correct)}</strong>」嗎？</p>
        <div class="btn-row" style="justify-content:flex-end;">
          <button type="button" class="btn" id="eb-dt-no">取消</button>
          <button type="button" class="btn btn-danger" id="eb-dt-ok">刪除</button>
        </div>`, () => {
        document.getElementById('eb-dt-no').addEventListener('click', bridge.closeModal);
        document.getElementById('eb-dt-ok').addEventListener('click', () => {
          const backupObj = { ...t };
          delete state.typos[key];
          bridge.commitSave();
          bridge.closeModal();
          showUndo(`已刪除「${backupObj.correct}」`, () => { state.typos[key] = backupObj; });
          renderTypoBoard();
        });
      });
    }));

    renderSummary();
    if (anchor) restoreAnchor(anchor);
  }

  /* -------------------------------------------------------------------
     Typo Modal (with Difficulty Override Select!)
     ------------------------------------------------------------------- */
  function openTypoModal(existingKey = null) {
    const bridge = B();
    const state = bridge.getState();
    ensureUiState(state);
    const existing = existingKey ? state.typos[existingKey] : null;
    if (existingKey && !existing) return;
    const isEdit = !!existing;
    const wfDraft = existing ? { ...(existing.wrongForms || {}) } : {};
    const autoDiff = existing ? inferTypoDifficulty(existing.correct, '').level : 1;
    const manualDiffVal = (existingKey && ui.typoDiffMap[existingKey]) ? String(ui.typoDiffMap[existingKey]) : 'auto';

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
      <div class="eb-form-grid">
        <div class="field">
          <label>${isEdit ? '補記常誤拼（選填）' : '常誤拼寫法（選填）'}</label>
          <input class="input" id="mt-w" style="font-family:var(--font-en);" placeholder="例如：enviroment" />
        </div>
        <div class="field">
          <label>拼字難度</label>
          <select class="select" id="mt-diff">
            <option value="auto" ${manualDiffVal === 'auto' ? 'selected' : ''}>自動推算${isEdit ? `（L${autoDiff} ${DIFF_META[autoDiff].label}）` : ''}</option>
            <option value="1" ${manualDiffVal === '1' ? 'selected' : ''}>L1 基礎</option>
            <option value="2" ${manualDiffVal === '2' ? 'selected' : ''}>L2 進階</option>
            <option value="3" ${manualDiffVal === '3' ? 'selected' : ''}>L3 高難</option>
          </select>
        </div>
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
          delete wfDraft[rmBtn.dataset.wfRm];
          rmBtn.closest('[data-wf-item]')?.remove();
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
        const diffSel = document.getElementById('mt-diff').value;
        const targetKey = c.toLowerCase();

        if (isEdit) {
          const now = Date.now();
          if (w) wfDraft[w] = (wfDraft[w] || 0) + 1;
          if (targetKey !== existingKey && state.typos[targetKey]) {
            const target = normalizeTypoItem(state.typos[targetKey]);
            const mergedWf = { ...(target.wrongForms || {}) };
            Object.entries(wfDraft).forEach(([wk, wc]) => {
              mergedWf[wk] = (Number(mergedWf[wk]) || 0) + (Number(wc) || 0);
            });
            const mergedMistakes = (Number(target.totalMistakes) || 0) + (Number(existing.totalMistakes) || 0);
            const mergedStatus = (target.status === 'danger' || existing.status === 'danger') ? 'danger' : 'cleared';
            state.typos[targetKey] = {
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
              updatedAt: now
            };
            delete state.typos[existingKey];
            if (ui.starredTypos[existingKey]) { ui.starredTypos[targetKey] = 1; delete ui.starredTypos[existingKey]; }
            delete ui.typoDiffMap[existingKey];
            bridge.showToast(`已合併至既有地雷「${state.typos[targetKey].correct}」`);
          } else {
            state.typos[targetKey] = { ...existing, correct: c, meaning, pos, wrongForms: wfDraft, context: ctx, note, updatedAt: now };
            if (targetKey !== existingKey) {
              delete state.typos[existingKey];
              if (ui.starredTypos[existingKey]) { ui.starredTypos[targetKey] = 1; delete ui.starredTypos[existingKey]; }
              delete ui.typoDiffMap[existingKey];
            }
            bridge.showToast('已更新拼字地雷');
          }
        } else {
          bridge.recordTypo(w || '(手動)', c, ctx, note, meaning, pos);
          bridge.showToast('已加入拼字地雷榜');
        }
        setTypoDifficulty(targetKey, diffSel === 'auto' ? null : Number(diffSel));
        bridge.commitSave();
        bridge.closeModal();
        renderTypoBoard();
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
     Event Wiring, AI Import Red-Dot Observer & Public API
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

    document.getElementById('btn-open-print-cfg')?.addEventListener('click', () => bridge.openPrintConfigModal());
    document.getElementById('btn-eb-clear-cat')?.addEventListener('click', () => {
      usageCatFilter = 'ALL';
      sessionKeepIds.clear();
      sessionKeepSentKeys.clear();
      renderUsageNotebook();
    });

    // Mode toggle (精簡 <-> 編輯)
    document.getElementById('btn-eb-mode-toggle')?.addEventListener('click', () => {
      ui.viewMode = ui.viewMode === 'compact' ? 'edit' : 'compact';
      saveUiState();
      renderUsageNotebook();
    });

    // Advanced filter drawer toggle
    document.getElementById('btn-eb-adv-toggle')?.addEventListener('click', () => {
      ui.advFilterOpen = !ui.advFilterOpen;
      saveUiState();
      syncModeAndFilterButtons();
    });

    // Exports inside advanced drawer
    document.getElementById('btn-eb-export-csv')?.addEventListener('click', exportUsagesCSV);
    document.getElementById('btn-eb-export-md')?.addEventListener('click', exportUsagesMD);

    const chkMask = document.getElementById('chk-mask-answers');
    if (chkMask) chkMask.addEventListener('change', e => {
      bridge.getState().settings.maskUsageAnswers = e.target.checked;
      manualRevealAll = false;
      bridge.commitSave();
      renderUsageNotebook();
    });

    const searchInput = document.getElementById('usage-search');
    if (searchInput) searchInput.addEventListener('input', () => {
      sessionKeepIds.clear();
      sessionKeepSentKeys.clear();
      renderUsageNotebook();
    });
    document.getElementById('btn-eb-search-clear')?.addEventListener('click', () => {
      if (!searchInput) return;
      searchInput.value = '';
      sessionKeepIds.clear();
      sessionKeepSentKeys.clear();
      renderUsageNotebook();
      searchInput.focus();
    });

    ['eb-sev-filter', 'eb-unit-filter', 'usage-group-by', 'usage-sort-by'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (id === 'eb-sev-filter') usageSevFilter = el.value;
        if (id === 'eb-unit-filter') usageUnitFilter = el.value;
        if (id === 'usage-sort-by' && ui) { ui.sortPref = el.value; saveUiState(); }
        sessionKeepIds.clear();
        sessionKeepSentKeys.clear();
        renderUsageNotebook();
      });
    });

    document.querySelectorAll('#usage-srs-filter .chip').forEach(c => {
      c.addEventListener('click', () => {
        usageSrsFilter = c.dataset.usrs;
        sessionKeepIds.clear();
        sessionKeepSentKeys.clear();
        syncSrsChipUI();
        renderUsageNotebook();
      });
    });

    document.getElementById('btn-add-usage')?.addEventListener('click', () => openUsageModal(null));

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
    if (typoSearch) typoSearch.addEventListener('input', () => renderTypoBoard());
    document.getElementById('btn-eb-typo-clear')?.addEventListener('click', () => {
      if (!typoSearch) return;
      typoSearch.value = '';
      renderTypoBoard();
      typoSearch.focus();
    });
    document.getElementById('eb-typo-diff-filter')?.addEventListener('change', e => {
      typoDiffFilter = e.target.value;
      renderTypoBoard();
    });
    document.getElementById('eb-typo-sort')?.addEventListener('change', e => {
      typoSort = e.target.value;
      renderTypoBoard();
    });
    document.getElementById('btn-start-typo-drill')?.addEventListener('click', () => bridge.startDrill());
    document.getElementById('btn-add-typo')?.addEventListener('click', () => openTypoModal(null));

    // Quick review controls
    document.querySelectorAll('#eb-quick-thresholds .chip').forEach(c => {
      c.addEventListener('click', () => {
        ui.quickThreshold = c.dataset.qthr;
        saveUiState();
        quickQueueKeys = [];
        quickIdx = 0;
        quickRevealed = false;
        renderQuickReview();
      });
    });
    document.getElementById('btn-eb-quick-card')?.addEventListener('click', () => {
      ui.quickDisplay = 'card';
      saveUiState();
      renderQuickReview();
    });
    document.getElementById('btn-eb-quick-list')?.addEventListener('click', () => {
      ui.quickDisplay = 'list';
      saveUiState();
      renderQuickReview();
    });
    document.getElementById('btn-eb-quick-shuffle')?.addEventListener('click', () => {
      for (let i = quickQueueKeys.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [quickQueueKeys[i], quickQueueKeys[j]] = [quickQueueKeys[j], quickQueueKeys[i]];
      }
      quickIdx = 0;
      quickRevealed = false;
      renderQuickReview();
      bridge.showToast('已隨機洗牌');
    });

    // Keyboard shortcuts when inside 快速複習 單句快刷
    document.addEventListener('keydown', e => {
      if (activeTab !== 'quick' || ui.quickDisplay !== 'card') return;
      const view = document.getElementById('view-errors');
      if (!view || !view.classList.contains('active')) return;
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (document.querySelector('.modal-backdrop.open, #drill-overlay.open')) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (!quickRevealed) {
          quickRevealed = true;
          renderQuickReview();
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        document.getElementById('btn-eb-q-next')?.click();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        document.getElementById('btn-eb-q-prev')?.click();
      } else if (e.key === 's' || e.key === 'S') {
        document.getElementById('btn-eb-q-star')?.click();
      } else if (quickRevealed && ['1', '2', '3'].includes(e.key)) {
        const map = { '1': 'hard', '2': 'mid', '3': 'done' };
        document.querySelector(`[data-qrate="${map[e.key]}"]`)?.click();
      }
    });

    // Instant sidebar red-dot refresh after AI import commit (zero index.html edit!)
    document.addEventListener('click', e => {
      if (e.target && e.target.closest && e.target.closest('#btn-commit-ai-imp')) {
        setTimeout(() => syncAllUnreadDots(), 80);
        setTimeout(() => syncAllUnreadDots(), 320);
      }
    });

    const navErrCount = document.getElementById('nav-count-err');
    if (navErrCount && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => syncAllUnreadDots());
      obs.observe(navErrCount, { childList: true, characterData: true, subtree: true });
    }

    window.addEventListener('resize', () => {
      if (activeTab === 'usage' && ui?.viewMode === 'edit') autoResizeAllNotes();
    });
  }

  function init() {
    if (initialized) return;
    const bridge = B();
    if (!bridge) return;
    ensureUiState(bridge.getState());
    if (!ensureEnhancedDOM()) return;
    initialized = true;
    bindEvents();
    syncAllUnreadDots(bridge.getState());
  }

  function render() {
    init();
    const bridge = B();
    if (!bridge) return;
    ensureUiState(bridge.getState());
    renderUsageNotebook();
    renderTypoBoard();
    if (activeTab === 'quick') renderQuickReview();
    syncAllUnreadDots(bridge.getState());
  }

  window.ErrorBook = {
    init,
    render,
    renderUsage: renderUsageNotebook,
    renderTypos: renderTypoBoard,
    renderQuick: renderQuickReview,
    switchTab: switchErrTab,
    openUsageModal,
    openTypoModal,
    openFlashReview,
    normalizeUsageItem,
    normalizeTypoItem,
    inferTypoDifficulty,
    getUiState: () => ui
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
