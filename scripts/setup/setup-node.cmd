@echo off
rem ============================================================
rem  setup-node.cmd - Install/upgrade Node.js and npm (Windows)
rem  Requirements: node >= 24, npm >= 12
rem  No admin rights needed (installs to current user directory)
rem  Usage: double-click, or run: scripts\setup\setup-node.cmd [-Check]
rem ============================================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-node.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if "%EXIT_CODE%"=="0" (
    echo [i] Done. Open a NEW terminal and run: node -v ^&^& npm -v
) else (
    echo [x] Failed, please check the errors above.
)
pause
exit /b %EXIT_CODE%