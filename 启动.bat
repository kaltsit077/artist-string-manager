@echo off
rem React version launcher (app_react).
rem Double-click to start; same data folder as the old version.
setlocal
rem Use UTF-8 so Chinese paths and node output show correctly in the console.
chcp 65001 >nul
set "PROJECT_DIR=%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :no_node

if not exist "%PROJECT_DIR%app_react\scripts\start.cjs" goto :no_app
cd /d "%PROJECT_DIR%app_react"

echo Starting app_react ...
echo Data directory: "%PROJECT_DIR%data"
echo.
node scripts\start.cjs %*
set "APP_EXIT=%ERRORLEVEL%"
if not "%APP_EXIT%"=="0" goto :failed
exit /b 0

:failed
echo.
echo Startup failed with exit code %APP_EXIT%.
echo.
pause
exit /b %APP_EXIT%

:no_node
echo Node.js not found in PATH. Install Node.js 18+ first.
pause
exit /b 1

:no_app
echo app_react\scripts\start.cjs not found under "%PROJECT_DIR%".
pause
exit /b 1
