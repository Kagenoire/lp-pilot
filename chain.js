/* Baca bin asli DLMM lewat RPC (hanya baca): berapa tebal likuiditas LP lain di sekitar harga sekarang.
   Tata letak akun diuji terhadap SDK resmi @meteora-ag/dlmm 1.9.14. */
(function (root) {
'use strict';
const PROGRAM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', PER = 70, HEAD = 56, SIZE = 144;
const AB = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const P25519 = 2n ** 255n - 19n, D25519 = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
function b58dec(s) {
  let n = 0n; for (const c of s) { const i = AB.indexOf(c); if (i < 0) throw new Error('alamat tidak valid'); n = n * 58n + BigInt(i); }
  const o = new Uint8Array(32); for (let i = 31; i >= 0; i--) { o[i] = Number(n & 255n); n >>= 8n; } return o;
}
function b58enc(b) {
  let n = 0n; for (const x of b) n = n * 256n + BigInt(x);
  let s = ''; while (n > 0n) { s = AB[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x) break; s = '1' + s; } return s;
}
const mod = a => ((a % P25519) + P25519) % P25519;
function powm(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P25519; b = b * b % P25519; e >>= 1n; } return r; }
/* alamat PDA harus bukan titik pada kurva ed25519 */
function onCurve(h) {
  let y = 0n; for (let i = 31; i >= 0; i--) y = y * 256n + BigInt(i === 31 ? h[i] & 127 : h[i]);
  const y2 = mod(y * y), uv = mod((y2 - 1n) * (D25519 * y2 + 1n)); return uv === 0n || powm(uv, (P25519 - 1n) / 2n) === 1n;
}
async function binArrayPda(pair, index) {
  const seed = new Uint8Array(9 + 32 + 8 + 1 + 32 + 21), te = new TextEncoder();
  seed.set(te.encode('bin_array'), 0); seed.set(b58dec(pair), 9);
  new DataView(seed.buffer).setBigInt64(41, BigInt(index), true);
  seed.set(b58dec(PROGRAM), 50); seed.set(te.encode('ProgramDerivedAddress'), 82);
  for (let bump = 255; bump >= 0; bump--) { seed[49] = bump; const h = new Uint8Array(await crypto.subtle.digest('SHA-256', seed)); if (!onCurve(h)) return b58enc(h); }
  throw new Error('PDA tidak ditemukan');
}
const arrayOf = id => Math.floor(id / PER);
const step = bs => Math.log(1 + bs / 10000);
/* harga API sudah disesuaikan desimal; id bin = log(harga mentah) / log(1 + bin step) */
const activeId = (price, bs, dx, dy) => Math.round(Math.log(price / Math.pow(10, dx - dy)) / step(bs));
function decodeBins(b64) {
  const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  if (u.length < HEAD + PER * SIZE) throw new Error('ukuran bin array tidak dikenal');
  const v = new DataView(u.buffer), index = Number(v.getBigInt64(8, true)), out = [];
  for (let i = 0; i < PER; i++) { const o = HEAD + i * SIZE; out.push({ id: index * PER + i, x: Number(v.getBigUint64(o, true)), y: Number(v.getBigUint64(o + 8, true)) }); }
  return out;
}
/* W = TVL / kepadatan likuiditas (USD per satuan log harga) di sekitar harga, dalam jarak +-1 gerak harian.
   shortcut: potret sesaat; LP lain bisa memindah likuiditas. Jurnal di tab Akurasi menguji dampaknya. */
async function liquidityWidth(P, sig, call) {
  const c = P.chain, st = step(c.bs), id = activeId(c.price, c.bs, c.dx, c.dy), half = Math.min(Math.max(8, Math.round(sig / st)), 200);
  const lo = arrayOf(id - half), hi = arrayOf(id + half), idx = []; for (let i = lo; i <= hi; i++) idx.push(i);
  const keys = await Promise.all(idx.map(i => binArrayPda(P.addr, i)));
  const r = await call('getMultipleAccounts', [keys, { encoding: 'base64' }]);
  let usd = 0; ((r && r.value) || []).forEach(a => {
    if (a && a.data && a.owner === PROGRAM) decodeBins(a.data[0]).forEach(b => {
      if (Math.abs(b.id - id) <= half) usd += (b.x / Math.pow(10, c.dx) * Math.pow(1 + c.bs / 10000, b.id) * Math.pow(10, c.dx - c.dy) + b.y / Math.pow(10, c.dy)) * c.yUsd;
    });
  });
  if (!(usd > 0)) throw new Error('bin kosong');
  return { W: P.s.tvl / (usd / ((2 * half + 1) * st)), usd };
}
/* bin array yang belum pernah dibuat di rentang ini: biayanya hangus */
async function missingArrays(P, rawMin, rawMax, call) {
  const c = P.chain, a = arrayOf(activeId(rawMin, c.bs, c.dx, c.dy)), b = arrayOf(activeId(rawMax, c.bs, c.dx, c.dy)), idx = []; for (let i = a; i <= b && idx.length < 100; i++) idx.push(i);
  const r = await call('getMultipleAccounts', [await Promise.all(idx.map(i => binArrayPda(P.addr, i))), { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]);
  return r.value.filter(x => !x).length;
}
const api = { PROGRAM, b58dec, b58enc, onCurve, binArrayPda, activeId, arrayOf, decodeBins, liquidityWidth, missingArrays, step };
root.LPC = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
