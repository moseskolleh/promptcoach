// EcoPrompt Coach Core — Deterministic QMC Uncertainty Engine (PLAN.md Step 30)
//
// Computes P10 / P50 / P90 energy, water, and carbon distributions plus a
// normalized log-variance attribution across 5 independent sources of
// inference uncertainty using 512 deterministic Halton sequence points:
//   1. estimator      — tier/parameter estimator span or benchmark std
//   2. thinking       — hidden chain-of-thought token prior span
//   3. utilization    — server batching & load variance
//   4. infrastructure — PUE / WUE / grid CIF uncertainty
//   5. tokens         — tokenizer & pre-send output-length uncertainty
'use strict';

(function (root) {
  const HALTON_N = 512;
  const PRIMES = [2, 3, 5, 7, 11, 13];
  const CACHE_LIMIT = 256;

  // Acklam's rational approximation to the standard normal inverse CDF Φ⁻¹(p).
  function normInv(p) {
    const a1 = -39.69683028665376, a2 = 220.9460984245205, a3 = -275.9285104469687;
    const a4 = 138.3577518672690, a5 = -30.66479806614716, a6 = 2.506628277459239;
    const b1 = -54.47609879822406, b2 = 161.5858368580409, b3 = -155.6989798598866;
    const b4 = 66.80131188771972, b5 = -13.28068155288572;
    const c1 = -0.007784894002430293, c2 = -0.3223964580411365, c3 = -2.400758277161838;
    const c4 = -2.549732539343734, c5 = 4.374664141464968, c6 = 2.938163982698783;
    const d1 = 0.007784695709041462, d2 = 0.3224671290700398, d3 = 2.445134137142996;
    const d4 = 3.754408661907416;
    const pLow = 0.02425;
    const pHigh = 1 - pLow;
    if (p < pLow) {
      const q = Math.sqrt(-2 * Math.log(p));
      return (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
        ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
    }
    if (p <= pHigh) {
      const q = p - 0.5;
      const r = q * q;
      return (((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q /
        (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1);
    }
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  }

  function halton(index, base) {
    let result = 0;
    let f = 1 / base;
    let i = index;
    while (i > 0) {
      result += f * (i % base);
      i = Math.floor(i / base);
      f /= base;
    }
    return result;
  }

  // Precompute deterministic Halton uniforms U[dim][i] and standard normals Z[dim][i] once.
  const HALTON_U = PRIMES.map((base) => {
    const arr = new Float64Array(HALTON_N);
    for (let i = 0; i < HALTON_N; i++) arr[i] = halton(i + 1, base);
    return arr;
  });
  const HALTON_Z = HALTON_U.map((uArr) => {
    const zArr = new Float64Array(HALTON_N);
    for (let i = 0; i < HALTON_N; i++) zArr[i] = normInv(uArr[i]);
    return zArr;
  });

  const DRIVER_MESSAGES = Object.freeze({
    estimator: 'Most of this uncertainty comes from unmeasured model architecture and tier spread.',
    thinking: 'Most of this uncertainty is how many hidden reasoning tokens the model spends.',
    utilization: "Most of this uncertainty is how busy the provider's servers were (batch size & load).",
    infrastructure: 'Most of this uncertainty comes from data-center cooling, PUE, and grid carbon mix.',
    tokens: 'Most of this uncertainty is how long the generated reply will be before you send.'
  });

  const distCache = new Map();

  function bucketToken(n) {
    const x = Math.max(0, Math.round(Number(n) || 0));
    if (x <= 32) return x;
    if (x <= 500) return Math.round(x / 5) * 5;
    if (x <= 5000) return Math.round(x / 25) * 25;
    return Math.round(x / 100) * 100;
  }

  function varianceOf(arr) {
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i];
    const mean = sum / arr.length;
    let sq = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - mean;
      sq += d * d;
    }
    return sq / arr.length;
  }

  function quantileSorted(sorted, q) {
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function roundSharesTo100(weights) {
    const keys = Object.keys(weights);
    const raw = keys.map((k) => ({ key: k, exact: weights[k] * 100 }));
    const floored = raw.map((r) => ({ ...r, int: Math.floor(r.exact), rem: r.exact - Math.floor(r.exact) }));
    let remainder = 100 - floored.reduce((acc, r) => acc + r.int, 0);
    floored.sort((a, b) => b.rem - a.rem);
    for (let i = 0; i < remainder; i++) {
      floored[i % floored.length].int += 1;
    }
    const out = {};
    for (const r of floored) out[r.key] = r.int;
    return out;
  }

  /**
   * Run a 512-point deterministic Halton QMC simulation around `estimateImpact`.
   * Cached per `(modelId × bucketed tokens × options)` so calls take << 2 ms.
   */
  function estimateDistribution(engine, params = {}) {
    if (!engine || typeof engine.estimateImpact !== 'function') return null;
    const opts = params.options || {};
    const inTok = bucketToken(params.inputTokens);
    const outTok = bucketToken(params.outputTokens);
    const cacheKey = [
      params.modelId || '',
      inTok,
      outTok,
      opts.reasoningEffort || '',
      // Unknown is its own state: with no effort, the model's default.
      opts.thinkingOn === true ? 1 : opts.thinkingOn === false ? 0 : '',
      opts.multiAgent ? 1 : 0,
      opts.floorOnly ? 1 : 0,
      opts.regionKey || '',
      opts.includeEmbodied === false ? 0 : 1,
      opts.taskMultiplier || 1,
      opts.exactUsage ? 1 : 0,
      opts.calibrated ? 1 : 0,
      opts.isCode ? 1 : 0
    ].join('|');

    if (distCache.has(cacheKey)) {
      return distCache.get(cacheKey);
    }

    const base = engine.estimateImpact({
      modelId: params.modelId,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      options: opts
    });
    if (!base) return null;

    // 1. Estimator / benchmark spread (log-centered at 0 so median factor = 1.0)
    let sigmaEstimator = 0.14;
    let sigmaThinking = 0;
    let baseCenterWh = base.energy.wh;

    if (base.estimate && base.energy.range) {
      const lowWh = Math.max(1e-6, base.energy.range.lowWh);
      const highWh = base.energy.range.highWh !== null
        ? Math.max(lowWh * 1.05, base.energy.range.highWh)
        : lowWh * 4.0;
      baseCenterWh = Math.sqrt(lowWh * highWh);
      const totalHalfLog = 0.5 * Math.log(highWh / lowWh);
      const think = base.estimate.thinkingTokens;
      if (think && think.highTokens > 0) {
        const visOut = Math.max(1, Number(params.outputTokens) || 1);
        const thinkRatio = Math.log(1 + think.highTokens / visOut);
        const share = Math.min(0.82, Math.max(0.25, thinkRatio / (thinkRatio + 1.1)));
        sigmaThinking = (totalHalfLog * Math.sqrt(share)) / 1.28155;
        sigmaEstimator = (totalHalfLog * Math.sqrt(1 - share)) / 1.28155;
      } else {
        sigmaEstimator = Math.max(0.08, totalHalfLog / 1.28155);
      }
    } else if (base.energy.confidence) {
      const minWh = Math.max(1e-6, base.energy.confidence.minWh);
      const maxWh = Math.max(minWh * 1.02, base.energy.confidence.maxWh);
      sigmaEstimator = Math.max(0.05, Math.log(maxWh / minWh) / (2 * 1.64485));
    }

    // 2. Batching / utilization (median 1.0; narrower at measured benchmark points when exactUsage is true)
    const sigmaUtil = opts.exactUsage ? 0.12 : 0.28;

    // 3. Infrastructure PUE / WUE / CIF uncertainty
    const sigmaInfra = base.factors && base.factors.hostProxyOf ? 0.14 : 0.08;

    // 4. Tokenization & pre-send output-length error
    const inSigma = opts.exactUsage ? 0 : (opts.isCode ? 0.14 : 0.09);
    const outSigma = opts.exactUsage ? 0 : (opts.calibrated ? 0.14 : 0.30);
    const outShare = base.energy.wh > 0
      ? Math.min(0.95, Math.max(0.15, (base.energy.breakdown.outputWh || 0) / base.energy.wh))
      : 0.7;
    const sigmaTokens = Math.sqrt(
      Math.pow((1 - outShare) * inSigma, 2) + Math.pow(outShare * outSigma, 2)
    );

    const logEst = new Float64Array(HALTON_N);
    const logThink = new Float64Array(HALTON_N);
    const logUtil = new Float64Array(HALTON_N);
    const logInfra = new Float64Array(HALTON_N);
    const logTok = new Float64Array(HALTON_N);
    const samplesWh = new Float64Array(HALTON_N);

    const z0 = HALTON_Z[0];
    const z1 = HALTON_Z[1];
    const z2 = HALTON_Z[2];
    const z3 = HALTON_Z[3];
    const z4 = HALTON_Z[4];

    for (let i = 0; i < HALTON_N; i++) {
      const e0 = z0[i] * sigmaEstimator;
      const e1 = z1[i] * sigmaThinking;
      const e2 = z2[i] * sigmaUtil;
      const e3 = z3[i] * sigmaInfra;
      const e4 = z4[i] * sigmaTokens;
      logEst[i] = e0;
      logThink[i] = e1;
      logUtil[i] = e2;
      logInfra[i] = e3;
      logTok[i] = e4;
      samplesWh[i] = baseCenterWh * Math.exp(e0 + e1 + e2 + e3 + e4);
    }

    const sortedWh = Float64Array.from(samplesWh).sort();
    const p10Wh = quantileSorted(sortedWh, 0.10);
    const p50Wh = quantileSorted(sortedWh, 0.50);
    const p90Wh = quantileSorted(sortedWh, 0.90);
    let sumWh = 0;
    for (let i = 0; i < HALTON_N; i++) sumWh += samplesWh[i];
    const meanWh = sumWh / HALTON_N;

    const waterPerWh = base.energy.wh > 0 ? base.water.ml / base.energy.wh : 0;
    const carbonPerWh = base.energy.wh > 0 ? base.carbon.grams / base.energy.wh : 0;

    const rawVars = {
      estimator: varianceOf(logEst),
      thinking: varianceOf(logThink),
      utilization: varianceOf(logUtil),
      infrastructure: varianceOf(logInfra),
      tokens: varianceOf(logTok)
    };
    const totalVar = Object.values(rawVars).reduce((a, b) => a + b, 0) || 1;
    const fractions = {};
    for (const [k, v] of Object.entries(rawVars)) {
      fractions[k] = v / totalVar;
    }
    const percentages = roundSharesTo100(fractions);

    let topDriver = 'utilization';
    let topVal = -1;
    for (const [k, v] of Object.entries(fractions)) {
      if (v > topVal) {
        topVal = v;
        topDriver = k;
      }
    }

    const lowGrade = engine.gradeFor(p10Wh).grade;
    const highGrade = engine.gradeFor(p90Wh).grade;
    const gradeSpan = lowGrade === highGrade ? lowGrade : `${lowGrade}–${highGrade}`;

    const result = {
      samples: HALTON_N,
      energy: { p10Wh, p50Wh, p90Wh, meanWh },
      water: {
        p10Ml: p10Wh * waterPerWh,
        p50Ml: p50Wh * waterPerWh,
        p90Ml: p90Wh * waterPerWh
      },
      carbon: {
        p10G: p10Wh * carbonPerWh,
        p50G: p50Wh * carbonPerWh,
        p90G: p90Wh * carbonPerWh
      },
      gradeSpan,
      attribution: {
        fractions,
        percentages,
        primaryDriver: topDriver,
        summary: DRIVER_MESSAGES[topDriver]
      }
    };

    if (distCache.size >= CACHE_LIMIT) {
      const oldest = distCache.keys().next().value;
      distCache.delete(oldest);
    }
    distCache.set(cacheKey, result);
    return result;
  }

  const DistributionModule = {
    HALTON_N,
    estimateDistribution
  };

  // Attach convenience method directly onto ImpactEngine.prototype when loaded.
  const CoreRef = (root && root.EcoPromptCore) || (typeof require === 'function' ? require('./calculator') : null);
  if (CoreRef && CoreRef.ImpactEngine && !CoreRef.ImpactEngine.prototype.estimateDistribution) {
    CoreRef.ImpactEngine.prototype.estimateDistribution = function (params) {
      return estimateDistribution(this, params);
    };
  }

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, DistributionModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DistributionModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
