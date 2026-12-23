/* Model v2: perkiraan fee, gerak harga, dan hasil bersih dari riwayat harian asli. Tanpa DOM.
   Koefisien disetel dari 10 pool Meteora x 72 hari (12 Okt - 22 Des 2026) dan diuji di pool yang tidak ikut disetel (uji/uji.js). */
(function (root) {
'use strict';
const E = root.LPE || require('./engine.js');
const { clamp, avg, rng, gauss, hash } = E;
const STEPS = 12;                                   // langkah simulasi per hari (2 jam)
const HS = [1, 3, 7];
const ARMS = [['spot', 1], ['spot', 1.7], ['spot', 2.6], ['curve', 1.7], ['curve', 2.6], ['bidask', 1.5], ['bidask', 2.5], ['bidask', 4]];
/* log volume rata-rata = b0 + b . [v24, rata2 3h, geo 7h, geo 30h];  log varians harian = c0 + c . [q1, q5, q22]; s = simpangan sisa */
const COEF = /*COEF*/{"1":{"vr":1.011,"b":[0.2113,0.4626,0.3157,0.0324,0.1695],"c":[-0.797,0.3502,0.1754,0.3833],"sq":1.02,"sv":0.501,"el":0.635,"sc":0.6},"3":{"vr":0.901,"b":[0.5669,0.3377,0.3271,0.0521,0.2398],"c":[-0.7826,0.2936,0.0675,0.5211],"sq":0.885,"sv":0.457,"el":0.742,"sc":0.6},"7":{"vr":0.866,"b":[0.7994,0.2653,0.2908,0.044,0.3404],"c":[-0.8915,0.1969,0.0032,0.6447],"sq":0.831,"sv":0.451,"el":0.782,"sc":0.6}}/*END*/;

const lg = x => Math.log(Math.max(x, 1e-12));
const vol = c => Math.max(c.volume, 500);
/* varians harian dari high-low (Parkinson) */
const pvar = c => Math.max(Math.pow(Math.log(c.high / c.low), 2) / (4 * Math.LN2), 1.6e-5);
function features(d, now) {                         // d: candle harian yang sudah selesai; now: {vol24, q1} kondisi 24 jam terakhir
  const n = d.length, l = (k, f) => avg(d.slice(Math.max(0, n - k)).map(f));
  const v24 = Math.max(now && now.vol24 > 0 ? now.vol24 : vol(d[n - 1]), 500), q1 = now && now.q1 > 0 ? now.q1 : pvar(d[n - 1]);
  return { v: [lg(v24), lg(l(3, vol)), l(7, c => lg(vol(c))), l(30, c => lg(vol(c)))], q: [lg(q1), lg(l(5, pvar)), lg(l(22, pvar))], v24 };
}
function forecast(d, H, now, coef) {
  const k = (coef || COEF)[H], f = features(d, now), dot = (b, x) => b[0] + x.reduce((s, y, i) => s + y * b[i + 1], 0);
  const vhat = Math.exp(dot(k.b, f.v)), sig = (k.vr || 1) * Math.exp(0.5 * dot(k.c, f.q));
  return { vol: vhat, sig: clamp(sig, 0.003, 1.2), sq: k.sq, sv: k.sv, el: k.el, sc: k.sc, spike: f.v24 / vhat };
}
/* bagian fee: berapa kali fee/TVL pool yang diterima posisi selebar w (log). W = lebar likuiditas efektif pool.
   Diukur dari bin asli kalau RPC jalan; kalau tidak, anggapan hati-hati: LP lain memasang 69 bin. */
const guessW = binStep => clamp(69 * (binStep || 10) / 10000, 0.02, 0.3);
/* biaya swap: masuk (separuh modal untuk dua sisi) dan keluar (token sisa), plus biaya jaringan */
const swapCost = P => clamp((P.feeBase || 0.2) / 100, 0.0004, 0.01) + 0.001;
const entrySwap = (strat, P) => strat === 'bidask' ? (P.s.usdq || P.s.measure === 'base' ? 1 : 0) : (P.s.usdq ? 1 : 0.5);

/* biaya tetap (SOL). Sewa posisi kembali saat ditutup; bin array baru hangus. Angka dari SDK Meteora. */
const TX = 0.0006, BIN_ARRAY = 0.0714, rentOf = nb => 0.0574 + Math.max(0, nb - 70) * 0.00078;
const binsOf = (plan, bs) => Math.max(1, Math.round(Math.log(plan.ph / plan.pl) / Math.log(1 + bs / 10000)));
const allocOf = (label, cap, nb) => Math.floor(Math.max(0, cap - 0.01 - rentOf(nb)) * Math.min(0.6, E.ALLOC[label]) * 100) / 100;

function mkPlan(strat, half) {
  half = strat === 'bidask' ? clamp(Math.round(half), 3, 85) : clamp(Math.round(half), 2, 60);
  return { strat, half, pl: 1 - half / 100, ph: strat === 'bidask' ? 1 : 1 + half / 100 };
}
const plansFor = (sig, H) => {
  const m = new Map(); ARMS.forEach(([st, w]) => { const p = mkPlan(st, sig * Math.sqrt(H) * w * 100); m.set(st + p.half, p); });
  return Array.from(m.values());
};
/* jalur harga + volume bersama untuk semua strategi */
function makePaths(fc, H, N, seed, usd, solSig) {
  const T = H * STEPS, r = rng(seed), lp = new Float64Array(N * T), fv = new Float64Array(N * T), ls = usd ? new Float64Array(N * T) : null;
  for (let n = 0; n < N; n++) {
    const u = 0.5 * fc.sq * fc.sc * gauss(r), sd = fc.sig * Math.exp(u) / Math.sqrt(STEPS), vm = Math.exp(fc.el * u + 0.5 * fc.sv * gauss(r));
    let x = 0, s = 0;
    for (let t = 0; t < T; t++) {
      const z = gauss(r) * (r() < 0.08 ? 2.2 : 0.9);
      x += -0.5 * sd * sd + sd * z; lp[n * T + t] = x; fv[n * T + t] = vm * (0.5 + 0.63 * Math.abs(z));
      if (usd) { const q = solSig / Math.sqrt(STEPS); s += -0.5 * q * q + q * (0.5 * z + 0.866 * gauss(r)); ls[n * T + t] = s; }
    }
  }
  return { T, N, lp, fv, ls };
}
function simPlan(P, plan, fc, H, W, paths, rug, fix) {
  const { T, N, lp, fv, ls } = paths, V = E.makeVal(plan.pl, plan.ph, plan.strat), base = P.s.measure === 'base', usd = !!P.s.usdq;
  const k = W / Math.log(plan.ph / plan.pl), y = fc.vol * (P.feeEff / 100) / P.s.tvl / STEPS * k, c = swapCost(P), c0 = entrySwap(plan.strat, P) * c;
  const r = rng(77), out = new Float64Array(N); let feeS = 0;
  for (let n = 0; n < N; n++) {
    let fee = 0; for (let t = 0; t < T; t++) fee += y * fv[n * T + t] * V.multLn(lp[n * T + t]);
    const e = n * T + T - 1, p = Math.exp(lp[e]);
    let x = E.valueAt(V, p, base) - 1 + fee - c0 - exitSwap(V, p, base, usd) * c - (fix || 0);
    if (usd) x = (1 + x) / Math.exp(ls[e]) - 1;
    if (r() < rug) x = Math.min(x, -0.9);
    out[n] = x; feeS += fee;
  }
  const s = Array.from(out).sort((a, b) => a - b), q = f => s[Math.floor(f * (N - 1))];
  return { mean: avg(s), p10: q(0.1), p50: q(0.5), p90: q(0.9), es5: avg(s.slice(0, Math.max(1, N * 0.05 | 0))), pWin: s.filter(v => v > 0).length / N, fee: feeS / N, k };
}
/* bagian posisi yang harus ditukar balik ke SOL saat keluar */
function exitSwap(V, p, base, usd) {
  if (usd) return 1;
  const tok = p * V.tokAt(Math.log(p)) / V.val(p); return base ? 1 - tok : tok;
}
/* evaluasi satu pool untuk satu horizon. P.daily = candle harian selesai, P.now = {vol24,q1}, P.W = lebar likuiditas terukur */
function evaluate(P, H, o) {
  o = o || {};
  if (!P.daily || P.daily.length < 14) return null;
  const fc = forecast(P.daily, H, P.now, o.coef), W = P.W || guessW(P.s.binStep), N = o.N || 800;
  const a = E.assess(Object.assign({}, P.s, { sigma: fc.sig * 100 })), rug7 = o.rug != null ? o.rug : a.rugRule, rug = 1 - Math.pow(1 - rug7, H / 7), lb = E.labelOf(rug7, a.hard);
  const label = lb === 'rendah' && !P.s.established ? 'sedang' : lb;      // token yang belum mapan tidak pernah dianggap risiko rendah
  const paths = makePaths(fc, H, N, hash(P.addr) + H, P.s.usdq, P.solSig || 0.045), arms = [];
  plansFor(fc.sig, H).forEach(plan => {
    const nb = binsOf(plan, P.s.binStep), rent = rentOf(nb), alloc = o.cap ? allocOf(label === 'hindari' ? 'tinggi' : label, o.cap, nb) : 0;
    if (o.cap && (rent > 0.3 * o.cap || alloc < 0.02)) return;            // sewa bin memakan modal kecil
    const sim = simPlan(P, plan, fc, H, W, paths, rug, o.cap ? TX / alloc : 0);
    arms.push({ plan, sim, nb, rent, alloc, score: sim.mean + 0.2 * Math.min(0, sim.es5) });
  });
  arms.sort((x, y) => y.score - x.score);
  return { H, a, rug, fc, W, wReal: !!P.W, arms, best: arms[0] || null, label };
}
/* hasil sebenarnya sebuah rencana pada candle nyata (harian atau lebih rapat) */
function realize(P, plan, win, p0, W, solR, feeOnly) {
  const V = E.makeVal(plan.pl, plan.ph, plan.strat), base = P.s.measure === 'base', usd = !!P.s.usdq, k = W / Math.log(plan.ph / plan.pl), c = swapCost(P);
  let fee = 0; for (const x of win) fee += x.volume * (P.feeEff / 100) / P.s.tvl * k * V.mavg(Math.log(x.low / p0), Math.log(x.high / p0));
  if (feeOnly) return fee;
  const p = win[win.length - 1].close / p0, x = E.valueAt(V, p, base) - 1 + fee - entrySwap(plan.strat, P) * c - exitSwap(V, p, base, usd) * c;
  return usd && solR ? (1 + x) / solR - 1 : x;
}
/* ulangi rencana yang sama di setiap hari pada riwayat pool ini */
function replay(P, plan, H, solDaily) {
  const d = P.daily, W = P.W || guessW(P.s.binStep), sol = new Map((solDaily || []).map(c => [c.t, c.close])), out = [];
  for (let i = 1; i + H <= d.length; i++) {
    let solR = null; if (P.s.usdq) { const a = sol.get(d[i - 1].t), b = sol.get(d[i + H - 1].t); if (!a || !b) continue; solR = b / a; }
    out.push(realize(P, plan, d.slice(i, i + H), d[i - 1].close, W, solR));
  }
  const s = out.slice().sort((a, b) => a - b), n = s.length;
  return n < 10 ? null : { n, win: s.filter(v => v > 0).length / n, mean: avg(s), p10: s[Math.floor(0.1 * (n - 1))], worst: s[0] };
}
const api = { TX, BIN_ARRAY, HS, COEF, features, forecast, guessW, swapCost, mkPlan, plansFor, makePaths, simPlan, evaluate, realize, replay, pvar, vol };
root.LPM = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
