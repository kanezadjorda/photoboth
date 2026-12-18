# Kamera Canon DSLR lewat USB (gphoto2) di macOS

> Memakai aplikasi desktop (Photobooth.app)? gphoto2 sudah dibundel di dalamnya; lihat
> [aplikasi-desktop-macos.md](aplikasi-desktop-macos.md). Langkah 1 dan 3 di bawah tidak perlu.

Mode ini memakai [libgphoto2](https://github.com/gphoto/libgphoto2) sebagai pengganti Canon EDSDK.
Kiosk mendapat **live view** dari kamera dan **foto resolusi penuh** langsung dari sensor,
bukan potongan frame video seperti mode webcam/HDMI capture.

```
Kamera Canon --USB--> npm run camera (server/camera-bridge.js, port 3001)
                          │  gphoto2 --capture-movie        → live view MJPEG
                          │  gphoto2 --capture-image-and-download → foto asli
                          ▼
                 Vite (port 3000) proxy /api/camera → browser kiosk
```

## 1. Pasang gphoto2 (sekali saja)

Butuh [Homebrew](https://brew.sh). Di Terminal:

```bash
brew install gphoto2
```

Cek kamera terdeteksi (kamera menyala, kabel USB terpasang):

```bash
killall -9 ptpcamerad; gphoto2 --auto-detect
```

Harus muncul nama kamera, misalnya `Canon EOS 600D   usb:020,007`.

## 2. Siapkan kamera

- Mode **M** (manual) supaya eksposur konsisten; atur ISO, aperture, shutter sendiri.
- Kualitas gambar **JPEG** (atau RAW+JPEG). Kalau hanya RAW, server menolak karena butuh JPEG.
- Fokus: AF one-shot bisa gagal di ruangan gelap. Untuk photobooth, paling aman fokuskan
  sekali lalu pindah lensa ke **MF**.
- Dummy battery (adaptor AC) dan matikan **auto power off**.
- Tutup **Photos, Image Capture, EOS Utility, Canon EOS Webcam Utility**: kamera hanya bisa
  dipakai satu aplikasi sekaligus.

## 3. Jalankan

Dua jendela Terminal di folder proyek:

```bash
npm run camera
```

```bash
npm run dev
```

Lalu buka Panel Admin → **Tes Perangkat** → **Sumber Kamera** → pilih
**Canon DSLR via USB (gphoto2, resolusi penuh)**. Live view harus muncul dan status
menampilkan model kamera.

## Cara kerja dan catatan

- macOS menjalankan `ptpcamerad` yang otomatis "merebut" kamera setiap kali dicolok.
  Server mematikannya tepat sebelum memakai kamera; ini normal.
- Saat memotret, live view berhenti sebentar (layar menampilkan "TAHAN POSE..."),
  kamera memotret, foto diunduh, lalu live view jalan lagi. Jeda total sekitar 1–3 detik,
  tergantung model kamera dan ukuran file.
- Foto asli resolusi penuh disimpan di folder `captures/` (bisa diganti dengan `PHOTO_DIR`).
  Sesi kiosk menyimpan salinan yang diperkecil ke sisi panjang 1920 px, sudah lebih dari cukup
  untuk slot cetak 300 DPI.
- Kalau server kamera mati atau kamera tidak terdeteksi, kiosk otomatis kembali ke webcam
  dan menampilkan peringatan kuning.
- Kalau jepretan gagal (misalnya gagal fokus), muncul pesan merah dan tamu tinggal menekan
  tombol foto lagi.

## Pengaturan lewat environment variable

| Variabel | Default | Fungsi |
|---|---|---|
| `CAMERA_BRIDGE_PORT` | `3001` | Port server kamera (Vite memakai nilai yang sama untuk proxy) |
| `PHOTO_DIR` | `./captures` | Folder foto asli |
| `GPHOTO2_BIN` | `gphoto2` | Lokasi program gphoto2 |
| `GPHOTO2_CAPTURE_TARGET` | (tidak diubah) | `0` = RAM kamera (tanpa kartu SD), `1` = kartu memori |

Contoh menyimpan foto ke Google Drive:

```bash
PHOTO_DIR="$HOME/Google Drive/Photobooth-Event-2026" npm run camera
```

## Masalah umum

| Gejala | Penyebab / solusi |
|---|---|
| "Server kamera tidak berjalan" | `npm run camera` belum dijalankan |
| "gphoto2 belum terpasang" | `brew install gphoto2` |
| "Kamera sedang dipakai aplikasi lain" / *Could not claim the USB device* | Tutup Photos / Image Capture / EOS Utility, cabut-colok USB |
| "Kamera gagal fokus" | Tambah cahaya, atau fokus sekali lalu pindah ke MF |
| Live view hitam | Cek layar kamera tidak sedang di menu; matikan-nyalakan kamera lalu tekan tombol restart (↻) |
