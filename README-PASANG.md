# Pemandu LP v3

Web app (PWA) untuk menilai pool Meteora DLMM dan menyusun rencana LP. Hanya membaca data: tidak menyentuh private key dan tidak bisa membuka posisi.

## Pasang di GitHub Pages
1. Timpa semua berkas di repo ini dengan yang baru, commit ke `main`.
2. Tunggu 1 sampai 2 menit, buka alamat aplikasinya, lalu tutup dan buka sekali lagi supaya versi lama di cache terganti.
3. **Atur, Tes koneksi.** Dua baris harus "Baik". Kalau "Bin asli on-chain" gagal, buat kunci gratis di helius.dev dan tempel alamat RPC-nya.

`proxy.php` hanya dipakai kalau aplikasi ditaruh di server PHP sendiri.

## Isi
- `model.js` perkiraan fee, gerak harga, dan hasil bersih (tab Sinyal)
- `chain.js` pembaca bin asli lewat RPC
- `engine.js` matematika posisi, aturan risiko, model memecoin
- `api.js` data Meteora dan RPC, `app.js` tampilan
- `uji/` data asli 10 pool x 72 hari dan uji modelnya: `node uji/uji.js`

Data tersimpan di HP. Bukan saran keuangan.
