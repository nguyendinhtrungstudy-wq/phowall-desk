#!/bin/sh
# One-command start. Needs only Python 3.8+ (no pip packages). For the Congress page also install poppler-utils (pdftotext).
cd "$(dirname "$0")"
# Optional: put FINNHUB_API_KEY=xxxx (and/or SEC_UA=...) in a file named .env next to this script
if [ -f .env ]; then set -a; . ./.env; set +a; fi
export SEC_UA="${SEC_UA:-PhoWallDesk/1.0 your-email@example.com}"   # SEC asks for a contact in the User-Agent
exec python3 server.py "${1:-8080}"
