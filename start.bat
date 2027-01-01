@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"

where node >nul 2>nul
if errorlevel 1 (
  echo Error: Node.js ^(v20+^) is required to launch SonorReel, but 'node' was not found on PATH. 1>&2
  echo Install Node.js from https://nodejs.org/ and try again. 1>&2
  echo %CMDCMDLINE% | find /i "/c" >nul && pause
  exit /b 1
)

node "%SCRIPT_DIR%\scripts\launch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo %CMDCMDLINE% | find /i "/c" >nul && pause
)

exit /b %EXIT_CODE%
