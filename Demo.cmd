@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "node_exe=%ProgramFiles%\nodejs\node.exe"
if exist "runtime\node.exe" set "node_exe=%CD%\runtime\node.exe"
if not exist "%node_exe%" goto missing
if not exist "dist\server\index.js" goto missing
if not exist "dist\web\index.html" goto missing
if not exist "node_modules\fastify\package.json" goto missing
echo Zhuguang - local simulation
echo Open http://127.0.0.1:13026/ in your browser. Press Ctrl+C to stop.
if "%~1"=="--no-browser" (
    "%node_exe%" dist\server\index.js --demo
) else (
    "%node_exe%" dist\server\index.js --demo --open
)
set "result=%ERRORLEVEL%"
if not "%result%"=="0" pause
popd
exit /b %result%
:missing
echo The app has not been built. Install Node.js 24.14+ and follow README.md.
pause
popd
exit /b 1
