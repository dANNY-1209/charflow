@echo off
setlocal
cd /d "%~dp0"
title CharFlow

echo ============================================
echo   CharFlow  -  starting...
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js first:
  echo   https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\electron" (
  echo First run: installing dependencies ^(only once^)...
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] npm install failed. See messages above.
    pause
    exit /b 1
  )
)

echo Launching app...
call npm start

echo.
echo App closed. ^(exit code %errorlevel%^)
pause
endlocal
