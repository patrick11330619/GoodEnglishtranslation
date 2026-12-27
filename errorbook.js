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
  const collapsedSentKeys = new Set(); // remembers collapsed sentence cards across re-renders
  let aiExportOpts = {
    scope: 'filtered',
    goal: 'diagnose',
    excludeDone: true,
    includeTypos: true,
    includeAiLogs: true,
    includeNotes: true,
    top30: false,
    markAnalyzed: true,
    extra: ''
  };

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

  function highlightMultipleSnippetsHtml(sentence, snippets) {
    const s = String(sentence || '');
    if (!s) return '';
    const lower = s.toLowerCase();
    const uniq = Array.from(new Set(
      (snippets || []).map(x => String(x || '').trim()).filter(Boolean)
    )).sort((a, b) => b.length - a.length);
    if (!uniq.length) return esc(s);

    const ranges = [];
    uniq.forEach(q => {
      const ql = q.toLowerCase();
      let from = 0;
      while (from < lower.length) {
        const idx = lower.indexOf(ql, from);
        if (idx === -1) break;
        ranges.push([idx, idx + ql.length]);
        from = idx + ql.length;
      }
    });
    if (!ranges.length) return esc(s);

    ranges.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]));
    const merged = [];
    for (const [st, en] of ranges) {
      if (!merged.length || st >= merged[merged.length - 1][1]) {
        merged.push([st, en]);
      } else if (en > merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = en;
      }
    }

    let out = '';
    let cursor = 0;
    for (const [st, en] of merged) {
      if (st > cursor) out += esc(s.slice(cursor, st));
      out += `<mark class="eb-err-mark">${esc(s.slice(st, en))}</mark>`;
      cursor = en;
    }
    if (cursor < s.length) out += esc(s.slice(cursor));
    return out;
  }

  function getUsageGroupKey(u) {
    const zh = String(u?.zh || '').trim();
    if (zh) return 'zh:' + zh;
    const qId = String(u?.qId || '').trim();
    if (qId) return 'q:' + qId;
    return 'id:' + String(u?.id || Math.random());
  }

  function findAiLogsForSentence(qId, zh) {
    const logs = B()?.getState()?.aiLogs;
    if (!Array.isArray(logs) || !logs.length) return [];
    const zhTrim = String(zh || '').trim();
    const qTrim = String(qId || '').trim();
    return logs
      .filter(l => l && ((qTrim && l.id === qTrim) || (zhTrim && String(l.zh || '').trim() === zhTrim)))
      .slice()
      .sort((a, b) => (Number(b.importedAt) || 0) - (Number(a.importedAt) || 0));
  }

  function findTyposForSentence(qId, zh) {
    const state = B()?.getState();
    const typosObj = state?.typos;
    if (!typosObj || typeof typosObj !== 'object') return [];
    const zhTrim = String(zh || '').trim();
    const qZh = qId ? String((state.questions || []).find(q => q.id === qId)?.zh || '').trim() : '';
    const matchZh = zhTrim || qZh;
    if (!matchZh) return [];
    return Object.entries(typosObj)
      .map(([key, t]) => ({ key, ...normalizeTypoItem(t) }))
      .filter(t => String(t.context || '').trim() === matchZh)
      .sort((a, b) => (b.totalMistakes - a.totalMistakes));
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '—';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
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

      if (grpSel) {
        if (!grpSel.querySelector('option[value="sentence"]')) {
          const optSent = document.createElement('option');
          optSent.value = 'sentence';
          optSent.textContent = '依句子雙層卡';
          grpSel.insertBefore(optSent, grpSel.firstChild);
          grpSel.value = 'sentence';
        }
        if (!grpSel.querySelector('option[value="severity"]')) {
          const opt = document.createElement('option');
          opt.value = 'severity';
          opt.textContent = '依嚴重度分組';
          grpSel.appendChild(opt);
        }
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
    const drillBtnEl = document.getElementById('btn-start-typo-drill');
    if (drillBtnEl && drillBtnEl.parentElement && !document.getElementById('btn-eb-typo-export-ai')) {
      const tAiBtn = document.createElement('button');
      tAiBtn.type = 'button';
      tAiBtn.className = 'btn btn-sm btn-soft';
      tAiBtn.id = 'btn-eb-typo-export-ai';
      tAiBtn.textContent = 'AI 分析';
      tAiBtn.title = '匯出拼字地雷給 AI 歸類錯因';
      drillBtnEl.parentElement.appendChild(tAiBtn);
    }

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
    const grp = grpEl ? grpEl.value : 'sentence';
    const srtEl = document.getElementById('usage-sort-by');
    const srt = srtEl ? srtEl.value : 'count';
    const hasAnyExportable = state.usages.length > 0 || Object.keys(state.typos || {}).length > 0;

    // Pre-group by sentence when in sentence double-layer mode
    const buildSentenceGroups = items => {
      const gMap = new Map();
      items.forEach(u => {
        const key = getUsageGroupKey(u);
        if (!gMap.has(key)) {
          gMap.set(key, {
            key,
            zh: String(u.zh || '').trim(),
            qId: u.qId || null,
            units: new Set(),
            items: []
          });
        }
        const g = gMap.get(key);
        if (!g.qId && u.qId) g.qId = u.qId;
        if (u.unit) g.units.add(u.unit);
        g.items.push(u);
      });

      const groups = Array.from(gMap.values()).map(g => {
        const totalCount = g.items.reduce((s, x) => s + (Number(x.count) || 1), 0);
        const totalDeduct = Number(g.items.reduce((s, x) => s + (Number(x.deduct) || 0), 0).toFixed(1));
        const dueItems = g.items.filter(x => isUsageDue(x, now));
        const dueCount = dueItems.length;
        const earliestDueAt = dueItems.reduce((m, x) => Math.min(m, x.nextReviewAt || 0), Infinity);
        const maxSevRank = g.items.reduce((m, x) => Math.min(m, SEV_META[x.severity]?.rank ?? 2), 2);
        const maxSevKey = maxSevRank === 0 ? 'high' : maxSevRank === 1 ? 'mid' : 'low';
        const minSrsRank = g.items.reduce((m, x) => Math.min(m, SRS_RANK[x.srs] ?? 0), 2);
        const allDone = g.items.every(x => x.srs === 'done');
        const latestUpdatedAt = g.items.reduce((m, x) => Math.max(m, Number(x.updatedAt) || 0), 0);
        return { ...g, totalCount, totalDeduct, dueCount, earliestDueAt, maxSevRank, maxSevKey, minSrsRank, allDone, latestUpdatedAt };
      });

      groups.sort((a, b) => {
        if (srt === 'due') {
          const ad = a.dueCount > 0 ? 0 : 1;
          const bd = b.dueCount > 0 ? 0 : 1;
          if (ad !== bd) return ad - bd;
          if (a.earliestDueAt !== b.earliestDueAt) return a.earliestDueAt - b.earliestDueAt;
          if (a.maxSevRank !== b.maxSevRank) return a.maxSevRank - b.maxSevRank;
          return b.totalCount - a.totalCount;
        }
        if (srt === 'severity') {
          if (a.maxSevRank !== b.maxSevRank) return a.maxSevRank - b.maxSevRank;
          if (b.totalDeduct !== a.totalDeduct) return b.totalDeduct - a.totalDeduct;
          return b.totalCount - a.totalCount;
        }
        if (srt === 'recent') return b.latestUpdatedAt - a.latestUpdatedAt;
        if (srt === 'srs') {
          if (a.minSrsRank !== b.minSrsRank) return a.minSrsRank - b.minSrsRank;
          return b.totalCount - a.totalCount;
        }
        return (b.totalCount - a.totalCount) || (b.totalDeduct - a.totalDeduct) || (b.latestUpdatedAt - a.latestUpdatedAt);
      });

      return groups;
    };

    const sentenceGroups = grp === 'sentence' ? buildSentenceGroups(list) : [];
    const allSentCollapsed = sentenceGroups.length > 0 && sentenceGroups.every(g => collapsedSentKeys.has(g.key));

    // Result meta bar with quick export, AI analysis export & mask reveal-all
    const metaEl = document.getElementById('eb-result-meta');
    if (metaEl) {
      const catText = usageCatFilter !== 'ALL' ? ` · 類別「${esc(usageCatFilter)}」` : '';
      const sentText = (grp === 'sentence' && list.length) ? `（${sentenceGroups.length} 句）` : '';
      metaEl.innerHTML = `
        <span>顯示 <strong>${list.length}</strong> / ${state.usages.length} 筆${sentText}${catText}</span>
        <span class="eb-mini-actions">
          ${grp === 'sentence' && sentenceGroups.length >= 2 ? `<button type="button" class="eb-link-btn" id="btn-eb-toggle-sents">${allSentCollapsed ? '全部展開' : '全部收合'}</button>` : ''}
          ${masked && list.length ? `<button type="button" class="eb-link-btn" id="btn-eb-toggle-reveal">${manualRevealAll ? '全部遮蓋' : '全部揭曉'}</button>` : ''}
          ${hasAnyExportable ? `<button type="button" class="eb-ai-btn" id="btn-eb-export-ai">✦ AI 分析匯出</button>` : ''}
          ${state.usages.length ? `<button type="button" class="eb-link-btn" id="btn-eb-export-csv">匯出 CSV</button>` : ''}
          ${state.usages.length ? `<button type="button" class="eb-link-btn" id="btn-eb-export-md">匯出 MD</button>` : ''}
          ${hasActiveUsageFilters() ? `<button type="button" class="eb-link-btn" id="btn-eb-reset-filters">重設篩選</button>` : ''}
        </span>`;

      const togSentBtn = metaEl.querySelector('#btn-eb-toggle-sents');
      if (togSentBtn) togSentBtn.addEventListener('click', () => {
        if (allSentCollapsed) {
          sentenceGroups.forEach(g => collapsedSentKeys.delete(g.key));
        } else {
          sentenceGroups.forEach(g => collapsedSentKeys.add(g.key));
        }
        renderUsageNotebook();
      });
      const revBtn = metaEl.querySelector('#btn-eb-toggle-reveal');
      if (revBtn) revBtn.addEventListener('click', () => {
        manualRevealAll = !manualRevealAll;
        renderUsageNotebook();
      });
      const aiBtn = metaEl.querySelector('#btn-eb-export-ai');
      if (aiBtn) aiBtn.addEventListener('click', () => openAiExportModal());
      const csvBtn = metaEl.querySelector('#btn-eb-export-csv');
      if (csvBtn) csvBtn.addEventListener('click', () => exportUsagesCSV(list));
      const mdBtn = metaEl.querySelector('#btn-eb-export-md');
      if (mdBtn) mdBtn.addEventListener('click', () => exportUsagesMD(list));
      const rstBtn = metaEl.querySelector('#btn-eb-reset-filters');
      if (rstBtn) rstBtn.addEventListener('click', resetUsageFilters);
    }

    const renderUsageItem = (u, opts = {}) => {
      const inSentence = !!opts.inSentence;
      const due = formatDueBadge(u, now);
      const dueNow = isUsageDue(u, now);
      const sev = SEV_META[u.severity] || SEV_META.mid;
      const shouldMask = masked && !manualRevealAll;
      const hardIv = 1;
      const midIv = 3;
      const doneIv = computeIntervalDays('done', (u.reviewCount || 0) + (u.srs === 'done' ? 0 : 1));
      const deductTxt = u.deduct > 0 ? `-${Number(u.deduct).toFixed(u.deduct % 1 ? 1 : 0)}分` : '';
      let ctxDetailsHtml = '';
      if (!inSentence) {
        const resolvedUa = resolveUserAnswer(u);
        const snpClean = String(u.snippet || '').trim();
        const uaHasSnippet = !!(snpClean && resolvedUa && resolvedUa.toLowerCase().includes(snpClean.toLowerCase()));
        ctxDetailsHtml = resolvedUa ? `
            <details class="eb-ctx-details">
              <summary>展開查看原句與錯處</summary>
              <div class="eb-ctx-body">
                <div class="eb-ctx-sentence">${highlightSnippetHtml(resolvedUa, u.snippet)}</div>
                ${(snpClean && !uaHasSnippet) ? `<div class="eb-ctx-tip">對應錯誤片段：<s>${esc(snpClean)}</s></div>` : ''}
              </div>
            </details>` : '';
      }

      const outerCls = inSentence
        ? `eb-sent-sub sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''}`
        : `err-card sev-${esc(u.severity)} ${u.srs === 'done' ? 'srs-mastered' : ''} ${dueNow && u.srs !== 'done' ? 'is-due' : ''}`;

      return `
        <div class="${outerCls}" data-uid="${esc(u.id)}">
          <div class="eb-card-top">
            <div class="eb-badges">
              <span class="badge badge-grammar">${esc(u.category || '其他')}</span>
              ${(!inSentence && u.unit) ? `<span class="badge badge-topic">${esc(u.unit)}</span>` : ''}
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
          ${(!inSentence && u.zh) ? `<div class="eb-zh-quote">${esc(u.zh)}</div>` : ''}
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

    const renderSentenceCard = g => {
      const isCollapsed = collapsedSentKeys.has(g.key);
      const sevLabel = SEV_META[g.maxSevKey]?.label || '中度';
      const deductTxt = g.totalDeduct > 0 ? `共 -${Number(g.totalDeduct).toFixed(g.totalDeduct % 1 ? 1 : 0)}分` : '';
      const unitTags = Array.from(g.units).slice(0, 2);

      // Consolidate unique user answers & matching snippets once per sentence
      const uaList = [];
      const seenUa = new Set();
      g.items.forEach(u => {
        const ua = resolveUserAnswer(u);
        if (ua && !seenUa.has(ua)) {
          seenUa.add(ua);
          uaList.push(ua);
        }
      });
      const allSnippets = g.items.map(u => String(u.snippet || '').trim()).filter(Boolean);
      const unmatchedSnippets = uaList.length
        ? Array.from(new Set(allSnippets.filter(snp => !uaList.some(ua => ua.toLowerCase().includes(snp.toLowerCase())))))
        : [];
      const logs = findAiLogsForSentence(g.qId, g.zh);
      const latestLog = logs[0] || null;
      const sentTypos = findTyposForSentence(g.qId, g.zh);

      let ctxBlock = '';
      if (uaList.length || latestLog) {
        const uaHtml = uaList.slice(0, 2).map((ua, idx) => `
          <div class="eb-ctx-sentence">${uaList.length > 1 ? `<span class="faint" style="font-family:var(--font-sans); font-size:0.71rem; margin-right:4px;">作答 ${idx + 1}：</span>` : ''}${highlightMultipleSnippetsHtml(ua, allSnippets)}</div>`).join('');
        const unmatchedHtml = unmatchedSnippets.length
          ? `<div class="eb-ctx-tip">未直接對上原句之錯處：${unmatchedSnippets.map(s => `<s>${esc(s)}</s>`).join('、')}</div>`
          : '';
        const logHtml = latestLog ? `
          <div class="eb-sent-log-row">
            <div><strong>AI 批改參考</strong>${Number.isFinite(Number(latestLog.score)) ? ` · 得分 <strong>${Number(latestLog.score).toFixed(1)}</strong> / ${Number(latestLog.maxScore) || 4}` : ''}</div>
            ${latestLog.corrected ? `<div class="eb-sent-log-en"><span class="faint" style="font-family:var(--font-sans);">修正：</span>${esc(latestLog.corrected)}</div>` : ''}
            ${latestLog.polished ? `<div class="eb-sent-log-en"><span class="faint" style="font-family:var(--font-sans);">佳句：</span>${esc(latestLog.polished)}</div>` : ''}
          </div>` : '';
        ctxBlock = `
          <details class="eb-ctx-details eb-sent-ctx">
            <summary>查看本句作答原句${allSnippets.length ? '（已標記錯處）' : ''}${latestLog ? '與 AI 參考句' : ''}</summary>
            <div class="eb-ctx-body">${uaHtml}${unmatchedHtml}${logHtml}</div>
          </details>`;
      }

      const typoStrip = sentTypos.length ? `
        <div class="eb-sent-typos">
          <span class="eb-sent-typos-label">同句拼字地雷：</span>
          ${sentTypos.map(t => {
            const topWrong = Object.entries(t.wrongForms || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
            return `<button type="button" class="eb-sent-typo-chip ${t.status === 'cleared' ? 'is-cleared' : ''}" data-open-typo="${esc(t.key)}" title="點擊查看或編輯拼字紀錄">${topWrong ? `<s>${esc(topWrong)}</s> → ` : ''}${esc(t.correct)} <span class="eb-wf-cnt">${t.status === 'cleared' ? '已解除' : `×${t.totalMistakes}`}</span></button>`;
          }).join('')}
        </div>` : '';

      return `
        <div class="eb-sent-card sev-${esc(g.maxSevKey)} ${g.allDone ? 'srs-mastered' : ''} ${g.dueCount > 0 && !g.allDone ? 'is-due' : ''} ${isCollapsed ? 'is-collapsed' : ''}" data-sent-key="${esc(g.key)}">
          <div class="eb-sent-head" data-sent-head="${esc(g.key)}">
            <div class="eb-sent-head-main">
              <div class="eb-sent-zh">${esc(g.zh || '（未填中文原句）')}</div>
              <div class="eb-sent-meta">
                ${unitTags.map(un => `<span class="badge badge-topic">${esc(un)}</span>`).join('')}
                <span class="badge badge-grammar">${g.items.length} 個錯點</span>
                <span class="eb-badge-sev ${esc(g.maxSevKey)}">${sevLabel}</span>
                ${deductTxt ? `<span class="eb-badge-deduct">${esc(deductTxt)}</span>` : ''}
                ${g.allDone ? '<span class="eb-badge-due due-later">本句已精通</span>' : (g.dueCount > 0 ? `<span class="eb-badge-due due-now">到期 ${g.dueCount}</span>` : '')}
              </div>
            </div>
            <button type="button" class="eb-sent-toggle" data-sent-toggle="${esc(g.key)}" aria-expanded="${isCollapsed ? 'false' : 'true'}">${isCollapsed ? `展開 (${g.items.length})` : '收合'}</button>
          </div>
          ${ctxBlock}
          <div class="eb-sent-subs">
            ${g.items.map(u => renderUsageItem(u, { inSentence: true })).join('')}
          </div>
          ${typoStrip}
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

    if (grp === 'sentence') {
      container.innerHTML = sentenceGroups.map(renderSentenceCard).join('');
    } else if (grp === 'none') {
      container.innerHTML = list.map(u => renderUsageItem(u, { inSentence: false })).join('');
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
          <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:10px;">${arr.map(u => renderUsageItem(u, { inSentence: false })).join('')}</div>
        </details>`).join('');
    }

    // Bind sentence card collapse/expand & inline typo chip interactions
    const toggleSentenceCard = key => {
      if (collapsedSentKeys.has(key)) collapsedSentKeys.delete(key);
      else collapsedSentKeys.add(key);
      const card = Array.from(container.querySelectorAll('.eb-sent-card')).find(el => el.dataset.sentKey === key);
      if (card) {
        const collapsed = collapsedSentKeys.has(key);
        card.classList.toggle('is-collapsed', collapsed);
        const btn = card.querySelector('.eb-sent-toggle');
        if (btn) {
          const subCnt = card.querySelectorAll('.eb-sent-sub').length;
          btn.textContent = collapsed ? `展開 (${subCnt})` : '收合';
          btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }
        if (!collapsed) {
          card.querySelectorAll('.note-textarea').forEach(autoResizeTextarea);
        }
      }
      const metaTog = document.getElementById('btn-eb-toggle-sents');
      if (metaTog && grp === 'sentence') {
        const nowAll = sentenceGroups.length > 0 && sentenceGroups.every(g => collapsedSentKeys.has(g.key));
        metaTog.textContent = nowAll ? '全部展開' : '全部收合';
      }
    };
    container.querySelectorAll('[data-sent-head]').forEach(head => {
      head.addEventListener('click', ev => {
        if (ev.target.closest('button, a, details')) return;
        toggleSentenceCard(head.dataset.sentHead);
      });
    });
    container.querySelectorAll('[data-sent-toggle]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        toggleSentenceCard(btn.dataset.sentToggle);
      });
    });
    container.querySelectorAll('[data-open-typo]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        openTypoModal(btn.dataset.openTypo);
      });
    });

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
     AI Analysis Export (匯出錯題給 AI 分析 — MVP)
     ------------------------------------------------------------------- */
  const AI_GOALS = [
    {
      id: 'diagnose',
      title: '弱點總診斷（推薦）',
      desc: '找出跨題目重複失分的前 3–5 個根因，排補強優先序'
    },
    {
      id: 'notes',
      title: '頑固錯題講義與口訣',
      desc: '整理對照表、易混文法辨析，順便幫空白備註補提醒'
    },
    {
      id: 'new_questions',
      title: '弱點自動出新題（接題庫）',
      desc: '依弱點產生 6–8 題新句，輸出相容題庫 JSON 可直接匯入'
    },
    {
      id: 'typos',
      title: '拼字地雷錯因歸類',
      desc: '區分母音混淆、漏雙寫、字尾詞性混亂或發音誤導'
    },
    {
      id: 'plan',
      title: '進步軌跡與衝刺計畫',
      desc: '搭配 AI 分數變化與重複錯題，排出未來 7 天複習順序'
    },
    {
      id: 'raw',
      title: '純資料（不附指令）',
      desc: '只輸出預統計摘要與結構化錯題內容，方便自訂提問'
    }
  ];

  function buildAiPromptText(goalId, extraText, bridge) {
    const extra = String(extraText || '').trim();
    const extraLine = extra ? `\n\n【補充條件】\n${extra}` : '';
    const convertPrompt = String(bridge?.aiConvertPrompt || '').trim();

    if (goalId === 'raw') {
      return extra ? `【補充條件】\n${extra}` : '';
    }
    if (goalId === 'diagnose') {
      return `你是一位專精台灣高中學測英文「中譯英」的閱卷與家教老師。
以下是我從「學測翻譯練功坊」匯出的錯題分析包（上方已由系統預先計算精確統計，請直接引用該統計，勿自行臆測或重算錯誤數字）。

請協助完成以下分析：
1. **核心失分根因（Top 3–5）**：不要只重複表面類別標籤，請跨題目歸納我真正的底層問題（例如中文直譯、動詞及物性混淆、詞性與句型連動崩壞等），並附上對應的錯題代號（如 [U1]、[U3]）作為證據。
2. **連鎖錯誤觀察**：檢查同一個句子裡是否出現「一個錯點拖垮整句」或拼字＋文法同時失分的情況。
3. **考前最划算的補強順序**：依「扣分嚴重度 × 重複出現頻率」排出前 3 個最該先修的重點，每個重點給出 1 個具體修正步驟。
4. **3 個立即能用的自檢口訣**：寫給我在考場動筆後檢查 30 秒用。${extraLine}`;
    }
    if (goalId === 'notes') {
      return `你是一位擅長整理考前筆記的高中英文老師。
請依據以下錯題資料，優先針對「高危」、「重複錯 ≥ 2 次」或「還不熟」的項目，幫我產出考前能快速掃讀的複習講義：
1. **高頻錯題對照表**：欄位包含「錯題代號｜觀念類別｜我的錯誤寫法｜正確／推薦寫法｜一句話判斷口訣」。
2. **易混文法／搭配詞辨析**：挑選 2–4 組資料中反覆卡住的觀念，做精簡例句對比。
3. **空白備註補寫建議**：凡是資料裡沒有備註（或備註過短）的項目，請依代號（例如 \`U1:\`）補上一句 15–30 字的記憶提醒，方便我貼回錯題本。${extraLine}`;
    }
    if (goalId === 'new_questions') {
      const fmtBlock = convertPrompt
        ? `\n\n請嚴格遵守以下 JSON 匯入格式（**只輸出合法 JSON 陣列**，勿在 JSON 前後加多餘說明或解釋；若要附弱點選題說明，請寫在每題的 "explanation" 欄位內）：\n${convertPrompt}`
        : `\n\n請只輸出合法的 JSON 陣列，每題包含 zh、answer、altAnswers、keywords、hintPattern、pitfalls、tags、explanation 欄位。`;
      return `請根據以下錯題分析包中的「高頻用法弱點」與「常錯拼字」，為我設計 **6～8 題全新的台灣學測風格中譯英練習題**（題意貼近日常生活、校園、科技或環保議題，並故意把我的弱點與常錯單字埋入考點中，但不直接抄原本的句子）。
每題的 "tags" 建議加上對應的弱點類別（例如「介系詞」、「時態」或「弱點特訓」），並在 "pitfalls" 裡放入我資料中曾犯的錯誤片段提醒。${extraLine}${fmtBlock}`;
    }
    if (goalId === 'typos') {
      return `請針對以下資料中的「拼字地雷」（包含正確拼法、誤拼紀錄與錯誤次數），幫我做系統化診斷與記憶打包：
1. **錯因分類**：把這些拼字錯誤歸類（例如：母音拼寫混淆、漏雙寫／多雙寫子音、字尾詞性變化混淆、發音誤導 silent letters、形近字混淆等），並統計各類集中了哪些字。
2. **對比提醒與記憶鉤子**：針對誤拼次數最高的字，標出「錯在哪幾個字母」並給一個簡短好記的拆字或聯想口訣。
3. **30 秒考前聽寫／默寫清單**：依危險程度排序整理出一份方便我反覆遮擋自測的清單，附上詞性與核心中文詞義。${extraLine}`;
    }
    if (goalId === 'plan') {
      return `請根據以下錯題分析包與 AI 批改分數紀錄（若有），幫我評估進步軌跡並排出一份務實的 7 天複習衝刺計畫：
1. **現況與進步診斷**：對照近期與較早的錯誤及分數變化，指出哪些盲點已改善、哪些仍在重複失分（請直接引用系統預統計數字）。
2. **7 天補強課表（每天 15–20 分鐘）**：把最關鍵的觀念與拼字地雷分配到 Day 1～Day 7，明確標出當天要複習哪些錯題代號（如 [U1]、[U2]）與建議練習方式。
3. **驗收指標**：告訴我在第 7 天結束時，用什麼具體標準確認弱點已經真正過關。${extraLine}`;
    }
    return extraLine.trim();
  }

  function gatherAiExportPayload(opts) {
    const bridge = B();
    const state = bridge.getState();
    const now = Date.now();
    const allUsages = (state.usages || []).map(normalizeUsageItem);

    // 1. Scope selection for usages
    let baseList = [];
    if (opts.scope === 'filtered') {
      baseList = getFilteredUsages();
    } else if (opts.scope === 'due') {
      baseList = allUsages.filter(u => isUsageDue(u, now));
    } else if (opts.scope === 'focus') {
      baseList = allUsages.filter(u => u.srs === 'hard' || u.severity === 'high');
    } else if (opts.scope === 'recent7') {
      const cut = now - 7 * DAY_MS;
      baseList = allUsages.filter(u => (u.updatedAt || 0) >= cut || (u.lastReviewedAt || 0) >= cut);
    } else if (opts.scope === 'since_last' && state.lastAnalyzedAt) {
      baseList = allUsages.filter(u => (u.updatedAt || 0) >= state.lastAnalyzedAt);
    } else {
      baseList = allUsages.slice();
    }

    if (opts.excludeDone) {
      baseList = baseList.filter(u => u.srs !== 'done' && (Number(u.deduct) || 0) > 0);
    }

    // Rank by priority (highest value errors first)
    baseList.sort((a, b) => {
      const sr = (SEV_META[a.severity]?.rank ?? 2) - (SEV_META[b.severity]?.rank ?? 2);
      if (sr !== 0) return sr;
      if ((Number(b.deduct) || 0) !== (Number(a.deduct) || 0)) return (Number(b.deduct) || 0) - (Number(a.deduct) || 0);
      if ((Number(b.count) || 1) !== (Number(a.count) || 1)) return (Number(b.count) || 1) - (Number(a.count) || 1);
      const ad = isUsageDue(a, now) ? 0 : 1;
      const bd = isUsageDue(b, now) ? 0 : 1;
      if (ad !== bd) return ad - bd;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    const truncatedByTop30 = !!(opts.top30 && baseList.length > 30);
    const usages = opts.top30 ? baseList.slice(0, 30) : baseList;

    // Assign short human/AI-friendly codes U1, U2...
    const codeMap = new Map();
    usages.forEach((u, idx) => codeMap.set(u.id, `U${idx + 1}`));

    // Group usages by sentence
    const sentMap = new Map();
    usages.forEach(u => {
      const key = getUsageGroupKey(u);
      if (!sentMap.has(key)) {
        sentMap.set(key, {
          key,
          zh: String(u.zh || '').trim(),
          qId: u.qId || null,
          units: new Set(),
          items: []
        });
      }
      const g = sentMap.get(key);
      if (!g.qId && u.qId) g.qId = u.qId;
      if (u.unit) g.units.add(u.unit);
      g.items.push(u);
    });

    // 2. Typos selection
    const allTypos = Object.entries(state.typos || {})
      .map(([key, t]) => ({ key, ...normalizeTypoItem(t) }))
      .sort((a, b) => (b.totalMistakes - a.totalMistakes) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    let typos = [];
    if (opts.includeTypos) {
      typos = opts.excludeDone
        ? allTypos.filter(t => t.status !== 'cleared')
        : allTypos;
      if (opts.scope === 'recent7') {
        const cut = now - 7 * DAY_MS;
        typos = typos.filter(t => (t.updatedAt || 0) >= cut);
      } else if (opts.scope === 'since_last' && state.lastAnalyzedAt) {
        typos = typos.filter(t => (t.updatedAt || 0) >= state.lastAnalyzedAt);
      }
      if (opts.top30 && typos.length > 30) typos = typos.slice(0, 30);
    }

    // 3. AI Logs summary
    const rawLogs = Array.isArray(state.aiLogs) ? state.aiLogs : [];
    const logs = opts.includeAiLogs
      ? rawLogs
          .filter(l => l && Number.isFinite(Number(l.score)))
          .slice()
          .sort((a, b) => (Number(b.importedAt) || 0) - (Number(a.importedAt) || 0))
      : [];

    // 4. Deterministic pre-computed statistics
    const totalMistakes = usages.reduce((s, u) => s + (Number(u.count) || 1), 0);
    const totalDeduct = Number(usages.reduce((s, u) => s + (Number(u.deduct) || 0), 0).toFixed(1));
    const avgDeduct = usages.length ? Number((totalDeduct / usages.length).toFixed(2)) : 0;
    const highCount = usages.filter(u => u.severity === 'high').length;
    const hardCount = usages.filter(u => u.srs === 'hard').length;
    const dueCount = usages.filter(u => isUsageDue(u, now)).length;
    const repeatCount = usages.filter(u => (Number(u.count) || 1) >= 2).length;
    const repeatPct = usages.length ? Math.round((repeatCount / usages.length) * 100) : 0;

    const catAgg = {};
    usages.forEach(u => {
      const cat = u.category || '其他';
      if (!catAgg[cat]) catAgg[cat] = { category: cat, items: 0, mistakes: 0, deduct: 0 };
      catAgg[cat].items += 1;
      catAgg[cat].mistakes += (Number(u.count) || 1);
      catAgg[cat].deduct = Number((catAgg[cat].deduct + (Number(u.deduct) || 0)).toFixed(1));
    });
    const catDenominator = totalMistakes || 1;
    const categoryStats = Object.values(catAgg)
      .sort((a, b) => (b.mistakes - a.mistakes) || (b.deduct - a.deduct))
      .map(c => ({
        ...c,
        pct: Math.round((c.mistakes / catDenominator) * 100)
      }));

    const typoSummary = {
      includedCount: typos.length,
      dangerCount: typos.filter(t => t.status !== 'cleared').length,
      clearedCount: typos.filter(t => t.status === 'cleared').length,
      top10: typos.slice(0, 10).map(t => {
        const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
        const wfs = Object.entries(t.wrongForms || {})
          .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
          .slice(0, 5)
          .map(([form, cnt]) => ({ form, count: Number(cnt) || 1 }));
        return {
          correct: t.correct,
          meaning: meta.meaning || '',
          pos: meta.pos || '',
          status: t.status === 'cleared' ? '已解除' : '危險區',
          totalMistakes: t.totalMistakes,
          wrongForms: wfs
        };
      })
    };

    let aiLogsSummary = null;
    if (logs.length) {
      const scores = logs.map(l => Number(l.score));
      const maxScale = Number(logs[0].maxScore) || 4;
      const avgScore = Number((scores.reduce((s, x) => s + x, 0) / scores.length).toFixed(2));
      const minScore = Number(Math.min(...scores).toFixed(1));
      const weekAgo = now - 7 * DAY_MS;
      const recent7Count = logs.filter(l => (Number(l.importedAt) || 0) >= weekAgo).length;
      let trendText = '樣本不足 4 筆，暫不比較前後期趨勢';
      if (logs.length >= 4) {
        const mid = Math.floor(logs.length / 2);
        const newerAvg = logs.slice(0, mid).reduce((s, l) => s + Number(l.score), 0) / mid;
        const olderAvg = logs.slice(mid).reduce((s, l) => s + Number(l.score), 0) / (logs.length - mid);
        const diff = Number((newerAvg - olderAvg).toFixed(2));
        const sign = diff > 0 ? '+' : '';
        trendText = `較早平均 ${olderAvg.toFixed(2)} → 較近平均 ${newerAvg.toFixed(2)}（${sign}${diff} 分）`;
      }
      // Pick up to 6 informative highlights (3 recent + 3 lowest score, deduplicated)
      const picked = [];
      const seenIdx = new Set();
      logs.slice(0, 3).forEach(l => {
        if (!seenIdx.has(l)) { seenIdx.add(l); picked.push(l); }
      });
      logs.slice().sort((a, b) => Number(a.score) - Number(b.score)).slice(0, 3).forEach(l => {
        if (!seenIdx.has(l)) { seenIdx.add(l); picked.push(l); }
      });
      aiLogsSummary = {
        totalLogs: logs.length,
        maxScale,
        avgScore,
        minScore,
        recent7Count,
        trendText,
        highlights: picked.map(l => ({
          date: l.importedAt ? formatShortDate(l.importedAt) : '—',
          score: `${Number(l.score).toFixed(1)}/${Number(l.maxScore) || 4}`,
          zh: String(l.zh || '').slice(0, 80),
          summary: String(l.summary || '').trim()
        }))
      };
    }

    // Build structured sentences list (stripped of internal noise)
    const sentences = [];
    const usedTypoKeys = new Set();
    let sIdx = 0;
    sentMap.forEach(g => {
      sIdx += 1;
      const ua = g.items.map(resolveUserAnswer).find(Boolean) || '';
      const matchedLogs = opts.includeAiLogs ? findAiLogsForSentence(g.qId, g.zh) : [];
      const topLog = matchedLogs[0] || null;
      const sentTypos = opts.includeTypos ? findTyposForSentence(g.qId, g.zh).filter(t => (!opts.excludeDone || t.status !== 'cleared')) : [];
      sentTypos.forEach(t => usedTypoKeys.add(t.key));

      sentences.push({
        index: sIdx,
        zh: g.zh || '（未填中文原句）',
        unit: Array.from(g.units).join('、'),
        userAnswer: ua,
        aiRef: topLog ? {
          score: Number.isFinite(Number(topLog.score)) ? `${Number(topLog.score).toFixed(1)}/${Number(topLog.maxScore) || 4}` : '',
          corrected: String(topLog.corrected || '').trim(),
          polished: String(topLog.polished || '').trim(),
          summary: String(topLog.summary || '').trim()
        } : null,
        usages: g.items.map(u => {
          const item = {
            code: codeMap.get(u.id),
            category: u.category || '其他',
            severity: SEV_META[u.severity]?.label || '中度',
            deduct: Number(u.deduct) || 0,
            count: Number(u.count) || 1,
            mastery: SRS_LABEL[u.srs] || '還不熟',
            wrong: String(u.snippet || '').trim(),
            correct: String(u.correction || '').trim()
          };
          if (opts.includeNotes && String(u.note || '').trim()) {
            item.note = String(u.note).trim();
          }
          return item;
        }),
        typos: sentTypos.map(t => ({
          correct: t.correct,
          totalMistakes: t.totalMistakes,
          wrongForms: Object.entries(t.wrongForms || {})
            .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
            .map(([form, cnt]) => `${form} ×${Number(cnt) || 1}`)
        }))
      });
    });

    const standaloneTypos = typos
      .filter(t => opts.goal === 'typos' || !usedTypoKeys.has(t.key))
      .map(t => {
        const meta = bridge.resolveTypoMeta ? bridge.resolveTypoMeta(t) : { meaning: t.meaning || '', pos: t.pos || '' };
        return {
          correct: t.correct,
          meaning: meta.meaning || '',
          pos: meta.pos || '',
          status: t.status === 'cleared' ? '已解除' : '危險區',
          totalMistakes: t.totalMistakes,
          wrongForms: Object.entries(t.wrongForms || {})
            .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
            .map(([form, cnt]) => `${form} ×${Number(cnt) || 1}`),
          note: opts.includeNotes && t.note ? String(t.note).trim() : '',
          context: t.context ? String(t.context).trim() : ''
        };
      });

    const promptText = buildAiPromptText(opts.goal, opts.extra, bridge);
    const scopeLabelMap = {
      filtered: '目前篩選結果',
      due: '今日到期複習',
      focus: '還不熟＋高危',
      recent7: '近 7 天新增或再錯',
      since_last: '上次分析後新增或再錯',
      all: '全部錯題'
    };

    const stats = {
      exportedDate: bridge.todayKey(),
      scope: scopeLabelMap[opts.scope] || opts.scope,
      excludeMasteredAndZero: !!opts.excludeDone,
      truncatedToTop30: truncatedByTop30,
      usageItemCount: usages.length,
      sentenceCount: sentences.length,
      totalMistakeCount: totalMistakes,
      totalDeductPoints: totalDeduct,
      avgDeductPoints: avgDeduct,
      highSeverityCount: highCount,
      hardMasteryCount: hardCount,
      dueCount,
      repeatErrorCount: repeatCount,
      repeatErrorPct: repeatPct,
      categoryStats,
      typoSummary,
      aiLogsSummary
    };

    // Build readable Markdown package
    const md = [];
    if (promptText) {
      md.push(promptText, '', '---', '');
    }
    md.push(`# 學測翻譯練功坊 · 錯題分析包 (${stats.exportedDate})`);
    md.push('');
    md.push(`## 一、系統預統計摘要（由前端精確計算）`);
    md.push(`- **匯出範圍**：${stats.scope}${opts.excludeDone ? '（已排除「已精通」與 0 分提醒）' : ''}${truncatedByTop30 ? '（已截取高頻／高扣分 Top 30）' : ''}`);
    md.push(`- **用法錯題**：${stats.usageItemCount} 筆（分布於 ${stats.sentenceCount} 句），累計錯次 **${stats.totalMistakeCount}** 次`);
    md.push(`- **預估扣分**：總計 **-${stats.totalDeductPoints}** 分（平均每筆 **-${stats.avgDeductPoints}** 分）`);
    md.push(`- **風險指標**：高危 ${stats.highSeverityCount} 筆｜還不熟 ${stats.hardMasteryCount} 筆｜今日到期 ${stats.dueCount} 筆｜重複錯誤 (×2+) ${stats.repeatErrorCount} 筆（${stats.repeatErrorPct}%）`);
    if (opts.includeTypos) {
      md.push(`- **拼字地雷**：本次收錄 ${typoSummary.includedCount} 字（危險區 ${typoSummary.dangerCount} / 已解除 ${typoSummary.clearedCount}）`);
    }
    if (aiLogsSummary) {
      md.push(`- **AI 批改紀錄**：共 ${aiLogsSummary.totalLogs} 題次｜平均 **${aiLogsSummary.avgScore}/${aiLogsSummary.maxScale}**｜最低 ${aiLogsSummary.minScore}｜近 7 天批改 ${aiLogsSummary.recent7Count} 題次`);
      md.push(`- **分數趨勢**：${aiLogsSummary.trendText}`);
    }
    md.push('');

    if (categoryStats.length) {
      md.push('### 錯誤類別分佈');
      md.push('| 類別 | 筆數 | 累計錯次 | 佔比 | 預估扣分 |');
      md.push('| :--- | ---: | ---: | ---: | ---: |');
      categoryStats.forEach(c => {
        md.push(`| ${c.category} | ${c.items} | ${c.mistakes} | ${c.pct}% | -${c.deduct} |`);
      });
      md.push('');
    }

    if (opts.includeTypos && typoSummary.top10.length) {
      md.push('### 拼字地雷 Top 10');
      typoSummary.top10.forEach((t, i) => {
        const metaTxt = [t.pos, t.meaning].filter(Boolean).join(' ');
        const wfTxt = t.wrongForms.map(w => `${w.form} ×${w.count}`).join(', ');
        md.push(`${i + 1}. **${t.correct}**${metaTxt ? `（${metaTxt}）` : ''}｜${t.status}｜總誤拼 ${t.totalMistakes} 次${wfTxt ? `｜誤拼紀錄：${wfTxt}` : ''}`);
      });
      md.push('');
    }

    if (sentences.length && opts.goal !== 'typos') {
      md.push('## 二、錯題明細（依句子脈絡分組）');
      md.push('');
      sentences.forEach(s => {
        md.push(`### 句子 ${s.index}${s.unit ? `｜${s.unit}` : ''}`);
        md.push(`- **中文原句**：${s.zh}`);
        if (s.userAnswer) md.push(`- **學生作答**：${s.userAnswer}`);
        if (s.aiRef) {
          if (s.aiRef.score) md.push(`- **AI 分數**：${s.aiRef.score}${s.aiRef.summary ? ` — ${s.aiRef.summary}` : ''}`);
          if (s.aiRef.corrected) md.push(`- **修正版**：${s.aiRef.corrected}`);
          if (s.aiRef.polished) md.push(`- **進階佳句**：${s.aiRef.polished}`);
        }
        md.push('- **用法錯點**：');
        s.usages.forEach(u => {
          const dedStr = u.deduct > 0 ? `-${u.deduct}分` : '不扣分';
          const wrongPart = u.wrong ? `誤「${u.wrong}」→ ` : '（漏字／增補）→ ';
          const notePart = u.note ? `｜備註：${u.note}` : '';
          md.push(`  - **[${u.code}] [${u.category}]**（${u.severity} · ${dedStr} · ×${u.count} · ${u.mastery}）${wrongPart}正「${u.correct}」${notePart}`);
        });
        if (s.typos.length) {
          md.push(`- **同句拼字地雷**：${s.typos.map(t => `${t.correct}（誤：${t.wrongForms.join(', ') || '—'}）`).join('；')}`);
        }
        md.push('');
      });
    }

    if (opts.includeTypos && standaloneTypos.length) {
      md.push(opts.goal === 'typos' ? '## 二、完整拼字地雷清單' : '## 三、其他拼字地雷（未對應上方句子）');
      md.push('');
      standaloneTypos.forEach((t, i) => {
        const metaTxt = [t.pos, t.meaning].filter(Boolean).join(' ');
        const wfTxt = t.wrongForms.join(', ');
        const extras = [
          t.note ? `備註：${t.note}` : '',
          t.context ? `原句：${t.context}` : ''
        ].filter(Boolean).join('｜');
        md.push(`${i + 1}. **${t.correct}**${metaTxt ? `（${metaTxt}）` : ''}｜${t.status}｜誤拼 ${t.totalMistakes} 次${wfTxt ? `｜錯寫：${wfTxt}` : ''}${extras ? `｜${extras}` : ''}`);
      });
      md.push('');
    }

    if (aiLogsSummary && aiLogsSummary.highlights.length && opts.goal !== 'typos') {
      md.push('## 附錄：代表性 AI 批改總評（最近與最低分）');
      md.push('');
      aiLogsSummary.highlights.forEach(h => {
        md.push(`- [${h.date}] **${h.score}**｜${h.zh}${h.summary ? ` — ${h.summary}` : ''}`);
      });
      md.push('');
    }

    const markdown = md.join('\n').trim();
    const jsonObj = {
      meta: {
        app: '學測翻譯練功坊',
        goal: opts.goal,
        exportedDate: stats.exportedDate,
        scope: stats.scope
      },
      prompt: promptText || undefined,
      stats,
      sentences: opts.goal === 'typos' ? [] : sentences,
      typos: opts.includeTypos ? standaloneTypos : []
    };

    const hasContent = usages.length > 0 || typos.length > 0 || logs.length > 0;
    return {
      markdown,
      jsonString: JSON.stringify(jsonObj, null, 2),
      stats,
      typosCount: typos.length,
      logsCount: logs.length,
      charCount: markdown.length,
      estTokens: Math.ceil(markdown.length / 1.8),
      hasContent
    };
  }

  function openAiExportModal(presetGoal = null) {
    ensureEnhancedDOM();
    const bridge = B();
    if (!bridge) return;
    const state = bridge.getState();

    // Auto-select sensible defaults on open
    if (presetGoal && AI_GOALS.some(g => g.id === presetGoal)) {
      aiExportOpts.goal = presetGoal;
      if (presetGoal === 'typos') aiExportOpts.includeTypos = true;
    } else if (!state.usages.length && Object.keys(state.typos || {}).length) {
      aiExportOpts.goal = 'typos';
      aiExportOpts.includeTypos = true;
    }
    if (aiExportOpts.scope === 'since_last' && !state.lastAnalyzedAt) {
      aiExportOpts.scope = 'filtered';
    }

    const hasLast = !!state.lastAnalyzedAt;
    const filteredCount = getFilteredUsages().length;
    const dueCnt = state.usages.filter(u => isUsageDue(normalizeUsageItem(u))).length;
    const focusCnt = state.usages.filter(u => {
      const n = normalizeUsageItem(u);
      return n.srs === 'hard' || n.severity === 'high';
    }).length;
    const weekAgo = Date.now() - 7 * DAY_MS;
    const r7Cnt = state.usages.filter(u => (u.updatedAt || 0) >= weekAgo).length;
    const sinceCnt = hasLast ? state.usages.filter(u => (u.updatedAt || 0) >= state.lastAnalyzedAt).length : 0;

    const bodyHtml = `
      <div class="eb-ai-modal">
        <div class="eb-ai-section">
          <div class="eb-ai-step-title">
            <span><i class="eb-ai-step-num">1</i>選擇錯題範圍與附加內容</span>
          </div>
          <select class="select" id="eb-ai-scope">
            <option value="filtered" ${aiExportOpts.scope === 'filtered' ? 'selected' : ''}>目前篩選結果（${filteredCount} 筆）</option>
            <option value="due" ${aiExportOpts.scope === 'due' ? 'selected' : ''}>今日到期複習（${dueCnt} 筆）</option>
            <option value="focus" ${aiExportOpts.scope === 'focus' ? 'selected' : ''}>還不熟＋高危（${focusCnt} 筆）</option>
            <option value="recent7" ${aiExportOpts.scope === 'recent7' ? 'selected' : ''}>近 7 天新增或再錯（${r7Cnt} 筆）</option>
            ${hasLast ? `<option value="since_last" ${aiExportOpts.scope === 'since_last' ? 'selected' : ''}>上次分析後新增或再錯（${sinceCnt} 筆）</option>` : ''}
            <option value="all" ${aiExportOpts.scope === 'all' ? 'selected' : ''}>全部錯題（${state.usages.length} 筆）</option>
          </select>
          <div class="eb-ai-check-grid">
            <label class="eb-ai-check"><input type="checkbox" id="eb-ai-excl-done" ${aiExportOpts.excludeDone ? 'checked' : ''} /><span>排除「已精通」與 0 分提醒</span></label>
            <label class="eb-ai-check"><input type="checkbox" id="eb-ai-inc-typos" ${aiExportOpts.includeTypos ? 'checked' : ''} /><span>包含拼字地雷與誤拼紀錄</span></label>
            <label class="eb-ai-check"><input type="checkbox" id="eb-ai-inc-logs" ${aiExportOpts.includeAiLogs ? 'checked' : ''} /><span>包含 AI 批改分數與總評</span></label>
            <label class="eb-ai-check"><input type="checkbox" id="eb-ai-inc-notes" ${aiExportOpts.includeNotes ? 'checked' : ''} /><span>包含我的個人備註</span></label>
            <label class="eb-ai-check"><input type="checkbox" id="eb-ai-top30" ${aiExportOpts.top30 ? 'checked' : ''} /><span>僅取高頻／高扣分 Top 30</span></label>
            <label class="eb-ai-check"><input type="checkbox" id="eb-ai-mark-last" ${aiExportOpts.markAnalyzed ? 'checked' : ''} /><span>匯出後更新「上次分析時間」</span></label>
          </div>
        </div>

        <div class="eb-ai-section">
          <div class="eb-ai-step-title">
            <span><i class="eb-ai-step-num">2</i>選擇分析目標（自動套用指令）</span>
          </div>
          <div class="eb-ai-goal-grid" id="eb-ai-goal-grid">
            ${AI_GOALS.map(g => `
              <button type="button" class="eb-ai-goal-card ${aiExportOpts.goal === g.id ? 'active' : ''}" data-ai-goal="${esc(g.id)}">
                <span class="eb-ai-goal-title">${esc(g.title)}</span>
                <span class="eb-ai-goal-desc">${esc(g.desc)}</span>
              </button>`).join('')}
          </div>
          <input class="input" id="eb-ai-extra" value="${esc(aiExportOpts.extra || '')}" placeholder="補充條件（選填）：例如「距學測剩 3 週、目標 14 級分、請簡短條列」" style="font-size:0.82rem; padding:7px 10px;" />
        </div>

        <div class="eb-ai-section">
          <div class="eb-ai-step-title">
            <span><i class="eb-ai-step-num">3</i>預估份量與匯出</span>
            <span class="eb-ai-last-note" id="eb-ai-last-note">${hasLast ? `上次分析：${formatDateTime(state.lastAnalyzedAt)}` : '尚未記錄過分析匯出'}</span>
          </div>
          <div class="eb-ai-estimate" id="eb-ai-estimate"></div>
          <details class="eb-ai-preview">
            <summary>展開預覽即將匯出的內容</summary>
            <div class="eb-ai-preview-body">
              <textarea id="eb-ai-preview-ta" readonly></textarea>
            </div>
          </details>
          <button type="button" class="btn btn-primary" id="btn-eb-ai-copy" style="width:100%;">一鍵複製 Prompt＋分析資料</button>
          <div class="eb-ai-out-row">
            <button type="button" class="btn btn-soft" id="btn-eb-ai-dl-md">下載分析包 (.md)</button>
            <button type="button" class="btn" id="btn-eb-ai-dl-json">下載精簡資料 (.json)</button>
          </div>
        </div>
      </div>`;

    bridge.openModal('匯出錯題給 AI 分析', bodyHtml, () => {
      let currentPayload = null;

      const refreshPreview = () => {
        currentPayload = gatherAiExportPayload(aiExportOpts);
        const estEl = document.getElementById('eb-ai-estimate');
        const prevTa = document.getElementById('eb-ai-preview-ta');
        const copyBtn = document.getElementById('btn-eb-ai-copy');
        const mdBtn = document.getElementById('btn-eb-ai-dl-md');
        const jsonBtn = document.getElementById('btn-eb-ai-dl-json');
        if (!estEl) return;

        const { stats, typosCount, logsCount, charCount, estTokens, hasContent, markdown } = currentPayload;
        const disabled = !hasContent;
        if (copyBtn) copyBtn.disabled = disabled;
        if (mdBtn) mdBtn.disabled = disabled;
        if (jsonBtn) jsonBtn.disabled = disabled;
        if (prevTa) prevTa.value = markdown;

        estEl.classList.remove('is-warn', 'is-empty');
        if (!hasContent) {
          estEl.classList.add('is-empty');
          estEl.innerHTML = '目前條件沒有選到任何資料。請改選「全部錯題」，或取消勾選「排除已精通」。';
          return;
        }
        const parts = [];
        if (aiExportOpts.goal !== 'typos') {
          parts.push(`用法 <strong>${stats.usageItemCount}</strong> 筆（<strong>${stats.sentenceCount}</strong> 句）`);
        }
        if (aiExportOpts.includeTypos) parts.push(`拼字 <strong>${typosCount}</strong> 字`);
        if (aiExportOpts.includeAiLogs && logsCount) parts.push(`AI 紀錄 <strong>${logsCount}</strong> 題次`);

        let warnTip = '';
        if (charCount > 12000) {
          estEl.classList.add('is-warn');
          warnTip = '<br><span style="color:var(--amber); font-weight:700;">⚠ 內容偏長：直接貼進聊天框可能被截斷，建議勾選「Top 30」或改按「下載 .md」以附件上傳。</span>';
        }
        estEl.innerHTML = `已選：${parts.join('、') || '摘要'} · 約 <strong>${charCount.toLocaleString()}</strong> 字（估算 ~<strong>${estTokens.toLocaleString()}</strong> tokens）${warnTip}`;
      };

      const markExported = () => {
        if (aiExportOpts.markAnalyzed) {
          state.lastAnalyzedAt = Date.now();
          bridge.commitSave();
          const lastNote = document.getElementById('eb-ai-last-note');
          if (lastNote) lastNote.textContent = `上次分析：${formatDateTime(state.lastAnalyzedAt)}`;
        }
      };

      document.getElementById('eb-ai-scope')?.addEventListener('change', e => {
        aiExportOpts.scope = e.target.value;
        refreshPreview();
      });
      const bindChk = (id, key) => {
        document.getElementById(id)?.addEventListener('change', e => {
          aiExportOpts[key] = e.target.checked;
          refreshPreview();
        });
      };
      bindChk('eb-ai-excl-done', 'excludeDone');
      bindChk('eb-ai-inc-typos', 'includeTypos');
      bindChk('eb-ai-inc-logs', 'includeAiLogs');
      bindChk('eb-ai-inc-notes', 'includeNotes');
      bindChk('eb-ai-top30', 'top30');
      bindChk('eb-ai-mark-last', 'markAnalyzed');

      document.querySelectorAll('#eb-ai-goal-grid [data-ai-goal]').forEach(btn => {
        btn.addEventListener('click', () => {
          aiExportOpts.goal = btn.dataset.aiGoal;
          document.querySelectorAll('#eb-ai-goal-grid [data-ai-goal]').forEach(x => {
            x.classList.toggle('active', x === btn);
          });
          if (aiExportOpts.goal === 'typos') {
            aiExportOpts.includeTypos = true;
            const tc = document.getElementById('eb-ai-inc-typos');
            if (tc) tc.checked = true;
          }
          refreshPreview();
        });
      });

      document.getElementById('eb-ai-extra')?.addEventListener('input', e => {
        aiExportOpts.extra = e.target.value;
        refreshPreview();
      });

      document.getElementById('btn-eb-ai-copy')?.addEventListener('click', () => {
        if (!currentPayload?.hasContent) return;
        markExported();
        bridge.copyText(currentPayload.markdown, `已複製 AI 分析包（約 ${currentPayload.charCount.toLocaleString()} 字）`);
      });
      document.getElementById('btn-eb-ai-dl-md')?.addEventListener('click', () => {
        if (!currentPayload?.hasContent) return;
        markExported();
        bridge.downloadFile(currentPayload.markdown, `gsat-ai-analysis-${bridge.todayKey()}.md`, 'text/markdown;charset=utf-8');
        bridge.showToast('已下載 AI 分析包 (.md)');
      });
      document.getElementById('btn-eb-ai-dl-json')?.addEventListener('click', () => {
        if (!currentPayload?.hasContent) return;
        markExported();
        bridge.downloadFile(currentPayload.jsonString, `gsat-ai-analysis-${bridge.todayKey()}.json`, 'application/json;charset=utf-8');
        bridge.showToast('已下載 AI 精簡資料 (.json)');
      });

      refreshPreview();
    });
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

    const typoAiBtn = document.getElementById('btn-eb-typo-export-ai');
    if (typoAiBtn) typoAiBtn.addEventListener('click', () => openAiExportModal('typos'));

    window.addEventListener('resize', () => {
      if (activeTab === 'usage') autoResizeAllNotes();
    });
  }

  function init() {
    if (initialized) return;
    if (!ensureEnhancedDOM()) return;
    if (!B()) return;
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
    openAiExportModal,
    normalizeUsageItem,
    normalizeTypoItem
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
