# Aplikasi desktop Photobooth (macOS Intel)

Branch `claude/electron-macos-intel` membungkus kiosk menjadi **Photobooth.app** (Electron).
Satu app berisi semuanya:

- tampilan kiosk (hasil `vite build`),
- server kamera (`server/camera-bridge.js`) yang berjalan di dalam app,
- **gphoto2 + libgphoto2 yang sudah dibundel**, jadi Mac kiosk **tidak perlu Homebrew**.

Branch lama (`claude/sharp-tesla-9wcs6u`, mode browser + `npm run camera`) tetap bisa dipakai.

## Mengunduh installer

Installer dibuat otomatis oleh GitHub Actions (workflow **Build macOS Intel installer**)
setiap ada push ke branch ini.

1. Buka tab **Actions** di repo GitHub → pilih run terbaru yang hijau.
2. Di bagian **Artifacts**, unduh **Photobooth-macos-intel** (zip berisi `.dmg` dan `.zip`).
3. Buka `Photobooth-<versi>-mac-x64.dmg`, seret **Photobooth** ke **Applications**.

Untuk rilis resmi, buat tag versi. Workflow akan membuat **GitHub Release** berisi installer:

```bash
git tag v0.1.0
```

```bash
git push origin v0.1.0
```

Build juga bisa dijalankan manual: Actions → Build macOS Intel installer → **Run workflow**.

## Membuka pertama kali (macOS 15)

App belum ditandatangani dengan Apple Developer ID, jadi macOS menahannya saat pertama dibuka:

1. Buka Photobooth dari Applications. Muncul peringatan, tekan **Done**.
2. Buka **System Settings → Privacy & Security**, gulir ke bawah, tekan **Open Anyway** di
   baris Photobooth, lalu konfirmasi dengan password.

Alternatif lewat Terminal (sekali saja):

```bash
xattr -dr com.apple.quarantine /Applications/Photobooth.app
```

Saat pertama jalan, macOS juga menanyakan izin **Kamera** (untuk mode webcam). Pilih **Allow**.

## Pemakaian

- App terbuka **layar penuh**. Keluar layar penuh: menu **Photobooth → Layar Penuh** atau `Ctrl+Cmd+F`.
  Tutup app: `Cmd+Q` (live view kamera dihentikan dengan rapi).
- Pilih sumber kamera di **Panel Admin → Tes Perangkat → Sumber Kamera**.
  Setelan dan riwayat sesi tersimpan di app, terpisah dari versi browser.
- **Foto asli resolusi penuh** tersimpan di `~/Pictures/Photobooth`
  (menu **Photobooth → Buka Folder Foto Asli**).
- **Cetak tanpa dialog**: setelah foto selesai dikomposisi, app langsung mencetak ke
  **printer default macOS** dengan ukuran kertas 4×6 in, tanpa jendela dialog cetak. Jadikan Epson sebagai printer default
  (System Settings → Printers & Scanners → Default printer) dan pastikan ukuran 4×6 borderless
  tersedia di driver.
- Layar tidak akan tidur selama app terbuka.

Persiapan kamera (mode M, JPEG, fokus manual, dummy battery) sama seperti di
[kamera-dslr-macos.md](kamera-dslr-macos.md), kecuali **tidak perlu** `brew install` dan
**tidak perlu** `npm run camera`.

## Untuk developer

```bash
npm install
```

Menjalankan app dari source (memakai gphoto2 dari Homebrew, atau `vendor/gphoto2` kalau ada):

```bash
npm run app
```

Membuat bundel gphoto2 dan installer secara lokal di Mac Intel:

```bash
npm run bundle:gphoto2
```

```bash
npm run dist:mac
```

Hasilnya di folder `release/`.

### Cara kerja bundel gphoto2

`scripts/bundle-gphoto2-macos.sh` mengambil gphoto2 dari Homebrew, menyalin semua library
yang dibutuhkan ke `vendor/gphoto2/lib`, mengubah referensinya menjadi
`@executable_path/../lib/` (pakai `dylibbundler`), lalu menandatangani ulang secara ad hoc.
Driver kamera (`camlibs`) dan port (`iolibs`) ditunjuk lewat variabel `CAMLIBS` dan `IOLIBS`
saat app menjalankan gphoto2. Script gagal kalau masih ada referensi ke Homebrew, dan CI
mengecek ulang bundel di dalam app dengan Homebrew libgphoto2 disembunyikan.

### Catatan CI

- Runner: `macos-15-intel`, supaya semua binary x86_64 dan cocok untuk macOS 15 Intel.
- Bundel gphoto2 di-cache; hanya dibangun ulang kalau script bundel berubah.
  Untuk memaksa build ulang, naikkan akhiran `-v1` pada key cache di workflow.
- Menit runner macOS di repo privat dihitung 10× lebih mahal. Push yang hanya mengubah
  `docs/` atau file `.md` tidak memicu build.

### Lisensi

libgphoto2 berlisensi LGPL-2.1 dan program `gphoto2` GPL-2.0; teks lisensinya ikut di
`Photobooth.app/Contents/Resources/gphoto2/licenses`. Kalau app dibagikan ke pihak lain,
sertakan juga tautan source: https://github.com/gphoto/libgphoto2 dan https://github.com/gphoto/gphoto2.
