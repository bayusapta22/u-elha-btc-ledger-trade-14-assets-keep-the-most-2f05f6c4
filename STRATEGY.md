# Strategy — BTC Ledger bot

## Goal

Maximise `final BTC × (1 − worst drawdown)` over 288 fifteen-minute candles of
ETH, SOL and RAY quoted in BTC, starting from 1 BTC. The score punishes
drawdown as hard as it rewards gains, and every trade costs 0.3%, so the bot
trades rarely, only on a confirmed trend, and caps its downside hard.

## What the bot does

One independent trend state per asset (ETH, SOL, RAY). All price math is
integer (`BigInt` on pBTC strings); no floats touch a price, no randomness, no
network, no clock — the same candles always give the same answers.

### Entry (flat → long)

Enter with **33% of total holdings** when all three hold at a candle close:

1. **Trend:** fast SMA (12 closes = 3h) above slow SMA (48 closes = 12h).
2. **Momentum:** close at least **+1%** above the close 12 steps (3h) ago.
3. **Confirmation:** close above the fast SMA.

No new entries in the last 18 steps of the window: an order that late barely
fills before the closing sale, and the sale's fee would eat the move.

### Exit (long → BTC)

Sell **100%** of the position when any of these fires:

1. **Stop:** close **3%** below the entry close.
2. **Trailing stop:** close **8%** below the position's peak close.
3. **Trend break:** fast SMA falls **2%** below slow SMA.

### Portfolio equity stop

The bot tracks its own ledger exactly like the replay (BTC balance, quantities,
pending orders — see below). If total holdings fall **8%** below their peak,
it flattens every position to BTC at once.

### Bookkeeping

The bot never sees its balance, so it reconstructs it: an order decided on a
line fills at that asset's next candle open, so the fill is applied when the
asset's next line arrives (at exactly `t + 15 min`); a later line means the
order was rejected and nothing changed. Buy sizing uses a conservative equity
(pending sell proceeds not yet credited), so a buy this bot issues can never be
rejected for insufficient BTC.

## Why this shape

On the practice window (1–4 Dec 2026) the naive momentum baseline scores
~0.62 BTC: it trades 440 times, pays ~0.23 BTC in fees, and whipsaws. This
bot makes 3 trades on the same window and scores ~1.05 BTC — it catches the
sustained alt-vs-BTC uptrend and then holds it, instead of churning. The
parameters sit in the middle of a broad plateau (neighbouring settings score
within a few tenths of a percent), not on a knife edge, so the behaviour
should survive a different final window: in a down-trending window it mostly
stays in BTC (score ≈ 1.0 minus small stopped-out entries); in an up-trending
window it rides the trend with a capped drawdown.

## Parameters

| Parameter | Value |
|---|---|
| Fast SMA | 12 closes (3h) |
| Slow SMA | 48 closes (12h) |
| Momentum lookback / threshold | 12 closes / +1% |
| Entry size | 33% of total holdings |
| Stop below entry | 3% |
| Trailing stop below peak | 8% |
| Trend-break exit | fast SMA 2% below slow SMA |
| Portfolio equity stop | 8% below equity peak |
| Last entry step | 270 of 288 |

## Run

```sh
node main.ts
```

Reads candle lines on stdin, writes one decision line per candle on stdout.
Node 22.18+ (the grader runs Node 22.23.4). Standard library only, one file.
