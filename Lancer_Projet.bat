@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "APP_TITLE=AI Bookmark Assistant"
title %APP_TITLE%

echo ========================================================
echo   %APP_TITLE%
echo ========================================================
echo.
echo [*] Projet pret.
exit /b 0
