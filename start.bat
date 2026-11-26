@echo off
cd /d "%~dp0"
if "%SEC_UA%"=="" set SEC_UA=PhoWallDesk/1.0 your-email@example.com
python server.py 8080
