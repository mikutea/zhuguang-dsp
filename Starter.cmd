@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "ps=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%ps%" goto failed
"%ps%" -NoLogo -NoProfile -STA -ExecutionPolicy RemoteSigned -File "%~dp0scripts\windows\open.ps1" -Mode Starter
if not errorlevel 1 exit /b 0
:failed
echo Cannot open Zhuguang. See docs\quick-start.md. Check the archive's SHA-256 before trusting local files.
pause
exit /b 1
