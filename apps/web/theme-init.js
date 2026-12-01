// EcoPrompt Coach — synchronous zero-FOUC theme initializer & toggle controller.
// Shared by apps/web/index.html and apps/web/privacy.html.
// Mirrors moseskolleh.github.io/theme.js so dark/light choice carries seamlessly
// across the portfolio and /promptcoach/.
'use strict';

(() => {
  const root = document.documentElement;
  const DARK_META = '#0a0a0a';
  const LIGHT_META = '#f4f6f0';

  function readStored() {
    try {
      const v = localStorage.getItem('theme') || localStorage.getItem('epc_theme');
      if (v === 'light' || v === 'dark') return v;
    } catch (_err) {
      // Storage blocked in restricted browsing contexts.
    }
    return null;
  }

  function resolveTheme() {
    const stored = readStored();
    if (stored) return stored;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }

  function syncToggleButtons(theme) {
    const isLight = theme === 'light';
    const label = isLight ? 'Switch to dark theme' : 'Switch to light theme';
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
      btn.setAttribute('aria-pressed', String(!isLight));
    });
  }

  function applyTheme(theme, persist) {
    const mode = theme === 'light' ? 'light' : 'dark';
    root.setAttribute('data-theme', mode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'light' ? LIGHT_META : DARK_META);
    if (persist) {
      try {
        localStorage.setItem('theme', mode);
        localStorage.setItem('epc_theme', mode);
      } catch (_err) {
        // Ignore storage write errors.
      }
    }
    syncToggleButtons(mode);
  }

  // Run synchronously before first paint to prevent FOUC.
  applyTheme(resolveTheme(), false);

  function bindToggles() {
    syncToggleButtons(root.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      if (btn.dataset.themeBound) return;
      btn.dataset.themeBound = 'true';
      btn.addEventListener('click', () => {
        const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
        applyTheme(current === 'dark' ? 'light' : 'dark', true);
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindToggles, { once: true });
  } else {
    bindToggles();
  }

  // Keep bfcache Back/Forward navigation synchronized across pages.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) applyTheme(resolveTheme(), false);
  });

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e) => {
      if (!readStored()) applyTheme(e.matches ? 'light' : 'dark', false);
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
  }
})();
