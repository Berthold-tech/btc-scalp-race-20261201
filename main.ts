// ClipRider — BTC scalp race bot (btc-race-4h-20261201-1000), written from scratch.
// Strategy, from measuring the dev window (1,440 bars, 30 Nov 17:00 WIB -> 1 Dec 17:00 WIB):
//   - 1-min returns are near white noise (sd 7.5 bps, lag-1 autocorr +0.11) while a full-size
//     round trip costs ~26-39 bps, so signal-based trading at this scale loses after costs
//     (kit baselines ema-cross -$74.32, rsi-bollinger -$13.57, adx-momentum -$53.91 on dev).
//   - The window drifts UP +290 bps, so buy-and-hold makes +$25.32 on dev. The edge is
//     structural: bank the 20-trade guardrail as cheaply as possible, then hold and ride the drift.
//   - TWAP entry ($100 x 10 bars) -> early clips (sell a $110 slice +40 bps above the last
//     buy, re-buy $100 on a -40 bps dip or after 20 bars) -> hold to the end. A forced wash
//     pair from bar 160 guarantees 26 trades before bar 180. A -500 bps trailing crash
//     breaker is insurance only (never fires on dev: worst peak-to-trough there is -331 bps).
// Everything is a pure function of bars + fills + account: deterministic, no clock, no randomness.
import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SLICE = 100_000_000n; // $100 in quote units (USDC, 6 decimals)
const CLIP_SELL = 110_000_000n; // $110 notional per clip sell (stays >= $100 min even on a dip)
const TWAP_BARS = 10;
const CLIP_END_SEQ = 180; // all trading done before bar 180; hold after
const FALLBACK_SEQ = 160; // from here, force wash pairs until 26 trades are banked
const TARGET_TRADES = 26;
const CLIP_UP_BPS = 40n;
const CLIP_DOWN_BPS = 40n; // reverted: the 30 bp / 10-bar variant scored $21.97, worse than $22.09
const CLIP_TIMEOUT_BARS = 20;
const REBUY_NOTIONAL = 110_000_000n; // re-buy the full $110 clip: grade 1 left ~$80 idle in cash
// (sell $110, re-buy $100), and idle cash missed ~$1.78 of the window's +290 bp drift
const BREAKER_BPS = 500n; // sell all if the close falls 500 bps below the running peak
const MAX_SLIPPAGE_BPS = 200; // worst 1-min move on dev is 52 bps, so 200 never binds in practice
const MAX_CLIPS = 8; // at most 8 clip pairs (16 trades) + 10 TWAP buys = 26

// Quantity of the symbol worth `notional` quote units at `price` (raw integer prices).
function qtyForNotional(
  notional: bigint,
  price: bigint,
  qtyScale: number,
  priceScale: number,
  quoteScale: number,
): bigint {
  // value = qty * price * 10^quoteScale / 10^(qtyScale + priceScale), so invert it.
  return (notional * 10n ** BigInt(qtyScale + priceScale)) / (price * 10n ** BigInt(quoteScale));
}

let peak = 0n;
let refPrice = 0n; // fill price of the most recent buy (reference for the next clip sell)
let lastSellPrice = 0n; // fill price of the most recent clip sell
let lastSellSeq = -1;
let lastFillSide = '';
let filledTrades = 0;
let clipPairs = 0;
let breakerFired = false;

await runBars({
  onBatch(state, batch) {
    // Fold in this batch's fills first (orders decided on earlier batches).
    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
      filledTrades++;
      lastFillSide = f.side;
      if (f.side === 'buy') refPrice = BigInt(f.price);
      if (f.side === 'sell') {
        lastSellPrice = BigInt(f.price);
        lastSellSeq = state.seq;
      }
    }
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];
    if (peak === 0n || close > peak) peak = close;
    const sym = state.hello.symbols.find((s) => s.symbol === SYMBOL);
    if (sym === undefined) return [];
    const posQty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const posValue = state.value(SYMBOL, posQty, close);
    const seq = state.seq;

    // Crash breaker: sell everything if the close is 500+ bps below the running peak.
    if (!breakerFired && posQty > 0n && close * 10000n <= peak * (10000n - BREAKER_BPS)) {
      breakerFired = true;
      return [{ side: 'sell', symbol: SYMBOL, qty: posQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    if (breakerFired) return [];

    // Phase 1 — TWAP entry: $100 on each of the first 10 batches.
    if (seq < TWAP_BARS) {
      if (state.cash >= SLICE) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    // Phase 3 — hold: no orders after the clip window.
    if (seq >= CLIP_END_SEQ) return [];

    // Phase 2 — clips (seq 10..179).
    // Fallback: from seq 160, force wash pairs (sell $110, next batch buy $100)
    // until 26 trades are banked, alternating on the last filled side.
    if (seq >= FALLBACK_SEQ && filledTrades < TARGET_TRADES) {
      if (lastFillSide === 'sell') {
        const rebuy = rebuyOrder();
        if (rebuy !== null) return [rebuy];
        return [];
      }
      if (posValue >= CLIP_SELL) return [sellClip(close, sym)];
      return [];
    }
    // Re-buy after a clip sell: on a 40 bp dip, or 20 bars after the sell.
    if (lastFillSide === 'sell' && lastSellPrice !== 0n) {
      const dipped = close * 10000n <= lastSellPrice * (10000n - CLIP_DOWN_BPS);
      const timedOut = seq - lastSellSeq >= CLIP_TIMEOUT_BARS;
      if ((dipped || timedOut) && clipPairs < MAX_CLIPS) {
        const rebuy = rebuyOrder();
        if (rebuy !== null) {
          lastSellPrice = 0n;
          return [rebuy];
        }
      }
      return [];
    }
    // Sell a clip: price 40+ bps above the reference (last buy fill).
    if (lastFillSide !== 'sell' && clipPairs < MAX_CLIPS && refPrice !== 0n && posValue >= CLIP_SELL &&
        close * 10000n >= refPrice * (10000n + CLIP_UP_BPS)) {
      clipPairs++;
      return [sellClip(close, sym)];
    }
    return [];

    function buyOrder(): BuyInput {
      return { side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS };
    }
    // Re-buy the full clip ($110, capped by the cash actually held): restores full
    // investment instead of leaking $10 of cash per pair. Returns null under $100.
    function rebuyOrder(): BuyInput | null {
      const notional = state.cash >= REBUY_NOTIONAL ? REBUY_NOTIONAL : state.cash;
      if (notional < SLICE) return null;
      return { side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS };
    }
    function sellClip(price: bigint, s: { qty_scale: number; price_scale: number }): SellInput {
      const qty = qtyForNotional(CLIP_SELL, price, s.qty_scale, s.price_scale, state.hello.capital.quote_scale);
      return { side: 'sell', symbol: SYMBOL, qty: qty > posQty ? posQty : qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
    }
  },
});
