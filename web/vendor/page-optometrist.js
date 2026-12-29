/**
 * PageOptometrist v3.0 - Zero-dependency universal live web visual optometrist.
 * UMD build for browser <script> and Node require().
 * Works with VibeHUD v2.1 to restyle any web page in real time via CSS variables +
 * CSP-safe adoptedStyleSheets, clean up without a trace on destroy(), and export a
 * high-entropy visual refactor spec for Coding Agents.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.PageOptometrist = factory(root);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function isSafeKey(key) {
    return typeof key === 'string' && key.length > 0 && !DANGEROUS_KEYS.has(key);
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val) &&
      Object.prototype.toString.call(val) === '[object Object]';
  }

  function sanitizeInline(str) {
    return String(str == null ? '' : str)
      .replace(/[\r\n]+/g, ' ')
      .replace(/`/g, '')
      .trim();
  }

  function sanitizeSelector(sel) {
    return String(sel == null ? '' : sel)
      .replace(/[{};<>@\r\n]/g, '')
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

  function round3(n) {
    const r = Math.round(n * 1000) / 1000;
    return r === 0 ? 0 : r;
  }

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return null;
    let clean = hex.trim();
    const m3 = clean.match(/^#([0-9a-f]{3})$/i);
    if (m3) {
      clean = '#' + m3[1].split('').map((ch) => ch + ch).join('');
    }
    const m6 = clean.match(/^#([0-9a-f]{6})$/i);
    if (!m6) return null;
    const num = parseInt(m6[1], 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }

  function inferIsDark(bgHex) {
    const rgb = hexToRgb(bgHex);
    if (!rgb) return true;
    const [r, g, b] = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum < 0.35;
  }

  /* PAGE_OPTOMETRIST_SPEC_START */
  const DEFAULT_SPEC = {
    version: '3.0.0',
    domain: 'web-design',
    title: '网页视觉与风格气质',
    description: '通用网页视觉「感觉词 → 实时 CSS 旋钮」词典、6 套 WCAG AA 流派预设与 4 项反向排查开关',
    feelWordMap: {
      '太土': {
        knobs: ['radius', 'density', 'borderAlpha', 'shadowStrength'],
        direction: '收敛全站主色为单一克制强调色，弱化粗边框与过重投影，拉开留白与字号层级',
        diagnosticSwitches: ['hideDecor', 'softBorders'],
      },
      '呼吸感': {
        knobs: ['density', 'fontSize', 'shadowStrength'],
        direction: '调高空间呼吸密度系数（1.05x-1.25x），适度放宽基础字号与面板内边距，降低同屏压迫',
        diagnosticSwitches: ['softBorders', 'singleColumn'],
      },
      '高级感': {
        knobs: ['borderAlpha', 'shadowStrength', 'radius', 'density'],
        direction: '用低噪表面亮度分层与微弱边框替代生硬分割线，收敛高饱和装饰元素',
        diagnosticSwitches: ['hideDecor', 'softBorders'],
      },
      '专业工具感': {
        knobs: ['density', 'radius', 'borderAlpha', 'fontSize'],
        direction: '收紧空间密度（0.85x-0.95x）、小圆角（2-8px）、清晰 1px 边框与低投影，让数据与操作区优先',
        diagnosticSwitches: ['flatSharp'],
      },
      '压抑/太挤': {
        knobs: ['density', 'splitRatio', 'fontSize'],
        direction: '增大密度留白系数并调整主栏占比，必要时切单栏专注流消除双栏挤压感',
        diagnosticSwitches: ['singleColumn', 'softBorders'],
      },
      'AI味/廉价渐变': {
        knobs: ['shadowStrength', 'borderAlpha', 'radius'],
        direction: '去除过度发光投影与冗余花哨徽章，改用纯平或克制的单色表面层次',
        diagnosticSwitches: ['hideDecor', 'flatSharp'],
      },
      '太花哨': {
        knobs: ['borderAlpha', 'shadowStrength', 'radius'],
        direction: '隐藏次要副标题、装饰徽章与冗余点缀，降低视觉噪音并收敛边框与阴影',
        diagnosticSwitches: ['hideDecor', 'flatSharp', 'softBorders'],
      },
    },
    knobs: [
      { key: 'density', label: '空间呼吸感（密度）', min: 0.75, max: 1.4, step: 0.05, value: 1, unit: 'x' },
      { key: 'radius', label: '圆角半径', min: 0, max: 20, step: 2, value: 10, unit: 'px' },
      { key: 'fontSize', label: '基础字号', min: 12, max: 17, step: 0.5, value: 14, unit: 'px' },
      { key: 'borderAlpha', label: '边框存在感', min: 0, max: 45, step: 3, value: 16, unit: '%' },
      { key: 'shadowStrength', label: '投影强度', min: 0, max: 40, step: 2, value: 24, unit: '%' },
      { key: 'splitRatio', label: '主栏占比', min: 45, max: 75, step: 5, value: 60, unit: '%' },
    ],
    toggles: [
      { key: 'hideDecor', label: '隐藏装饰副标/徽章（排查太花哨）', value: false },
      { key: 'softBorders', label: '弱化生硬边框（用微弱层级替代）', value: false },
      { key: 'flatSharp', label: '纯平锐利模式（去投影 + 0 圆角）', value: false },
      { key: 'singleColumn', label: '单栏专注流（收起双栏压迫感）', value: false },
    ],
    presets: [
      {
        id: 'studio-dark',
        label: '剪辑室暗金',
        tagline: '低噪深灰表面分层 + 暖金单一强调色 + 专业工作台质感',
        values: {
          bg: '#111318',
          surface: '#191c24',
          surfaceSubtle: '#151820',
          surfaceElevated: '#20242f',
          text: '#eef1f6',
          muted: '#9aa3b2',
          accent: '#e5a93c',
          accentText: '#111318',
          isDark: true,
          maxWidth: 1360,
          density: 1,
          radius: 10,
          fontSize: 14,
          borderAlpha: 16,
          shadowStrength: 24,
          splitRatio: 60,
        },
        toggles: {
          hideDecor: false,
          softBorders: false,
          flatSharp: false,
          singleColumn: false,
        },
      },
      {
        id: 'linear-slate',
        label: 'Linear 冷灰极客',
        tagline: '冷灰深底 + 靛蓝微光点缀 + 克制低噪现代工具感',
        values: {
          bg: '#0c0e12',
          surface: '#14171f',
          surfaceSubtle: '#10131a',
          surfaceElevated: '#1c202b',
          text: '#edf0f7',
          muted: '#949eb3',
          accent: '#818cf8',
          accentText: '#0c0e12',
          isDark: true,
          maxWidth: 1320,
          density: 0.95,
          radius: 8,
          fontSize: 14,
          borderAlpha: 15,
          shadowStrength: 14,
          splitRatio: 60,
        },
        toggles: {
          hideDecor: false,
          softBorders: true,
          flatSharp: false,
          singleColumn: false,
        },
      },
      {
        id: 'warm-paper',
        label: '暖纸编辑',
        tagline: '克制米白纸面 + 墨黑排版 + 砖红点缀的柔和阅读感',
        values: {
          bg: '#f5f2eb',
          surface: '#fbf9f4',
          surfaceSubtle: '#efeae0',
          surfaceElevated: '#ffffff',
          text: '#1f1d1a',
          muted: '#635c53',
          accent: '#c04b2d',
          accentText: '#ffffff',
          isDark: false,
          maxWidth: 1280,
          density: 1.05,
          radius: 8,
          fontSize: 14.5,
          borderAlpha: 18,
          shadowStrength: 8,
          splitRatio: 60,
        },
        toggles: {
          hideDecor: false,
          softBorders: false,
          flatSharp: false,
          singleColumn: false,
        },
      },
      {
        id: 'swiss-contrast',
        label: '瑞士高对比',
        tagline: '高对比纯白网格 + 国际蓝 + 锐利秩序与极低阴影',
        values: {
          bg: '#f8fafc',
          surface: '#ffffff',
          surfaceSubtle: '#f1f5f9',
          surfaceElevated: '#ffffff',
          text: '#0f172a',
          muted: '#475569',
          accent: '#1d4ed8',
          accentText: '#ffffff',
          isDark: false,
          maxWidth: 1320,
          density: 1,
          radius: 4,
          fontSize: 14,
          borderAlpha: 24,
          shadowStrength: 4,
          splitRatio: 60,
        },
        toggles: {
          hideDecor: false,
          softBorders: false,
          flatSharp: false,
          singleColumn: false,
        },
      },
      {
        id: 'terminal-green',
        label: '终端绿黑客',
        tagline: '极窄紧凑密度 + 2px 锐角 + 零投影高信噪比命令行气质',
        values: {
          bg: '#090d0b',
          surface: '#101714',
          surfaceSubtle: '#0c120f',
          surfaceElevated: '#16201b',
          text: '#e2f2e9',
          muted: '#88a897',
          accent: '#22c55e',
          accentText: '#07120b',
          isDark: true,
          maxWidth: 1400,
          density: 0.85,
          radius: 2,
          fontSize: 13.5,
          borderAlpha: 24,
          shadowStrength: 0,
          splitRatio: 60,
        },
        toggles: {
          hideDecor: false,
          softBorders: false,
          flatSharp: false,
          singleColumn: false,
        },
      },
      {
        id: 'midnight-soft',
        label: '柔和午夜蓝',
        tagline: '舒展留白 + 柔和午夜蓝基底 + 天青点缀与圆润卡片',
        values: {
          bg: '#0f172a',
          surface: '#182338',
          surfaceSubtle: '#131c30',
          surfaceElevated: '#21304a',
          text: '#f1f5f9',
          muted: '#94a3b8',
          accent: '#38bdf8',
          accentText: '#0b1220',
          isDark: true,
          maxWidth: 1320,
          density: 1.15,
          radius: 14,
          fontSize: 14.5,
          borderAlpha: 12,
          shadowStrength: 22,
          splitRatio: 60,
        },
        toggles: {
          hideDecor: false,
          softBorders: true,
          flatSharp: false,
          singleColumn: false,
        },
      },
    ],
  };
  /* PAGE_OPTOMETRIST_SPEC_END */

  const CSS_VAR_ALIASES = {
    bg: ['--bg', '--background', '--bg-color', '--page-bg', '--color-bg'],
    surface: ['--surface', '--card-bg', '--panel-bg', '--surface-bg', '--color-surface'],
    surfaceSubtle: ['--surface-subtle', '--bg-subtle', '--surface-muted'],
    surfaceElevated: ['--surface-elevated', '--surface-hover', '--card-elevated'],
    text: ['--text', '--fg', '--text-color', '--color-text', '--foreground'],
    muted: ['--muted', '--text-muted', '--fg-muted', '--color-muted', '--subtext'],
    accent: ['--accent', '--primary', '--brand', '--color-accent', '--color-primary'],
    accentText: ['--accent-text', '--primary-text', '--on-accent', '--on-primary'],
    accentSoft: ['--accent-soft', '--primary-soft', '--accent-bg'],
    border: ['--border', '--border-color', '--line-color'],
    borderStrong: ['--border-strong', '--border-hover'],
    shadow: ['--shadow', '--card-shadow', '--elevation-shadow'],
    radius: ['--radius', '--border-radius', '--card-radius'],
    radiusSm: ['--radius-sm', '--radius-small'],
  };

  const DEFAULT_VAR_MAP = {
    bg: '--bg',
    surface: '--surface',
    surfaceSubtle: '--surface-subtle',
    surfaceElevated: '--surface-elevated',
    text: '--text',
    muted: '--muted',
    accent: '--accent',
    accentText: '--accent-text',
    accentSoft: '--accent-soft',
    border: '--border',
    borderStrong: '--border-strong',
    shadow: '--shadow',
    radius: '--radius',
    radiusSm: '--radius-sm',
  };

  const TOGGLE_DIRECTIVES = {
    hideDecor: '隐藏装饰性副标题、徽章与冗余点缀元素，降低页面视觉噪音',
    softBorders: '弱化生硬分割边框，改用低透明度细线与表面亮度分层区分区块',
    flatSharp: '切换为纯平锐利风格：圆角归零（0px）并彻底移除卡片投影（box-shadow: none）',
    singleColumn: '改为单栏专注流布局，取消多栏并排与侧栏吸顶压迫感',
  };

  function computeDerivedTokens(values, toggles) {
    const v = isPlainObject(values) ? values : {};
    const t = isPlainObject(toggles) ? toggles : {};

    const bg = typeof v.bg === 'string' && v.bg ? v.bg : '#111318';
    const surface = typeof v.surface === 'string' && v.surface ? v.surface : '#191c24';
    const surfaceSubtle = typeof v.surfaceSubtle === 'string' && v.surfaceSubtle ? v.surfaceSubtle : surface;
    const surfaceElevated = typeof v.surfaceElevated === 'string' && v.surfaceElevated ? v.surfaceElevated : surface;
    const text = typeof v.text === 'string' && v.text ? v.text : '#eef1f6';
    const muted = typeof v.muted === 'string' && v.muted ? v.muted : '#9aa3b2';
    const accent = typeof v.accent === 'string' && v.accent ? v.accent : '#e5a93c';
    const accentText = typeof v.accentText === 'string' && v.accentText ? v.accentText : '#111318';
    const isDark = typeof v.isDark === 'boolean' ? v.isDark : inferIsDark(bg);

    const accentRgb = hexToRgb(accent) || [229, 169, 60];
    const accentSoft = `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, ${isDark ? 0.15 : 0.12})`;

    const rawBorderAlpha = Number.isFinite(Number(v.borderAlpha)) ? Math.max(0, Math.min(100, Number(v.borderAlpha))) : 16;
    const effectiveBorderPct = t.softBorders ? rawBorderAlpha * 0.45 : rawBorderAlpha;
    const borderAlpha = round3(effectiveBorderPct / 100);
    const borderStrongAlpha = round3(Math.min(0.85, (effectiveBorderPct / 100) * 1.75));
    const borderRgb = isDark ? '154, 163, 178' : '90, 86, 78';
    const border = `rgba(${borderRgb}, ${borderAlpha})`;
    const borderStrong = `rgba(${borderRgb}, ${borderStrongAlpha})`;

    const rawRadius = Number.isFinite(Number(v.radius)) ? Math.max(0, Number(v.radius)) : 10;
    const effectiveRadius = t.flatSharp ? 0 : rawRadius;
    const effectiveRadiusSm = t.flatSharp ? 0 : Math.max(0, Math.round(effectiveRadius * 0.6));

    const rawShadow = Number.isFinite(Number(v.shadowStrength)) ? Math.max(0, Number(v.shadowStrength)) : 24;
    const effectiveShadowStrength = t.flatSharp ? 0 : rawShadow;
    let shadow = 'none';
    if (effectiveShadowStrength > 0) {
      const alpha = isDark
        ? round3(effectiveShadowStrength / 100)
        : round3((effectiveShadowStrength / 100) * 0.65);
      shadow = isDark
        ? `0 10px 28px rgba(0, 0, 0, ${alpha})`
        : `0 8px 24px rgba(15, 23, 42, ${alpha})`;
    }

    const density = Number.isFinite(Number(v.density)) && Number(v.density) > 0 ? Number(v.density) : 1;
    const fontSize = Number.isFinite(Number(v.fontSize)) && Number(v.fontSize) > 0 ? Number(v.fontSize) : 14;
    const splitRatio = Number.isFinite(Number(v.splitRatio))
      ? Math.min(85, Math.max(25, Number(v.splitRatio)))
      : 60;
    const maxWidth = Number.isFinite(Number(v.maxWidth)) && Number(v.maxWidth) >= 320
      ? Number(v.maxWidth)
      : 1360;

    return {
      bg,
      surface,
      surfaceSubtle,
      surfaceElevated,
      text,
      muted,
      accent,
      accentText,
      accentSoft,
      border,
      borderStrong,
      shadow,
      radius: `${effectiveRadius}px`,
      radiusSm: `${effectiveRadiusSm}px`,
      effectiveRadius,
      effectiveShadowStrength,
      density,
      fontSize,
      fontSizePx: `${fontSize}px`,
      splitRatio,
      maxWidth,
      maxWidthPx: `${maxWidth}px`,
      isDark,
    };
  }

  function detectCssVars(doc) {
    const targetDoc = doc !== undefined ? doc : (typeof document !== 'undefined' ? document : null);
    const detected = {};
    if (!targetDoc || !targetDoc.styleSheets) return detected;

    const foundProps = new Set();
    const sheets = targetDoc.styleSheets;
    for (let i = 0; i < sheets.length; i += 1) {
      let rules;
      try {
        rules = sheets[i].cssRules || sheets[i].rules;
      } catch (_) {
        continue;
      }
      if (!rules) continue;
      for (let j = 0; j < rules.length; j += 1) {
        const rule = rules[j];
        if (!rule || !rule.style) continue;
        const selectorText = String(rule.selectorText || '');
        if (!/(^|,|\s)(:root|html|\[data-theme)/i.test(selectorText)) continue;
        for (let k = 0; k < rule.style.length; k += 1) {
          const prop = rule.style[k];
          if (typeof prop === 'string' && prop.startsWith('--')) {
            foundProps.add(prop);
          }
        }
      }
    }

    Object.keys(CSS_VAR_ALIASES).forEach((semanticKey) => {
      const candidates = CSS_VAR_ALIASES[semanticKey];
      for (let i = 0; i < candidates.length; i += 1) {
        if (foundProps.has(candidates[i])) {
          detected[semanticKey] = candidates[i];
          break;
        }
      }
    });

    return detected;
  }

  function formatRefactorSpec(options, state, initialState) {
    const safeOpts = isPlainObject(options) ? options : {};
    const safeState = isPlainObject(state) ? state : {};
    const safeInit = isPlainObject(initialState) ? initialState : null;
    const presets = Array.isArray(safeOpts.presets) ? safeOpts.presets : DEFAULT_SPEC.presets;
    const knobs = Array.isArray(safeOpts.knobs) ? safeOpts.knobs : DEFAULT_SPEC.knobs;
    const togglesDef = Array.isArray(safeOpts.toggles) ? safeOpts.toggles : DEFAULT_SPEC.toggles;

    const cleanTarget = sanitizeInline(safeOpts.target) || sanitizeInline(safeOpts.title) || 'WebPage';
    const presetObj = safeState.presetId != null
      ? presets.find((p) => p && p.id === safeState.presetId)
      : null;
    const basePresetObj = safeState.basePresetId != null
      ? presets.find((p) => p && p.id === safeState.basePresetId)
      : null;

    let directionLabel;
    let directionTagline = '';
    if (presetObj && !safeState.modified) {
      directionLabel = sanitizeInline(presetObj.label) || sanitizeInline(presetObj.id) || '默认';
      directionTagline = sanitizeInline(presetObj.tagline || '');
    } else if (basePresetObj) {
      const baseName = sanitizeInline(basePresetObj.label) || sanitizeInline(basePresetObj.id) || '默认';
      directionLabel = `${baseName}（已微调）`;
      directionTagline = sanitizeInline(basePresetObj.tagline || '');
    } else {
      directionLabel = '自定义视觉配置';
    }

    const values = isPlainObject(safeState.values) ? safeState.values : {};
    const toggles = isPlainObject(safeState.toggles) ? safeState.toggles : {};
    const derived = computeDerivedTokens(values, toggles);

    // 1) A/B comparison record
    const ab = isPlainObject(safeState.ab) ? safeState.ab : null;
    const abLine = ab && ab.hasSlotA
      ? `已定格基准 A「${sanitizeInline(ab.slotALabel) || '初始态'}」，当前锁定为槽位 ${ab.activeSlot === 'A' ? 'A' : 'B'}`
      : '未进行 A/B 分槽对比';

    // 2) Explicit diff against initialState
    const diffLines = [];
    if (safeInit) {
      const initPresetId = safeInit.presetId || safeInit.basePresetId;
      const curPresetId = safeState.presetId || safeState.basePresetId;
      if (initPresetId && curPresetId && initPresetId !== curPresetId) {
        const initPreset = presets.find((p) => p && p.id === initPresetId);
        const initName = initPreset ? sanitizeInline(initPreset.label || initPreset.id) : sanitizeInline(initPresetId);
        diffLines.push(`- 视觉流派切换：${initName} -> ${directionLabel}`);
      }

      const initVals = isPlainObject(safeInit.values) ? safeInit.values : {};
      knobs.forEach((k) => {
        if (!k || !k.key) return;
        const oldVal = initVals[k.key];
        const newVal = values[k.key];
        if (oldVal !== undefined && newVal !== undefined && oldVal !== newVal) {
          const unit = sanitizeInline(k.unit || '');
          const cleanKey = sanitizeInline(k.key);
          const cleanLabel = sanitizeInline(k.label || k.key);
          const cleanOld = sanitizeInline(oldVal);
          const cleanNew = sanitizeInline(newVal);
          diffLines.push(`- ${cleanLabel} (${cleanKey})：${cleanOld}${unit} -> ${cleanNew}${unit}`);
        }
      });

      const initTogs = isPlainObject(safeInit.toggles) ? safeInit.toggles : {};
      togglesDef.forEach((t) => {
        if (!t || !t.key) return;
        const oldBool = Boolean(initTogs[t.key]);
        const newBool = Boolean(toggles[t.key]);
        if (oldBool !== newBool) {
          const cleanKey = sanitizeInline(t.key);
          const cleanLabel = sanitizeInline(t.label || t.key);
          diffLines.push(`- 排查开关 ${cleanLabel} (${cleanKey})：${oldBool ? '开' : '关'} -> ${newBool ? '开' : '关'}`);
        }
      });
    }
    if (diffLines.length === 0) {
      diffLines.push(
        `- 采用「${directionLabel}」完整参数（密度 ${derived.density}x / 圆角 ${derived.radius} / 字号 ${derived.fontSizePx} / 主栏 ${derived.splitRatio}%）`
      );
    }

    // 3) Vetoed / disabled design elements
    const vetoLines = [];
    Object.keys(TOGGLE_DIRECTIVES).forEach((key) => {
      if (toggles[key]) {
        vetoLines.push(`- [${key}=true] ${TOGGLE_DIRECTIVES[key]}`);
      }
    });
    if (vetoLines.length === 0) {
      vetoLines.push('- 无额外否决项（保持页面原有核心模块与结构元素）');
    }

    const activeVarMap = isPlainObject(safeOpts.varMap)
      ? safeOpts.varMap
      : Object.assign({}, DEFAULT_VAR_MAP);

    const snapshot = {
      target: cleanTarget,
      preset: presetObj && !safeState.modified ? presetObj.id : 'custom',
      basePreset: basePresetObj ? basePresetObj.id : (presetObj ? presetObj.id : null),
      modified: Boolean(safeState.modified),
      theme: {
        bg: derived.bg,
        surface: derived.surface,
        surfaceSubtle: derived.surfaceSubtle,
        surfaceElevated: derived.surfaceElevated,
        text: derived.text,
        muted: derived.muted,
        accent: derived.accent,
        accentText: derived.accentText,
        accentSoft: derived.accentSoft,
        border: derived.border,
        borderStrong: derived.borderStrong,
        shadow: derived.shadow,
        isDark: derived.isDark,
      },
      layout: {
        density: derived.density,
        radius: derived.radius,
        radiusSm: derived.radiusSm,
        fontSize: derived.fontSizePx,
        borderAlpha: Number.isFinite(Number(values.borderAlpha)) ? Number(values.borderAlpha) : 16,
        shadowStrength: derived.effectiveShadowStrength,
        splitRatio: derived.splitRatio,
        maxWidth: derived.maxWidthPx,
      },
      toggles: {
        hideDecor: Boolean(toggles.hideDecor),
        softBorders: Boolean(toggles.softBorders),
        flatSharp: Boolean(toggles.flatSharp),
        singleColumn: Boolean(toggles.singleColumn),
      },
      varMap: activeVarMap,
    };

    const jsonText = safeJsonStringify(snapshot);

    const lines = [
      `[PageOptometrist 视觉改版指令单 · ${cleanTarget}]`,
      `目标美学方向：${directionLabel}${directionTagline ? ` — ${directionTagline}` : ''}`,
      `A/B 对比记录：${abLine}`,
      '',
      '### 相对初始态的明确调整项',
      ...diffLines,
      '',
      '### 主动否决 / 关掉的设计元素（执行要求）',
      ...vetoLines,
      '',
      '### 锁定 Token 快照',
      '```json',
      jsonText,
      '```',
      '',
      '### 给 Agent 的 4 条落地指令',
      '1. 将上方 JSON 中的 `theme` 与 `layout` 精确写入正式样式表的 CSS 变量（优先对照 `varMap`），保持所有文字与主按钮对比度符合 WCAG AA (>= 4.5:1)。',
      '2. 落实「相对初始态的明确调整项」与「主动否决的设计元素」对应的样式规则（含圆角、投影、边框、装饰元素显隐及布局比例），并确保 `@media (max-width: 980px)` 下自动单栏不破坏移动端体验。',
      '3. 仅修改视觉样式、排版间距与布局 Token，严禁改动业务逻辑、事件监听与数据结构。',
      '4. 落地完成后不要残留临时内联样式覆写；如需保留现场验光能力，仅通过 `?vibe=1` 门控按需加载。',
    ];

    return lines.join('\n');
  }

  function buildScopedCss(selectors) {
    const s = isPlainObject(selectors) ? selectors : {};
    const containerSel = sanitizeSelector(s.container) || 'main, .workspace, .container';
    const panelsSel = sanitizeSelector(s.panels) || '.panel, .card, section.card';
    const splitGridSel = sanitizeSelector(s.splitGrid) || '.split-grid, .layout-grid';
    const stickySideSel = sanitizeSelector(s.stickySide) || '.diag-column, aside';
    const decorSel = sanitizeSelector(s.decor) || '.brand-tagline, .eyebrow, .badge, .muted-note';
    const codeTextSel = sanitizeSelector(s.codeText) || 'pre, code, .output-pre';

    function scopeList(listStr, attrSuffix) {
      const prefix = `html[data-vibe-optometrist="active"]${attrSuffix || ''}`;
      return listStr
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => `${prefix} ${part}`)
        .join(',\n');
    }

    return `
      html[data-vibe-optometrist="active"] body {
        background-color: var(--vibe-bg);
        color: var(--vibe-text);
        font-size: var(--vibe-font-size);
      }
      ${scopeList(containerSel)} {
        max-width: var(--vibe-max-width);
        padding-top: calc(18px * var(--vibe-density));
        padding-bottom: calc(28px * var(--vibe-density));
        gap: calc(18px * var(--vibe-density));
      }
      ${scopeList(panelsSel)} {
        padding: calc(16px * var(--vibe-density));
        gap: calc(12px * var(--vibe-density));
        border-radius: var(--vibe-radius);
        box-shadow: var(--vibe-shadow);
      }
      ${scopeList(splitGridSel)} {
        grid-template-columns: minmax(0, var(--vibe-split-left)) minmax(280px, var(--vibe-split-right));
        gap: calc(18px * var(--vibe-density));
      }
      ${scopeList(codeTextSel)} {
        font-size: calc(var(--vibe-font-size) - 1px);
      }
      ${scopeList(decorSel, '[data-vibe-hide-decor="1"]')} {
        display: none !important;
      }
      ${scopeList(panelsSel, '[data-vibe-soft-borders="1"]')} {
        border-color: var(--vibe-border) !important;
      }
      ${scopeList(panelsSel, '[data-vibe-flat-sharp="1"]')} {
        border-radius: 0 !important;
        box-shadow: none !important;
      }
      html[data-vibe-optometrist="active"][data-vibe-flat-sharp="1"] button,
      html[data-vibe-optometrist="active"][data-vibe-flat-sharp="1"] input,
      html[data-vibe-optometrist="active"][data-vibe-flat-sharp="1"] textarea,
      html[data-vibe-optometrist="active"][data-vibe-flat-sharp="1"] select {
        border-radius: 0 !important;
      }
      ${scopeList(splitGridSel, '[data-vibe-single-col="1"]')} {
        grid-template-columns: 1fr !important;
      }
      ${scopeList(stickySideSel, '[data-vibe-single-col="1"]')} {
        position: static !important;
      }
      @media (max-width: 980px) {
        ${scopeList(splitGridSel)} {
          grid-template-columns: 1fr !important;
        }
        ${scopeList(stickySideSel)} {
          position: static !important;
        }
      }
    `;
  }

  function resolveVibeHud() {
    if (root && root.VibeHUD) return root.VibeHUD;
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
      try {
        return require('./vibe-hud.js');
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function mount(options) {
    const safeOpts = isPlainObject(options) ? options : {};
    const VibeHUD = resolveVibeHud();
    if (!VibeHUD || typeof VibeHUD.mount !== 'function') {
      throw new Error('PageOptometrist requires VibeHUD (sdk/vibe-hud.js) to be loaded first.');
    }

    const presets = Array.isArray(safeOpts.presets) ? safeOpts.presets : DEFAULT_SPEC.presets;
    const knobs = Array.isArray(safeOpts.knobs) ? safeOpts.knobs : DEFAULT_SPEC.knobs;
    const toggles = Array.isArray(safeOpts.toggles) ? safeOpts.toggles : DEFAULT_SPEC.toggles;
    const hasDom = typeof document !== 'undefined' && Boolean(document.documentElement) && Boolean(document.body);

    const detected = hasDom && safeOpts.autoDetectVars !== false ? detectCssVars(document) : {};
    const mergedVarMap = Object.assign({}, DEFAULT_VAR_MAP, detected);
    if (isPlainObject(safeOpts.varMap)) {
      Object.keys(safeOpts.varMap).forEach((k) => {
        if (isSafeKey(k) && typeof safeOpts.varMap[k] === 'string' && safeOpts.varMap[k].startsWith('--')) {
          mergedVarMap[k] = safeOpts.varMap[k];
        }
      });
    }

    const specOpts = {
      target: safeOpts.target || safeOpts.title || 'WebPage',
      title: safeOpts.title || '网页视觉验光仪',
      presets,
      knobs,
      toggles,
      varMap: mergedVarMap,
    };

    // Query gate check before touching DOM
    if (safeOpts.onlyWhenQuery && !VibeHUD.shouldMountByQuery(safeOpts.onlyWhenQuery)) {
      const hiddenHandle = VibeHUD.mount({
        title: specOpts.title,
        target: specOpts.target,
        initialPreset: safeOpts.initialPreset,
        onlyWhenQuery: safeOpts.onlyWhenQuery,
        applyOnHidden: false,
        presets,
        knobs,
        toggles,
        formatSpec: (st) => formatRefactorSpec(specOpts, st, initialState),
      });
      const initialState = hiddenHandle.getState();
      return Object.assign({}, hiddenHandle, {
        varMap: mergedVarMap,
        exportSpec: () => formatRefactorSpec(specOpts, hiddenHandle.getState(), initialState),
      });
    }

    if (!hasDom) {
      let initialState = null;
      const headlessHandle = VibeHUD.mount({
        title: specOpts.title,
        target: specOpts.target,
        initialPreset: safeOpts.initialPreset,
        applyOnHidden: safeOpts.applyOnHidden,
        presets,
        knobs,
        toggles,
        formatSpec: (st) => formatRefactorSpec(specOpts, st, initialState),
        onChange: (st) => {
          if (!initialState) initialState = st;
          if (typeof safeOpts.onChange === 'function') {
            safeOpts.onChange(st, computeDerivedTokens(st.values, st.toggles));
          }
        },
      });
      if (!initialState) initialState = headlessHandle.getState();
      return Object.assign({}, headlessHandle, {
        varMap: mergedVarMap,
        exportSpec: () => formatRefactorSpec(specOpts, headlessHandle.getState(), initialState),
      });
    }

    // Browser DOM mode: snapshot inline vars & inject CSP-safe scoped stylesheet
    const docEl = document.documentElement;
    const inlineSnapshot = new Map();
    const internalVars = [
      '--vibe-bg', '--vibe-surface', '--vibe-text', '--vibe-muted',
      '--vibe-accent', '--vibe-accent-text', '--vibe-accent-soft',
      '--vibe-border', '--vibe-border-strong', '--vibe-shadow',
      '--vibe-radius', '--vibe-radius-sm',
      '--vibe-density', '--vibe-font-size', '--vibe-max-width',
      '--vibe-split-left', '--vibe-split-right',
    ];

    function setVarTracked(propName, val) {
      if (typeof propName !== 'string' || !propName.startsWith('--')) return;
      if (!inlineSnapshot.has(propName)) {
        inlineSnapshot.set(propName, docEl.style.getPropertyValue(propName));
      }
      docEl.style.setProperty(propName, String(val));
    }

    const cssText = buildScopedCss(safeOpts.selectors);
    let adoptedSheet = null;
    let fallbackStyleEl = null;

    if (
      typeof CSSStyleSheet === 'function' &&
      CSSStyleSheet.prototype &&
      typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
      'adoptedStyleSheets' in document
    ) {
      try {
        adoptedSheet = new CSSStyleSheet();
        adoptedSheet.replaceSync(cssText);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, adoptedSheet];
      } catch (_) {
        adoptedSheet = null;
      }
    }

    if (!adoptedSheet) {
      fallbackStyleEl = document.createElement('style');
      fallbackStyleEl.setAttribute('data-vibe-optometrist-style', '');
      fallbackStyleEl.textContent = cssText;
      (document.head || document.documentElement).appendChild(fallbackStyleEl);
    }

    docEl.setAttribute('data-vibe-optometrist', 'active');

    let initialState = null;
    let cleanedUp = false;

    function applyState(st) {
      if (cleanedUp) return;
      const derived = computeDerivedTokens(st.values, st.toggles);
      const t = isPlainObject(st.toggles) ? st.toggles : {};

      // Apply mapped host CSS custom properties
      Object.keys(mergedVarMap).forEach((semanticKey) => {
        const cssVar = mergedVarMap[semanticKey];
        if (derived[semanticKey] !== undefined) {
          setVarTracked(cssVar, derived[semanticKey]);
        }
      });

      // Apply internal layout & fallback variables
      const splitLeft = `${derived.splitRatio}fr`;
      const splitRight = `${Math.max(15, 100 - derived.splitRatio)}fr`;
      const internalValues = {
        '--vibe-bg': derived.bg,
        '--vibe-surface': derived.surface,
        '--vibe-text': derived.text,
        '--vibe-muted': derived.muted,
        '--vibe-accent': derived.accent,
        '--vibe-accent-text': derived.accentText,
        '--vibe-accent-soft': derived.accentSoft,
        '--vibe-border': derived.border,
        '--vibe-border-strong': derived.borderStrong,
        '--vibe-shadow': derived.shadow,
        '--vibe-radius': derived.radius,
        '--vibe-radius-sm': derived.radiusSm,
        '--vibe-density': String(derived.density),
        '--vibe-font-size': derived.fontSizePx,
        '--vibe-max-width': derived.maxWidthPx,
        '--vibe-split-left': splitLeft,
        '--vibe-split-right': splitRight,
      };
      internalVars.forEach((prop) => {
        setVarTracked(prop, internalValues[prop]);
      });

      // Toggle attributes
      if (t.hideDecor) docEl.setAttribute('data-vibe-hide-decor', '1');
      else docEl.removeAttribute('data-vibe-hide-decor');

      if (t.softBorders) docEl.setAttribute('data-vibe-soft-borders', '1');
      else docEl.removeAttribute('data-vibe-soft-borders');

      if (t.flatSharp) docEl.setAttribute('data-vibe-flat-sharp', '1');
      else docEl.removeAttribute('data-vibe-flat-sharp');

      if (t.singleColumn) docEl.setAttribute('data-vibe-single-col', '1');
      else docEl.removeAttribute('data-vibe-single-col');

      if (typeof safeOpts.onChange === 'function') {
        safeOpts.onChange(st, derived);
      }
    }

    function cleanupPage() {
      if (cleanedUp) return;
      cleanedUp = true;

      docEl.removeAttribute('data-vibe-optometrist');
      docEl.removeAttribute('data-vibe-hide-decor');
      docEl.removeAttribute('data-vibe-soft-borders');
      docEl.removeAttribute('data-vibe-flat-sharp');
      docEl.removeAttribute('data-vibe-single-col');

      if (adoptedSheet && 'adoptedStyleSheets' in document) {
        try {
          document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== adoptedSheet);
        } catch (_) {
          // Ignore if adoptedStyleSheets is immutable
        }
        adoptedSheet = null;
      }
      if (fallbackStyleEl) {
        fallbackStyleEl.remove();
        fallbackStyleEl = null;
      }

      inlineSnapshot.forEach((origVal, propName) => {
        if (origVal === '') {
          docEl.style.removeProperty(propName);
        } else {
          docEl.style.setProperty(propName, origVal);
        }
      });
      inlineSnapshot.clear();
    }

    const hudHandle = VibeHUD.mount({
      title: specOpts.title,
      target: specOpts.target,
      initialPreset: safeOpts.initialPreset,
      presets,
      knobs,
      toggles,
      onLock: safeOpts.onLock,
      onClose: typeof safeOpts.onClose === 'function'
        ? () => {
            cleanupPage();
            safeOpts.onClose();
          }
        : undefined,
      formatSpec: (st) => formatRefactorSpec(specOpts, st, initialState),
      onChange: (st) => {
        if (!initialState) initialState = st;
        applyState(st);
      },
    });

    if (!initialState) initialState = hudHandle.getState();

    return {
      mounted: hudHandle.mounted,
      host: hudHandle.host,
      varMap: mergedVarMap,
      getState: () => hudHandle.getState(),
      exportSpec: () => formatRefactorSpec(specOpts, hudHandle.getState(), initialState),
      selectPreset: (id) => hudHandle.selectPreset(id),
      setKnob: (key, val) => hudHandle.setKnob(key, val),
      setToggle: (key, bool) => hudHandle.setToggle(key, bool),
      reset: () => hudHandle.reset(),
      saveSlotA: () => hudHandle.saveSlotA(),
      toggleAB: () => hudHandle.toggleAB(),
      destroy: () => {
        hudHandle.destroy();
        cleanupPage();
      },
    };
  }

  // Zero-inline-script auto-mount via <script src=".../page-optometrist.js" data-vibe-auto ...>
  if (typeof document !== 'undefined' && document.currentScript) {
    const scriptEl = document.currentScript;
    if (scriptEl.hasAttribute('data-vibe-auto')) {
      const rawQuery = scriptEl.getAttribute('data-vibe-query');
      let onlyWhenQuery = 'vibe';
      if (rawQuery === 'false' || rawQuery === '0') {
        onlyWhenQuery = false;
      } else if (rawQuery && rawQuery.trim() !== '') {
        onlyWhenQuery = rawQuery.trim();
      }

      const autoOpts = {
        onlyWhenQuery,
        target: scriptEl.getAttribute('data-vibe-target') || document.title || 'WebPage',
        title: scriptEl.getAttribute('data-vibe-title') || '网页视觉验光仪',
        initialPreset: scriptEl.getAttribute('data-vibe-preset') || undefined,
        onClose: function () {},
      };

      const boot = function () {
        if (resolveVibeHud()) {
          mount(autoOpts);
        }
      };

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
      } else {
        boot();
      }
    }
  }

  return {
    mount,
    DEFAULT_SPEC,
    computeDerivedTokens,
    formatRefactorSpec,
    detectCssVars,
  };
});
