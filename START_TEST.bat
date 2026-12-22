@echo off
cd /d "C:\Users\raja dafa\agent-office"
if exist data\STOP_TEST.flag del data\STOP_TEST.flag
start "AgentOffice Continuous Test" cmd /k node tests\continuous-monitor.js
echo [OK] Monitor test dimulai. Log: data\continuous-test.log
