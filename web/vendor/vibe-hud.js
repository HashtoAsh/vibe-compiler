/**
 * VibeHUD v2.1 - Zero-dependency floating optometrist calibration overlay.
 * UMD build for browser <script> and Node require().
 * Drop into any web app, layout/copy sandbox, or game prototype so humans can feel/see,
 * A/B compare, tweak knobs, toggle diagnostic hypotheses, and copy exact locked specs back to an Agent.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VibeHUD = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function isSafeKey(key) {
    return typeof key === 'string' && key.length > 0 && !DANGEROUS_KEYS.has(key);
  }

  function safeSet(obj, key, value) {
    if (!isSafeKey(key)) return;
    Object.defineProperty(obj, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val) &&
      Object.prototype.toString.call(val) === '[object Object]';
  }

  function deepClone(val, seen) {
    if (val === null || typeof val !== 'object') return val;
    const visited = seen || new WeakSet();
    if (visited.has(val)) return '[Circular]';
    visited.add(val);

    if (Array.isArray(val)) {
      const clonedArr = val.map((item) => deepClone(item, visited));
      visited.delete(val);
      return clonedArr;
    }

    const out = {};
    Object.keys(val).forEach((k) => {
      if (!isSafeKey(k)) return;
      safeSet(out, k, deepClone(val[k], visited));
    });
    visited.delete(val);
    return out;
  }

  function getStepDecimals(step) {
    const s = String(step);
    const expIdx = s.toLowerCase().indexOf('e-');
    if (expIdx !== -1) {
      const mantissa = s.slice(0, expIdx);
      const exp = parseInt(s.slice(expIdx + 2), 10);
      const dotIdx = mantissa.indexOf('.');
      const mantDecimals = dotIdx === -1 ? 0 : mantissa.length - dotIdx - 1;
      return Math.max(0, mantDecimals + (Number.isFinite(exp) ? exp : 0));
    }
    const dotIdx = s.indexOf('.');
    return dotIdx === -1 ? 0 : s.length - dotIdx - 1;
  }

  function roundToDecimals(num, decimals) {
    const d = Math.min(Math.max(0, decimals), 10);
    const rounded = Number(num.toFixed(d));
    return rounded === 0 ? 0 : rounded;
  }

  function normalizeKnob(k) {
    const raw = isPlainObject(k) ? k : {};
    let min = Number(raw.min);
    let max = Number(raw.max);
    if (!Number.isFinite(min)) min = 0;
    if (!Number.isFinite(max)) max = 100;
    if (min > max) {
      const tmp = min;
      min = max;
      max = tmp;
    }

    let step = Number(raw.step);
    if (!Number.isFinite(step) || step <= 0) step = 1;
    const decimals = getStepDecimals(step);
    const roundedStep = roundToDecimals(step, decimals);
    step = roundedStep > 0 ? roundedStep : step;

    let value = Number(raw.value);
    if (!Number.isFinite(value)) value = min;
    if (value < min) value = min;
    if (value > max) value = max;
    value = roundToDecimals(value, decimals);

    const key = raw.key != null ? String(raw.key) : '';
    const label = raw.label != null ? String(raw.label) : key;
    const unit = raw.unit != null ? String(raw.unit) : '';

    return {
      key,
      label,
      min,
      max,
      step,
      value,
      unit,
    };
  }

  function sanitizeInline(str) {
    return String(str == null ? '' : str)
      .replace(/[\r\n]+/g, ' ')
      .replace(/`/g, '')
      .trim();
  }

  function safeJsonStringify(obj) {
    const ancestors = [];
    const raw = JSON.stringify(
      obj,
      function (_key, value) {
        if (typeof value === 'bigint') return value.toString();
        if (value !== null && typeof value === 'object') {
          while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
            ancestors.pop();
          }
          if (ancestors.indexOf(value) !== -1) {
            return '[Circular]';
          }
          ancestors.push(value);
        }
        return value;
      },
      2
    );
    return String(raw || '{}').replace(/```/g, '\\u0060\\u0060\\u0060');
  }

  function shouldMountByQuery(onlyWhenQuery, search) {
    if (!onlyWhenQuery) return true;
    const key = onlyWhenQuery === true ? 'vibe' : String(onlyWhenQuery);
    const rawSearch = search !== undefined
      ? (typeof search === 'string' ? search : '')
      : (typeof window !== 'undefined' && window.location ? String(window.location.search || '') : '');
    const params = new URLSearchParams(rawSearch);
    if (!params.has(key)) return false;
    const val = (params.get(key) || '').trim().toLowerCase();
    return val !== '0' && val !== 'false';
  }

  function computeSnapshotLabel(snap, presets) {
    const list = Array.isArray(presets) ? presets : [];
    const presetObj = snap.presetId != null ? list.find((p) => p && p.id === snap.presetId) : null;
    if (presetObj && !snap.modified) {
      return sanitizeInline(presetObj.label) || sanitizeInline(presetObj.id) || '默认';
    }
    const baseObj = snap.basePresetId != null ? list.find((p) => p && p.id === snap.basePresetId) : null;
    if (baseObj) {
      const baseName = sanitizeInline(baseObj.label) || sanitizeInline(baseObj.id) || '默认';
      return `${baseName}（已微调）`;
    }
    return '初始态';
  }

  function createStore(config) {
    const safeCfg = isPlainObject(config) ? config : {};
    const presets = Array.isArray(safeCfg.presets)
      ? safeCfg.presets.filter((p) => isPlainObject(p) && p.id != null)
      : [];
    const knobs = Array.isArray(safeCfg.knobs)
      ? safeCfg.knobs
          .filter((k) => isPlainObject(k) && k.key != null && isSafeKey(String(k.key)))
          .map(normalizeKnob)
      : [];
    const toggles = Array.isArray(safeCfg.toggles)
      ? safeCfg.toggles.filter((t) => isPlainObject(t) && t.key != null && isSafeKey(String(t.key)))
      : [];

    const knobMap = Object.create(null);
    knobs.forEach((k) => {
      knobMap[k.key] = k;
    });

    function normalizeKnobValue(key, rawVal) {
      const k = knobMap[key];
      if (!k) return rawVal;
      const num = Number(rawVal);
      if (!Number.isFinite(num)) return k.value;
      const clamped = Math.min(k.max, Math.max(k.min, num));
      return roundToDecimals(clamped, getStepDecimals(k.step));
    }

    function buildDefaultValues() {
      const vals = {};
      knobs.forEach((k) => {
        safeSet(vals, k.key, k.value);
      });
      return vals;
    }

    function buildDefaultToggles() {
      const togs = {};
      toggles.forEach((t) => {
        safeSet(togs, String(t.key), Boolean(t.value));
      });
      return togs;
    }

    function buildSnapshotForPreset(preset) {
      const values = buildDefaultValues();
      const togs = buildDefaultToggles();
      if (preset) {
        if (isPlainObject(preset.values)) {
          Object.keys(preset.values).forEach((key) => {
            if (!isSafeKey(key)) return;
            const v = preset.values[key];
            if (knobMap[key] && typeof v === 'number' && Number.isFinite(v)) {
              safeSet(values, key, normalizeKnobValue(key, v));
            } else {
              safeSet(values, key, deepClone(v));
            }
          });
        }
        if (isPlainObject(preset.toggles)) {
          Object.keys(preset.toggles).forEach((key) => {
            if (!isSafeKey(key)) return;
            safeSet(togs, key, Boolean(preset.toggles[key]));
          });
        }
      }
      const id = preset ? preset.id : null;
      return {
        presetId: id,
        basePresetId: id,
        modified: false,
        values,
        toggles: togs,
      };
    }

    function cloneSnapshot(snap) {
      return {
        presetId: snap.presetId,
        basePresetId: snap.basePresetId,
        modified: Boolean(snap.modified),
        values: deepClone(snap.values),
        toggles: deepClone(snap.toggles),
      };
    }

    let initialPresetObj = null;
    if (safeCfg.initialPreset != null) {
      initialPresetObj = presets.find((p) => p.id === safeCfg.initialPreset) || null;
    }
    if (!initialPresetObj && presets.length > 0) {
      initialPresetObj = presets[0];
    }

    let work = buildSnapshotForPreset(initialPresetObj);
    const initialSnapshot = cloneSnapshot(work);
    let slotA = cloneSnapshot(work);
    let slotALabel = computeSnapshotLabel(slotA, presets);
    let activeSlot = 'B';

    function getState() {
      const current = activeSlot === 'A' && slotA ? slotA : work;
      return {
        presetId: current.presetId,
        basePresetId: current.basePresetId,
        modified: Boolean(current.modified),
        values: deepClone(current.values),
        toggles: deepClone(current.toggles),
        ab: {
          activeSlot,
          slotALabel,
          hasSlotA: Boolean(slotA),
        },
      };
    }

    function selectPreset(id) {
      const p = presets.find((item) => item.id === id);
      if (!p) return getState();
      if (activeSlot === 'A') activeSlot = 'B';
      work = buildSnapshotForPreset(p);
      return getState();
    }

    function setKnob(key, val) {
      if (!isSafeKey(key)) return getState();
      if (activeSlot === 'A') activeSlot = 'B';
      if (knobMap[key]) {
        const num = Number(val);
        if (!Number.isFinite(num)) return getState();
        safeSet(work.values, key, normalizeKnobValue(key, num));
      } else {
        safeSet(work.values, key, deepClone(val));
      }
      work.presetId = null;
      work.modified = true;
      return getState();
    }

    function setToggle(key, bool) {
      if (!isSafeKey(key)) return getState();
      if (activeSlot === 'A') activeSlot = 'B';
      safeSet(work.toggles, key, Boolean(bool));
      work.presetId = null;
      work.modified = true;
      return getState();
    }

    function saveSlotA() {
      const visible = activeSlot === 'A' && slotA ? slotA : work;
      slotA = cloneSnapshot(visible);
      work = cloneSnapshot(visible);
      slotALabel = computeSnapshotLabel(slotA, presets);
      activeSlot = 'B';
      return getState();
    }

    function toggleAB() {
      if (!slotA) return getState();
      activeSlot = activeSlot === 'B' ? 'A' : 'B';
      return getState();
    }

    function reset() {
      work = cloneSnapshot(initialSnapshot);
      activeSlot = 'B';
      return getState();
    }

    return {
      getState,
      selectPreset,
      setKnob,
      setToggle,
      saveSlotA,
      toggleAB,
      reset,
      _meta: { presets, knobs, toggles },
    };
  }

  function formatAgentSpec(config, state) {
    const safeCfg = isPlainObject(config) ? config : {};
    const safeState = isPlainObject(state) ? state : {};
    const presets = Array.isArray(safeCfg.presets) ? safeCfg.presets : [];

    const cleanTarget = sanitizeInline(safeCfg.target) || sanitizeInline(safeCfg.title) || 'Prototype';
    const presetObj = safeState.presetId != null
      ? presets.find((p) => p && p.id === safeState.presetId)
      : null;
    const basePresetObj = safeState.basePresetId != null
      ? presets.find((p) => p && p.id === safeState.basePresetId)
      : null;

    let baseLabel;
    if (presetObj && !safeState.modified) {
      baseLabel = sanitizeInline(presetObj.label) || sanitizeInline(presetObj.id) || '默认';
    } else if (basePresetObj) {
      const cleanBase = sanitizeInline(basePresetObj.label) || sanitizeInline(basePresetObj.id) || '默认';
      baseLabel = `${cleanBase}（已微调）`;
    } else {
      baseLabel = '自定义微调';
    }

    if (typeof safeCfg.formatSpec === 'function') {
      try {
        const custom = safeCfg.formatSpec(safeState, {
          sanitizeInline,
          safeJsonStringify,
          baseLabel,
        });
        if (typeof custom === 'string' && custom.trim().length > 0) {
          return custom;
        }
      } catch (_) {
        // Fall back to default spec formatting on user hook errors
      }
    }

    const payload = {
      target: cleanTarget,
      preset: presetObj && !safeState.modified ? presetObj.id : 'custom',
      basePreset: basePresetObj ? basePresetObj.id : (presetObj ? presetObj.id : null),
      modified: Boolean(safeState.modified),
      values: isPlainObject(safeState.values) ? safeState.values : {},
      toggles: isPlainObject(safeState.toggles) ? safeState.toggles : {},
    };

    if (typeof safeCfg.getExtraSpec === 'function') {
      try {
        const extra = safeCfg.getExtraSpec(safeState);
        if (isPlainObject(extra)) {
          payload.extra = extra;
        }
      } catch (_) {
        // Ignore user callback errors when formatting spec
      }
    }

    const jsonText = safeJsonStringify(payload);

    const lines = [
      `[VibeHUD 锁定参数 · ${cleanTarget}]`,
      `基准气质包: ${baseLabel}`,
      '```json',
      jsonText,
      '```',
      '请把以上参数写死回正式代码，并移除临时 VibeHUD 面板。',
    ];
    return lines.join('\n');
  }

  function buildStylesText() {
    return `
      :host {
        all: initial;
        position: fixed;
        top: 16px;
        right: 16px;
        z-index: 2147483647;
        display: block;
      }
      *, *::before, *::after {
        box-sizing: border-box;
      }
      .vh-root {
        width: 318px;
        max-width: calc(100vw - 32px);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 13px;
        line-height: 1.4;
        color: #eef1f6;
        background: rgba(20, 23, 31, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.44);
        backdrop-filter: blur(10px);
        overflow: hidden;
        user-select: none;
      }
      .vh-root.vh-collapsed {
        width: auto;
      }
      .vh-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.09);
        background: rgba(255, 255, 255, 0.03);
      }
      .vh-root.vh-collapsed .vh-header {
        border-bottom: none;
      }
      .vh-title {
        font-weight: 600;
        font-size: 13px;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .vh-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #e5a93c;
        display: inline-block;
        flex-shrink: 0;
      }
      .vh-header-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .vh-btn-icon {
        background: rgba(255, 255, 255, 0.08);
        color: #cfd6e4;
        border: none;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 12px;
        cursor: pointer;
        font-family: inherit;
      }
      .vh-btn-icon:hover {
        background: rgba(255, 255, 255, 0.16);
        color: #fff;
      }
      .vh-body {
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 11px;
        max-height: calc(100vh - 96px);
        overflow-y: auto;
      }
      .vh-root.vh-collapsed .vh-body {
        display: none;
      }
      .vh-ab-bar {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .vh-ab-btn {
        background: rgba(255, 255, 255, 0.06);
        color: #d6dceb;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 7px;
        padding: 5px 8px;
        font-size: 11px;
        cursor: pointer;
        font-family: inherit;
        transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
        white-space: nowrap;
      }
      .vh-ab-btn:hover {
        border-color: rgba(229, 169, 60, 0.65);
        color: #fff;
      }
      .vh-ab-btn.vh-ab-toggle {
        flex: 1;
        text-align: center;
      }
      .vh-ab-btn.vh-ab-viewing-a {
        background: rgba(56, 189, 248, 0.22);
        border-color: rgba(56, 189, 248, 0.72);
        color: #e0f2fe;
        font-weight: 600;
      }
      .vh-section-label {
        font-size: 11px;
        letter-spacing: 0.04em;
        color: #93a0b6;
        margin-bottom: 6px;
      }
      .vh-presets {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .vh-pill {
        background: rgba(255, 255, 255, 0.06);
        color: #d6dceb;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 7px;
        padding: 5px 9px;
        font-size: 12px;
        cursor: pointer;
        font-family: inherit;
        transition: all 0.12s ease;
      }
      .vh-pill:hover {
        border-color: rgba(229, 169, 60, 0.6);
      }
      .vh-pill.vh-active {
        background: #e5a93c;
        color: #16140f;
        border-color: #e5a93c;
        font-weight: 600;
      }
      .vh-pill.vh-base-modified {
        border-color: rgba(229, 169, 60, 0.55);
        border-style: dashed;
      }
      .vh-knobs {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .vh-knob-row {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .vh-knob-head {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
      }
      .vh-knob-val {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        color: #e5a93c;
      }
      .vh-range {
        width: 100%;
        margin: 0;
        accent-color: #e5a93c;
        cursor: pointer;
      }
      .vh-toggles {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .vh-toggle-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 8px;
        border-radius: 7px;
        background: rgba(255, 255, 255, 0.04);
        font-size: 12px;
        cursor: pointer;
      }
      .vh-toggle-row input {
        accent-color: #e5a93c;
        cursor: pointer;
      }
      .vh-actions {
        display: flex;
        gap: 8px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.09);
      }
      .vh-lock-btn {
        flex: 1;
        background: #e5a93c;
        color: #16140f;
        border: none;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        font-family: inherit;
      }
      .vh-lock-btn:hover {
        filter: brightness(1.06);
      }
      .vh-toast {
        font-size: 11px;
        color: #6ee7b7;
        min-height: 15px;
      }
    `;
  }

  function mount(config) {
    const safeCfg = isPlainObject(config) ? config : {};
    const store = createStore(safeCfg);
    const { presets, knobs, toggles } = store._meta;

    function emit() {
      if (typeof safeCfg.onChange === 'function') {
        safeCfg.onChange(store.getState());
      }
    }

    const canMountDom = typeof document !== 'undefined' && Boolean(document.body);
    if (!shouldMountByQuery(safeCfg.onlyWhenQuery) || !canMountDom) {
      if (safeCfg.applyOnHidden !== false) {
        emit();
      }
      return {
        mounted: false,
        getState: () => store.getState(),
        exportSpec: () => formatAgentSpec(safeCfg, store.getState()),
        selectPreset: (id) => {
          const st = store.selectPreset(id);
          emit();
          return st;
        },
        setKnob: (key, val) => {
          const st = store.setKnob(key, val);
          emit();
          return st;
        },
        setToggle: (key, bool) => {
          const st = store.setToggle(key, bool);
          emit();
          return st;
        },
        reset: () => {
          const st = store.reset();
          emit();
          return st;
        },
        saveSlotA: () => {
          const st = store.saveSlotA();
          emit();
          return st;
        },
        toggleAB: () => {
          const st = store.toggleAB();
          emit();
          return st;
        },
        destroy: () => {},
      };
    }

    const host = document.createElement('div');
    host.setAttribute('data-vibe-hud-host', '');
    const supportsShadow = typeof host.attachShadow === 'function';
    const mountRoot = supportsShadow ? host.attachShadow({ mode: 'open' }) : host;

    if (!supportsShadow) {
      host.style.position = 'fixed';
      host.style.top = '16px';
      host.style.right = '16px';
      host.style.zIndex = '2147483647';
    }

    const cssText = buildStylesText();
    let styleInjected = false;
    if (
      supportsShadow &&
      typeof CSSStyleSheet === 'function' &&
      CSSStyleSheet.prototype &&
      typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
      'adoptedStyleSheets' in mountRoot
    ) {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(cssText);
        mountRoot.adoptedStyleSheets = [sheet];
        styleInjected = true;
      } catch (_) {
        styleInjected = false;
      }
    }
    if (!styleInjected) {
      const style = document.createElement('style');
      style.textContent = cssText;
      mountRoot.appendChild(style);
    }

    const root = document.createElement('div');
    root.className = 'vh-root';

    // Isolate HUD keyboard & pointer events from host app/game
    ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'click'].forEach((evtName) => {
      root.addEventListener(evtName, (e) => {
        e.stopPropagation();
        if (evtName === 'keydown' && e.key === 'Escape') {
          const active = (supportsShadow && mountRoot.activeElement) || document.activeElement;
          if (active && typeof active.blur === 'function') {
            active.blur();
          }
        }
      });
    });

    // Header
    const header = document.createElement('div');
    header.className = 'vh-header';
    const title = document.createElement('div');
    title.className = 'vh-title';
    const dot = document.createElement('span');
    dot.className = 'vh-dot';
    const titleText = document.createElement('span');
    titleText.textContent = safeCfg.title || '验光仪 VibeHUD';
    title.append(dot, titleText);

    const headerActions = document.createElement('div');
    headerActions.className = 'vh-header-actions';

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'vh-btn-icon';
    collapseBtn.textContent = '收起';
    collapseBtn.addEventListener('click', () => {
      const collapsed = root.classList.toggle('vh-collapsed');
      collapseBtn.textContent = collapsed ? '展开验光' : '收起';
      collapseBtn.blur();
    });
    headerActions.appendChild(collapseBtn);

    let destroyed = false;
    let toastTimer = null;
    function destroyHud() {
      if (destroyed) return;
      destroyed = true;
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      host.remove();
    }

    if (typeof safeCfg.onClose === 'function') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'vh-btn-icon';
      closeBtn.textContent = '退出';
      closeBtn.title = '退出验光仪并恢复原状';
      closeBtn.addEventListener('click', () => {
        destroyHud();
        try {
          safeCfg.onClose();
        } catch (_) {
          // Ignore close hook errors
        }
      });
      headerActions.appendChild(closeBtn);
    }

    header.append(title, headerActions);

    const body = document.createElement('div');
    body.className = 'vh-body';

    const knobInputs = Object.create(null);
    const knobReadouts = Object.create(null);
    const toggleInputs = Object.create(null);
    const presetButtons = Object.create(null);

    const toast = document.createElement('div');
    toast.className = 'vh-toast';

    function showToast(msg, ms) {
      toast.textContent = msg;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toast.textContent = '';
        toastTimer = null;
      }, ms || 2600);
    }

    // Compact A/B + Reset bar
    const abBar = document.createElement('div');
    abBar.className = 'vh-ab-bar';

    const saveABtn = document.createElement('button');
    saveABtn.type = 'button';
    saveABtn.className = 'vh-ab-btn';
    saveABtn.textContent = '定格 A';
    saveABtn.title = '将当前可见参数定格为对比基准 A';

    const toggleABBtn = document.createElement('button');
    toggleABBtn.type = 'button';
    toggleABBtn.className = 'vh-ab-btn vh-ab-toggle';
    toggleABBtn.textContent = 'A/B: 看 B';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'vh-ab-btn';
    resetBtn.textContent = '重置';
    resetBtn.title = '恢复挂载时的初始参数';

    abBar.append(saveABtn, toggleABBtn, resetBtn);
    body.appendChild(abBar);

    function syncUI() {
      const st = store.getState();
      Object.keys(presetButtons).forEach((id) => {
        const btn = presetButtons[id];
        btn.classList.toggle('vh-active', id === String(st.presetId));
        btn.classList.toggle(
          'vh-base-modified',
          Boolean(st.modified && id === String(st.basePresetId) && id !== String(st.presetId))
        );
      });
      knobs.forEach((k) => {
        const val = st.values[k.key];
        if (knobInputs[k.key]) knobInputs[k.key].value = String(val);
        if (knobReadouts[k.key]) knobReadouts[k.key].textContent = `${val}${k.unit}`;
      });
      toggles.forEach((t) => {
        const key = String(t.key);
        if (toggleInputs[key]) toggleInputs[key].checked = Boolean(st.toggles[key]);
      });

      const viewingA = st.ab.activeSlot === 'A';
      toggleABBtn.classList.toggle('vh-ab-viewing-a', viewingA);
      toggleABBtn.textContent = viewingA ? 'A/B: 正看 A（切回 B）' : 'A/B: 正看 B（切看 A）';
      toggleABBtn.title = `基准 A：${st.ab.slotALabel}`;
    }

    saveABtn.addEventListener('click', () => {
      const st = store.saveSlotA();
      syncUI();
      emit();
      showToast(`已定格为基准 A（${st.ab.slotALabel}）`, 2200);
      saveABtn.blur();
    });

    toggleABBtn.addEventListener('click', () => {
      store.toggleAB();
      syncUI();
      emit();
      toggleABBtn.blur();
    });

    resetBtn.addEventListener('click', () => {
      store.reset();
      syncUI();
      emit();
      showToast('已重置为初始参数', 2000);
      resetBtn.blur();
    });

    // Presets
    if (presets.length > 0) {
      const sec = document.createElement('div');
      const lbl = document.createElement('div');
      lbl.className = 'vh-section-label';
      lbl.textContent = '① 先选最顺手的气质包（看货表态）';
      const wrap = document.createElement('div');
      wrap.className = 'vh-presets';

      presets.forEach((p) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vh-pill';
        btn.textContent = p.label != null ? String(p.label) : String(p.id);
        if (p.tagline) btn.title = String(p.tagline);
        btn.addEventListener('click', () => {
          store.selectPreset(p.id);
          syncUI();
          emit();
          btn.blur();
        });
        presetButtons[String(p.id)] = btn;
        wrap.appendChild(btn);
      });

      sec.append(lbl, wrap);
      body.appendChild(sec);
    }

    // Knobs
    if (knobs.length > 0) {
      const sec = document.createElement('div');
      const lbl = document.createElement('div');
      lbl.className = 'vh-section-label';
      lbl.textContent = '② 微调关键旋钮';
      const wrap = document.createElement('div');
      wrap.className = 'vh-knobs';

      knobs.forEach((k) => {
        const row = document.createElement('div');
        row.className = 'vh-knob-row';
        const head = document.createElement('div');
        head.className = 'vh-knob-head';
        const nameSpan = document.createElement('span');
        nameSpan.textContent = k.label;
        const valSpan = document.createElement('span');
        valSpan.className = 'vh-knob-val';
        head.append(nameSpan, valSpan);

        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'vh-range';
        input.min = String(k.min);
        input.max = String(k.max);
        input.step = String(k.step);
        input.value = String(k.value);

        let pointerDragging = false;
        function endPointerDrag() {
          if (!pointerDragging) return;
          pointerDragging = false;
          input.blur();
        }
        input.addEventListener('pointerdown', () => {
          pointerDragging = true;
          if (typeof window !== 'undefined') {
            window.addEventListener('pointerup', endPointerDrag, { once: true });
            window.addEventListener('pointercancel', endPointerDrag, { once: true });
          }
        });
        input.addEventListener('mousedown', () => {
          if (pointerDragging) return;
          pointerDragging = true;
          if (typeof window !== 'undefined') {
            window.addEventListener('mouseup', endPointerDrag, { once: true });
          }
        });
        input.addEventListener('pointerup', endPointerDrag);
        input.addEventListener('mouseup', endPointerDrag);
        input.addEventListener('change', () => {
          if (pointerDragging) endPointerDrag();
        });

        input.addEventListener('input', () => {
          store.setKnob(k.key, Number(input.value));
          syncUI();
          emit();
        });

        knobInputs[k.key] = input;
        knobReadouts[k.key] = valSpan;
        row.append(head, input);
        wrap.appendChild(row);
      });

      sec.append(lbl, wrap);
      body.appendChild(sec);
    }

    // Diagnostic toggles
    if (toggles.length > 0) {
      const sec = document.createElement('div');
      const lbl = document.createElement('div');
      lbl.className = 'vh-section-label';
      lbl.textContent = '③ 觉得怪？反向排查开关';
      const wrap = document.createElement('div');
      wrap.className = 'vh-toggles';

      toggles.forEach((t) => {
        const key = String(t.key);
        const row = document.createElement('label');
        row.className = 'vh-toggle-row';
        const text = document.createElement('span');
        text.textContent = t.label != null ? String(t.label) : key;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.addEventListener('change', () => {
          store.setToggle(key, cb.checked);
          syncUI();
          emit();
        });
        cb.addEventListener('click', (e) => {
          if (e.detail > 0) cb.blur();
        });
        row.addEventListener('click', (e) => {
          if (e.detail > 0) {
            cb.blur();
            if (typeof queueMicrotask === 'function') {
              queueMicrotask(() => cb.blur());
            }
          }
        });
        toggleInputs[key] = cb;
        row.append(text, cb);
        wrap.appendChild(row);
      });

      sec.append(lbl, wrap);
      body.appendChild(sec);
    }

    // Actions & Toast
    const actions = document.createElement('div');
    actions.className = 'vh-actions';
    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'vh-lock-btn';
    lockBtn.textContent = '锁定并复制给 Agent';

    lockBtn.addEventListener('click', async () => {
      const st = store.getState();
      const spec = formatAgentSpec(safeCfg, st);
      try {
        if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(spec);
          showToast('已复制精确参数！直接粘贴回 Agent 对话即可锁定。', 3200);
        } else {
          throw new Error('clipboard unavailable');
        }
      } catch (_) {
        window.prompt('复制以下参数粘贴给 Agent：', spec);
        showToast('已弹出参数框，复制粘贴给 Agent 即可。', 3200);
      }
      if (typeof safeCfg.onLock === 'function') {
        safeCfg.onLock(spec, st);
      }
      lockBtn.blur();
    });

    actions.appendChild(lockBtn);
    body.append(actions, toast);
    root.append(header, body);
    mountRoot.appendChild(root);
    document.body.appendChild(host);

    syncUI();
    emit();

    return {
      mounted: true,
      host,
      getState: () => store.getState(),
      exportSpec: () => formatAgentSpec(safeCfg, store.getState()),
      selectPreset: (id) => {
        const st = store.selectPreset(id);
        syncUI();
        emit();
        return st;
      },
      setKnob: (key, val) => {
        const st = store.setKnob(key, val);
        syncUI();
        emit();
        return st;
      },
      setToggle: (key, bool) => {
        const st = store.setToggle(key, bool);
        syncUI();
        emit();
        return st;
      },
      reset: () => {
        const st = store.reset();
        syncUI();
        emit();
        return st;
      },
      saveSlotA: () => {
        const st = store.saveSlotA();
        syncUI();
        emit();
        return st;
      },
      toggleAB: () => {
        const st = store.toggleAB();
        syncUI();
        emit();
        return st;
      },
      destroy: destroyHud,
    };
  }

  return {
    mount,
    createStore,
    formatAgentSpec,
    normalizeKnob,
    shouldMountByQuery,
  };
});
