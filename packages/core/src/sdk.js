// EcoPrompt Coach Core — SDK Footprint Wrapper (PLAN.md Step 36)
//
// Reads exact token counts (input, output, cached input, and reasoning tokens)
// from OpenAI and Anthropic SDK responses so developer workloads need zero
// token-count guesswork, and wraps SDK clients non-invasively via Proxy.
'use strict';

(function (root) {
  function getCore() {
    return typeof module !== 'undefined' && module.exports
      ? { ...require('./calculator.js'), ...require('./conversions.js'), ...require('./present.js') }
      : root.EcoPromptCore;
  }

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

  /**
   * Normalize an OpenAI (chat.completions or responses) or Anthropic
   * (messages) response's `usage` block + `model` string into exact token
   * counts.
   */
  function extractSdkUsage(response) {
    if (!response || typeof response !== 'object') return null;
    const u = response.usage;
    if (!u || typeof u !== 'object') return null;

    // OpenAI chat.completions: prompt_tokens, completion_tokens
    // OpenAI responses: input_tokens, output_tokens, input_tokens_details, output_tokens_details
    // Anthropic messages: input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens
    const promptDetails = u.prompt_tokens_details || u.input_tokens_details || {};
    const completionDetails = u.completion_tokens_details || u.output_tokens_details || {};

    const cachedTokens = num(promptDetails.cached_tokens) + num(u.cache_read_input_tokens);
    const cacheCreateTokens = num(u.cache_creation_input_tokens);
    const rawIn = u.prompt_tokens !== undefined ? num(u.prompt_tokens) : num(u.input_tokens) + cachedTokens + cacheCreateTokens;
    const uncachedInputTokens = Math.max(0, rawIn - cachedTokens);
    const reasoningTokens = num(completionDetails.reasoning_tokens);
    const rawOut = u.completion_tokens !== undefined ? num(u.completion_tokens) : num(u.output_tokens);
    // OpenAI completion_tokens already includes reasoning_tokens; separate visible vs reasoning.
    const visibleOutputTokens = rawOut >= reasoningTokens && u.completion_tokens !== undefined
      ? rawOut - reasoningTokens
      : rawOut;

    return {
      rawModel: typeof response.model === 'string' ? response.model : null,
      inputTokens: rawIn,
      uncachedInputTokens,
      cachedInputTokens: cachedTokens,
      outputTokens: visibleOutputTokens,
      reasoningTokens,
      totalDecodeTokens: visibleOutputTokens + reasoningTokens
    };
  }

  /** Map a vendor API model string (with optional -YYYYMMDD or -YYYY-MM-DD date suffix) to a catalog id. */
  function resolveCatalogModelId(engine, rawModel, fallbackModelId) {
    const Core = getCore();
    if (typeof rawModel === 'string' && rawModel.trim()) {
      const clean = rawModel.trim().toLowerCase();
      if (engine.getModel(clean)) return clean;
      // Strip date suffix (-20260928 or -2026-09-29 or :latest)
      const stripped = clean
        .replace(/:.*$/, '')
        .replace(/-\d{4}-\d{2}-\d{2}$/, '')
        .replace(/-\d{8}$/, '');
      if (engine.getModel(stripped)) return stripped;
      const ids = engine.listModels({ includeReference: true }).map((m) => m.id);
      for (const family of ['openai', 'anthropic', 'google', 'mistral', 'xai', 'deepseek', 'meta']) {
        const hit = Core.detectModelFromLabels('', [clean], { family, modelIds: ids });
        if (hit && hit.modelId && engine.getModel(hit.modelId)) return hit.modelId;
      }
    }
    return fallbackModelId || Core.DEFAULT_MODEL_ID;
  }

  /**
   * Compute an exact-token Impact from an OpenAI or Anthropic SDK response.
   * Cached input tokens are discounted by `cacheDiscount` (default 0.25), and
   * when exact `reasoningTokens` are reported by the API, decode is priced on
   * `outputTokens + reasoningTokens` with `reasoningEffort: 'none'` so hidden
   * tokens are counted once rather than guessed. Otherwise
   * `opts.options.reasoningEffort` is priced where the model offers it, else
   * at the model's default (core effortFor), as the web and popup do.
   */
  function impactFromUsage(engine, response, opts = {}) {
    const usage = extractSdkUsage(response);
    if (!usage) return null;
    const modelId = resolveCatalogModelId(engine, opts.modelId || usage.rawModel, opts.fallbackModelId);
    const cacheDiscount = typeof opts.cacheDiscount === 'number' && opts.cacheDiscount >= 0 && opts.cacheDiscount <= 1
      ? opts.cacheDiscount
      : 0.25;
    const effectiveInput = usage.uncachedInputTokens + usage.cachedInputTokens * cacheDiscount;
    const exactReasoning = usage.reasoningTokens > 0;
    const given = opts.options || {};
    const Core = getCore();
    // A level the model doesn't offer is priced at its default, as the web
    // and the popup price it (effortFor), not raw: Claude Fable 5.2 has no
    // "none", so "none" there would price a model it isn't. Its default
    // reads as no pick, which prices the same.
    const picked = given.reasoningEffort && typeof Core.effortFor === 'function'
      ? Core.effortFor(engine.getModel(modelId), given.reasoningEffort) || undefined
      : given.reasoningEffort;
    const effort = exactReasoning ? 'none' : picked;
    const impact = engine.estimateImpact({
      modelId,
      inputTokens: effectiveInput,
      outputTokens: exactReasoning ? usage.totalDecodeTokens : usage.outputTokens,
      options: {
        ...given,
        regionKey: opts.regionKey || given.regionKey,
        reasoningEffort: effort,
        // The page's effort rule (thinkingFor): a picked thinking level
        // means thinking is on; reported reasoning tokens are counted once,
        // as output, with thinking off.
        thinkingOn: exactReasoning
          ? false
          : typeof Core.thinkingFor === 'function' ? Core.thinkingFor(effort, given.thinkingOn) : given.thinkingOn
      }
    });
    if (!impact) return null;
    return { impact, usage, modelId };
  }

  /**
   * Wrap an OpenAI or Anthropic JS SDK client with automatic per-call and
   * session footprint accounting (PLAN.md Step 36).
   */
  function withFootprint(client, opts = {}) {
    if (!client || typeof client !== 'object') throw new TypeError('withFootprint expects an SDK client object');
    const Core = getCore();
    const engine = opts.engine || (Core.createBundledEngine
      ? Core.createBundledEngine().engine
      : new Core.ImpactEngine({
          models: require('./data/models.json'),
          grids: require('./data/grids.json'),
          equivalents: require('./data/equivalents.json'),
          precomputed: require('./data/precomputed.json')
        }));
    const converters = opts.converters || Core.createConverters(engine.equivalents);
    const history = [];

    const session = {
      calls: () => history.length,
      totals: () => engine.aggregate(history.map((h) => h.impact)),
      relatableTotals: (label = 'this session') => converters.forTotals(engine.aggregate(history.map((h) => h.impact)), label),
      reset: () => { history.length = 0; }
    };

    function recordResponse(res) {
      const priced = impactFromUsage(engine, res, opts);
      if (!priced) return res;
      const record = {
        impact: priced.impact,
        usage: priced.usage,
        modelId: priced.modelId,
        relatable: converters.forImpact(priced.impact)
      };
      history.push(record);
      if (typeof opts.onFootprint === 'function') opts.onFootprint(record, session);
      try {
        Object.defineProperty(res, 'ecoprompt', { value: record, enumerable: false, configurable: true });
      } catch (err) {
        /* frozen response object */
      }
      return res;
    }

    function wrap(target) {
      return new Proxy(target, {
        get(obj, prop, receiver) {
          if (prop === 'ecopromptSession') return session;
          const val = Reflect.get(obj, prop, receiver);
          if (typeof val === 'function') {
            return function wrappedMethod(...args) {
              const out = val.apply(obj, args);
              if (out && typeof out.then === 'function') {
                return out.then(recordResponse);
              }
              return recordResponse(out);
            };
          }
          if (val && typeof val === 'object') return wrap(val);
          return val;
        }
      });
    }

    return wrap(client);
  }

  const SdkModule = {
    extractSdkUsage,
    resolveCatalogModelId,
    impactFromUsage,
    withFootprint
  };

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, SdkModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SdkModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
