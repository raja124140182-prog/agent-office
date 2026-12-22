@echo off
cd /d "C:\Users\raja dafa\agent-office"
if not exist data mkdir data
type nul > data\STOP_TEST.flag
echo [OK] Flag stop dibuat. Monitor akan berhenti setelah siklus berjalan selesai.
