// EcoPrompt Coach — site adapters at run time (PLAN.md Step 15).
// Each supported site has a declarative adapter in sites/*.json (built into
// sites/adapters.js): where its composer, send button, turns and picker are.
// This file finds a page's adapter, decides whether a click or Enter may be
// a send, confirms that a send happened before it is recorded, and words
// the popup's Attached / Not attached line.
'use strict';

(function (root) {
  const hostMatches = (host, domain) => host === domain || host.endsWith(`.${domain}`);

  /** The adapter for a hostname, or null. */
  function forHost(hostname, adapters = root.EcoPromptSiteAdapters || []) {
    const host = String(hostname || '').toLowerCase();
    return adapters.find((a) => a.hosts.some((h) => hostMatches(host, h))) || null;
  }

  /** querySelectorAll that a malformed selector can't break: it matches nothing. */
  function queryAll(scope, selector) {
    if (!selector || !scope) return [];
    try {
      return Array.from(scope.querySelectorAll(selector));
    } catch (err) {
      return [];
    }
  }

  function matches(el, selector) {
    if (!selector || !el || typeof el.matches !== 'function') return false;
    try {
      return el.matches(selector);
    } catch (err) {
      return false;
    }
  }

  // Labelled "send" or "submit", but sends nothing to the model.
  const NOT_A_SEND = /feedback|report|share|invite|e-?mail|retry|regenerate|resend|edit/i;
  const REGENERATE_LABEL = /\b(?:regenerate|try\s+again|retry|re-?run)\b/i;
  const NOT_REGENERATE = /feedback|report|share|invite|e-?mail/i;

  /**
   * Whether a clicked button may be the send button: the adapter's, else one
   * labelled send or submit that isn't "Send feedback", "Share" or the like.
   * Only a candidate: the send is confirmed before it is recorded.
   */
  function isSendButton(button, adapter) {
    if (!button || typeof button.getAttribute !== 'function') return false;
    if (adapter && matches(button, adapter.sendButton)) return true;
    const label = [
      button.getAttribute('aria-label'),
      button.getAttribute('data-testid'),
      button.getAttribute('title'),
      button.type === 'submit' ? 'submit' : ''
    ].filter(Boolean).join(' ').toLowerCase();
    return /send|submit/.test(label) && !NOT_A_SEND.test(label);
  }

  /**
   * Whether a clicked button asks the model to regenerate / retry a reply
   * (PLAN.md Step 18): a real new inference turn that uses no composer draft.
   */
  function isRegenerateButton(button) {
    if (!button || typeof button.getAttribute !== 'function') return false;
    if (button.hasAttribute && button.hasAttribute('data-demo-regenerate')) return true;
    const text = typeof button.textContent === 'string' && button.textContent.length <= 40 ? button.textContent.trim() : '';
    const label = [
      button.getAttribute('aria-label'),
      button.getAttribute('data-testid'),
      button.getAttribute('title'),
      text
    ].filter(Boolean).join(' ');
    return REGENERATE_LABEL.test(label) && !NOT_REGENERATE.test(label);
  }

  /**
   * Extract visible reasoning duration in seconds from strings such as
   * "Thought for 34s", "Thought for 1m 12s", or "Thought for 2 minutes"
   * (PLAN.md Step 18). Returns a positive integer or null.
   */
  function parseThinkSeconds(text) {
    if (typeof text !== 'string' || !text) return null;
    const m = /\bthought\s+for\s+(?:(\d{1,3})\s*m(?:in(?:ute)?s?)?\s*)?(?:(\d{1,4})\s*s(?:ec(?:ond)?s?)?)?\b/i.exec(text);
    if (!m) return null;
    const mins = m[1] ? Number(m[1]) : 0;
    const secs = m[2] ? Number(m[2]) : 0;
    const total = mins * 60 + secs;
    return Number.isFinite(total) && total > 0 ? Math.round(total) : null;
  }

  // Conservative per-attachment prefill floor (~1 vision tile / short PDF excerpt).
  const ATTACHMENT_TOKENS_FLOOR = 750;

  const ATTACHMENT_SELECTORS = [
    '[data-demo-attachment]',
    '[data-testid*="attachment" i]',
    '[data-testid*="file-thumbnail" i]',
    '[data-testid*="upload-preview" i]',
    'button[aria-label*="Remove file" i]',
    'button[aria-label*="Remove attachment" i]',
    '[role="button"][aria-label*="Remove file" i]',
    '[role="button"][aria-label*="Remove attachment" i]'
  ].join(', ');

  /**
   * Count staged file / image / PDF attachments inside a composer region
   * without reading file contents or filenames. Dedupes nested matches so an
   * attachment card containing a remove button counts once.
   */
  function countAttachments(scope) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return 0;
    const raw = queryAll(scope, ATTACHMENT_SELECTORS).filter((el) => {
      if (!el || typeof el.closest !== 'function') return true;
      return !el.closest('.epc-pill, .epc-card');
    });
    const deduped = raw.filter((el) => !raw.some((other) => other !== el && typeof other.contains === 'function' && other.contains(el)));
    if (deduped.length > 0) return deduped.length;
    let fileCount = 0;
    for (const inp of queryAll(scope, 'input[type="file"]')) {
      if (inp && inp.files && inp.files.length > 0) fileCount += inp.files.length;
    }
    return fileCount;
  }

  const defaultTimers = () => ({
    setTimeout: root.setTimeout.bind(root),
    clearTimeout: root.clearTimeout.bind(root),
    now: () => Date.now()
  });

  /**
   * A send is recorded only once it happened: the composer was cleared and,
   * where the page's user turns can be counted, a new one appeared. Enter in
   * a slash menu, a send the page blocked while a reply streams, and a "Send
   * feedback" button do neither.
   *
   * A verified adapter's turn count is trusted from zero. An unverified one
   * counts only once it has matched something on the page, so a wrong guess
   * can't stop every send from being recorded.
   *
   * @param {() => boolean} o.draftEmpty  whether the composer is empty now
   * @param {() => number|null} o.userTurns  user turns on the page; null when they can't be counted
   * @param {boolean} o.trusted  the turn selector is verified
   * @param {(snapshot: any) => void} o.onConfirm
   * @param {(reason: string, snapshot: any, turns: number|null) => void} [o.onDrop]
   *        'draft-kept': the composer still holds text; 'no-new-turn': it
   *        was cleared but no user turn appeared
   */
  function createSendConfirmer({ draftEmpty, userTurns, trusted = false, onConfirm, onDrop = () => {}, windowMs = 4000, pollMs = 100, timers = defaultTimers() }) {
    let pending = null;

    function check() {
      if (!pending) return;
      pending.timer = null;
      const turns = userTurns();
      const counted = pending.turns !== null && turns !== null && (trusted || pending.turns > 0 || turns > 0);
      const cleared = draftEmpty();
      if (cleared && (!counted || turns > pending.turns)) {
        const { snapshot } = pending;
        pending = null;
        onConfirm(snapshot);
        return;
      }
      if (timers.now() >= pending.until) {
        const { snapshot } = pending;
        pending = null;
        onDrop(cleared ? 'no-new-turn' : 'draft-kept', snapshot, turns);
        return;
      }
      pending.timer = timers.setTimeout(check, pollMs);
    }

    return {
      /**
       * A possible send. Within a second of the last one it is the same send
       * (Enter and a click both fired) and is ignored: false. Later, it
       * replaces a candidate still waiting, whose send never happened.
       */
      candidate(snapshot) {
        const now = timers.now();
        if (pending && now - pending.at < 1000) return false;
        if (pending && pending.timer !== null) timers.clearTimeout(pending.timer);
        pending = { snapshot, turns: userTurns(), at: now, until: now + windowMs, timer: null };
        pending.timer = timers.setTimeout(check, 0);
        return true;
      },
      isPending: () => pending !== null,
      cancel() {
        if (pending && pending.timer !== null) timers.clearTimeout(pending.timer);
        pending = null;
      }
    };
  }

  /**
   * Watches the assistant's streamed reply after a confirmed send or
   * regenerate until the text settles and any stop indicator disappears,
   * converts the final reply length to tokens, and discards the text
   * immediately (PLAN.md Step 18).
   */
  function createResponseObserver({
    assistantCount,
    latestText,
    isStreaming = () => false,
    thinkSeconds = () => null,
    estimateTokens = (t) => (root.EcoPromptCore ? root.EcoPromptCore.estimateTokens(t) : Math.ceil(t.length / 4)),
    onComplete,
    settleMs = 1500,
    timeoutMs = 120000,
    pollMs = 200,
    timers = defaultTimers()
  }) {
    let active = null;

    function tick() {
      if (!active) return;
      active.timer = null;
      const now = timers.now();
      const count = assistantCount();
      const streaming = !!isStreaming();
      const text = count > 0 ? String(latestText() || '') : '';

      if (!active.engaged) {
        const newTurn = count > active.baselineCount;
        const inplaceChanged = active.allowSameNode && count > 0 && (streaming || (text !== active.initialText && text.trim().length > 0));
        if (newTurn || inplaceChanged) {
          active.engaged = true;
          active.lastText = text;
          active.lastChangeAt = now;
        }
      } else {
        if (text !== active.lastText || streaming) {
          active.lastText = text;
          active.lastChangeAt = now;
        } else if (text.trim().length > 0 && now - active.lastChangeAt >= settleMs) {
          const tokens = Math.max(1, estimateTokens(text));
          const thought = thinkSeconds();
          const { meta } = active;
          active = null;
          onComplete({ tokens, thinkSeconds: thought, meta });
          return;
        }
      }

      if (now >= active.until) {
        active = null;
        return;
      }
      active.timer = timers.setTimeout(tick, pollMs);
    }

    return {
      watch(baselineCount, meta, opts = {}) {
        if (active && active.timer !== null) timers.clearTimeout(active.timer);
        const now = timers.now();
        active = {
          baselineCount: Number.isFinite(baselineCount) ? baselineCount : 0,
          allowSameNode: !!opts.allowSameNode,
          initialText: opts.allowSameNode ? String(latestText() || '') : '',
          engaged: false,
          lastText: '',
          lastChangeAt: now,
          until: now + timeoutMs,
          meta,
          timer: null
        };
        active.timer = timers.setTimeout(tick, pollMs);
      },
      isWatching: () => active !== null,
      cancel() {
        if (active && active.timer !== null) timers.clearTimeout(active.timer);
        active = null;
      }
    };
  }

  /**
   * Write `text` into a host chat composer (<textarea> or [contenteditable])
   * and dispatch input events so React / ProseMirror / Quill state stays in
   * sync (PLAN.md Step 23). Returns { ok, previous }.
   */
  function writeComposer(el, text, strategy = 'insertText') {
    if (!el) return { ok: false, previous: '' };
    const next = String(text ?? '');
    const doc = el.ownerDocument || root.document;
    const win = (doc && doc.defaultView) || root;

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const previous = el.value || '';
      const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement && win.HTMLTextAreaElement.prototype : win.HTMLInputElement && win.HTMLInputElement.prototype;
      const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
      if (desc && typeof desc.set === 'function') desc.set.call(el, next);
      else el.value = next;
      const Ev = win.InputEvent || win.Event;
      el.dispatchEvent(new Ev('input', { bubbles: true, inputType: 'insertReplacementText', data: next }));
      if (typeof el.focus === 'function') el.focus();
      return { ok: true, previous };
    }

    const previous = el.innerText !== undefined ? el.innerText : (el.textContent || '');
    if (typeof el.focus === 'function') el.focus();
    let applied = false;
    if (strategy !== 'value' && doc && typeof doc.createRange === 'function' && win && typeof win.getSelection === 'function') {
      try {
        const range = doc.createRange();
        range.selectNodeContents(el);
        const sel = win.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
        if (typeof doc.execCommand === 'function') {
          applied = !!doc.execCommand('insertText', false, next);
        }
      } catch (err) {
        applied = false;
      }
    }
    const current = (el.innerText !== undefined ? el.innerText : (el.textContent || '')).replace(/\r\n/g, '\n').trim();
    if (!applied || current !== next.replace(/\r\n/g, '\n').trim()) {
      el.textContent = next;
      const Ev = (win && (win.InputEvent || win.Event)) || Event;
      el.dispatchEvent(new Ev('input', { bubbles: true }));
    }
    return { ok: true, previous };
  }

  /**
   * The popup's line for the content script's status, or for no reply.
   * @returns {{state: 'attached'|'fallback'|'none'|'paused'|'unknown', text: string, detail: string}}
   */
  function statusText(status, hostname) {
    const host = String(hostname || (status && status.host) || '').replace(/^www\./, '');
    if (!status) {
      return { state: 'unknown', text: `Not attached on ${host}`, detail: 'Reload the page to start EcoPrompt here.' };
    }
    if (status.paused) return { state: 'paused', text: `Paused on ${host}`, detail: '' };
    const a = status.adapter;
    const adapterName = a
      ? `the ${a.site} adapter (${a.lastVerified ? `verified ${a.lastVerified}` : 'not verified yet'})`
      : null;
    if (status.via === 'adapter') {
      const missing = status.turnsMissing > 0
        ? ` ${status.turnsMissing} send${status.turnsMissing === 1 ? '' : 's'} not counted: its message selector found no turns.`
        : '';
      return { state: 'attached', text: `Attached on ${host}`, detail: `Using ${adapterName}.${missing}` };
    }
    if (status.via === 'generic') {
      return {
        state: 'fallback',
        text: `Not attached on ${host}`,
        detail: a
          ? `${adapterName.replace(/^the/, 'The')} found no chat box, so EcoPrompt is using a generic guess.`
          : 'No adapter for this site, so EcoPrompt is using a generic guess.'
      };
    }
    return {
      state: 'none',
      text: `Not attached on ${host}`,
      detail: a ? `Neither ${adapterName} nor a generic guess found a chat box.` : 'No chat box found.'
    };
  }

  root.EcoPromptSites = Object.freeze({
    ATTACHMENT_TOKENS_FLOOR,
    forHost,
    queryAll,
    matches,
    isSendButton,
    isRegenerateButton,
    parseThinkSeconds,
    countAttachments,
    createSendConfirmer,
    createResponseObserver,
    writeComposer,
    statusText
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
