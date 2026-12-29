/**
 * 言译 / VIBE X-RAY 前端工作台控制器
 * - 严格使用安全 DOM API（createElement / textContent / replaceChildren），严禁 HTML 拼接
 * - 自动检测本地 HTTP 服务，不可达或 file:// 协议下无缝降级到 window.VibeCompiler 离线编译
 * - 支持原位 X 光解剖画布、4 档体感旋钮、撤回项一键复活、内联机械冲突拍板、碎片连发与原生语音听写
 */
(function () {
  'use strict';

  const THEME_STORAGE_KEY = 'vibe_compiler_theme';
  const MAX_INPUT_CHARS_DEFAULT = 8000;
  const FEEL_CYCLE = ['default', 'subtle', 'strong', 'ignore'];

  const FEEL_OVERRIDE_LABEL = Object.freeze({
    default: '● 默认',
    subtle: '◐ 克制',
    strong: '◉ 拉满',
    ignore: '○ 忽略',
  });

  const MODE_SHORT_LABEL = Object.freeze({
    auto: '自动',
    game: '游戏',
    frontend: '前端',
    general: '通用',
    debug: '排障',
  });

  const AUTONOMY_META = Object.freeze({
    plan: { label: '先给方案', code: 'PLAN' },
    balanced: { label: '3行接球干', code: 'BALANCED' },
    ship: { label: '极速出切片', code: 'SHIP' },
  });

  const FORMAT_LABEL = Object.freeze({
    direct: '直接开干',
    antigrill: '反审讯',
    vibeMd: 'VIBE.md',
  });

  const DIM_SHORT_LABEL = Object.freeze({
    goal: '目标',
    anchors: '锚点',
    constraints: '约束',
    consistency: '一致',
    acceptance: '验收',
  });

  const state = {
    runtimeMode: 'offline', // 'http' | 'offline'
    meta: null,
    selectedMode: 'auto',
    activeTab: 'direct', // 'direct' | 'antigrill' | 'vibeMd'
    autonomy: 'balanced', // 'plan' | 'balanced' | 'ship'
    editingRaw: false,
    rawEditSnapshot: null,
    activeTapeId: null,
    resolutions: Object.create(null),
    restoredReversals: Object.create(null),
    feelOverrides: Object.create(null),
    compileSeq: 0,
    lastResult: null,
    toastTimer: null,
    recognition: null,
    isListening: false,
  };

  // DOM 引用
  const els = {
    runtimeBadge: document.getElementById('runtimeBadge'),
    runtimeText: document.getElementById('runtimeText'),
    themeToggle: document.getElementById('themeToggle'),
    modeSegmented: document.getElementById('modeSegmented'),
    topbarTapes: document.getElementById('topbarTapes'),
    xrayStats: document.getElementById('xrayStats'),
    editToggleBtn: document.getElementById('editToggleBtn'),
    charCounter: document.getElementById('charCounter'),
    xrayEmptyState: document.getElementById('xrayEmptyState'),
    emptyTapeGrid: document.getElementById('emptyTapeGrid'),
    xrayCanvas: document.getElementById('xrayCanvas'),
    rawEditorWrap: document.getElementById('rawEditorWrap'),
    rawInput: document.getElementById('rawInput'),
    rawCancelBtn: document.getElementById('rawCancelBtn'),
    rawCompileBtn: document.getElementById('rawCompileBtn'),
    conflictBench: document.getElementById('conflictBench'),
    conflictCountBadge: document.getElementById('conflictCountBadge'),
    conflictBenchList: document.getElementById('conflictBenchList'),
    burstInput: document.getElementById('burstInput'),
    voiceBtn: document.getElementById('voiceBtn'),
    voiceBtnText: document.getElementById('voiceBtnText'),
    burstSendBtn: document.getElementById('burstSendBtn'),
    clearBtn: document.getElementById('clearBtn'),
    goalsCount: document.getElementById('goalsCount'),
    trayGoals: document.getElementById('trayGoals'),
    knobsCount: document.getElementById('knobsCount'),
    trayKnobs: document.getElementById('trayKnobs'),
    boundariesCount: document.getElementById('boundariesCount'),
    trayBoundaries: document.getElementById('trayBoundaries'),
    autonomyStateLabel: document.getElementById('autonomyStateLabel'),
    autonomyButtons: Array.prototype.slice.call(document.querySelectorAll('#autonomySegmented .fader-key')),
    tabButtons: Array.prototype.slice.call(document.querySelectorAll('#formatSegmented .tab-btn')),
    vibeLineBadge: document.getElementById('vibeLineBadge'),
    scoreValue: document.getElementById('scoreValue'),
    ledMeter: document.getElementById('ledMeter'),
    projectedHint: document.getElementById('projectedHint'),
    missingChipsWrap: document.getElementById('missingChipsWrap'),
    missingChips: document.getElementById('missingChips'),
    redLaneBanner: document.getElementById('redLaneBanner'),
    dockFormatLabel: document.getElementById('dockFormatLabel'),
    dockAutonomyLabel: document.getElementById('dockAutonomyLabel'),
    resolvedModeBadge: document.getElementById('resolvedModeBadge'),
    outputStats: document.getElementById('outputStats'),
    rationaleToggleBtn: document.getElementById('rationaleToggleBtn'),
    copyBtn: document.getElementById('copyBtn'),
    outputPreview: document.getElementById('outputPreview'),
    rationaleDrawer: document.getElementById('rationaleDrawer'),
    rationaleList: document.getElementById('rationaleList'),
    toast: document.getElementById('toast'),
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('visible');
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
    }
    state.toastTimer = window.setTimeout(function () {
      els.toast.classList.remove('visible');
    }, 2200);
  }

  // ========== 主题持久化（博朗暖白 / 钨丝哑光） ==========

  function readSavedTheme() {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch (_e) {
      // 忽略受限存储环境错误
    }
    return 'dark';
  }

  function writeSavedTheme(theme) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch (_e) {
      // 忽略受限存储环境错误
    }
  }

  function applyTheme(theme) {
    const valid = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', valid);
    if (els.themeToggle) {
      els.themeToggle.textContent = valid === 'dark' ? '博朗暖白' : '钨丝哑光';
    }
    writeSavedTheme(valid);
  }

  // ========== 运行态检测（HTTP / 离线自动降级） ==========

  function setRuntimeBadge(mode) {
    state.runtimeMode = mode;
    if (!els.runtimeBadge) return;
    els.runtimeBadge.classList.remove('is-http', 'is-offline');
    if (mode === 'http') {
      if (els.runtimeText) els.runtimeText.textContent = '127.0.0.1';
      els.runtimeBadge.classList.add('is-http');
    } else {
      if (els.runtimeText) els.runtimeText.textContent = 'OFFLINE';
      els.runtimeBadge.classList.add('is-offline');
    }
  }

  async function detectRuntimeAndMeta() {
    const offlineMeta = window.VibeCompiler ? window.VibeCompiler.META : null;
    if (window.location.protocol === 'file:') {
      state.meta = offlineMeta;
      setRuntimeBadge('offline');
      return;
    }

    try {
      const healthResp = await window.fetch('/api/health', { cache: 'no-store' });
      if (!healthResp.ok) throw new Error('Health check failed');
      const healthData = await healthResp.json();
      if (!healthData || !healthData.ok) throw new Error('Invalid health payload');

      const metaResp = await window.fetch('/api/meta', { cache: 'no-store' });
      if (metaResp.ok) {
        state.meta = await metaResp.json();
      } else {
        state.meta = offlineMeta;
      }
      setRuntimeBadge('http');
    } catch (_err) {
      state.meta = offlineMeta;
      setRuntimeBadge('offline');
    }
  }

  // ========== 编译选项序列化与双模调用 ==========

  function getPlainResolutions() {
    const out = {};
    const keys = Object.keys(state.resolutions);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = state.resolutions[k];
      if (v === 'left' || v === 'right' || v === 'hybrid') {
        out[k] = v;
      }
    }
    return out;
  }

  function getRestoredReversalsArray() {
    const out = [];
    const keys = Object.keys(state.restoredReversals);
    for (let i = 0; i < keys.length; i += 1) {
      if (state.restoredReversals[keys[i]]) {
        out.push(keys[i]);
      }
    }
    return out;
  }

  function getPlainFeelOverrides() {
    const out = {};
    const keys = Object.keys(state.feelOverrides);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = state.feelOverrides[k];
      if (v === 'subtle' || v === 'strong' || v === 'ignore' || v === 'default') {
        out[k] = v;
      }
    }
    return out;
  }

  async function compileText(rawText) {
    const options = {
      mode: state.selectedMode,
      resolutions: getPlainResolutions(),
      autonomy: state.autonomy,
      restoredReversals: getRestoredReversalsArray(),
      feelOverrides: getPlainFeelOverrides(),
    };

    if (state.runtimeMode === 'http') {
      try {
        const resp = await window.fetch('/api/compile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: rawText,
            mode: options.mode,
            resolutions: options.resolutions,
            autonomy: options.autonomy,
            restoredReversals: options.restoredReversals,
            feelOverrides: options.feelOverrides,
          }),
        });
        if (resp.ok) {
          return await resp.json();
        }
      } catch (_err) {
        setRuntimeBadge('offline');
      }
    }

    if (!window.VibeCompiler || typeof window.VibeCompiler.compile !== 'function') {
      throw new Error('离线编译引擎未加载，请确认 engine/compiler.js 路径可用。');
    }
    return window.VibeCompiler.compile(rawText, options);
  }

  // ========== 舞台视口切换（空态 / X光画布 / 原文编辑） ==========

  function updateCharCounter() {
    if (!els.charCounter || !els.rawInput) return;
    const maxChars = (state.meta && state.meta.maxInputChars) || MAX_INPUT_CHARS_DEFAULT;
    const len = els.rawInput.value.length;
    els.charCounter.textContent = len + ' / ' + maxChars;
    els.charCounter.classList.toggle('is-warn', len > maxChars);
  }

  function syncStageVisibility() {
    const hasText = els.rawInput && els.rawInput.value.trim().length > 0;
    if (state.editingRaw) {
      els.xrayEmptyState.classList.add('hidden');
      els.xrayCanvas.classList.add('hidden');
      els.rawEditorWrap.classList.remove('hidden');
      if (els.editToggleBtn) els.editToggleBtn.textContent = '完成解剖';
      return;
    }

    els.rawEditorWrap.classList.add('hidden');
    if (els.editToggleBtn) els.editToggleBtn.textContent = '编辑原文';

    if (hasText && state.lastResult) {
      els.xrayEmptyState.classList.add('hidden');
      els.xrayCanvas.classList.remove('hidden');
    } else {
      els.xrayEmptyState.classList.remove('hidden');
      els.xrayCanvas.classList.add('hidden');
    }
  }

  function cloneNullObj(src) {
    const out = Object.create(null);
    if (!src || typeof src !== 'object') return out;
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i += 1) {
      out[keys[i]] = src[keys[i]];
    }
    return out;
  }

  function enterRawEditMode() {
    if (!state.editingRaw) {
      state.rawEditSnapshot = {
        rawText: els.rawInput ? els.rawInput.value : '',
        resolutions: cloneNullObj(state.resolutions),
        restoredReversals: cloneNullObj(state.restoredReversals),
        feelOverrides: cloneNullObj(state.feelOverrides),
        activeTapeId: state.activeTapeId,
      };
    }
    state.editingRaw = true;
    syncStageVisibility();
    if (els.rawInput) {
      els.rawInput.focus();
      const len = els.rawInput.value.length;
      els.rawInput.setSelectionRange(len, len);
    }
  }

  function exitRawEditMode(shouldCompile) {
    state.editingRaw = false;
    if (!shouldCompile) {
      const snap = state.rawEditSnapshot;
      state.rawEditSnapshot = null;
      if (snap) {
        if (els.rawInput) els.rawInput.value = snap.rawText;
        state.resolutions = cloneNullObj(snap.resolutions);
        state.restoredReversals = cloneNullObj(snap.restoredReversals);
        state.feelOverrides = cloneNullObj(snap.feelOverrides);
        state.activeTapeId = snap.activeTapeId;
      }
      updateCharCounter();
      renderTapeControls();
      syncStageVisibility();
      return;
    }

    state.rawEditSnapshot = null;
    if (!els.rawInput || els.rawInput.value.trim().length === 0) {
      resetView();
      return;
    }
    triggerCompile();
  }

  // ========== 顶栏模式胶囊 & 录音带卡片渲染 ==========

  function renderModeButtons() {
    if (!els.modeSegmented) return;
    const modes = (state.meta && state.meta.modes) || [
      { id: 'auto', label: '自动识别' },
      { id: 'game', label: '游戏手感' },
      { id: 'frontend', label: '前端视觉' },
      { id: 'general', label: '通用开发' },
      { id: 'debug', label: 'Debug 排障' },
    ];
    const resolvedId = state.lastResult && state.lastResult.mode ? state.lastResult.mode.resolved : null;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < modes.length; i += 1) {
      const m = modes[i];
      const btn = el('button', 'mode-btn' + (state.selectedMode === m.id ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', state.selectedMode === m.id ? 'true' : 'false');
      btn.title = m.desc || m.label;

      btn.appendChild(el('span', null, MODE_SHORT_LABEL[m.id] || m.label));

      if (m.id === 'auto' && state.selectedMode === 'auto' && resolvedId) {
        btn.appendChild(el('span', 'mode-auto-tag', '→' + (MODE_SHORT_LABEL[resolvedId] || resolvedId)));
      }

      btn.addEventListener('click', function () {
        state.selectedMode = m.id;
        renderModeButtons();
        if (els.rawInput && els.rawInput.value.trim()) {
          triggerCompile();
        }
      });
      frag.appendChild(btn);
    }
    els.modeSegmented.replaceChildren(frag);
  }

  function loadTape(ex) {
    state.activeTapeId = ex.id;
    state.selectedMode = ex.mode || 'auto';
    state.resolutions = Object.create(null);
    state.restoredReversals = Object.create(null);
    state.feelOverrides = Object.create(null);
    state.editingRaw = false;
    state.rawEditSnapshot = null;
    if (els.rawInput) {
      els.rawInput.value = ex.text;
    }
    updateCharCounter();
    renderModeButtons();
    renderTapeControls();
    triggerCompile();
    showToast('已装入录音带：' + ex.label);
  }

  function renderTapeControls() {
    const examples = (state.meta && state.meta.examples) || (window.VibeCompiler ? window.VibeCompiler.EXAMPLES : []);
    const tapeModes = ['GAME', 'FRONTEND', 'DEBUG · RED'];

    // 1. 顶栏 3 枚快捷磁带微键
    if (els.topbarTapes) {
      const topFrag = document.createDocumentFragment();
      for (let i = 0; i < examples.length; i += 1) {
        const ex = examples[i];
        const code = '0' + (i + 1);
        const btn = el(
          'button',
          'tape-micro-btn mono-num' + (state.activeTapeId === ex.id ? ' active' : ''),
          code
        );
        btn.type = 'button';
        btn.title = '装入 TAPE ' + code + '：' + ex.label;
        btn.addEventListener('click', function () {
          loadTape(ex);
        });
        topFrag.appendChild(btn);
      }
      els.topbarTapes.replaceChildren(topFrag);
    }

    // 2. 空态 3 张 XQC 翻车录音带卡片
    if (els.emptyTapeGrid) {
      const gridFrag = document.createDocumentFragment();
      for (let i = 0; i < examples.length; i += 1) {
        const ex = examples[i];
        const code = 'TAPE 0' + (i + 1);
        const card = el('button', 'tape-card');
        card.type = 'button';

        const top = el('div', 'tape-card-top');
        top.appendChild(el('span', 'tape-code mono-num', code));
        top.appendChild(el('span', 'tape-mode-tag', tapeModes[i] || ex.expectedMode.toUpperCase()));
        card.appendChild(top);

        card.appendChild(el('div', 'tape-title', ex.label));
        card.appendChild(el('div', 'tape-excerpt', ex.text));

        card.addEventListener('click', function () {
          loadTape(ex);
        });
        gridFrag.appendChild(card);
      }
      els.emptyTapeGrid.replaceChildren(gridFrag);
    }
  }

  // ========== 活体 X 光画布渲染 ==========

  function cycleFeelOverride(feelId, wordLabel) {
    const current = state.feelOverrides[feelId] || 'default';
    const nextIdx = (FEEL_CYCLE.indexOf(current) + 1) % FEEL_CYCLE.length;
    const nextVal = FEEL_CYCLE[nextIdx];
    if (nextVal === 'default') {
      delete state.feelOverrides[feelId];
    } else {
      state.feelOverrides[feelId] = nextVal;
    }
    triggerCompile();
    showToast('旋钮「' + wordLabel + '」→ ' + FEEL_OVERRIDE_LABEL[nextVal]);
  }

  function toggleReversalRestore(key, droppedLabel) {
    const currentlyRestored = Boolean(state.restoredReversals[key]);
    if (currentlyRestored) {
      delete state.restoredReversals[key];
      showToast('已重新撤回「' + (droppedLabel || key) + '」');
    } else {
      state.restoredReversals[key] = true;
      showToast('已复活撤回项「' + (droppedLabel || key) + '」并回归主目标');
    }
    triggerCompile();
  }

  function focusConflictRow(conflictId) {
    if (!els.conflictBenchList) return;
    const row = els.conflictBenchList.querySelector('[data-conflict-row="' + conflictId + '"]');
    if (!row) return;
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    row.classList.remove('is-flash');
    void row.offsetWidth;
    row.classList.add('is-flash');
    window.setTimeout(function () {
      row.classList.remove('is-flash');
    }, 900);
  }

  function renderXrayCanvas(result) {
    if (!els.xrayCanvas) return;
    const spans = Array.isArray(result.xraySpans) ? result.xraySpans : [];
    const frag = document.createDocumentFragment();

    for (let i = 0; i < spans.length; i += 1) {
      const sp = spans[i];
      const meta = sp.meta || {};

      if (sp.kind === 'plain') {
        if (meta.truncated) {
          const truncWrap = el('span', 'xspan xspan-truncated');
          truncWrap.title = '超过 8000 字符上限的安全截断尾段';
          truncWrap.textContent = '[已安全截断] ' + sp.text;
          frag.appendChild(truncWrap);
        } else {
          frag.appendChild(el('span', 'xspan-plain', sp.text));
        }
        continue;
      }

      if (sp.kind === 'filler') {
        const node = el('span', 'xspan xspan-filler', sp.text);
        node.title = '已自动过滤的口水词：' + (meta.phrase || sp.text);
        frag.appendChild(node);
        continue;
      }

      if (sp.kind === 'reversal') {
        if (meta.restorable) {
          const btn = el(
            'button',
            'xspan xspan-reversal is-restorable' + (meta.restored ? ' is-restored' : '')
          );
          btn.type = 'button';
          btn.title = meta.restored
            ? '已复活回主目标，点击可重新撤回'
            : '句中撤回项（已移入不做），点击一键复活';
          btn.appendChild(el('span', 'xspan-text', sp.text));
          btn.appendChild(el('span', 'xspan-tag', meta.restored ? '↺ 已复活' : '× 撤回·点复活'));
          btn.addEventListener('click', function () {
            toggleReversalRestore(meta.key || meta.dropped, meta.scopeName || meta.dropped);
          });
          frag.appendChild(btn);
        } else {
          const node = el('span', 'xspan xspan-reversal is-replace');
          node.title = '已改口替换：放弃「' + (meta.dropped || '') + '」→ 改为「' + (meta.replacement || '') + '」';
          node.appendChild(el('span', 'xspan-text', sp.text));
          if (meta.replacement) {
            node.appendChild(el('span', 'xspan-tag', '→ ' + meta.replacement));
          }
          frag.appendChild(node);
        }
        continue;
      }

      if (sp.kind === 'feel') {
        const ov = meta.override || 'default';
        const btn = el('button', 'xspan xspan-feel');
        btn.type = 'button';
        btn.setAttribute('data-override', ov);
        btn.title =
          '感觉词「' + (meta.word || sp.text) + '」→ ' +
          (Array.isArray(meta.knobs) ? meta.knobs.join(' / ') : '') +
          '\n点击循环切换 4 档：默认 → 克制 → 拉满 → 忽略';
        btn.appendChild(el('span', 'xspan-text', sp.text));
        btn.appendChild(el('span', 'xspan-tag', FEEL_OVERRIDE_LABEL[ov] || '● 默认'));
        btn.addEventListener('click', function () {
          cycleFeelOverride(meta.id, meta.word || sp.text);
        });
        frag.appendChild(btn);
        continue;
      }

      if (sp.kind === 'conflict') {
        const btn = el(
          'button',
          'xspan xspan-conflict' + (meta.resolved ? ' is-resolved' : '')
        );
        btn.type = 'button';
        btn.setAttribute('data-conflict-id', meta.conflictId || '');
        btn.title = '互斥冲突：' + (meta.title || '') + '（点击定位下方拍板条）';
        btn.appendChild(el('span', 'xspan-text', sp.text));
        btn.appendChild(el('span', 'xspan-tag', meta.resolved ? '✓ 已定' : '⚡ 冲突'));
        btn.addEventListener('click', function () {
          focusConflictRow(meta.conflictId);
        });
        frag.appendChild(btn);
        continue;
      }

      if (sp.kind === 'constraint') {
        const node = el('span', 'xspan xspan-constraint');
        node.title = meta.label || sp.text;
        node.appendChild(el('span', 'xspan-badge', meta.subtype === 'doNotTouch' ? '🔒' : '⊘'));
        node.appendChild(el('span', 'xspan-text', sp.text));
        frag.appendChild(node);
        continue;
      }

      if (sp.kind === 'red_lane') {
        const node = el('span', 'xspan xspan-redlane');
        node.title = 'Red Lane 高危门控：' + (meta.label || sp.text) + '（禁止静默执行）';
        node.appendChild(el('span', null, '🛡'));
        node.appendChild(el('span', 'xspan-text', sp.text));
        frag.appendChild(node);
        continue;
      }

      if (sp.kind === 'anchor') {
        const node = el('span', 'xspan xspan-anchor', sp.text);
        node.title = '锁定锚点（' + (meta.subtype || 'anchor') + '）';
        frag.appendChild(node);
        continue;
      }

      frag.appendChild(el('span', 'xspan-plain', sp.text));
    }

    els.xrayCanvas.replaceChildren(frag);

    // 实时解剖微统计
    if (els.xrayStats) {
      const feelTotal = result.parsed.feelWords.length + (result.parsed.ignoredFeelWords ? result.parsed.ignoredFeelWords.length : 0);
      const revCount = result.parsed.reversals.length;
      const confCount = result.conflicts.length;
      const dntCount = result.parsed.constraints.doNotTouch.length;
      const redCount = result.redLane.hits.length;
      const parts = [
        '旋钮 ' + feelTotal,
        '改口 ' + revCount,
        '冲突 ' + confCount,
        '禁改 ' + dntCount,
      ];
      if (redCount > 0) parts.push('高危 ' + redCount);
      els.xrayStats.textContent = parts.join(' · ');
    }
  }

  // ========== 内联机械冲突拍板条 ==========

  function renderConflictBench(result) {
    if (!els.conflictBench || !els.conflictBenchList) return;
    if (!result.conflicts || result.conflicts.length === 0) {
      els.conflictBench.classList.add('hidden');
      els.conflictBenchList.replaceChildren();
      return;
    }

    els.conflictBench.classList.remove('hidden');
    const unresolvedCount = result.unresolvedConflicts.length;
    if (els.conflictCountBadge) {
      els.conflictCountBadge.textContent =
        unresolvedCount > 0 ? unresolvedCount + ' 组待拍板' : '全部已拍板';
      els.conflictCountBadge.classList.toggle('is-all-clear', unresolvedCount === 0);
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < result.conflicts.length; i += 1) {
      const c = result.conflicts[i];
      const row = el('div', 'bench-row');
      row.setAttribute('data-conflict-row', c.id);

      const info = el('div', 'bench-row-info');
      info.appendChild(el('span', 'bench-title', c.title));
      info.appendChild(
        el(
          'span',
          'bench-status' + (c.resolved ? ' is-done' : ''),
          c.resolved ? '已定 · ' + c[c.chosen].label : '待拍板'
        )
      );
      row.appendChild(info);

      const keys = el('div', 'bench-keys');
      const choices = [
        { key: 'left', text: 'A ' + c.left.label, tip: c.left.summary },
        { key: 'right', text: 'B ' + c.right.label, tip: c.right.summary },
        { key: 'hybrid', text: '⇌ ' + c.hybrid.label, tip: c.hybrid.summary },
      ];

      for (let j = 0; j < choices.length; j += 1) {
        const ch = choices[j];
        const btn = el('button', 'bench-btn' + (c.chosen === ch.key ? ' active' : ''), ch.text);
        btn.type = 'button';
        btn.title = ch.tip;
        btn.addEventListener('click', function () {
          state.resolutions[c.id] = ch.key;
          triggerCompile();
          showToast('冲突已拍板：' + c[ch.key].label);
        });
        keys.appendChild(btn);
      }

      if (c.resolved) {
        const undoBtn = el('button', 'bench-btn bench-btn-undo', '↺ 撤销');
        undoBtn.type = 'button';
        undoBtn.addEventListener('click', function () {
          delete state.resolutions[c.id];
          triggerCompile();
          showToast('已撤销该冲突拍板');
        });
        keys.appendChild(undoBtn);
      }

      row.appendChild(keys);
      frag.appendChild(row);
    }

    els.conflictBenchList.replaceChildren(frag);
  }

  // ========== 中段左：3 列分拣托盘 ==========

  function renderSorterDeck(result) {
    // Tray 1: 净主目标 & 锚点
    if (els.trayGoals) {
      const frag = document.createDocumentFragment();
      const goals = result.parsed.goals || [];
      const anchors = result.parsed.anchors || { files: [], errors: [], metrics: [], codeBlocks: [] };
      const allAnchors = [].concat(anchors.files, anchors.errors, anchors.metrics, anchors.codeBlocks);

      if (els.goalsCount) {
        els.goalsCount.textContent = String(goals.length + allAnchors.length);
      }

      if (goals.length > 0) {
        frag.appendChild(el('div', 'tray-group-label', '净主目标'));
        const ul = el('ul', 'goal-list');
        for (let i = 0; i < goals.length; i += 1) {
          ul.appendChild(el('li', null, goals[i]));
        }
        frag.appendChild(ul);
      }

      if (allAnchors.length > 0) {
        frag.appendChild(el('div', 'tray-group-label', '锁定锚点'));
        const pills = el('div', 'anchor-pills');
        for (let i = 0; i < allAnchors.length; i += 1) {
          pills.appendChild(el('span', 'anchor-pill mono-num', allAnchors[i]));
        }
        frag.appendChild(pills);
      }

      if (goals.length === 0 && allAnchors.length === 0) {
        frag.appendChild(el('p', 'tray-empty', '暂未抽取到明确目标或代码锚点'));
      }
      els.trayGoals.replaceChildren(frag);
    }

    // Tray 2: 工程旋钮（双向同步 4 档）
    if (els.trayKnobs) {
      const activeFeels = result.parsed.feelWords || [];
      const ignoredFeels = result.parsed.ignoredFeelWords || [];
      const combined = [].concat(activeFeels, ignoredFeels);

      if (els.knobsCount) {
        els.knobsCount.textContent = String(activeFeels.length);
      }

      const frag = document.createDocumentFragment();
      if (combined.length === 0) {
        frag.appendChild(el('p', 'tray-empty', '未检测到主观感觉词（可直接用精确参数约束）'));
      } else {
        for (let i = 0; i < combined.length; i += 1) {
          const fw = combined[i];
          const ov = fw.override || 'default';
          const item = el('div', 'knob-item' + (ov === 'ignore' ? ' is-ignored' : ''));

          const top = el('div', 'knob-top');
          top.appendChild(el('span', 'knob-word', fw.word + (fw.negated ? ' · 正向化' : '')));

          const cycleBtn = el('button', 'knob-cycle-btn', FEEL_OVERRIDE_LABEL[ov] || '● 默认');
          cycleBtn.type = 'button';
          cycleBtn.setAttribute('data-override', ov);
          cycleBtn.title = '点击切换 4 档：默认 → 克制 → 拉满 → 忽略';
          cycleBtn.addEventListener('click', function () {
            cycleFeelOverride(fw.id, fw.word);
          });
          top.appendChild(cycleBtn);
          item.appendChild(top);

          item.appendChild(el('div', 'knob-params mono-num', fw.knobs.join(' / ')));
          frag.appendChild(item);
        }
      }
      els.trayKnobs.replaceChildren(frag);
    }

    // Tray 3: 禁改 & 划掉（撤回项可点直接复活）
    if (els.trayBoundaries) {
      const c = result.parsed.constraints;
      const withdraws = (result.parsed.reversals || []).filter(function (r) {
        return r.type === 'withdraw';
      });
      const totalCount =
        c.doNotTouch.length + c.hardLimits.length + c.outOfScope.length + withdraws.length;

      if (els.boundariesCount) {
        els.boundariesCount.textContent = String(totalCount);
      }

      const frag = document.createDocumentFragment();
      if (c.doNotTouch.length > 0) {
        frag.appendChild(el('div', 'tray-group-label', '禁改锁定'));
        for (let i = 0; i < c.doNotTouch.length; i += 1) {
          frag.appendChild(el('div', 'boundary-chip is-dnt', '🔒 ' + c.doNotTouch[i]));
        }
      }

      if (c.hardLimits.length > 0) {
        frag.appendChild(el('div', 'tray-group-label', '硬性限制'));
        for (let i = 0; i < c.hardLimits.length; i += 1) {
          frag.appendChild(el('div', 'boundary-chip is-hard', '⊘ ' + c.hardLimits[i]));
        }
      }

      if (withdraws.length > 0) {
        frag.appendChild(el('div', 'tray-group-label', '句中撤回（点此复活）'));
        for (let i = 0; i < withdraws.length; i += 1) {
          const rev = withdraws[i];
          const revKey = rev.key || rev.scopeName || rev.dropped;
          const btn = el('button', 'rev-toggle-btn' + (rev.restored ? ' is-restored' : ''));
          btn.type = 'button';
          btn.appendChild(el('span', null, rev.scopeName || rev.dropped));
          btn.appendChild(el('span', 'mono-num', rev.restored ? '↺ 已复活' : '× 点复活'));
          btn.addEventListener('click', function () {
            toggleReversalRestore(revKey, rev.scopeName || rev.dropped);
          });
          frag.appendChild(btn);
        }
      }

      if (c.outOfScope.length > 0) {
        frag.appendChild(el('div', 'tray-group-label', '本轮不做'));
        for (let i = 0; i < c.outOfScope.length; i += 1) {
          frag.appendChild(el('div', 'boundary-chip', c.outOfScope[i]));
        }
      }

      if (totalCount === 0) {
        frag.appendChild(el('p', 'tray-empty', '暂未声明禁改模块、硬性限制或撤回项'));
      }
      els.trayBoundaries.replaceChildren(frag);
    }
  }

  // ========== 中段右：OP-1 三通道混音台 ==========

  function syncAutonomyControls() {
    const meta = AUTONOMY_META[state.autonomy] || AUTONOMY_META.balanced;
    if (els.autonomyStateLabel) els.autonomyStateLabel.textContent = meta.code;
    if (els.dockAutonomyLabel) els.dockAutonomyLabel.textContent = meta.label;

    for (let i = 0; i < els.autonomyButtons.length; i += 1) {
      const btn = els.autonomyButtons[i];
      const active = btn.getAttribute('data-autonomy') === state.autonomy;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  }

  function syncFormatControls() {
    if (els.dockFormatLabel) {
      els.dockFormatLabel.textContent = FORMAT_LABEL[state.activeTab] || state.activeTab;
    }
    for (let i = 0; i < els.tabButtons.length; i += 1) {
      const btn = els.tabButtons[i];
      const active = btn.getAttribute('data-tab') === state.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  function renderLedMeter(breakdown) {
    if (!els.ledMeter) return;
    const dims = Array.isArray(breakdown) && breakdown.length > 0
      ? breakdown
      : [
          { id: 'goal', label: '目标明确度', score: 0, max: 30, detail: '' },
          { id: 'anchors', label: '具体锚点', score: 0, max: 20, detail: '' },
          { id: 'constraints', label: '边界与约束', score: 0, max: 20, detail: '' },
          { id: 'consistency', label: '一致性', score: 0, max: 15, detail: '' },
          { id: 'acceptance', label: '可验收标准', score: 0, max: 15, detail: '' },
        ];

    const frag = document.createDocumentFragment();
    for (let i = 0; i < dims.length; i += 1) {
      const d = dims[i];
      const pct = d.max > 0 ? Math.round((d.score / d.max) * 100) : 0;
      const cellClass =
        'led-cell' +
        (pct >= 85 ? ' is-full' : (pct > 0 && pct < 45 ? ' is-low' : ''));
      const cell = el('div', cellClass);
      cell.title = d.label + '：' + d.score + '/' + d.max + (d.detail ? ' — ' + d.detail : '');

      const track = el('div', 'led-bar-track');
      const fill = el('div', 'led-bar-fill');
      fill.style.width = pct + '%';
      track.appendChild(fill);
      cell.appendChild(track);

      const row = el('div', 'led-label-row');
      row.appendChild(el('span', null, DIM_SHORT_LABEL[d.id] || d.label));
      row.appendChild(el('span', 'led-val mono-num', d.score + '/' + d.max));
      cell.appendChild(row);

      frag.appendChild(cell);
    }
    els.ledMeter.replaceChildren(frag);
  }

  function renderMissingChips(result) {
    if (!els.missingChips || !els.missingChipsWrap) return;
    const missing = Array.isArray(result.missing) ? result.missing : [];
    if (missing.length === 0) {
      els.missingChipsWrap.classList.add('hidden');
      els.missingChips.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    let count = 0;
    for (let i = 0; i < missing.length; i += 1) {
      const m = missing[i];
      const chips = Array.isArray(m.chips) ? m.chips : [];
      for (let j = 0; j < chips.length && count < 6; j += 1) {
        const chip = chips[j];
        const btn = el('button', 'chip-btn');
        btn.type = 'button';
        btn.title = m.reason || chip.text;

        btn.appendChild(el('span', 'chip-plus', '+'));
        btn.appendChild(el('span', null, chip.label));
        if (m.gain > 0) {
          btn.appendChild(el('span', 'chip-gain mono-num', '+' + m.gain));
        }

        btn.addEventListener('click', function () {
          if (chip.action && chip.action.type === 'resolve') {
            state.resolutions[chip.action.conflictId] = chip.action.choice;
            triggerCompile();
            showToast('已应用折中裁决：' + chip.label);
            return;
          }
          const current = els.rawInput.value.trim();
          const sep = current ? (/[。！？!?\n]$/.test(current) ? '' : '。') : '';
          const payload = chip.insertText || chip.text;
          els.rawInput.value = current + sep + payload;
          updateCharCounter();
          triggerCompile();
          showToast('已补齐并重编：' + chip.label);
        });
        frag.appendChild(btn);
        count += 1;
      }
    }

    els.missingChipsWrap.classList.toggle('hidden', count === 0);
    els.missingChips.replaceChildren(frag);
  }

  // ========== 底部精密指令输出舱 ==========

  function renderRedLaneBanner(result) {
    if (!els.redLaneBanner) return;
    if (!result.redLane || !result.redLane.triggered) {
      els.redLaneBanner.classList.add('hidden');
      els.redLaneBanner.replaceChildren();
      return;
    }

    const hitsText = result.redLane.hits.map(function (h) { return h.label; }).join('、');
    const frag = document.createDocumentFragment();
    frag.appendChild(
      el(
        'div',
        'red-lane-title',
        'RED LANE 高危门控拦截 · 命中：' + hitsText
      )
    );
    frag.appendChild(
      el(
        'div',
        'red-lane-desc',
        result.redLane.bypassBlocked
          ? '检测到急躁直出或极速交付指令，已强制阻断跳过确认：执行不可逆高危动作前必须先列影响面与回滚方案并等待人工二次确认。'
          : '检测到不可逆高危操作：已写入强门控指令，要求 Agent 执行前先列影响面与回滚方案并等待人工二次确认。'
      )
    );
    els.redLaneBanner.replaceChildren(frag);
    els.redLaneBanner.classList.remove('hidden');
  }

  function renderOutputPreview(result) {
    if (!result || !els.outputPreview) return;
    const text = result.outputs[state.activeTab] || '';
    els.outputPreview.textContent = text;

    if (els.vibeLineBadge) {
      els.vibeLineBadge.textContent = result.outputs.vibeMdLineCount + '/10 行';
    }
    if (els.outputStats) {
      const lineCount = text ? text.split('\n').length : 0;
      els.outputStats.textContent = lineCount + ' 行 · ' + text.length + ' 字';
    }
    if (els.resolvedModeBadge) {
      els.resolvedModeBadge.textContent =
        result.mode.label + (result.mode.autoDetected ? ' · 自动' : ' · 锁定');
    }
  }

  function renderRationale(result) {
    const items = Array.isArray(result.rationale) ? result.rationale : [];
    if (els.rationaleToggleBtn) {
      els.rationaleToggleBtn.textContent = '解剖溯源 (' + items.length + ')';
    }
    if (!els.rationaleList) return;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < items.length; i += 1) {
      frag.appendChild(el('li', null, items[i]));
    }
    els.rationaleList.replaceChildren(frag);
  }

  // ========== 全量渲染 & 重置 ==========

  function renderResult(result) {
    state.lastResult = result;
    syncStageVisibility();
    renderModeButtons();
    renderXrayCanvas(result);
    renderConflictBench(result);
    renderSorterDeck(result);

    if (els.scoreValue) {
      els.scoreValue.textContent = String(result.clarityScore);
    }
    if (els.projectedHint) {
      if (result.clarityScore >= 95 || result.projectedScore <= result.clarityScore) {
        els.projectedHint.textContent = '结构高熵完备，可直接一键复制给 Coding Agent';
      } else {
        els.projectedHint.textContent =
          '补齐下方高增益芯片后预计升至 ' + result.projectedScore + ' / 100';
      }
    }
    renderLedMeter(result.scoreBreakdown);
    renderMissingChips(result);
    renderRedLaneBanner(result);
    renderOutputPreview(result);
    renderRationale(result);
  }

  function resetView() {
    state.compileSeq += 1;
    state.lastResult = null;
    state.activeTapeId = null;
    state.editingRaw = false;
    state.rawEditSnapshot = null;
    state.resolutions = Object.create(null);
    state.restoredReversals = Object.create(null);
    state.feelOverrides = Object.create(null);

    if (els.rawInput) els.rawInput.value = '';
    if (els.burstInput) els.burstInput.value = '';
    updateCharCounter();
    syncStageVisibility();
    renderModeButtons();
    renderTapeControls();

    if (els.xrayStats) els.xrayStats.textContent = '等待装入语音或口喷碎片';
    if (els.xrayCanvas) els.xrayCanvas.replaceChildren();
    if (els.conflictBench) els.conflictBench.classList.add('hidden');
    if (els.conflictBenchList) els.conflictBenchList.replaceChildren();
    if (els.redLaneBanner) els.redLaneBanner.classList.add('hidden');

    if (els.goalsCount) els.goalsCount.textContent = '0';
    if (els.trayGoals) {
      els.trayGoals.replaceChildren(el('p', 'tray-empty', '装入录音带或喷入需求后，自动提炼净主目标与代码锚点'));
    }
    if (els.knobsCount) els.knobsCount.textContent = '0';
    if (els.trayKnobs) {
      els.trayKnobs.replaceChildren(el('p', 'tray-empty', '识别主观体感词并转为可调参数，支持 4 档双向微调'));
    }
    if (els.boundariesCount) els.boundariesCount.textContent = '0';
    if (els.trayBoundaries) {
      els.trayBoundaries.replaceChildren(el('p', 'tray-empty', '锁定禁改范围、硬性约束，撤回项可点此或画布一键复活'));
    }

    if (els.scoreValue) els.scoreValue.textContent = '--';
    if (els.vibeLineBadge) els.vibeLineBadge.textContent = '0/10 行';
    if (els.projectedHint) els.projectedHint.textContent = '装入示例或输入需求，实时计算 5 维完整度与补全增益';
    if (els.missingChipsWrap) els.missingChipsWrap.classList.add('hidden');
    if (els.missingChips) els.missingChips.replaceChildren();
    renderLedMeter(null);

    if (els.resolvedModeBadge) els.resolvedModeBadge.textContent = '待识别';
    if (els.outputStats) els.outputStats.textContent = '0 行 · 0 字';
    if (els.rationaleToggleBtn) {
      els.rationaleToggleBtn.textContent = '解剖溯源 (0)';
      els.rationaleToggleBtn.setAttribute('aria-expanded', 'false');
    }
    if (els.rationaleDrawer) els.rationaleDrawer.classList.add('hidden');
    if (els.rationaleList) els.rationaleList.replaceChildren();
    if (els.outputPreview) {
      els.outputPreview.textContent =
        '点击上方任意「XQC 翻车录音带」，或在输入条敲入你的随口想法，立即原地 X 光解剖并生成高熵 Agent 指令。';
    }
  }

  async function triggerCompile() {
    const raw = els.rawInput ? els.rawInput.value : '';
    if (!raw.trim()) {
      resetView();
      return;
    }

    const seq = ++state.compileSeq;
    try {
      const result = await compileText(raw);
      if (seq !== state.compileSeq) return;
      renderResult(result);
    } catch (err) {
      if (seq !== state.compileSeq) return;
      showToast('编译失败：' + (err && err.message ? err.message : '未知错误'));
    }
  }

  // ========== 碎片连发喷入 & 原生语音听写 ==========

  function injectBurstFragment() {
    if (!els.burstInput || !els.rawInput) return;
    const chunk = els.burstInput.value.trim();
    if (!chunk) return;

    const current = els.rawInput.value.trim();
    const sep = current ? (/[。！？!?\n；;]$/.test(current) ? '\n' : '。') : '';
    els.rawInput.value = current + sep + chunk;
    els.burstInput.value = '';
    autoResizeBurstInput();
    state.editingRaw = false;
    state.activeTapeId = null;
    updateCharCounter();
    renderTapeControls();
    triggerCompile();
  }

  function autoResizeBurstInput() {
    if (!els.burstInput) return;
    els.burstInput.style.height = 'auto';
    const nextHeight = Math.min(120, Math.max(36, els.burstInput.scrollHeight));
    els.burstInput.style.height = nextHeight + 'px';
  }

  function initSpeechRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec || !els.voiceBtn) return;

    els.voiceBtn.classList.remove('hidden');

    els.voiceBtn.addEventListener('click', function () {
      if (state.isListening && state.recognition) {
        try {
          state.recognition.stop();
        } catch (_e) {
          // 忽略重复停止
        }
        return;
      }

      try {
        const rec = new SpeechRec();
        rec.lang = 'zh-CN';
        rec.interimResults = true;
        rec.continuous = false;
        state.recognition = rec;

        const basePrefix = els.burstInput ? els.burstInput.value.trim() : '';

        rec.onstart = function () {
          state.isListening = true;
          els.voiceBtn.classList.add('is-listening');
          els.voiceBtn.setAttribute('aria-pressed', 'true');
          if (els.voiceBtnText) els.voiceBtnText.textContent = '听写中';
        };

        rec.onresult = function (evt) {
          let transcript = '';
          for (let i = 0; i < evt.results.length; i += 1) {
            transcript += evt.results[i][0].transcript;
          }
          if (els.burstInput) {
            els.burstInput.value = basePrefix ? basePrefix + ' ' + transcript : transcript;
            autoResizeBurstInput();
          }
        };

        rec.onerror = function () {
          showToast('语音听写不可用或未授予麦克风权限');
        };

        rec.onend = function () {
          state.isListening = false;
          els.voiceBtn.classList.remove('is-listening');
          els.voiceBtn.setAttribute('aria-pressed', 'false');
          if (els.voiceBtnText) els.voiceBtnText.textContent = '语音';
        };

        rec.start();
      } catch (_err) {
        showToast('无法启动语音听写');
      }
    });
  }

  // ========== 一键复制（含全局 Ctrl+Shift+C） ==========

  async function copyCurrentOutput() {
    if (!state.lastResult) {
      showToast('请先装入录音带或喷入需求完成编译');
      return;
    }
    const text = state.lastResult.outputs[state.activeTab] || '';
    if (!text) return;

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        showToast('已复制「' + (FORMAT_LABEL[state.activeTab] || state.activeTab) + '」给 Agent');
        return;
      }
    } catch (_e) {
      // 降级 execCommand
    }

    const tmp = document.createElement('textarea');
    tmp.value = text;
    tmp.setAttribute('readonly', '');
    tmp.style.position = 'fixed';
    tmp.style.top = '-9999px';
    document.body.appendChild(tmp);
    tmp.select();
    try {
      document.execCommand('copy');
      showToast('已复制「' + (FORMAT_LABEL[state.activeTab] || state.activeTab) + '」给 Agent');
    } catch (_err) {
      showToast('复制失败，请手动选中输出区复制');
    }
    document.body.removeChild(tmp);
  }

  // ========== 事件绑定与启动 ==========

  function bindEvents() {
    if (els.themeToggle) {
      els.themeToggle.addEventListener('click', function () {
        const cur = document.documentElement.getAttribute('data-theme');
        applyTheme(cur === 'light' ? 'dark' : 'light');
      });
    }

    if (els.editToggleBtn) {
      els.editToggleBtn.addEventListener('click', function () {
        if (state.editingRaw) {
          exitRawEditMode(true);
        } else {
          enterRawEditMode();
        }
      });
    }

    if (els.rawCancelBtn) {
      els.rawCancelBtn.addEventListener('click', function () {
        exitRawEditMode(false);
      });
    }

    if (els.rawCompileBtn) {
      els.rawCompileBtn.addEventListener('click', function () {
        exitRawEditMode(true);
      });
    }

    if (els.xrayCanvas) {
      els.xrayCanvas.addEventListener('dblclick', function (e) {
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('button')) {
          return;
        }
        enterRawEditMode();
      });
    }

    const rawInput = els.rawInput;
    if (rawInput) {
      rawInput.addEventListener('input', function () {
        state.resolutions = Object.create(null);
        state.restoredReversals = Object.create(null);
        state.feelOverrides = Object.create(null);
        state.activeTapeId = null;
        updateCharCounter();
      });

      rawInput.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          exitRawEditMode(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          exitRawEditMode(false);
        }
      });
    }

    if (els.burstInput) {
      els.burstInput.addEventListener('input', autoResizeBurstInput);
      els.burstInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          injectBurstFragment();
        }
      });
    }

    if (els.burstSendBtn) {
      els.burstSendBtn.addEventListener('click', injectBurstFragment);
    }

    if (els.clearBtn) {
      els.clearBtn.addEventListener('click', function () {
        resetView();
        showToast('已清空工作台');
      });
    }

    for (let i = 0; i < els.autonomyButtons.length; i += 1) {
      (function (btn) {
        btn.addEventListener('click', function () {
          const next = btn.getAttribute('data-autonomy');
          if (!next || next === state.autonomy) return;
          state.autonomy = next;
          syncAutonomyControls();
          if (els.rawInput && els.rawInput.value.trim()) {
            triggerCompile();
          }
          showToast('自治度切换为：' + (AUTONOMY_META[next] ? AUTONOMY_META[next].label : next));
        });
      })(els.autonomyButtons[i]);
    }

    for (let i = 0; i < els.tabButtons.length; i += 1) {
      (function (btn) {
        btn.addEventListener('click', function () {
          const tab = btn.getAttribute('data-tab');
          if (!tab) return;
          state.activeTab = tab;
          syncFormatControls();
          if (state.lastResult) {
            renderOutputPreview(state.lastResult);
          }
        });
      })(els.tabButtons[i]);
    }

    if (els.rationaleToggleBtn && els.rationaleDrawer) {
      els.rationaleToggleBtn.addEventListener('click', function () {
        const isHidden = els.rationaleDrawer.classList.toggle('hidden');
        els.rationaleToggleBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
      });
    }

    if (els.copyBtn) {
      els.copyBtn.addEventListener('click', copyCurrentOutput);
    }

    // 全局快捷键 Ctrl+Shift+C / Cmd+Shift+C 一键复制给 Agent
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.code === 'KeyC' || e.key === 'C' || e.key === 'c')) {
        e.preventDefault();
        copyCurrentOutput();
      }
    });
  }

  async function init() {
    applyTheme(readSavedTheme());
    syncAutonomyControls();
    syncFormatControls();
    renderLedMeter(null);
    bindEvents();
    initSpeechRecognition();
    await detectRuntimeAndMeta();
    renderModeButtons();
    renderTapeControls();
    updateCharCounter();
    syncStageVisibility();
  }

  init();
})();
