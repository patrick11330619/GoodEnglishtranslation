/* =====================================================================
   學測翻譯練功坊 — Error Book Module (errorbook.js)
   獨立錯題本模組：
   - 用法／文法錯題本（KPI 總覽、間隔重複排程 SRS、嚴重度／扣分、遮答案、快閃複習、編輯、匯出）
   - 拼字地雷榜（搜尋、排序、連對進度點、編輯／移除錯誤拼法、一鍵解除／放回危險區）
   - 完整相容主檔 state.usages / state.typos 與 localStorage 既有欄位
   ===================================================================== */
(function () {
  'use strict';

  const DAY_MS = 86400000;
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
  let activeTab = 'usage'; // 'usage' | 'typos'
  let usageCatFilter = 'ALL';
  let usageSrsFilter = 'all'; // 'all' | 'due' | 'hard' | 'mid' | 'done'
  let usageSevFilter = 'ALL'; // 'ALL' | 'high' | 'mid' | 'low'
  let usageUnitFilter = 'ALL';
  let typoFilter = 'danger'; // 'danger' | 'cleared' | 'all'
  let typoSort = 'mistakes'; // 'mistakes' | 'recent' | 'alpha' | 'streak'
  let manualRevealAll = false; // overrides mask mode temporarily when toggled
  const sentenceOpenState = new Map(); // groupKey -> boolean
  const sentenceActiveVer = new Map(); // groupKey -> 'corrected' | 'polished' | 'ref'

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

  function highlightMultiHtml(sentence, items) {
    const text = String(sentence || '');
    if (!text) return { html: '', matchedNums: new Set() };
    const candidates = (items || [])
      .map(it => ({
        num: it.num,
        type: it.type || 'usage',
        clean: String(it.text || '').trim()
      }))
      .filter(c => c.clean && c.clean !== '(手動)')
      .sort((a, b) => b.clean.length - a.clean.length);

    const lower = text.toLowerCase();
    const occupied = [];
    const spans = [];
    const matchedNums = new Set();

    const overlaps = (s, e) => occupied.some(o => s < o.end && e > o.start);
    const isAsciiWord = s => /^[a-z0-9'’-]+$/i.test(s);
    const isLetter = ch => !!ch && /[a-z]/i.test(ch);

    candidates.forEach(c => {
      const needle = c.clean.toLowerCase();
      const needBoundary = isAsciiWord(c.clean);
      let from = 0;
      while (from < lower.length) {
        const idx = lower.indexOf(needle, from);
        if (idx === -1) break;
        const end = idx + needle.length;
        const prev = idx > 0 ? text[idx - 1] : '';
        const next = end < text.length ? text[end] : '';
        const okBoundary = !needBoundary || (!isLetter(prev) && !isLetter(next));
        if (okBoundary && !overlaps(idx, end)) {
          occupied.push({ start: idx, end });
          spans.push({ start: idx, end, num: c.num, type: c.type });
          matchedNums.add(c.num);
          break;
        }
        from = idx + 1;
      }
    });

    spans.sort((a, b) => a.start - b.start);
    let out = '';
    let cursor = 0;
    spans.forEach(sp => {
      if (sp.start > cursor) out += esc(text.slice(cursor, sp.start));
      const cls = sp.type === 'typo' ? 'eb-mark eb-mark-typo' : 'eb-mark eb-mark-usage';
      out += `<mark class="${cls}">${esc(text.slice(sp.start, sp.end))}<sup class="eb-mark-num">${sp.num}</sup></mark>`;
      cursor = sp.end;
    });
    if (cursor < text.length) out += esc(text.slice(cursor));
    return { html: out, matchedNums };
  }

  function buildSentenceGroups(list, state) {
    const questions = Array.isArray(state.questions) ? state.questions : [];
    const logs = Array.isArray(state.aiLogs) ? state.aiLogs : [];
    const typosObj = state.typos || {};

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
    // 先建立含 qId 項目的中文對照，避免 qId:null 舊資料拆成兩張卡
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
          updatedAt: 0
        });
      }
      const g = groups.get(key);
      g.items.push(u);
      if (!g.unit && u.unit) g.unit = u.unit;
      if (!g.zh && u.zh) g.zh = u.zh;
      if (!g.userAnswer) g.userAnswer = resolveUserAnswer(u) || '';
      if ((u.updatedAt || 0) > g.updatedAt) g.updatedAt = u.updatedAt || 0;
    });

    // 計算被篩選隱藏的同句用法錯題數
    const visibleIds = new Set(list.map(u => u.id));
    (state.usages || []).forEach(raw => {
      if (visibleIds.has(raw.id)) return;
      const k = resolveKey(raw);
      if (groups.has(k)) groups.get(k).hiddenSiblingCount++;
    });

    // 關聯 aiLogs 與 typos
    groups.forEach(g => {
      const zKey = normZhKey(g.zh);
      g.logs = logs
        .filter(l => (g.qId && l.id === g.qId) || (zKey && normZhKey(l.zh) === zKey))
        .sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0));

      const latestLog = g.logs[0] || null;
      if (latestLog && latestLog.userAnswer) g.userAnswer = latestLog.userAnswer;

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
    });

    return Array.from(groups.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  // Flash review session state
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

  function applySrsUpdate(u, newLevel, save = true) {
    normalizeUsageItem(u);
    const now = Date.now();
    u.srs = newLevel;
    u.reviewCount = (u.reviewCount || 0) + 1;
    u.lastReviewedAt = now;
    const days = computeIntervalDays(newLevel, u.reviewCount);
    u.nextReviewAt = now + days * DAY_MS;
    u.updatedAt = now;
    if (save && B()) {
      B().commitSave();
    }
    return days;
  }

  /* -------------------------------------------------------------------
     DOM Enhancements (preserves every original DOM ID from index.html)
     ------------------------------------------------------------------- */
  function ensureEnhancedDOM() {
    const view = document.getElementById('view-errors');
    if (!view) return false;
    if (view.dataset.ebReady === '1') return true;
    view.dataset.ebReady = '1';

    // 1. Add Flash Review button beside Print Export in header card
    const printBtn = document.getElementById('btn-open-print-cfg');
    if (printBtn && printBtn.parentElement && !document.getElementById('btn-eb-flash-review')) {
      const wrap = document.createElement('div');
      wrap.className = 'eb-head-actions';
      printBtn.parentElement.insertBefore(wrap, printBtn);

      const flashBtn = document.createElement('button');
      flashBtn.className = 'btn btn-sm btn-primary';
      flashBtn.id = 'btn-eb-flash-review';
      flashBtn.type = 'button';
      flashBtn.textContent = '快閃複習';
      wrap.appendChild(flashBtn);
      wrap.appendChild(printBtn);
    }

    // 2. Inject KPI strip & Mastery bar right below seg-tabs inside header card
    const segTabs = view.querySelector('.seg-tabs');
    if (segTabs && !document.getElementById('eb-kpi-grid')) {
      const kpi = document.createElement('div');
      kpi.id = 'eb-kpi-grid';
      kpi.className = 'eb-kpi-grid';
      kpi.style.marginTop = '10px';
      segTabs.insertAdjacentElement('afterend', kpi);

      const mastery = document.createElement('div');
      mastery.id = 'eb-mastery-wrap';
      mastery.className = 'eb-mastery-wrap';
      kpi.insertAdjacentElement('afterend', mastery);
    }

    // 3. Inject Due Banner at top of #panel-usage
    const panelUsage = document.getElementById('panel-usage');
    if (panelUsage && !document.getElementById('eb-due-banner')) {
      const banner = document.createElement('div');
      banner.id = 'eb-due-banner';
      banner.className = 'eb-due-banner';
      panelUsage.insertBefore(banner, panelUsage.firstChild);
    }

    // 4. Add "Clear category filter" button next to mask toggle
    const chkMask = document.getElementById('chk-mask-answers');
    if (chkMask && chkMask.parentElement && !document.getElementById('btn-eb-clear-cat')) {
      const labelEl = chkMask.parentElement;
      const rightWrap = document.createElement('div');
      rightWrap.className = 'eb-chart-head-right';
      const clearCatBtn = document.createElement('button');
      clearCatBtn.id = 'btn-eb-clear-cat';
      clearCatBtn.type = 'button';
      clearCatBtn.className = 'eb-link-btn';
      clearCatBtn.style.display = 'none';
      clearCatBtn.textContent = '清除類別篩選';
      labelEl.parentElement.insertBefore(rightWrap, labelEl);
      rightWrap.appendChild(clearCatBtn);
      rightWrap.appendChild(labelEl);
    }

    // 5. Enhance filter card inside #panel-usage
    const searchInput = document.getElementById('usage-search');
    if (searchInput && !document.getElementById('btn-eb-search-clear')) {
      const row = searchInput.parentElement;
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

      // Move group/sort selects into a dedicated tidy select row + add Severity & Unit filters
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
      }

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
      row.insertAdjacentElement('afterend', selRow);
    }

    // 6. Add "今日到期" chip to #usage-srs-filter
    const srsRow = document.getElementById('usage-srs-filter');
    if (srsRow && !srsRow.querySelector('[data-usrs="due"]')) {
      const dueChip = document.createElement('button');
      dueChip.className = 'chip';
      dueChip.dataset.usrs = 'due';
      dueChip.textContent = '今日到期';
      const allChip = srsRow.querySelector('[data-usrs="all"]');
      if (allChip && allChip.nextSibling) srsRow.insertBefore(dueChip, allChip.nextSibling);
      else srsRow.appendChild(dueChip);
    }

    // 7. Add Result Meta / Export Strip right before #usage-list
    const usageList = document.getElementById('usage-list');
    if (usageList && !document.getElementById('eb-result-meta')) {
      const meta = document.createElement('div');
      meta.id = 'eb-result-meta';
      meta.className = 'eb-result-meta';
      usageList.parentElement.insertBefore(meta, usageList);
    }

    // 8. Enhance #panel-typos filter card with search + sort
    const typoList = document.getElementById('typo-list');
    if (typoList && !document.getElementById('eb-typo-search')) {
      const typoCard = typoList.previousElementSibling;
      if (typoCard) {
        const extra = document.createElement('div');
        extra.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;';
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
    }

    return true;
  }

  /* -------------------------------------------------------------------
     Filtering & Sorting helpers
     ------------------------------------------------------------------- */
  function getFilteredUsages() {
    const state = B().getState();
    const now = Date.now();
    const kwEl = document.getElementById('usage-search');
    const kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
    const srtEl = document.getElementById('usage-sort-by');
    const srt = srtEl ? srtEl.value : 'count';

    const list = state.usages.map(normalizeUsageItem).filter(u => {
      if (usageCatFilter !== 'ALL' && (u.category || '其他') !== usageCatFilter) return false;
      if (usageSevFilter !== 'ALL' && u.severity !== usageSevFilter) return false;
      if (usageUnitFilter !== 'ALL' && (u.unit || '未標註') !== usageUnitFilter) return false;
      if (usageSrsFilter === 'due' && !isUsageDue(u, now)) return false;
      if (usageSrsFilter !== 'all' && usageSrsFilter !== 'due' && u.srs !== usageSrsFilter) return false;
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

  function switchErrTab(tab) {
    activeTab = tab === 'typos' ? 'typos' : 'usage';
    document.querySelectorAll('#view-errors .seg-tab').forEach(x => {
      x.classList.toggle('active', x.dataset.errtab === activeTab);
    });
    const pu = document.getElementById('panel-usage');
    const pt = document.getElementById('panel-typos');
    if (pu) pu.style.display = activeTab === 'usage' ? 'flex' : 'none';
    if (pt) pt.style.display = activeTab === 'typos' ? 'flex' : 'none';
    if (activeTab === 'usage' && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(autoResizeAllNotes);
    }
  }

  /* -------------------------------------------------------------------
     Render KPI Dashboard & Mastery Bar
     ------------------------------------------------------------------- */
  function renderSummary() {
    const state = B().getState();
    const now = Date.now();
    const usages = state.usages.map(normalizeUsageItem);
    const typos = Object.values(state.typos || {}).map(normalizeTypoItem);

    const dueCount = usages.filter(u => isUsageDue(u, now)).length;
    const hardCount = usages.filter(u => u.srs === 'hard').length;
    const midCount = usages.filter(u => u.srs === 'mid').length;
    const doneCount = usages.filter(u => u.srs === 'done').length;
    const activeUsageCount = hardCount + midCount;
    const activeTypoCount = typos.filter(t => t.status !== 'cleared').length;
    const totalTypoCount = typos.length;
    const totalU = usages.length;
    const masteryPct = totalU ? Math.round((doneCount / totalU) * 100) : 0;

    const kpi = document.getElementById('eb-kpi-grid');
    if (kpi) {
      kpi.innerHTML = `
        <button type="button" class="eb-kpi-card kpi-due ${activeTab === 'usage' && usageSrsFilter === 'due' ? 'is-active' : ''}" data-eb-kpi="due">
          <span class="eb-kpi-label">今日到期</span>
          <span class="eb-kpi-num">${dueCount}</span>
          <span class="eb-kpi-sub">建議優先複習</span>
        </button>
        <button type="button" class="eb-kpi-card kpi-active ${activeTab === 'usage' && usageSrsFilter === 'hard' ? 'is-active' : ''}" data-eb-kpi="hard">
          <span class="eb-kpi-label">還不熟</span>
          <span class="eb-kpi-num">${hardCount}</span>
          <span class="eb-kpi-sub">未精通共 ${activeUsageCount} 筆</span>
        </button>
        <button type="button" class="eb-kpi-card kpi-typo ${activeTab === 'typos' ? 'is-active' : ''}" data-eb-kpi="typos">
          <span class="eb-kpi-label">拼字地雷</span>
          <span class="eb-kpi-num">${activeTypoCount}</span>
          <span class="eb-kpi-sub">已收錄 ${totalTypoCount} 字</span>
        </button>
        <button type="button" class="eb-kpi-card kpi-done ${activeTab === 'usage' && usageSrsFilter === 'done' ? 'is-active' : ''}" data-eb-kpi="done">
          <span class="eb-kpi-label">熟練度</span>
          <span class="eb-kpi-num">${masteryPct}%</span>
          <span class="eb-kpi-sub">已精通 ${doneCount}/${totalU}</span>
        </button>`;

      kpi.querySelectorAll('[data-eb-kpi]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.ebKpi;
          if (mode === 'typos') {
            switchErrTab('typos');
            renderTypoBoard();
          } else {
            switchErrTab('usage');
            usageSrsFilter = usageSrsFilter === mode ? 'all' : mode;
            syncSrsChipUI();
            renderUsageNotebook();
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
      const weekAgo = now - 7 * DAY_MS;
      const reviewedWeek = usages.filter(u => u.lastReviewedAt && u.lastReviewedAt >= weekAgo).length;

      mastery.innerHTML = `
        <div class="eb-mastery-bar" title="還不熟 ${hardCount} / 有點印象 ${midCount} / 已精通 ${doneCount}">
          <div class="eb-mastery-seg seg-hard" style="width:${hPct.toFixed(1)}%"></div>
          <div class="eb-mastery-seg seg-mid" style="width:${mPct.toFixed(1)}%"></div>
          <div class="eb-mastery-seg seg-done" style="width:${dPct.toFixed(1)}%"></div>
        </div>
        <div class="eb-mastery-legend">
          <span class="eb-legend-items">
            <span><i class="eb-dot hard"></i>還不熟 ${hardCount}</span>
            <span><i class="eb-dot mid"></i>有點印象 ${midCount}</span>
            <span><i class="eb-dot done"></i>已精通 ${doneCount}</span>
          </span>
          <span>近 7 天複習 ${reviewedWeek} 筆</span>
        </div>`;
    }

    const banner = document.getElementById('eb-due-banner');
    if (banner) {
      if (totalU === 0) {
        banner.style.display = 'none';
      } else if (dueCount > 0) {
        banner.style.display = 'flex';
        banner.classList.remove('all-clear');
        banner.innerHTML = `
          <div class="eb-due-info">
            <div class="eb-due-title">今天有 ${dueCount} 筆用法錯題待複習</div>
            <div class="eb-due-desc">按「快閃複習」用間隔重複抽背，或先篩選到期題目逐一檢視。</div>
          </div>
          <div class="eb-due-actions">
            <button type="button" class="btn btn-sm" id="btn-eb-banner-filter">${usageSrsFilter === 'due' ? '顯示全部' : '只看今日到期'}</button>
            <button type="button" class="btn btn-sm btn-primary" id="btn-eb-banner-flash">開始快閃複習</button>
          </div>`;
        banner.querySelector('#btn-eb-banner-filter').addEventListener('click', () => {
          usageSrsFilter = usageSrsFilter === 'due' ? 'all' : 'due';
          syncSrsChipUI();
          render();
        });
        banner.querySelector('#btn-eb-banner-flash').addEventListener('click', () => openFlashReview(true));
      } else {
        banner.style.display = 'flex';
        banner.classList.add('all-clear');
        const nextTs = usages.map(u => u.nextReviewAt).filter(Boolean).sort((a, b) => a - b)[0];
        const nextLabel = nextTs ? `下次排程複習：${formatShortDate(nextTs)}` : '目前所有錯題皆已完成排程。';
        banner.innerHTML = `
          <div class="eb-due-info">
            <div class="eb-due-title">今日待複習已清空</div>
            <div class="eb-due-desc">${esc(nextLabel)}</div>
          </div>
          <div class="eb-due-actions">
            <button type="button" class="btn btn-sm btn-soft" id="btn-eb-banner-flash-all">自由加練</button>
          </div>`;
        banner.querySelector('#btn-eb-banner-flash-all').addEventListener('click', () => openFlashReview(false));
      }
    }
  }

  /* -------------------------------------------------------------------
     Render Usage / Grammar Error Notebook
     ------------------------------------------------------------------- */
  function renderUsageNotebook() {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();
    const now = Date.now();

    state.usages.forEach(normalizeUsageItem);
    syncUnitOptions();

    // Weakness distribution bar chart
    const counts = {};
    state.usages.forEach(u => {
      const cat = u.category || '其他';
      counts[cat] = (counts[cat] || 0) + (u.count || 1);
    });
    const total = Object.values(counts).reduce((s, v) => s + v, 0) || 1;
    const sortedCats = Object.entries(counts).sort((a, b) => b[1] - a[1]);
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

    const list = getFilteredUsages();
    const grpEl = document.getElementById('usage-group-by');
    const grp = grpEl ? grpEl.value : 'none';

    // Result meta bar with quick export & mask reveal-all
    const metaEl = document.getElementById('eb-result-meta');
    if (metaEl) {
      const catText = usageCatFilter !== 'ALL' ? ` · 類別「${esc(usageCatFilter)}」` : '';
      metaEl.innerHTML = `
        <span>顯示 <strong>${list.length}</strong> / ${state.usages.length} 筆${catText}</span>
        <span class="eb-mini-actions">
          ${masked && list.length ? `<button type="button" class="eb-link-btn" id="btn-eb-toggle-reveal">${manualRevealAll ? '全部遮蓋' : '全部揭曉'}</button>` : ''}
          ${grp === 'sentence' && list.length ? `<button type="button" class="eb-link-btn" id="btn-eb-expand-all">全部展開</button><button type="button" class="eb-link-btn" id="btn-eb-collapse-all">全部收合</button>` : ''}
          ${state.usages.length ? `<button type="button" class="eb-link-btn" id="btn-eb-export-csv">匯出 CSV</button>` : ''}
          ${state.usages.length ? `<button type="button" class="eb-link-btn" id="btn-eb-export-md">匯出 MD</button>` : ''}
          ${hasActiveUsageFilters() ? `<button type="button" class="eb-link-btn" id="btn-eb-reset-filters">重設篩選</button>` : ''}
        </span>`;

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
        autoResizeAllNotes();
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
      const hardIv = 1;
      const midIv = 3;
      const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
      const deductTxt = u.deduct > 0 ? `-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}分` : '';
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
        <div class="err-card sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${dueNow && u.srs !== 'done' ? 'is-due' : ''}" data-uid="${esc(u.id)}">
          <div class="eb-card-top">
            <div class="eb-badges">
              <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
              ${u.unit ? `<span class="badge badge-topic">${esc(u.unit)}</span>` : ''}
              <span class="eb-badge-sev ${esc(u.severity)}">${sev.label}</span>
              ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}</span>` : ''}
              <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
              <span class="eb-badge-due ${due.cls}">${esc(due.text)}</span>
            </div>
            <div class="eb-card-btns">
              <button type="button" class="eb-icon-btn eb-btn-plus" data-plus-u="${esc(u.id)}" title="再錯一次（次數+1 並排入今日複習）">+1</button>
              <button type="button" class="eb-icon-btn" data-edit-u="${esc(u.id)}" title="編輯這筆錯題">編</button>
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
            <button type="button" class="srs-btn ${u.srs === 'hard' ? 'active-hard' : ''}" data-srs="${esc(u.id)}|hard">還不熟 (${hardIv}天)</button>
            <button type="button" class="srs-btn ${u.srs === 'mid' ? 'active-mid' : ''}" data-srs="${esc(u.id)}|mid">有點印象 (${midIv}天)</button>
            <button type="button" class="srs-btn ${u.srs === 'done' ? 'active-done' : ''}" data-srs="${esc(u.id)}|done">已精通 (${doneIv}天)</button>
          </div>
          <div class="eb-schedule-meta">
            <span>上次複習：${formatShortDate(u.lastReviewedAt)}｜累計複習 ${u.reviewCount || 0} 次</span>
            <span>下次排程：${u.nextReviewAt ? formatShortDate(u.nextReviewAt) : '立即'}</span>
          </div>
          <textarea class="note-textarea" data-unote="${esc(u.id)}" placeholder="寫下文法提示、易混比較或個人記憶口訣…">${esc(u.note || '')}</textarea>
        </div>`;
    };

    const container = document.getElementById('usage-list');
    if (!container) return;

    if (!list.length) {
      container.innerHTML = `
        <div class="eb-empty">
          <p class="muted" style="margin:0;">${state.usages.length ? '沒有符合目前篩選條件的用法錯題。' : '目前還沒有用法／文法錯題，批改練習或按「+ 手動新增錯題」就能開始累積。'}</p>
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
      const groups = buildSentenceGroups(list, state);
      const shouldMask = masked && !manualRevealAll;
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
        const marks = [];
        g.items.forEach((u, i) => marks.push({ num: i + 1, type: 'usage', text: u.snippet }));
        g.typos.forEach((t, i) => marks.push({ num: g.items.length + i + 1, type: 'typo', text: t.wrong }));
        const hl = g.userAnswer ? highlightMultiHtml(g.userAnswer, marks) : { html: '', matchedNums: new Set() };

        const versions = [];
        if (latestLog?.corrected) versions.push({ k: 'corrected', label: '修正版', text: latestLog.corrected });
        if (latestLog?.polished) versions.push({ k: 'polished', label: '進階佳句', text: latestLog.polished });
        if (g.question?.answer) versions.push({ k: 'ref', label: '參考答案', text: g.question.answer });
        const activeVer = versions.some(v => v.k === sentenceActiveVer.get(g.key))
          ? sentenceActiveVer.get(g.key)
          : (versions[0]?.k || '');

        const retryBtn = g.question
          ? `<button type="button" class="eb-icon-btn eb-btn-retry" data-retry-q="${esc(g.question.id)}" data-retry-zh="${esc(g.zh)}" title="帶回練習室清空草稿重練此句">重練此句</button>`
          : '';

        const usageSubHtml = g.items.map((u, i) => {
          const num = i + 1;
          const due = formatDueBadge(u, now);
          const sev = SEV_META[u.severity] || SEV_META.mid;
          const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
          const unMatchedTip = (g.userAnswer && u.snippet && !hl.matchedNums.has(num))
            ? '<span class="eb-unmatched-tip">（原句未直接比對到此片段）</span>' : '';
          return `
            <div class="eb-sub-err sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''}">
              <div class="eb-card-top">
                <div class="eb-badges">
                  <span class="eb-num-dot is-usage">${num}</span>
                  <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
                  <span class="eb-badge-sev ${esc(u.severity)}">${sev.label}</span>
                  ${u.deduct > 0 ? `<span class="eb-badge-deduct">-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}分</span>` : ''}
                  <span class="badge ${u.count >= 3 ? 'badge-l3' : 'badge-l2'}">×${u.count}</span>
                  <span class="eb-badge-due ${due.cls}">${esc(due.text)}</span>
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
        }).join('');

        const typoSubHtml = g.typos.map((t, i) => `
          <div class="eb-typo-chip">
            <span class="eb-num-dot is-typo">${g.items.length + i + 1}</span>
            ${t.wrong ? `<s class="eb-typo-wrong">${esc(t.wrong)}</s> →` : ''}
            <strong>${esc(t.correct)}</strong>
            ${t.meaning ? `<span class="muted">${esc(t.meaning)}</span>` : ''}
            <button type="button" class="speaker-btn" data-speak="${esc(t.correct)}" title="朗讀" aria-label="朗讀">${speakerIcon()}</button>
          </div>`).join('');

        const histHtml = g.logs.length > 1 ? `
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
          <details class="eb-sent-card" data-sent-key="${esc(g.key)}" ${isOpen ? 'open' : ''}>
            <summary class="eb-sent-summary">
              <div class="eb-sent-head">
                <div class="eb-badges">
                  ${lvBadge}
                  ${g.unit ? `<span class="badge badge-topic">${esc(g.unit)}</span>` : ''}
                  ${scoreTxt ? `<span class="eb-score-pill">${esc(scoreTxt)}</span>` : ''}
                  <span class="eb-err-count">共 ${g.items.length + g.typos.length} 個錯點（用法 ${g.items.length}${g.typos.length ? ` · 拼字 ${g.typos.length}` : ''}）</span>
                  ${dueCnt ? `<span class="eb-badge-due is-due">待複習 ${dueCnt}</span>` : ''}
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
              <div class="eb-sub-list">${usageSubHtml}</div>
              ${typoSubHtml ? `<div class="eb-typo-row">${typoSubHtml}</div>` : ''}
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
      b.addEventListener('click', () => bridge.speakText(b.dataset.speak));
    });
    container.querySelectorAll('[data-srs]').forEach(b => {
      b.addEventListener('click', () => {
        const [id, lv] = b.dataset.srs.split('|');
        const it = state.usages.find(x => x.id === id);
        if (!it) return;
        const days = applySrsUpdate(it, lv, true);
        bridge.showToast(`已標記「${SRS_LABEL[lv]}」，將於 ${days} 天後再次複習`);
        renderUsageNotebook();
      });
    });
    container.querySelectorAll('[data-plus-u]').forEach(b => {
      b.addEventListener('click', () => {
        const it = state.usages.find(x => x.id === b.dataset.plusU);
        if (!it) return;
        it.count = (Number(it.count) || 1) + 1;
        it.srs = 'hard';
        it.nextReviewAt = Date.now();
        it.updatedAt = Date.now();
        if (it.count >= 3) it.severity = 'high';
        else if (it.count === 2 && it.severity === 'low') it.severity = 'mid';
        bridge.commitSave();
        bridge.showToast(`錯誤次數 +1（目前 ×${it.count}），已排入今日複習`);
        renderUsageNotebook();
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
          it.updatedAt = Date.now();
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
        if (d.open) autoResizeAllNotes();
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
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(autoResizeAllNotes);

    renderSummary();
  }

  function hasActiveUsageFilters() {
    const kwEl = document.getElementById('usage-search');
    const kw = kwEl ? kwEl.value.trim() : '';
    return usageCatFilter !== 'ALL' || usageSrsFilter !== 'all' || usageSevFilter !== 'ALL' || usageUnitFilter !== 'ALL' || kw.length > 0;
  }

  function resetUsageFilters() {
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

  /* -------------------------------------------------------------------
     Add / Edit Usage Modal
     ------------------------------------------------------------------- */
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
     Render Spelling Typo Leaderboard
     ------------------------------------------------------------------- */
  function renderTypoBoard() {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();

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
      const wfEntries = Object.entries(t.wrongForms || {}).sort((a, b) => b[1] - a[1]);
      const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
      return `
        <div class="err-card eb-typo-card ${isCleared ? 'is-cleared' : ''}">
          <div class="eb-card-top">
            <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap; flex:1; min-width:0;">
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
      const t = state.typos[b.dataset.tPlus];
      if (!t) return;
      t.totalMistakes = (Number(t.totalMistakes) || 0) + 1;
      t.correctStreak = 0;
      t.status = 'danger';
      t.updatedAt = Date.now();
      bridge.commitSave();
      bridge.showToast(`「${t.correct}」錯次 +1（×${t.totalMistakes}）`);
      renderTypoBoard();
    }));
    listEl.querySelectorAll('[data-t-toggle]').forEach(b => b.addEventListener('click', () => {
      const t = state.typos[b.dataset.tToggle];
      if (!t) return;
      if (t.status === 'cleared') {
        t.status = 'danger';
        t.correctStreak = 0;
        bridge.showToast(`已將「${t.correct}」放回危險區`);
      } else {
        t.status = 'cleared';
        t.correctStreak = 2;
        t.lastReviewedAt = Date.now();
        bridge.showToast(`已解除「${t.correct}」地雷`);
      }
      t.updatedAt = Date.now();
      bridge.commitSave();
      renderTypoBoard();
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

    const flashBtn = document.getElementById('btn-eb-flash-review');
    if (flashBtn) flashBtn.addEventListener('click', () => openFlashReview(true));

    const clearCatBtn = document.getElementById('btn-eb-clear-cat');
    if (clearCatBtn) clearCatBtn.addEventListener('click', () => {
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

    const searchInput = document.getElementById('usage-search');
    if (searchInput) searchInput.addEventListener('input', renderUsageNotebook);

    const searchClear = document.getElementById('btn-eb-search-clear');
    if (searchClear && searchInput) searchClear.addEventListener('click', () => {
      searchInput.value = '';
      renderUsageNotebook();
      searchInput.focus();
    });

    ['eb-sev-filter', 'eb-unit-filter', 'usage-group-by', 'usage-sort-by'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (id === 'eb-sev-filter') usageSevFilter = el.value;
        if (id === 'eb-unit-filter') usageUnitFilter = el.value;
        renderUsageNotebook();
      });
    });

    document.querySelectorAll('#usage-srs-filter .chip').forEach(c => {
      c.addEventListener('click', () => {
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

    window.addEventListener('resize', () => {
      if (activeTab === 'usage') autoResizeAllNotes();
    });
  }

  function init() {
    if (initialized) return;
    if (!ensureEnhancedDOM()) return;
    if (!B()) return;
    ensureSentenceGroupOption();
    initialized = true;
    bindEvents();
  }

  function render() {
    init();
    renderUsageNotebook();
    renderTypoBoard();
  }

  window.ErrorBook = {
    init,
    render,
    renderUsage: renderUsageNotebook,
    renderTypos: renderTypoBoard,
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
