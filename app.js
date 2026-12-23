/* Pemandu LP: antarmuka. Data disimpan di perangkat (localStorage). Hanya membaca wallet. */
(function () {
'use strict';
const E = window.LPE, M = window.LPM, C = window.LPC, A = window.LPAPI;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = E.nf, pct = E.pct, clamp = E.clamp;
const KEY = 'lpp.v1';
const SOLPOOL = '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6';   // SOL-USDC terbesar di Meteora, acuan harga SOL
const DAY = 864e5, MIN_EDGE = 0.003;                               // perkiraan bersih minimal supaya disebut layak

/* ---------- state ---------- */
function defState() {
  return {
    settings: { wallet: '', rpc: 'https://api.mainnet-beta.solana.com', mode: 'auto', appetite: 'seimbang', minTvl: 100000, memeH: 24, H: 3, capRp: 500000, kurs: 18400 },
    learner: E.newLearner(), tracked: [], log: [], paper: null, sol: null, sig: null, walk: {}, wallet: { bal: null, t: 0, open: [], closed: [], err: null }, sec: {}
  };
}
/* simpanan versi lama tetap dibaca: posisi, latihan LP Army, wallet, dan pengaturan tidak hilang */
function load() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || 'null'), d = defState();
    if (!j) return d;
    const s = Object.assign({}, d, j);
    s.settings = Object.assign(d.settings, j.settings || {}); s.wallet = Object.assign(d.wallet, j.wallet || {});
    s.learner = E.fixLearner(j.learner);
    if (!Array.isArray(j.log)) {
      s.log = (Array.isArray(j.practice) ? j.practice : []).map(x => ({ id: x.id, kind: 'latihan', manual: true, addr: x.addr, name: x.name, strat: x.strat, half: x.half, t0: x.t0, H: (x.H || 168) / 24, pred: { mean: x.mean, p10: x.p10, pWin: x.win }, status: x.status === 'done' ? 'done' : 'open', real: x.real }));
      s.notice = 1;
    }
    if (!s.paper && s.sol) {                                    // latihan yang sudah berjalan sebelum ada saldo ikut dihitung
      const l = s.log.filter(x => x.kind === 'latihan' && !x.manual && x.alloc), r = s.sol.usd * s.settings.kurs;
      if (l.length) { s.paper = { id: 's1', rp: s.settings.capRp, sol: s.settings.capRp / r, t0: Math.min(...l.map(x => x.t0)) }; l.forEach(x => { x.pid = 's1'; }); }
    }
    delete s.practice; delete s.lastScan; delete s.solPool; delete s.autoT; delete s.autoBt;
    return s;
  } catch (e) { return defState(); }
}
let S = load(), saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } }, 150); }
let busy = false, sigRes = null;       // hasil pemindaian lengkap di memori

/* ---------- util tampilan ---------- */
const short = a => a ? a.slice(0, 4) + '…' + a.slice(-4) : '';
const rate = () => S.sol ? S.sol.usd * S.settings.kurs : 0;                    // rupiah per SOL
const capital = () => rate() ? S.settings.capRp / rate() : 0.5;
const idr = x => (x < 0 ? '-' : '') + 'Rp' + nf(Math.round(Math.abs(x) / 100) * 100), rp = x => idr(x * rate());   // idr: rupiah, rp: SOL ke rupiah
const hari = H => H + ' hari';
const jam = t => new Date(t).toLocaleString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const price = x => Number(x.toPrecision(5)).toLocaleString('en-US', { maximumFractionDigits: 12, useGrouping: false });   // titik, sesuai kolom isian Meteora
const sol = x => nf(x, 2) + ' SOL';
const sg = x => (x > 0.0005 ? 'pos' : x < -0.0005 ? 'neg' : '');
function ago(t) {
  if (!t) return 'belum pernah';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'baru saja'; if (m < 60) return m + ' mnt lalu';
  const h = Math.round(m / 60); if (h < 48) return h + ' jam lalu';
  return Math.round(h / 24) + ' hari lalu';
}
const chip = l => '<span class="chip ' + l + '">' + E.LABEL[l] + '</span>';
const rug = l => '<span class="chip ' + l + '">' + (l === 'hindari' ? 'Hindari' : 'Risiko rug ' + E.LABEL[l].toLowerCase()) + '</span>';
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3800);
}
function setNet(ok, msg) { const d = $('net'); d.className = 'dot ' + (ok ? 'ok' : 'bad'); d.title = msg || ''; d.setAttribute('aria-label', ok ? 'Koneksi data baik' : 'Koneksi data bermasalah'); }
const tick = () => new Promise(r => setTimeout(r, 0));
async function pmap(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  async function w() { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = null; } } }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, w));
  return out;
}
const numIn = id => { const el = $(id); if (!el) return NaN; return parseFloat(String(el.value).replace(',', '.')); };

/* ---------- grafik SVG ---------- */
function ladderSVG(pn) {
  const x0 = 12, x1 = 348, base = 104, maxH = 84;
  const lo = Math.min(-20, (pn.pl - 1) * 100 - 6), hi = Math.max(20, (pn.ph - 1) * 100 + 6);
  const X = v => x0 + (v - lo) / (hi - lo) * (x1 - x0);
  const n = 56, rl = (pn.pl - 1) * 100, rw = (pn.ph - pn.pl) * 100, bw = (x1 - x0) / (hi - lo) * rw / n;
  const wts = E.shapeW(pn.strat, n), wmax = Math.max.apply(null, wts);
  let o = '';
  for (let i = 0; i < n; i++) {
    const c = rl + (i + 0.5) / n * rw;
    const h = 0.05 + 0.95 * wts[i] / wmax;
    const hh = h * maxH;
    o += '<rect class="' + (c < 0 ? 'bl' : 'br') + '" x="' + X(rl + i * rw / n).toFixed(1) + '" y="' + (base - hh).toFixed(1) + '" width="' + Math.max(1, bw - 0.6).toFixed(1) + '" height="' + hh.toFixed(1) + '" rx="1"/>';
  }
  o += '<line class="base" x1="' + x0 + '" x2="' + x1 + '" y1="' + base + '" y2="' + base + '"/>';
  [-75, -50, -25, 0, 25, 50, 75, 100].forEach(v => { if (v >= lo + 4 && v <= hi - 4) o += '<text class="ax" x="' + X(v).toFixed(1) + '" y="120" text-anchor="middle">' + (v > 0 ? '+' : '') + v + '%</text>'; });
  const px = X(0), an = px > 300 ? 'end' : px < 60 ? 'start' : 'middle';
  o += '<line class="pline" x1="' + px.toFixed(1) + '" x2="' + px.toFixed(1) + '" y1="14" y2="' + base + '"/>';
  o += '<text class="axk" x="' + px.toFixed(1) + '" y="9" text-anchor="' + an + '">harga sekarang</text>';
  return '<svg viewBox="0 0 360 132" role="img" aria-label="Sebaran likuiditas per bin">' + o + '</svg>';
}
function histSVG(hist) {
  const x0 = 12, bw = 21, base = 118, maxH = 96, mx = Math.max.apply(null, hist) || 1;
  let o = '';
  hist.forEach((c, i) => {
    const center = -100 + i * 10 + 5, hh = c / mx * maxH;
    o += '<rect class="' + (center > 0 ? 'gb' : 'rb') + '" x="' + (x0 + i * bw + 1) + '" y="' + (base - hh).toFixed(1) + '" width="' + (bw - 2) + '" height="' + Math.max(0, hh).toFixed(1) + '" rx="2"/>';
  });
  o += '<line class="base" x1="' + x0 + '" x2="' + (x0 + 16 * bw) + '" y1="' + base + '" y2="' + base + '"/>';
  o += '<line class="pline" x1="' + (x0 + 10 * bw) + '" x2="' + (x0 + 10 * bw) + '" y1="8" y2="' + base + '"/>';
  [-100, -50, 0, 50].forEach(v => { o += '<text class="ax" x="' + (x0 + (v + 100) / 10 * bw) + '" y="134" text-anchor="middle">' + (v > 0 ? '+' : '') + v + '%</text>'; });
  return '<svg viewBox="0 0 360 150" role="img" aria-label="Sebaran hasil simulasi">' + o + '</svg>';
}

/* ---------- navigasi ---------- */
const TITLES = { sig: 'Sinyal', meme: 'Memecoin', pos: 'Posisi', acc: 'Akurasi', set: 'Pengaturan' };
let view = 'sig';
function go(v) {
  view = v;
  document.querySelectorAll('[data-view]').forEach(s => { s.hidden = s.dataset.view !== v; });
  document.querySelectorAll('#nav button').forEach(b => b.setAttribute('aria-current', String(b.dataset.v === v)));
  $('title').textContent = TITLES[v]; window.scrollTo(0, 0);
  if (v === 'pos') settle();
  if (!busy) ({ sig: renderSig, meme: renderMemePools, pos: renderPos, acc: renderAcc, set: renderSet })[v]();
}
function openSheet(title, html) {
  $('sheet-title').textContent = title; $('sheet-body').innerHTML = html; $('sheet').hidden = false;
  document.body.classList.add('lock');
  try { history.pushState({ sheet: 1 }, ''); } catch (e) { }
}
function closeSheet(fromPop) {
  if ($('sheet').hidden) return;
  $('sheet').hidden = true; document.body.classList.remove('lock');
  if (!fromPop) { try { if (history.state && history.state.sheet) history.back(); } catch (e) { } }
}
window.addEventListener('popstate', () => closeSheet(true));

/* ---------- SINYAL ---------- */
const scored = l => l.status === 'done' && !l.manual && !l.early && l.pred.p90 != null;
/* belajar dari kesalahan: kalau perkiraan selama ini terlalu manis, angka berikutnya diperketat. Tidak pernah dilonggarkan otomatis. */
function bias(H) {
  const x = S.log.filter(l => scored(l) && l.H === H), e = x.reduce((s, l) => s + l.real - l.pred.mean, 0);
  return clamp(e / (x.length + 20), -0.05, 0);
}
const rpc = (m, p) => A.rpcAny(S.settings.rpc, m, p);
async function loadSol() {
  const P = await A.fetchPool(SOLPOOL, S.settings.mode); if (!P) throw new Error('Harga SOL tidak terbaca.');
  await A.loadDaily(P, S.settings.mode);
  const d = P.daily, back = n => d.length > n ? P.price / d[d.length - n].close - 1 : null;
  S.sol = { usd: P.price, t: Date.now(), d7: back(7), d30: back(30) };
  return { P, sig: Math.sqrt(E.avg(d.slice(-22).map(M.pvar))) };
}
function judge(P, H) {
  const ev = M.evaluate(P, H, { cap: capital() }); if (!ev) return { P, ev: null, why: 'Riwayat harga kurang dari 14 hari.' };
  if (!ev.best) return { P, ev, why: 'Bin pool ini terlalu rapat, sewa posisinya memakan modalmu.' };
  const b = ev.best, mean = b.sim.mean + bias(H) - (P.newBins ? P.newBins * M.BIN_ARRAY / b.alloc : 0);
  const why = ev.label === 'hindari' ? 'Tanda bahaya pada token.' : !ev.wReal ? 'Data blockchain belum terbaca, jadi fee-nya tidak bisa dihitung.' : P.newBins ? 'Perlu membuat bin baru yang biayanya hangus.' : 'Uang masuknya lebih kecil dari uang keluarnya.';
  return { P, ev, mean, ok: ev.label !== 'hindari' && ev.wReal && mean > MIN_EDGE, why };
}
const sortSig = a => a.sort((x, y) => (y.ok ? 1 : 0) - (x.ok ? 1 : 0) || (y.ev && y.ev.best ? y.mean : -9) - (x.ev && x.ev.best ? x.mean : -9));
const compactSig = r => { const b = r.ev.best; return { addr: r.P.addr, name: r.P.name, ok: r.ok, why: r.why, label: r.ev.label, strat: b.plan.strat, half: b.plan.half, alloc: b.alloc, mean: r.mean, p10: b.sim.p10, pWin: b.sim.pWin }; };

async function doScan() {
  if (busy) return; busy = true; renderSig();
  const st = t => { const e = $('scan-status'); if (e) e.textContent = t; }, H = S.settings.H, mode = S.settings.mode;
  try {
    st('Mengambil harga SOL dan daftar pool…');
    const [sol, pools] = await Promise.all([loadSol(), A.fetchPools({ minTvl: S.settings.minTvl }, mode)]); setNet(true, 'Meteora OK');
    const el = pools.filter(P => P.quoteOk && P.s.age >= 14 && !(P.s.freeze === false && !P.s.established)), pick = new Map();
    el.slice().sort((a, b) => b.feeTvl24 - a.feeTvl24).slice(0, 26).concat(el.slice().sort((a, b) => b.vol24 - a.vol24).slice(0, 12)).forEach(P => pick.set(P.addr, P));
    let list = Array.from(pick.values()), n = 0;
    st('Membaca riwayat 72 hari dari ' + list.length + ' pool…');
    await pmap(list, 5, async P => { await A.loadDaily(P, mode); P.solSig = sol.sig; st('Membaca riwayat harga ' + (++n) + ' dari ' + list.length + '…'); });
    // buang yang datanya kurang, dan pasangan yang harganya terpaku (stablecoin, SOL yang di-stake)
    list = list.filter(P => P.daily && P.daily.length >= 14 && Math.sqrt(E.avg(P.daily.slice(-22).map(M.pvar))) > 0.006);
    if (!list.length) throw new Error('Tidak ada pool dengan riwayat harga yang cukup.');
    // imbalan fee per risiko gerak harga; hanya yang teratas dibaca bin-nya supaya RPC gratis tidak kewalahan
    list.forEach(P => { const f = M.forecast(P.daily, H, P.now); P._sig = f.sig; P._r = f.vol * P.feeEff / P.s.tvl / (f.sig * f.sig); });
    list = list.sort((a, b) => b._r - a._r).slice(0, 18); n = 0; let bad = 0;
    await pmap(list, 2, async P => {
      try { P.W = (await C.liquidityWidth(P, P._sig, rpc)).W; } catch (e) { bad++; P.binErr = e.message; }
      st('Membaca bin on-chain ' + (++n) + ' dari ' + list.length + '…'); await A.sleep(150);
    });
    st('Mengecek keamanan token…');
    for (const P of list.filter(P => !P.s.established).slice(0, 10)) { await checkSec(P); await A.sleep(150); }
    st('Menghitung strategi…');
    const items = []; for (const P of list) { items.push(judge(P, H)); await tick(); }
    // bin baru yang biayanya hangus: cek hanya untuk calon yang lolos
    for (const r of items.filter(r => r.ok)) { try { const [a, b] = rawRange(r.P, r.ev.best.plan); r.P.newBins = await C.missingArrays(r.P, a, b, rpc); if (r.P.newBins) Object.assign(r, judge(r.P, H)); } catch (e) { r.P.binNote = true; } }
    sigRes = { t: Date.now(), H, items: sortSig(items), bad }; keepSig(); logAuto(); busy = false; save(); renderSig();
    if (bad > list.length / 2) toast('Bin on-chain banyak yang gagal dibaca. Isi RPC gratis dari Helius di Atur.');
  } catch (e) { busy = false; setNet(false, e.message); renderSig(); st('Gagal: ' + e.message); toast('Gagal memindai. Coba Tes koneksi di Atur.'); }
}
function keepSig() { S.sig = { t: sigRes.t, H: sigRes.H, items: sigRes.items.filter(r => r.ev && r.ev.best).map(compactSig).slice(0, 12) }; }
async function checkSec(P) {
  const c = S.sec[P.tgt.mint];
  if (c && Date.now() - c.t < 12 * 36e5) { P.s.mint = c.mint; P.s.top10 = c.top10; return; }
  const r = await A.checkToken(P, S.settings.rpc);
  if (r.mint != null || r.top10 != null) { S.sec[P.tgt.mint] = { t: Date.now(), mint: r.mint, top10: r.top10 }; P.s.mint = r.mint; P.s.top10 = r.top10; }
}
const rawRange = (P, pn) => P.inv ? [1 / (P.price * pn.ph), 1 / (P.price * pn.pl)] : [P.price * pn.pl, P.price * pn.ph];

function stepsHTML(r) {
  const { P, ev } = r, b = ev.best, pn = b.plan, [lo, hi] = rawRange(P, pn), base = P.s.measure === 'base', q = esc(P.oth.symbol), one = pn.strat === 'bidask', need = [];
  if (one) { if (P.s.usdq || base) need.push('Swap <b>' + sol(b.alloc) + '</b> jadi ' + q); }
  else if (P.s.usdq) need.push('Swap <b>' + sol(b.alloc) + '</b>: setengah ' + q + ', setengah ' + esc(P.tgt.symbol));
  else need.push('Swap <b>' + sol(b.alloc / 2) + '</b> jadi ' + (base ? q : esc(P.tgt.symbol)));
  return '<ol class="steps"><li>Buka Meteora: <b>' + esc(P.name) + '</b>, bin step ' + P.s.binStep + '</li>' + need.map(x => '<li>' + x + '</li>').join('') +
    '<li><b>Create Position</b></li><li>' + (one ? '<b>Auto-Fill</b> mati, isi' + (q === 'SOL' ? '' : ' ' + q + ' senilai') : '<b>Auto-Fill</b> nyala, total') + ' <b class="num">' + sol(b.alloc) + '</b></li><li><b>' + E.STRATS[pn.strat].name + '</b></li>' +
    '<li>Min <b class="num">' + price(lo) + '</b><br>Max <b class="num">' + price(hi) + '</b></li><li><b>Show cost details</b>: jaminan ' + nf(b.rent, 3) + ' SOL nanti balik. Ada <b>Non-Refundable</b>? Batal.</li><li><b>Add Liquidity</b></li>' +
    '<li><b>' + esc(jam(Date.now() + ev.H * DAY)) + '</b>: tekan <b>' + (b.nb <= 250 ? 'Zap Out' : 'Withdraw and Close') + '</b></li></ol>';
}
const plus = x => (x > 0 ? '+' : '') + rp(x);
function estHTML(r) {
  const s = r.ev.best.sim, a = r.ev.best.alloc, adj = r.mean - s.mean;
  return '<div class="sum"><b class="num ' + sg(r.mean) + '">' + plus(r.mean * a) + '</b><span>rata-rata, ' + hari(r.ev.H) + '</span></div><div class="row"><span class="hint">Apes <b class="num">' + plus((s.p10 + adj) * a) + '</b></span><span class="hint">Mujur <b class="num">' + plus((s.p90 + adj) * a) + '</b></span><span class="hint">Peluang <b class="num">' + nf(s.pWin * 100) + '%</b></span></div>';
}
/* alasan: uang masuk lawan uang keluar */
const cash = r => { const b = r.ev.best, fee = b.sim.fee * b.alloc, net = r.mean * b.alloc; return { fee, net, out: Math.max(0, fee - net) }; };
function whyHTML(r) {
  const c = cash(r), li = (t, x) => '<li class="fr2"><span>' + t + '</span><b class="num ' + sg(x) + '">' + plus(x) + '</b></li>';
  return '<details><summary>Kenapa?</summary><ul class="rows">' + li('Fee masuk' + (r.ev.wReal ? '' : ' (tebakan)'), c.fee) + li('Rugi harga dan ongkos', -c.out) + li('Sisa', c.net) + '</ul></details>';
}
function advice() {
  const d = S.log.filter(scored), y = d.length ? score(d).yes : null;
  return d.length < 30 ? 'Baru ' + d.length + ' dari 30 hasil latihan. Jangan dulu.' : y && y.m > 0 ? 'Mulai kecil, pakai uang yang siap hilang.' : 'Rapor belum untung. Latihan dulu.';
}
function renderSig() {
  const H = S.settings.H, R = sigRes && sigRes.H === H ? sigRes : null, items = R ? R.items.filter(r => r.ev && r.ev.best) : [];
  let h = '';
  if (S.notice) h += '<div class="panel"><div class="row"><span>Versi baru. Catatan lamamu aman.</span><button class="btn small" data-act="notice-ok">Oke</button></div></div>';
  if (balance()) h += '<button class="btn saldo" data-act="pos"><span>Saldo latihan</span><b class="num" id="saldo">' + idr(balance().rp) + '</b></button>';
  h += '<div class="panel"><div class="grid"><label class="f"><span class="lab">Modal (Rp)</span><input id="cap-rp" type="text" inputmode="numeric" autocomplete="off" value="' + nf(S.settings.capRp) + '"></label>' +
    '<div class="f"><span class="lab">Lama posisi</span><div class="seg" role="group" aria-label="Lama posisi">' + M.HS.map(x => '<button type="button" data-act="hz" data-h="' + x + '" aria-pressed="' + (x === H) + '">' + hari(x) + '</button>').join('') + '</div></div></div>' +
    '<button class="btn primary" data-act="scan"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Sedang memindai…' : 'Cari sinyal') + '</button><p class="hint" id="scan-status" role="status"></p></div>';
  if (R) {
    const top = items[0];
    if (top && top.ok) h += '<div class="panel verdict yes"><div class="row"><h3>Layak dicoba</h3>' + rug(top.ev.label) + '</div><p class="pool">' + esc(top.P.name) + '</p>' + estHTML(top) + actionsHTML(top) + '</div>';
    else if (R.bad > R.items.length / 2) h += '<div class="panel verdict no"><h3>Data gagal dibaca</h3><p>Isi RPC gratis dari helius.dev di tab Atur.</p></div>';
    else h += '<div class="panel verdict no"><h3>Jangan masuk dulu</h3><p>Semua pool lebih besar ruginya. Cek lagi besok.</p></div>';
    const rest = top && top.ok ? items.slice(1) : items;
    if (rest.length) h += '<details><summary>Lihat ' + Math.min(10, rest.length) + ' pool lain</summary><ul class="picks">' + rest.slice(0, 10).map(r => pickHTML(compactSig(r))).join('') + '</ul></details>';
  } else if (!S.log.length) h += STEPS3;
  $('sig-body').innerHTML = h;
}
const pickHTML = i => '<li><button class="pick" data-act="pick" data-addr="' + esc(i.addr) + '"><span class="pick-top"><span class="pname">' + esc(i.name) + '</span><b class="num ' + sg(i.mean) + '">' + pct(i.mean) + '</b></span></button></li>';
const STEPS3 = '<ol class="mini"><li><b>Cari</b><span>Tekan tombolnya</span></li><li><b>Latihan</b><span>Kalau hijau</span></li><li><b>Lihat hasil</b><span>3 hari lagi</span></li></ol>';
const actionsHTML = r => '<div class="actions"><button class="btn primary" data-act="log" data-k="latihan" data-addr="' + esc(r.P.addr) + '">Coba latihan</button></div>' + whyHTML(r) +
  (r.ok ? '<details><summary>Pakai uang asli</summary><p class="advice">' + advice() + '</p>' + stepsHTML(r) + '<div class="actions"><a class="btn" href="https://app.meteora.ag/dlmm/' + esc(r.P.addr) + '" target="_blank" rel="noopener">Buka Meteora</a><button class="btn" data-act="log" data-k="nyata" data-addr="' + esc(r.P.addr) + '">Sudah kupasang</button></div></details>' : '');
function openPool(addr) {
  const r = sigRes && sigRes.items.find(x => x.P.addr === addr); if (!r) { toast('Pindai ulang dulu supaya datanya terbaru.'); return; }
  const { P, ev } = r, b = ev.best, f = ev.fc, rep = M.replay(P, b.plan, ev.H, null), d = P.daily;
  let h = '<div class="row"><h3>' + (r.ok ? 'Layak dicoba' : 'Jangan masuk') + '</h3>' + rug(ev.label) + '</div>' + estHTML(r) + actionsHTML(r);
  if (P.s.established && P.s.freeze === false && P.tgt.mint !== A.SOL) h += '<p class="alert">Penerbit token ini masih bisa membekukan token di dompetmu.</p>';
  h += '<details><summary>Angka lengkap</summary><div class="stack">' + ladderSVG(b.plan) + '<dl class="kv"><div><dt>Fee pool 24 jam terakhir</dt><dd>' + E.fmtUSD(P.fees24) + '</dd></div><div><dt>Perkiraan fee per hari</dt><dd>' + E.fmtUSD(f.vol * P.feeEff / 100) + '</dd></div>' +
    '<div><dt>Gerak harga per hari</dt><dd>' + nf(f.sig * 100, 1) + '%</dd></div><div><dt>Peluang rug ' + hari(ev.H) + '</dt><dd>' + nf(ev.rug * 100, 1) + '%</dd></div>' +
    '<div><dt>Bagian fee-mu</dt><dd>' + nf(b.sim.k, 2) + 'x <small>rata-rata LP' + (ev.wReal ? '' : ', tebakan') + '</small></dd></div><div><dt>TVL</dt><dd>' + E.fmtUSD(P.s.tvl) + '</dd></div></dl>';
  if (f.spike > 1.6) h += '<p class="alert">Lagi ramai ' + nf(f.spike, 1) + 'x biasanya. Biasanya cepat sepi.</p>';
  if (rep) h += '<h4>Kalau dipasang tiap hari, ' + d.length + ' hari terakhir</h4><dl class="kv"><div><dt>Berakhir untung</dt><dd>' + nf(rep.win * rep.n) + ' dari ' + rep.n + '</dd></div><div><dt>Rata-rata</dt><dd class="' + sg(rep.mean) + '">' + pct(rep.mean) + '</dd></div><div><dt>Hasil buruk (1 dari 10)</dt><dd class="' + sg(rep.p10) + '">' + pct(rep.p10) + '</dd></div><div><dt>Paling buruk</dt><dd class="' + sg(rep.worst) + '">' + pct(rep.worst) + '</dd></div></dl><p class="hint">Cenderung terlalu bagus, pool mati tidak ikut dihitung.</p>';
  h += '<h4>Strategi lain di pool ini</h4><div class="tblwrap"><table><thead><tr><th>Strategi</th><th>Rata-rata</th><th>Buruk</th><th>Untung</th></tr></thead><tbody>' + ev.arms.map(a => '<tr><td>' + E.STRATS[a.plan.strat].name + ' ' + (a.plan.strat === 'bidask' ? '-' : '±') + a.plan.half + '%</td><td class="' + sg(a.sim.mean) + '">' + pct(a.sim.mean) + '</td><td class="' + sg(a.sim.p10) + '">' + pct(a.sim.p10) + '</td><td>' + nf(a.sim.pWin * 100) + '%</td></tr>').join('') + '</tbody></table></div>';
  h += '<h4>Faktor risiko</h4>' + riskHTML(ev.a) + '</div></details>';
  openSheet(P.name, h);
}
const riskHTML = a => '<ul class="rows">' + a.rows.map(r => '<li class="fr"><span class="fn">' + esc(r.name) + '</span><span class="fv">' + esc(r.value) + '</span><span class="pill ' + r.level + '">' + (r.level === 'ok' ? 'Aman' : r.level === 'warn' ? 'Waspada' : 'Bahaya') + '</span><span class="fnote">' + esc(r.note) + '</span></li>').join('') + '</ul>';

/* ---------- jurnal: tiap perkiraan dicatat, lalu dinilai dengan harga asli setelah waktunya habis ---------- */
function entryOf(r, kind) {
  const { P, ev } = r, b = ev.best, s = b.sim, adj = r.mean - s.mean;
  return { id: 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, addr: P.addr, name: P.name, t0: Date.now(), H: ev.H, ok: r.ok, strat: b.plan.strat, half: b.plan.half, alloc: b.alloc, p0: P.price,
    pred: { mean: r.mean, p10: s.p10 + adj, p90: s.p90 + adj, pWin: s.pWin }, P: { addr: P.addr, inv: P.inv, feeEff: P.feeEff, feeBase: P.feeBase, W: ev.W, s: { tvl: P.s.tvl, usdq: P.s.usdq, measure: P.s.measure } }, status: 'open' };
}
function logAuto() {
  sigRes.items.filter(r => r.ev && r.ev.best && r.ev.wReal && r.ev.label !== 'hindari').slice(0, 8).forEach(r => {
    if (!S.log.some(l => l.kind === 'auto' && l.addr === r.P.addr && l.H === r.ev.H && Date.now() - l.t0 < 0.9 * DAY)) S.log.push(entryOf(r, 'auto'));
  });
  if (S.log.length > 400) S.log = S.log.filter(l => l.kind !== 'auto').concat(S.log.filter(l => l.kind === 'auto').slice(-300));
}
function logPick(addr, kind) {
  const r = sigRes && sigRes.items.find(x => x.P.addr === addr); if (!r) return;
  if (kind === 'latihan') {
    if (!S.paper) S.paper = { id: 's' + Date.now().toString(36), rp: S.settings.capRp, sol: capital(), t0: Date.now() };
    const l = entryOf(r, 'latihan'), b = balance(), rent = r.ev.best.rent;
    l.pid = S.paper.id; l.rent = rent; l.alloc = Math.min(l.alloc * b.sol / capital(), b.sol - b.used - rent - 0.01);   // ukuran ikut saldo, jadi untung ikut diputar
    if (l.alloc < 0.02) { toast('Saldo latihan lagi terpakai. Tunggu ada yang selesai.'); return; }
    S.log.push(l);
  }
  else S.tracked.push({ id: 't' + Date.now().toString(36), addr, name: r.P.name, openedAt: Date.now(), size: r.ev.best.alloc, strat: r.ev.best.plan.strat, half: r.ev.best.plan.half, H: r.ev.H * 24, pred: r.mean, status: 'planned' });
  save(); closeSheet(); go('pos');
  toast(kind === 'latihan' ? 'Latihan jalan. Balik lagi ' + hari(r.ev.H) + ' lagi.' : 'Dicatat.');
}
/* hasil bersih sebuah catatan sampai waktu end (ms), dari harga dan volume asli */
async function valueOf(l, end) {
  const a = Math.floor(l.t0 / 1000), b = Math.floor(end / 1000), mode = S.settings.mode, usd = l.P.s.usdq;
  const [c, sc] = await Promise.all([A.candles(l.P, '1h', a, b, mode), usd || l.kind === 'latihan' ? A.candles({ addr: SOLPOOL }, '1h', a, b, mode) : []]);
  const w = c.filter(x => x.t >= a - 1800 && x.t < b), z = sc[sc.length - 1]; if (!w.length || (usd && !z)) return null;
  return { v: M.realize(l.P, M.mkPlan(l.strat, l.half), w, l.p0, l.P.W, usd ? z.close / sc[0].open : null) - (l.pid ? M.TX / l.alloc : 0), rate: z ? z.close * S.settings.kurs : rate() };
}
const finish = (l, r, t) => { l.real = r.v; l.rate = r.rate; l.tc = t; l.status = 'done'; delete l.P; delete l.now; };
let settling = false;
async function settle() {
  if (settling) return; settling = true;
  try {
    const t = Date.now(), end = l => l.t0 + l.H * DAY, open = S.log.filter(l => l.status === 'open' && !l.manual), due = open.filter(l => t >= end(l)).slice(0, 40), run = open.filter(l => l.pid && t < end(l));
    if ((due.length || run.length || S.paper) && (!S.sol || t - S.sol.t > 6e5)) await loadSol().catch(() => { });
    await pmap(due, 3, async l => { const r = await valueOf(l, end(l)); if (r) finish(l, r, end(l)); else if (t > end(l) + 7 * DAY) l.status = 'hilang'; });
    await pmap(run, 3, async l => { const r = await valueOf(l, t); if (r) l.now = r.v; });
    save(); if (view === 'acc' && !busy) renderAcc(); if (view === 'pos') renderPos(); if ($('saldo')) $('saldo').textContent = idr(balance() ? balance().rp : 0);
  } finally { settling = false; }
}
/* saldo latihan dalam SOL (hasil selesai + yang masih jalan), ditampilkan dalam rupiah dengan harga SOL sekarang */
function balance() {
  const p = S.paper; if (!p || !rate()) return null;
  const my = S.log.filter(l => l.pid === p.id), done = my.filter(l => l.status === 'done').sort((a, b) => a.tc - b.tc), open = my.filter(l => l.status === 'open');
  let x = p.sol; const pts = [p.rp]; done.forEach(l => { x += l.real * l.alloc; pts.push(x * l.rate); });
  open.forEach(l => { x += (l.now || 0) * l.alloc; }); pts.push(x * rate());
  return { sol: x, rp: x * rate(), pnl: (x - p.sol) * rate(), px: p.sol * rate() - p.rp, used: open.reduce((s, l) => s + l.alloc + (l.rent || 0), 0), pts };
}
function balanceHTML() {
  const b = balance(); if (!b) return '';
  const lo = Math.min(...b.pts), hi = Math.max(...b.pts), X = i => 6 + i / (b.pts.length - 1) * 308, Y = v => hi > lo ? 54 - (v - lo) / (hi - lo) * 44 : 32, n = b.pts.length - 1;
  return '<div class="panel"><div class="row"><h3>Saldo latihan</h3><button class="btn small ghost" data-act="paper-reset">Mulai ulang</button></div><div class="sum"><b class="num">' + idr(b.rp) + '</b><span class="' + sg(b.rp / S.paper.rp - 1) + '">' + pct(b.rp / S.paper.rp - 1) + '</span></div>' +
    '<svg viewBox="0 0 320 64" role="img" aria-label="Saldo dari ' + idr(S.paper.rp) + ' jadi ' + idr(b.rp) + '"><line class="base" x1="6" x2="314" y1="' + Y(S.paper.rp).toFixed(1) + '" y2="' + Y(S.paper.rp).toFixed(1) + '" stroke-dasharray="3 4"/><polyline class="ln" points="' + b.pts.map((v, i) => X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join(' ') + '"/><circle cx="' + X(n) + '" cy="' + Y(b.pts[n]).toFixed(1) + '" r="4.5" fill="var(--accent)"/></svg>' +
    '<ul class="rows">' + [['Mulai', S.paper.rp, 0], ['Hasil latihan', b.pnl, 1], ['Harga SOL berubah', b.px, 1]].map(x => '<li class="fr2"><span>' + x[0] + '</span><b class="num ' + (x[2] ? sg(x[1] / S.paper.rp) : '') + '">' + (x[2] && x[1] > 0 ? '+' : '') + idr(x[1]) + '</b></li>').join('') + '</ul></div>';
}

/* ---------- POSISI ---------- */
function renderPos() {
  const w = S.settings.wallet, ok = A.validAddr(w), wl = S.wallet; let h = '';
  const lat = S.log.filter(l => l.kind === 'latihan').slice().reverse();
  h += balanceHTML() + '<button class="btn" data-act="rep">Laporan bulanan</button>';
  h += '<h4>Latihan</h4>';
  if (!lat.length) h += '<p class="note">Belum ada. Mulai dari tab Sinyal.</p>';
  else h += '<ul class="rows">' + lat.slice(0, 20).map(l => {
    const left = l.t0 + l.H * DAY - Date.now(), st = l.status === 'done' ? 'Selesai' : l.status === 'hilang' ? 'Data hilang' : left > 0 ? 'Sisa ' + (left > DAY ? nf(left / DAY, 1) + ' hari' : nf(Math.ceil(left / 36e5)) + ' jam') : 'Menunggu dihitung';
    return '<li class="fr3"><div class="row"><div><b>' + esc(l.name) + '</b><div class="hint">' + 'Perkiraan ' + pct(l.pred.mean) + '</div></div><div class="right"><span class="pill ' + (l.status === 'done' ? 'ok' : 'warn') + '">' + st + '</span>' + (l.real != null || l.now != null ? '<div class="num ' + sg(l.real != null ? l.real : l.now) + '"><b>' + pct(l.real != null ? l.real : l.now) + '</b></div>' : '') + '</div></div>' +
      (l.manual && l.status === 'open' ? '<div class="row2"><input id="lm-' + esc(l.id) + '" type="text" inputmode="decimal" autocomplete="off" placeholder="Hasil akhir (%)" aria-label="Hasil akhir dalam persen"><button class="btn small" data-act="lat-close" data-id="' + esc(l.id) + '">Catat hasil</button></div>' : '') +
      (l.status === 'open' && l.pid ? '<button class="btn small ghost" data-act="lat-now" data-id="' + esc(l.id) + '">Tutup sekarang</button>' : l.status === 'open' ? '<button class="btn small ghost" data-act="lat-del" data-id="' + esc(l.id) + '">Hapus</button>' : '') + '</li>';
  }).join('') + '</ul>';
  h += '<h4>Uang asli</h4>';
  const tr = S.tracked.slice().reverse();
  if (!tr.length) h += '<p class="note">Belum ada posisi yang dicatat.</p>';
  else h += '<ul class="rows">' + tr.map(t => {
    const st = t.status === 'closed' ? 'Selesai' : t.status === 'open' ? 'Terbuka' : 'Menunggu terdeteksi';
    return '<li class="fr3"><div class="row"><div><b>' + esc(t.name) + '</b><div class="hint">' + esc(E.STRATS[t.strat] ? E.STRATS[t.strat].name : t.strat) + ', ' + sol(t.size) + ', ' + esc(ago(t.openedAt)) + (t.H ? ', tutup ' + jam(t.openedAt + t.H * 36e5) : '') + '</div></div>' +
      '<div class="right"><span class="pill ' + (t.status === 'closed' ? 'ok' : 'warn') + '">' + st + '</span>' + (t.real != null ? '<div class="num ' + sg(t.real) + '"><b>' + pct(t.real) + '</b></div>' : '') + '</div></div>' +
      (t.status !== 'closed' ? '<div class="row2"><input id="tc-' + t.id + '" type="text" inputmode="decimal" autocomplete="off" placeholder="Hasil akhir (%)" aria-label="Hasil akhir dalam persen"><button class="btn small" data-act="tracked-close" data-id="' + t.id + '">Catat hasil</button><button class="btn small ghost" data-act="tracked-del" data-id="' + t.id + '">Hapus</button></div>' : '') + '</li>';
  }).join('') + '</ul>';
  if (!ok) {
    h += '<div class="panel"><h3>Hubungkan wallet</h3><p class="note">Alamat publik saja. Jangan pernah isi seed phrase.</p><label class="f"><span class="lab">Alamat wallet Solana</span><input id="wallet-in" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Alamat publik"></label><button class="btn primary" data-act="wallet-save">Hubungkan</button></div>';
  } else {
    h += '<div class="panel"><div class="row"><div><span class="k">Wallet</span><div class="num big2">' + esc(short(w)) + '</div></div><div class="right"><span class="k">Saldo SOL</span><div class="num big2">' + (wl.bal == null ? '-' : nf(wl.bal, 3)) + '</div></div></div><div class="row"><span class="hint">Disinkron ' + esc(ago(wl.t)) + '</span><button class="btn small" data-act="wallet-sync">Segarkan</button></div>' + (wl.err ? '<p class="alert">' + esc(wl.err) + '</p>' : '') +
      (wl.open.length ? '<ul class="rows">' + wl.open.map(p => '<li class="fr2"><div><b>' + esc(p.name) + '</b><div class="hint">' + p.count + ' posisi' + (p.outOfRange ? ', ' + p.outOfRange + ' di luar rentang' : '') + '</div></div><div class="right"><b class="num ' + sg(p.pnlPct) + '">' + nf(p.pnlPct, 1) + '%</b><div class="hint">fee belum diambil $' + nf(p.unclaimed, 2) + '</div></div></li>').join('') + '</ul>' : '<p class="note">Tidak ada posisi terbuka yang terbaca.</p>') + '</div>';
  }
  $('pos-body').innerHTML = h;
}

async function syncWallet(quiet) {
  const w = S.settings.wallet;
  if (!A.validAddr(w)) return;
  const mode = S.settings.mode;
  const r = await Promise.allSettled([A.solBalance(w, S.settings.rpc), A.openPositions(w, mode), A.closedPositions(w, 90, mode)]);
  const errs = [];
  if (r[0].status === 'fulfilled') S.wallet.bal = r[0].value; else errs.push('Saldo: ' + r[0].reason.message);
  if (r[1].status === 'fulfilled') S.wallet.open = r[1].value.pools; else errs.push('Posisi: ' + r[1].reason.message);
  if (r[2].status === 'fulfilled') S.wallet.closed = r[2].value; else errs.push('Riwayat: ' + r[2].reason.message);
  S.wallet.t = Date.now(); S.wallet.err = errs.length ? errs.join(' | ') : null;
  setNet(errs.length < 3, errs.join(' | '));
  if (r[1].status === 'fulfilled' && r[2].status === 'fulfilled') reconcile();
  save(); renderPos();
  if (!quiet) toast(errs.length ? 'Sebagian data gagal dibaca. Lihat catatan di Posisi.' : 'Wallet disinkron.');
}
function reconcile() {
  S.tracked.forEach(t => {
    if (t.status === 'closed') return;
    const op = S.wallet.open.find(p => p.addr === t.addr);
    if (op) { t.status = 'open'; t.seen = true; t.lastPnlPct = op.pnlPct; return; }
    if (t.seen) {
      const c = S.wallet.closed.find(p => p.addr === t.addr && p.closedAt >= t.openedAt - 36e5);
      if (c) closeTracked(t, (c.pnlSolPct || c.pnlPct) / 100, 'wallet');
    }
  });
}
function closeTracked(t, real, src) {
  if (t.snap) E.learnReal(S.learner, t.snap, clamp(real, -1, 5));
  t.status = 'closed'; t.real = real; t.closedAt = Date.now(); t.src = src; save();
  toast(t.name + ' selesai: ' + pct(real) + (t.pred != null ? ', perkiraan ' + pct(t.pred) : ''));
}

/* ---------- LAPORAN BULANAN: kalender untung-rugi yang bisa dibagikan sebagai gambar ---------- */
const BG = 'lpp.bg', DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const R = { src: 'nyata', y: 0, m: 0, items: [], bg: null };
const krp = (x, plus) => { const a = Math.abs(x), n = a >= 1e9 ? nf(a / 1e9, 2) + ' M' : a >= 1e6 ? nf(a / 1e6, a >= 1e8 ? 0 : 1) + ' jt' : a >= 1e3 ? nf(a / 1e3) + ' rb' : nf(a); return (x < 0 ? '-' : plus && x > 0 ? '+' : '') + n; };
/* tiap item: t = waktu tutup (ms), v = untung-rugi rupiah, dep = modal posisi rupiah */
async function repItems(from, to) {
  const k = S.settings.kurs, own = S.tracked.filter(t => t.status === 'closed' && t.real != null).map(t => ({ t: t.closedAt, v: t.real * t.size * rate(), dep: t.size * rate() }));
  let x;
  if (R.src === 'latihan') { x = S.log.filter(l => l.kind === 'latihan' && l.status === 'done' && l.alloc).map(l => ({ t: l.tc || l.t0 + l.H * DAY, v: l.real * l.alloc * (l.rate || rate()), dep: l.alloc * (l.rate || rate()) })); R.note = 'LATIHAN, BUKAN UANG ASLI'; }
  else if (A.validAddr(S.settings.wallet)) { x = (await A.closedSince(S.settings.wallet, from, S.settings.mode)).map(p => ({ t: p.t, v: p.usd * k, dep: p.dep * k })); R.note = 'Uang asli, dibaca dari wallet'; }
  else { x = own; R.note = 'Uang asli, dicatat manual'; }
  return x.filter(p => p.t >= from && p.t < to);
}
function repDraw(cv) {
  const first = new Date(R.y, R.m, 1), n = new Date(R.y, R.m + 1, 0).getDate(), off = first.getDay(), rows = Math.ceil((off + n) / 7), W = 1080, P = 46, G = 8, cw = (W - 2 * P - 6 * G) / 7, ch = 116, top = 262, H = top + rows * (ch + G) + 168;
  const day = Array.from({ length: n + 1 }, () => null); R.items.forEach(p => { const d = new Date(p.t).getDate(); day[d] = (day[d] || 0) + p.v; });
  const val = day.filter(v => v != null), sum = R.items.reduce((s, p) => s + p.v, 0), dep = R.items.reduce((s, p) => s + p.dep, 0), win = R.items.filter(p => p.v > 0).length, mx = Math.max(1, ...val.map(Math.abs));
  const sans = '"Schibsted Grotesk",system-ui,sans-serif', mono = '"IBM Plex Mono",ui-monospace,monospace', UP = '#5fd49a', DN = '#ff8f8c', INK = '#eef6f8', MUT = '#a9bec7';
  cv.width = W; cv.height = H; const c = cv.getContext('2d'), T = (s, x, y, f, col, al) => { c.font = f; c.fillStyle = col; c.textAlign = al || 'left'; c.fillText(s, x, y); };
  c.fillStyle = '#0d1a20'; c.fillRect(0, 0, W, H);
  if (R.bg) { const z = Math.max(W / R.bg.width, H / R.bg.height); c.drawImage(R.bg, (W - R.bg.width * z) / 2, (H - R.bg.height * z) / 2, R.bg.width * z, R.bg.height * z); c.fillStyle = 'rgba(13,26,32,.66)'; c.fillRect(0, 0, W, H); }
  T(first.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }), P, 92, '800 50px ' + sans, INK);
  if (R.src === 'latihan') { c.font = '700 24px ' + sans; const w = c.measureText(R.note).width; c.fillStyle = '#e3b255'; c.beginPath(); c.roundRect(P, 116, w + 28, 40, 8); c.fill(); T(R.note, P + 14, 145, '700 24px ' + sans, '#2b1d02'); } else T(R.note, P, 142, '500 26px ' + sans, MUT);
  T((sum < 0 ? '-' : sum > 0 ? '+' : '') + 'Rp' + krp(Math.abs(sum)), W - P, 92, '600 56px ' + mono, sum < 0 ? DN : sum > 0 ? UP : INK, 'right');
  T(val.filter(v => v > 0).length + ' hari untung, ' + val.filter(v => v < 0).length + ' hari rugi', W - P, 142, '500 26px ' + sans, MUT, 'right');
  DAYS.forEach((d, i) => T(d, P + i * (cw + G) + cw / 2, 232, '600 24px ' + sans, MUT, 'center'));
  for (let d = 1; d <= n; d++) {
    const i = off + d - 1, x = P + i % 7 * (cw + G), y = top + Math.floor(i / 7) * (ch + G), v = day[d];
    c.fillStyle = v == null || v === 0 ? 'rgba(190,215,225,.10)' : (v > 0 ? 'rgba(38,150,96,' : 'rgba(196,58,62,') + (0.35 + 0.55 * Math.sqrt(Math.abs(v) / mx)).toFixed(2) + ')';
    c.beginPath(); c.roundRect(x, y, cw, ch, 10); c.fill();
    T(String(d), x + 12, y + 34, '600 24px ' + sans, v == null ? MUT : INK);
    if (v != null) T(krp(v, true), x + cw - 11, y + ch - 18, '600 27px ' + mono, '#ffffff', 'right');
  }
  const y = top + rows * (ch + G) + 46, op = R.src === 'nyata' && A.validAddr(S.settings.wallet) ? S.wallet.open.reduce((s, p) => s + p.pnl, 0) * S.settings.kurs : null;
  T(R.items.length + ' posisi ditutup, ' + (R.items.length ? nf(win / R.items.length * 100) : 0) + '% untung' + (dep > 0 ? ', hasil ' + pct(sum / dep, 2) + ' dari total yang dipasang' : ''), P, y, '500 27px ' + sans, INK);
  T(op != null ? 'Posisi yang belum ditutup: ' + (op ? krp(op, true) : '0') : 'Modal di aplikasi: Rp' + krp(S.settings.capRp), P, y + 42, '500 27px ' + sans, MUT);
  T('Pemandu LP', W - P, y + 84, '600 24px ' + sans, MUT, 'right');
  cv.setAttribute('aria-label', 'Laporan ' + first.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }) + ', ' + R.note + ', total ' + krp(sum, true) + ' rupiah dari ' + R.items.length + ' posisi');
}
async function repShow() {
  const seg = [['nyata', 'Uang asli'], ['latihan', 'Latihan']].map(x => '<button type="button" data-act="rep-src" data-k="' + x[0] + '" aria-pressed="' + (R.src === x[0]) + '">' + x[1] + '</button>').join('');
  const h = '<div class="seg" role="group" aria-label="Sumber">' + seg + '</div><div class="row"><button class="btn small" data-act="rep-nav" data-d="-1">Bulan lalu</button><button class="btn small" data-act="rep-nav" data-d="1">Bulan berikut</button></div><canvas id="rep-cv" class="repcv" role="img"></canvas><p class="hint" id="rep-st" role="status">Menghitung…</p>' +
    '<div class="actions"><button class="btn primary" data-act="rep-share">Bagikan gambar</button><label class="btn filebtn">Ganti latar<input id="rep-bg" type="file" accept="image/*" hidden></label>' + (R.bg ? '<button class="btn ghost" data-act="rep-nobg">Hapus latar</button>' : '') + '</div>';
  if ($('sheet').hidden) openSheet('Laporan bulanan', h); else $('sheet-body').innerHTML = h;
  const me = R.run = {}; R.items = []; repDraw($('rep-cv')); let msg = '';
  try { if (!S.sol) await loadSol(); const it = await repItems(new Date(R.y, R.m, 1).getTime(), new Date(R.y, R.m + 1, 1).getTime()); if (R.run !== me) return; R.items = it; if (!it.length) msg = 'Belum ada posisi yang ditutup di bulan ini.' + (R.src === 'nyata' && !A.validAddr(S.settings.wallet) ? ' Hubungkan wallet di tab Posisi supaya terisi otomatis.' : ''); }
  catch (e) { if (R.run !== me) return; msg = 'Gagal membaca data: ' + e.message; }
  try { await Promise.all(['800 50px "Schibsted Grotesk"', '600 27px "IBM Plex Mono"'].map(f => document.fonts.load(f))); } catch (e) { }
  if (R.run !== me || !$('rep-cv')) return; repDraw($('rep-cv')); $('rep-st').textContent = msg;
}
function repBg(url) { return new Promise(ok => { const i = new Image(); i.onload = () => { R.bg = i; ok(i); }; i.onerror = () => ok(null); i.src = url; }); }
async function repPick(file) {
  const u = URL.createObjectURL(file), i = await repBg(u); if (!i) { toast('Gambar tidak bisa dibuka.'); return; }
  const z = Math.min(1, 1080 / Math.max(i.width, i.height)), cv = document.createElement('canvas'); cv.width = i.width * z; cv.height = i.height * z; cv.getContext('2d').drawImage(i, 0, 0, cv.width, cv.height);
  const d = cv.toDataURL('image/jpeg', 0.75); await repBg(d); URL.revokeObjectURL(u);
  try { localStorage.setItem(BG, d); } catch (e) { toast('Latar dipakai, tapi tidak muat disimpan.'); }
  repShow();
}
function repShare() {
  $('rep-cv').toBlob(async b => {
    const f = new File([b], 'laporan-lp-' + R.y + '-' + String(R.m + 1).padStart(2, '0') + (R.src === 'latihan' ? '-latihan' : '') + '.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, 'image/png');
}

/* ---------- AKURASI ---------- */
function score(x) {                                                  // x: [{pred:{mean,p10,p90,pWin}, real, ok}]
  const a = f => E.avg(x.map(f)), y = x.filter(l => l.ok), n = x.filter(l => !l.ok);
  return { n: x.length, err: a(l => Math.abs(l.pred.mean - l.real)), pred: a(l => l.pred.mean), real: a(l => l.real), inR: a(l => +(l.real >= l.pred.p10 && l.real <= l.pred.p90)), pw: a(l => l.pred.pWin), win: a(l => +(l.real > 0)),
    yes: y.length ? { n: y.length, m: E.avg(y.map(l => l.real)), w: E.avg(y.map(l => +(l.real > 0))) } : null, no: n.length ? { n: n.length, m: E.avg(n.map(l => l.real)) } : null };
}
const scoreHTML = s => '<dl class="kv"><div><dt>Rata-rata meleset</dt><dd>' + nf(s.err * 100, 2) + ' poin %</dd></div><div><dt>Jatuh di rentang buruk sampai bagus</dt><dd>' + nf(s.inR * 100) + '% <small>idealnya 80%</small></dd></div>' +
  '<div><dt>Perkiraan rata-rata</dt><dd>' + pct(s.pred) + '</dd></div><div><dt>Kenyataan rata-rata</dt><dd>' + pct(s.real) + '</dd></div><div><dt>Peluang untung diperkirakan</dt><dd>' + nf(s.pw * 100) + '%</dd></div><div><dt>Yang benar untung</dt><dd>' + nf(s.win * 100) + '%</dd></div>' +
  '<div><dt>Saat dibilang layak</dt><dd class="' + (s.yes ? sg(s.yes.m) : '') + '">' + (s.yes ? pct(s.yes.m) + ' <small>dari ' + s.yes.n + '</small>' : '-') + '</dd></div><div><dt>Saat ditolak</dt><dd class="' + (s.no ? sg(s.no.m) : '') + '">' + (s.no ? pct(s.no.m) + ' <small>dari ' + s.no.n + '</small>' : '-') + '</dd></div></dl>';
function renderAcc() {
  const done = S.log.filter(scored), open = S.log.filter(l => l.status === 'open' && !l.manual).length, H = S.settings.H, wk = S.walk[H];
  const sc = done.length ? score(done) : null, big = (t, x) => '<div><span class="k">' + t + '</span><b class="num ' + (x == null ? '' : sg(x)) + '">' + (x == null ? '-' : pct(x)) + '</b></div>';
  let h = '<div class="panel"><div class="row"><h3>Hasil latihan</h3><b class="num">' + done.length + '/30</b></div><div class="prog"><i style="width:' + Math.min(100, done.length / 0.3) + '%"></i></div>' +
    (sc ? '<div class="stats3">' + big('Saat hijau', sc.yes && sc.yes.m) + big('Saat ditolak', sc.no && sc.no.m) + '</div>' : '<p class="note">' + (open ? open + ' sedang jalan. Balik lagi nanti.' : 'Mulai dari tab Sinyal.') + '</p>') + (done.length ? '<p class="advice">' + advice() + '</p>' : '') + '</div>';
  h += '<details' + (S.accOpen || busy ? ' open' : '') + ' id="acc-more"><summary>Angka lengkap</summary><div class="stack">' + (sc ? '<div class="panel">' + scoreHTML(sc) + '</div>' : '');
  if (done.length) h += '<ul class="rows">' + done.slice(-10).reverse().map(l => '<li class="fr2"><div><b>' + esc(l.name) + '</b><div class="hint">Perkiraan ' + pct(l.pred.mean) + (l.ok ? '' : ', ditolak') + '</div></div><b class="num ' + sg(l.real) + '">' + pct(l.real) + '</b></li>').join('') + '</ul>';
  h += '<div class="panel"><h3>Uji mundur ' + hari(H) + '</h3>' +
    (wk ? scoreHTML(wk.s) + '<p class="hint">' + wk.s.n + ' percobaan di ' + wk.pools + ' pool. Cenderung terlalu bagus, pool mati tidak ikut.</p>' : '') +
    '<button class="btn" data-act="walk"' + (busy ? ' disabled' : '') + '>Jalankan uji mundur</button><div class="prog" id="walk-prog" hidden><i id="walk-bar"></i></div></div>';
  h += '<div class="panel"><h3>Uji saat aplikasi dibuat</h3><p class="hint">10 pool, 72 hari data asli.</p><div class="tblwrap"><table><thead><tr><th>7 hari</th><th>Lama</th><th>Baru</th></tr></thead><tbody>' +
    [['Rata-rata meleset', '8,17%', '6,39%'], ['Meleset saat volume melonjak', '22,49%', '12,74%'], ['Fee diperkirakan (nyata 3,02%)', '3,45%', '3,03%'], ['Fee saat melonjak (nyata 2,87%)', '5,44%', '2,77%']].map(r => '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>').join('') + '</tbody></table></div><button class="btn small" data-act="how">Cara kerja</button></div>';
  h += '</div></details>';
  $('acc-body').innerHTML = h;
}
async function doWalk() {
  if (busy) return; if (!sigRes) { toast('Jalankan pemindaian di tab Sinyal dulu.'); return; }
  busy = S.accOpen = true; renderAcc(); $('walk-prog').hidden = false;
  try {
    const H = S.settings.H, ps = sigRes.items.map(r => r.P).filter(P => P.W && P.daily.length >= 30 && !P.s.usdq), out = []; let k = 0;
    for (const P of ps) {
      const d = P.daily;
      for (let t = 22; t + H <= d.length; t += 3) {
        const Q = Object.assign({}, P, { daily: d.slice(0, t), now: null }), ev = M.evaluate(Q, H, { N: 200, rug: 0 }), b = ev.best;
        out.push({ pred: b.sim, ok: b.sim.mean > MIN_EDGE, real: M.realize(P, b.plan, d.slice(t, t + H), d[t - 1].close, P.W, null) });
        if (t % 9 === 4) await tick();
      }
      $('walk-bar').style.width = (++k / ps.length * 100) + '%'; await tick();
    }
    if (out.length) S.walk[H] = { t: Date.now(), pools: ps.length, s: score(out) }; else toast('Belum ada pool dengan bin terbaca dan riwayat 30 hari.');
    save();
  } finally { busy = false; renderAcc(); }
}

/* harga SOL per jam untuk memecoin berpasangan dolar */
let solRef = null;
async function getSolRef() {
  if (solRef && Date.now() - solRef.t < 30 * 60000) return solRef;
  try { const cs = await A.fetchCandles({ addr: SOLPOOL }, 72, S.settings.mode); solRef = { t: Date.now(), candles: cs, sigma: E.sigmaFromCandles(cs) || E.SOL_SIGMA }; return solRef; } catch (e) { return null; }
}
let curDetail = null;
async function enrich(P, o) {
  o = o || {};
  if (o.candles !== false) {
    try {
      const rs = await Promise.all([A.fetchCandles(P, o.hours || 72, S.settings.mode), P.s.usdq ? getSolRef() : null]);
      const c = rs[0], sr = rs[1];
      P.candles = c;
      const s = E.sigmaFromCandles(c.slice(-72));
      if (s) { P.s.sigma = s; P.sigmaOK = true; }
      if (sr) P.s.solSigma = sr.sigma; else if (P.s.usdq) P.noSol = true;
      if (c.length >= 12) {                                   // tanda memecoin: sudah jatuh dari puncak? volume sedang meluruh?
        const n = c.length, hi = Math.max.apply(null, c.slice(-24).map(x => x.high));
        P.dd24 = hi > 0 ? 1 - c[n - 1].close / hi : 0;
        const v6 = E.avg(c.slice(-6).map(x => x.volume)), pv = E.avg(c.slice(-24, -6).map(x => x.volume));
        if (v6 > 0 && pv > 0) { P.volTrend = v6 / pv; if (P.volTrend < 0.98) P.s.tau = clamp(-9 / Math.log(P.volTrend), 8, 120); }
      }
    } catch (e) { P.sigmaErr = e.message; }
  }
  if (o.sec !== false && !P.s.established) {
    try { await checkSec(P); } catch (e) { P.secErr = e.message; }
    try { P.s.W = (await C.liquidityWidth(P, P.s.sigma / 100, rpc)).W; } catch (e) { P.binErr = e.message; }
  }
  return P;
}
/* ---------- MODE MEMECOIN ---------- */
let memeRes = null;
const evalMemeP = (P, H) => E.evaluateMeme(P.s, S.learner, { H, cap: capital(), appetite: S.settings.appetite, N: 300 });
const hrs = H => H >= 24 ? (H / 24) + ' hari' : H + ' jam';
function prelimMeme(P) { const a = E.assess(P.s); return Math.min(P.s.y0, 0.4) * 0.5 - a.rugRule * 0.5 - (P.s.tvl < 4e4 ? 0.05 : 0); }
function compactMeme(P, ev) {
  const b = ev.best;
  return { addr: P.addr, name: P.name, label: ev.label, skip: ev.skip, strat: b.strat, half: b.half, alloc: b.plan.alloc, mean: b.mean, p10: b.p10, win: b.sim.pWin, stop: b.sim.pStop, pH: ev.pH, score: b.score, tvl: P.s.tvl };
}
function renderMemePools() {
  const H = S.settings.memeH, cap = capital();
  let h = '';
  h += '<div class="panel verdict no"><h3>Bisa hilang semua dalam hitungan jam</h3><p class="note">Akurasi tab ini belum diuji.</p></div>';
  h += '<div class="f"><span class="lab">Lama menahan posisi</span><div class="seg" role="group">' + [12, 24].map(x => '<button type="button" data-act="memeh" data-h="' + x + '" aria-pressed="' + (H === x) + '">' + hrs(x) + '</button>').join('') + '</div></div>';
  h += '<div class="chips sm" role="group" aria-label="Gaya">' + Object.keys(E.APP).map(k => '<button type="button" data-act="app" data-k="' + k + '" aria-pressed="' + (k === S.settings.appetite) + '">' + E.APP[k].name + '</button>').join('') + '</div>';
  h += '<p class="hint">Maksimal 20% modal, <b class="num">' + sol(cap * 0.2) + '</b>.</p>';
  h += '<button class="btn primary" data-act="scan-meme" id="meme-btn">' + (busy ? 'Sedang bekerja…' : 'Cari memecoin sekarang') + '</button><p class="hint" id="meme-status"></p>';
  const items = memeRes ? memeRes.items.map(r => compactMeme(r.P, r.ev)) : ((S.lastMeme && S.lastMeme.H === H) ? S.lastMeme.items : []);
  const when = memeRes ? memeRes.t : (S.lastMeme ? S.lastMeme.t : 0);
  if (items.length) {
    const ok = items.filter(i => !i.skip), no = items.length - ok.length;
    h += '<h4>Hasil pemindaian ' + esc(ago(when)) + ' · tahan ' + hrs(H) + '</h4>';
    if (!ok.length) h += '<div class="panel"><h3>Jangan masuk dulu</h3><p class="note">Semua lebih besar ruginya. Cek lagi nanti.</p></div>';
    h += '<ul class="picks">' + (ok.length ? ok : items).slice(0, 12).map((i, k) => memePickHTML(i, k, !ok.length, H)).join('') + '</ul>';
    if (no && ok.length) h += '<p class="hint">' + no + ' pool lain ditolak karena risiko terlalu tinggi atau perkiraan hasil terlalu kecil.</p>';
  }
  $('meme-body').innerHTML = h;
}
function memePickHTML(i, k, weak, H) {
  const sname = E.STRATS[i.strat].name, rng = i.strat === 'bidask' ? '-' + i.half + '% s/d 0%' : '±' + i.half + '%';
  return '<li><button class="pick" data-act="meme-pick" data-addr="' + esc(i.addr) + '"><div class="pick-top"><span class="rank">' + (k + 1) + '</span><span class="pname">' + esc(i.name) + '</span>' + chip(i.label) + '</div>' +
    '<div class="pick-mid">' + (i.skip ? (weak ? 'Belum layak. ' : '') + 'Strategi terbaik: ' : 'Saran: ') + '<b>' + sname + ' ' + rng + '</b>' + (i.skip ? '' : ' · pasang <b class="num">' + sol(i.alloc) + '</b> · keluar maks ' + hrs(H)) + '</div>' +
    '<div class="pick-stats"><span><i>Rata-rata ' + hrs(H) + '</i><b class="num ' + sg(i.mean) + '">' + pct(i.mean) + '</b></span><span><i>Skenario buruk</i><b class="num ' + sg(i.p10) + '">' + pct(i.p10, 0) + '</b></span><span><i>Peluang untung</i><b class="num">' + nf(i.win * 100, 0) + '%</b></span></div></button></li>';
}
async function doMemeScan() {
  if (busy) return; busy = true; renderMemePools();
  const st = () => $('meme-status'), H = S.settings.memeH;
  try {
    st().textContent = 'Mengambil daftar pool baru dari Meteora…';
    const pools = await A.fetchMemePools({}, S.settings.mode);
    setNet(true, 'Meteora OK');
    if (!pools.length) throw new Error('Tidak ada pool baru yang memenuhi syarat saat ini.');
    pools.forEach(P => { P._pre = prelimMeme(P); });
    const list = pools.sort((a, b) => b._pre - a._pre).slice(0, 24);
    st().textContent = 'Membaca pergerakan harga per jam ' + list.length + ' pool…'; await tick();
    await pmap(list, 5, P => enrich(P, { sec: false }));
    const list2 = list.filter(P => !(P.sigmaOK && P.s.sigma < 1.5));   // harga hampir tidak bergerak: stablecoin atau token terkunci, bukan memecoin
    if (!list2.length) throw new Error('Tidak ada memecoin yang memenuhi syarat saat ini.');
    st().textContent = 'Mengecek keamanan token lewat RPC…'; await tick();
    for (const P of list2.slice(0, 10)) { await enrich(P, { candles: false }); await A.sleep(250); }
    st().textContent = 'Mengevaluasi strategi…'; await tick();
    const items = list2.map(P => ({ P, ev: evalMemeP(P, H) }));
    items.sort((a, b) => (a.ev.skip - b.ev.skip) || (b.ev.best.score - a.ev.best.score));
    memeRes = { t: Date.now(), H, items };
    S.lastMeme = { t: memeRes.t, H, items: items.map(r => compactMeme(r.P, r.ev)).slice(0, 20) };
    save(); busy = false; renderMemePools();
    const okN = items.filter(r => !r.ev.skip).length;
    $('meme-status').textContent = okN + ' dari ' + items.length + ' memecoin dinilai layak untuk ' + hrs(H) + '.';
  } catch (e) {
    busy = false; setNet(false, e.message); renderMemePools();
    $('meme-status').textContent = 'Gagal: ' + e.message;
    toast('Gagal memindai. Coba Tes koneksi di Pengaturan.');
  }
}
const EXITS_MEME = H => [
  'Keluar paling lambat setelah ' + hrs(H) + '. Jangan menunggu harga pulih.',
  'Stop rugi: tutup posisi begitu nilainya turun 25% dari modal yang dipasang.',
  'Ambil fee tiap 2 sampai 3 jam. Tarik modal awal begitu fee sudah menutupnya.',
  'Tutup langsung kalau volume anjlok, harga turun lebih dari 30% dalam satu jam, TVL turun lebih dari 40%, atau holder besar mulai menjual.',
  'Total semua posisi memecoin jangan lebih dari 20% modalmu.'
];
function memeDetailHTML(P, ev) {
  const arm = ev.best, sim = arm.sim, H = ev.H;
  let h = '<p class="hint">TVL ' + E.fmtUSD(P.s.tvl) + ' · volume 24 jam ' + E.fmtUSD(P.vol24) + ' · fee efektif ' + nf(P.feeEff, 2) + '% · bin step ' + P.s.binStep + ' · umur pool ' + (P.s.age < 2 ? nf(P.s.age * 24, 0) + ' jam' : nf(P.s.age, P.s.age < 10 ? 1 : 0) + ' hari') + '</p>';
  h += '<div class="row"><div>' + chip(ev.label) + '</div><span class="num">Peluang rug atau jatuh parah dalam ' + hrs(H) + ': <b>' + nf(ev.pH * 100, 1) + '%</b></span></div>';
  if (P.sigmaErr) h += '<p class="alert">Data harga gagal dibaca, gerak harga memakai perkiraan.</p>';
  if (ev.a.unknown.length) h += '<p class="alert">Belum terverifikasi: ' + esc(ev.a.unknown.map(u => u === 'top10' ? 'holder terbesar' : u === 'mint' ? 'mint authority' : 'freeze authority').join(', ')) + '. Dianggap berisiko. Cek manual di RugCheck.</p>';
  if (P.dd24 != null && P.dd24 > 0.3) h += '<p class="alert">Harga sudah turun ' + nf(P.dd24 * 100, 0) + '% dari puncak 24 jam terakhir. Ini sering tanda token sudah lewat masa ramainya.</p>';
  if (P.volTrend != null && P.volTrend < 0.7) h += '<p class="alert">Volume 6 jam terakhir tinggal ' + nf(P.volTrend * 100, 0) + '% dari sebelumnya. Fee akan menyusut cepat. Perkiraan sudah memperhitungkannya.</p>';
  if (P.s.usdq) h += '<p class="note">Pool ini berpasangan dolar. Hasil sudah dihitung dalam SOL.</p>';
  h += planHTML(ev, arm);
  h += '<h4>Aturan keluar</h4><ul class="ex">' + EXITS_MEME(H).map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>';
  h += '<div class="win"><b class="num">' + nf(sim.pWin * 100, 0) + '%</b><span>peluang berakhir untung setelah fee dalam ' + hrs(H) + '</span></div>' + histSVG(sim.hist);
  h += '<dl class="kv"><div><dt>Rata-rata (sudah dikoreksi pengalaman)</dt><dd class="' + sg(arm.mean) + '">' + pct(arm.mean) + '</dd></div><div><dt>Skenario buruk (1 dari 10)</dt><dd class="' + sg(arm.p10) + '">' + pct(arm.p10) + '</dd></div><div><dt>Hitungan murni (sebelum koreksi)</dt><dd class="' + sg(sim.mean) + '">' + pct(sim.mean) + '</dd></div><div><dt>Rata-rata 1 dari 20 skenario terburuk</dt><dd class="' + sg(arm.es5) + '">' + pct(arm.es5) + '</dd></div><div><dt>Kena stop rugi</dt><dd>' + nf(sim.pStop * 100, 0) + '%</dd></div><div><dt>Rugi lebih dari 20%</dt><dd>' + nf(sim.pLoss20 * 100, 0) + '%</dd></div><div><dt>Koreksi dari pengalaman</dt><dd class="' + sg(arm.adj) + '">' + pct(arm.adj) + '</dd></div></dl>';
  h += '<h4>Faktor risiko</h4>' + riskHTML(ev.a);
  h += '<h4>Peringkat strategi</h4><div class="tblwrap"><table><thead><tr><th>Strategi</th><th>Rata-rata</th><th>Buruk</th><th>Stop</th></tr></thead><tbody>' +
    ev.arms.map(a => '<tr><td>' + E.STRATS[a.strat].name + ' ' + (a.strat === 'bidask' ? '-' : '±') + a.half + '%</td><td class="' + sg(a.mean) + '">' + pct(a.mean) + '</td><td class="' + sg(a.p10) + '">' + pct(a.p10, 0) + '</td><td>' + nf(a.sim.pStop * 100, 0) + '%</td></tr>').join('') + '</tbody></table></div>';
  h += '<div class="actions"><a class="btn" href="https://app.meteora.ag/dlmm/' + esc(P.addr) + '" target="_blank" rel="noopener">Buka di Meteora</a>' +
    '<button class="btn" data-act="bt-meme" data-addr="' + esc(P.addr) + '">Uji mundur ' + hrs(H) + ' terakhir (data nyata)</button>' +
    (ev.skip ? '' : '<div class="trackbox"><label class="f"><span class="lab">Berapa SOL yang akan kamu pasang?</span><input id="track-size" type="text" inputmode="decimal" autocomplete="off" value="' + arm.plan.alloc + '"></label><button class="btn primary" data-act="meme-track" data-addr="' + esc(P.addr) + '">Catat: saya buka posisi ini</button><p class="hint">Aplikasi tidak membuka posisi. Kamu membukanya di Meteora, lalu aplikasi memantau wallet dan belajar dari hasilnya.</p></div>') +
    '</div><div id="bt-out"></div>';
  return h;
}
async function openMeme(addr) {
  const H = S.settings.memeH;
  let rec = memeRes && memeRes.items.find(r => r.P.addr === addr);
  if (!rec) {
    openSheet('Memuat pool…', '<p class="note">Mengambil data terbaru.</p>');
    try {
      const P = await A.fetchPool(addr, S.settings.mode);
      if (!P) throw new Error('Pool tidak ditemukan.');
      await enrich(P);
      rec = { P };
    } catch (e) { $('sheet-body').innerHTML = '<p class="alert">' + esc(e.message) + '</p>'; return; }
  } else openSheet(rec.P.name, '');
  rec.ev = evalMemeP(rec.P, H); rec.meme = true; curDetail = rec;
  $('sheet-title').textContent = rec.P.name;
  $('sheet-body').innerHTML = memeDetailHTML(rec.P, rec.ev);
}
function trackMeme(addr) {
  if (!curDetail || curDetail.P.addr !== addr || !curDetail.meme) return;
  const size = numIn('track-size');
  if (!(size > 0)) { toast('Isi jumlah SOL yang valid.'); return; }
  const { P, ev } = curDetail, arm = ev.best;
  S.tracked.push({
    id: 't' + Date.now().toString(36), addr: P.addr, name: P.name, openedAt: Date.now(), size, strat: arm.strat, half: arm.half, H: ev.H, status: 'planned',
    snap: { bucket: ev.bucket, key: arm.key, pred: arm.sim.mean, predAdj: arm.mean, x: ev.rk.x, priorLogit: E.logit(clamp(ev.a.rugRule, 0.001, 0.9)) }
  });
  save(); closeSheet(); go('pos'); toast('Dicatat. Buka posisinya di Meteora, lalu Segarkan di sini. Tutup paling lambat setelah ' + hrs(ev.H) + '.');
}
async function backtestMemeOne(addr) {
  const out = $('bt-out'); if (!out || !curDetail) return;
  out.innerHTML = '<p class="note">Mengambil data harga per jam…</p>';
  try {
    const P = curDetail.P, H = S.settings.memeH;
    const rs = await Promise.all([A.fetchCandles(P, 72, S.settings.mode), P.s.usdq ? getSolRef() : null]);
    const r = E.backtestMeme(P, rs[0], S.learner, { H, cap: capital(), appetite: S.settings.appetite, solCandles: rs[1] && rs[1].candles });
    if (!r) { out.innerHTML = '<p class="alert">Data harga pool ini kurang dari ' + (H + 14) + ' jam, jadi belum bisa diuji mundur.</p>'; return; }
    save();
    out.innerHTML = '<h4>Hasil uji mundur (' + hrs(H) + ' terakhir, harga nyata)</h4><div class="tblwrap"><table><thead><tr><th>Strategi</th><th>Perkiraan</th><th>Nyata</th></tr></thead><tbody>' +
      r.ev.arms.map((a, j) => '<tr><td>' + E.STRATS[a.strat].name + ' ' + (a.strat === 'bidask' ? '-' : '±') + a.half + '%</td><td>' + pct(a.sim.mean) + '</td><td class="' + sg(r.nets[j]) + '"><b>' + pct(r.nets[j]) + '</b></td></tr>').join('') + '</tbody></table></div>' +
      '<p class="hint">Harga akhir ' + pct(r.pEnd - 1) + ' dari harga awal. Stop rugi 25% ikut diterapkan. Pool yang bertahan sampai sekarang cenderung lebih baik daripada yang sudah rug, jadi hasil ini optimis. Sudah dipelajari.</p>';
    toast('Uji mundur selesai dan dipelajari.');
  } catch (e) { out.innerHTML = '<p class="alert">Gagal: ' + esc(e.message) + '</p>'; }
}

function planHTML(ev, arm) {
  const pn = arm.plan;
  return '<div class="plan"><div><h3>' + (ev.skip ? 'Jangan masuk dulu' : E.STRATS[arm.strat].name) + '</h3><p class="desc">' + esc(ev.skip ? 'Hitungan di bawah memakai strategi ' + E.STRATS[arm.strat].name + ' sebagai yang terbaik, tapi hasilnya belum layak.' : E.STRATS[arm.strat].desc) + '</p></div>' +
    ladderSVG(pn) + '<dl class="kv"><div><dt>Rentang harga</dt><dd>' + (arm.strat === 'bidask' ? '-' + pn.half + '% s/d 0%' : '-' + pn.half + '% s/d +' + pn.half + '%') + '</dd></div>' +
    '<div><dt>Perkiraan jumlah bin</dt><dd>≈ ' + nf(pn.nBins) + ' <small>(' + pn.positions + ' posisi)</small></dd></div>' +
    '<div><dt>Pasang</dt><dd>' + sol(pn.alloc) + '</dd></div><div><dt>Sisakan</dt><dd>' + sol(pn.reserve) + '</dd></div></dl></div>';
}
/* ---------- PENGATURAN ---------- */
function renderSet() {
  const s = S.settings;
  $('set-body').innerHTML =
    '<div class="panel"><h3>Sumber data</h3><label class="f"><span class="lab">Alamat RPC Solana</span><input id="s-rpc" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value="' + esc(s.rpc) + '"><span class="hint">Tes gagal? Ambil gratis di helius.dev.</span></label>' +
    '<label class="f"><span class="lab">Alamat wallet (hanya baca, opsional)</span><input id="s-wallet" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value="' + esc(s.wallet) + '"></label>' +
    '<div class="f"><span class="lab">Cara memanggil Meteora</span><div class="seg" role="group">' + [['auto', 'Otomatis'], ['direct', 'Langsung'], ['proxy', 'Lewat server']].map(m => '<button type="button" data-act="mode" data-k="' + m[0] + '" aria-pressed="' + (s.mode === m[0]) + '">' + m[1] + '</button>').join('') + '</div></div>' +
    '<div class="grid"><label class="f"><span class="lab">Kurs 1 dolar (Rp)</span><input id="s-kurs" type="text" inputmode="numeric" autocomplete="off" value="' + nf(s.kurs) + '"></label><label class="f"><span class="lab">TVL minimum (USD)</span><input id="s-tvl" type="text" inputmode="numeric" autocomplete="off" value="' + nf(s.minTvl) + '"></label></div>' +
    '<button class="btn primary" data-act="set-save">Simpan</button></div>' +
    '<div class="panel"><h3>Tes koneksi</h3><button class="btn" data-act="net-test">Tes Meteora dan bin on-chain</button><div id="net-out"></div></div>' +
    '<div class="panel"><h3>Data di HP ini</h3><div class="actions"><button class="btn" data-act="export">Unduh cadangan</button><label class="btn filebtn">Pulihkan cadangan<input id="imp" type="file" accept="application/json" hidden></label><button class="btn danger" data-act="reset-all" id="reset-all">Hapus semua data</button></div></div>' +
    '<p class="hint">Bukan saran keuangan. Modal bisa hilang semua.</p>';
}
async function netTest() {
  const o = $('net-out'); o.innerHTML = '<p class="note">Menguji…</p>'; const rows = []; let P = null;
  try { P = await A.fetchPool(SOLPOOL, S.settings.mode); rows.push(['Harga dan pool Meteora', 1, 'SOL $' + nf(P.price, 2)]); setNet(true, ''); } catch (e) { rows.push(['Harga dan pool Meteora', 0, e.message]); setNet(false, e.message); }
  if (P) try { const r = await C.liquidityWidth(P, 0.04, rpc); rows.push(['Bin asli on-chain', 1, E.fmtUSD(r.usd) + ' likuiditas di sekitar harga SOL-USDC']); } catch (e) { rows.push(['Bin asli on-chain', 0, e.message + '. Isi RPC gratis dari Helius.']); }
  o.innerHTML = '<ul class="rows">' + rows.map(r => '<li class="fr"><span class="fn">' + r[0] + '</span><span></span><span class="pill ' + (r[1] ? 'ok' : 'bad') + '">' + (r[1] ? 'Baik' : 'Gagal') + '</span><span class="fnote">' + esc(r[2]) + '</span></li>').join('') + '</ul>';
}
const guideHTML = () => STEPS3 + '<p>Kamu jadi lapak tukar koin. Untung dari ongkos tukar, rugi kalau koinnya jatuh.</p><p><b>Hijau</b> boleh latihan. <b>Kuning</b> diam dulu.</p><p>Uang asli nanti, setelah 30 latihan.</p>' +
  '<details><summary>Arti kata</summary><dl class="words">' + [['Pool', 'Lapak tukarnya'], ['Fee', 'Ongkos tukar buat kamu'], ['TVL', 'Total uang di lapak'], ['Min, Max', 'Batas harga lapakmu buka'], ['Rug', 'Pembuat koin kabur, harga jadi nol'], ['Spot', 'Modal dibagi rata'], ['Curve', 'Modal ditumpuk di harga sekarang'], ['Bid-Ask', 'Beli pelan-pelan kalau harga turun']].map(x => '<div><dt>' + x[0] + '</dt><dd>' + x[1] + '</dd></div>').join('') + '</dl></details><button class="btn primary" data-act="sheet-close">Paham</button>';
const howHTML = () => '<h4>Yang dihitung</h4><ul class="ex"><li><b>Fee.</b> Diperkirakan dari volume 24 jam, 3 hari, 7 hari, dan 30 hari, jadi lonjakan sehari tidak dianggap bertahan.</li><li><b>Gerak harga.</b> Dari harga tertinggi dan terendah harian selama 22 hari. Hari yang liar juga hari yang volumenya ramai, dan hubungan itu ikut dihitung.</li><li><b>Bagian fee-mu.</b> Aplikasi membaca isi bin di blockchain untuk melihat setebal apa LP lain di sekitar harga. Kalau gagal dibaca, pool tidak akan dibilang layak.</li><li><b>Hasil bersih.</b> 800 jalur harga per pool, 8 strategi, dikurangi biaya swap masuk, swap keluar, dan transaksi.</li><li><b>Belajar dari kesalahan.</b> Kalau rapor menunjukkan perkiraan terlalu manis, angka berikutnya otomatis diperketat.</li></ul>' +
  '<h4>Yang tidak diketahui</h4><ul class="ex"><li>Arah harga. Aplikasi menganggap naik dan turun sama mungkin.</li><li>Rug mendadak, peretasan, dan berita. Peluang rug hanya aturan kasar dari umur, TVL, holder, dan mint.</li><li>LP lain bisa menebalkan likuiditas setelah kamu masuk, dan bagianmu mengecil.</li><li>Harga SOL terhadap rupiah. Untung dalam SOL bisa tetap rugi dalam rupiah.</li><li>Data penyetelan hanya 72 hari dari pool yang masih hidup sampai sekarang.</li></ul>';

/* ---------- aksi ---------- */
const ACT = {
  nav: b => go(b.dataset.v),
  scan: () => { if (readCap()) doScan(); },
  hz: b => { if (busy) return; readCap(); S.settings.H = parseInt(b.dataset.h, 10); if (sigRes) rejudge(); save(); renderSig(); },
  pick: b => openPool(b.dataset.addr),
  log: b => logPick(b.dataset.addr, b.dataset.k),
  walk: () => doWalk(),
  pos: () => go('pos'),
  'lat-now': async b => {
    const l = S.log.find(x => x.id === b.dataset.id); if (!l || l.status !== 'open') return; b.disabled = true;
    const t = Date.now(), r = await valueOf(l, t).catch(() => null); if (l.status !== 'open') return;
    if (!r) { b.disabled = false; toast('Harga belum terbaca. Coba lagi sebentar.'); return; }
    finish(l, r, t); l.early = true; save(); renderPos(); toast('Ditutup: ' + pct(l.real));
  },
  'paper-reset': b => {
    if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = 'Yakin?'; setTimeout(() => { b.dataset.arm = ''; b.textContent = 'Mulai ulang'; }, 4000); return; }
    S.log = S.log.filter(l => !(l.pid && l.status === 'open')); S.paper = null; save(); renderPos(); toast('Saldo direset ke ' + nf(S.settings.capRp) + ' saat latihan berikutnya.');
  },
  guide: () => openSheet('Cara pakai', guideHTML()),
  rep: async () => { const d = new Date(); R.y = d.getFullYear(); R.m = d.getMonth(); if (!R.bg) { let u = null; try { u = localStorage.getItem(BG); } catch (e) { } if (u) await repBg(u); } repShow(); },
  'rep-src': b => { R.src = b.dataset.k; repShow(); },
  'rep-nav': b => { const d = new Date(R.y, R.m + (+b.dataset.d), 1); if (d > new Date()) return; R.y = d.getFullYear(); R.m = d.getMonth(); repShow(); },
  'rep-nobg': () => { R.bg = null; try { localStorage.removeItem(BG); } catch (e) { } repShow(); },
  'rep-share': () => repShare(),
  'lat-del': b => { S.log = S.log.filter(l => l.id !== b.dataset.id); save(); renderPos(); },
  'lat-close': b => {
    const l = S.log.find(x => x.id === b.dataset.id), v = numIn('lm-' + b.dataset.id); if (!l) return;
    if (!isFinite(v) || v < -100 || v > 1000) { toast('Isi hasil akhir dalam persen antara -100 dan 1000.'); return; }
    l.real = v / 100; l.status = 'done'; save(); renderPos();
  },
  'wallet-save': () => {
    const v = ($('wallet-in').value || '').trim();
    if (!A.validAddr(v)) { toast('Alamat tidak valid. Tempel alamat publik wallet Solana.'); return; }
    S.settings.wallet = v; S.wallet = defState().wallet; save(); renderPos(); syncWallet();
  },
  'wallet-sync': () => syncWallet(),
  'sheet-close': () => closeSheet(),
  app: b => { S.settings.appetite = b.dataset.k; save(); renderMemePools(); },
  mode: b => { S.settings.mode = b.dataset.k; save(); renderSet(); },
  'tracked-close': b => {
    const t = S.tracked.find(x => x.id === b.dataset.id); if (!t) return;
    const v = numIn('tc-' + t.id);
    if (!isFinite(v)) { toast('Isi hasil akhir dalam persen, mis. -12 atau 8,5.'); return; }
    closeTracked(t, v / 100, 'manual'); renderPos();
  },
  how: () => openSheet('Cara kerja dan batasnya', howHTML()),
  memeh: b => {
    const h = parseInt(b.dataset.h, 10); if (h !== 12 && h !== 24) return;
    S.settings.memeH = h;
    if (memeRes) { memeRes.items = memeRes.items.map(r => ({ P: r.P, ev: evalMemeP(r.P, h) })); memeRes.items.sort((a, b) => (a.ev.skip - b.ev.skip) || (b.ev.best.score - a.ev.best.score)); memeRes.H = h; S.lastMeme = { t: memeRes.t, H: h, items: memeRes.items.map(r => compactMeme(r.P, r.ev)).slice(0, 20) }; }
    save(); renderMemePools();
  },
  'scan-meme': () => doMemeScan(),
  'meme-pick': b => openMeme(b.dataset.addr),
  'meme-track': b => trackMeme(b.dataset.addr),
  'bt-meme': b => backtestMemeOne(b.dataset.addr),
  'notice-ok': () => { delete S.notice; save(); renderSig(); },
  'tracked-del': b => { S.tracked = S.tracked.filter(x => x.id !== b.dataset.id); save(); renderPos(); },
  'set-save': () => {
    const w = ($('s-wallet').value || '').trim(), rpc = ($('s-rpc').value || '').trim(), kurs = idNum('s-kurs'), tvl = idNum('s-tvl');
    if (w && !A.validAddr(w)) { toast('Alamat wallet tidak valid.'); return; }
    if (!/^https:\/\//.test(rpc)) { toast('Alamat RPC harus diawali https://'); return; }
    if (w !== S.settings.wallet) S.wallet = defState().wallet;
    S.settings.wallet = w; S.settings.rpc = rpc; if (kurs > 1000) S.settings.kurs = kurs; if (tvl >= 1000) S.settings.minTvl = tvl;
    save(); renderSet(); toast('Tersimpan.'); if (w) syncWallet(true);
  },
  'net-test': () => netTest(),
  export: () => {
    const blob = new Blob([JSON.stringify({ app: 'lp-pilot', v: 1, state: S }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'pemandu-lp-cadangan.json'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  },
  'reset-all': b => {
    if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = 'Yakin? Tekan sekali lagi'; setTimeout(() => { b.dataset.arm = ''; b.textContent = 'Hapus semua data'; }, 4000); return; }
    S = defState(); sigRes = memeRes = null; try { localStorage.removeItem(KEY); } catch (e) { } go('sig'); toast('Semua data dihapus.');
  }
};
/* angka Indonesia: titik pemisah ribuan */
const idNum = id => parseInt(String($(id).value).replace(/\D/g, ''), 10);
function readCap() { const v = idNum('cap-rp'); if (!(v >= 50000)) { toast('Isi modal minimal Rp50.000.'); return false; } if (v !== S.settings.capRp) { S.settings.capRp = v; save(); } return true; }
function rejudge() { const H = S.settings.H; sigRes = { t: sigRes.t, H, bad: sigRes.bad, items: sortSig(sigRes.items.map(r => { delete r.P.newBins; return judge(r.P, H); })) }; keepSig(); }
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act],#nav button');
  if (!b) return;
  if (b.closest('#nav')) { ACT.nav(b); return; }
  const f = ACT[b.dataset.act]; if (f) f(b);
});
document.addEventListener('change', e => {
  if (e.target && e.target.id === 'rep-bg' && e.target.files[0]) repPick(e.target.files[0]);
  if (e.target && e.target.id === 'imp' && e.target.files && e.target.files[0]) {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const j = JSON.parse(rd.result);
        if (!j || j.app !== 'lp-pilot' || !j.state) throw new Error('Bukan berkas cadangan Pemandu LP.');
        localStorage.setItem(KEY, JSON.stringify(j.state)); S = load(); go('sig'); toast('Cadangan dipulihkan.');
      } catch (err) { toast('Gagal memulihkan: ' + err.message); }
    };
    rd.readAsText(e.target.files[0]);
  }
});


if ('serviceWorker' in navigator && location.protocol === 'https:') { navigator.serviceWorker.register('sw.js').catch(() => { }); }
go('sig'); setTimeout(settle, 1200);
document.addEventListener('visibilitychange', () => { if (!document.hidden) settle(); });
if (A.validAddr(S.settings.wallet) && Date.now() - S.wallet.t > 5 * 60000) syncWallet(true);
})();
