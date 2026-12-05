@echo off
rem Entry point for the daily scheduled task. Logs go to JAVHOLIC_PATH_TO_SAVE_PROJECT\logs
cd /d "%~dp0.."
call "%~dp0..\node_modules\.bin\tsx.cmd" src\main.ts run
exit /b %ERRORLEVEL%
