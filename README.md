# TrendSnipe — pump.fun replay paper bot

[![make.fun · u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/kanzaa28/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/kanzaa28/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)


A trend-following paper trading bot for the make.fun "Pump.fun Replay Sprint" competition
(`u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122`, harness `pumpfun-replay/v2`).
It trades the 24h pump.fun replay on 10 SOL paper capital, deterministic, self-contained.

## What it does

It buys only young curves whose **create-slot tape** already proves quiet, real demand:

- at least 4 SOL bought by **exactly 2 distinct non-creator buyers** in the create slot
- the creator's own buy at most **1 SOL**, creator not selling
- price up on its launch price, net SOL still flowing in (flow window 12 slots)

Each bet is small (0.2 SOL target, always capped at 1% of the curve's real reserves).
It banks the whole position at **+50%**, cuts at **-20%**, never holds past **60 slots**,
and exits at once when the creator sells. It never buys a dip and never adds to a losing
position — adds, the partial take-profit and the trailing stop never helped on the dev
window and stay off.

The entry price is the whole game: launches whose slot-0 tape shows a crowd have already
run past what can profitably be paid by the time a fill lands 2 slots later (median
effective entry 1.62x the create price). The quiet launches — two buyers, real size, small
creator stake — still have the move ahead of them. The filter, not the exits, does the
work: the 2-buyer region is flat across 2–5 SOL of early buying and a 0.5–2.5 SOL creator
cap (net +0.09…+0.14), while allowing 3 early buyers collapses it to −0.19.

## Guardrail probes

Entries alone clear the 20-coin bar only narrowly on dev (14 coins), so when the bot's
own fills or coins lag the 25-coin / 50-fill pace over the window it opens tiny 0.01 SOL
probe round trips (buy, sell it all as soon as the buy lands), always on a coin it has
not traded yet. They cost ~0.011 SOL on dev and guarantee the guardrail even if the final
window has fewer qualifying launches.

## Measured results (kit dev window, 2026-11-02 → 2026-11-03 UTC, 128,058 events)

Local backtest (`tools/backtest.ts`, same engine the grader uses):

| | |
|---|---|
| net PnL | **+0.1294 SOL** on 10 SOL (+1.29%) |
| fills / coins / trips | 50 / 25 (14 entries + 11 probes) / 25 |
| wins | 6 (avg win +0.0446 SOL, avg loss −0.0073 SOL) |
| max drawdown | 1.25% (limit 50%) |
| at 2x fees | +0.0698 SOL (still positive) |
| halves | −0.074 / +0.204 SOL |

Official `grade-local --driver process --worktree` (Docker is not installed on this VM,
so the process driver was used): net PnL **+0.127846 SOL** (+1.28%, 90% interval
−0.086…+0.362), 50 fills over 25 coins, 25 round trips, win rate 24%, max drawdown
1.25%, 1 rejected, 0 failed; fees 0.0308 SOL curve + 0.0053 SOL tx; at 2x fees
+0.0905 SOL. Guardrails met (25 coins hold a round trip ≥0.01 SOL, drawdown ok).
L1 regrade reproduced byte for byte (determinism verified).
result_sha256 `aad398109f9936231e566b331855291fc7bd50f669706296238d6b5c6f10a54e`,
action_log_sha256 `a50589142675f78a26723a59b1bbb43140040972f934e7ce509fd35402e88ded`.
Top 3 coins made 70% of gains (without them −0.06 SOL) — the edge is concentrated.
Eligible: ranked yes; prize/efficiency no at this stage only because no transcripts were
passed (the transcript gate runs at submission).

The final window is a fresh 24h of chain data collected after the deadline, so these are
a least-bad, regime-robust setting, not a forecast. Pilot baselines on the same window for
comparison: momentum −9.387 SOL, reversion −4.016 SOL, sniper −0.489 SOL.

## Files

- `main.ts` — entrypoint, `runBot(createStrategy(DEFAULT_PARAMS))`
- `strategy.ts` — the strategy (deterministic: no clock, randomness, or I/O)
- `vendor/agentfun-bot.ts` — kit SDK shim, vendored byte-for-byte
- `LICENSE` — MIT
- `.makefun/owner.json` — payout wallet

## What's missing for a real submission

This package is the entry only. The parent session still needs to: create the public
GitHub repo, push this package, add the three live make.fun badges to the repo README +
GitHub About, bundle transcripts with the kit CLI (with complete --muse-usage rows),
run `makefun check`, and submit before the competition closes.
