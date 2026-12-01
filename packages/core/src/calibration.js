// EcoPrompt Coach Core — Self-Calibrating Output Estimates (PLAN.md Step 21)
//
// Pre-send output length is the widest prior in per-query estimation. Once
// the response observer (Step 18) measures real reply lengths (`outTokensObs`),
// this module maintains a clipped EWMA of `log(observed / estimated)` per
// (provider family × task type), entirely on-device with zero prompt text.
//
// Becomes active after 5 observed samples in a bucket and tracks median
// absolute percentage error before vs. after calibration.
'use strict';

(function (root) {
  const CALIBRATION_MIN_SAMPLES = 5;
  const CALIBRATION_ALPHA = 0.3;
  const CALIBRATION_CLIP_LOG = Math.log(4); // [0.25x, 4.0x] outlier guard
  const CALIBRATION_MAX_PAIRS = 30;

  function getCore() {
    if (root && root.EcoPromptCore) return root.EcoPromptCore;
    return require('./calculator');
  }

  function clampNum(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function isPosNum(x) {
    return typeof x === 'number' && Number.isFinite(x) && x > 0;
  }

  function resolveBucketFamily(hostOrFamily) {
    const raw = String(hostOrFamily || '').trim().toLowerCase();
    if (!raw) return 'default';
    const Core = getCore();
    if (Core && typeof Core.familyForHost === 'function') {
      const fam = Core.familyForHost(raw);
      if (fam) return fam;
    }
    return /^[\w.-]{1,40}$/.test(raw) ? raw : 'default';
  }

  function calibrationBucketKey(hostOrFamily, taskType) {
    const fam = resolveBucketFamily(hostOrFamily);
    const task = typeof taskType === 'string' && /^[\w-]{1,40}$/.test(taskType) ? taskType : 'GENERAL';
    return `${fam}|${task}`;
  }

  function createCalibrationState() {
    return { v: 1, buckets: {} };
  }

  function sanitizeCalibrationState(raw) {
    if (!raw || typeof raw !== 'object' || raw.v !== 1 || !raw.buckets || typeof raw.buckets !== 'object') {
      return createCalibrationState();
    }
    const buckets = {};
    for (const [key, b] of Object.entries(raw.buckets)) {
      if (!/^[\w.-]{1,40}\|[\w-]{1,40}$/.test(key) || !b || typeof b !== 'object') continue;
      const samples = Number.isFinite(b.samples) && b.samples > 0 ? Math.round(b.samples) : 0;
      const ewmaLog = typeof b.ewmaLog === 'number' && Number.isFinite(b.ewmaLog)
        ? clampNum(b.ewmaLog, -CALIBRATION_CLIP_LOG, CALIBRATION_CLIP_LOG)
        : 0;
      if (!samples) continue;
      const pairs = Array.isArray(b.pairs)
        ? b.pairs
            .filter((p) => Array.isArray(p) && isPosNum(p[0]) && isPosNum(p[1]))
            .slice(-CALIBRATION_MAX_PAIRS)
            .map((p) => [Math.round(p[0]), Math.round(p[1])])
        : [];
      buckets[key] = { samples, ewmaLog, pairs };
    }
    return { v: 1, buckets };
  }

  /**
   * Incorporate one observed answer token count alongside its pre-send raw
   * heuristic estimate (`outTokensEst`). Returns a new sanitized state.
   */
  function recordCalibrationSample(state, { host, family, taskType = 'GENERAL', outTokensEst, outTokensObs } = {}) {
    const clean = sanitizeCalibrationState(state);
    if (!isPosNum(outTokensEst) || !isPosNum(outTokensObs)) return clean;
    const key = calibrationBucketKey(family || host, taskType);
    const logRatio = clampNum(Math.log(outTokensObs / outTokensEst), -CALIBRATION_CLIP_LOG, CALIBRATION_CLIP_LOG);
    const prev = clean.buckets[key];
    const samples = (prev ? prev.samples : 0) + 1;
    const ewmaLog = prev
      ? (1 - CALIBRATION_ALPHA) * prev.ewmaLog + CALIBRATION_ALPHA * logRatio
      : logRatio;
    const pairs = [...(prev ? prev.pairs : []), [Math.round(outTokensEst), Math.round(outTokensObs)]]
      .slice(-CALIBRATION_MAX_PAIRS);
    return {
      v: 1,
      buckets: {
        ...clean.buckets,
        [key]: { samples, ewmaLog, pairs }
      }
    };
  }

  /**
   * Look up the personal multiplier for `(family/host × taskType)`.
   * Active once `samples >= CALIBRATION_MIN_SAMPLES` (5).
   */
  function calibrationFactor(state, { host, family, taskType = 'GENERAL' } = {}) {
    const clean = sanitizeCalibrationState(state);
    const key = calibrationBucketKey(family || host, taskType);
    const bucket = clean.buckets[key];
    if (!bucket) return { active: false, factor: 1, samples: 0, key };
    if (bucket.samples < CALIBRATION_MIN_SAMPLES) {
      return { active: false, factor: 1, samples: bucket.samples, key };
    }
    const factor = clampNum(Math.exp(bucket.ewmaLog), 0.25, 4);
    return { active: true, factor, samples: bucket.samples, key };
  }

  /**
   * Scale an analyzer `outputEstimate` (`{ estimated, min, max }`) when the
   * bucket is calibrated and the prompt has no explicit length budget.
   */
  function applyOutputCalibration(outputEstimate, state, { host, family, taskType = 'GENERAL', explicitBudget = false } = {}) {
    if (!outputEstimate || explicitBudget) return outputEstimate;
    const cal = calibrationFactor(state, { host, family, taskType });
    if (!cal.active) return outputEstimate;
    const scaleTok = (n) => Math.max(1, Math.round(n * cal.factor));
    return {
      ...outputEstimate,
      uncalibrated: outputEstimate.estimated,
      estimated: scaleTok(outputEstimate.estimated),
      min: scaleTok(outputEstimate.min),
      max: scaleTok(outputEstimate.max),
      calibrated: {
        samples: cal.samples,
        factor: cal.factor,
        label: `calibrated to your last ${cal.samples} answers`
      }
    };
  }

  function median(nums) {
    if (!nums.length) return 0;
    const sorted = nums.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /**
   * Local accuracy summary across active buckets: median absolute percentage
   * error of uncalibrated heuristic vs. calibrated personal estimate.
   */
  function calibrationAccuracy(state) {
    const clean = sanitizeCalibrationState(state);
    const beforeErrs = [];
    const afterErrs = [];
    let totalSamples = 0;
    let activeBuckets = 0;

    for (const bucket of Object.values(clean.buckets)) {
      totalSamples += bucket.samples;
      if (bucket.samples < CALIBRATION_MIN_SAMPLES || !bucket.pairs.length) continue;
      activeBuckets += 1;
      const factor = clampNum(Math.exp(bucket.ewmaLog), 0.25, 4);
      for (const [est, obs] of bucket.pairs) {
        if (obs <= 0) continue;
        beforeErrs.push(Math.abs(est - obs) / obs);
        afterErrs.push(Math.abs(est * factor - obs) / obs);
      }
    }

    if (!activeBuckets || !afterErrs.length) {
      return {
        active: false,
        activeBuckets: 0,
        totalSamples,
        maeBeforePct: null,
        maeAfterPct: null,
        headline: totalSamples > 0
          ? `Learning your reply lengths (${totalSamples}/${CALIBRATION_MIN_SAMPLES} observed answers to activate)`
          : null
      };
    }

    const maeBeforePct = Math.round(median(beforeErrs) * 100);
    const maeAfterPct = Math.round(median(afterErrs) * 100);
    return {
      active: true,
      activeBuckets,
      totalSamples,
      maeBeforePct,
      maeAfterPct,
      headline: `Calibrated to ${totalSamples} observed answers · median error ${maeBeforePct}% → ${maeAfterPct}%`
    };
  }

  const CalibrationModule = {
    CALIBRATION_MIN_SAMPLES,
    CALIBRATION_ALPHA,
    calibrationBucketKey,
    createCalibrationState,
    sanitizeCalibrationState,
    recordCalibrationSample,
    calibrationFactor,
    applyOutputCalibration,
    calibrationAccuracy
  };

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, CalibrationModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CalibrationModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
