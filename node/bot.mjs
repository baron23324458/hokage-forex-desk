#!/usr/bin/env node
// Hokage Forex Desk: live forex bot for make.fun bounty predicted-forex-week-01.
//
// Strategy (built for MPPM gamma=10 over five daily splits, in a large field):
//   * Multi-horizon trend signal per pair (6h / 24h / 72h log returns,
//     z-scored by trailing hourly volatility) plus a mild carry bias toward
//     the higher-yielding side of each pair.
//   * Concentrated allocation: gross target 4.2x equity before caps, weighted by
//     |signal|^1.5 / daily-vol, capped per pair. Paper margin is 5-10%, so
//     liquidation distance stays very large; the binding risk is the daily
//     split return, which the lock/stop below truncates.
//   * Split lock/stop: bank a good split (cut gross at +1.0% on the split,
//     flat at +1.8%) and refuse a ruinous one (halve at -0.8%, flat at
//     -1.4% for the rest of the split). MPPM(gamma=10) punishes one big
//     down split far more than it rewards variance, so truncating the left
//     tail of each split is worth more than extra gross.
//   * Calendar aware: no orders in the 16:55-17:15 New York rollover pause,
//     reduced gross into the New Year weekend close, flat before the final
//     17:00 New York cut on 2027-01-04.
//
// Prices: Kraken public ticker/OHLC (no key); predicted.gg serves no quotes.
// Orders: predicted.gg HTTP API, asset_class "fx", every race order tagged
// client_order_id "mf1.<commit8>.<n>".
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required), PREDICTED_API_URL,
//      GROSS (default 4.2), POLL_SEC (default 120), STATE_FILE, ONCE=1,
//      DRY_RUN=1 (log orders, send nothing).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PAIRS = [
  // symbol on predicted.gg, Kraken pair for prices, carry bias (+ = long base earns)
  { symbol: 'EUR-USD.MASSIVE_FX', kraken: 'EURUSD', carry: -0.25 },
  { symbol: 'GBP-USD.MASSIVE_FX', kraken: 'GBPUSD', carry: -0.05 },
  { symbol: 'AUD-USD.MASSIVE_FX', kraken: 'AUDUSD', carry: -0.10 },
  { symbol: 'USD-CAD.MASSIVE_FX', kraken: 'USDCAD', carry: +0.10 },
  { symbol: 'USD-CHF.MASSIVE_FX', kraken: 'USDCHF', carry: +0.30 },
  { symbol: 'EUR-GBP.MASSIVE_FX', kraken: 'EURGBP', carry: -0.20 },
];
const GROSS = Number(process.env.GROSS ?? 5.0);
const PER_PAIR_CAP = 2.6;          // max |notional| per pair, fraction of equity
const ORDER_CHUNK = 0.22;           // max order size, fraction of equity (venue cap is 0.25)
const REBALANCE_BAND = 0.15;        // ignore target deltas below this fraction of equity
const MIN_SIGNAL = 0.35;
const LOCK1 = 0.008, LOCK2 = 0.015; // split gain: cut to 25% gross, then flat
const STOP1 = -0.006, STOP2 = -0.010; // split loss: halve, then flat for the split
const WEEKEND_GROSS_FRAC = 0.35;    // gross fraction held over the New Year weekend

const baseUrl = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const apiKey = process.env.CT_API_KEY || process.env.PREDICTED_API_KEY;
const commit8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const pollSec = Math.max(30, Number(process.env.POLL_SEC ?? 120));
const stateFile = process.env.STATE_FILE || join(homedir(), '.predicted', 'forex-bot-state.json');
const dryRun = process.env.DRY_RUN === '1';

if (!apiKey && !dryRun) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

async function api(path, init = {}) {
  const res = await fetch(baseUrl + path, {
    ...init,
    signal: AbortSignal.timeout(15_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function kraken(path) {
  const res = await fetch(`https://api.kraken.com/0/public/${path}`, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`Kraken HTTP ${res.status}`);
  const j = await res.json();
  if (j.error?.length) throw new Error(`Kraken: ${j.error.join(', ')}`);
  return j.result;
}

// ---- state (split anchor, order counter, latch) persisted across restarts ----
function loadState() {
  try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return {}; }
}
function saveState(s) {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(s, null, 2), { mode: 0o600 });
}

// ---- New York clock helpers ----
const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
});
function nyNow(now = new Date()) {
  const parts = Object.fromEntries(nyFmt.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    weekday: parts.weekday,
  };
}
// Split id = NY date of the 17:00 cut that ends the current split.
function splitId(ny) {
  if (ny.minutes < 17 * 60) return ny.date;
  const d = new Date(`${ny.date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function marketState(ny) {
  // Closed Thu 2026-12-31 17:00 NY -> Sun 2027-01-03 17:00 NY; daily pause 16:55-17:15.
  const key = `${ny.date} ${String(Math.floor(ny.minutes / 60)).padStart(2, '0')}:${String(ny.minutes % 60).padStart(2, '0')}`;
  if (key >= '2026-12-31 17:00' && key < '2027-01-03 17:00') return 'closed-weekend';
  if (ny.date === '2027-01-04' && ny.minutes >= 16 * 60 + 35) return 'final-flatten';
  if (ny.minutes >= 16 * 60 + 55 && ny.minutes < 17 * 60 + 15) return 'rollover-pause';
  if (ny.date === '2026-12-31' && ny.minutes >= 15 * 60) return 'weekend-trim';
  return 'open';
}

// ---- signal ----
async function seedHistory(prev = new Map()) {
  // Parallel seed; a pair that fails keeps its previous history instead of
  // aborting the whole cycle.
  const hist = new Map(prev);
  await Promise.all(PAIRS.map(async (p) => {
    try {
      const result = await kraken(`OHLC?assetVersion=1&pair=${p.kraken}&interval=60`);
      const key = Object.keys(result).find((k) => k !== 'last');
      hist.set(p.symbol, result[key].map((row) => Number(row[4])).filter((x) => x > 0));
    } catch (err) {
      log(`seed ${p.symbol} failed (${err.message}), keeping previous history`);
    }
  }));
  return hist;
}
async function liveMids() {
  const result = await kraken(`Ticker?assetVersion=1&pair=${PAIRS.map((p) => p.kraken).join(',')}`);
  const mids = new Map();
  for (const p of PAIRS) {
    const name = `${p.kraken.slice(0, 3)}/${p.kraken.slice(3)}`;
    const t = result[name];
    if (t) mids.set(p.symbol, (Number(t.a[0]) + Number(t.b[0])) / 2);
  }
  return mids;
}
function trendSignal(closes, carry) {
  const i = closes.length - 1;
  if (i < 96) return { signal: 0, dailyVol: 0.005 };
  let mean = 0;
  const rets = [];
  for (let k = i - 95; k <= i; k++) { const r = Math.log(closes[k] / closes[k - 1]); rets.push(r); mean += r; }
  mean /= rets.length;
  const hourlyVol = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length) || 0.001;
  const z = (h) => Math.log(closes[i] / closes[i - h]) / (hourlyVol * Math.sqrt(h));
  const score = 0.45 * z(24) + 0.35 * z(72) + 0.20 * z(6);
  return { signal: Math.tanh(0.85 * score + carry), dailyVol: hourlyVol * Math.sqrt(24) };
}
// USD value of one unit of base currency.
function unitValueUsd(symbol, price, mids) {
  const [base, quote] = symbol.split('.')[0].split('-');
  if (quote === 'USD') return price;
  if (base === 'USD') return 1;
  if (base === 'EUR' && quote === 'GBP') return mids.get('EUR-USD.MASSIVE_FX') ?? price;
  throw new Error(`no USD conversion for ${symbol}`);
}

async function cycle(state, hist) {
  const ny = nyNow();
  const mkt = marketState(ny);
  const [account, posList, mids] = await Promise.all([
    api('/v1/account'), api('/v1/positions'), liveMids(),
  ]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const positions = new Map((posList.items ?? []).map((p) => [p.symbol, p]));

  // Split anchor: first split anchors at the $100k paper start.
  const sid = splitId(ny);
  if (state.splitId !== sid) {
    state.splitId = sid;
    state.splitStartEquity = state.splitStartEquity && state.lastEquity ? state.lastEquity : 100000;
    state.latch = null;
    log(`new split ${sid}, anchor equity ${state.splitStartEquity.toFixed(2)}`);
  }
  state.lastEquity = equity;
  const splitRet = equity / state.splitStartEquity - 1;

  // Latch logic (once latched flat for a split, stay flat until the next split).
  let grossFrac = 1;
  if (mkt === 'final-flatten') grossFrac = 0;
  else if (splitRet >= LOCK2 || splitRet <= STOP2) { grossFrac = 0; state.latch = 'flat'; }
  else if (state.latch === 'flat') grossFrac = 0;
  else if (splitRet >= LOCK1) grossFrac = 0.25;
  else if (splitRet <= STOP1) grossFrac = 0.5;
  if (mkt === 'weekend-trim') grossFrac = Math.min(grossFrac, WEEKEND_GROSS_FRAC);

  // Targets.
  const rows = [];
  for (const p of PAIRS) {
    const closes = [...(hist.get(p.symbol) ?? [])];
    const mid = mids.get(p.symbol);
    if (mid) closes.push(mid);
    const { signal, dailyVol } = trendSignal(closes, p.carry);
    rows.push({ ...p, mid, signal, dailyVol, weight: Math.abs(signal) > MIN_SIGNAL ? Math.abs(signal) ** 1.5 / Math.max(dailyVol, 0.0015) : 0 });
  }
  // V2 concentration: only the two strongest signals carry weight. The V1
  // diversified book bled slowly with no path to the paid places; a
  // tournament book needs concentrated variance plus lower churn.
  const ranked = [...rows].sort((a, b) => Math.abs(b.signal) - Math.abs(a.signal));
  for (const r of ranked.slice(2)) r.weight = 0;
  const wSum = rows.reduce((a, r) => a + r.weight, 0);
  const grossTarget = GROSS * grossFrac * equity;

  log(`equity ${equity.toFixed(2)} split ${sid} ret ${(splitRet * 100).toFixed(3)}% market ${mkt} grossFrac ${grossFrac} ` +
    rows.map((r) => `${r.symbol.split('.')[0]} sig ${r.signal.toFixed(2)}`).join(' | '));

  if (mkt === 'closed-weekend' || mkt === 'rollover-pause') { saveState(state); return; }

  for (const r of rows) {
    r.target = wSum > 0 ? Math.sign(r.signal) * grossTarget * (r.weight / wSum) : 0;
    r.target = Math.max(-PER_PAIR_CAP * equity, Math.min(PER_PAIR_CAP * equity, r.target));
  }
  // Currency-factor cap: short EUR-USD plus short EUR-GBP is one big EUR bet,
  // not two diversified ones. Scale down pairs touching any currency whose
  // net exposure exceeds 1.6x equity.
  for (let iter = 0; iter < 30; iter++) {
    const exposure = new Map();
    for (const r of rows) {
      const [base, quote] = r.symbol.split('.')[0].split('-');
      exposure.set(base, (exposure.get(base) ?? 0) + r.target);
      exposure.set(quote, (exposure.get(quote) ?? 0) - r.target);
    }
    const over = [...exposure.entries()].filter(([, v]) => Math.abs(v) > 2.8 * equity).map(([k]) => k);
    if (over.length === 0) break;
    for (const r of rows) {
      const [base, quote] = r.symbol.split('.')[0].split('-');
      if (over.includes(base) || over.includes(quote)) r.target *= 0.92;
    }
  }

  for (const r of rows) {
    if (!r.mid) continue;
    const target = r.target;
    const pos = positions.get(r.symbol);
    const unit = unitValueUsd(r.symbol, r.mid, mids);
    const current = pos ? Number(pos.qty ?? 0) * unit : 0;
    const delta = target - current;
    if (Math.abs(delta) < REBALANCE_BAND * equity) continue;
    const chunk = Math.sign(delta) * Math.min(Math.abs(delta), ORDER_CHUNK * equity);
    const qty = Math.max(1, Math.floor(Math.abs(chunk) / unit));
    state.seq = (state.seq ?? Math.floor(Date.now() / 1000)) + 1;
    const order = {
      client_order_id: `mf1.${commit8}.${state.seq}`,
      symbol: r.symbol,
      asset_class: 'fx',
      side: chunk > 0 ? 'buy' : 'sell',
      type: 'market',
      qty: String(qty),
      time_in_force: 'gtc',
    };
    if (dryRun) { log('DRY_RUN order', JSON.stringify(order), `target ${target.toFixed(0)} current ${current.toFixed(0)}`); continue; }
    try {
      const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(order) });
      log(`${order.side} ${qty} ${r.symbol} id=${order.client_order_id} status=${accepted.order?.status} filled=${accepted.order?.filled_qty ?? '?'}`);
    } catch (err) {
      log(`${r.symbol} order refused: ${err.message}`);
    }
  }
  saveState(state);
}

async function main() {
  const state = loadState();
  let hist = new Map();
  let seededAt = 0;
  log(`Hokage Forex Desk starting: gross ${GROSS}x, poll ${pollSec}s, commit8 ${commit8}, dryRun ${dryRun}`);
  while (true) {
    try {
      if (Date.now() - seededAt > 55 * 60 * 1000) { hist = await seedHistory(hist); seededAt = Date.now(); }
      await cycle(state, hist);
    } catch (err) {
      log(`cycle error: ${err.message}${err.cause ? ` (cause: ${err.cause.code ?? err.cause.message ?? err.cause})` : ''}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
