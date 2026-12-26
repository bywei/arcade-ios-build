@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "PYTHONUTF8=1"
where python >nul 2>nul
if not errorlevel 1 goto python
py -3 "%~dp0publish-remote-games.py" %*
exit /b %errorlevel%
:python
python "%~dp0publish-remote-games.py" %*
exit /b %errorlevel%
