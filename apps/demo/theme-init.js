// EcoPrompt Coach demo hub — synchronous zero-FOUC theme initialization
// and live extension presence indicator for apps/demo/index.html.

'use strict';

(() => {
  const root = document.documentElement;

  function readStoredTheme() {
    try {
      const saved = localStorage.getItem('theme') || localStorage.getItem('epc_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_err) {
      // Storage blocked in restricted browsing contexts.
    }
    return null;
  }

  function resolveInitialTheme() {
    const stored = readStoredTheme();
    if (stored) return stored;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }

  function applyTheme(theme, persist) {
    root.setAttribute('data-theme', theme);
    if (persist) {
      try {
        localStorage.setItem('theme', theme);
        localStorage.setItem('epc_theme', theme);
      } catch (_err) {
        // Ignore storage write errors.
      }
    }
    const toggleBtn = document.querySelector('#demo-theme-toggle');
    if (toggleBtn) {
      const nextLabel = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
      toggleBtn.setAttribute('aria-label', nextLabel);
      toggleBtn.setAttribute('title', nextLabel);
      toggleBtn.setAttribute('aria-pressed', String(theme === 'light'));
    }
  }

  applyTheme(resolveInitialTheme(), false);

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onSchemeChange = (event) => {
      if (!readStoredTheme()) {
        applyTheme(event.matches ? 'light' : 'dark', false);
      }
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onSchemeChange);
    }
  }

  function initHubControls() {
    const toggleBtn = document.querySelector('#demo-theme-toggle');
    if (toggleBtn) {
      applyTheme(root.getAttribute('data-theme') === 'light' ? 'light' : 'dark', false);
      toggleBtn.addEventListener('click', () => {
        const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
        const next = current === 'dark' ? 'light' : 'dark';
        applyTheme(next, true);
      });
    }

    const callout = document.querySelector('[data-hub-ext-callout]');
    const badge = document.querySelector('[data-hub-ext-badge]');
    const heading = document.querySelector('[data-hub-ext-title]');
    const detail = document.querySelector('[data-hub-ext-body]');
    if (!callout || !heading || !detail) return;

    function syncExtensionCallout() {
      const detected = Boolean(document.querySelector('.epc-pill'));
      callout.setAttribute('data-ext-state', detected ? 'detected' : 'missing');
      if (badge) {
        badge.textContent = detected ? 'HOST ACTIVE · CONTENT SCRIPT READY' : 'HOST INACTIVE · DEV SETUP OR WEB COACH';
      }
      if (detected) {
        heading.textContent =
          '✓ EcoPrompt extension detected on this host — open any mock chat below to see the live eco-pill';
        detail.innerHTML =
          'The content script is active on this origin. Launch any of the five simulated composers below to inspect real-time Wh grading, courtesy trimming with undo, <code>📎</code> prefill tokens, and post-reply receipts.';
      } else {
        heading.textContent =
          'Extension pill not active on this host yet — follow the 30-second dev manifest setup below, or use the standalone Web Coach with zero install';
        detail.innerHTML =
          'For Chrome Web Store least-privilege safety, the default manifest only runs on real AI hosts. Enable <code>manifest.dev.json</code> in <a href="#setup">Setup ↓</a> to test on <code>localhost</code> or GitHub Pages, or open the <a href="../index.html">standalone Web Coach →</a> right away.';
      }
      return detected;
    }

    window.setTimeout(() => {
      if (!syncExtensionCallout() && typeof MutationObserver !== 'undefined') {
        const observer = new MutationObserver(() => {
          if (document.querySelector('.epc-pill')) {
            syncExtensionCallout();
            observer.disconnect();
          }
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
        window.setTimeout(() => observer.disconnect(), 5000);
      }
    }, 600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initHubControls, { once: true });
  } else {
    initHubControls();
  }
})();
