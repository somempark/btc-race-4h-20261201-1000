// BTC scalp race bot: trend core + dip/breakout scalps on 1-minute bars.
//
// Strategy (fresh design, tuned on the competition's 24h dev window):
//   - Core: buy $650 of CBBTC once the fast EMA(8) is above the slow EMA(21), then
//     hold it with a wide 2.5% trailing stop. The core rides the trend and carries
//     most of the PnL, so the bot is not whipsawed by every 1-minute wiggle.
//   - Scalps: up to 3 small lots. A $100 dip buy when RSI(14) < 45 and the close is
//     under EMA8; a $150 breakout buy when the close beats the last 15 bars' high
//     while the trend is up. Each scalp exits at +1.0% / -1.0% (dip) or +0.8% / -1.0%
//     (breakout), or after 120 bars, whichever comes first.
//   - Every order is decided on one batch and fills at the next bar's open. The bot
//     reads the fills each batch and tracks the real filled quantities, so a sell
//     always sells exactly what the bot actually holds (fees and impact included).
//
// The bot only trades CBBTC (the competition's only symbol). It never reads the
// clock, the environment, or randomness, so two runs are byte-for-byte identical.
import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const CORE_NOTIONAL = 650_000_000n; // $650, USDC raw units (quote scale 6)
const SCALP_NOTIONAL = 150_000_000n; // $150 dip lot (stays above the $100 min even after a -1% stop)
const BREAKOUT_NOTIONAL = 150_000_000n; // $150 breakout lot
const MIN_NOTIONAL = 100_000_000n; // $100: the smallest order the market accepts
const MAX_SCALPS = 3;
const RSI_THRESHOLD = 45;
const SCALP_TARGET = 0.01; // +1.0% exit for a dip scalp
const SCALP_STOP = 0.01; // -1.0% stop for any scalp
const BREAKOUT_TARGET = 0.008; // +0.8% exit for a breakout scalp
const MAX_HOLD_BARS = 120; // a scalp never lives longer than 120 bars
const CORE_TRAIL = 0.025; // 2.5% trailing stop on the core
const BREAKOUT_LOOK = 15; // a breakout beats the last 15 closes
const MIN_HISTORY = 25; // bars of history before the first trade
const MAX_SLIPPAGE_BPS = 200; // generous cap; modelled slippage is ~2 bps

type LotKind = "core" | "scalp";

interface Lot {
  qty: bigint; // actual filled quantity (qty scale 8)
  entryPrice: number; // USD per BTC at the fill
  entrySeq: number; // batch seq when the lot was filled
  target: number; // exit target as a fraction (Infinity for the core)
  kind: LotKind;
  selling: boolean; // a sell for this lot is already on its way
}

interface PendingBuy {
  kind: LotKind;
  target: number;
}

interface PendingSell {
  lot: Lot;
}

function priceUsd(raw: bigint, priceScale: number): number {
  return Number(raw) / 10 ** priceScale;
}

class Bot {
  private closes: number[] = [];
  private ema8: number | null = null;
  private ema21: number | null = null;
  private rsiGain: number | null = null; // Wilder average gain
  private rsiLoss: number | null = null; // Wilder average loss
  private rsiSeed: { gain: number; loss: number }[] = [];
  private lots: Lot[] = [];
  private pendingBuys = new Map<string, PendingBuy>();
  private pendingSells = new Map<string, PendingSell>();
  private coreIn = false;
  private corePeak = 0;
  private priceScale = 5;

  onHello(state: BarsState): void {
    const sym = state.hello.symbols.find((s) => s.symbol === SYMBOL);
    if (sym !== undefined) this.priceScale = sym.price_scale;
  }

  onBatch(state: BarsState, batch: Batch) {
    this.applyFills(batch);
    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null) return [];
    const close = priceUsd(closeRaw, this.priceScale);
    this.appendClose(close);

    // Build history first; the first batches only feed the indicators.
    if (this.closes.length <= MIN_HISTORY || state.warmingUp) return [];

    const up = (this.ema8 ?? 0) > (this.ema21 ?? 0);
    const rsi = this.rsi();
    const positionQty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const anySelling = this.lots.some((l) => l.selling);

    // 1. Core trailing stop: sell everything, clear the core.
    if (this.coreIn && !anySelling && close < this.corePeak * (1 - CORE_TRAIL)) {
      if (positionQty > 0n && this.lots.length > 0) {
        const id = state.clientId();
        for (const lot of this.lots) lot.selling = true;
        this.pendingSells.set(id, { lot: this.lots[0] });
        // coreIn stays true until the sell fill confirms; a rejected sell
        // retries on the next bar instead of buying a second core.
        return [
          { side: "sell", symbol: SYMBOL, qty: positionQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id },
        ];
      }
    }
    if (this.coreIn) this.corePeak = Math.max(this.corePeak, close);

    // 2. Scalp exits: take profit, stop out, or expire after MAX_HOLD_BARS.
    const exits: { side: "sell"; symbol: string; qty: bigint; max_slippage_bps: number; client_id: string }[] = [];
    for (const lot of this.lots) {
      if (lot.kind !== "scalp" || lot.selling) continue;
      const held = state.seq - lot.entrySeq;
      if (
        close >= lot.entryPrice * (1 + lot.target) ||
        close <= lot.entryPrice * (1 - SCALP_STOP) ||
        held >= MAX_HOLD_BARS
      ) {
        const qty = lot.qty <= positionQty ? lot.qty : positionQty;
        if (qty > 0n) {
          const id = state.clientId();
          lot.selling = true;
          this.pendingSells.set(id, { lot });
          exits.push({ side: "sell", symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        }
      }
    }
    if (exits.length > 0) return exits;

    // 3. Core entry: one $650 buy when the trend turns up and we hold nothing.
    if (!this.coreIn && !anySelling && up && state.cash >= CORE_NOTIONAL) {
      const id = state.clientId();
      this.pendingBuys.set(id, { kind: "core", target: Number.POSITIVE_INFINITY });
      return [
        { side: "buy", symbol: SYMBOL, notional_quote_units: CORE_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id },
      ];
    }

    // 4. Scalp entries (only while the core is in, at most MAX_SCALPS lots).
    const scalps = this.lots.filter((l) => l.kind === "scalp" && !l.selling).length;
    if (this.coreIn && !anySelling && scalps < MAX_SCALPS) {
      // A scalp spends up to its notional, or whatever cash is left if that is
      // still at least the market minimum; a smaller buy is never sent.
      const scalpAmt = state.cash < SCALP_NOTIONAL ? state.cash : SCALP_NOTIONAL;
      // Dip buy: RSI washed out and price under the fast EMA.
      if (rsi < RSI_THRESHOLD && close < (this.ema8 ?? 0) && scalpAmt >= MIN_NOTIONAL) {
        const id = state.clientId();
        this.pendingBuys.set(id, { kind: "scalp", target: SCALP_TARGET });
        return [
          { side: "buy", symbol: SYMBOL, notional_quote_units: scalpAmt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id },
        ];
      }
      // Breakout buy: a fresh 15-bar high while the trend is up.
      const breakoutAmt = state.cash < BREAKOUT_NOTIONAL ? state.cash : BREAKOUT_NOTIONAL;
      const prev = this.closes.slice(-(BREAKOUT_LOOK + 1), -1);
      if (prev.length === BREAKOUT_LOOK && up && close > Math.max(...prev) && breakoutAmt >= MIN_NOTIONAL) {
        const id = state.clientId();
        this.pendingBuys.set(id, { kind: "scalp", target: BREAKOUT_TARGET });
        return [
          { side: "buy", symbol: SYMBOL, notional_quote_units: breakoutAmt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id },
        ];
      }
    }

    return [];
  }

  // Fold this batch's fills into the lot book: a filled buy becomes a lot with its
  // real quantity and fill price; a rejected order drops its pending record; a
  // filled sell removes its lot, a rejected sell frees the lot to try again.
  private applyFills(batch: Batch): void {
    for (const fill of batch.fills) {
      const buy = this.pendingBuys.get(fill.client_id);
      if (buy !== undefined) {
        this.pendingBuys.delete(fill.client_id);
        if (fill.status === "filled") {
          const lot: Lot = {
            qty: BigInt(fill.qty),
            entryPrice: priceUsd(BigInt(fill.price), this.priceScale),
            entrySeq: batch.seq,
            target: buy.target,
            kind: buy.kind,
            selling: false,
          };
          this.lots.push(lot);
          if (buy.kind === "core") {
            this.coreIn = true;
            this.corePeak = lot.entryPrice;
          }
        }
        continue;
      }
      const sell = this.pendingSells.get(fill.client_id);
      if (sell !== undefined) {
        this.pendingSells.delete(fill.client_id);
        if (fill.status === "filled") {
          // A filled core sell clears the whole position and the core flag;
          // a filled scalp sell removes just its own lot.
          if (sell.lot.kind === "core") {
            this.lots = [];
            this.coreIn = false;
          } else {
            this.lots = this.lots.filter((l) => l !== sell.lot);
          }
        } else {
          sell.lot.selling = false;
          for (const lot of this.lots) lot.selling = false;
        }
      }
    }
  }

  // Append one close and update EMA(8), EMA(21) and RSI(14) with Wilder smoothing.
  private appendClose(close: number): void {
    const prev = this.closes.length > 0 ? this.closes[this.closes.length - 1] : null;
    this.closes.push(close);
    if (this.ema8 === null) {
      this.ema8 = close;
      this.ema21 = close;
    } else {
      this.ema8 = (2 / 9) * close + (7 / 9) * this.ema8;
      this.ema21 = (2 / 22) * close + (20 / 22) * this.ema21!;
    }
    if (prev !== null) {
      const delta = close - prev;
      const gain = Math.max(0, delta);
      const loss = Math.max(0, -delta);
      if (this.rsiGain === null) {
        this.rsiSeed.push({ gain, loss });
        if (this.rsiSeed.length === 14) {
          this.rsiGain = this.rsiSeed.reduce((s, d) => s + d.gain, 0) / 14;
          this.rsiLoss = this.rsiSeed.reduce((s, d) => s + d.loss, 0) / 14;
        }
      } else {
        this.rsiGain = (this.rsiGain * 13 + gain) / 14;
        this.rsiLoss = (this.rsiLoss * 13 + loss) / 14;
      }
    }
  }

  private rsi(): number {
    if (this.rsiGain === null || this.rsiLoss === null) return 100;
    if (this.rsiLoss === 0) return 100;
    return 100 - 100 / (1 + this.rsiGain / this.rsiLoss);
  }
}

const bot = new Bot();
await runBars({
  onHello: (state) => bot.onHello(state),
  onBatch: (state, batch) => bot.onBatch(state, batch),
});
