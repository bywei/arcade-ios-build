@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "PYTHONUTF8=1"
where python >nul 2>nul
if not errorlevel 1 goto python
where py >nul 2>nul
if not errorlevel 1 goto py
echo Python 3.9+ is required. Install Python and add it to PATH.
exit /b 1
:python
python "%~dp0generate-game-index.py" %*
exit /b %errorlevel%
:py
py -3 "%~dp0generate-game-index.py" %*
exit /b %errorlevel%
