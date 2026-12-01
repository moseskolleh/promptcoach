// EcoPrompt Coach Core — Instant Zero-AI Answers (PLAN.md Step 25)
//
// Safe offline evaluator for queries that need zero LLM energy:
//   1. Arithmetic & percentages (shunting-yard parser — NEVER eval/Function)
//   2. Unit conversions (length, mass, volume, temperature, speed, data, time)
//   3. World clock & current date via Intl.DateTimeFormat
//
// Attaches to globalThis.EcoPromptCore in browsers and exports CommonJS in Node.
'use strict';

(function (root) {
  // ---------------------------------------------------------------------------
  // Number formatting
  // ---------------------------------------------------------------------------

  function formatAnswerNumber(n) {
    if (!Number.isFinite(n)) return null;
    if (Object.is(n, -0)) n = 0;
    const abs = Math.abs(n);
    if (abs > 0 && (abs >= 1e12 || abs < 1e-6)) return n.toExponential(4).replace(/\.?0+e/, 'e');
    if (Number.isInteger(n)) return n.toLocaleString('en-US');
    const decimals = abs >= 100 ? 2 : abs >= 1 ? 4 : 6;
    const rounded = Number(n.toFixed(decimals));
    return rounded.toLocaleString('en-US', { maximumFractionDigits: decimals });
  }

  function formatMoney(n, symbol) {
    const neg = n < 0 ? '-' : '';
    const abs = Math.round((Math.abs(n) + 1e-12) * 100) / 100;
    return `${neg}${symbol}${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  // ---------------------------------------------------------------------------
  // 1. Safe Shunting-Yard Expression Parser (no eval, no Function)
  // ---------------------------------------------------------------------------

  const OPS = Object.freeze({
    '+': { prec: 1, assoc: 'L', fn: (a, b) => a + b },
    '-': { prec: 1, assoc: 'L', fn: (a, b) => a - b },
    '*': { prec: 2, assoc: 'L', fn: (a, b) => a * b },
    '/': { prec: 2, assoc: 'L', fn: (a, b) => (b === 0 ? NaN : a / b) },
    '%': { prec: 2, assoc: 'L', fn: (a, b) => (b === 0 ? NaN : a % b) },
    '^': { prec: 3, assoc: 'R', fn: (a, b) => (Math.abs(b) > 1024 ? NaN : Math.pow(a, b)) }
  });

  function tokenizeExpr(expr) {
    const tokens = [];
    let i = 0;
    const s = expr.trim();
    if (!s || s.length > 240) return null;
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '(' || ch === ')') {
        tokens.push({ type: 'paren', value: ch });
        i++;
        continue;
      }
      const prev = tokens[tokens.length - 1];
      const unaryAllowed = !prev || (prev.type === 'op') || (prev.type === 'paren' && prev.value === '(');
      if ((ch === '+' || ch === '-') && unaryAllowed && /[\d.]/.test(s[i + 1] || '')) {
        const m = /^[+-]?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)/.exec(s.slice(i));
        if (!m) return null;
        const val = Number(m[0].replace(/,/g, ''));
        if (!Number.isFinite(val)) return null;
        tokens.push({ type: 'num', value: val });
        i += m[0].length;
        continue;
      }
      if ((ch === '-' || ch === '+') && unaryAllowed && s[i + 1] === '(') {
        tokens.push({ type: 'num', value: 0 });
        tokens.push({ type: 'op', value: ch });
        i++;
        continue;
      }
      if (/[\d.]/.test(ch)) {
        const m = /^(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)/.exec(s.slice(i));
        if (!m) return null;
        const val = Number(m[0].replace(/,/g, ''));
        if (!Number.isFinite(val)) return null;
        tokens.push({ type: 'num', value: val });
        i += m[0].length;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(OPS, ch)) {
        tokens.push({ type: 'op', value: ch });
        i++;
        continue;
      }
      return null;
    }
    return tokens.length ? tokens : null;
  }

  /** Safely evaluate a pure arithmetic expression string; returns finite number or null. */
  function evalSafeExpression(rawExpr) {
    if (typeof rawExpr !== 'string') return null;
    const normalized = rawExpr
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/−/g, '-')
      .replace(/\*\*/g, '^');
    const tokens = tokenizeExpr(normalized);
    if (!tokens) return null;

    // Require at least one operator or more than one token so bare "42" isn't "solved".
    if (!tokens.some((t) => t.type === 'op')) return null;

    const out = [];
    const stack = [];
    for (const tok of tokens) {
      if (tok.type === 'num') {
        out.push(tok);
      } else if (tok.type === 'op') {
        const o1 = OPS[tok.value];
        while (stack.length) {
          const top = stack[stack.length - 1];
          if (top.type !== 'op') break;
          const o2 = OPS[top.value];
          if ((o1.assoc === 'L' && o1.prec <= o2.prec) || (o1.assoc === 'R' && o1.prec < o2.prec)) {
            out.push(stack.pop());
          } else {
            break;
          }
        }
        stack.push(tok);
      } else if (tok.value === '(') {
        stack.push(tok);
      } else if (tok.value === ')') {
        let matched = false;
        while (stack.length) {
          const top = stack.pop();
          if (top.value === '(') { matched = true; break; }
          out.push(top);
        }
        if (!matched) return null;
      }
    }
    while (stack.length) {
      const top = stack.pop();
      if (top.type === 'paren') return null;
      out.push(top);
    }

    const vals = [];
    for (const tok of out) {
      if (tok.type === 'num') {
        vals.push(tok.value);
      } else {
        if (vals.length < 2) return null;
        const b = vals.pop();
        const a = vals.pop();
        const v = OPS[tok.value].fn(a, b);
        if (!Number.isFinite(v)) return null;
        vals.push(v);
      }
    }
    return vals.length === 1 && Number.isFinite(vals[0]) ? vals[0] : null;
  }

  function parseNumberList(raw) {
    const parts = raw.split(/[\s,]+/).filter((x) => x && x !== 'and');
    if (parts.length < 2) return null;
    const nums = parts.map((p) => Number(p));
    return nums.every(Number.isFinite) ? nums : null;
  }

  function evaluateArithmetic(text) {
    const cleaned = String(text || '')
      .trim()
      .replace(/^(?:hi|hey|hello)[,!.\s]+/i, '')
      .replace(/^(?:(?:could|can|would)\s+you\s+)?(?:please\s+)?/i, '')
      .replace(/[?.!]+$/, '')
      .trim();
    if (!cleaned || cleaned.length > 240) return null;

    // 1a. Percentage / tip: "Calculate a 15% tip on €84.50", "15% of 84.50", "what is 20% of $300"
    const pctHit = /^(?:(?:calculate|compute|find|what(?:'s|\s+is))\s+)?(?:a\s+|the\s+)?(\d+(?:\.\d+)?)\s*%\s*(?:(tip|discount|tax)\s+(?:on|of|for)|of)\s*([$€£¥])?\s*(\d+(?:,\d{3})*(?:\.\d+)?)$/i.exec(cleaned);
    if (pctHit) {
      const pct = Number(pctHit[1]);
      const mode = (pctHit[2] || '').toLowerCase();
      const sym = pctHit[3] || '';
      const base = Number(pctHit[4].replace(/,/g, ''));
      if (Number.isFinite(pct) && Number.isFinite(base)) {
        const part = (pct / 100) * base;
        const fmt = (v) => (sym ? formatMoney(v, sym) : formatAnswerNumber(v));
        const ans = fmt(part);
        let detail = `${pct}% of ${fmt(base)} = ${ans}`;
        if (mode === 'tip' || mode === 'tax') detail += ` (total ${fmt(base + part)})`;
        else if (mode === 'discount') detail += ` (after discount ${fmt(base - part)})`;
        return { kind: 'math', answer: ans, detail, pillLabel: `= ${ans} · no AI needed · 0 Wh` };
      }
    }

    // 1b. Sum / average / mean / median of a list: "sum of 3, 4, 5"
    const aggHit = /^(?:(?:calculate|compute|find|what(?:'s|\s+is))\s+)?(?:the\s+)?(sum|total|average|mean|median)\s+of\s+([\d,.\s]+(?:\s+and\s+[\d.]+)?)$/i.exec(cleaned);
    if (aggHit) {
      const op = aggHit[1].toLowerCase();
      const nums = parseNumberList(aggHit[2]);
      if (nums) {
        let val;
        if (op === 'sum' || op === 'total') val = nums.reduce((s, x) => s + x, 0);
        else if (op === 'average' || op === 'mean') val = nums.reduce((s, x) => s + x, 0) / nums.length;
        else {
          const sorted = [...nums].sort((a, b) => a - b);
          const mid = Math.floor(sorted.length / 2);
          val = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        }
        const ans = formatAnswerNumber(val);
        return { kind: 'math', answer: ans, detail: `${op} of ${nums.length} numbers = ${ans}`, pillLabel: `= ${ans} · no AI needed · 0 Wh` };
      }
    }

    // 1c. Arithmetic expression with optional leading cue ("what is 12 * 8", "compute (3.14 * 2) + 5")
    const stripped = cleaned
      .replace(/^(?:calculate|compute|evaluate|solve|how\s+much\s+is|what(?:'s|\s+is))\s+/i, '')
      .replace(/\bdivided\s+by\b/gi, '/')
      .replace(/\bmultiplied\s+by\b|\btimes\b/gi, '*')
      .replace(/\bplus\b/gi, '+')
      .replace(/\bminus\b/gi, '-')
      .replace(/\s+to\s+the\s+power\s+of\s+/gi, '^')
      .trim();

    const val = evalSafeExpression(stripped);
    if (val !== null) {
      const ans = formatAnswerNumber(val);
      if (ans !== null) {
        return { kind: 'math', answer: ans, detail: `${stripped} = ${ans}`, pillLabel: `= ${ans} · no AI needed · 0 Wh` };
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 2. Unit Conversion
  // ---------------------------------------------------------------------------

  // Linear units mapped to { dim, factor (to base unit), symbol }
  const LINEAR_UNITS = Object.freeze({
    // Length (base: meter)
    km: { dim: 'length', f: 1000, sym: 'km' },
    kilometer: { dim: 'length', f: 1000, sym: 'km' },
    kilometers: { dim: 'length', f: 1000, sym: 'km' },
    kilometre: { dim: 'length', f: 1000, sym: 'km' },
    kilometres: { dim: 'length', f: 1000, sym: 'km' },
    m: { dim: 'length', f: 1, sym: 'm' },
    meter: { dim: 'length', f: 1, sym: 'm' },
    meters: { dim: 'length', f: 1, sym: 'm' },
    metre: { dim: 'length', f: 1, sym: 'm' },
    metres: { dim: 'length', f: 1, sym: 'm' },
    cm: { dim: 'length', f: 0.01, sym: 'cm' },
    centimeter: { dim: 'length', f: 0.01, sym: 'cm' },
    centimeters: { dim: 'length', f: 0.01, sym: 'cm' },
    mm: { dim: 'length', f: 0.001, sym: 'mm' },
    millimeter: { dim: 'length', f: 0.001, sym: 'mm' },
    millimeters: { dim: 'length', f: 0.001, sym: 'mm' },
    mi: { dim: 'length', f: 1609.344, sym: 'mi' },
    mile: { dim: 'length', f: 1609.344, sym: 'mi' },
    miles: { dim: 'length', f: 1609.344, sym: 'mi' },
    yd: { dim: 'length', f: 0.9144, sym: 'yd' },
    yard: { dim: 'length', f: 0.9144, sym: 'yd' },
    yards: { dim: 'length', f: 0.9144, sym: 'yd' },
    ft: { dim: 'length', f: 0.3048, sym: 'ft' },
    foot: { dim: 'length', f: 0.3048, sym: 'ft' },
    feet: { dim: 'length', f: 0.3048, sym: 'ft' },
    in: { dim: 'length', f: 0.0254, sym: 'in' },
    inch: { dim: 'length', f: 0.0254, sym: 'in' },
    inches: { dim: 'length', f: 0.0254, sym: 'in' },

    // Mass (base: gram)
    kg: { dim: 'mass', f: 1000, sym: 'kg' },
    kilogram: { dim: 'mass', f: 1000, sym: 'kg' },
    kilograms: { dim: 'mass', f: 1000, sym: 'kg' },
    g: { dim: 'mass', f: 1, sym: 'g' },
    gram: { dim: 'mass', f: 1, sym: 'g' },
    grams: { dim: 'mass', f: 1, sym: 'g' },
    mg: { dim: 'mass', f: 0.001, sym: 'mg' },
    lb: { dim: 'mass', f: 453.59237, sym: 'lb' },
    lbs: { dim: 'mass', f: 453.59237, sym: 'lb' },
    pound: { dim: 'mass', f: 453.59237, sym: 'lb' },
    pounds: { dim: 'mass', f: 453.59237, sym: 'lb' },
    oz: { dim: 'mass', f: 28.349523125, sym: 'oz' },
    ounce: { dim: 'mass', f: 28.349523125, sym: 'oz' },
    ounces: { dim: 'mass', f: 28.349523125, sym: 'oz' },

    // Volume (base: mL)
    l: { dim: 'volume', f: 1000, sym: 'L' },
    liter: { dim: 'volume', f: 1000, sym: 'L' },
    liters: { dim: 'volume', f: 1000, sym: 'L' },
    litre: { dim: 'volume', f: 1000, sym: 'L' },
    litres: { dim: 'volume', f: 1000, sym: 'L' },
    ml: { dim: 'volume', f: 1, sym: 'mL' },
    milliliter: { dim: 'volume', f: 1, sym: 'mL' },
    milliliters: { dim: 'volume', f: 1, sym: 'mL' },
    gal: { dim: 'volume', f: 3785.411784, sym: 'gal' },
    gallon: { dim: 'volume', f: 3785.411784, sym: 'gal' },
    gallons: { dim: 'volume', f: 3785.411784, sym: 'gal' },
    cup: { dim: 'volume', f: 236.5882365, sym: 'cups' },
    cups: { dim: 'volume', f: 236.5882365, sym: 'cups' },
    tbsp: { dim: 'volume', f: 14.7867648, sym: 'tbsp' },
    tsp: { dim: 'volume', f: 4.92892159, sym: 'tsp' },

    // Speed (base: m/s)
    'm/s': { dim: 'speed', f: 1, sym: 'm/s' },
    'km/h': { dim: 'speed', f: 1 / 3.6, sym: 'km/h' },
    kph: { dim: 'speed', f: 1 / 3.6, sym: 'km/h' },
    mph: { dim: 'speed', f: 0.44704, sym: 'mph' },

    // Data size (base: byte, decimal SI)
    b: { dim: 'data', f: 1, sym: 'B' },
    byte: { dim: 'data', f: 1, sym: 'B' },
    bytes: { dim: 'data', f: 1, sym: 'B' },
    kb: { dim: 'data', f: 1e3, sym: 'KB' },
    kilobytes: { dim: 'data', f: 1e3, sym: 'KB' },
    mb: { dim: 'data', f: 1e6, sym: 'MB' },
    megabytes: { dim: 'data', f: 1e6, sym: 'MB' },
    gb: { dim: 'data', f: 1e9, sym: 'GB' },
    gigabytes: { dim: 'data', f: 1e9, sym: 'GB' },
    tb: { dim: 'data', f: 1e12, sym: 'TB' },
    terabytes: { dim: 'data', f: 1e12, sym: 'TB' },
    kib: { dim: 'data', f: 1024, sym: 'KiB' },
    mib: { dim: 'data', f: 1024 * 1024, sym: 'MiB' },
    gib: { dim: 'data', f: 1024 * 1024 * 1024, sym: 'GiB' },
    tib: { dim: 'data', f: 1024 * 1024 * 1024 * 1024, sym: 'TiB' },

    // Duration (base: second)
    sec: { dim: 'time', f: 1, sym: 's' },
    secs: { dim: 'time', f: 1, sym: 's' },
    second: { dim: 'time', f: 1, sym: 's' },
    seconds: { dim: 'time', f: 1, sym: 's' },
    min: { dim: 'time', f: 60, sym: 'min' },
    mins: { dim: 'time', f: 60, sym: 'min' },
    minute: { dim: 'time', f: 60, sym: 'min' },
    minutes: { dim: 'time', f: 60, sym: 'min' },
    hr: { dim: 'time', f: 3600, sym: 'hr' },
    hrs: { dim: 'time', f: 3600, sym: 'hr' },
    hour: { dim: 'time', f: 3600, sym: 'hr' },
    hours: { dim: 'time', f: 3600, sym: 'hr' },
    day: { dim: 'time', f: 86400, sym: 'days' },
    days: { dim: 'time', f: 86400, sym: 'days' },
    week: { dim: 'time', f: 604800, sym: 'weeks' },
    weeks: { dim: 'time', f: 604800, sym: 'weeks' }
  });

  const TEMP_ALIASES = Object.freeze({
    c: 'C', '°c': 'C', celsius: 'C', centigrade: 'C',
    f: 'F', '°f': 'F', fahrenheit: 'F',
    k: 'K', kelvin: 'K'
  });

  function convertTemp(value, from, to) {
    if (from === to) return value;
    let c;
    if (from === 'C') c = value;
    else if (from === 'F') c = (value - 32) * (5 / 9);
    else c = value - 273.15;
    if (to === 'C') return c;
    if (to === 'F') return c * (9 / 5) + 32;
    return c + 273.15;
  }

  function convertPair(val, rawFrom, rawTo) {
    const fKey = rawFrom.toLowerCase().trim();
    const tKey = rawTo.toLowerCase().trim();
    if (Object.prototype.hasOwnProperty.call(TEMP_ALIASES, fKey) && Object.prototype.hasOwnProperty.call(TEMP_ALIASES, tKey)) {
      const f = TEMP_ALIASES[fKey];
      const t = TEMP_ALIASES[tKey];
      const out = convertTemp(val, f, t);
      const tSym = t === 'K' ? 'K' : `°${t}`;
      const fSym = f === 'K' ? 'K' : `°${f}`;
      const numText = Number(out.toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 });
      const ans = `${numText} ${tSym}`;
      return { kind: 'unit', answer: ans, detail: `${formatAnswerNumber(val)} ${fSym} = ${ans}`, pillLabel: `= ${ans} · no AI needed · 0 Wh` };
    }
    if (Object.prototype.hasOwnProperty.call(LINEAR_UNITS, fKey) && Object.prototype.hasOwnProperty.call(LINEAR_UNITS, tKey)) {
      const uFrom = LINEAR_UNITS[fKey];
      const uTo = LINEAR_UNITS[tKey];
      if (uFrom.dim !== uTo.dim) return null;
      const out = (val * uFrom.f) / uTo.f;
      const decimals = Math.abs(out) >= 10 ? 2 : 4;
      const numText = Number(out.toFixed(decimals)).toLocaleString('en-US', { maximumFractionDigits: decimals });
      const ans = `${numText} ${uTo.sym}`;
      return { kind: 'unit', answer: ans, detail: `${formatAnswerNumber(val)} ${uFrom.sym} = ${ans}`, pillLabel: `= ${ans} · no AI needed · 0 Wh` };
    }
    return null;
  }

  function convertUnits(text) {
    const cleaned = String(text || '')
      .trim()
      .replace(/^(?:(?:could|can|would)\s+you\s+)?(?:please\s+)?/i, '')
      .replace(/[?.!]+$/, '')
      .trim();
    if (!cleaned || cleaned.length > 200) return null;

    // Form A: "Convert 5 km to miles", "26.2 miles in km", "what is 100°F in Celsius"
    const direct = /^(?:(?:convert|what(?:'s|\s+is)|how\s+much\s+is)\s+)?([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(°?[a-zA-Z/]+)\s+(?:to|in|into|as)\s+(°?[a-zA-Z/]+)$/i.exec(cleaned);
    if (direct) {
      return convertPair(Number(direct[1].replace(/,/g, '')), direct[2], direct[3]);
    }

    // Form B: "How many km is/are/in 26.2 miles"
    const reverse = /^how\s+many\s+(°?[a-zA-Z/]+)\s+(?:is|are|in|are\s+in)\s+([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(°?[a-zA-Z/]+)$/i.exec(cleaned);
    if (reverse) {
      return convertPair(Number(reverse[2].replace(/,/g, '')), reverse[3], reverse[1]);
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // 3. Offline World Clock & Date (Intl.DateTimeFormat)
  // ---------------------------------------------------------------------------

  const CITY_TIMEZONES = Object.freeze({
    utc: 'UTC', gmt: 'UTC',
    london: 'Europe/London', dublin: 'Europe/Dublin', lisbon: 'Europe/Lisbon',
    amsterdam: 'Europe/Amsterdam', rotterdam: 'Europe/Amsterdam', utrecht: 'Europe/Amsterdam',
    paris: 'Europe/Paris', berlin: 'Europe/Berlin', madrid: 'Europe/Madrid',
    rome: 'Europe/Rome', zurich: 'Europe/Zurich', brussels: 'Europe/Brussels',
    vienna: 'Europe/Vienna', warsaw: 'Europe/Warsaw', stockholm: 'Europe/Stockholm',
    oslo: 'Europe/Oslo', copenhagen: 'Europe/Copenhagen', helsinki: 'Europe/Helsinki',
    athens: 'Europe/Athens', istanbul: 'Europe/Istanbul',
    'new york': 'America/New_York', nyc: 'America/New_York', boston: 'America/New_York',
    miami: 'America/New_York', washington: 'America/New_York', toronto: 'America/Toronto',
    chicago: 'America/Chicago', dallas: 'America/Chicago', houston: 'America/Chicago',
    denver: 'America/Denver', phoenix: 'America/Phoenix',
    'los angeles': 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles',
    seattle: 'America/Los_Angeles', vancouver: 'America/Vancouver',
    'mexico city': 'America/Mexico_City', 'sao paulo': 'America/Sao_Paulo',
    'são paulo': 'America/Sao_Paulo', 'buenos aires': 'America/Argentina/Buenos_Aires',
    tokyo: 'Asia/Tokyo', osaka: 'Asia/Tokyo', seoul: 'Asia/Seoul',
    beijing: 'Asia/Shanghai', shanghai: 'Asia/Shanghai', 'hong kong': 'Asia/Hong_Kong',
    taipei: 'Asia/Taipei', singapore: 'Asia/Singapore', bangkok: 'Asia/Bangkok',
    jakarta: 'Asia/Jakarta', manila: 'Asia/Manila',
    mumbai: 'Asia/Kolkata', delhi: 'Asia/Kolkata', 'new delhi': 'Asia/Kolkata',
    bangalore: 'Asia/Kolkata', bengaluru: 'Asia/Kolkata',
    dubai: 'Asia/Dubai', riyadh: 'Asia/Riyadh',
    cairo: 'Africa/Cairo', lagos: 'Africa/Lagos', nairobi: 'Africa/Nairobi',
    johannesburg: 'Africa/Johannesburg', freetown: 'Africa/Freetown', accra: 'Africa/Accra',
    sydney: 'Australia/Sydney', melbourne: 'Australia/Melbourne',
    perth: 'Australia/Perth', auckland: 'Pacific/Auckland'
  });

  function formatCityTime(date, tz, label) {
    const timeStr = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date);
    const dayStr = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    }).format(date);
    const ans = `${timeStr} (${dayStr})`;
    return {
      kind: 'time',
      answer: ans,
      detail: label ? `${label} · ${tz}` : tz,
      pillLabel: `= ${timeStr} · no AI needed · 0 Wh`
    };
  }

  function resolveWorldTime(text, now = new Date()) {
    const cleaned = String(text || '')
      .trim()
      .replace(/^(?:(?:could|can|would)\s+you\s+)?(?:please\s+)?(?:tell\s+me\s+)?/i, '')
      .replace(/[?.!]+$/, '')
      .trim();
    if (!cleaned || cleaned.length > 160) return null;

    // Named city: "what time is it in Tokyo", "current time in New York", "time now in Amsterdam"
    const cityHit = /^(?:what(?:'s|\s+is)\s+the\s+(?:current\s+|local\s+)?time|what\s+time\s+is\s+it|current\s+time|time(?:\s+right)?(?:\s+now)?)\s+in\s+([A-Za-zÀ-ÿ'-]+(?:\s+[A-Za-zÀ-ÿ'-]+)*)$/i.exec(cleaned);
    if (cityHit) {
      const place = cityHit[1].trim();
      const tz = CITY_TIMEZONES[place.toLowerCase()];
      if (tz) return formatCityTime(now, tz, place);
    }

    // Local device time/date: "what time is it", "what's today's date", "what day is today"
    if (/^(?:what(?:'s|\s+is)\s+the\s+(?:current\s+|local\s+)?time|what\s+time\s+is\s+it(?:\s+right\s+now|\s+now)?|current\s+time)$/i.test(cleaned)) {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      return formatCityTime(now, tz, 'Local time');
    }
    if (/^(?:what(?:'s|\s+is)\s+(?:today'?s\s+)?date(?:\s+today)?|today'?s\s+date|what\s+(?:day|date)\s+is\s+(?:it|today))$/i.test(cleaned)) {
      const dateStr = new Intl.DateTimeFormat('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
      return {
        kind: 'time',
        answer: dateStr,
        detail: 'Device calendar',
        pillLabel: `= ${dateStr} · 0 Wh`
      };
    }

    return null;
  }

  /**
   * Solve a prompt locally at 0 Wh when it is pure arithmetic, a unit
   * conversion, or a clock/date lookup (PLAN.md Step 25). Returns null for
   * anything else (including prompts asking for code, stories, or explanations).
   */
  function solveInstantQuery(text, opts = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > 260) return null;
    if (/```|\b(?:write|essay|poem|story|implement|function|python|javascript|explain\s+why|history\s+of)\b/i.test(text)) {
      return null;
    }
    const now = opts.now instanceof Date ? opts.now : new Date();
    const res = convertUnits(text) || evaluateArithmetic(text) || resolveWorldTime(text, now);
    return res ? { ...res, energyWh: 0 } : null;
  }

  const InstantModule = {
    evalSafeExpression,
    evaluateArithmetic,
    convertUnits,
    resolveWorldTime,
    solveInstantQuery,
    CITY_TIMEZONES
  };

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, InstantModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = InstantModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
