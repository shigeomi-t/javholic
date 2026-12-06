@echo off
rem One-off full quality pre-check, 4 tabs in parallel. Logs go to JAVHOLIC_PATH_TO_SAVE_PROJECT\logs
cd /d "%~dp0.."
call "%~dp0..\node_modules\.bin\tsx.cmd" src\main.ts precheck --concurrency 4
exit /b %ERRORLEVEL%
