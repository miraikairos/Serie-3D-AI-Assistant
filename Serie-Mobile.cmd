@echo off
cd /d "%~dp0"
node "%~dp0desktop\mobile-gateway.cjs"
if errorlevel 1 pause
