// Token Radar v2 model.
//
// Everything on the dashboard is computed here, at run time, from the sealed
// snapshot alone: a robust log-log size curve fitted on traded-token peers
// (extra terms are kept only when they improve deterministic 5-fold CV), a
// logistic token-odds model validated the same way, walk-forward validation
// by listing date, residual-based value ranges, simulated rank ranges, and
// costed farm economics with an explicit dilution + carry hurdle.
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
function huber(X: number[][], y: number[]): number[] {
  let w = y.map(() => 1);
  let beta = wls(X, y, w, 1e-4);
  for (let it = 0; it < 60; it++) {
    const res = y.map((yi, i) => yi - dot(beta, X[i]!));
    const med = median(res);
    const mad = median(res.map((r) => Math.abs(r - med))) || 1;
    const c = 1.345 * 1.4826 * mad;
    w = res.map((r) => (Math.abs(r) <= c ? 1 : c / Math.abs(r)));
    const next = wls(X, y, w, 1e-4);
    const delta = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (delta < 1e-10) break;
  }
  return beta;
}

/** L2 logistic regression by gradient descent (deterministic, fixed steps). */
function logistic(X: number[][], y: number[], lam: number): number[] {
  const k = X[0]!.length;
  const beta = new Array<number>(k).fill(0);
  for (let it = 0; it < 600; it++) {
    const grad = new Array<number>(k).fill(0);
    X.forEach((xi, idx) => {
      const err = sigmoid(dot(beta, xi)) - y[idx]!;
      for (let j = 0; j < k; j++) grad[j]! += err * xi[j]!;
    });
    for (let j = 0; j < k; j++) {
      const g = grad[j]! / X.length + (j > 0 ? (lam / X.length) * beta[j]! : 0);
      beta[j]! -= 0.5 * g;
    }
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

type ValueTerm = 'chains' | 'age' | 'growth' | 'category';

function valueFeatures(p: Protocol, asOf: string, terms: Set<ValueTerm>): number[] {
  const f = [1, Math.log(p.tvl_usd)];
  if (terms.has('chains')) f.push(Math.log1p(p.chains.length));
  if (terms.has('age')) {
    const a = ageYears(p, asOf);
    f.push(a === null ? 0.7 : Math.log1p(a));
  }
  if (terms.has('growth')) f.push(clip((p.change_7d ?? 0) / 100, -0.5, 0.5));
  return f;
}

interface ValueModel {
  beta: number[];
  terms: Set<ValueTerm>;
  categoryAdj: Map<string, number>;
  peers: number;
}

function fitValue(peers: Protocol[], asOf: string, terms: Set<ValueTerm>): ValueModel {
  const X = peers.map((p) => valueFeatures(p, asOf, terms));
  const y = peers.map((p) => Math.log(p.mcap_usd!));
  const beta = huber(X, y);
  const categoryAdj = new Map<string, number>();
  if (terms.has('category')) {
    const byCat = new Map<string, number[]>();
    peers.forEach((p, i) => {
      const key = p.category ?? 'Uncategorised';
      if (!byCat.has(key)) byCat.set(key, []);
      byCat.get(key)!.push(y[i]! - dot(beta, X[i]!));
    });
    // Shrinkage: a category needs ~10 peers before its median residual counts fully.
    for (const [cat, rs] of byCat) categoryAdj.set(cat, median(rs) * (rs.length / (rs.length + 10)));
  }
  return { beta, terms, categoryAdj, peers: peers.length };
}

function predictLaunch(model: ValueModel, p: Protocol, asOf: string): number {
  const adj = model.categoryAdj.get(p.category ?? 'Uncategorised') ?? 0;
  return Math.exp(dot(model.beta, valueFeatures(p, asOf, model.terms)) + adj);
}

/** Deterministic 5-fold CV (fold = position in slug order) median multiplicative miss. */
function valueCv(peers: Protocol[], asOf: string, terms: Set<ValueTerm>) {
  const data = [...peers].sort((a, b) => a.slug.localeCompare(b.slug));
  const errs: number[] = [];
  const baseErrs: number[] = [];
  const signed: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = data.filter((_, i) => i % 5 !== fold);
    const test = data.filter((_, i) => i % 5 === fold);
    const model = fitValue(train, asOf, terms);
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
function valueWalkForward(peers: Protocol[], asOf: string, terms: Set<ValueTerm>) {
  const dated = peers.filter((p) => p.listed_at);
  const errs: number[] = [];
  const baseErrs: number[] = [];
  const folds: { trainUntil: string; train: number; test: number; miss: number }[] = [];
  for (const cut of ['2022-12-31', '2023-12-31', '2024-12-31']) {
    const next = `${Number(cut.slice(0, 4)) + 1}-12-31`;
    const train = dated.filter((p) => p.listed_at! <= cut);
    const test = dated.filter((p) => p.listed_at! > cut && p.listed_at! <= next);
    if (train.length < 15 || test.length === 0) continue;
    const model = fitValue(train, asOf, terms);
    const medRatio = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
    const foldErrs = test.map((p) => Math.abs(Math.log(p.mcap_usd! / predictLaunch(model, p, asOf))));
    errs.push(...foldErrs);
    baseErrs.push(...test.map((p) => Math.abs(Math.log(p.mcap_usd! / (p.tvl_usd * medRatio)))));
    folds.push({ trainUntil: cut, train: train.length, test: test.length, miss: Math.exp(median(foldErrs)) });
  }
  return { miss: Math.exp(median(errs)), baselineMiss: Math.exp(median(baseErrs)), n: errs.length, folds };
}

// ---------------------------------------------------------------- odds model

/** Category token-rate logit offset, shrunk toward the base rate (16 pseudo-counts). */
function categoryLogits(train: Protocol[], shrink = 16): Map<string, number> {
  const base = mean(train.map((p) => (hasToken(p) ? 1 : 0)));
  const byCat = new Map<string, { n: number; t: number }>();
  for (const p of train) {
    const key = p.category ?? 'Uncategorised';
    const cell = byCat.get(key) ?? { n: 0, t: 0 };
    cell.n++;
    if (hasToken(p)) cell.t++;
    byCat.set(key, cell);
  }
  const out = new Map<string, number>();
  for (const [cat, { n, t }] of byCat) {
    const rate = (t + shrink * base) / (n + shrink);
    out.set(cat, Math.log(rate / (1 - rate)) - Math.log(base / (1 - base)));
  }
  return out;
}

function oddsFeatures(p: Protocol, asOf: string, catLogits: Map<string, number>): number[] {
  const a = ageYears(p, asOf);
  const lt = (Math.log(p.tvl_usd) - 17.5) / 1.5;
  const ageBins = [0, 0, 0, 0, 0, 0];
  if (a === null) ageBins[0] = 1;
  else if (a < 0.5) ageBins[1] = 1;
  else if (a < 1) ageBins[2] = 1;
  else if (a < 2) ageBins[3] = 1;
  else if (a < 3) ageBins[4] = 1;
  else ageBins[5] = 1;
  const cat = catLogits.get(p.category ?? 'Uncategorised') ?? 0;
  return [
    1, lt, (lt * lt) / 2, ...ageBins,
    clip((p.change_7d ?? 0) / 20, -1, 1),
    Math.log1p(p.chains.length) / 2,
    p.chains.length >= 5 ? 1 : 0,
    cat,
    (cat * (a === null ? 1.2 : Math.log1p(a))) / 2,
  ];
}

function fitOdds(universe: Protocol[], asOf: string) {
  const catLogits = categoryLogits(universe);
  const X = universe.map((p) => oddsFeatures(p, asOf, catLogits));
  const y = universe.map((p) => (hasToken(p) ? 1 : 0));
  const beta = logistic(X, y, 3);
  return { beta, catLogits };
}

function oddsCv(universe: Protocol[], asOf: string) {
  const data = [...universe].sort((a, b) => a.slug.localeCompare(b.slug));
  const pairs: { p: number; y: number }[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = data.filter((_, i) => i % 5 !== fold);
    const test = data.filter((_, i) => i % 5 === fold);
    const model = fitOdds(train, asOf);
    for (const p of test) {
      pairs.push({
        p: sigmoid(dot(model.beta, oddsFeatures(p, asOf, model.catLogits))),
        y: hasToken(p) ? 1 : 0,
      });
    }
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
    'Deposit into the curator vault with the largest TVL share; curator points usually track time-weighted vault balance',
    'Split across two vaults from the same curator so one vault cap or pause cannot zero the position',
  ],
  'Onchain Capital Allocator': [
    'Deposit into the flagship allocator vault and keep the receipt token unstaked unless staking earns a points multiplier',
    'Check whether allocator points weight duration over size; if so, deposit once and leave it untouched',
  ],
  Dexs: [
    'Provide liquidity in the deepest pool pair and route two or three real swaps through it each week',
    'Keep LP in range; an out-of-range position earns neither fees nor points',
  ],
  Lending: [
    'Supply the most liquid collateral market, then borrow a small stablecoin amount to register both sides',
    'Keep health factor above 1.8 so a 20% drawdown cannot liquidate the farming position',
  ],
  RWA: [
    'Complete any KYC or allowlist step first; RWA points often require a verified wallet before deposits count',
    'Deposit into the shortest-duration product so capital unlocks before any snapshot window closes',
  ],
  Yield: [
    'Deposit into the auto-compounding vault with the longest track record, not the highest advertised APY',
    'Harvest and re-deposit weekly only if the claim transaction itself is tracked as activity',
  ],
  'Yield Aggregator': [
    'Deposit through the aggregator route that stacks both aggregator and underlying protocol points',
    'Avoid strategies that route into a tokenised protocol; they dilute the pre-token exposure',
  ],
  Derivatives: [
    'Open small, hedged positions weekly; volume-based points reward consistency over one large trade',
    'Cap leverage at 2x and keep margin buffer so funding costs stay below the expected points value',
  ],
  CDP: [
    'Mint the stablecoin against blue-chip collateral at a conservative ratio and hold or LP the minted amount',
    'Monitor collateral ratio weekly; liquidation burns both capital and any points balance',
  ],
  'Basis Trading': [
    'Deposit into the delta-neutral vault and confirm the hedge leg is actually maintained on-chain',
    'Watch funding-rate flips; exit if the vault yield goes negative for two consecutive weeks',
  ],
  Chain: [
    'Bridge a working balance and use two or three native apps weekly; chain airdrops weight distinct active weeks',
    'Deploy one small contract or mint one native NFT if the chain tracks builder activity',
  ],
  Restaking: [
    'Restake through the operator with the clearest points accounting and keep the receipt token liquid',
    'Track slashing conditions; unbonding periods can trap capital past a snapshot',
  ],
};

const GENERIC_ACTIONS = [
  'Use the core product action (deposit, trade or stake) with real size; testnet-style dust activity is usually filtered',
  'Repeat the core action in distinct calendar weeks; most points systems weight active weeks over raw count',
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

  // Greedy term selection: a term is kept only if 5-fold CV miss improves.
  const termTests: { term: string; cvMiss: number; kept: boolean }[] = [];
  const terms = new Set<ValueTerm>();
  let current = valueCv(valuePeers, asOf, terms);
  termTests.push({ term: 'size curve log(mcap) ~ log(TVL)', cvMiss: current.miss, kept: true });
  for (const term of ['chains', 'category', 'age', 'growth'] as ValueTerm[]) {
    const trial = new Set(terms);
    trial.add(term);
    const result = valueCv(valuePeers, asOf, trial);
    const kept = result.miss < current.miss;
    termTests.push({ term: `+ ${term}`, cvMiss: result.miss, kept });
    if (kept) {
      terms.add(term);
      current = result;
    }
  }
  const valueModel = fitValue(valuePeers, asOf, terms);
  const walkForward = valueWalkForward(valuePeers, asOf, terms);

  // Odds universe: everything outside the bridge/CEX/liquid-staking product
  // categories, where "records a token" is a meaningful label.
  const oddsUniverse = protocols.filter((p) => !(p.category && SET_ASIDE_CATEGORIES.has(p.category)));
  const oddsModel = fitOdds(oddsUniverse, asOf);
  const oddsValidation = oddsCv(oddsUniverse, asOf);

  const scored = ranked.map((p) => {
    const launch = predictLaunch(valueModel, p, asOf);
    const odds = sigmoid(dot(oddsModel.beta, oddsFeatures(p, asOf, oddsModel.catLogits)));
    const implied = launch * odds;
    return { p, launch, odds, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  // Rank ranges: 60 seeded bootstrap refits. Each draw resamples the value
  // peers and the odds universe with replacement, refits both models (term
  // set fixed), and re-ranks the board; the range is the P10-P90 of ranks.
  const rand = rng(20261214);
  const rankDraws: number[][] = scored.map(() => []);
  const resample = <T,>(xs: T[]): T[] => xs.map(() => xs[Math.floor(rand() * xs.length)]!);
  for (let draw = 0; draw < 60; draw++) {
    const bootValue = fitValue(resample(valuePeers), asOf, terms);
    const bootOdds = fitOdds(resample(oddsUniverse), asOf);
    const perturbed = scored.map((s, i) => ({
      i,
      v: predictLaunch(bootValue, s.p, asOf) *
        sigmoid(dot(bootOdds.beta, oddsFeatures(s.p, asOf, bootOdds.catLogits))),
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
    title: 'Token Radar v2',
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
      slope: Number(valueModel.beta[1]!.toFixed(3)),
      intercept: Number(valueModel.beta[0]!.toFixed(3)),
      termsKept: [...terms],
      termTests: termTests.map((t) => ({ ...t, cvMiss: Number(t.cvMiss.toFixed(2)) })),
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
