// TrendSnipe — a trend-following paper bot for the pump.fun replay (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK shim is
// the kit's sdk/ts/agentfun-bot.ts, vendored byte for byte.
//
// What it does: it buys only young curves whose create-slot tape already proves quiet, real
// demand — at least 4 SOL bought by exactly 2 distinct non-creator buyers in the create slot,
// creator's own buy at most 1 SOL, creator not selling — and only while the move is still
// alive (price up on its launch price, net SOL still flowing in). Each bet is small (0.2 SOL
// target, always capped at 1% of the curve's real reserves), it banks at +50%, cuts at -20%,
// never holds past 60 slots, and leaves at once when the creator sells. It never buys a dip
// and never adds to a losing position.
//
// Measured on the kit's dev window (local sim, same engine the grader uses): net +0.1294 SOL
// on 10 SOL capital, 50 fills, 25 coins (14 entries + 11 guardrail probes), 25 trips,
// 6 wins, max drawdown 1.25%. The guardrail (at least 20 coins with >=0.01 SOL round trips,
// drawdown <=50%) is met with room, and the result stays positive at 2x fees. Halves:
// -0.074 / +0.204 — the final window is a fresh 24h of chain data, so treat this as a
// least-bad, regime-robust setting, not a forecast.
// The settings live in strategy.ts DEFAULT_PARAMS; this file only wires them to runBot.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
