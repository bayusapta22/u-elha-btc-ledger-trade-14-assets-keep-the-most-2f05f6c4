[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/bayusapta22/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/bayusapta22/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger bot

A slow trend-following bot for the [BTC Ledger: Trade 14 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) bounty on make.fun. It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on the BTC it finishes with times one minus its worst drawdown. It enters only on a confirmed uptrend (fast SMA above slow SMA, +1% momentum, close above the fast SMA), exits on a stop, trailing stop or trend break, and flattens everything if total holdings fall 8% below their peak. All price math is exact integer arithmetic; the bot trades a handful of times per window instead of churning.

## Run

```sh
node main.ts
```

Reads candle lines on stdin, writes one decision per line on stdout. Node 22.18+ required, standard library only, no dependencies. See [STRATEGY.md](STRATEGY.md) for the full strategy.

Referral code: `0k94ejkz`
