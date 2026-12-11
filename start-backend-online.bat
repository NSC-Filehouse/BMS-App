@echo off
call "%~dp0startapp.bat" backend
exit /b %ERRORLEVEL%
