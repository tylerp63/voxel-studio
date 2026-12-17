@echo off
title Voxel Studio
cd /d "%~dp0"
.venv\Scripts\python.exe -m studio
if errorlevel 1 pause
