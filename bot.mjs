// huizhi-forex-bot: conservative FX trend paper bot for predicted.gg.
// Paper only. No real money. Node >= 22, zero dependencies.
//
// Strategy: hourly EMA(12/48) crossover on EUR/USD, GBP/USD, AUD/USD
// (Kraken public hourly candles for market data; orders on predicted.gg
// as EUR-USD.KRAKEN etc., asset_class "fx"). Long-only, max 10% of equity
// per pair, volatility filter, hard stop-loss, daily-loss circuit breaker.
// Every order carries a client_order_id tag with the entry commit marker
// so fills are attributable to this entry (min 80% tagged, min 10 fills).

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = process.env.PREDICTED_API || 'https://predicted.gg';
const KEY_FILE = process.env.PREDICTED_KEY_FILE || join(homedir(), '.makefun', 'predicted-forex-key');
const COMMIT_TAG = process.env.COMMIT_TAG || 'dev';
const DRY_RUN = process.env.DRY_RUN === '1';
const STATE_FILE = process.env.STATE_FILE || join(homedir(), '.makefun', 'predicted-forex-bot-state.json');

const PAIRS = [
  { symbol: 'EUR-USD.KRAKEN', kraken: 'EURUSD' },
  { symbol: 'GBP-USD.KRAKEN', kraken: 'GBPUSD' },
  { symbol: 'AUD-USD.KRAKEN', kraken: 'AUDUSD' },
];
const MAX_POSITION_PCT = 0.10;    // per pair, of equity (no leverage)
const STOP_LOSS_PCT = 0.01;       // FX moves are small: exit at -1%
const DAILY_LOSS_HALT_PCT = 0.01; // flatten + halt for the day at -1%
const FAST = 12, SLOW = 48;       // EMA hours
const VOL_CAP = 0.003;            // flat when hourly vol > 0.3%
const TREND_BAND = 0.0005;        // 5bp deadband around EMA crossover

function apiKey() {
  if (process.env.PREDICTED_API_KEY) return process.env.PREDICTED_API_KEY;
  return readFileSync(KEY_FILE, 'utf8').trim();
}

async function api(path, opts = {}) {
  const r = await fetch(API + path, {
    ...opts,
    headers: { authorization: 'Bearer ' + apiKey(), 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!r.ok) throw new Error(`${opts.method || 'GET'} ${path} -> ${r.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

// Public hourly candles from Kraken (no key needed).
async function candles(pair) {
  const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=60`);
  if (!r.ok) throw new Error('kraken candles ' + r.status);
  const j = await r.json();
  if (j.error?.length) throw new Error('kraken ' + j.error.join(','));
  const rows = Object.values(j.result).find(Array.isArray) || [];
  return rows.map(c => ({ t: c[0], close: Number(c[4]) })).filter(c => c.close > 0);
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

export function signal(closes) {
  if (closes.length < SLOW) return { action: 'hold', reason: 'insufficient history' };
  const fast = ema(closes.slice(-FAST * 3), FAST);
  const slow = ema(closes.slice(-SLOW * 3), SLOW);
  const last = closes[closes.length - 1];
  const rets = closes.slice(-25).map((c, i, a) => i ? Math.log(c / a[i - 1]) : 0).slice(1);
  const vol = Math.sqrt(rets.reduce((s, x) => s + x * x, 0) / rets.length);
  const trend = (fast - slow) / slow;
  if (vol > VOL_CAP) return { action: 'flat', reason: `vol ${(vol * 100).toFixed(3)}%/h too high`, fast, slow, last };
  if (trend > TREND_BAND) return { action: 'long', reason: `EMA trend +${(trend * 100).toFixed(3)}%`, fast, slow, last };
  if (trend < -TREND_BAND) return { action: 'flat', reason: `EMA trend ${(trend * 100).toFixed(3)}%`, fast, slow, last };
  return { action: 'hold', reason: 'trend inside deadband', fast, slow, last };
}

function loadState() {
  if (existsSync(STATE_FILE)) { try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* fresh */ } }
  return { day: null, dayStartEquity: null, entries: {} };
}
function saveState(s) { writeFileSync(STATE_FILE, JSON.stringify(s, null, 1), { mode: 0o600 }); }

let orderSeq = 0;
function clientOrderId(symbol, side) {
  // Tag carries the entry commit marker; pattern ^[A-Za-z0-9._:\-]{1,64}$
  return `hz1:${COMMIT_TAG}:${symbol.split('-')[0]}${symbol.split('-')[1].split('.')[0]}:${side}:${Date.now().toString(36)}${(orderSeq++).toString(36)}`.slice(0, 64);
}

async function placeOrder(symbol, side, notional, effect) {
  const body = {
    client_order_id: clientOrderId(symbol, side),
    symbol, asset_class: 'fx', side, type: 'market', time_in_force: 'day',
    notional: notional.toFixed(2), position_effect: effect,
  };
  if (DRY_RUN) { console.log('[dry-run] would place', JSON.stringify(body)); return { dry: true, body }; }
  const res = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  console.log('[order]', body.client_order_id, side, symbol, '$' + body.notional,
    '->', res.order?.status, res.order?.id || '');
  return res;
}

export async function tick() {
  const account = await api('/v1/account');
  const fx = account.domains?.find(d => d.domain === 'fx');
  const equity = Number(fx?.domain_equity || account.cash || 100000);
  const positions = await api('/v1/positions');
  const posBySymbol = {};
  for (const p of positions.positions || positions.items || []) posBySymbol[p.symbol] = p;

  const state = loadState();
  const today = new Date().toISOString().slice(0, 10);
  if (state.day !== today) { state.day = today; state.dayStartEquity = equity; }
  const dayPnlPct = state.dayStartEquity ? (equity - state.dayStartEquity) / state.dayStartEquity : 0;
  console.log(`[tick] fx equity $${equity.toFixed(2)} dayPnl ${(dayPnlPct * 100).toFixed(3)}% dry=${DRY_RUN}`);

  if (dayPnlPct < -DAILY_LOSS_HALT_PCT) {
    console.log('[halt] daily loss limit hit; flattening and stopping for today');
    for (const { symbol } of PAIRS) {
      const p = posBySymbol[symbol];
      const qty = Math.abs(Number(p?.qty || p?.quantity || 0));
      if (qty > 0) await placeOrder(symbol, Number(p.qty || p.quantity) > 0 ? 'sell' : 'buy',
        qty * Number(p.mark_price || p.avg_entry_price || 0), 'close');
    }
    saveState(state);
    return { halted: true };
  }

  for (const { symbol, kraken } of PAIRS) {
    const closes = (await candles(kraken)).map(c => c.close);
    const sig = signal(closes);
    const p = posBySymbol[symbol];
    const qty = Number(p?.qty || p?.quantity || 0);
    const entry = state.entries[symbol];
    console.log(`[${symbol}] price ${sig.last?.toFixed(5)} signal=${sig.action} (${sig.reason}) posQty=${qty}`);

    if (qty > 0 && entry && sig.last < entry.price * (1 - STOP_LOSS_PCT)) {
      console.log(`[${symbol}] stop-loss: entry ${entry.price} now ${sig.last}`);
      await placeOrder(symbol, 'sell', qty * sig.last, 'close');
      delete state.entries[symbol];
      continue;
    }
    if (sig.action === 'long' && qty <= 0) {
      await placeOrder(symbol, 'buy', equity * MAX_POSITION_PCT, 'open');
      state.entries[symbol] = { price: sig.last, at: new Date().toISOString() };
    } else if (sig.action === 'flat' && qty > 0) {
      await placeOrder(symbol, 'sell', qty * sig.last, 'close');
      delete state.entries[symbol];
    }
  }
  saveState(state);
  return { halted: false };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const loop = process.argv.includes('--loop');
  const run = () => tick().catch(e => console.error('[error]', e.message));
  await run();
  if (loop) setInterval(run, 3600e3); // hourly
}
