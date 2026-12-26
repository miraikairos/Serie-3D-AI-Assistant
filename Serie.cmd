@echo off
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found on PATH. Open your usual development terminal or install Node.js.
  pause
  exit /b 1
)
start "Serie launcher" /min node.exe "%~dp0desktop\launcher.cjs"
