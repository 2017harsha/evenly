@echo off
rem Double-click to run Evenly on this computer, then open http://localhost:3000
cd /d "%~dp0"
set "PATH=%~dp0..\..\Software\node-v26.15.0-win-x64;%PATH%"
if not exist node_modules call npm ci
start "" http://localhost:3000
call npm start
pause
