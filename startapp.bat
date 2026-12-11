@echo off
setlocal DisableDelayedExpansion

REM ==========================================================
REM BMS-App - Start Frontend + Backend (or one component)
REM - Opens a separate terminal window for each selected component
REM - Run this from the project root (where package.json is)
REM ==========================================================

REM Ensure we run from the folder where this .bat is located
cd /d "%~dp0"
if errorlevel 1 exit /b 1

set "BMS_COMPONENT=both"
if not "%~1"=="" set "BMS_COMPONENT=%~1"
if /i not "%BMS_COMPONENT%"=="both" if /i not "%BMS_COMPONENT%"=="frontend" if /i not "%BMS_COMPONENT%"=="backend" (
    echo Usage: startapp.bat [frontend^|backend^|both]
    exit /b 1
)

echo Starting BMS-App [%BMS_COMPONENT%]...
echo.

REM Stop the previous startapp consoles for the selected component(s).
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-dev-instances.ps1" -RepoPath "%~dp0." -Component "%BMS_COMPONENT%"
if errorlevel 1 (
    echo BMS-App wurde nicht gestartet. Bitte die obige Meldung pruefen.
    pause
    exit /b 1
)

REM --- Backend (Port 3091) ---
if /i "%BMS_COMPONENT%"=="frontend" goto frontend
start "BMS-App - Backend - Port 3091" cmd /d /k call "%~dp0scripts\start-app-console.bat" "BMS-App - Backend - Port 3091" backend
if errorlevel 1 exit /b 1
echo Backend:  http://localhost:3091/api
if /i "%BMS_COMPONENT%"=="backend" goto finished

:frontend
REM --- Frontend (Port 3090) ---
start "BMS-App - Frontend - Port 3090" cmd /d /k call "%~dp0scripts\start-app-console.bat" "BMS-App - Frontend - Port 3090" frontend
if errorlevel 1 exit /b 1
echo Frontend: http://localhost:3090/bms-app

:finished
echo.
echo Close the opened windows to stop the processes.
endlocal & exit /b 0
