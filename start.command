#!/bin/bash
cd "$(dirname "$0")"
PORT=8765
if lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  PORT=8766
fi
echo "Запуск: http://127.0.0.1:$PORT/"
python3 -m http.server $PORT >/dev/null 2>&1 &
PID=$!
sleep 1
open "http://127.0.0.1:$PORT/"
trap "kill $PID 2>/dev/null" EXIT
wait $PID
