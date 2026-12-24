// Type declarations for @ecoprompt/core. Hand-written; the runtime is plain
// CommonJS with no build step (see index.js). Keep in sync when the engine's
// public surface changes — the analyzer/engine tests exercise every export.

export type Grade = 'A' | 'B' | 'C' | 'D' | 'E';
export type ReasoningEffort = 'low' | 'standard' | 'high';
/** Every effort level a provider can name, cheapest first (METHODOLOGY §2.5.7). */
export type EffortLevel = 'none' | 'low' | 'standard' | 'high' | 'xhigh' | 'max';
export type EffortVocabulary = 'anthropic' | 'openai' | 'google' | 'xai' | 'deepseek' | 'meta';
export type QueryCategory = 'short' | 'medium' | 'long';
export type DataSource = 'measured' | 'benchmarked' | 'extrapolated' | 'anchored';
/** current = pickable today (released 2026+); reference = older entry kept as evidence and for stored history. */
export type ModelStatus = 'current' | 'reference';
export type ThinkingMode = 'always' | 'adaptive' | 'optional' | 'none';

// ----------------------------------------------------------------- data files

export interface BenchPoint {
  input_tokens: number;
  output_tokens: number;
  energy_wh_mean: number;
  energy_wh_std?: number;
}

export interface ProviderAnchor {
  energy_wh?: number;
  water_ml?: number;
  carbon_g?: number;
  /** What the provider's figure covers; anchors with a wider boundary than the engine are not reproduced by it. */
  boundary?: string;
  label?: string;
}

/** Provenance of one fact: fetched = a primary page was opened on checked_on. */
export interface SourceRef {
  url: string;
  status: 'fetched' | 'search-only';
  checked_on: string;
  /** Which facts this source backs, e.g. "params, released". */
  fact?: string;
}

export interface ModelEntry {
  model_id: string;
  name: string;
  provider: string;
  host: string;
  host_key?: string;
  size_class?: string;
  data_source?: DataSource;
  /** Defaults to 'current' for bundles that predate schema v3. */
  status?: ModelStatus;
  /** ISO date (YYYY, YYYY-MM or YYYY-MM-DD). Required for current entries. */
  released?: string;
  superseded_by?: string | null;
  /** Defaults from is_reasoning for bundles that predate schema v3. */
  thinking?: ThinkingMode;
  /** @deprecated schema v2; use thinking. */
  is_reasoning?: boolean;
  /** Which provider's effort labels apply (EFFORT_VOCABULARIES). */
  effort_vocab?: EffortVocabulary;
  /** The provider's documented default effort; used when none is given. */
  default_effort?: EffortLevel | 'medium';
  open_weight?: boolean;
  /** Parameter counts in billions; active_b is per token at decode. */
  params?: { total_b: number; active_b: number; precision?: string };
  /** How an unmeasured model is estimated (METHODOLOGY §2.5). Replaces performance. */
  estimate?: { method: EstimateMethod; tier?: 'small' | 'frontier' };
  /** Reference entries only: the tier this entry is evidence for. */
  tier?: 'small' | 'frontier';
  /** Reference thinking entries only: the non-thinking sibling it pairs with. */
  thinking_pair_of?: string;
  sources?: SourceRef[];
  provider_reported_anchor?: ProviderAnchor;
  /** Benchmark points. A current entry must cite them in performance_source. */
  performance?: { short: BenchPoint; medium: BenchPoint; long: BenchPoint };
  performance_source?: { url: string; status: 'fetched' | 'search-only' };
}

export interface ModelsData {
  _metadata?: Record<string, unknown>;
  models: ModelEntry[];
}

export interface ProviderGrid {
  name: string;
  pue: number;
  wue_onsite_l_per_kwh: number;
  wue_offsite_l_per_kwh: number;
  cif_kgco2e_per_kwh: number;
  notes?: string;
  source?: string;
  /**
   * In grids.json, a host with no fetched figures names the host whose
   * figures it borrows and carries none of its own; the engine fills them in.
   */
  proxy_of?: string;
}

export interface GridsData {
  _metadata?: Record<string, unknown>;
  lifecycle?: { embodied_factor: number; notes?: string };
  providers: Record<string, ProviderGrid>;
  regions?: Record<string, { name: string; cif_kgco2e_per_kwh: number }>;
}

export interface EquivalentsData {
  _metadata?: Record<string, unknown>;
  factors: Record<string, number>;
}

// -------------------------------------------------------------------- engine

export interface Coefficients {
  /** Wh per input token (prefill). */
  eIn: number;
  /** Wh per output token (decode). */
  eOut: number;
  /** Wh per request (fixed overhead; for reasoning models includes hidden thinking). */
  eFixed: number;
  /** Energy-weighted relative uncertainty of the benchmark points, 0.05–0.6. */
  relStd: number;
}

export interface ModelSummary {
  id: string;
  name: string;
  provider: string;
  host: string;
  sizeClass?: string;
  dataSource: DataSource | string;
  status: ModelStatus;
  released: string | null;
  thinking: ThinkingMode;
  /** thinking !== 'none' */
  isReasoning: boolean;
}

export interface ModelRecord extends ModelSummary {
  hostKey: string;
  anchor: ProviderAnchor | null;
  defaultEffort: EffortLevel | null;
  effortVocab: EffortVocabulary | null;
  params: { total_b: number; active_b: number; precision?: string } | null;
  tier: string | null;
  thinkingPairOf: string | null;
  /** A reference entry's successor id; null for a current model or a line that ended. */
  supersededBy: string | null;
  /** Set for an estimated model; bench is then empty. */
  estimate: { method: EstimateMethod; band: { low: number; high: number } | null; tierMembers: ModelRecord[] | null; inputs: EstimateInfo['inputs'] } | null;
  bench: BenchPoint[];
  benchMaxInput: number;
  benchMaxOutput: number;
  coefficients: Coefficients;
}

export interface ImpactOptions {
  /** Task-type energy multiplier (image ×3, agentic ×2, …); non-positive values are treated as 1. */
  taskMultiplier?: number;
  /** An EffortLevel or alias ('medium'); unknown or missing means the model's default_effort, else 'standard'. */
  reasoningEffort?: EffortLevel | 'medium' | string;
  /** Several agents answer at once (Grok Heavy): an estimated model's figure becomes a floor. */
  multiAgent?: boolean;
  /**
   * The page shows thinking switched on: an optional-thinking model pays the least thinking, like one that always thinks.
   * Left out with a reasoningEffort given, the switch is unknown: thinking may not run, so the low end is 0. To price
   * "a picked level means thinking on" (as every shipped surface does), pass thinkingFor(effort), or build the
   * options with impactOptions, so a pick of the model's default prices as no pick.
   * Left out (unknown) with no reasoningEffort either, an optional model is in its catalog default state:
   * default_effort "none" means off, a thinking level means on; with no default_effort thinking is not assumed.
   */
  thinkingOn?: boolean;
  /** Override the carbon grid (regions in grids.json); energy and water are unaffected. */
  regionKey?: string;
  /** Direct carbon-intensity override in kgCO2e/kWh. */
  cifOverride?: number;
  /** Include the lifecycle (embodied) uplift on carbon. Default true. */
  includeEmbodied?: boolean;
}

export interface ImpactRequest {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  options?: ImpactOptions;
}

export interface GradeResult {
  grade: Grade;
  /** 0–100, log-scaled: 0.05 Wh ≈ 100, 30 Wh ≈ 0. */
  score: number;
}

export interface ImpactGrade extends GradeResult {
  /** The figure is a lower bound (input clamped), so the grade is a floor. */
  provisional?: boolean;
  /** Grades of the range's ends, for an estimated model; high is null for a floor. */
  range?: { low: Grade; high: Grade | null };
  /** Show range.low–range.high, not grade. */
  rangeOnly?: boolean;
  /** "At least range.low": several agents answered and their count is unknown. */
  floor?: boolean;
}

export type EstimateMethod = 'active-params' | 'tier';

export interface EstimateInfo {
  method: EstimateMethod;
  rangeOnly: boolean;
  /** Hidden thinking tokens assumed, low and high; null for a model that does not think. */
  thinkingTokens: { lowTokens: number; highTokens: number } | null;
  inputs:
    | { activeB: number; totalB: number; bits: number; gpus: number; calibratedOn: string[]; ecologitsCommit: string }
    | { tier: string; members: string[] };
}

export interface Impact {
  model: ModelSummary;
  tokens: { input: number; output: number; total: number };
  category: QueryCategory;
  energy: {
    wh: number;
    kwh: number;
    breakdown: { fixedWh: number; inputWh: number; outputWh: number };
    perTokenOutMwh: number;
    /** True when the request lies beyond the measured token range or off the benchmark effort, and always for an estimated model. */
    extrapolated: boolean;
    /** Set when the input ran past the fitted range: the figure is a lower bound. */
    clamped: { term: 'input'; atTokens: number; requestedTokens: number; fittedMaxTokens: number; reason: string } | null;
    /** For an estimated model, the estimate's range; maxWh is null for a floor. */
    confidence: { minWh: number; maxWh: number | null };
    /**
     * Only for a model nobody has measured. With rangeOnly set, show lowWh–highWh, never wh.
     * A floor (several agents, count unknown) has highWh null: show "at least lowWh".
     */
    range: { lowWh: number; highWh: number | null; rangeOnly: boolean; floor: boolean } | null;
  };
  water: {
    ml: number;
    l: number;
    breakdown: { onsiteMl: number; offsiteMl: number };
    range: { lowMl: number; highMl: number | null } | null;
  };
  carbon: {
    gCO2e: number;
    kgCO2e: number;
    operationalG: number;
    embodiedG: number;
    range: { lowG: number; highG: number | null } | null;
  };
  grade: ImpactGrade;
  /** How an unmeasured model was estimated (METHODOLOGY §2.5); null for benchmarked models. */
  estimate: EstimateInfo | null;
  factors: {
    taskMultiplier: number;
    reasoningEffort: EffortLevel | null;
    /** Optional-thinking models: whether thinking was priced on. Null for every other model. */
    thinkingOn: boolean | null;
    pue: number;
    wueOnsite: number;
    wueOffsite: number;
    cif: number;
    cifSource: string;
    cifHostDefault: number;
    /** The host whose figures this host borrows, or null. */
    hostProxyOf: string | null;
    embodiedFactor: number;
  };
}

export interface Comparison {
  /** Sorted most-efficient first. */
  results: Impact[];
  recommendation: string | null;
  best: Impact | null;
  worst: Impact | null;
  potentialSavings: {
    energyWh: number;
    waterMl: number;
    carbonG: number;
    /** Unrounded fraction saved, 0–1. */
    ratio: number;
    /** Rounded percentage; never 100 unless the best option uses zero energy. */
    percentage: number;
  } | null;
}

export interface ObservedBucket {
  queries: number;
  outTokensEst: number;
  outTokensObs: number;
  energyWhEst: number;
  energyWhObs: number;
}

export interface ObservedTotals extends ObservedBucket {
  byHost: Record<string, ObservedBucket>;
  byTask: Record<string, ObservedBucket>;
}

export interface Totals {
  queries: number;
  energyWh: number;
  waterMl: number;
  carbonG: number;
  /**
   * Present only when some entry was an estimate: lows summed with lows,
   * highs with highs. One floor makes every high null.
   */
  range?: {
    lowWh: number; highWh: number | null;
    lowMl: number; highMl: number | null;
    lowG: number; highG: number | null;
  };
  /** Present only when at least one query carried an observed answer length (PLAN.md Steps 18–19). */
  observed?: ObservedTotals;
}

/** Flat history record as stored by the extension and mobile app. */
export interface HistoryLike {
  energyWh?: number;
  waterMl?: number;
  carbonG?: number;
  /** An estimate's range, when the record is one; a null highWh is a floor. */
  lowWh?: number;
  highWh?: number | null;
  [key: string]: unknown;
}

export interface Region {
  key: string;
  name: string;
  cif: number;
}

/**
 * What an engine worked out from a catalog, ready to store (PLAN.md Step 13):
 * each model's coefficients and the thinking pairs. scripts/sync-core.js
 * writes it to data/precomputed.json and into each app's bundle.
 */
export interface Precomputed {
  v: 1;
  models: Record<string, {
    coefficients: Coefficients;
    benchMaxInput: number;
    benchMaxOutput: number;
    estimate: { method: EstimateMethod; band: { low: number; high: number } | null; members: string[] | null; inputs: unknown } | null;
  }>;
  pairs: Array<{ thinking: string; base: { id: string; coefficients: Coefficients; benchMaxInput: number } }>;
}
export function precompute(engine: ImpactEngine): Precomputed;
/** How many fits and estimates have run, for the zero-at-start-up test. */
export const ENGINE_STATS: { fits: number; estimates: number };

export class ImpactEngine {
  /** With `precomputed` for this same catalog, the engine starts without fitting. */
  constructor(bundle: { models: ModelsData; grids: GridsData; equivalents?: EquivalentsData | null; precomputed?: Precomputed | null });
  meta: Record<string, unknown>;
  grids: GridsData;
  equivalents: EquivalentsData | null;
  embodiedFactor: number;
  models: Record<string, ModelRecord>;
  /** What the estimators derive from the reference entries (METHODOLOGY §2.5). */
  evidence: {
    calibration: { entries: string[]; k: number; kLow: number; kHigh: number; inPerOut: number; fixedTokens: number; benchMaxInput: number; benchMaxOutput: number } | null;
    tiers: Record<string, ModelRecord[]>;
    pairs: Array<{ thinking: ModelRecord; base: { id: string; coefficients: Coefficients; benchMaxInput: number } }>;
  };
  /** Current models only, unless includeReference is set. */
  listModels(options?: { includeReference?: boolean }): ModelSummary[];
  getModel(modelId: string): ModelRecord | null;
  /** The current model that replaced this one (itself when current); null when its line ended or the id is unknown. */
  currentSuccessor(modelId: string): string | null;
  /** A saved model choice brought up to date: kept, moved to its successor, or moved to DEFAULT_MODEL_ID. */
  migrateModelId(modelId: string | null | undefined): ModelMigration;
  getCategory(inputTokens: number, outputTokens: number): QueryCategory;
  getRegionCif(regionKey?: string | null): number | null;
  listRegions(): Region[];
  estimateImpact(request: ImpactRequest): Impact | null;
  estimateTurn(request: {
    modelId: string;
    newInputTokens: number;
    contextTokens?: number;
    outputTokens: number;
    cacheDiscount?: number;
    options?: ImpactOptions;
  }): TurnEstimate | null;
  gradeFor(energyWh: number): GradeResult;
  /**
   * Omitting modelIds compares what listModels() would list. optionsFor gives
   * each model its own options (compareOptionsFor: the picked effort where a
   * model offers it, else its default); else every model gets `options`.
   */
  compareModels(request: {
    modelIds?: string[];
    includeReference?: boolean;
    inputTokens: number;
    outputTokens: number;
    options?: ImpactOptions;
    optionsFor?: (model: ModelRecord) => ImpactOptions;
  }): Comparison;
  /** Totals over impacts, history records, or earlier totals (a day's summary). */
  aggregate(impacts: Array<Impact | HistoryLike | Totals | null | undefined> | null | undefined): Totals;
}

export interface TurnEstimate {
  modelId: string;
  newInputTokens: number;
  contextTokens: number;
  outputTokens: number;
  cacheDiscount: number;
  turnOne: Impact;
  cached: Impact;
  uncached: Impact;
  multiplierMin: number;
  multiplierMax: number;
  needsFreshStart: boolean;
}

export function fitCoefficients(bench: BenchPoint[]): Coefficients;
/** A site's default model; null for an unknown site or one whose models aren't in the catalog. */
export function autoDetectModel(hostname: string): string | null;

export interface HostDefault {
  modelId: string | null;
  /** The site is supported; with no modelId, its current models aren't in the catalog yet. */
  known: boolean;
  /** The site routes per prompt, so its model can't be read off the page. */
  routed: boolean;
  family: string | null;
}
export function hostDefault(hostname: string): HostDefault;
export function familyForHost(hostname: string): string | null;
export function isRoutedHost(hostname: string): boolean;

export interface ModelDetection {
  /** Null with an effort: a mode with no model of its own; pair it with the site default. */
  modelId: string | null;
  effort: EffortLevel | null;
  /** Several agents answer at once (Grok Heavy, Muse Contemplating). */
  multiAgent: boolean;
  matchedText: string;
  source: 'label' | 'mode' | 'unknown-generation';
  /** A label named a later generation than the catalog carries. */
  unknownGeneration?: boolean;
}
export function detectModelFromLabels(
  hostname: string,
  labels: Array<string | { text: string; active?: boolean }>,
  opts?: { family?: string; modelIds?: string[] }
): ModelDetection | null;
export const REASONING_EFFORT: Record<ReasoningEffort, number>;
export const EFFORT_LEVELS: Record<EffortLevel, { rank: number; low: number; high: number }>;
export const EFFORT_VOCABULARIES: Record<EffortVocabulary, {
  status: 'fetched' | 'search-only';
  appDefault: EffortLevel | null;
  labels: Record<string, EffortLevel | { level: EffortLevel; multiAgent: boolean }>;
}>;
/** Canonical level for a key or alias, any case; null when unknown. */
export function effortLevel(key: unknown): EffortLevel | null;
/** What one label in a provider's app means; null when it is not an effort setting. */
export function effortFromLabel(vocab: string, label: string): { level: EffortLevel; multiAgent: boolean } | null;
export const GRADE_BANDS: Array<{ grade: Grade; maxWh: number }>;
export const MODEL_STATUSES: ModelStatus[];
/** engine.aggregate without an engine: it needs no catalog. */
export function aggregateImpacts(impacts: Array<Impact | HistoryLike | Totals | null | undefined> | null | undefined): Totals;
/** The one default model every surface starts from (PLAN.md Step 7). */
export const DEFAULT_MODEL_ID: string;

export interface ModelMigration {
  modelId: string;
  /** True only when a saved id moved, so the caller can say so once. */
  changed: boolean;
  from: string | null;
  via: 'kept' | 'successor' | 'default';
}
export const THINKING_MODES: ThinkingMode[];
export const ESTIMATE_METHODS: EstimateMethod[];
/** EcoLogits constants, ported from genai-impact/ecologits at `commit`. */
export const ECOLOGITS: {
  commit: string;
  gpuEnergyAlpha: number; gpuEnergyBeta: number; gpuEnergyGamma: number;
  latencyAlpha: number; latencyBeta: number; latencyGamma: number;
  gpuMemoryGb: number; serverGpus: number; serverPowerKw: number; batchSize: number; defaultBits: number;
};
export const PRECISION_BITS: Record<string, number>;
export function ecologitsGpuCount(totalB: number, bits: number): number;
export function ecologitsItWhPerToken(activeB: number, totalB: number, bits?: number): { gpus: number; wh: number };

// ------------------------------------------------------------------ analyzer

export type TaskType =
  | 'IMAGE_GENERATION'
  | 'AGENTIC_TASK'
  | 'CODE_GENERATION'
  | 'CREATIVE_WRITING'
  | 'DATA_ANALYSIS'
  | 'TEXT_SUMMARIZATION'
  | 'TRANSLATION'
  | 'QUESTION_ANSWERING'
  | 'GENERAL';

export interface TaskTypeConfig {
  keywords: Array<string | RegExp | { kw: string; weight: number }>;
  energyMultiplier: number;
  typicalOutputTokens: number | null;
  displayName: string;
  description: string;
}

export interface TaskTypeResult {
  type: TaskType;
  displayName: string;
  description: string;
  confidence: number;
  energyMultiplier: number;
}

export interface SpecialQuery {
  type: 'math' | 'location' | 'weather' | 'time';
  title: string;
  description: string;
  impact: string;
  savingsPercent: number;
}

export interface PoliteWords {
  found: Array<{ phrase: string; count: number; tokensSaved: number; example: string }>;
  totalTokensSaved: number;
}

export type OutputBudget =
  | {
      kind: 'words' | 'tokens' | 'characters' | 'sentence' | 'paragraph' | 'lines' | 'bullets' | 'items' | 'yes_no' | 'word';
      phrase: string;
      capTokens: number;
    }
  | { kind: 'style'; phrase: string; factor: number };

export interface OutputEstimate {
  estimated: number;
  min: number;
  max: number;
  /** What the task type alone would predict, before any budget. */
  baseline: number;
  budgeted: boolean;
  /** Set when the offline solver answers the query (solveInstantQuery): a short answer, INSTANT_ANSWER_TOKENS. */
  instant?: true;
}

export type TipKind =
  | 'special_query'
  | 'polite_words'
  | 'task_specific'
  | 'length'
  | 'output_budget'
  | 'output_budget_ok'
  | 'output_budget_long'
  | 'model'
  /** Added by coachTips, never by the analyzer: a lower reasoning effort. */
  | 'effort';

export interface Tip {
  kind: TipKind;
  priority: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  description: string;
  impact: string;
  savingsPercent: number;
  /** Present on special_query tips. */
  type?: SpecialQuery['type'];
}

export interface PromptAnalysis {
  originalText: string;
  tokens: number;
  taskType: string;
  taskTypeRaw: TaskType;
  taskConfidence: number;
  taskDescription: string;
  energyMultiplier: number;
  politeWords: PoliteWords;
  outputBudget: OutputBudget | null;
  outputEstimate: OutputEstimate;
  tips: Tip[];
  optimizedTokenEstimate: number;
}

export function estimateTokens(text: string): number;
/**
 * What the detectors share, built once per analysis (PLAN.md Step 12). On a
 * prompt over 12k characters they read only its first and last 6k
 * (`scanned`); `tokens` counts all of it.
 */
export interface PromptContext {
  text: string;
  scanned: string;
  windowed: boolean;
  spans: Array<{ start: number; end: number }>;
  masked: string;
  tokens: number;
}
export function createPromptContext(text: string): PromptContext;
/** Each detector takes a prompt's text or its PromptContext. */
export function detectTaskType(input: string | PromptContext): TaskTypeResult;
export function detectSpecialQueryType(input: string | PromptContext): SpecialQuery | null;
export function detectPoliteWords(input: string | PromptContext): PoliteWords;
export function detectOutputBudget(input: string | PromptContext): OutputBudget | null;
export function maskProtectedSpans(text: string): string;
/** How many protected-span scans have run, for the one-scan test. */
export const ANALYZER_STATS: { spanScans: number };
/** Output tokens a model would write for a query the offline solver answers: one short line. */
export const INSTANT_ANSWER_TOKENS: number;
export function estimateOutputTokens(taskType: TaskType | string, inputTokens: number, budget?: OutputBudget | null): OutputEstimate;
export function getOptimizationTips(
  politeWords: PoliteWords,
  taskType: TaskTypeResult,
  tokens: number,
  originalText?: string | PromptContext,
  outputBudget?: OutputBudget | null
): Tip[];
/** The whole prompt with courtesy trimmed, from its text or its PromptContext. */
export function generateOptimizedPrompt(input: string | PromptContext): string;
export function analyzePrompt(text: string): PromptAnalysis | null;
export const TASK_TYPES: Record<TaskType, TaskTypeConfig>;
export const POLITE_PHRASES: Array<{ pattern: RegExp; word: string; tokens: number; anchored?: boolean }>;

// --------------------------------------------------------------- conversions

export interface Relatable {
  /** Everyday equivalent, e.g. "4 minutes of an LED bulb". */
  primary: string;
  /** Technical figure, e.g. "0.42 Wh". */
  secondary: string;
}

export interface Converters {
  energy(wh: number): Relatable;
  water(ml: number): Relatable;
  carbon(g: number): Relatable;
  /** "between … and …"; a null high end is a floor, "at least …". */
  energyRange(lowWh: number, highWh: number | null): Relatable;
  waterRange(lowMl: number, highMl: number | null): Relatable;
  carbonRange(lowG: number, highG: number | null): Relatable;
  /**
   * An estimated model always shows its range: "between … and …" when it
   * thinks, "at least …" for a floor, "about …" with the range as the
   * secondary otherwise. `times` repeats the same query.
   */
  forImpact(impact: Impact, times?: number): { energy: Relatable; water: Relatable; carbon: Relatable };
  /**
   * forImpact for impacts shown side by side (Compare): one everyday unit per
   * metric across the whole set, so a bigger number always means a bigger
   * footprint. The thing is chosen from every figure the rows show; the whole
   * column then takes one step of its ladder (seconds → minutes → hours of an
   * LED bulb, drops → teaspoons → glasses of water) at which every count is
   * under 1,000 and every low end at least 0.1. A metric no unit fits shows
   * its technical figure on every row (everyday: false). A null impact gives
   * null. opts.unitFrom: other impacts to take the thing from instead (the
   * coach keeps the thing it showed while only the effort changes).
   */
  forImpacts(
    impacts: Array<Impact | null>,
    opts?: { unitFrom?: Array<Impact | null> }
  ): Array<{ energy: Relatable & { everyday: boolean }; water: Relatable & { everyday: boolean }; carbon: Relatable & { everyday: boolean } } | null>;
  /**
   * An amount of one metric beside a forImpacts set (Compare's saving per 100
   * queries): in the column's everyday unit, a time or distance stepped up to
   * a larger unit from 100 ("6.4 days of an LED bulb"), when it counts under
   * 1,000 of it; else, or when the column reads technical, in its own
   * everyday unit. sameUnit says which.
   */
  inSharedUnit(impacts: Array<Impact | null>, metric: 'energy' | 'water' | 'carbon', amount: number): Relatable & { sameUnit: boolean };
  /** "Your 142 queries this week used …"; with { team: true }, "Your team's 480 queries used …". */
  forTotals(totals: Totals, periodLabel?: string | null, opts?: { team?: boolean }): { energy: Relatable; water: Relatable; carbon: Relatable; sentence: string };
  factors: Record<string, number>;
}

export function createConverters(equivalents?: EquivalentsData | null): Converters;

/** How to label an impact on screen (PLAN.md Step 8). */
export interface ImpactDescription {
  estimated: boolean;
  method: EstimateMethod | null;
  /** "Estimate · from similar models" (tier) or "Estimate · from model size" (active-params); null when measured or benchmarked. */
  methodChip: string | null;
  /** The method chip and the note as one chip: "Estimate · from similar models · probably an overestimate"; null when measured or benchmarked. */
  chipText: string | null;
  rangeOnly: boolean;
  floor: boolean;
  lowWh: number;
  /** Null for a floor. */
  highWh: number | null;
  /**
   * The one figure to lead with: the median of the engine's simulated runs when a distribution was passed,
   * else the range's geometric centre for a model that thinks, else the figure itself. Null for a floor.
   */
  likelyWh: number | null;
  /** "most likely about 2.48 Wh"; null for a floor. */
  likelyText: string | null;
  /** The figure to show: the range when the model thinks, "≥ …" for a floor, else the point. */
  whText: string;
  /** The Wh range of an estimate; null when measured or benchmarked. */
  rangeText: string | null;
  /** "B", "B–E" when the range crosses a band, or "≥ C" for a floor. */
  gradeText: string;
  gradeLow: Grade;
  /** Null for a floor. */
  gradeHigh: Grade | null;
  /** Every grade the range covers, cheapest first: ['B', 'C', 'D', 'E']; a floor runs to E. */
  gradeSpan: Grade[];
  /** For screen readers: "Eco-grade B to E". */
  gradeLabel: string;
  /** "Probably an overestimate" on every estimate; null otherwise. */
  note: string | null;
  noteReason: string | null;
}

export interface SavingClaim {
  /** "percent" only when the ranges do not overlap; "probably" otherwise. */
  claim: 'percent' | 'probably';
  percentage: number | null;
  /** True when the percentage is better's dearest end against worse's cheapest. */
  atLeast: boolean;
  energyWh: number | null;
}

// ---------------------------------------------------------------- present.js
// What every surface shows the same way (PLAN.md Step 13).

/** Each grade's colour; the CSS --grade-a…e properties must match. */
export const GRADE_COLORS: Readonly<Record<Grade, string>>;
/** Each grade as a dot, for text-only places such as a <select>. */
export const GRADE_DOTS: Readonly<Record<Grade, string>>;
export function gradeColor(grade: string | null | undefined): string | null;
/** The grade's dot, or "⚪" without a grade. */
export function gradeDot(grade: string | null | undefined): string;
/** A CSS background: the grade's colour, or a gradient across a grade range. Null without a description. */
export function gradeBackground(desc: ImpactDescription | null | undefined): string | null;

/** The one rounding rule: three significant figures, at most three decimals. */
export function figure(value: number): string;
/** 0.052 Wh, 1.23 Wh, 16.7 Wh, 1.20 kWh. */
export function formatWh(wh: number): string;
/** 0.420 mL, 42.0 mL, 1.20 L. */
export function formatMl(ml: number): string;
/** 0.231 g CO₂e, 1.20 kg CO₂e. */
export function formatG(g: number): string;
/** A grid's intensity from kg CO₂e/kWh: "353 g CO₂e/kWh". */
export function formatCif(cifKgPerKwh: number): string;
/** "12,400". */
export function formatCount(n: number): string;
/** "3.3×", "0.6×", "12×"; null when either side is non-positive. */
export function formatRatio(numerator: number, denominator: number): string | null;
/** Two formatted ends as one range, sharing their unit; a null high end is a floor ("≥ …"). */
export function joinRange(lowText: string, highText: string | null | undefined): string;
export function formatWhRange(lowWh: number, highWh: number | null): string;
/** "4 minutes of an LED bulb (0.667 Wh)", or the technical figure alone when it is already the primary. */
export function withTechnical(rel: { primary: string; secondary: string }): string;
/** The technical figure to show beside an everyday one: '' when the primary already is it. */
export function technicalBeside(rel: { primary: string; secondary: string }): string;
/** A technical figure (three significant figures), past 999 with separators: "2,440". */
export function wideFigure(value: number): string;
/**
 * One prefix for technical figures shown together (a Compare column no
 * everyday unit fits): kWh / L / kg only when every figure reaches it, else
 * Wh / mL / g. Returns a formatter for one figure of that metric.
 */
export function columnFigureFormat(metric: 'energy' | 'water' | 'carbon', values: number[]): (value: number) => string;
export const METHOD_CHIPS: Record<EstimateMethod, string>;

export interface ReceiptDescription {
  pillText: string;
  gradeText: string;
  gradeLow: Grade;
  gradeHigh: Grade | null;
  gradeLabel: string;
  estimated: boolean;
  whText: string;
  headline: string;
  comparison: string | null;
  capHint: string | null;
}

/** `distribution` is engine.estimateDistribution for the same query: its median becomes likelyWh. */
export function describeImpact(impact: Impact, distribution?: { energy: { p50Wh: number } } | null): ImpactDescription;
export function describeReceipt(input: {
  observed: Impact;
  estimated?: Impact | null;
  capped?: Impact | null;
  outTokensObs: number;
  outTokensEst?: number | null;
  thinkSeconds?: number | null;
}): ReceiptDescription;
export function savingClaim(better: Impact, worse: Impact): SavingClaim | null;
/** How one row of a comparison stands against its greenest (first) row. */
export interface VersusGreenest {
  kind: 'greenest' | 'times' | 'atLeast' | 'overlap' | 'same';
  /** The ratio behind 'times' and 'atLeast'; null otherwise. */
  ratio: number | null;
  /** "30×"; null without a ratio. */
  ratioText: string | null;
  /** "Likely greenest", "≈ 30× Gemini 3.5 Flash-Lite", "Probably more than … · ranges overlap". */
  text: string;
}
/** Each row of compareModels' results against the first: a multiplier only where the ranges don't overlap. */
export function versusGreenest(results: Impact[]): VersusGreenest[];
/** "57%" or "at least 54%". */
export function savingPercent(claim: SavingClaim): string;
/** "57% less energy" or "at least 54% less energy". */
export function savingPhrase(claim: SavingClaim): string;

/** A surface's inputs for a query, as impactRequest takes them. */
export interface QueryInputs {
  modelId?: string;
  inTokens?: number;
  outTokens?: number;
  taskMultiplier?: number;
  effort?: ReasoningEffort | string | null;
  /** True or false when the page says; left out when unknown (the model's default state with no effort picked). */
  thinkingOn?: boolean;
  multiAgent?: boolean;
  /** A grid region key; 'default' or empty keeps the host's grid. */
  region?: string | null;
  /** False leaves out the embodied uplift. */
  embodied?: boolean;
  /**
   * The level a model switch carries to the new model (greenerModel), when a
   * surface keeps a wanted level apart from the model's own; by default
   * effortFor(current model, effort). Null carries nothing (its default).
   */
  carriedEffort?: string | null;
}
/** The one effort rule: thinkingOn as said, else on for a picked thinking level and off for none, else unknown. */
export function thinkingFor(effort: ReasoningEffort | string | null | undefined, thinkingOn?: boolean | null): boolean | undefined;
export function impactOptions(inputs?: QueryInputs): ImpactOptions;
/**
 * compareModels' optionsFor: each model priced at the effort picking it would
 * leave it on (effortFor), the picked level where offered, else its default.
 */
export function compareOptionsFor(inputs?: QueryInputs): (model: ModelRecord) => ImpactOptions;
/** The estimateImpact request for a surface's inputs: the same inputs give the same number everywhere. */
export function impactRequest(inputs: QueryInputs & { modelId: string; inTokens: number; outTokens: number }): ImpactRequest;

/** The typical short query a model's quick grade is taken at: 100 in, 300 out. */
export const QUICK_QUERY: Readonly<{ inTokens: number; outTokens: number }>;
export function quickImpact(engine: ImpactEngine, modelId: string, inputs?: QueryInputs): Impact | null;
/** describeImpact at QUICK_QUERY for each model, by id; null when a model can't be priced. */
export function quickGrades(engine: ImpactEngine, models: Array<{ id: string }>, inputs?: QueryInputs): Record<string, ImpactDescription | null>;

/** The least saving, in percent, worth offering a model switch for. */
export const SWITCH_MIN_PERCENT: number;
/** "… Answer in ≤100 words." */
export function withWordBudget(text: string, words?: number): string;
/** Halve an explicit long output budget in place ("in 2000 words" → "in 1000 words"). */
export function halveLengthBudget(text: string): string;
/** A meaningfully greener, non-Nano model for the same query, with the saving the ranges support. */
export function greenerModel(
  engine: ImpactEngine,
  inputs: QueryInputs & { modelId: string; inTokens: number; outTokens: number },
  minPercent?: number,
  /** A test every candidate model must pass; the current model always counts. */
  accept?: ((model: ModelSummary) => boolean) | null
): { model: ModelSummary; claim: SavingClaim } | null;

export type TipAction =
  | { kind: 'text'; label: string; toast: string; apply(text: string): string }
  | { kind: 'model'; label: string; toast: string; model: ModelSummary; claim: SavingClaim }
  /** coachTips' effort row: pick `targetEffort` ("Use Instant"). */
  | { kind: 'effort'; label: string; toast: string; targetEffort: string; targetLabel: string };
/** The one-click action for a coach tip, or null when the tip is advice only. */
export function tipAction(
  tip: Tip,
  ctx?: QueryInputs & { engine: ImpactEngine; modelId: string; inTokens: number; outTokens: number }
): TipAction | null;
/** A text action's effect for its toast: " — 12% less energy (C → B)", or ''. */
export function changeNote(before: Impact | null | undefined, after: Impact | null | undefined): string;

export const CARRY_OVER_SUMMARY_PROMPT: string;
export interface ConversationTurnDescription {
  turn: number;
  turnNumber: number;
  contextTokens: number;
  multiplierMax: number;
  needsFreshStart: boolean;
  headline: string;
  detail: string;
  actionLabel: string;
  summaryPrompt: string;
}
export function describeConversationTurn(turnEst: TurnEstimate | null | undefined, turnNumber?: number): ConversationTurnDescription | null;

export interface ImpactExplanation {
  figureText: string;
  gradeText: string;
  modelLine: string;
  methodLine: string;
  thinkingLine: string | null;
  infraLine: string;
  clampLine: string | null;
  distributionLine: string | null;
  /** The provider's own fleet measurement beside this estimate (measured.js), or null. */
  measuredLine: string | null;
  measured: MeasuredContext | null;
  noteReason: string | null;
  /**
   * The links behind the figure, one entry per host with every fact it vouches for:
   * "platform.claude.com — name, thinking, effort; released (fetched, checked 2026-12-08)".
   * url is the host's first link; links keeps each one.
   */
  sources: Array<{
    host: string;
    fact: string;
    facts: string[];
    url: string;
    status: string;
    checkedOn: string;
    label: string;
    links: Array<{ fact: string; url: string; status: string; checkedOn: string }>;
  }>;
}
/** A model's reasoning-effort choices in its provider's words, cheapest first. */
export interface EffortOption { level: string; label: string; isDefault: boolean }
export function effortOptions(model: { isReasoning?: boolean; thinking?: string; defaultEffort?: string | null; effortVocab?: string | null } | null | undefined): EffortOption[];
/** An effort level as the model's provider names it ("Medium" for OpenAI's standard), else its generic name ("Max"). */
export function effortLabel(model: { isReasoning?: boolean; thinking?: string; defaultEffort?: string | null; effortVocab?: string | null } | null | undefined, level: string): string;
/** An effort label as copy names it: "High effort", a named mode alone ("Fast", "Instant"), a generic Off as "Thinking off". */
export function effortPhrase(label: string, level: string): string;
/** A level as Compare names it for every model: the shared level ("Low effort"), with the coach model's own word where it differs ("Low effort (Fast on Grok 4.7)"). */
export function sharedEffortPhrase(model: { name: string; isReasoning?: boolean; thinking?: string; defaultEffort?: string | null; effortVocab?: string | null } | null | undefined, level: string): string;
/** Two provider names in the order every model list uses: A to Z, case ignored. */
export function compareProviders(a: string, b: string): number;
/** Models grouped by provider, providers A to Z (case ignored), each group in catalog order. */
export function providerGroups<T extends { provider: string }>(models: T[]): Array<[string, T[]]>;
/** Why a level can't be priced on a model (it isn't offered), or null when it can. */
export function effortProblem(model: { name: string; isReasoning?: boolean; thinking?: string; defaultEffort?: string | null; effortVocab?: string | null } | null | undefined, level: string | null | undefined): string | null;
/** The effort a model keeps when a level picked elsewhere carries over: the level if offered and not its default, else null. */
export function effortFor(model: { isReasoning?: boolean; thinking?: string; defaultEffort?: string | null; effortVocab?: string | null } | null | undefined, level: string | null | undefined): string | null;
/** The coach's tips with actions, savings on this prompt and priorities, largest saving first. */
export interface CoachTipRow {
  tip: { kind: string; title: string; description: string; impact: string | null; priority: string; savingsPercent: number };
  action: TipAction | null;
  savingPercent: number;
  computed: boolean;
  impact: string | null;
  priority: 'high' | 'medium' | 'low';
  /** The row saves under 1%: a surface may fold it away. */
  minor: boolean;
}
/**
 * The coach's tips with actions, savings on this prompt and priorities, largest saving first. Includes an
 * effort row (effortSuggestion) when a lower reasoning effort is worth offering, and words the output-budget
 * tips from the actual energy split when hidden thinking outweighs the visible answer.
 */
export function coachTips(analysis: unknown, ctx: Record<string, unknown> & { engine: ImpactEngine; outputPinned?: boolean }, text: string): CoachTipRow[];
/** A coachTips row as plain data (MCP coach_prompt, the CLI's --json). */
export interface CoachTipData {
  kind: string;
  title: string;
  description: string;
  savingPercent: number;
  computed: boolean;
  impact: string | null;
  priority: string;
  minor: boolean;
  action:
    | { kind: 'text'; label: string; rewrittenPrompt: string | null }
    | { kind: 'model'; label: string; modelId: string; modelName: string }
    | { kind: 'effort'; label: string; effort: string; effortLabel: string }
    | null;
}
export function coachTipsData(rows: CoachTipRow[], text: string): CoachTipData[];
/** The prompt needs no model: this device answers it, or a tip points to another app. */
export function needsNoModel(analysis: unknown): boolean;
export const TIP_PRIORITY_BANDS: ReadonlyArray<{ priority: 'high' | 'medium' | 'low'; minPercent: number }>;

/** Where an impact's central figure goes, as the coach's energy bar draws it; the shares add up to 1. */
export interface EnergySplit {
  fixedWh: number;
  inputWh: number;
  outputWh: number;
  /** The central figure less the visible parts, for a model that thinks (estimated); else 0. */
  thinkingWh: number;
  visibleWh: number;
  totalWh: number;
  share: { fixed: number; input: number; output: number; thinking: number };
}
export function energySplit(impact: Impact): EnergySplit;
/** The least hidden-thinking share, or cut in the top of the range, for the coach to offer a lower effort: 0.3. */
export const EFFORT_TIP_MIN_SHARE: number;
export interface EffortSuggestion {
  /** The lowest sensible level: 'none' where thinking can be switched off, else the least effort offered. */
  targetEffort: string;
  /** The provider's word for it: "Instant", "Low", "Off". */
  targetLabel: string;
  /** "Use Instant", or "Turn thinking off" for a generic Off. */
  actionLabel: string;
  before: Impact;
  after: Impact;
  beforeTopWh: number;
  afterTopWh: number;
  /** How far the top of the range falls, in percent (at most 99). */
  topCutPercent: number;
  /** Hidden thinking's share of the central estimate. */
  thinkingShare: number;
  claim: SavingClaim | null;
  /** "Instant (no thinking) caps this at 0.367 Wh instead of 10.8 Wh." */
  sentence: string;
}
/**
 * The lower reasoning effort worth offering on this query, or null: the model offers a lower level and hidden
 * thinking is >= 30% of the central estimate or that level cuts the top of the range by >= 30%. The coach's
 * effort tip and rightSizeSuggestion both use it.
 */
export function effortSuggestion(
  engine: ImpactEngine,
  inputs: QueryInputs & { modelId: string; inTokens: number; outTokens: number },
  current?: Impact | null
): EffortSuggestion | null;
export function explainImpact(impact: Impact | null | undefined, engine?: ImpactEngine | null): ImpactExplanation | null;

// ---------------------------------------------------------------- measured.js
// Per-query figures the providers measured on their own fleets, and where an
// estimate sits against them. Context only: never an input to the estimate.
export interface MeasuredStats { median: number; p90?: number; mean?: number }
export interface ProviderMeasurement {
  id: string;
  provider: string;
  appliesTo: RegExp;
  title: string;
  shortName: string;
  period: string;
  published: string;
  kind: 'measured';
  scope: string;
  boundary: string;
  energyWh: MeasuredStats;
  itEnergyWh?: MeasuredStats;
  waterOnsiteMl?: MeasuredStats;
  waterGridMl?: MeasuredStats;
  waterGridNoHydroMl?: MeasuredStats;
  carbonG?: MeasuredStats;
  trend?: string;
  pretrainingNote?: string;
  sources: ReadonlyArray<{ url: string; status: 'fetched' | 'search-only'; checked_on: string; note?: string }>;
}
export interface MeasuredContext {
  measurement: Omit<ProviderMeasurement, 'appliesTo'>;
  position: 'below-median' | 'typical' | 'upper-tail' | 'above-p90' | 'above-median';
  lowWh: number;
  highWh: number | null;
  highOverP90: number | null;
  headline: string;
  comparison: string;
  /** One short line for under the grade: "OpenAI's measured median: 0.33 Wh · this estimate's top is likely too high". */
  verdict: string;
  line: string;
}
export const PROVIDER_MEASUREMENTS: ReadonlyArray<ProviderMeasurement>;
export function providerMeasurementFor(model: { id?: string; model_id?: string; provider: string } | null | undefined): ProviderMeasurement | null;
export function measuredContext(impact: Impact | null | undefined): MeasuredContext | null;

// ----------------------------------------------------------------- instant.js
// Instant 0 Wh offline answers (PLAN.md Step 25).

export interface InstantResult {
  kind: 'math' | 'unit' | 'time';
  answer: string;
  detail: string | null;
  pillLabel: string;
  energyWh?: 0;
}
export function evalSafeExpression(rawExpr: string): number | null;
export function evaluateArithmetic(text: string): InstantResult | null;
export function convertUnits(text: string): InstantResult | null;
export function resolveWorldTime(text: string, now?: Date): InstantResult | null;
export function solveInstantQuery(text: string, opts?: { now?: Date }): InstantResult | null;
export const CITY_TIMEZONES: Readonly<Record<string, string>>;

// --------------------------------------------------------------------- sdk.js
// Exact-token SDK footprint wrapper (PLAN.md Step 36).

export interface SdkUsage {
  rawModel: string | null;
  inputTokens: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalDecodeTokens: number;
}
export function extractSdkUsage(response: unknown): SdkUsage | null;
export function resolveCatalogModelId(engine: ImpactEngine, rawModel?: string | null, fallbackModelId?: string): string;
/**
 * An Impact from an SDK response's exact usage. Reported reasoning tokens are
 * counted once, as output; otherwise options.reasoningEffort is priced where
 * the model offers it, else at its default (effortFor).
 */
export function impactFromUsage(
  engine: ImpactEngine,
  response: unknown,
  opts?: { modelId?: string; fallbackModelId?: string; cacheDiscount?: number; regionKey?: string; options?: ImpactOptions }
): { impact: Impact; usage: SdkUsage; modelId: string } | null;

export interface SdkSession {
  calls(): number;
  totals(): Totals;
  relatableTotals(label?: string): { energy: Relatable; water: Relatable; carbon: Relatable; sentence: string };
  reset(): void;
}
export function withFootprint<T extends object>(
  client: T,
  opts?: {
    engine?: ImpactEngine;
    converters?: Converters;
    modelId?: string;
    fallbackModelId?: string;
    cacheDiscount?: number;
    regionKey?: string;
    options?: ImpactOptions;
    onFootprint?: (record: { impact: Impact; usage: SdkUsage; modelId: string; relatable: { energy: Relatable; water: Relatable; carbon: Relatable } }, session: SdkSession) => void;
  }
): T & { ecopromptSession: SdkSession };

// ------------------------------------------------ Budget Dial & Right-Sizing

export type BudgetDialModeId = 'off' | 'brief' | 'standard' | 'detailed';
export const BUDGET_DIAL_MODES: Readonly<Record<BudgetDialModeId, Readonly<{ id: BudgetDialModeId; label: string; words: number | null }>>>;
export function applyBudgetDial(text: string, mode?: BudgetDialModeId): { text: string; applied: boolean; words: number | null };

export type RightSizeSuggestion =
  | { kind: 'effort'; targetEffort: string; targetLabel: string; actionLabel: string; claim: SavingClaim | null; topCutPercent: number; headline: string }
  | { kind: 'model'; model: ModelSummary; claim: SavingClaim; headline: string };
export function rightSizeSuggestion(
  ctx: QueryInputs & { engine: ImpactEngine; modelId: string; inTokens: number; outTokens: number; taskTypeRaw?: TaskType; /** The prompt needs no model (needsNoModel): no suggestion. */ noModel?: boolean }
): RightSizeSuggestion | null;

// ------------------------------------------------------------- calibration.js

export const CALIBRATION_MIN_SAMPLES: number;
export const CALIBRATION_ALPHA: number;
export interface CalibrationState {
  v: 1;
  buckets: Record<string, { samples: number; ewmaLog: number; pairs: Array<[number, number]> }>;
}
export function calibrationBucketKey(hostOrFamily?: string | null, taskType?: string): string;
export function createCalibrationState(): CalibrationState;
export function sanitizeCalibrationState(raw: unknown): CalibrationState;
export function recordCalibrationSample(
  state: CalibrationState | null | undefined,
  sample: { host?: string; family?: string; taskType?: string; outTokensEst: number; outTokensObs: number }
): CalibrationState;
export function calibrationFactor(
  state: CalibrationState | null | undefined,
  lookup: { host?: string; family?: string; taskType?: string }
): { active: boolean; factor: number; samples: number; key: string };
export function applyOutputCalibration<T extends { estimated: number; min: number; max: number }>(
  outputEstimate: T,
  state: CalibrationState | null | undefined,
  opts?: { host?: string; family?: string; taskType?: string; explicitBudget?: boolean }
): T & { uncalibrated?: number; calibrated?: { samples: number; factor: number; label: string } };
export function calibrationAccuracy(state: CalibrationState | null | undefined): {
  active: boolean;
  activeBuckets: number;
  totalSamples: number;
  maeBeforePct: number | null;
  maeAfterPct: number | null;
  headline: string | null;
};

// -------------------------------------------------------------------- team.js

export const TEAM_SCHEMA: 'ecoprompt-team-v1';
export const TEAM_MIN_CONTRIBUTORS: number;
export interface TeamFile {
  schema: 'ecoprompt-team-v1';
  v: 1;
  exportedDate: string;
  fromDate: string | null;
  toDate: string | null;
  activeDays: number;
  totals: Totals;
  byGrade: Record<'A' | 'B' | 'C' | 'D' | 'E', number>;
  byFamily: Record<string, { queries: number; energyWh: number; waterMl: number; carbonG: number }>;
  byDay: Record<string, Totals>;
  contentHash: string;
  hashValid?: boolean;
}
/** Display names for the provider family keys a team file groups by. */
export const FAMILY_NAMES: Readonly<Record<string, string>>;
/** A family key as people say it ('openai' -> 'OpenAI'); unknown keys pass through. */
export function familyName(key: string): string;
export function sha256Hex(str: string): string;
export function buildTeamFile(input: unknown, opts?: { fromDate?: string; toDate?: string; exportedDate?: string }): TeamFile;
export function parseTeamOrHistoryFile(raw: unknown): TeamFile | null;
export function mergeTeamFiles(rawFiles: unknown[]): {
  contributors: number;
  fromDate: string | null;
  toDate: string | null;
  activeDays: number;
  totals: Totals;
  byGrade: Record<'A' | 'B' | 'C' | 'D' | 'E', number>;
  byFamily: Record<string, { queries: number; energyWh: number; waterMl: number; carbonG: number }>;
  byDay: Record<string, Totals>;
  perContributor: Array<{ label: string; queries: number; energyWh: number; waterMl: number; carbonG: number; activeDays: number }> | null;
};
export function teamReportToCsv(merged: ReturnType<typeof mergeTeamFiles>): string;

// ------------------------------------------------------------ distribution.js

export const HALTON_N: number;
export interface ImpactDistribution {
  samples: number;
  energy: { p10Wh: number; p50Wh: number; p90Wh: number; meanWh: number };
  water: { p10Ml: number; p50Ml: number; p90Ml: number };
  carbon: { p10G: number; p50G: number; p90G: number };
  gradeSpan: string;
  attribution: {
    fractions: Record<'estimator' | 'thinking' | 'utilization' | 'infrastructure' | 'tokens', number>;
    percentages: Record<'estimator' | 'thinking' | 'utilization' | 'infrastructure' | 'tokens', number>;
    primaryDriver: 'estimator' | 'thinking' | 'utilization' | 'infrastructure' | 'tokens';
    summary: string;
  };
}
export function estimateDistribution(
  engine: ImpactEngine,
  params: { modelId: string; inputTokens: number; outputTokens: number; options?: ImpactOptions & { exactUsage?: boolean; calibrated?: boolean; isCode?: boolean } }
): ImpactDistribution | null;

// ------------------------------------------------------------------ ledger.js

export type MeasuredActionKind = 'apply' | 'budget_dial' | 'instant' | 'brevity_setup';
export const ALLOWED_ACTION_KINDS: readonly MeasuredActionKind[];
export const BREVITY_INSTRUCTION_LINE: string;
export const BREVITY_SITES: ReadonlyArray<{ id: string; name: string; url: string }>;
export const WEEKLY_GOALS: Record<string, { id: string; label: string; limitWh: number | null }>;
export function compareBrevityBeforeAfter(
  rows: unknown[],
  opts?: { brevitySetAt?: number | null; dismissed?: boolean; windowSize?: number }
): {
  status: 'hidden' | 'offer' | 'measuring' | 'verified';
  observedCount: number;
  showSetupCard: boolean;
  pctShorter: number | null;
  headline: string | null;
};
export interface SavingsLedger {
  v: 1;
  archivedWh: number;
  archivedByKind: Record<MeasuredActionKind, number>;
  events: Array<{ id: string; ts: number; kind: MeasuredActionKind; savedWh: number }>;
}
export function createSavingsLedger(): SavingsLedger;
export function sanitizeSavingsLedger(raw: unknown): SavingsLedger;
export function recordActionSaving(
  ledger: SavingsLedger | null | undefined,
  entry: { id?: string; ts?: number; kind: MeasuredActionKind; savedWh: number; enabled?: boolean }
): SavingsLedger;
export function undoActionSaving(ledger: SavingsLedger | null | undefined, id: string): SavingsLedger;
export function summarizeSavingsLedger(
  ledger: SavingsLedger | null | undefined,
  opts?: { fromMs?: number | null; converters?: Converters | null; periodLabel?: string }
): { totalWh: number; actionsCount: number; byKind: Record<MeasuredActionKind, number>; headline: string | null };
export function evaluateWeeklyGoal(
  weekEnergyWh: number,
  goalKey?: string
): { active: boolean; goalKey: string; label: string; limitWh: number | null; usedWh: number; pct: number; withinGoal: boolean; headline: string | null };
export function drawRecapCard(canvas: unknown, opts?: {
  title?: string;
  subtitle?: string;
  queries?: number;
  energyPrimary?: string;
  energySecondary?: string;
  waterPrimary?: string;
  waterSecondary?: string;
  carbonPrimary?: string;
  carbonSecondary?: string;
  savingsLine?: string;
  /** The period covered (mergeTeamFiles' fromDate / toDate): "2026-11-01", a Date or a timestamp. */
  fromDate?: string | number | Date | null;
  toDate?: string | number | Date | null;
  /** More than one adds "6 contributors" to the scope line. */
  contributors?: number | null;
}): string | null;
/** "20 Nov 2026", "1–20 Nov 2026", "28 Oct – 3 Nov 2026", "28 Dec 2026 – 3 Jan 2027"; '' with neither end. */
export function formatDateSpan(from?: string | number | Date | null, to?: string | number | Date | null): string;
/** The recap's period-and-scope line: "1–20 Nov 2026 · 6 contributors · estimates", or ''. */
export function recapScopeLine(scope?: { fromDate?: string | number | Date | null; toDate?: string | number | Date | null; contributors?: number | null }): string;
/** Text broken at word boundaries into at most maxLines lines no wider than maxWidth (ctx.measureText); the rest ends in "…". */
export function fitLines(ctx: { font: string; measureText?(text: string): { width: number } }, text: string, maxWidth: number, maxLines?: number): string[];

// --------------------------------------------------------------------- entry

export const data: { models: ModelsData; grids: GridsData; equivalents: EquivalentsData };
/** Engine and converters over the bundled data, from the precomputed coefficients: no fitting. */
export function createDefaultEngine(): { engine: ImpactEngine; converters: Converters };
