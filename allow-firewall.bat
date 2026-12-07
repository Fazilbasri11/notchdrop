@echo off
:: Membuka port TCP 47821 di Windows Defender Firewall agar iPhone bisa terhubung cepat via Wi-Fi LAN
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Meminta izin Administrator untuk membuka port Firewall Wi-Fi...
  powershell -Command "Start-Process '%~f0' -Verb RunAs"
  exit /b 0
)

netsh advfirewall firewall delete rule name="NotchDrop Wi-Fi Transfer" >nul 2>&1
netsh advfirewall firewall add rule name="NotchDrop Wi-Fi Transfer" dir=in action=allow protocol=TCP localport=47821 profile=private,public
echo.
echo [OK] Port 47821 berhasil dibuka di Windows Firewall!
echo Sekarang iPhone dapat scan QR dan kirim foto langsung lewat Wi-Fi LAN.
pause
