@echo off
cd /d "%~dp0"
start "" http://localhost:5003
.venv\Scripts\python app.py
pause
