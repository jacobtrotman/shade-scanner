@echo off
cd /d "%~dp0"
where py >nul 2>nul && (py -3 launch.py & goto :eof)
where python >nul 2>nul && (python launch.py & goto :eof)
echo Python 3 is required. Install it from https://www.python.org/downloads/ (tick "Add to PATH") and run this again.
pause
