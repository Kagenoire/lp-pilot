/* Pemandu LP: akses data. Meteora (daftar pool, candle, portofolio) dan Solana RPC (mint authority, holder, saldo).
   Semua panggilan hanya membaca. Tidak ada private key. */
(function (root) {
'use strict';

const BASE = 'https://dlmm.datapi.meteora.ag';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const QUOTES = {}; QUOTES[SOL] = 'SOL'; QUOTES[USDC] = 'USDC'; QUOTES[USDT] = 'USDT';
const STABLE = {}; STABLE[USDC] = 1; STABLE[USDT] = 1;

let proxyOK = null; // null belum tahu, true proxy berhasil, false langsung berhasil
const num = v => { const x = typeof v === 'number' ? v : parseFloat(v); return isFinite(x) ? x : 0; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, timeout) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), timeout || 20000) : null;
  try {
    const r = await fetch(url, { headers: { accept: 'application/json' }, signal: ctl ? ctl.signal : undefined });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { if (t) clearTimeout(t); }
}
/* mode: 'auto' | 'direct' | 'proxy' */
async function meteora(path, mode) {
  const url = BASE + path;
  const viaProxy = () => getJSON('proxy.php?u=' + encodeURIComponent(url));
  if (mode === 'proxy' || proxyOK === true) return viaProxy();
  try {
    const j = await getJSON(url);
    proxyOK = false;
    return j;
  } catch (e) {
    if (mode === 'direct') throw e;
    if (e.status && e.status >= 400 && e.status < 500 && e.status !== 429) throw e; // salah permintaan, proxy tidak membantu
    try { const j = await viaProxy(); proxyOK = true; return j; }
    catch (e2) { throw new Error('Tidak bisa menghubungi Meteora (' + (e.message || 'jaringan') + '). Proxy server: ' + (e2.message || 'tidak tersedia')); }
  }
}
async function rpc(url, method, params) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!r.ok) throw new Error('RPC HTTP ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error('RPC: ' + (j.error.message || 'galat'));
  return j.result;
}

/* RPC pilihanmu dulu, lalu cadangan publik. Yang terakhir berhasil dipakai terus. */
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
let goodRpc = null;
async function rpcAny(url, method, params) {
  const list = Array.from(new Set([goodRpc && goodRpc.user === url ? goodRpc.url : url, url].concat(RPCS))); let err = null;
  for (const u of list) { try { const r = await rpc(u, method, params); goodRpc = { user: url, url: u }; return r; } catch (e) { err = e; } }
  throw err;
}

/* ---------- normalisasi pool ---------- */
function normPool(raw, now) {
  now = now || Date.now();
  if (!raw || !raw.token_x || !raw.token_y || !raw.pool_config) return null;
  const x = raw.token_x, y = raw.token_y;
  const tvl = num(raw.tvl), vol24 = num(raw.volume && raw.volume['24h']), fees24 = num(raw.fees && raw.fees['24h']);
  if (!(tvl > 0)) return null;
  const qx = !!QUOTES[x.address], qy = !!QUOTES[y.address];
  if (STABLE[x.address] && STABLE[y.address]) return null;               // stabil-stabil tidak dicakup model
  const solStable = (x.address === SOL && !!STABLE[y.address]) || (y.address === SOL && !!STABLE[x.address]);
  let side;
  if (solStable) side = x.address === SOL ? 'x' : 'y';                       // SOL melawan stablecoin: SOL adalah asetnya
  else if (qy && !qx) side = 'x'; else if (qx && !qy) side = 'y'; else side = num(x.market_cap) <= num(y.market_cap) ? 'x' : 'y';
  const tgt = side === 'x' ? x : y, oth = side === 'x' ? y : x;
  const established = !!tgt.is_verified && num(tgt.market_cap) >= 5e7 && num(tgt.holders) >= 20000;
  const inv = side === 'y';                                                  // harga API = y per x; dibalik supaya selalu harga aset utama
  const feeBase = num(raw.pool_config.base_fee_pct);
  const feeEff = vol24 > 0 && fees24 > 0 ? fees24 / vol24 * 100 : feeBase;
  const ageDays = raw.created_at ? Math.max(0.05, (now - num(raw.created_at)) / 864e5) : 30;
  // SOL sebagai aset utama melawan stablecoin: ukur dalam SOL
  const measure = solStable ? 'base' : 'quote';
  // pasangannya dolar (USDC/USDT) padahal modalmu SOL: hasil harus dikonversi ke SOL
  const usdq = !solStable && !!STABLE[oth.address];
  const s = {
    addr: raw.address, tvl, vol: vol24, fee: feeEff, y0: fees24 / tvl, binStep: num(raw.pool_config.bin_step) || 10,
    sigma: 12, age: ageDays, top10: null, mint: null, freeze: tgt.freeze_authority_disabled === true ? true : tgt.freeze_authority_disabled === false ? false : null,
    established, measure, usdq, solSigma: 0
  };
  return {
    addr: raw.address, name: String(raw.name || (x.symbol + '-' + y.symbol)), s, feeEff, feeBase,
    tgt: { mint: tgt.address, symbol: tgt.symbol, holders: num(tgt.holders), mcap: num(tgt.market_cap), supply: num(tgt.total_supply), verified: !!tgt.is_verified },
    oth: { mint: oth.address, symbol: oth.symbol },
    reserves: [raw.reserve_x, raw.reserve_y].filter(Boolean),
    price: inv ? 1 / num(raw.current_price) : num(raw.current_price), inv, quoteOk: qx || qy,
    chain: { bs: num(raw.pool_config.bin_step) || 10, price: num(raw.current_price), dx: num(x.decimals), dy: num(y.decimals), yUsd: STABLE[y.address] ? 1 : num(y.price) },
    launchpad: raw.launchpad || null, blacklisted: !!raw.is_blacklisted,
    fees24, vol24, feeTvl24: fees24 / tvl, tags: Array.isArray(raw.tags) ? raw.tags : []
  };
}
const q = o => Object.keys(o).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(o[k])).join('&');

async function fetchPools(opts, mode) {
  opts = opts || {};
  const minTvl = opts.minTvl || 100000;
  const lists = [
    { page: 1, page_size: 100, sort_by: 'fee_tvl_ratio_24h:desc', filter_by: 'tvl>=' + minTvl + '&&volume_24h>=50000&&is_blacklisted=false' },
    { page: 1, page_size: 60, sort_by: 'volume_24h:desc', filter_by: 'tvl>=' + Math.max(minTvl, 500000) + '&&is_blacklisted=false' }
  ];
  const out = new Map(); let lastErr = null;
  for (const p of lists) {
    let j;
    try { j = await meteora('/pools?' + q(p), mode); }
    catch (e) {
      lastErr = e;
      try { const p2 = Object.assign({}, p); delete p2.filter_by; j = await meteora('/pools?' + q(p2), mode); } catch (e2) { lastErr = e2; continue; }
    }
    (j.data || []).forEach(r => {
      const P = normPool(r);
      if (P && !P.blacklisted && P.s.tvl >= minTvl && P.vol24 >= 50000 && !out.has(P.addr)) out.set(P.addr, P);
    });
  }
  if (!out.size && lastErr) throw lastErr;
  return Array.from(out.values());
}
/* buang stablecoin dan token besar yang bukan memecoin */
function isMemeLike(P) {
  const sym = String(P.tgt.symbol || '');
  if (/^(usd|pyusd|fdusd|tusd|susd|eur|dai|ust)/i.test(sym) || /usd[a-z]?$/i.test(sym)) return false;
  if (P.tgt.mcap >= 2e8) return false;
  return true;
}
/* pool baru yang berpotensi memecoin: TVL kecil sampai menengah, umur di bawah 45 hari, token belum mapan */
async function fetchMemePools(opts, mode) {
  opts = opts || {};
  const minTvl = opts.minTvl || 20000, minVol = opts.minVol || 100000;
  const fb = 'tvl>=' + minTvl + '&&volume_24h>=' + minVol + '&&is_blacklisted=false';
  const lists = [
    { page: 1, page_size: 100, sort_by: 'volume_24h:desc', filter_by: fb },
    { page: 1, page_size: 100, sort_by: 'fee_tvl_ratio_24h:desc', filter_by: fb }
  ];
  const out = new Map(); let lastErr = null;
  for (const p of lists) {
    let j;
    try { j = await meteora('/pools?' + q(p), mode); }
    catch (e) {
      lastErr = e;
      try { const p2 = Object.assign({}, p); delete p2.filter_by; j = await meteora('/pools?' + q(p2), mode); } catch (e2) { lastErr = e2; continue; }
    }
    (j.data || []).forEach(r => {
      const P = normPool(r);
      if (P && !P.blacklisted && !P.s.established && P.s.age <= 45 && P.s.tvl >= minTvl && P.vol24 >= minVol && !out.has(P.addr) && isMemeLike(P)) out.set(P.addr, P);
    });
  }
  if (!out.size && lastErr) throw lastErr;
  return Array.from(out.values());
}
async function fetchPool(addr, mode) { return normPool(await meteora('/pools/' + encodeURIComponent(addr), mode)); }
/* API Meteora menolak permintaan panjang (73 candle OK, 101 ditolak), jadi diambil per 72 candle lalu disambung. */
async function candles(P, tf, start, end, mode) {
  const sec = { '1h': 3600, '24h': 86400 }[tf], CH = 72 * sec, spans = [];
  for (let e = end; e > start; e -= CH) spans.push([Math.max(start, e - CH + 1), e]);
  const parts = await Promise.all(spans.map(sp => meteora('/pools/' + encodeURIComponent(P.addr) + '/ohlcv?' + q({ timeframe: tf, start_time: sp[0], end_time: sp[1] }), mode)));
  const seen = new Map();
  parts.forEach(j => ((j && j.data) || []).forEach(c => {
    const t = num(c.timestamp), o = num(c.open), h = num(c.high), l = num(c.low), z = num(c.close);
    if (t > 0 && o > 0 && h > 0 && l > 0 && z > 0) seen.set(t, P.inv ? { t, open: 1 / o, high: 1 / l, low: 1 / h, close: 1 / z, volume: num(c.volume) } : { t, open: o, high: h, low: l, close: z, volume: num(c.volume) });
  }));
  return Array.from(seen.values()).sort((a, b) => a.t - b.t);
}
const fetchCandles = (P, hours, mode) => { const e = Math.floor(Date.now() / 1000); return candles(P, '1h', e - hours * 3600, e, mode); };
/* 72 hari candle harian: yang sudah selesai (daily) dan keadaan 24 jam terakhir (now) */
async function loadDaily(P, mode) {
  const e = Math.floor(Date.now() / 1000), all = await candles(P, '24h', e - 71 * 86400, e, mode), last = all[all.length - 1];
  const part = last && last.t + 86400 > e ? all.pop() : null, el = part ? (e - part.t) / 86400 : 0;
  P.daily = all;
  if (all.length) P.now = { vol24: P.vol24, q1: part ? root.LPM.pvar(part) + root.LPM.pvar(all[all.length - 1]) * (1 - el) : 0 };
  return P;
}

/* ---------- keamanan token via RPC ---------- */
async function checkToken(P, rpcUrl) {
  const out = { mint: null, top10: null, errors: [] };
  try {
    const r = await rpcAny(rpcUrl, 'getAccountInfo', [P.tgt.mint, { encoding: 'jsonParsed' }]);
    const info = r && r.value && r.value.data && r.value.data.parsed && r.value.data.parsed.info;
    if (info) { out.mint = info.mintAuthority == null; out.freeze = info.freezeAuthority == null; }
  } catch (e) { out.errors.push(e.message); }
  try {
    const r = await rpcAny(rpcUrl, 'getTokenLargestAccounts', [P.tgt.mint]);
    const list = (r && r.value) || [];
    const skip = new Set(P.reserves);
    const rest = list.filter(a => !skip.has(a.address)).slice(0, 10);
    const sum = rest.reduce((t, a) => t + num(a.uiAmount != null ? a.uiAmount : a.uiAmountString), 0);
    if (P.tgt.supply > 0 && rest.length) out.top10 = Math.min(100, sum / P.tgt.supply * 100);
  } catch (e) { out.errors.push(e.message); }
  return out;
}
async function solBalance(addr, rpcUrl) {
  const r = await rpcAny(rpcUrl, 'getBalance', [addr]);
  return num(r && r.value) / 1e9;
}

/* ---------- portofolio wallet (baca saja) ---------- */
async function openPositions(wallet, mode) {
  const j = await meteora('/portfolio/open?' + q({ user: wallet, page: 1, page_size: 50 }), mode);
  return {
    solPrice: num(j.solPrice),
    pools: (j.pools || []).map(p => ({
      addr: p.poolAddress, name: (p.tokenX || '?') + '-' + (p.tokenY || '?'), deposit: num(p.totalDeposit), pnl: num(p.pnl), pnlPct: num(p.pnlPctChange),
      unclaimed: num(p.unclaimedFees), feeTvl24: num(p.feePerTvl24h), count: num(p.openPositionCount), outOfRange: num(p.positionsOutOfRange)
    }))
  };
}
async function closedPositions(wallet, days, mode) {
  const j = await meteora('/portfolio?' + q({ user: wallet, page: 1, page_size: 50, days_back: days || 90 }), mode);
  return (j.pools || []).map(p => {
    let ts = num(p.lastClosedAt); if (ts > 0 && ts < 1e12) ts *= 1000;
    return {
      addr: p.poolAddress, name: (p.tokenX || '?') + '-' + (p.tokenY || '?'), closedAt: ts, deposit: num(p.totalDeposit), withdrawal: num(p.totalWithdrawal), fee: num(p.totalFee),
      pnlUsd: num(p.pnlUsd), pnlPct: num(p.pnlPctChange), pnlSolPct: num(p.pnlSolPctChange)
    };
  });
}
/* hasil per posisi yang sudah ditutup sejak waktu tertentu (ms), untuk laporan bulanan */
async function closedSince(wallet, from, mode) {
  const ms = t => { t = num(t); return t > 0 && t < 1e12 ? t * 1000 : t; }, days = Math.min(365, Math.ceil((Date.now() - from) / 864e5) + 1), pools = [], out = [];
  for (let page = 1, more = true; more && page <= 10; page++) { const j = await meteora('/portfolio?' + q({ user: wallet, page, page_size: 50, days_back: days }), mode); pools.push(...(j.pools || [])); more = !!j.hasNext; }
  for (const p of pools) for (let page = 1, more = true; more && page <= 10; page++) {
    const j = await meteora('/positions/' + encodeURIComponent(p.poolAddress) + '/pnl?' + q({ user: wallet, status: 'closed', page, page_size: 100 }), mode);
    (j.positions || []).forEach(x => { const t = ms(x.closedAt); if (t >= from) out.push({ t, usd: num(x.pnlUsd), dep: num(x.allTimeDeposits && x.allTimeDeposits.total && x.allTimeDeposits.total.usd) }); });
    more = !!j.hasNext;
  }
  return out;
}
const validAddr = a => typeof a === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a.trim());

root.LPAPI = { isMemeLike, BASE, SOL, QUOTES, normPool, fetchPools, fetchMemePools, fetchPool, fetchCandles, candles, loadDaily, rpcAny, checkToken, solBalance, openPositions, closedPositions, closedSince, validAddr, meteora, rpc, sleep };
if (typeof module !== 'undefined' && module.exports) module.exports = root.LPAPI;
})(typeof window !== 'undefined' ? window : globalThis);
