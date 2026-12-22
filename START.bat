@echo off
chcp 65001 >nul
title Agent Office
cd /d "%~dp0"

echo.
echo   ============================================
echo     AGENT OFFICE - Kantor Virtual AI
echo   ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [ERROR] Node.js belum terinstall.
  pause
  exit /b 1
)

echo   Menjalankan server di http://127.0.0.1:3100
echo   Tekan CTRL+C untuk berhenti.
echo.

start "" "http://127.0.0.1:3100"
node server.js
pause
