@echo off
title CERDAS CERMAT ARENA - MODE HARI-H (PRODUCTION)
cd /d "%~dp0"

echo ====================================================
echo   CERDAS CERMAT ARENA - MODE HARI-H (PRODUCTION)
echo ====================================================
echo.

if not exist "node_modules" (
    echo Menginstall paket terlebih dahulu...
    call npm install
    echo.
)

if exist ".next" (
    echo Membersihkan cache lama...
    rmdir /s /q ".next" 2>nul
)

echo Membangun versi produksi agar paling cepat dan stabil...
call npm run build
if errorlevel 1 (
    echo.
    echo [ERROR] Gagal build aplikasi. Periksa pesan error di atas.
    pause
    exit /b 1
)

echo.
echo Browser akan otomatis terbuka ke http://localhost:3000
echo JANGAN TUTUP JENDELA HITAM INI SELAMA LOMBA BERLANGSUNG!
echo.

start "" /b cmd /c "ping -n 5 127.0.0.1 >nul & start http://localhost:3000"
call npm start
pause
