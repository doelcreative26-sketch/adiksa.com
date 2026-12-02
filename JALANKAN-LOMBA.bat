@echo off
title CERDAS CERMAT ARENA - SERVER
cd /d "%~dp0"

echo ====================================================
echo   CERDAS CERMAT ARENA - MENYALAKAN SERVER...
echo ====================================================
echo.

if not exist "node_modules" (
    echo Folder node_modules belum ada. Menginstall paket dulu...
    call npm install
    echo.
)

echo Browser akan otomatis terbuka ke http://localhost:3000
echo JANGAN TUTUP JENDELA HITAM INI SELAMA APLIKASI DIPAKAI!
echo Untuk mematikan server: tekan Ctrl+C lalu ketik Y dan Enter.
echo.

start "" /b cmd /c "ping -n 6 127.0.0.1 >nul & start http://localhost:3000"
call npm run dev
pause
