@echo off
setlocal
REM One-click launcher for PisarIO installer and updater (no Administrator rights required)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-or-update.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Update failed with exit code %EXIT_CODE%.
    pause
    exit /b %EXIT_CODE%
)
echo.
echo Done. Press any key to close...
pause >nul
exit /b 0
