/* Pemandu LP: mesin hitung. Tanpa DOM, bisa diuji di Node.
   Isi: matematika posisi (CLMM), penilaian risiko, simulasi, playground, uji mundur data nyata, pembelajaran. */
(function (root) {
'use strict';

/* ---------- util ---------- */
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const sigm = z => 1 / (1 + Math.exp(-z));
const logit = p => Math.log(p / (1 - p));
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const nf = (x, d = 0) => Number(x).toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtUSD = v => v >= 1e9 ? '$' + nf(v / 1e9, 1) + ' M' : v >= 1e6 ? '$' + nf(v / 1e6, 1) + ' jt' : v >= 1e3 ? '$' + nf(v / 1e3, 0) + ' rb' : '$' + nf(v, 0);
const fmtPct = (x, d = 0, sign = false) => (sign && x > 0 ? '+' : '') + nf(x, d) + '%';
const pct = (x, d = 1) => fmtPct(x * 100, d, true);
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r) { let u = 0; while (u === 0) u = r(); const v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function hash(str) { let h = 2166136261 >>> 0; str = String(str); for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

/* ---------- konstanta ---------- */
const LABEL = { rendah: 'Rendah', sedang: 'Sedang', tinggi: 'Tinggi', hindari: 'Hindari' };
const ALLOC = { rendah: 1, sedang: 0.55, tinggi: 0.15, hindari: 0 };
const APP = {
  hati: { name: 'Hati-hati', lam: 0.35, allocMul: 0.8 },
  seimbang: { name: 'Seimbang', lam: 0.2, allocMul: 1 },
  berani: { name: 'Berani', lam: 0.1, allocMul: 1.25 }
};
const STRATS = {
  curve: { name: 'Curve', desc: 'Likuiditas menumpuk di sekitar harga sekarang. Fee paling besar saat harga tenang, tapi cepat keluar rentang kalau harga lari.' },
  spot: { name: 'Spot', desc: 'Likuiditas rata di seluruh rentang. Paling mudah dipahami dan paling toleran untuk pemula.' },
  bidask: { name: 'Bid-Ask', desc: 'Hanya sisi aset pasangan (SOL atau USDC), dipasang di bawah harga. Kamu membeli token pelan-pelan saat harga turun. Paling berisiko di token baru.' }
};
const WSRC = { bt: 0.25, real: 1 };      // bobot belajar per sumber
const FEAT_NAMES = ['TVL kecil', 'Token muda', 'Holder terpusat', 'Mint aktif atau belum dicek', 'Freeze aktif', 'Harga liar', 'Volume ramai dibanding TVL', 'Token mapan'];

/* ---------- matematika posisi: bin bertipe jumlah-tetap seperti DLMM ---------- */
const MV = 3;                 // versi model. Kalau berubah, pengalaman lama direset karena angkanya tidak sebanding.
const NB = 40;                // jumlah bin hitung (bukan jumlah bin asli di Meteora)
const SOL_SIGMA = 4.5;        // gerak harian SOL terhadap dolar (persen), dipakai kalau data SOL tidak tersedia
const SOL_RHO = 0.5;          // keterkaitan token alt dengan SOL
/* bobot modal per bin (naik harga). Jumlah = 1. */
function shapeW(strat, nb) {
  const w = new Array(nb);
  let t = 0;
  for (let i = 0; i < nb; i++) {
    if (strat === 'curve') { const u = (i + 0.5) / nb * 2 - 1; w[i] = 0.06 + (1 - Math.abs(u)); }
    else if (strat === 'bidask') { const d = (nb - i - 0.5) / nb; w[i] = 0.25 + d; }   // satu sisi di bawah harga: makin jauh makin tebal
    else w[i] = 1;
    t += w[i];
  }
  return w.map(x => x / t);
}
/* Posisi dimodelkan bin demi bin. Bin di atas harga awal berisi token, di bawah berisi aset pasangan.
   Nilai saat harga P (modal awal = 1): semua bin yang sudah dilewati naik berisi aset pasangan, sisanya berisi token. */
function makeVal(pl, ph, strat) {
  const nb = NB, lpl = Math.log(pl), D = (Math.log(ph) - lpl) / nb;
  const w = shapeW(strat || 'spot', nb);
  const pc = new Array(nb), c = new Array(nb), cum = new Array(nb + 1), tail = new Array(nb + 1);
  let xh = 0, yh = 0;
  for (let i = 0; i < nb; i++) {
    pc[i] = Math.exp(lpl + (i + 0.5) * D);
    c[i] = pc[i] > 1 ? w[i] * pc[i] : w[i];
    if (pc[i] > 1) xh += w[i]; else yh += w[i];            // xh: jumlah token (satuan harga 1), yh: aset pasangan
  }
  cum[0] = 0; for (let i = 0; i < nb; i++) cum[i + 1] = cum[i] + c[i];
  tail[nb] = 0; for (let i = nb - 1; i >= 0; i--) tail[i] = tail[i + 1] + c[i] / pc[i];
  const idxOf = lp => clamp(Math.floor((lp - lpl) / D - 0.5) + 1, 0, nb);
  const val = P => { const k = idxOf(Math.log(P)); return cum[k] + P * tail[k]; };
  const hodl = P => xh * P + yh;
  const binOf = lp => Math.floor((lp - lpl) / D);
  const multLn = lp => { const i = binOf(lp); return i < 0 || i >= nb ? 0 : w[i] * nb; };
  /* rata-rata kepadatan likuiditas di sepanjang pergerakan harga dari log-harga a ke b (0 di luar rentang) */
  const mavg = (a, b) => {
    if (a > b) { const t = a; a = b; b = t; }
    if (b - a < 1e-9) return multLn((a + b) / 2);
    const lo = Math.max(a, lpl), hi = Math.min(b, lpl + nb * D);
    if (hi <= lo) return 0;
    const i0 = clamp(Math.floor((lo - lpl) / D), 0, nb - 1), i1 = clamp(Math.floor((hi - lpl) / D - 1e-12), 0, nb - 1);
    let s = 0;
    for (let i = i0; i <= i1; i++) s += w[i] * nb * (Math.min(hi, lpl + (i + 1) * D) - Math.max(lo, lpl + i * D));
    return s / (b - a);
  };
  const tokAt = lp => tail[idxOf(lp)];                     // jumlah token yang tersisa di posisi saat log-harga lp
  return { val, hodl, multLn, mavg, tokAt, w, nb };
}
// nilai posisi relatif terhadap modal, diukur dalam aset pasangan (quote) atau aset utama (base)
const valueAt = (V, p, base) => base ? V.val(p) / p : V.val(p);
const hodlAt = (V, p, base) => base ? V.hodl(p) / p : V.hodl(p);

/* ---------- penilaian risiko berbasis aturan ---------- */
function assess(s) {
  const established = s.established != null ? s.established : (s.age >= 365 && s.tvl >= 1e6);
  const rows = []; let total = 0; const unknown = [];
  const add = (name, value, pts, note) => { rows.push({ name, value, pts, note, level: pts >= 15 ? 'bad' : pts >= 5 ? 'warn' : 'ok' }); total += pts; };
  let pts, note;
  if (s.tvl < 5e4) { pts = 25; note = 'Sangat tipis. Satu transaksi besar bisa menggeser harga.'; }
  else if (s.tvl < 2e5) { pts = 15; note = 'Tipis. Harga mudah bergerak.'; }
  else if (s.tvl < 1e6) { pts = 8; note = 'Cukup, tapi masih bisa tergeser transaksi besar.'; }
  else { pts = 0; note = 'Dalam. Fee lebih stabil.'; }
  add('TVL pool', fmtUSD(s.tvl), pts, note);
  const turn = s.vol / s.tvl;
  if (turn < 0.3) { pts = 10; note = 'Volume sepi dibanding TVL, fee kecil.'; }
  else if (turn > 30) { pts = 5; note = 'Terlalu ramai dibanding TVL, biasanya hype sesaat.'; }
  else { pts = 0; note = 'Volume cukup untuk menghasilkan fee.'; }
  add('Volume dibanding TVL', nf(turn, 1) + 'x per hari', pts, note);
  if (s.age < 1) { pts = 25; note = 'Baru lahir hari ini. Banyak rug terjadi di fase ini.'; }
  else if (s.age < 3) { pts = 18; note = 'Sangat baru.'; }
  else if (s.age < 14) { pts = 10; note = 'Masih baru.'; }
  else if (s.age < 60) { pts = 4; note = 'Cukup baru.'; }
  else { pts = 0; note = 'Sudah teruji waktu.'; }
  add('Umur pool', nf(s.age, s.age < 10 ? 1 : 0) + ' hari', pts, note);
  if (established) { pts = 0; note = 'Token mapan, tidak dihitung.'; add('10 holder terbesar', s.top10 == null ? '-' : nf(s.top10, 0) + '%', pts, note); }
  else if (s.top10 == null) { pts = 6; note = 'Belum diperiksa. Dianggap agak berisiko.'; unknown.push('top10'); add('10 holder terbesar', 'belum dicek', pts, note); }
  else {
    if (s.top10 > 60) { pts = 20; note = 'Segelintir dompet memegang mayoritas dan bisa dump.'; }
    else if (s.top10 > 40) { pts = 10; note = 'Terlalu terkonsentrasi.'; }
    else if (s.top10 > 25) { pts = 4; note = 'Agak terkonsentrasi.'; }
    else { pts = 0; note = 'Tersebar dengan baik.'; }
    add('10 holder terbesar', nf(s.top10, 0) + '%', pts, note);
  }
  if (s.mint === true) { pts = 0; note = 'Dev tidak bisa mencetak token baru.'; add('Mint authority', 'Dicabut', pts, note); }
  else if (established) { pts = 0; note = 'Wajar untuk token mapan.'; add('Mint authority', s.mint === false ? 'Aktif' : '-', pts, note); }
  else if (s.mint == null) { pts = 12; note = 'Belum diperiksa. Anggap berisiko sampai terbukti dicabut.'; unknown.push('mint'); add('Mint authority', 'belum dicek', pts, note); }
  else { pts = 25; note = 'Dev masih bisa mencetak token baru. Tanda rug yang klasik.'; add('Mint authority', 'Aktif', pts, note); }
  if (s.freeze === true) { pts = 0; note = 'Token di dompetmu tidak bisa dibekukan.'; add('Freeze authority', 'Dicabut', pts, note); }
  else if (established) { pts = 0; note = 'Stablecoin besar memang punya ini. Wajar.'; add('Freeze authority', s.freeze === false ? 'Aktif' : '-', pts, note); }
  else if (s.freeze == null) { pts = 8; note = 'Belum diperiksa.'; unknown.push('freeze'); add('Freeze authority', 'belum dicek', pts, note); }
  else { pts = 15; note = 'Dev bisa membekukan token di dompetmu.'; add('Freeze authority', 'Aktif', pts, note); }
  if (s.sigma > 30) { pts = 20; note = 'Harga bisa berayun sangat besar dalam sehari.'; }
  else if (s.sigma > 15) { pts = 12; note = 'Sangat liar.'; }
  else if (s.sigma > 6) { pts = 6; note = 'Cukup liar.'; }
  else { pts = 0; note = 'Relatif tenang.'; }
  add('Gerak harga harian', nf(s.sigma, 1) + '%', pts, note);
  total = Math.min(100, total);
  const hard = !established && (s.mint === false || s.freeze === false);
  const rugRule = clamp(Math.max(0.003 + 0.000031 * total * total, hard ? 0.35 : 0), 0.003, 0.6);
  return { rows, total, hard, established, rugRule, unknown };
}
function poolStats(s) {
  const y0 = s.y0 != null ? s.y0 : (s.tvl > 0 ? s.vol * s.fee / 100 / s.tvl : 0);
  return { y0: clamp(y0, 0, 5), turn: s.vol / s.tvl };
}
const labelOf = (p, hard) => (hard || p > 0.12) ? 'hindari' : p > 0.04 ? 'tinggi' : p > 0.01 ? 'sedang' : 'rendah';
const bucketOf = (label, sigma) => label + '|' + (sigma <= 5 ? 'L' : sigma <= 15 ? 'M' : 'H');

/* ---------- pembelajaran ---------- */
function newLearner() { return { mv: MV, w: new Array(FEAT_NAMES.length).fill(0), b: 0, arms: {}, counts: { sim: 0, bt: 0, real: 0, prac: 0, meme: 0 }, hist: [] }; }
function fixLearner(L) {
  if (!L || typeof L !== 'object') return newLearner();
  if (L.mv !== MV) return newLearner();          // model berubah, angka lama tidak sebanding
  const n = newLearner();
  L.w = Array.isArray(L.w) ? n.w.map((_, i) => (isFinite(L.w[i]) ? L.w[i] : 0)) : n.w;
  L.b = isFinite(L.b) ? L.b : 0;
  L.arms = L.arms && typeof L.arms === 'object' ? L.arms : {};
  L.counts = Object.assign({ sim: 0, bt: 0, real: 0, prac: 0, meme: 0 }, L.counts || {});
  L.hist = Array.isArray(L.hist) ? L.hist : [];
  return L;
}
function featVec(s, established) {
  const turn = s.vol / s.tvl;
  return [
    clamp((5.5 - Math.log10(Math.max(s.tvl, 1000))) / 1.5, -1.5, 1.5),
    clamp((1.5 - Math.log10(Math.max(s.age, 0) + 1)) / 1.2, -1.5, 1.5),
    clamp(((s.top10 == null ? 35 : s.top10) - 35) / 35, -1, 1.5),
    s.mint === false ? 1 : s.mint == null ? 0.4 : 0,
    s.freeze === false ? 1 : s.freeze == null ? 0.3 : 0,
    clamp((s.sigma - 10) / 20, -0.5, 2),
    clamp(Math.log10(turn + 0.01) / 2, -1, 1),
    established ? -1 : 0
  ];
}
function pSevere(s, a, L) {
  const x = featVec(s, a.established);
  let z = logit(clamp(a.rugRule, 0.001, 0.9)) + L.b;
  for (let i = 0; i < x.length; i++) z += L.w[i] * x[i];
  return { p: clamp(sigm(z), 0.001, 0.95), x };
}
function learnRisk(L, x, y, w, priorLogit) {
  const lr = 0.08, l2 = 0.02;
  let z = L.b + (priorLogit || 0); for (let i = 0; i < x.length; i++) z += L.w[i] * x[i];
  const p = sigm(z);
  const g = p - y;
  for (let i = 0; i < x.length; i++) L.w[i] = clamp(L.w[i] - lr * w * (g * x[i] + l2 * L.w[i]), -1.5, 1.5);
  L.b = clamp(L.b - lr * w * g, -1, 1);
}
const adjOf = (L, bucket, key) => { const a = L.arms[bucket + '|' + key]; return a ? a.sum / (a.n + 5) : 0; };
function learnArm(L, bucket, key, pred, real, w) {
  const k = bucket + '|' + key;
  const a = L.arms[k] || (L.arms[k] = { n: 0, sum: 0 });
  a.n += w; a.sum += w * clamp(real - pred, -0.5, 0.5);
}
function pushHist(L, h) { L.hist.push(h); if (L.hist.length > 600) L.hist.splice(0, L.hist.length - 600); }
/* ---------- rencana posisi ---------- */
function planFor(s, label, strat, wm, cap, app, halfOv) {
  const sig = s.sigma;
  const defHalf = strat === 'bidask' ? clamp(Math.round(sig * Math.sqrt(7) * 2), 12, 60) : clamp(Math.round(sig * Math.sqrt(7) * 1.5), 6, 40);
  let half = halfOv != null ? Math.round(halfOv) : Math.round(defHalf * wm), pl, ph;
  if (strat === 'bidask') { half = clamp(half, 3, 90); pl = 1 - half / 100; ph = 1; }
  else { half = clamp(half, 2, 60); pl = 1 - half / 100; ph = 1 + half / 100; }
  const reserve0 = Math.min(0.1, cap * 0.2);
  const mul = (APP[app] || APP.seimbang).allocMul;
  const alloc = Math.floor(Math.max(0, cap - reserve0) * Math.min(1, ALLOC[label] * mul) * 100) / 100;
  const nBins = Math.log(ph / pl) / Math.log(1 + (s.binStep || 10) / 10000);
  return { strat, wm, key: strat + ':' + wm, half, pl, ph, alloc, reserve: cap - alloc, nBins: Math.round(nBins), positions: Math.max(1, Math.ceil(nBins / 70)) };
}
/* W = lebar likuiditas pool yang terukur dari bin asli; tanpa itu dipakai tebakan 30% */
const concK = (pn, W) => W ? W / Math.log(pn.ph / pn.pl) : clamp(30 / ((pn.ph - pn.pl) * 100), 0.6, 3);

/* ---------- uji mundur dengan data nyata (candle 1 jam) ---------- */
function sigmaFromCandles(c) {
  if (!c || c.length < 12) return null;
  const r = [];
  for (let i = 1; i < c.length; i++) { if (c[i].close > 0 && c[i - 1].close > 0) r.push(Math.log(c[i].close / c[i - 1].close)); }
  if (r.length < 8) return null;
  const m = avg(r), v = avg(r.map(x => (x - m) * (x - m)));
  return Math.max(0.3, Math.sqrt(v) * Math.sqrt(24) * 100);
}

/* ============================================================
   MODE MEMECOIN: horizon 12 jam atau 1 hari, langkah per jam, stop rugi, modal kecil
   ============================================================ */
const MEME_ARMS = [['bidask', 25], ['bidask', 45], ['bidask', 70], ['spot', 20], ['spot', 40], ['curve', 20], ['curve', 40]];
const MEME_FRAC = { rendah: 0.15, sedang: 0.10, tinggi: 0.06, hindari: 0 };   // bagian modal per posisi
const MEME_STOP = 0.25;                                                       // stop rugi
const MEME_MIN_GAIN = 0.02;                                                   // hasil rata-rata minimal supaya layak masuk
const memeHazard = (p7, H) => clamp(p7 * Math.pow(H / 168, 0.6), 0.002, 0.7);
const memeLabel = (pH, hard) => (hard || pH > 0.15) ? 'hindari' : pH > 0.07 ? 'tinggi' : 'sedang';   // memecoin tidak pernah berlabel Rendah
const memeDrift = age => age < 2 ? -0.0015 : age < 14 ? -0.0008 : -0.0003;    // per jam: meme cenderung turun
function memeKey(strat, half) { return strat + ':' + half; }
function memeBucket(H, label, sigma) { return 'm' + H + '|' + bucketOf(label, sigma); }

function simulateH(s, pn, pool, o) {
  o = o || {};
  const H = o.H || 24, N = o.N || 300, stop = o.stop != null ? o.stop : MEME_STOP;
  const sdH = s.sigma / 100 / Math.sqrt(24), drift = memeDrift(s.age);
  const tau = s.tau || (s.age < 2 ? 30 : s.age < 7 ? 60 : 120);
  const k = concK(pn, s.W), V = makeVal(pn.pl, pn.ph, pn.strat);
  const base = s.measure === 'base', usd = !!s.usdq;
  const sigS = (s.solSigma || SOL_SIGMA) / 100, sdS = sigS / Math.sqrt(24), muS = -0.5 * sigS * sigS / 24, rho2 = Math.sqrt(1 - SOL_RHO * SOL_RHO);
  const y0d = Math.min(pool.y0, 0.4), y0 = y0d / 24 / (1 + 3 * y0d);      // fee tinggi menarik LP lain, jadi bagianmu mengencer
  const pj = Math.min(0.05, 0.004 * (s.sigma / 10));
  const r = rng(o.seed || 20261022), rugP = o.rug || 0;
  const net = new Array(N), hist = new Array(16).fill(0);
  let sum = 0, win = 0, loss20 = 0, stopped = 0, feeSum = 0;
  for (let n = 0; n < N; n++) {
    const rugAt = r() < rugP ? Math.floor(r() * H) : -1;
    let lp = 0, ls = 0, fee = 0, vs = 0, x = 0, done = false;
    for (let t = 0; t < H; t++) {
      vs = 0.9 * vs + 0.3 * gauss(r);
      const regime = Math.exp(0.35 * vs), z = gauss(r);
      const jump = r() < pj ? -(0.1 + 0.2 * r()) : 0;
      lp += -0.5 * Math.pow(sdH * regime, 2) + drift + sdH * regime * z + jump;
      if (t === rugAt) lp += Math.log(0.05);
      if (usd) ls += muS + sdS * (SOL_RHO * z + rho2 * gauss(r));
      const p = Math.exp(lp), dead = rugAt >= 0 && t >= rugAt;
      if (!dead && p >= pn.pl && p <= pn.ph) fee += y0 * Math.exp(-(t + 0.5) / tau) * (0.6 + 0.8 * Math.abs(z)) / 1.24 * regime * k * V.multLn(lp);
      x = valueAt(V, p, base) - 1 + fee;
      if (usd) x = (1 + x) / Math.exp(ls) - 1;
      if (x <= -stop) { x = Math.min(x, -stop) - 0.01; done = true; stopped++; break; }
    }
    net[n] = x; sum += x; feeSum += fee;
    if (x > 0) win++; if (x < -0.2) loss20++;
    hist[clamp(Math.floor((x * 100 + 100) / 10), 0, 15)]++;
  }
  const sorted = net.slice().sort((p, q) => p - q), q = f => sorted[Math.floor(f * (N - 1))];
  const k5 = Math.max(1, Math.floor(N * 0.05));
  return { pWin: win / N, pLoss20: loss20 / N, pStop: stopped / N, p10: q(0.1), p50: q(0.5), p90: q(0.9), es5: avg(sorted.slice(0, k5)), mean: sum / N, hist, meanFee: feeSum / N, k };
}

function planMeme(s, label, strat, half, cap, app) {
  const pn = planFor(s, label, strat, 1, cap, app, half);
  const mul = (APP[app] || APP.seimbang).allocMul;
  pn.alloc = Math.floor(cap * Math.min(0.2, MEME_FRAC[label] * mul) * 100) / 100;
  pn.reserve = cap - pn.alloc;
  pn.key = memeKey(strat, pn.half);
  return pn;
}
function evaluateMeme(s, L, cfg) {
  cfg = cfg || {};
  const H = cfg.H || 24, cap = cfg.cap || 1, app = cfg.appetite || 'seimbang', lam = (APP[app] || APP.seimbang).lam;
  const a = assess(s), rk = pSevere(s, a, L);
  const pH = memeHazard(rk.p, H), label = memeLabel(pH, a.hard);
  const pool = poolStats(s), bucket = memeBucket(H, label, s.sigma);
  const seed = cfg.seed || (hash(s.addr || 'x') + 11);
  const arms = MEME_ARMS.map(([st, half]) => {
    const plan = planMeme(s, label, st, half, cap, app);
    const sim = simulateH(s, plan, pool, { H, N: cfg.N || 300, rug: pH, seed });
    const adj = adjOf(L, bucket, plan.key);
    const mean = sim.mean + adj, p10 = sim.p10 + adj, es5 = sim.es5 + adj;
    // memecoin: yang dihukum adalah rata-rata 5% skenario terburuk (ekor kiri), bukan hanya persentil ke-10
    return { key: plan.key, strat: st, half, plan, sim, adj, mean, p10, es5, score: mean + lam * Math.min(0, es5) };
  }).sort((p, q) => q.score - p.score);
  const best = arms[0];
  const skip = label === 'hindari' || best.mean <= MEME_MIN_GAIN;
  return { a, rk, pH, label, pool, bucket, arms, best, skip, cap, app, s, H, stop: MEME_STOP };
}
/* dari harga nyata: pakai H jam terakhir sebagai jendela uji, data sebelumnya untuk mengukur gerak harga */
function realizeMeme(plan, win, p0, o, stop) {
  const V = makeVal(plan.pl, plan.ph, plan.strat), k = concK(plan, o.W), base = o.measure === 'base';
  const conv = x => o.solR ? (1 + x) / o.solR - 1 : x;
  let fee = 0;
  for (const c of win) {
    fee += c.volume * o.volScale * (o.feeEff / 100) / o.tvl * Math.min(1, 0.4 / Math.max(o.y0, 1e-9)) / (1 + 3 * Math.min(o.y0, 0.4)) * k * V.mavg(Math.log(c.low / p0), Math.log(c.high / p0));
    const xl = valueAt(V, c.low / p0, base) - 1 + fee;
    if (xl <= -stop) { const xc = valueAt(V, c.close / p0, base) - 1 + fee; return conv(Math.min(xc, -stop) - 0.01); }
  }
  return conv(valueAt(V, win[win.length - 1].close / p0, base) - 1 + fee);
}
function backtestMeme(P, candles, L, cfg) {
  cfg = cfg || {};
  const H = cfg.H || 24;
  if (!candles || candles.length < H + 14) return null;
  const i0 = candles.length - H, pre = candles.slice(Math.max(0, i0 - 48), i0), win = candles.slice(i0);
  const sig = sigmaFromCandles(pre) || P.s.sigma;
  const s = Object.assign({}, P.s, { sigma: sig, age: Math.max(0.05, P.s.age - H / 24) });
  const p0 = candles[i0].open;
  let solR = null, noSol = false;
  if (s.usdq) {
    const sc = cfg.solCandles;
    if (sc && sc.length > 24) {
      const near = t => { let b = null, bd = 1e12; for (const c of sc) { const d = Math.abs(c.t - t); if (d < bd) { bd = d; b = c; } } return bd <= 7200 ? b : null; };
      const a = near(win[0].t), z = near(win[win.length - 1].t);
      if (a && z && a.open > 0) solR = z.close / a.open;
      const sp = sigmaFromCandles(sc.filter(c => c.t < win[0].t).slice(-72));
      if (sp) s.solSigma = sp;
    }
    if (!(solR > 0)) { solR = 1; noSol = true; }
  }
  const ev = evaluateMeme(s, L, { H, cap: cfg.cap || 1, appetite: cfg.appetite, N: 300 });
  const rec = candles.slice(-Math.min(24, candles.length)), avgH = rec.reduce((q, c) => q + c.volume, 0) / rec.length;
  const volScale = avgH > 0 && P.s.vol > 0 ? clamp(P.s.vol / 24 / avgH, 0.2, 5) : 1;
  const feeEff = P.feeEff || P.s.fee;
  const nets = ev.arms.map(a => realizeMeme(a.plan, win, p0, { measure: s.measure, W: s.W, volScale, feeEff, tvl: P.s.tvl, y0: ev.pool.y0, solR }, ev.stop));
  const meanAll = avg(nets), policy = ev.skip ? 0 : nets[0];
  if (cfg.learn !== false) {
    ev.arms.forEach((a, j) => learnArm(L, ev.bucket, a.key, a.sim.mean, nets[j], WSRC.bt));
    L.counts.bt++;
    pushHist(L, { t: Date.now(), src: 'bt', pred: ev.skip ? 0 : ev.best.mean, real: policy, edge: policy - meanAll });
  }
  return { ev, nets, policy, meanAll, p0, pEnd: win[win.length - 1].close / p0, solR, noSol, H };
}
/* ---------- belajar dari trade nyata ---------- */
function learnReal(L, snap, realNet) {
  // snap: {s, bucket, key, pred (sim.mean tanpa adj), x, priorLogit}
  learnArm(L, snap.bucket, snap.key, snap.pred, realNet, WSRC.real);
  learnRisk(L, snap.x, realNet < -0.5 ? 1 : 0, WSRC.real * 2, snap.priorLogit);
  L.counts.real++;
  pushHist(L, { t: Date.now(), src: 'real', pred: snap.predAdj != null ? snap.predAdj : snap.pred, real: realNet, edge: null });
}

const api = {
  clamp, avg, nf, fmtUSD, fmtPct, pct, rng, gauss, hash, logit, MV, shapeW, LABEL, ALLOC, APP, STRATS,
  makeVal, valueAt, assess, labelOf, newLearner, fixLearner, learnReal, sigmaFromCandles, SOL_SIGMA,
  MEME_STOP, evaluateMeme, backtestMeme
};
root.LPE = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
