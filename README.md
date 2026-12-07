# NotchDrop — Windows Dynamic Island AirDrop-Speed Transfer

Dynamic Island notch bergaya **Glassmorphism** untuk Windows (seperti MacBook Dynamic Island) yang memungkinkan transfer **banyak foto & file secara super cepat** dari iPhone / iPad / Mac ke laptop Windows lewat **Wi-Fi LAN langsung (tanpa Bluetooth, tanpa install aplikasi di iPhone)**.

## Fitur Utama

- **Windows Dynamic Island Notch (Glassmorphism UI)**: Pill melayang di atas tengah layar Windows, selalu di atas (*always-on-top*), transparan di luar pill (*click-through*), dan mengembang mulus dengan animasi spring saat diklik.
- **Klik Notch → Keluar Barcode QR**: QR Code kontras tinggi dibuat lokal dengan token sesi unik yang aman dan bisa di-refresh kapan saja.
- **Scan Kamera iPhone / Apple (Tanpa Install App)**: Arahkan kamera iPhone ke QR Code → buka tautan di Safari → langsung terhubung ke laptop Windows.
- **Pilih Banyak Foto & File Sekaligus**: Mendukung multi-pilih foto/video dari galeri iPhone (HEIC, JPG, PNG, MOV, MP4) maupun dokumen dari app Files, lengkap dengan preview thumbnail dan tombol tambah/hapus sebelum kirim.
- **Transfer Super Cepat Wi-Fi LAN (Bukan Bluetooth)**: Menggunakan streaming binary HTTP paralel (3 stream simultan dengan TCP `NoDelay`, langsung tulis ke disk tanpa buffer RAM), mencapai kecepatan Wi-Fi lokal **50–100+ MB/s** — jauh lebih cepat dari Bluetooth.
- **Real-Time Progress & Auto-Save**: Notch Windows langsung menampilkan status *iPhone Terhubung*, progress ring live, kecepatan MB/s, dan daftar foto yang diterima (lengkap dengan thumbnail & tombol buka folder). Semua file tersimpan otomatis di `Downloads\NotchDrop`.
- **Shortcut & System Tray**: Tekan `Ctrl+Shift+D` kapan saja untuk buka/tutup QR Notch, atau klik ikon NotchDrop di System Tray Windows.

## Cara Pakai di Windows

### Opsi 1 — Jalankan Langsung (Paling Cepat)
Pastikan sudah terpasang [Node.js LTS](https://nodejs.org/) (v20+), lalu:

```bash
git clone https://github.com/Fazilbasri11/notchdrop.git
cd notchdrop
```

Klik dua kali **`start-notchdrop.bat`** (atau jalankan di terminal):

```bash
npm install
npm start
```

### Opsi 2 — Download File `.exe` Siap Pakai
Buka tab **Actions** di repositori GitHub ini → pilih workflow **Test & Build Windows Executable** terbaru → unduh artifact **`NotchDrop-Windows-x64`** (berisi portable `.exe` dan installer).

### Tips Koneksi Wi-Fi / Firewall di Windows
1. Pastikan **iPhone dan laptop Windows berada di Wi-Fi yang sama** (atau aktifkan **Hotspot Seluler** di iPhone/Windows — koneksi langsung via hotspot juga super kencang seperti AirDrop!).
2. Jika iPhone tidak bisa membuka halaman QR saat pertama kali mencoba, klik kanan **`allow-firewall.bat`** lalu pilih **Run as administrator** untuk membuka port TCP `47821` di Windows Defender Firewall.
3. Jika laptop memiliki beberapa adapter jaringan (misal WSL, VMware, VPN, Wi-Fi), pilih adapter **Wi-Fi / Hotspot** langsung dari dropdown jaringan di dalam notch.

## Alur Penggunaan

1. Jalankan NotchDrop → notch glassmorphism muncul di bagian atas tengah layar Windows.
2. **Klik notch** → panel mengembang menampilkan **Barcode QR**.
3. Buka **Kamera iPhone** dan **scan barcode QR**.
4. Tap **Pilih Foto & Video** (atau **Pilih Dokumen / Semua File**), pilih satu atau banyak foto sekaligus.
5. Tap **Kirim** → file mengalir langsung ke laptop Windows lewat Wi-Fi LAN.
6. File otomatis masuk ke folder `Downloads\NotchDrop` dan langsung terlihat di tab **Diterima** pada notch.

## Pengembangan & Pengujian

```bash
# Jalankan seluruh automated test (unit, integrasi, multi-file concurrent upload, SSE, integritas SHA-256)
npm test

# Jalankan server saja + preview Notch di browser (http://127.0.0.1:47821/notch/)
npm run server

# Build installer & portable .exe untuk Windows
npm run build:win
```

## Arsitektur

```text
src/
├── main/
│   ├── main.js            # Electron overlay window (transparent, click-through, always-on-top, tray)
│   └── preload.js         # ContextBridge IPC aman
├── server/
│   ├── network.js         # Auto-deteksi IP Wi-Fi/Hotspot LAN terbaik (mengabaikan WSL/VPN/virtual NIC)
│   ├── storage.js         # Sanitasi nama file Windows, anti path-traversal, atomic rename
│   ├── transferServer.js  # HTTP streaming server, QR generator, SSE real-time, token auth
│   └── cli.js             # Runner server standalone untuk preview & testing
├── renderer/              # UI Windows Dynamic Island Notch (Glassmorphism)
└── mobile/                # Web App pengirim iPhone/Safari (tanpa dependensi eksternal)
```
