@echo off
cd /d "C:\Users\raja dafa\agent-office"
node tests\hourly-report.js 2>>data\hourly-report-error.log
exit /b %errorlevel%
