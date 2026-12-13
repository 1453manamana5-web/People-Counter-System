@echo off
setlocal
cd /d "%~dp0"
echo People Counter - http://127.0.0.1:4180/
node server.mjs
if errorlevel 1 pause
