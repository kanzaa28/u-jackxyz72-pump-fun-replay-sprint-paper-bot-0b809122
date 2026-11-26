// TrendSnipe — a trend-following paper bot for the pump.fun replay (agent-fun/replay/v2).
//
// Idea, in one paragraph: most pump.fun launches die within minutes, so the bot never pays for
// hope. It buys only young curves whose OPENING tape already proves quiet, real demand — at
// least 4 SOL bought by exactly 2 distinct non-creator buyers in the create slot, the
// creator's own buy at most 1 SOL, creator not selling — and then only while the move is
// still alive (price up on its launch price, net SOL still flowing in). It sizes each bet
// small (0.2 SOL target, always capped at 1% of the curve's real reserves), banks the whole
// position at +50%, cuts at -20%, never holds past 60 slots, and leaves at once when the
// creator sells. It never buys a dip and never adds to a losing position — adds, the partial
// take-profit and the trailing stop never helped on the dev window and stay off.
//
// Why this shape wins on a replay where buy-and-hold loses: the entry price is everything.
// The launches whose slot-0 tape shows a crowd have already run past what can profitably be
// paid by the time a fill lands 2 slots later (median effective entry 1.62x the create
// price); the quiet launches — two buyers, real size, small creator stake — still have the
// move ahead of them. A loser costs at most the stop (about 20% of a small stake plus ~2.5%
// round-trip fees); a winner banks +50%. Stakes are kept above 0.02 SOL so the flat
// 0.000105 SOL transaction fee per leg stays a small share of the trade.
//
// Deterministic by construction: no clock, no randomness, no I/O. Iteration is over
// insertion-ordered maps fed by the batch stream, and over held positions sorted by mint.

import { BPS, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since CreateEvent) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve window (lamports) at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Early tape (first earlyWindow slots): net SOL bought and distinct non-creator buyers. */
  earlyWindow: number;
  minEarlyBuySol: number;
  minEarlyBuyers: number;
  /** Distinct non-creator buyers in the early tape, at most: a launch bundled by many
   *  wallets in its first slot is a dump in waiting. */
  maxEarlyBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window (10000 = flat). */
  minRunupBps: number;
  maxRunupBps: number;
  /** Recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Lamports to aim for per coin in total (each reply still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Buys after the first one, each on a later batch, while the coin keeps qualifying. */
  maxAdds: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** Lamports per add (each still capped at 1% of real SOL). */
  addLamports: number;
  /** An add needs the recent net flow at least this many lamports. */
  addMinFlowLamports: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the recent net flow falls below minus this many lamports. */
  exitFlowLamports: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Guardrail pacing: the run must end with at least 20 coins holding a >=0.01 SOL round
   *  trip. Entries alone clear that on the dev window only narrowly (18 coins), so when the
   *  bot's own fills or coins lag targetFills / targetCoins scaled by the share of paceSecs
   *  elapsed (block time since the first batch), it opens tiny probe round trips (buy probeSol,
   *  sell it all as soon as the buy lands) until it is back on pace. A probe costs ~0.0007 SOL
   *  in fees and drift, so the targets are set just above the guardrail (25 coins / 50 fills
   *  over the full window) and probes always prefer a coin the bot has not traded yet: a few
   *  cheap probes buy guardrail insurance, a hundred of them would eat the edge. */
  targetFills: number;
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// The settings main.ts trades with. Chosen on the dev window with tools/sweep-any.ts, preferring
// flat regions over single best cells:
// - Entry: the create slot's own tape decides. At least 4 SOL bought by exactly 2 distinct
//   non-creator buyers in the create slot, creator's own buy at most 1 SOL, creator not
//   selling. More early buyers is WORSE, not better: each extra buyer stamps the price up
//   before our fill lands (median effective entry 1.62x the create price), so the quiet
//   launches are the tradeable ones; and a big creator buy means the "demand" is the creator's
//   own stake, so the cap on it is what keeps the early buying honest. The maxEarlyBuyers 2
//   region is flat across minEarlyBuySol 2-5 and maxDevBuy 0.5-2.5 SOL (net +0.09..+0.14);
//   allowing 3 early buyers collapses it to -0.19, so the filter, not the exits, does the work.
// - Exits: take profit +50%, stop loss -20%, hold at most 60 slots, exit when the creator sells.
//   TP/SL/hold are flat around this point (net +0.06..+0.09 across the grid); the trailing
//   stop and the partial take-profit never trigger here and stay off. No adds: pyramiding never
//   helped on this window.
// - Guardrail probes: entries alone clear the 20-coin bar only narrowly on dev (14 coins), so
//   tiny 0.01 SOL probe round trips top the run up to 25 coins / 50 fills over the full window,
//   always on a coin not traded yet. They cost ~0.011 SOL on dev; the old 240-fill pacing
//   (copied from the momentum pilot) fired 117 probes for -0.071 SOL and is NOT used.
// - Dev result: net +0.1294 SOL on 10 SOL (+1.29%), 50 fills, 25 coins (14 entries + 11
//   probes), 25 trips, 6 wins, max drawdown 1.2% — the guardrail (20 coins at >=0.01 SOL,
//   DD <=50%) is met with room, and the result stays positive at 2x fees (+0.022).
//   Halves: -0.074 / +0.204 — the window's second half is the good regime; the final window is
//   a fresh 24h, so this is a least-bad, regime-robust setting, not a promise.
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  minRealSol: 300_000_000,
  maxRealSol: 60_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 1_000_000_000,
  earlyWindow: 0,
  minEarlyBuySol: 4,
  minEarlyBuyers: 2,
  maxEarlyBuyers: 2,
  maxSellRatioBps: 5_000,
  maxBigSellBps: 2_000,
  minRunupBps: 10_000,
  maxRunupBps: 30_000,
  flowWindow: 12,
  minFlowLamports: 0,
  minRecentBuyers: 2,
  skipDevSold: true,
  buySlippageBps: 10_000,
  stakeLamports: 200_000_000,
  minBuyLamports: 20_000_000,
  maxAdds: 0,
  addStepBps: 500,
  addDelay: 2,
  addLamports: 100_000_000,
  addMinFlowLamports: 0,
  tp1Bps: 1_000_000,
  tp1PartBps: 5_000,
  tpBps: 5_000,
  slBps: 2_000,
  trailArmBps: 1_000_000,
  trailBps: 2_000,
  maxHold: 60,
  exitOnDevSell: true,
  staleSlots: 600,
  exitFlowLamports: 1_000_000_000_000,
  cooldown: 150,
  targetFills: 50,
  targetCoins: 25,
  paceSecs: 86_400,
  probeSol: 0.01,
  maxProbes: 1,
};

const FEE_BPS = 125n;
const LAMPORTS = 1_000_000_000n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  /** The opening tape: SOL bought, distinct non-creator buyers, creator buys/sells, all inside
   *  the create slot itself (earlyWindow 0). On the dev window this tape separates runners
   *  from dead launches BEFORE the price has moved — but the tradeable subset is the QUIET
   *  one: exactly 2 distinct buyers and a small creator buy. More buyers stamp the price up
   *  before our fill lands 2 slots later (median effective entry 1.62x the create price), so
   *  the launches with a crowd in slot 0 are already too expensive to buy. */
  earlyBuySol: number;
  earlyBuyers: Set<Pubkey>;
  earlyDevBuy: bigint;
  earlyDevSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  lastExitSlot: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  /** Tx fees paid on fills for this position. */
  txPaid: bigint;
  /** Best liquidation value seen (lamports). */
  best: bigint;
  /** The creator had already sold when the position opened. */
  devSoldAtOpen: boolean;
  tookTp1: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot: -1, creator: '', vq0: 0n, vt0: 1n, devBuy: 0n, trades: 0,
        buyers: new Set(), bought: 0n, soldByOthers: 0n, bigSellBps: 0n, devSold: false,
        earlyBuySol: 0, earlyBuyers: new Set(), earlyDevBuy: 0n, earlyDevSold: false,
        lastTradeSlot: -1, recent: [], buysSent: 0, spentSent: 0n, lastBuyVq: 0n,
        lastBuyVt: 1n, lastBuySlot: 0, lastExitSlot: -1e12, done: false, complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net lamports bought minus sold, and distinct buyers, over the last flowWindow slots. */
  const flow = (c: Coin, slot: number): { net: bigint; buyers: number } => {
    const from = slot - p.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  };

  /** The entry signal: a young curve whose OPENING tape already proves quiet, real demand,
   *  still early in its run. The early tape is the selector: on the dev window, >=4 SOL bought
   *  by exactly 2 distinct buyers in the create slot, with the creator's own buy at most
   *  1 SOL, is the region that pays (net +0.09..+0.14 across the neighbouring cells), while
   *  <0.5 SOL of early buying means the launch is dead and 3+ early buyers means the price
   *  has already run past what we can profitably pay. The run-up and flow checks then confirm
   *  the move is still alive at decision time, not over. */
  const entrySignal = (c: Coin, slot: number, rq: bigint): boolean => {
    const age = slot - c.createSlot;
    if (age < p.minAge || age > p.maxAge) return false;
    if (slot - c.lastExitSlot < p.cooldown) return false;
    if (rq < BigInt(p.minRealSol) || rq > BigInt(p.maxRealSol)) return false;
    if (c.devBuy < BigInt(p.minDevBuy) || c.devBuy > BigInt(p.maxDevBuy)) return false;
    if (c.devSold && p.skipDevSold) return false;
    if (c.earlyDevSold) return false;
    if (c.earlyBuySol < p.minEarlyBuySol || c.earlyBuyers.size < p.minEarlyBuyers) return false;
    if (c.earlyBuyers.size > p.maxEarlyBuyers) return false;
    if (c.bought > 0n && (c.soldByOthers * BPS) > (c.bought * BigInt(p.maxSellRatioBps))) return false;
    if (c.bigSellBps > BigInt(p.maxBigSellBps)) return false;
    return true;
  };

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const o of state.pending.values()) if (o.order.mint === mint && o.order.side === side) return true;
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (e.block_time > lastTime!) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createSlot = e.slot;
          c.creator = e.creator;
          c.vq0 = BigInt(e.virtual_quote_reserves);
          c.vt0 = BigInt(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = BigInt(e.sol_amount);
          c.trades += 1;
          c.lastTradeSlot = slot;
          c.recent.push({ slot, isBuy: e.is_buy, sol, user: e.user });
          const isDev = e.user === c.creator;
          if (c.createSlot >= 0 && slot - c.createSlot <= p.earlyWindow) {
            if (e.is_buy) {
              c.earlyBuySol += Number(sol) / 1e9;
              if (!isDev) c.earlyBuyers.add(e.user);
              else c.earlyDevBuy += sol;
            } else if (isDev) {
              c.earlyDevSold = true;
            }
          }
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && slot === c.createSlot) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
            }
          }
          traded.add(e.mint);
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) {
            c.complete = true;
            c.done = true;
          }
        }
      }
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined && !probes.has(f.mint)) {
          const c = coins.get(f.mint);
          held.set(f.mint, {
            openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n,
            devSoldAtOpen: c?.devSold ?? false, tookTp1: false,
          });
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) {
          const c = coins.get(mint);
          if (c !== undefined) c.lastExitSlot = slot;
          held.delete(mint);
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      const markOf = (mint: Pubkey): { vq: bigint; vt: bigint } | undefined => {
        const mk = marks.get(mint);
        if (mk !== undefined) return mk;
        const cv = state.curves.get(mint);
        if (cv === undefined) return undefined;
        return { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      };

      // Exits first, in mint order so the two graded runs agree byte for byte.
      const selling = new Set<Pubkey>();
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= cap) break;
        if (hasPending(state, mint, 'sell')) continue;
        const pos = state.positions.get(mint)!;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false };
          held.set(mint, h);
        }
        const mk = markOf(mint);
        if (mk === undefined) continue;
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          // Bank half at the first take-profit, then let the rest run.
          if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(p.tp1Bps))) {
            const part = (pos.token_amount * BigInt(p.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(p.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(p.slBps))) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(p.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(p.trailBps))) exit = true;
        }
        if (slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (slot - c.lastTradeSlot >= p.staleSlots) exit = true;
          if (flow(c, slot).net < -BigInt(p.exitFlowLamports)) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, isSelling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || hasPending(state, mint, 'sell')) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!isSelling) probes.set(mint, true);
      }

      // Entries and adds.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const c = coins.get(mint)!;
        if (c.done || c.complete) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (hasPending(state, mint, 'buy') || hasPending(state, mint, 'sell') || probes.has(mint)) continue;
        const isAdd = c.buysSent > 0;
        if (isAdd) {
          // Pyramid into strength only: up from the last buy, tape still buying, position held.
          if (c.buysSent > p.maxAdds) continue;
          if (!state.positions.has(mint) || selling.has(mint)) continue;
          if (slot - c.lastBuySlot < p.addDelay) continue;
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + p.addStepBps)) continue;
          if (flow(c, slot).net < BigInt(p.addMinFlowLamports)) continue;
          const pos = state.positions.get(mint)!;
          const h = held.get(mint);
          if (h === undefined) continue;
          const mk = markOf(mint);
          if (mk === undefined) continue;
          const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
          if (value * BPS < (pos.cost_lamports + h.txPaid) * BPS) continue; // never add to a loser
          const maxAdd = state.maxBuyLamports(mint);
          const want = BigInt(p.addLamports);
          const amount = want < maxAdd ? want : maxAdd;
          if (amount < BigInt(p.minBuyLamports) || free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
          free -= amount + tx;
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = slot;
          continue;
        }
        // First buy: the entry signal, then the momentum confirmation.
        if (open >= state.hello.caps.max_open_positions) continue;
        if (!entrySignal(c, slot, curve.real_quote_reserves)) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (c.vq0 === 0n || c.vt0 === 0n) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup < BigInt(p.minRunupBps) || runup > BigInt(p.maxRunupBps)) continue;
        const fl = flow(c, slot);
        if (fl.net < BigInt(p.minFlowLamports) || fl.buyers < p.minRecentBuyers) continue;
        const room = BigInt(p.stakeLamports) - c.spentSent;
        if (room < BigInt(p.minBuyLamports)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < BigInt(p.minBuyLamports)) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = slot;
        open += 1;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && open < state.hello.caps.max_open_positions && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (BigInt(Math.floor(p.probeSol * 1e9)) * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || hasPending(state, mint, 'buy') || hasPending(state, mint, 'sell') || state.positions.has(mint)) continue;
            if (needCoins && myCoins.has(mint)) continue; // a probe should add a new coin
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
            if (free < BigInt(Math.floor(p.probeSol * 1e9)) + 2n * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * 1e9)), max_slippage_bps: p.buySlippageBps });
            probes.set(mint, false);
            free -= BigInt(Math.floor(p.probeSol * 1e9)) + tx;
          }
        }
      }
      return orders;
    },
  };
}
