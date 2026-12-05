// BTC Ledger bot — slow trend follower on ETH / SOL / RAY quoted in BTC.
//
// Protocol agent-fun/btc-ledger/v1: one closed 15-minute candle per line on stdin,
// exactly one decision per line on stdout: {"action":"hold"} | {"action":"buy","pct":N}
// | {"action":"sell","pct":N} (N a whole number, 20..100). Fills happen at the next
// candle's open with a 0.3% fee. Score = final BTC x (1 - worst drawdown), so this
// bot trades rarely, only on a confirmed trend, and caps its drawdown hard.
//
// Strategy (per asset, independent; see STRATEGY.md for the full write-up):
//   - Enter long when the trend is confirmed: fast SMA (12 closes = 3h) above slow
//     SMA (48 closes = 12h), close above the fast SMA, and +1% momentum over the
//     last 12 closes. One entry per asset, 33% of total holdings each.
//   - Exit on any of: 3% stop below entry, 8% trailing stop below the position's
//     peak, or fast SMA falling 2% below slow SMA. Exit sells 100%.
//   - Portfolio equity stop: if total holdings fall 8% below their peak, flatten
//     every position to BTC at once.
//   - No new entries in the last 18 steps (orders that late barely fill and the
//     closing sale would eat the move in fees).
//
// Bookkeeping: the bot never sees its balance, so it tracks its own ledger exactly
// like the replay does — BTC balance, quantities, pending orders — from the prices
// it has read. An order decided on a line fills at that asset's next candle open,
// so the fill is applied when the asset's next line arrives (at exactly t + 15
// minutes); a later line means the order was rejected and nothing changed. Buy
// sizing uses a conservative equity (pending sell proceeds not yet credited), so a
// buy this bot issues can never be rejected for insufficient BTC.
//
// All price math is BigInt on integer pBTC strings. No floats touch a price, no
// randomness, no network, no clock: the same candles always give the same answers.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n; // pBTC per BTC, and 10^-12 units per whole unit of asset
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN = 10_000n;
const HOLD = { action: 'hold' } as const;

// Tuned on the practice window (1-4 Dec 2026, 288 steps): this parameter set sits
// in the middle of a broad plateau (practice score ~1.05 BTC vs the momentum
// baseline's ~0.62), not on a knife edge — neighbouring settings score within a
// few tenths of a percent of it.
const FAST_LEN = 12; // fast SMA length, in closes (3h)
const SLOW_LEN = 48; // slow SMA length, in closes (12h)
const MOM_LOOKBACK = 12; // momentum lookback, in closes (3h)
const MOM_BPS = 100; // entry needs +1.00% over the momentum lookback
const SELL_BPS = 200; // exit when fast SMA falls 2.00% below slow SMA
const BUY_PCT = 33; // % of total holdings per entry
const STOP_BPS = 300; // stop: 3.00% below entry price
const TRAIL_BPS = 800; // trailing stop: 8.00% below the position's peak
const EQ_STOP_BPS = 800; // portfolio equity stop: 8.00% below equity peak
const MAX_ENTRY_STEP = 270; // no new entries after this step (of 288)

interface AssetState {
  closes: bigint[]; // close history, oldest first
  latest: bigint; // latest close seen
  qty: bigint; // units held, in 10^-12 units (0 when flat)
  entry: bigint; // close at which the current position was decided (0 when flat)
  peak: bigint; // highest close since entry (0 when flat)
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
}

const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, { closes: [], latest: 0n, qty: 0n, entry: 0n, peak: 0n, pending: null });
}

let btc = PBTC; // BTC balance in pBTC (starts at 1 BTC)
let eqPeak = 0n; // peak of total holdings, in pBTC
let t0: number | null = null; // close time of step 0

/** Sum of the last n closes, floored mean; null while fewer than n closes exist. */
function sma(closes: bigint[], n: number): bigint | null {
  if (closes.length < n) return null;
  let s = 0n;
  for (let i = closes.length - n; i < closes.length; i++) s += closes[i]!;
  return s / BigInt(n);
}

/**
 * Total holdings as the replay counts them at this line: BTC balance plus every
 * position at its latest close, no fee. Pending buy spends are already reserved
 * out of the balance only at their fill, so they are not double counted; pending
 * sell proceeds are not credited until their fill, so this is a conservative
 * (slightly low) equity — a buy sized from it can never be rejected.
 */
function equity(): bigint {
  let e = btc;
  for (const s of state.values()) {
    if (s.qty > 0n) e += (s.qty * s.latest) / PBTC;
  }
  return e;
}

/** Apply (or drop) the pending order for one asset when its next line arrives. */
function settlePending(a: Asset, t: number, open: bigint): void {
  const s = state.get(a)!;
  const p = s.pending;
  s.pending = null;
  if (p === null) return;
  if (t !== p.t + STEP_MS) {
    // No candle at the next step: rejected, nothing changed. A buy that never
    // opened leaves no entry behind; a sell that never filled leaves the
    // position (and its entry/peak) exactly as it was.
    if (p.side === 'buy') {
      s.entry = 0n;
      s.peak = 0n;
    }
    return;
  }
  if (p.side === 'buy') {
    const afterFee = (p.amount * FEE_NUM) / FEE_DEN;
    const q = (afterFee * PBTC) / open;
    if (q === 0n) {
      // Zero-qty fill rejected, takes no BTC; the entry never opened.
      s.entry = 0n;
      s.peak = 0n;
      return;
    }
    btc -= p.amount;
    s.qty += q;
  } else {
    const gross = (p.amount * open) / PBTC;
    btc += (gross * FEE_NUM) / FEE_DEN;
    s.qty -= p.amount;
    if (s.qty === 0n) {
      s.entry = 0n;
      s.peak = 0n;
    }
  }
}

/** The decision for one candle line. */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const s = state.get(a)!;
  const tt = t as number;
  if (t0 === null) t0 = tt;
  const step = Math.floor((tt - t0) / STEP_MS);
  const o = BigInt(open);
  const k = BigInt(close);

  settlePending(a, tt, o);
  s.latest = k;
  s.closes.push(k);

  const e = equity();
  if (e > eqPeak) eqPeak = e;

  // Portfolio equity stop: flatten everything to BTC. The position stays counted
  // as held until its fill settles (the replay counts it the same way); only the
  // pending order is recorded here.
  if (eqPeak > 0n && e * 10_000n < eqPeak * (10_000n - BigInt(EQ_STOP_BPS))) {
    if (s.qty > 0n && s.pending === null) {
      s.pending = { side: 'sell', amount: s.qty, t: tt };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  const fast = sma(s.closes, FAST_LEN);
  const slow = sma(s.closes, SLOW_LEN);
  if (fast === null || slow === null) return HOLD;

  if (s.qty === 0n) {
    // Flat: enter only on a confirmed uptrend, and not in the last 18 steps.
    if (step > MAX_ENTRY_STEP) return HOLD;
    const momBase = s.closes.length > MOM_LOOKBACK ? s.closes[s.closes.length - 1 - MOM_LOOKBACK]! : null;
    const momentumOk = momBase !== null && k * 10_000n > momBase * (10_000n + BigInt(MOM_BPS));
    const trendOk = fast > slow; // fast above slow (buyBps 0: any cross counts)
    const aboveFast = k >= fast;
    if (!momentumOk || !trendOk || !aboveFast) return HOLD;
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    // Never issue a buy the replay would reject: spend must fit the BTC balance
    // less the spends of buys still waiting to fill.
    let waitingBuys = 0n;
    for (const v of state.values()) {
      if (v.pending !== null && v.pending.side === 'buy') waitingBuys += v.pending.amount;
    }
    if (spend > btc - waitingBuys) return HOLD;
    s.pending = { side: 'buy', amount: spend, t: tt };
    s.entry = k;
    s.peak = k;
    return { action: 'buy', pct: BUY_PCT };
  }

  // Holding: update the peak, then check the exits.
  if (k > s.peak) s.peak = k;
  const stopHit = k * 10_000n < s.entry * (10_000n - BigInt(STOP_BPS));
  const trailHit = k * 10_000n < s.peak * (10_000n - BigInt(TRAIL_BPS));
  const trendDown = fast * 10_000n < slow * (10_000n - BigInt(SELL_BPS));
  if (stopHit || trailHit || trendDown) {
    if (s.pending === null) {
      s.pending = { side: 'sell', amount: s.qty, t: tt };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }
  return HOLD;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8; each is answered
 * before the next is read. An empty line or one that cannot be read is a hold.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
