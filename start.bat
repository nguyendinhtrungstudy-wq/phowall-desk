@echo off
cd /d "%~dp0"
rem Optional: put FINNHUB_API_KEY=xxxx in a file named .env next to this script
if exist .env for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do set "%%a=%%b"
if "%SEC_UA%"=="" set SEC_UA=PhoWallDesk/1.0 your-email@example.com
python server.py 8080
