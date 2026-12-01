// EcoPrompt Coach — options page.
// Reads/writes chrome.storage.sync 'eco_settings'; the popup and content
// script pick changes up live via storage.onChanged.

'use strict';

(() => {
  const DEFAULT_SETTINGS = globalThis.EcoPromptDefaults;
  const SettingsHelper = globalThis.EcoPromptSettings;
  const $ = (id) => document.getElementById(id);

  const SUPPORTED_HOSTS = [
    'chatgpt.com',
    'claude.ai',
    'gemini.google.com',
    'copilot.microsoft.com',
    'chat.mistral.ai',
    'chat.deepseek.com',
    'www.perplexity.ai',
    'poe.com',
    'grok.com',
    'meta.ai'
  ];

  function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.sync.get('eco_settings', (data) => {
        resolve((data && data.eco_settings) || {});
      });
    });
  }

  function applyTheme(pref) {
    const isLight = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    const mode = SettingsHelper.resolveTheme(pref, isLight);
    document.documentElement.setAttribute('data-theme', mode);
    $('theme-control').querySelectorAll('button[data-theme-choice]').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.themeChoice === (pref || 'system')));
    });
  }

  let statusTimer = null;
  function save(settings) {
    chrome.storage.sync.set({ eco_settings: settings }, () => {
      const status = $('status');
      status.textContent = 'Saved ✓';
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => {
        status.textContent = '';
      }, 1500);
    });
  }

  let current = { ...DEFAULT_SETTINGS };

  function readForm() {
    return {
      ...current,
      defaultModel: $('default-model').value,
      regionKey: $('region').value,
      reasoningEffort: $('effort').value,
      showPill: $('show-pill').checked,
      includeEmbodied: $('include-embodied').checked,
      recordHistory: $('record-history').checked,
      historyRetentionDays: Number($('retention').value) || 0
    };
  }

  function renderPausedSites() {
    const list = $('paused-list');
    list.textContent = '';
    const sites = Array.isArray(current.pausedSites) ? current.pausedSites : [];
    $('paused-empty').hidden = sites.length > 0;
    for (const site of sites) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = site;
      const resume = document.createElement('button');
      resume.type = 'button';
      resume.textContent = 'Resume';
      resume.addEventListener('click', () => {
        current = { ...current, pausedSites: sites.filter((s) => s !== site) };
        save(current);
        renderPausedSites();
      });
      item.append(name, resume);
      list.appendChild(item);
    }

    const chips = $('supported-hosts');
    chips.textContent = '';
    for (const host of SUPPORTED_HOSTS) {
      const paused = SettingsHelper.isSitePaused(current, host);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'host-chip';
      chip.setAttribute('aria-pressed', String(paused));
      chip.textContent = paused ? `Paused: ${host.replace(/^www\./, '')}` : host.replace(/^www\./, '');
      chip.title = paused ? `Resume EcoPrompt on ${host}` : `Pause EcoPrompt on ${host}`;
      chip.addEventListener('click', () => {
        const nextPaused = paused
          ? sites.filter((s) => s !== host && !host.endsWith(`.${s}`))
          : [...sites, host];
        current = { ...current, pausedSites: nextPaused };
        save(current);
        renderPausedSites();
      });
      chips.appendChild(chip);
    }
  }

  async function init() {
    const saved = await loadSettings();
    const { engine } = EcoPromptCore.createBundledEngine();
    const settings = SettingsHelper.resolve(saved, engine);
    SettingsHelper.showNotice($('model-notice'));

    const modelSelect = $('default-model');
    const byProvider = new Map();
    for (const m of engine.listModels()) {
      if (!byProvider.has(m.provider)) byProvider.set(m.provider, []);
      byProvider.get(m.provider).push(m);
    }
    for (const [provider, list] of byProvider) {
      const group = document.createElement('optgroup');
      group.label = provider;
      for (const m of list) {
        const option = document.createElement('option');
        option.value = m.id;
        option.textContent = m.isReasoning ? `${m.name} · reasoning` : m.name;
        group.appendChild(option);
      }
      modelSelect.appendChild(group);
    }

    const regionSelect = $('region');
    for (const r of engine.listRegions()) {
      const option = document.createElement('option');
      option.value = r.key;
      option.textContent = `${r.name} — ${EcoPromptCore.formatCif(r.cif)}`;
      regionSelect.appendChild(option);
    }

    modelSelect.value = settings.defaultModel;
    if (!modelSelect.value) modelSelect.value = DEFAULT_SETTINGS.defaultModel;
    regionSelect.value = settings.regionKey;
    if (!regionSelect.value) regionSelect.value = 'default';
    $('effort').value = settings.reasoningEffort;
    $('show-pill').checked = !!settings.showPill;
    $('include-embodied').checked = !!settings.includeEmbodied;
    $('record-history').checked = settings.recordHistory !== false;
    $('retention').value = String(settings.historyRetentionDays || 0);
    if (!$('retention').value) $('retention').value = '0';

    current = settings;
    applyTheme(current.theme);
    renderPausedSites();

    $('theme-control').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-theme-choice]');
      if (!btn) return;
      current = { ...current, theme: btn.dataset.themeChoice };
      applyTheme(current.theme);
      save(current);
    });

    for (const id of ['default-model', 'region', 'effort', 'show-pill', 'include-embodied', 'record-history', 'retention']) {
      $(id).addEventListener('change', () => {
        current = readForm();
        save(current);
      });
    }

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'sync' && changes.eco_settings && changes.eco_settings.newValue) {
          current = SettingsHelper.resolve(changes.eco_settings.newValue, engine);
          applyTheme(current.theme);
          renderPausedSites();
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
