@echo off
setlocal
set "PROJECT_DIR=%~dp0"
cd /d "%PROJECT_DIR%app_electron"
echo Launching the source version without packaging.
echo Data directory: "%PROJECT_DIR%data"
echo.
call npm.cmd start
set "APP_EXIT=%ERRORLEVEL%"
if not "%APP_EXIT%"=="0" echo The application exited with code %APP_EXIT%.
echo.
echo Press any key to close this window.
pause >nul
exit /b %APP_EXIT%
