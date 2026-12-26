# Jangkau

Simulator jaringan transportasi umum Kuala Lumpur. Pilih satu titik, lalu lihat sejauh mana orang bisa pergi naik kereta dan bus dalam 10 sampai 60 menit. Tutup satu jalur, ubah selang keberangkatannya, atau gambar jalur baru, dan peta menunjukkan wilayah yang jadi tidak terjangkau.

Demo: https://jangkau-indol.vercel.app (tanpa daftar)

Contoh: dari KL Sentral pukul 08.00, wilayah yang terjangkau dalam 45 menit seluas 235 km². Tanpa jalur Kelana Jaya tinggal 162 km².

![Peta tanpa jalur Kelana Jaya: wilayah yang tidak lagi terjangkau diarsir merah](docs/jangkau.webp)

## Menjalankan

Perlu Node.js 24+. Tanpa `DATABASE_URL`, skenario disimpan di PostgreSQL tertanam (PGlite) dalam folder `.data`.

```sh
npm install
npm run build
npm start
```

Buka http://localhost:4300. Untuk server PostgreSQL, isi `DATABASE_URL` lalu jalankan `npm run migrasi`.

## Cara kerja

**Mesin rute** ([raptor.ts](src/engine/raptor.ts)). Implementasi [RAPTOR](https://i11www.iti.kit.edu/extra/publications/dpw-rbptr-12.pdf) untuk 6.406 halte dan 11.689 perjalanan. Dua belas waktu berangkat dalam satu jam dihitung sekaligus dari yang paling akhir, sehingga hasil yang sudah ada dipakai lagi. Kode yang sama berjalan di Web Worker dan di server.

**Median, bukan jadwal terbaik** ([reach.ts](src/engine/reach.ts)). Satu waktu berangkat bisa kebetulan pas dengan kereta yang lewat. Angka di peta adalah median dari dua belas waktu berangkat, jadi waktu menunggu ikut terhitung.

**Jalan kaki tidak bersambung.** Waktu tiba dengan kendaraan disimpan terpisah dari waktu tiba dengan jalan kaki. Kalau digabung, orang bisa "berjalan" dari halte ke halte melebihi batas 15 menit.

**Peta** ([map.ts](src/client/map.ts)). Bidang waktu 461 × 540 petak dikirim ke WebGL sebagai tekstur, lalu garis batas dihitung per piksel. Menggeser batas menit tidak memicu hitungan rute ulang. Tidak ada peta dasar: bentuk kotanya datang dari jalur bus.

**Skenario adalah daftar operasi** ([store.ts](src/server/store.ts), [sync.ts](src/client/sync.ts)). Server yang memberi nomor urut, dengan baris skenario dikunci selama penyimpanan. Perubahan langsung tampil di layar, lalu disusun ulang di atas operasi orang lain yang sudah tercatat. Setiap operasi punya id sendiri, sehingga aman dikirim ulang setelah koneksi putus. Urungkan berarti menambah operasi kebalikan, bukan menghapus riwayat.

**Dua tautan.** Tautan ubah membawa kunci di bagian `#`, yang tidak ikut terkirim saat halaman dibuka. Database hanya menyimpan sidik SHA-256 dari kunci itu.

## Kecepatan

Diukur di satu laptop Windows dengan `npm run ukur` (median):

| Hitungan | Waktu |
| --- | --- |
| RAPTOR, satu waktu berangkat | 1,4 ms |
| RAPTOR, dua belas waktu berangkat | 11,1 ms |
| Bidang waktu lengkap saat titik awal digeser | 6,5 ms |
| Bidang waktu lengkap setelah titik awal dilepas | 90,8 ms |

## Tes

`npm test` menjalankan 18 tes. Yang paling penting:

- Hasil RAPTOR dibandingkan dengan pencarian menyeluruh yang ditulis terpisah, di 4.000 jaringan acak.
- Tiga klien dengan jaringan yang sering putus mengubah skenario yang sama dan harus berakhir di keadaan yang sama.
- 40 penyimpanan serentak mendapat nomor urut tanpa celah. Tes ini baru berarti di server PostgreSQL, karena PGlite hanya punya satu koneksi. CI menjalankan keduanya.

## Yang belum diperhitungkan

- Sungai, rel, dan jalan tol yang menghalangi pejalan kaki. Jarak jalan kaki adalah garis lurus dikali 1,3.
- Kemacetan dan keterlambatan. Yang dipakai adalah jadwal, bukan posisi kendaraan.
- Kereta KTM dan ERL, karena tidak ada di data yang dipakai.
- Jumlah penduduk. "Dampak ke seluruh kota" menghitung luas wilayah, bukan jumlah orang.

## Data dan lisensi

Jadwal: Prasarana Malaysia lewat [data.gov.my](https://developer.data.gov.my/realtime-api/gtfs-static), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.id), diolah ulang. Rinciannya di [data/SUMBER.md](data/SUMBER.md). Proyek ini tidak terkait dengan Prasarana maupun RapidKL.
