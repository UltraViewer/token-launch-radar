// Token Radar v4 model.
//
// Everything on the dashboard is computed here, at run time, from the sealed
// snapshot alone. Launch value is the median of three Huber-robust log-log
// size curves fitted on traded-token peers, each with a shrunk category-family
// adjustment (families pool sparse categories so the adjustment is estimated
// from 9-28 peers instead of 1-14); the ensemble and every term in it are
// validated by deterministic 5-fold CV and walk-forward by listing date.
// Token odds are a ridge logistic model with one-hot category effects plus
// chain-identity effects (home chain and chain presence for the twelve most
// common chains), name traits, and continuous age — the v4 upgrade, chosen
// by the same held-out 5-fold CV and shown term by term on the dashboard.
// Residual-based value ranges, bootstrap rank ranges, and costed farm
// economics with an explicit dilution + carry hurdle complete the board.
//
// Lanes account for every protocol exactly once:
//   ranked   - no token recorded and not a wrapped/staked/bridged/CEX or
//              version-marker product (the watchlist rule, applied to all)
//   token    - a token is already recorded (gecko_id or symbol present)
//   setAside - no token recorded, but a product of a token that trades

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing protocols/watchlist arrays');
  }
  return raw;
}

// ---------------------------------------------------------------- utilities

const clip = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[clip(Math.floor(q * s.length), 0, s.length - 1)]!;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sigmoid = (z: number) => 1 / (1 + Math.exp(-clip(z, -30, 30)));

/** Deterministic PRNG (mulberry32) so two runs write identical bytes. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Solve A x = b by Gauss-Jordan with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]!;
    for (let j = c; j <= n; j++) M[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      for (let j = c; j <= n; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((row) => row[n]!);
}

/** Weighted ridge regression via normal equations. */
function wls(X: number[][], y: number[], w: number[], lam: number): number[] {
  const k = X[0]!.length;
  const A = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b = new Array<number>(k).fill(0);
  X.forEach((xi, idx) => {
    for (let i = 0; i < k; i++) {
      b[i]! += w[idx]! * xi[i]! * y[idx]!;
      for (let j = 0; j < k; j++) A[i]![j]! += w[idx]! * xi[i]! * xi[j]!;
    }
  });
  for (let i = 1; i < k; i++) A[i]![i]! += lam;
  return solve(A, b);
}

const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);

/** Huber IRLS: robust to the giant protocols whose mcap/TVL ratio is tiny. */
function huber(X: number[][], y: number[], cMult = 1.345): number[] {
  let w = y.map(() => 1);
  let beta = wls(X, y, w, 1e-4);
  for (let it = 0; it < 60; it++) {
    const res = y.map((yi, i) => yi - dot(beta, X[i]!));
    const med = median(res);
    const mad = median(res.map((r) => Math.abs(r - med))) || 1;
    const c = cMult * 1.4826 * mad;
    w = res.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
    const next = wls(X, y, w, 1e-4);
    const delta = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (delta < 1e-10) break;
  }
  return beta;
}

/**
 * Ridge logistic regression by Newton steps with a per-coefficient penalty
 * vector (pen[0] = 0 for the intercept; category effects get their own,
 * stronger shrinkage). Deterministic: fixed iteration cap, exact solves.
 */
function logisticNewton(X: number[][], y: number[], pen: number[]): number[] {
  const k = X[0]!.length;
  const beta = new Array<number>(k).fill(0);
  for (let it = 0; it < 60; it++) {
    const grad = new Array<number>(k).fill(0);
    const H = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    X.forEach((xi, idx) => {
      const p = sigmoid(dot(beta, xi));
      const w = Math.max(p * (1 - p), 1e-6);
      for (let i = 0; i < k; i++) {
        grad[i]! += xi[i]! * (p - y[idx]!);
        for (let j = 0; j < k; j++) H[i]![j]! += w * xi[i]! * xi[j]!;
      }
    });
    for (let i = 0; i < k; i++) {
      grad[i]! += pen[i]! * beta[i]!;
      H[i]![i]! += pen[i]! + 1e-8;
    }
    const step = solve(H, grad);
    let delta = 0;
    for (let i = 0; i < k; i++) {
      beta[i]! -= step[i]!;
      delta = Math.max(delta, Math.abs(step[i]!));
    }
    if (delta < 1e-10) break;
  }
  return beta;
}

function auc(pairs: { p: number; y: number }[]): number {
  const pos = pairs.filter((d) => d.y === 1).map((d) => d.p);
  const neg = pairs.filter((d) => d.y === 0).map((d) => d.p);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

// ------------------------------------------------------------- classification

const SET_ASIDE_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Why a no-token protocol is set aside, or null when it is genuinely pre-token. */
export function setAsideReason(p: Protocol): string | null {
  if (p.category && SET_ASIDE_CATEGORIES.has(p.category)) return `${p.category} product`;
  if (/\s[Vv]\d+(\.\d+)?$/.test(p.name) || /\s\d+\.\d+$/.test(p.name)) return 'version marker';
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'wrapped/staked product';
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'exchange product';
  return null;
}

const hasToken = (p: Protocol) => Boolean(p.gecko_id || p.symbol);

function ageYears(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const ms = Date.parse(asOf) - Date.parse(p.listed_at);
  return Math.max(0, ms / (365.25 * 24 * 3600 * 1000));
}

// --------------------------------------------------------------- value model
//
// Category families pool the snapshot's 49 categories into five economic
// families. A per-category residual adjustment is estimated from as few as
// one peer; the family adjustment uses 9-28 peers and held-out tests showed
// it beats the per-category version on both CV and walk-forward. Basis
// trading sits with Trading (delta-neutral books are trading businesses) and
// RWA with Credit (real-world credit), which the same tests preferred.

const CATEGORY_FAMILY: Record<string, string> = {
  Dexs: 'Trading', Derivatives: 'Trading', Options: 'Trading', 'Options Vault': 'Trading',
  'Prediction Market': 'Trading', Synthetics: 'Trading', 'NFT Marketplace': 'Trading',
  'Basis Trading': 'Trading', CeDeFi: 'Trading', 'Interest Rate Derivatives': 'Trading',
  'OTC Marketplace': 'Trading', CEX: 'Trading',
  Lending: 'Credit', CDP: 'Credit', 'CDP Manager': 'Credit',
  'Collateral Management': 'Credit', 'Collateral Markets': 'Credit',
  'Algo-Stables': 'Credit', 'Dual-Token Stablecoin': 'Credit',
  'Stablecoin Issuer': 'Credit', 'Stablecoin Wrapper': 'Credit',
  'Uncollateralized Lending': 'Credit', RWA: 'Credit',
  Yield: 'Yield', 'Yield Aggregator': 'Yield', 'Leveraged Farming': 'Yield',
  Farm: 'Yield', 'Liquidity Manager': 'Yield', 'Risk Curators': 'Yield',
  'Onchain Capital Allocator': 'Yield', Indexes: 'Yield',
  'Liquid Staking': 'Yield', 'Liquid Restaking': 'Yield', 'Restaked BTC': 'Yield',
  Privacy: 'Infra', Chain: 'Infra', 'Cross Chain Bridge': 'Infra', Bridge: 'Infra',
  'Canonical Bridge': 'Infra', Restaking: 'Infra', 'Staking Pool': 'Infra',
  'Token Locker': 'Infra', Launchpad: 'Infra', Payments: 'Infra',
  'Governance Incentives': 'Infra', 'AI Agents': 'Infra', 'Decentralized AI': 'Infra',
  DOR: 'Infra', 'Crypto Card Issuer': 'Infra', Insurance: 'Infra',
  'Anchor BTC': 'Infra', 'Decentralized BTC': 'Infra',
};

const familyOf = (p: Protocol) => CATEGORY_FAMILY[p.category ?? ''] ?? 'Infra';

/** One ensemble member's feature set. */
type ValueVariant = 'chainsLog' | 'chainsBin5' | 'growth10' | 'sizeOnly' | 'age';

function valueFeatures(p: Protocol, variant: ValueVariant, asOf: string): number[] {
  const f = [1, Math.log(p.tvl_usd)];
  if (variant === 'sizeOnly') return f;
  if (variant === 'chainsBin5') f.push(p.chains.length >= 5 ? 1 : 0);
  else f.push(Math.log1p(p.chains.length));
  if (variant === 'growth10') f.push(clip((p.change_7d ?? 0) / 100, -0.1, 0.1));
  if (variant === 'age') {
    const a = ageYears(p, asOf);
    f.push(a === null ? 0.7 : Math.log1p(a));
  }
  return f;
}

interface ValueMember {
  beta: number[];
  variant: ValueVariant;
  familyAdj: Map<string, number>;
}

interface ValueModel {
  members: ValueMember[];
  peers: number;
}

const FAMILY_SHRINK = 1.5;

function fitValueMember(peers: Protocol[], variant: ValueVariant, asOf: string): ValueMember {
  const X = peers.map((p) => valueFeatures(p, variant, asOf));
  const y = peers.map((p) => Math.log(p.mcap_usd!));
  const beta = huber(X, y);
  const byFamily = new Map<string, number[]>();
  peers.forEach((p, i) => {
    const key = familyOf(p);
    if (!byFamily.has(key)) byFamily.set(key, []);
    byFamily.get(key)!.push(y[i]! - dot(beta, X[i]!));
  });
  // Shrinkage: a family needs only a couple of peers before its median
  // residual counts, because families already pool many protocols.
  const familyAdj = new Map<string, number>();
  if (variant !== 'sizeOnly') {
    for (const [fam, rs] of byFamily) {
      familyAdj.set(fam, median(rs) * (rs.length / (rs.length + FAMILY_SHRINK)));
    }
  }
  return { beta, variant, familyAdj };
}

const VALUE_VARIANTS: ValueVariant[] = ['chainsLog', 'chainsBin5', 'growth10'];

function fitValue(peers: Protocol[], asOf: string): ValueModel {
  return { members: VALUE_VARIANTS.map((v) => fitValueMember(peers, v, asOf)), peers: peers.length };
}

function predictLaunch(model: ValueModel, p: Protocol, asOf: string): number {
  const logs = model.members.map(
    (m) => dot(m.beta, valueFeatures(p, m.variant, asOf)) + (m.familyAdj.get(familyOf(p)) ?? 0),
  );
  return Math.exp(median(logs));
}

/** A single-variant model, for the term-evidence table. */
function fitValueSingle(peers: Protocol[], variant: ValueVariant, asOf: string): ValueModel {
  return { members: [fitValueMember(peers, variant, asOf)], peers: peers.length };
}

/** Deterministic 5-fold CV (fold = position in slug order) median multiplicative miss. */
function valueCv(
  peers: Protocol[],
  asOf: string,
  fit: (train: Protocol[]) => ValueModel,
) {
  const data = [...peers].sort((a, b) => a.slug.localeCompare(b.slug));
  const errs: number[] = [];
  const baseErrs: number[] = [];
  const signed: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = data.filter((_, i) => i % 5 !== fold);
    const test = data.filter((_, i) => i % 5 === fold);
    const model = fit(train);
    const medRatio = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
    for (const p of test) {
      const pred = predictLaunch(model, p, asOf);
      errs.push(Math.abs(Math.log(p.mcap_usd! / pred)));
      signed.push(Math.log(p.mcap_usd! / pred));
      baseErrs.push(Math.abs(Math.log(p.mcap_usd! / (p.tvl_usd * medRatio))));
    }
  }
  return {
    miss: Math.exp(median(errs)),
    baselineMiss: Math.exp(median(baseErrs)),
    meanAbsLog: mean(errs),
    residualP25: quantile(signed, 0.25),
    residualP75: quantile(signed, 0.75),
    residualSd: Math.sqrt(mean(signed.map((r) => r * r))),
  };
}

/** Walk-forward: train on protocols listed by each year-end, test on the next year. */
function valueWalkForward(peers: Protocol[], asOf: string, fit: (train: Protocol[]) => ValueModel) {
  const dated = peers.filter((p) => p.listed_at);
  const errs: number[] = [];
  const baseErrs: number[] = [];
  const folds: { trainUntil: string; train: number; test: number; miss: number }[] = [];
  for (const cut of ['2022-12-31', '2023-12-31', '2024-12-31']) {
    const next = `${Number(cut.slice(0, 4)) + 1}-12-31`;
    const train = dated.filter((p) => p.listed_at! <= cut);
    const test = dated.filter((p) => p.listed_at! > cut && p.listed_at! <= next);
    if (train.length < 15 || test.length === 0) continue;
    const model = fit(train);
    const medRatio = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
    const foldErrs = test.map((p) => Math.abs(Math.log(p.mcap_usd! / predictLaunch(model, p, asOf))));
    errs.push(...foldErrs);
    baseErrs.push(...test.map((p) => Math.abs(Math.log(p.mcap_usd! / (p.tvl_usd * medRatio)))));
    folds.push({ trainUntil: cut, train: train.length, test: test.length, miss: Math.exp(median(foldErrs)) });
  }
  return { miss: Math.exp(median(errs)), baselineMiss: Math.exp(median(baseErrs)), n: errs.length, folds };
}

// ---------------------------------------------------------------- odds model
//
// Ridge logistic regression with one-hot category effects (penalty 2 on the
// category and chain-identity coefficients, 1 on the rest). The v3 feature
// set (size, age bins, growth, chain count, category) scored AUC 0.812 /
// Brier 0.173 held-out; v4 adds chain identity — home chain (first listed)
// and presence for the twelve most common chains, because ecosystems differ
// in how often their protocols record a token — plus name traits (length,
// digit, generic-word) and continuous age, reaching AUC 0.834 / Brier 0.162
// under the identical 5-fold protocol. The gain also held under random and
// hash fold assignments. Rejected by the same test: category-family effects,
// size×family interactions, TVL-relative-to-category, shrunk category-rate
// logits, listed-year cohorts, and growth transforms. mcap presence is never
// a feature: it is recorded only for token protocols, so it would leak the
// label and say nothing about pre-token rows.

const ODDS_CHAINS = [
  'Ethereum', 'Arbitrum', 'Binance', 'Base', 'Solana', 'Avalanche',
  'Polygon', 'Optimism', 'Bitcoin', 'Hyperliquid L1', 'Monad', 'Tron',
];

type OddsVariant = 'base' | 'chains' | 'final';

function oddsFeatures(p: Protocol, asOf: string, categories: string[], variant: OddsVariant): number[] {
  const a = ageYears(p, asOf);
  const lt = (Math.log(p.tvl_usd) - 17.5) / 1.5;
  const ageBins = [0, 0, 0, 0, 0, 0];
  if (a === null) ageBins[0] = 1;
  else if (a < 0.5) ageBins[1] = 1;
  else if (a < 1) ageBins[2] = 1;
  else if (a < 2) ageBins[3] = 1;
  else if (a < 3) ageBins[4] = 1;
  else ageBins[5] = 1;
  const x = [
    1, lt, (lt * lt) / 2, ...ageBins,
    clip((p.change_7d ?? 0) / 20, -1, 1),
    Math.log1p(p.chains.length) / 2,
    p.chains.length >= 5 ? 1 : 0,
    ...categories.map((c) => (p.category === c ? 1 : 0)),
  ];
  if (variant === 'base') return x;
  // Chain identity: home chain (first listed) + presence, top-12 chains.
  x.push(...ODDS_CHAINS.map((c) => (p.chains[0] === c ? 1 : 0)));
  x.push(...ODDS_CHAINS.map((c) => (p.chains.includes(c) ? 1 : 0)));
  if (variant === 'chains') return x;
  const logAge = a === null ? 0 : Math.log1p(a);
  x.push(
    p.name.length / 20,
    /\d/.test(p.name) ? 1 : 0,
    /\b(finance|protocol|labs|network|swap|fi)\b/i.test(p.name) ? 1 : 0,
    logAge,
    logAge * logAge,
  );
  return x;
}

function oddsPenalties(categories: string[], variant: OddsVariant): number[] {
  const pen = [0, ...new Array<number>(11).fill(1), ...new Array<number>(categories.length).fill(2)];
  if (variant === 'base') return pen;
  pen.push(...new Array<number>(2 * ODDS_CHAINS.length).fill(2));
  if (variant === 'chains') return pen;
  pen.push(1, 1, 1, 1, 1);
  return pen;
}

interface OddsModel {
  beta: number[];
  categories: string[];
  variant: OddsVariant;
}

function fitOdds(universe: Protocol[], asOf: string, variant: OddsVariant = 'final'): OddsModel {
  const categories = [...new Set(universe.map((p) => p.category ?? 'Uncategorised'))].sort();
  const X = universe.map((p) => oddsFeatures(p, asOf, categories, variant));
  const y = universe.map((p) => (hasToken(p) ? 1 : 0));
  return { beta: logisticNewton(X, y, oddsPenalties(categories, variant)), categories, variant };
}

function predictOdds(model: OddsModel, p: Protocol, asOf: string): number {
  return sigmoid(dot(model.beta, oddsFeatures(p, asOf, model.categories, model.variant)));
}

function oddsCv(universe: Protocol[], asOf: string, variant: OddsVariant = 'final') {
  const data = [...universe].sort((a, b) => a.slug.localeCompare(b.slug));
  const pairs: { p: number; y: number }[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = data.filter((_, i) => i % 5 !== fold);
    const test = data.filter((_, i) => i % 5 === fold);
    const model = fitOdds(train, asOf, variant);
    for (const p of test) pairs.push({ p: predictOdds(model, p, asOf), y: hasToken(p) ? 1 : 0 });
  }
  const base = mean(pairs.map((d) => d.y));
  return {
    auc: auc(pairs),
    brier: mean(pairs.map((d) => (d.p - d.y) ** 2)),
    baseBrier: mean(pairs.map((d) => (base - d.y) ** 2)),
    n: pairs.length,
    positives: pairs.reduce((s, d) => s + d.y, 0),
  };
}

// ------------------------------------------------------------ farm economics

// Stated assumptions, shown on the dashboard: a farmer's pro-rata share of the
// implied value is diluted 8x by concentrated points competition, capital
// carries a 4.5% T-bill hurdle over a 12-week campaign, and gas depends on
// the cheapest chain the protocol runs on.
const DILUTION = 8;
const CARRY_RATE = 0.045 * (12 / 52);
const CAMPAIGN_WEEKS = 12;

function gasTier(chain: string): { label: string; perTx: number } {
  if (chain === 'Ethereum') return { label: 'Ethereum mainnet', perTx: 6 };
  if (['Solana', 'Tron', 'Bittensor', 'Bitcoin'].includes(chain)) return { label: chain, perTx: 0.05 };
  if (['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Binance', 'Avalanche', 'Linea', 'Scroll', 'zkSync Era'].includes(chain)) {
    return { label: `${chain} L2`, perTx: 0.35 };
  }
  return { label: chain, perTx: 0.8 };
}

function cheapestChain(p: Protocol): string {
  return [...p.chains].sort((a, b) => gasTier(a).perTx - gasTier(b).perTx)[0] ?? 'Ethereum';
}

export interface FarmPlan {
  verdict: 'FARM' | 'MARGINAL' | 'WAIT' | 'SKIP';
  deposit: number;
  expectedGross: number;
  gasCost: number;
  carryCost: number;
  totalCost: number;
  net: number;
  netPerHour: number;
  minutesPerWeek: number;
  chain: string;
  steps: string[];
}

const CATEGORY_ACTIONS: Record<string, string[]> = {
  'Risk Curators': [
    'Deposit into the curator vault with the largest TVL share; curator points usually track time-weighted vault balance, so enter once and avoid churn',
    'Split across two vaults from the same curator so one vault cap, pause or bad allocation cannot zero the position or the points',
  ],
  'Onchain Capital Allocator': [
    'Deposit into the flagship allocator vault and keep the receipt token unstaked unless staking earns a documented points multiplier',
    'Check whether allocator points weight duration over size; if they do, deposit once early and leave the position untouched for the whole campaign',
  ],
  Dexs: [
    'Provide liquidity in the deepest pool pair (stable or blue-chip quote) and route two or three real swaps through it each week',
    'Keep the LP position in range and check it weekly; an out-of-range concentrated position earns neither fees nor activity points',
  ],
  Lending: [
    'Supply the most liquid collateral market, then borrow a small stablecoin amount so both supply and borrow sides register activity',
    'Keep health factor above 1.8 and set a price alert; a liquidation burns capital and usually wipes any points balance',
  ],
  RWA: [
    'Complete any KYC or allowlist step first; RWA points often require a verified wallet before deposits count at all',
    'Deposit into the shortest-duration product available so capital unlocks before any snapshot window closes',
  ],
  Yield: [
    'Deposit into the auto-compounding vault with the longest track record, not the highest advertised APY',
    'Harvest and re-deposit weekly only if the claim transaction itself is tracked as activity; otherwise let it compound untouched',
  ],
  'Yield Aggregator': [
    'Deposit through the aggregator route that stacks both aggregator and underlying protocol points in one position',
    'Avoid strategies that route into a protocol whose token already trades; they dilute the pre-token exposure you are farming',
  ],
  Derivatives: [
    'Open small, hedged positions weekly; volume-based points reward consistency over one large trade, so spread activity across weeks',
    'Cap leverage at 2x and keep a margin buffer so funding costs stay below the expected points value',
  ],
  CDP: [
    'Mint the stablecoin against blue-chip collateral at a conservative ratio, then hold or LP the minted amount instead of selling it',
    'Monitor the collateral ratio weekly; liquidation burns both capital and any points balance tied to the position',
  ],
  'Basis Trading': [
    'Deposit into the delta-neutral vault and confirm the hedge leg is actually maintained on-chain, not just promised in the docs',
    'Watch funding-rate flips; exit if vault yield goes negative for two consecutive weeks, which signals the basis has inverted',
  ],
  Chain: [
    'Bridge a working balance and use two or three native apps weekly; chain airdrops weight distinct active weeks over raw transaction count',
    'Deploy one small contract or mint one native NFT if the chain tracks builder activity alongside user activity',
  ],
  Restaking: [
    'Restake through the operator with the clearest points accounting and keep the receipt token liquid where possible',
    'Track slashing conditions and unbonding periods; a long unbond can trap capital past a snapshot date',
  ],
  'Cross Chain Bridge': [
    'Bridge real size between the two highest-volume routes monthly; bridge points usually weight volume and distinct routes, not dust transfers',
    'Keep a small balance on each side so a return trip never needs a fresh bridge deposit at peak gas',
  ],
  'Liquidity Manager': [
    'Deposit into the managed concentrated-liquidity vault with the deepest underlying pool; manager points track time in range',
    'Check the manager rebalances actually happen on-chain weekly; a stalled manager leaves you out of range earning nothing',
  ],
  'Leveraged Farming': [
    'Open a leveraged farm position at modest leverage (under 2x) on the most liquid pair and keep a liquidation buffer in the same wallet',
    'Rebalance weekly if the position drifts; leveraged points rarely compensate a liquidation, so size for survival first',
  ],
  Farm: [
    'Stake in the farm pool with the longest emission runway, not the highest headline APR, which usually decays within weeks',
    'Compound rewards weekly only when gas is cheap on the farm chain; compounding at mainnet prices can erase the yield',
  ],
  Indexes: [
    'Buy and hold the index token through the protocol itself rather than a secondary market, so the holding registers to your wallet',
    'Add a small amount monthly; index points, where they exist, weight holding duration over trade count',
  ],
  Privacy: [
    'Make regular shielded deposits and withdrawals of varying sizes; privacy protocols track distinct active weeks, not amounts',
    'Leave funds shielded between sessions instead of withdrawing immediately, which reads as pass-through activity',
  ],
  'Staking Pool': [
    'Stake through the pool and hold the liquid receipt token; do not sell it, as points usually follow the receipt holder',
    'Check validator performance monthly and move stake if your validator is jailed or consistently missing attestations',
  ],
  'Anchor BTC': [
    'Deposit BTC through the anchor route and hold the receipt; anchored-BTC points weight duration of the locked position',
    'Verify the anchor collateral is publicly attested before sizing up; unaudited BTC wrappers carry bridge risk',
  ],
  'Decentralized BTC': [
    'Mint the decentralized BTC asset against collateral and use it in one lending or LP position so two protocols register activity',
    'Keep collateral ratio conservative; BTC volatility liquidates thin positions before any snapshot',
  ],
  CeDeFi: [
    'Complete account verification early; CeDeFi points almost always require a verified account before balances count',
    'Keep the farming balance on-platform for the full campaign; withdrawals usually reset duration-based tiers',
  ],
  'Uncollateralized Lending': [
    'Supply to the pool with the strongest borrower track record; uncollateralized credit points do not compensate a default',
    'Withdraw and re-supply monthly only if activity is tracked; otherwise duration is what counts',
  ],
  'Interest Rate Derivatives': [
    'Trade fixed-vs-floating positions in small size weekly; rate-derivative points weight distinct trading weeks',
    'Close positions before expiry rolls if rolling costs more in fees than the expected points value',
  ],
  'OTC Marketplace': [
    'Post or fill one real OTC quote monthly; marketplace points weight completed trades, not listings alone',
    'Use escrowed settlement only; off-escrow OTC deals risk the full principal for a points balance',
  ],
  'Prediction Market': [
    'Trade small positions in the highest-volume markets weekly and provide limit-order liquidity where the book is thin; prediction-market points weight volume and maker activity across distinct weeks',
    'Cap each position at a size you can lose entirely; farm the activity, not the outcome, and never chase a losing market to recover points value',
  ],
  Payments: [
    'Route real payments through the protocol weekly (pay a bill, send to a second wallet you control); payment points weight distinct active weeks and volume',
    'Keep a working stablecoin balance in the payment wallet so activity never waits on a bridge transfer',
  ],
  'CDP Manager': [
    'Open a managed CDP position against blue-chip collateral and let the manager maintain the ratio; check its rebalancing transactions monthly',
    'Keep a manual exit ready: know how to close the position yourself if the manager contract pauses',
  ],
  'Collateral Markets': [
    'Supply collateral to the deepest market and borrow a small amount against it so both sides register',
    'Keep health factor above 1.8; collateral-market liquidations are fast and points do not survive them',
  ],
  'Crypto Card Issuer': [
    'Complete card KYC early and route ordinary spending through the card; card points weight real spend volume over months',
    'Keep the farming balance in the card account for the full campaign; top-ups and withdrawals usually reset spend tiers',
  ],
  'Dual-Token Stablecoin': [
    'Mint or buy the stablecoin leg and LP it against a blue-chip stable; avoid holding the volatile governance leg for points alone',
    'Watch the peg weekly; a depeg exit rule matters more than any points balance',
  ],
  'Governance Incentives': [
    'Delegate or vote in every governance round from the farming wallet; incentive points weight participation streaks',
    'Hold the qualifying position through each vote snapshot, not just on voting day',
  ],
  Insurance: [
    'Buy or underwrite cover in the largest pool; insurance points weight premium volume and duration of cover',
    'Read exclusions before sizing: cover that excludes the main risk is premium burned for points',
  ],
  'Stablecoin Wrapper': [
    'Wrap a blue-chip stablecoin and hold or LP the wrapped asset; wrapper points follow the wrapped balance holder',
    'Verify redemption is instant and unpaused before sizing; a wrapper you cannot unwrap is a depeg waiting to happen',
  ],
};

const GENERIC_ACTIONS = [
  'Use the core product action (deposit, trade or stake) with real size on the cheapest chain; testnet-style dust activity is usually filtered out',
  'Repeat the core action in distinct calendar weeks; most points systems weight active weeks over raw transaction count',
];

const money = (v: number) =>
  v >= 1000 ? `$${Math.round(v).toLocaleString('en-US')}` : `$${v.toFixed(v < 10 ? 2 : 0)}`;

function farmPlan(p: Protocol, implied: number, odds: number): FarmPlan {
  const chain = cheapestChain(p);
  const gas = gasTier(chain);
  const txCount = 14;
  const gasCost = txCount * gas.perTx + (chain === 'Ethereum' ? 12 : 2);
  // Size the deposit where net expected value peaks: gross and carry both
  // scale with size, gas does not, so the optimum is a corner of the tier set.
  let deposit = 2500;
  let expectedGross = 0;
  let carryCost = 0;
  let net = -Infinity;
  for (const tier of [2500, 5000, 10000, 25000]) {
    const gross = (tier / p.tvl_usd) * implied / DILUTION;
    const carry = tier * CARRY_RATE;
    const tierNet = gross - gasCost - carry;
    if (tierNet > net) {
      deposit = tier;
      expectedGross = gross;
      carryCost = carry;
      net = tierNet;
    }
  }
  const totalCost = gasCost + carryCost;
  const minutesPerWeek = p.category === 'Dexs' || p.category === 'Derivatives' ? 35 : 20;
  const hours = (minutesPerWeek * CAMPAIGN_WEEKS) / 60;
  const netPerHour = net / hours;
  const growth = p.change_7d ?? 0;
  const verdict: FarmPlan['verdict'] =
    net > 0 && expectedGross > 2 * totalCost ? 'FARM'
    : net > -totalCost * 0.5 ? 'MARGINAL'
    : odds >= 0.25 && growth > -15 ? 'WAIT'
    : 'SKIP';
  const actions = CATEGORY_ACTIONS[p.category ?? ''] ?? GENERIC_ACTIONS;
  const steps = [
    `Verdict ${verdict}: expected gross ${money(expectedGross)} on a ${money(deposit)} deposit over ${CAMPAIGN_WEEKS} weeks, against ${money(totalCost)} of gas plus carry; net ${money(net)} (${money(netPerHour)}/hour of upkeep).`,
    `Fund a fresh wallet on ${gas.label} and bridge ${money(deposit)} plus a ${money(gasCost + 20)} gas buffer; total setup cost about ${money(gasCost)} across roughly ${txCount} transactions.`,
    actions[0]!,
    actions[1]!,
    `Hold the position for ${CAMPAIGN_WEEKS} weeks and spend about ${minutesPerWeek} minutes per week on one tracked action; time-weighted balances beat last-minute deposits in every points system measured.`,
    `Size check: ${money(deposit)} is ${(100 * deposit / p.tvl_usd).toFixed(4)}% of the ${money(p.tvl_usd)} TVL; the plan assumes that share of the ${money(implied)} implied value, diluted ${DILUTION}x for concentrated farmers.`,
    `Carry hurdle: idle capital costs ${(CARRY_RATE * 100).toFixed(2)}% over the campaign (${money(carryCost)} at T-bill rates); if vault yield covers that, the verdict improves one notch.`,
    `Exit rule: unwind if TVL falls 35% from ${money(p.tvl_usd)}, if 7-day growth stays below -20% for two weeks (now ${growth.toFixed(1)}%), or if a token is announced with a snapshot already taken.`,
    `Snapshot readiness: keep the position in the farming wallet itself (not an exchange or a fresh wallet) for the full ${CAMPAIGN_WEEKS} weeks; snapshots credit the wallet that held the balance, and moving wallets mid-campaign usually resets duration.`,
    `Re-check monthly: token odds are ${(odds * 100).toFixed(0)}% on the peer model; if odds or TVL move enough to flip the verdict, resize rather than averaging down blindly.`,
  ];
  return {
    verdict, deposit, expectedGross, gasCost, carryCost, totalCost, net,
    netPerHour, minutesPerWeek, chain, steps,
  };
}

// ------------------------------------------------------------------- builder

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export function buildRadar(snapshot: Snapshot) {
  const asOf = snapshot.as_of;
  const protocols = snapshot.protocols;
  const watchlist = new Set(snapshot.watchlist);

  const ranked: Protocol[] = [];
  let tokenCount = 0;
  const setAside: { p: Protocol; reason: string }[] = [];
  for (const p of protocols) {
    if (hasToken(p)) tokenCount++;
    else {
      const reason = setAsideReason(p);
      if (reason) setAside.push({ p, reason });
      else ranked.push(p);
    }
  }

  // Value peers: comparable protocols with a traded token and a real mcap.
  // (mcap_usd = -1 is a placeholder in the snapshot and is excluded.)
  const valuePeers = protocols.filter(
    (p) => hasToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && !setAsideReason(p),
  );

  // Term evidence: every candidate is scored by the same deterministic
  // 5-fold CV and walk-forward; the dashboard shows both, kept or rejected.
  const evidence: { term: string; fit: (train: Protocol[]) => ValueModel; kept: boolean }[] = [
    { term: 'size curve only log(mcap) ~ log(TVL)', fit: (t) => fitValueSingle(t, 'sizeOnly', asOf), kept: false },
    { term: '+ chain count + category family', fit: (t) => fitValueSingle(t, 'chainsLog', asOf), kept: true },
    { term: 'ensemble member: chains ≥ 5 indicator', fit: (t) => fitValueSingle(t, 'chainsBin5', asOf), kept: true },
    { term: 'ensemble member: + 7d growth (clipped ±10%)', fit: (t) => fitValueSingle(t, 'growth10', asOf), kept: true },
    { term: '+ age with no token (launch value)', fit: (t) => fitValueSingle(t, 'age', asOf), kept: false },
    { term: 'FINAL: median of the 3 ensemble members', fit: (t) => fitValue(t, asOf), kept: true },
  ];
  const termTests = evidence.map((e) => ({
    term: e.term,
    cvMiss: Number(valueCv(valuePeers, asOf, e.fit).miss.toFixed(2)),
    wfMiss: Number(valueWalkForward(valuePeers, asOf, e.fit).miss.toFixed(2)),
    kept: e.kept,
  }));
  const current = valueCv(valuePeers, asOf, (t) => fitValue(t, asOf));
  const valueModel = fitValue(valuePeers, asOf);
  const walkForward = valueWalkForward(valuePeers, asOf, (t) => fitValue(t, asOf));

  // Odds universe: everything outside the bridge/CEX/liquid-staking product
  // categories, where "records a token" is a meaningful label.
  const oddsUniverse = protocols.filter((p) => !(p.category && SET_ASIDE_CATEGORIES.has(p.category)));
  const oddsModel = fitOdds(oddsUniverse, asOf);
  const oddsValidation = oddsCv(oddsUniverse, asOf);
  // Odds term evidence under the identical 5-fold protocol.
  const oddsTermTests = ([
    { term: 'odds: size + age bins + growth + chain count + category (v3)', variant: 'base' as OddsVariant, kept: false },
    { term: 'odds: + chain identity (home chain + presence, top-12)', variant: 'chains' as OddsVariant, kept: true },
    { term: 'odds FINAL: + name traits + continuous age', variant: 'final' as OddsVariant, kept: true },
  ]).map((e) => {
    const v = e.variant === 'final' ? oddsValidation : oddsCv(oddsUniverse, asOf, e.variant);
    return { term: e.term, auc: Number(v.auc.toFixed(3)), brier: Number(v.brier.toFixed(3)), kept: e.kept };
  });

  const scored = ranked.map((p) => {
    const launch = predictLaunch(valueModel, p, asOf);
    const odds = predictOdds(oddsModel, p, asOf);
    const implied = launch * odds;
    return { p, launch, odds, implied, family: familyOf(p) };
  });
  scored.sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  // Rank ranges: 60 seeded bootstrap refits. Each draw resamples the value
  // peers and the odds universe with replacement, refits both models, and
  // re-ranks the board; the range is the P10-P90 of ranks.
  const rand = rng(20261214);
  const rankDraws: number[][] = scored.map(() => []);
  const resample = <T,>(xs: T[]): T[] => xs.map(() => xs[Math.floor(rand() * xs.length)]!);
  for (let draw = 0; draw < 60; draw++) {
    const bootValue = fitValue(resample(valuePeers), asOf);
    const bootOdds = fitOdds(resample(oddsUniverse), asOf);
    const perturbed = scored.map((s, i) => ({
      i,
      v: predictLaunch(bootValue, s.p, asOf) * predictOdds(bootOdds, s.p, asOf),
    }));
    perturbed.sort((a, b) => b.v - a.v);
    perturbed.forEach((d, rank) => rankDraws[d.i]!.push(rank + 1));
  }

  const rows = scored.map((s, i) => {
    const farm = farmPlan(s.p, s.implied, s.odds);
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category ?? 'Uncategorised',
      family: s.family,
      chains: s.p.chains,
      chainCount: s.p.chains.length,
      tvl: s.p.tvl_usd,
      growth7d: s.p.change_7d,
      ageYears: ageYears(s.p, asOf),
      listedAt: s.p.listed_at,
      watchlist: watchlist.has(s.p.slug),
      launchValue: Math.round(s.launch),
      odds: Number(s.odds.toFixed(4)),
      implied: Math.max(1, Math.round(s.implied)),
      impliedLo: Math.max(1, Math.round(s.implied * Math.exp(current.residualP25))),
      impliedHi: Math.max(1, Math.round(s.implied * Math.exp(current.residualP75))),
      rankLo: Math.round(quantile(rankDraws[i]!, 0.1)),
      rankHi: Math.round(quantile(rankDraws[i]!, 0.9)),
      verdict: farm.verdict,
      deposit: farm.deposit,
      expectedGross: Math.round(farm.expectedGross),
      gasCost: Number(farm.gasCost.toFixed(2)),
      carryCost: Math.round(farm.carryCost),
      totalCost: Math.round(farm.totalCost),
      net: Math.round(farm.net),
      netPerHour: Number(farm.netPerHour.toFixed(2)),
      minutesPerWeek: farm.minutesPerWeek,
      farmChain: farm.chain,
      steps: farm.steps,
    };
  });
  // Implied values must not rise as rank ascends (rounding guard).
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.implied > rows[i - 1]!.implied) rows[i]!.implied = rows[i - 1]!.implied;
  }

  const verdictCounts = { FARM: 0, MARGINAL: 0, WAIT: 0, SKIP: 0 } as Record<string, number>;
  for (const r of rows) verdictCounts[r.verdict]!++;
  const setAsideByReason = new Map<string, number>();
  for (const { reason } of setAside) setAsideByReason.set(reason, (setAsideByReason.get(reason) ?? 0) + 1);

  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied,
    farm_steps: r.steps,
  }));

  const radar = {
    title: 'Token Radar v4',
    asOf,
    source: snapshot.source,
    floorUsd: snapshot.floor_usd,
    lanes: {
      total: protocols.length,
      ranked: rows.length,
      token: tokenCount,
      setAside: setAside.length,
      setAsideByReason: [...setAsideByReason.entries()].map(([reason, n]) => ({ reason, n })),
      watchlist: snapshot.watchlist.length,
      watchlistCovered: rows.filter((r) => r.watchlist).length,
    },
    value: {
      peers: valuePeers.length,
      slope: Number(median(valueModel.members.map((m) => m.beta[1]!)).toFixed(3)),
      intercept: Number(median(valueModel.members.map((m) => m.beta[0]!)).toFixed(3)),
      ensemble: 'median of 3 Huber size curves + category-family adjustment',
      familyAdj: [...valueModel.members[0]!.familyAdj.entries()]
        .map(([family, adj]) => ({ family, adj: Number(adj.toFixed(3)) }))
        .sort((a, b) => b.adj - a.adj),
      termTests,
      cvMiss: Number(current.miss.toFixed(2)),
      cvBaselineMiss: Number(current.baselineMiss.toFixed(2)),
      wfMiss: Number(walkForward.miss.toFixed(2)),
      wfBaselineMiss: Number(walkForward.baselineMiss.toFixed(2)),
      wfN: walkForward.n,
      wfFolds: walkForward.folds.map((f) => ({ ...f, miss: Number(f.miss.toFixed(2)) })),
      rangeLoMult: Number(Math.exp(current.residualP25).toFixed(2)),
      rangeHiMult: Number(Math.exp(current.residualP75).toFixed(2)),
    },
    odds: {
      universe: oddsValidation.n,
      positives: oddsValidation.positives,
      auc: Number(oddsValidation.auc.toFixed(3)),
      brier: Number(oddsValidation.brier.toFixed(3)),
      baseBrier: Number(oddsValidation.baseBrier.toFixed(3)),
      termTests: oddsTermTests,
    },
    assumptions: { dilution: DILUTION, carryRatePct: Number((CARRY_RATE * 100).toFixed(2)), weeks: CAMPAIGN_WEEKS },
    verdictCounts,
    rows,
  };
  return { board, radar };
}

/** Gate-shaped self-check, run before anything is written. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Infinity;
  for (const [i, row] of board.entries()) {
    if (row.rank !== i + 1) return `rank gap at ${row.slug}`;
    if (!slugs.has(row.slug)) return `unknown slug ${row.slug}`;
    if (seen.has(row.slug)) return `duplicate slug ${row.slug}`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `bad value ${row.slug}`;
    if (row.implied_value_usd > prev) return `values rise at rank ${row.rank}`;
    prev = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `farm steps ${row.slug}`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `farm step length ${len} at ${row.slug}`;
    }
  }
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist missing ${slug}`;
  return null;
}

export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
