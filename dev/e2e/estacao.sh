#!/usr/bin/env bash
# Teste de ponta a ponta da estação, com simuladores do DA-300 e do CLP.
# Precisa de: npm run build, npm run db:up e socat.
set -euo pipefail
cd "$(dirname "$0")/../.."
T=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$T"' EXIT
MQTT=mqtt://localhost:1884
export UNIDADE=u1 ESTACAO=acido MQTT_URL=$MQTT

DB=$(node dev/e2e/banco.ts postgres://envase:envase@localhost:5433/envase envase_e2e)
echo "banco: $DB"

socat pty,raw,echo=0,link="$T/da300-sim" pty,raw,echo=0,link="$T/da300-mestre" 2>/dev/null &
sleep 0.5
mkfifo "$T/da300.in"
sleep 1000 > "$T/da300.in" &
node connectors/conn-envase/dist/simulador-cli.js "$T/da300-sim" < "$T/da300.in" > "$T/da300.log" 2>&1 &
node connectors/conn-clp/dist/simulador-cli.js 10102 < /dev/null > "$T/clp-sim.log" 2>&1 &
sleep 0.5
DA300_PORTA="$T/da300-mestre" node connectors/conn-envase/dist/main.js > "$T/conn-envase.log" 2>&1 &
CENTRAL=1 CLP_HOST=127.0.0.1 CLP_PORTA=10102 node connectors/conn-clp/dist/main.js > "$T/conn-clp.log" 2>&1 &
DATABASE_URL="$DB" node apps/core/dist/main.js > "$T/core.log" 2>&1 &

set +e
node dev/e2e/cenario.ts "$MQTT" "$DB" "$T/da300.in"
R=$?
set -e
for f in core conn-envase conn-clp clp-sim; do echo "=== $f"; cat "$T/$f.log"; done
exit $R
