@echo off
rem AIGF Neon four-table daily push (scheduled task entry, v1.179.0)
rem PIN and proxy retry live inside push-neon-cron.mjs; nothing secret on this command line.
node "D:\GitHub\ai-girlfriend\bridge\watchers\push-neon-cron.mjs"
