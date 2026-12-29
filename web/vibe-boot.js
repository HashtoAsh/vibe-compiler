/**
 * 言译（Vibe Compiler）视觉验光仪按需懒加载入口
 * - 默认零加载、零 DOM 污染、零内联脚本（兼容严格 script-src 'self'; style-src 'self' CSP）
 * - 触发方式：URL 带 ?vibe / ?vibe=1 / ?vibe=true、点击顶栏「调视觉」、或按 Alt+Shift+V
 * - 自动适配 file:// 与 http(s):// 双模脚本路径，原地挂载绝不刷新页面丢失输入
 * - 验光期间临时同步 data-theme（不污染 localStorage），与原生 #themeToggle 联动并在退出时无痕还原
 */
(function () {
  'use strict';

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const btn = document.getElementById('vibeOptometristBtn');
  const themeToggleBtn = document.getElementById('themeToggle');
  let activeOptometrist = null;
  let loadPromise = null;
  let originalTheme = null;

  function isVibeQueryEnabled() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (!params.has('vibe')) return false;
      const val = (params.get('vibe') || '').trim().toLowerCase();
      return val !== '0' && val !== 'false';
    } catch (_) {
      return false;
    }
  }

  function clearVibeQueryParam() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
    if (typeof history === 'undefined' || typeof history.replaceState !== 'function') return;
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('vibe')) return;
      url.searchParams.delete('vibe');
      const nextUrl = url.pathname + (url.search ? url.search : '') + (url.hash || '');
      history.replaceState(null, '', nextUrl);
    } catch (_) {
      // Ignore history API errors
    }
  }

  function updateTriggerButton(isOpen) {
    if (!btn) return;
    btn.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
    btn.textContent = isOpen ? '退出验光' : '调视觉';
  }

  function syncThemeDomOnly(theme) {
    const valid = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', valid);
    if (themeToggleBtn) {
      themeToggleBtn.textContent = valid === 'dark' ? '博朗暖白' : '钨丝哑光';
    }
  }

  function restoreOriginalTheme() {
    if (originalTheme !== null) {
      syncThemeDomOnly(originalTheme);
      originalTheme = null;
    }
  }

  function loadScriptOnce(src) {
    return new Promise(function (resolve, reject) {
      const existing = document.querySelector('script[data-vibe-src="' + src + '"]');
      if (existing) {
        if (existing.dataset.vibeLoaded === '1') {
          resolve();
          return;
        }
        existing.addEventListener('load', function () { resolve(); }, { once: true });
        existing.addEventListener('error', function () {
          existing.remove();
          reject(new Error('Failed to load ' + src));
        }, { once: true });
        return;
      }

      const script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.setAttribute('data-vibe-src', src);
      script.addEventListener('load', function () {
        script.dataset.vibeLoaded = '1';
        resolve();
      }, { once: true });
      script.addEventListener('error', function () {
        script.remove();
        reject(new Error('Failed to load ' + src));
      }, { once: true });
      document.body.appendChild(script);
    });
  }

  function ensureSdkLoaded() {
    if (window.VibeHUD && window.PageOptometrist) {
      return Promise.resolve();
    }
    if (loadPromise) return loadPromise;

    const isFileMode = window.location.protocol === 'file:';
    const base = isFileMode ? './vendor/' : '/vendor/';

    loadPromise = loadScriptOnce(base + 'vibe-hud.js')
      .then(function () {
        return loadScriptOnce(base + 'page-optometrist.js');
      })
      .catch(function (err) {
        loadPromise = null;
        throw err;
      });
    return loadPromise;
  }

  function handleClosed() {
    activeOptometrist = null;
    restoreOriginalTheme();
    updateTriggerButton(false);
    clearVibeQueryParam();
  }

  function closeOptometrist() {
    if (!activeOptometrist) {
      handleClosed();
      return;
    }
    const inst = activeOptometrist;
    activeOptometrist = null;
    try {
      inst.destroy();
    } catch (_) {
      // Ignore cleanup errors
    }
    restoreOriginalTheme();
    updateTriggerButton(false);
    clearVibeQueryParam();
  }

  function openOptometrist() {
    if (activeOptometrist) return Promise.resolve();
    return ensureSdkLoaded()
      .then(function () {
        if (activeOptometrist || !window.PageOptometrist) return;
        const currentTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
        originalTheme = currentTheme;
        const initialPreset = currentTheme === 'light' ? 'warm-paper' : 'studio-dark';

        activeOptometrist = window.PageOptometrist.mount({
          title: '言译 · 视觉验光仪',
          target: 'VibeCompiler',
          initialPreset: initialPreset,
          varMap: {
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
          },
          selectors: {
            container: '.workspace',
            panels: '.xray-stage, .sorter-deck, .op1-mixer, .command-dock',
            splitGrid: '.console-split',
            stickySide: '.op1-mixer',
            decor: '.brand-sub, .runtime-pill, .shortcut-hint, .canvas-legend, .dock-kicker, .stage-kicker, .honest-note',
            codeText: '.output-pre',
          },
          onChange: function (_st, derived) {
            if (derived && typeof derived.isDark === 'boolean') {
              syncThemeDomOnly(derived.isDark ? 'dark' : 'light');
            }
          },
          onClose: handleClosed,
        });
        updateTriggerButton(true);
      })
      .catch(function () {
        updateTriggerButton(false);
      });
  }

  function toggleOptometrist() {
    if (activeOptometrist) {
      closeOptometrist();
    } else {
      openOptometrist();
    }
  }

  if (btn) {
    btn.addEventListener('click', function () {
      toggleOptometrist();
    });
  }

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', function () {
      const syncWithNativeTheme = function () {
        if (!activeOptometrist) return;
        const nextTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
        originalTheme = nextTheme;
        if (typeof activeOptometrist.selectPreset === 'function') {
          activeOptometrist.selectPreset(nextTheme === 'light' ? 'warm-paper' : 'studio-dark');
        }
      };
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(syncWithNativeTheme);
      } else {
        window.setTimeout(syncWithNativeTheme, 0);
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyV' || e.key === 'V' || e.key === 'v')) {
      e.preventDefault();
      toggleOptometrist();
    }
  });

  if (isVibeQueryEnabled()) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        openOptometrist();
      }, { once: true });
    } else {
      openOptometrist();
    }
  }
})();
