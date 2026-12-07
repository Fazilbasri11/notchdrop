@echo off
title NotchDrop — Windows Dynamic Island
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [NotchDrop] Node.js belum terpasang.
  echo Silakan install Node.js LTS dari https://nodejs.org lalu jalankan file ini lagi.
  pause
  exit /b 1
)

if not exist "node_modules\electron" (
  echo [NotchDrop] Memasang dependensi pertama kali...
  call npm install
  if %errorlevel% neq 0 (
    echo [NotchDrop] Gagal install dependensi.
    pause
    exit /b 1
  )
)

echo [NotchDrop] Menjalankan Windows Dynamic Island Notch...
start "" /b npm start
exit /b 0
