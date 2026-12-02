@echo off
cd /d "%~dp0"
echo ====================================================
echo   PASANG MESIN SUARA INDONESIA OFFLINE (PIPER TTS)
echo   Gratis, Tanpa API Key, Siap Pakai Saat Lomba!
echo ====================================================
echo.

if not exist "tools\piper" mkdir "tools\piper"

set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" set "PS_EXE=powershell"

echo [1/3] Mengunduh mesin suara Piper Windows...
"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -Command ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; ^
   $zip = Join-Path (Get-Location) 'tools\piper\piper_windows_amd64.zip'; ^
   if (-not (Get-ChildItem -Path 'tools\piper' -Filter 'piper.exe' -Recurse -ErrorAction SilentlyContinue)) { ^
     Invoke-WebRequest -Uri 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip' -OutFile $zip; ^
     Expand-Archive -LiteralPath $zip -DestinationPath 'tools\piper' -Force; ^
     Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue; ^
   }"
if errorlevel 1 (
  echo.
  echo [GAGAL] Tidak bisa mengunduh atau mengekstrak Piper. Pastikan internet aktif!
  pause
  exit /b 1
)

echo [2/3] Mengunduh suara natural Bahasa Indonesia (news_tts medium)...
"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -Command ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; ^
   if (-not (Test-Path 'tools\piper\id_ID-news_tts-medium.onnx') -or ((Get-Item 'tools\piper\id_ID-news_tts-medium.onnx').Length -lt 1000000)) { ^
     Invoke-WebRequest -Uri 'https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx' -OutFile 'tools\piper\id_ID-news_tts-medium.onnx'; ^
   }"
if errorlevel 1 (
  echo.
  echo [GAGAL] Tidak bisa mengunduh model suara .onnx. Pastikan internet aktif!
  pause
  exit /b 1
)

echo [3/3] Mengunduh konfigurasi model suara (.onnx.json)...
"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -Command ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; ^
   if (-not (Test-Path 'tools\piper\id_ID-news_tts-medium.onnx.json')) { ^
     Invoke-WebRequest -Uri 'https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx.json' -OutFile 'tools\piper\id_ID-news_tts-medium.onnx.json'; ^
   }"
if errorlevel 1 (
  echo.
  echo [GAGAL] Tidak bisa mengunduh file .onnx.json.
  pause
  exit /b 1
)

echo.
echo [SUKSES] Mesin suara Bahasa Indonesia siap dipakai 100%% OFFLINE!
echo Lokasi file: tools\piper\
echo Sekarang Anda bisa generate suara soal dari halaman /admin tanpa API Key.
echo.
pause
