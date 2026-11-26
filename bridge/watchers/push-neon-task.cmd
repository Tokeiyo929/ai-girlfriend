@echo off
rem AIGF Neon four-table daily push (scheduled task entry, v1.179.0)
rem PIN and proxy retry live inside push-neon-cron.mjs; nothing secret on this command line.
@setlocal
node "%~dp0push-neon-cron.mjs"
