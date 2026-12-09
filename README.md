# Web Sinkron Excel & Foto InDesign

Cocokkan nama pada file Excel/CSV dengan nama file foto di folder, lalu unduh file Data Merge (`.txt` atau `.csv`) untuk Adobe InDesign. Kolom foto diawali `@` agar InDesign membacanya sebagai gambar.

## Struktur project

```text
.
├── index.html
├── css/
│   └── style.css
├── js/
│   ├── app.js
│   └── eye-tracker.js
└── assets/
    ├── foto-kosong.jpg
    └── foto-kosong-thumb.jpg
```

## Cara menjalankan

Sajikan folder ini dengan static web server apa pun. Contoh:

```bash
python3 -m http.server 8000
```

Lalu buka `http://localhost:8000`. Tidak ada proses build.

## Fitur

- Baca file Excel/CSV, lalu pilih sheet dan kolom nama.
- Baca foto dari folder beserta subfoldernya, atau pilih file foto satu per satu.
- Cocokkan nama secara otomatis, tampilkan saran untuk nama yang mirip, dan sediakan pemasangan manual.
- Lihat pratinjau foto dan perbesar untuk memeriksa detailnya.
- Gunakan template foto kosong 4000 × 6000 px atau gambar pengganti buatan sendiri untuk baris yang belum cocok.
- Atur path foto, pemisah path, format file, nama kolom foto, dan nama file hasil.
- Semua file diproses langsung di browser dan tidak diunggah ke server.
- Player radio iSWARA 9 kota (Makassar, Jakarta, Bandung, Jogja, Medan, Banjarmasin, Semarang, Surabaya, Palembang) yang bisa diganti-ganti, dengan stasiun favorit dan volume tersimpan di perangkat.
- Tutorial tooltip 10 langkah untuk kunjungan pertama: eye tracker menjelaskan dengan teks singkat yang diketik, Excel dummy 10 guru dan 8 foto dummy dimasukkan berurutan per langkah (setelah teks langkahnya selesai diketik), contoh status cocok persis 100%/mirip typo 92%/belum cocok disorot per baris, pengaturan Data Merge dipandu dari atas ke bawah termasuk foto pengganti, file contoh diunduh otomatis di langkah export, lalu data dummy dibersihkan; tombol Lewati sederhana menghapus dummy, klik di luar tidak bisa mengakses halaman, kartu tooltip diam tetap di bawah tengah layar (tombol tidak berpindah) dan fitur yang dijelaskan digeser ke atas kartu. Bisa diulang lewat tombol "Lihat tutorial".
- Indikator loading pixel-grid saat membaca Excel/folder foto, mencocokkan nama, menyambung radio, dan saat data belum lengkap.

© DuxyDux 2026
