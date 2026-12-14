@echo off
setlocal DisableDelayedExpansion

rem Keep npm and all inherited Node processes in this window on the same title.
set "BMS_CONSOLE_TITLE=%~1"
title %BMS_CONSOLE_TITLE%
cd /d "%~dp0..\apps\%~2"
if errorlevel 1 exit /b 1

rem NODE_OPTIONS treats backslashes as escapes inside quotes. Use forward slashes
rem and preserve existing options, including when the project path contains spaces.
set "BMS_TITLE_PRELOAD=%~dp0console-title.cjs"
set "BMS_TITLE_PRELOAD=%BMS_TITLE_PRELOAD:\=/%"
set "NODE_OPTIONS=%NODE_OPTIONS% --require="%BMS_TITLE_PRELOAD%""
if /i "%~2"=="backend" goto backend
if /i not "%~2"=="frontend" exit /b 1
rem Read the same NODE_ENV as the backend, without exporting its credentials.
set "BMS_FRONTEND_MODE="
for /f "delims=" %%M in ('node -e "require('dotenv').config({path:'../backend/.env'});console.log(process.env.NODE_ENV==='production'?'production':'development')"') do set "BMS_FRONTEND_MODE=%%M"
if not defined BMS_FRONTEND_MODE exit /b 1
if /i not "%BMS_FRONTEND_MODE%"=="production" goto dev
call npm run build
if errorlevel 1 exit /b 1
node.exe server/server.js
goto finished

:backend
node.exe --openssl-legacy-provider src/index.js
goto finished

:dev
call npm run dev
:finished
set "APP_EXIT_CODE=%ERRORLEVEL%"
title %BMS_CONSOLE_TITLE%
endlocal & exit /b %APP_EXIT_CODE%
