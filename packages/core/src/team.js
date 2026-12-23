// EcoPrompt Coach Core — Aggregate-Only Team File & Zero-Backend Rollup
// (PLAN.md Steps 41 & 42)
//
// Produces and merges privacy-preserving summary files (`ecoprompt-team-v1`):
//   • Calendar-day granularity only ('YYYY-MM-DD') — never sub-day timestamps
//   • Totals by eco-grade, provider family, and calendar day — never per-query rows
//   • Zero prompt text, zero URLs, zero conversation hashes
//   • Synchronous SHA-256 content hash for integrity verification
//   • Per-contributor breakdown hidden whenever fewer than 5 files are merged
'use strict';

(function (root) {
  const TEAM_SCHEMA = 'ecoprompt-team-v1';
  const TEAM_MIN_CONTRIBUTORS = 5;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const TOKEN_RE = /^[\w.-]{1,60}$/;
  const GRADES = ['A', 'B', 'C', 'D', 'E'];

  function getCore() {
    if (root && root.EcoPromptCore) return root.EcoPromptCore;
    return require('./calculator');
  }

  // Pure-JS synchronous SHA-256 (FIPS 180-4) so integrity hashes work identically
  // in Node, browser main thread, and offline file:// pages without async ceremony.
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Hex(str) {
    const bytes = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(str)
      : Uint8Array.from(Buffer.from(str, 'utf8'));
    const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
    const bitLenLo = (bytes.length * 8) >>> 0;
    const padLen = ((bytes.length + 9 + 63) & ~63);
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, bitLenHi, false);
    view.setUint32(padLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map((n) => n.toString(16).padStart(8, '0'))
      .join('');
  }

  function localDate(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function inferFamily(modelId, host) {
    const id = String(modelId || '').toLowerCase();
    if (/^(?:gpt-|o\d)/.test(id)) return 'openai';
    if (id.startsWith('claude-')) return 'anthropic';
    if (id.startsWith('gemini-') || id.startsWith('gemma-')) return 'google';
    if (id.startsWith('mistral-')) return 'mistral';
    if (id.startsWith('deepseek-')) return 'deepseek';
    if (id.startsWith('grok-')) return 'xai';
    if (id.startsWith('muse-') || id.startsWith('llama-')) return 'meta';
    if (id.startsWith('kimi-')) return 'moonshot';
    if (id.startsWith('glm-')) return 'zai';
    if (id.startsWith('qwen')) return 'alibaba';
    const Core = getCore();
    const byHost = Core && typeof Core.familyForHost === 'function' ? Core.familyForHost(host) : null;
    return byHost || 'other';
  }

  function isCount(x) {
    return typeof x === 'number' && Number.isFinite(x) && x >= 0;
  }

  // Display names for the provider families a team file groups by (the
  // keys inferFamily and familyForHost return), spelled as models.json
  // spells the providers.
  const FAMILY_NAMES = Object.freeze({
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    google: 'Google',
    mistral: 'Mistral AI',
    deepseek: 'DeepSeek',
    xai: 'xAI',
    meta: 'Meta',
    moonshot: 'Moonshot AI',
    zai: 'Z.ai',
    alibaba: 'Alibaba',
    microsoft: 'Microsoft',
    other: 'Other providers'
  });

  /** A team file's family key as people say it ('openai' -> 'OpenAI'); unknown keys pass through. */
  function familyName(key) {
    return Object.prototype.hasOwnProperty.call(FAMILY_NAMES, key) ? FAMILY_NAMES[key] : String(key);
  }

  function canonicalPayload(fileWithoutHash) {
    const { contentHash, ...rest } = fileWithoutHash;
    return JSON.stringify(rest);
  }

  /**
   * Build an aggregate-only `ecoprompt-team-v1` object from history rows.
   * Strips all per-query rows, sub-day timestamps, conversation keys, and any
   * unknown properties.
   */
  function buildTeamFile(input, opts = {}) {
    const Core = getCore();
    const rawRows = Array.isArray(input)
      ? input
      : (input && Array.isArray(input.queries) ? input.queries : []);

    const valid = rawRows.filter((r) => r && typeof r === 'object' && Number.isFinite(r.ts) && r.ts > 0 && isCount(r.energyWh));
    const byGrade = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    const byFamily = {};
    const dayGroups = {};

    for (const r of valid) {
      const date = localDate(r.ts);
      if (opts.fromDate && date < opts.fromDate) continue;
      if (opts.toDate && date > opts.toDate) continue;
      (dayGroups[date] = dayGroups[date] || []).push(r);
      if (GRADES.includes(r.grade)) byGrade[r.grade] += 1;
      const fam = inferFamily(r.modelId, r.host);
      if (!byFamily[fam]) byFamily[fam] = { queries: 0, energyWh: 0, waterMl: 0, carbonG: 0 };
      byFamily[fam].queries += 1;
      byFamily[fam].energyWh += Number(r.energyWh) || 0;
      byFamily[fam].waterMl += Number(r.waterMl) || 0;
      byFamily[fam].carbonG += Number(r.carbonG) || 0;
    }

    const dates = Object.keys(dayGroups).sort();
    const filteredRows = dates.flatMap((d) => dayGroups[d]);
    const rawTotals = Core.aggregateImpacts(filteredRows);

    // Keep observed accuracy totals without leaking arbitrary host strings.
    const totals = {
      queries: rawTotals.queries,
      energyWh: rawTotals.energyWh,
      waterMl: rawTotals.waterMl,
      carbonG: rawTotals.carbonG
    };
    if (rawTotals.range) totals.range = rawTotals.range;
    if (rawTotals.observed) {
      totals.observed = {
        queries: rawTotals.observed.queries,
        outTokensEst: rawTotals.observed.outTokensEst,
        outTokensObs: rawTotals.observed.outTokensObs,
        energyWhEst: rawTotals.observed.energyWhEst,
        energyWhObs: rawTotals.observed.energyWhObs
      };
    }

    const byDay = {};
    for (const d of dates) {
      const dayAgg = Core.aggregateImpacts(dayGroups[d]);
      const item = {
        queries: dayAgg.queries,
        energyWh: dayAgg.energyWh,
        waterMl: dayAgg.waterMl,
        carbonG: dayAgg.carbonG
      };
      if (dayAgg.range) item.range = dayAgg.range;
      byDay[d] = item;
    }

    const exportedDate = DATE_RE.test(opts.exportedDate || '') ? opts.exportedDate : localDate(Date.now());
    const savingsWh = isCount(opts.savingsWh) ? opts.savingsWh : 0;
    const base = {
      schema: TEAM_SCHEMA,
      v: 1,
      exportedDate,
      fromDate: dates[0] || null,
      toDate: dates[dates.length - 1] || null,
      activeDays: dates.length,
      savingsWh,
      totals,
      byGrade,
      byFamily,
      byDay
    };
    return {
      ...base,
      contentHash: sha256Hex(canonicalPayload(base))
    };
  }

  /**
   * Validate and sanitize an untrusted JSON object as a team file (or convert
   * a personal extension history export `{ queries: [...] }` on the fly).
   * Returns null if invalid.
   */
  function parseTeamOrHistoryFile(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (Array.isArray(raw.queries)) {
      return buildTeamFile(raw.queries);
    }
    if (raw.schema !== TEAM_SCHEMA || raw.v !== 1 || !raw.totals || typeof raw.totals !== 'object') {
      return null;
    }
    const cleanGrade = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    if (raw.byGrade && typeof raw.byGrade === 'object') {
      for (const g of GRADES) {
        if (isCount(raw.byGrade[g])) cleanGrade[g] = Math.round(raw.byGrade[g]);
      }
    }
    const cleanFamily = {};
    if (raw.byFamily && typeof raw.byFamily === 'object') {
      for (const [fam, v] of Object.entries(raw.byFamily)) {
        if (!TOKEN_RE.test(fam) || !v || typeof v !== 'object') continue;
        cleanFamily[fam] = {
          queries: isCount(v.queries) ? Math.round(v.queries) : 0,
          energyWh: isCount(v.energyWh) ? v.energyWh : 0,
          waterMl: isCount(v.waterMl) ? v.waterMl : 0,
          carbonG: isCount(v.carbonG) ? v.carbonG : 0
        };
      }
    }
    const cleanDay = {};
    if (raw.byDay && typeof raw.byDay === 'object') {
      for (const [d, v] of Object.entries(raw.byDay)) {
        if (!DATE_RE.test(d) || !v || typeof v !== 'object') continue;
        const item = {
          queries: isCount(v.queries) ? Math.round(v.queries) : 0,
          energyWh: isCount(v.energyWh) ? v.energyWh : 0,
          waterMl: isCount(v.waterMl) ? v.waterMl : 0,
          carbonG: isCount(v.carbonG) ? v.carbonG : 0
        };
        if (v.range && typeof v.range === 'object' && isCount(v.range.lowWh)) {
          item.range = {
            lowWh: v.range.lowWh,
            highWh: isCount(v.range.highWh) ? v.range.highWh : null,
            lowMl: isCount(v.range.lowMl) ? v.range.lowMl : 0,
            highMl: isCount(v.range.highMl) ? v.range.highMl : null,
            lowG: isCount(v.range.lowG) ? v.range.lowG : 0,
            highG: isCount(v.range.highG) ? v.range.highG : null
          };
        }
        cleanDay[d] = item;
      }
    }
    const dates = Object.keys(cleanDay).sort();
    const t = raw.totals;
    const totals = {
      queries: isCount(t.queries) ? Math.round(t.queries) : 0,
      energyWh: isCount(t.energyWh) ? t.energyWh : 0,
      waterMl: isCount(t.waterMl) ? t.waterMl : 0,
      carbonG: isCount(t.carbonG) ? t.carbonG : 0
    };
    if (t.range && typeof t.range === 'object' && isCount(t.range.lowWh)) {
      totals.range = {
        lowWh: t.range.lowWh,
        highWh: isCount(t.range.highWh) ? t.range.highWh : null,
        lowMl: isCount(t.range.lowMl) ? t.range.lowMl : 0,
        highMl: isCount(t.range.highMl) ? t.range.highMl : null,
        lowG: isCount(t.range.lowG) ? t.range.lowG : 0,
        highG: isCount(t.range.highG) ? t.range.highG : null
      };
    }
    if (t.observed && typeof t.observed === 'object' && isCount(t.observed.queries)) {
      totals.observed = {
        queries: Math.round(t.observed.queries),
        outTokensEst: isCount(t.observed.outTokensEst) ? Math.round(t.observed.outTokensEst) : 0,
        outTokensObs: isCount(t.observed.outTokensObs) ? Math.round(t.observed.outTokensObs) : 0,
        energyWhEst: isCount(t.observed.energyWhEst) ? t.observed.energyWhEst : 0,
        energyWhObs: isCount(t.observed.energyWhObs) ? t.observed.energyWhObs : 0
      };
    }
    const base = {
      schema: TEAM_SCHEMA,
      v: 1,
      exportedDate: DATE_RE.test(raw.exportedDate || '') ? raw.exportedDate : localDate(Date.now()),
      fromDate: DATE_RE.test(raw.fromDate || '') ? raw.fromDate : (dates[0] || null),
      toDate: DATE_RE.test(raw.toDate || '') ? raw.toDate : (dates[dates.length - 1] || null),
      activeDays: dates.length,
      savingsWh: isCount(raw.savingsWh) ? raw.savingsWh : 0,
      totals,
      byGrade: cleanGrade,
      byFamily: cleanFamily,
      byDay: cleanDay
    };
    const expectedHash = sha256Hex(canonicalPayload(base));
    return {
      ...base,
      contentHash: typeof raw.contentHash === 'string' ? raw.contentHash : expectedHash,
      hashValid: typeof raw.contentHash === 'string' ? raw.contentHash === expectedHash : true
    };
  }

  /**
   * Merge N team files (or personal history exports) offline in the browser.
   * Per-contributor rows are omitted (`null`) whenever `contributors < 5`.
   */
  function mergeTeamFiles(rawFiles) {
    const Core = getCore();
    const files = (Array.isArray(rawFiles) ? rawFiles : []).map(parseTeamOrHistoryFile).filter(Boolean);
    const byGrade = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    const byFamily = {};
    const dayBuckets = {};
    let savingsWh = 0;

    for (const f of files) {
      savingsWh += Number(f.savingsWh) || 0;
      for (const g of GRADES) byGrade[g] += f.byGrade[g] || 0;
      for (const [fam, v] of Object.entries(f.byFamily)) {
        if (!byFamily[fam]) byFamily[fam] = { queries: 0, energyWh: 0, waterMl: 0, carbonG: 0 };
        byFamily[fam].queries += v.queries;
        byFamily[fam].energyWh += v.energyWh;
        byFamily[fam].waterMl += v.waterMl;
        byFamily[fam].carbonG += v.carbonG;
      }
      for (const [d, v] of Object.entries(f.byDay)) {
        (dayBuckets[d] = dayBuckets[d] || []).push(v);
      }
    }

    const dates = Object.keys(dayBuckets).sort();
    const byDay = {};
    for (const d of dates) {
      byDay[d] = Core.aggregateImpacts(dayBuckets[d]);
    }
    const totals = Core.aggregateImpacts(files.map((f) => f.totals));

    // Privacy threshold (PLAN.md Step 42): never expose per-person rows below 5 contributors.
    const perContributor = files.length >= TEAM_MIN_CONTRIBUTORS
      ? files.map((f, i) => ({
          label: `Member ${i + 1}`,
          queries: f.totals.queries,
          energyWh: f.totals.energyWh,
          waterMl: f.totals.waterMl,
          carbonG: f.totals.carbonG,
          activeDays: f.activeDays
        }))
      : null;

    return {
      contributors: files.length,
      fromDate: dates[0] || null,
      toDate: dates[dates.length - 1] || null,
      activeDays: dates.length,
      savingsWh,
      totals,
      byGrade,
      byFamily,
      byDay,
      perContributor
    };
  }

  function csvCell(val) {
    const s = val === undefined || val === null ? '' : String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  /** Export a merged team / personal rollup as a sustainability-report CSV. */
  function teamReportToCsv(merged) {
    const Core = getCore();
    const fig = Core && typeof Core.figure === 'function' ? Core.figure : (n) => String(n);
    const lines = [
      ['section', 'key', 'queries', 'energy_wh', 'water_ml', 'carbon_g', 'low_wh', 'high_wh'].join(',')
    ];
    if (!merged) return lines.join('\n') + '\n';
    const r = merged.totals.range;
    lines.push([
      'summary',
      `${merged.contributors} contributor(s)`,
      merged.totals.queries,
      fig(merged.totals.energyWh),
      fig(merged.totals.waterMl),
      fig(merged.totals.carbonG),
      r ? fig(r.lowWh) : '',
      r && r.highWh !== null ? fig(r.highWh) : ''
    ].map(csvCell).join(','));

    for (const g of GRADES) {
      lines.push(['grade', g, merged.byGrade[g] || 0, '', '', '', '', ''].map(csvCell).join(','));
    }
    for (const [fam, v] of Object.entries(merged.byFamily).sort((a, b) => b[1].energyWh - a[1].energyWh)) {
      lines.push(['family', fam, v.queries, fig(v.energyWh), fig(v.waterMl), fig(v.carbonG), '', ''].map(csvCell).join(','));
    }
    for (const [d, v] of Object.entries(merged.byDay)) {
      const dr = v.range;
      lines.push([
        'day',
        d,
        v.queries,
        fig(v.energyWh),
        fig(v.waterMl),
        fig(v.carbonG),
        dr ? fig(dr.lowWh) : '',
        dr && dr.highWh !== null ? fig(dr.highWh) : ''
      ].map(csvCell).join(','));
    }
    return lines.join('\n') + '\n';
  }

  const TeamModule = {
    TEAM_SCHEMA,
    TEAM_MIN_CONTRIBUTORS,
    FAMILY_NAMES,
    familyName,
    sha256Hex,
    buildTeamFile,
    parseTeamOrHistoryFile,
    mergeTeamFiles,
    teamReportToCsv
  };

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, TeamModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TeamModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
