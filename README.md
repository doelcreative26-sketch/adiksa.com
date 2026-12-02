# Cerdas Cermat Arena (Next.js + Socket.IO + LAN)

Aplikasi web lomba cerdas cermat *real-time* untuk 1 ruangan (jaringan lokal/LAN tanpa bergantung pada internet).

## Struktur Turnamen & Aturan
- **5 Kelompok** (@ 5 orang, 1 perangkat bel per meja/kelompok):
  - **Sesi 1 (3 Kelompok):** 1 pemenang lolos ke Final, 2 kalah masuk Sesi 3.
  - **Sesi 2 (2 Kelompok):** 1 pemenang lolos ke Final, 1 kalah masuk Sesi 3.
  - **Sesi 3 (3 Kelompok kalah):** 1 pemenang lolos ke Final.
  - **Grand Final (3 Kelompok):** Memperebutkan **Juara 1, Juara 2, dan Juara 3**.
  - **Tie-Breaker:** Khusus kelompok dengan skor seri.
- **Babak Giliran & Lempar:**
  - Bergantian memutar antar peserta sesi.
  - Pemilik giliran: Benar `+100`, Setengah `+50` (soal selesai), Salah/Habis `15s` → `0`.
  - **1x Lempar Rebutan:** Kelompok lain berebut bel. Timer `15 detik`, Benar `+50`, Salah `-25`.
- **Babak Adu Cepat:**
  - Bel langsung aktif (boleh potong bacaan soal & video; video **Auto-Pause** saat dipotong).
  - Timer tunggu bel `10 detik` (dinyalakan operator setelah selesai baca soal).
  - Timer jawab setelah bel bunyi `15 detik`.
  - Benar `+100`, Setengah `+50`, Salah `-100`.
  - **Maksimal 1x Rebound** (jika soal video, otomatis **Auto-Resume** saat rebound dibuka).

---

## Cara Menjalankan Pertama Kali

1. Buka terminal (CMD / PowerShell) di folder proyek ini, lalu pasang dependensi:
   ```bash
   npm install
   ```

2. Untuk uji coba / persiapan soal:
   ```bash
   npm run dev
   ```

3. Untuk hari-H lomba (mode produksi lebih cepat & stabil):
   ```bash
   npm run build
   npm start
   ```

Server akan menampilkan alamat IP lokal LAN di terminal, misalnya `http://192.168.1.10:3000`.

---

## Pembagian Layar Saat Acara
- **`/`** — Portal utama & info IP LAN
- **`/admin`** — Input bank soal (Teks, Gambar, Video lokal) & pengaturan 5 kelompok + PIN
- **`/screen`** — Layar Proyektor (jangan lupa klik tombol **Klik Aktifkan Audio** satu kali di pojok kanan atas)
- **`/host`** — Kokpit Operator & Juri (kontrol soal, timer, lempar, rebound, log kecepatan bel, undo)
- **`/play`** — Dibuka di HP/tablet tiap kelompok (PIN default: `101` s/d `105`)

## Checklist Hari-H (1 Ruangan)
1. Gunakan **1 router Wi-Fi khusus lomba** (penonton tidak boleh terhubung ke Wi-Fi ini).
2. Di Windows laptop server, izinkan **Node.js / port `3000`** pada Windows Firewall (*Private Network*).
3. Matikan fitur *Sleep / Auto-Lock* di laptop server, proyektor, dan HP peserta.
4. Jalankan mode **Tes Bel (Soundcheck)** dari `/host` sebelum lomba dimulai.
