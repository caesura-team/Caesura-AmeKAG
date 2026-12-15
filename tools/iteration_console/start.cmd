@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not exist "dist\index.html" (
    call npm.cmd ci --no-audit --no-fund
    if errorlevel 1 goto failed
    call npm.cmd run build
    if errorlevel 1 goto failed
)
python.exe -B console.py serve --open
if errorlevel 1 goto failed
popd
exit /b 0

:failed
echo Caesura could not start. Check Python, Git, Node.js and port 4179.
popd
pause
exit /b 1
