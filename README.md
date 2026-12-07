# Web Sinkron Excel & Foto InDesign

Web tool untuk menyamakan nama pada file Excel/CSV dengan nama file foto dalam folder, lalu menghasilkan file Data Merge (`.txt` tab-delimited atau `.csv`) untuk Adobe InDesign dengan kolom `@Foto`.

## Struktur project

```text
.
├── index.html
├── css/
│   └── style.css
├── js/
│   └── app.js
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

- Membaca Excel/CSV dan memilih sheet serta kolom nama.
- Memilih folder foto termasuk subfolder.
- Pencocokan nama persis, toleran perbedaan kapital/spasi, saran nama mirip, dan pemasangan manual.
- Pratinjau foto ringan dan pop-up foto dengan zoom.
- Template foto kosong bawaan 4000 × 6000 px atau upload gambar pengganti sendiri.
- Output Data Merge InDesign dengan pilihan format path foto.
- Pemrosesan file Excel dan foto berjalan lokal di browser.

© DuxyDux 2026
