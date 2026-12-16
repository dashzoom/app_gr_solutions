#!/usr/bin/env bash
# Teste de ponta a ponta: unidade (core + sync) e estação (sync, core, web, conn-envase e
# conn-clp com os simuladores do DA-300 e do CLP), num broker só.
# A estação começa com o banco vazio: o cadastro chega pelo sync, a reserva da OP é
# pedida à unidade e o envase sobe de volta para ela.
# Precisa de: npm run build, npm run db:up e socat.
set -euo pipefail
cd "$(dirname "$0")/../.."
T=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$T"' EXIT
MQTT=mqtt://localhost:1884
export UNIDADE=u1 MQTT_URL=$MQTT

{ read -r DB_UNIDADE; read -r DB_ESTACAO; } < <(node dev/e2e/banco.ts postgres://envase:envase@localhost:5433/envase)
echo "unidade: $DB_UNIDADE"
echo "estação: $DB_ESTACAO"

# Unidade
DATABASE_URL="$DB_UNIDADE" node apps/sync/dist/main.js > "$T/sync-unidade.log" 2>&1 &
DATABASE_URL="$DB_UNIDADE" node apps/core/dist/main.js > "$T/core-unidade.log" 2>&1 &

# Estação
export ESTACAO=acido
socat pty,raw,echo=0,link="$T/da300-sim" pty,raw,echo=0,link="$T/da300-mestre" 2>/dev/null &
sleep 0.5
mkfifo "$T/da300.in"
sleep 1000 > "$T/da300.in" &
node connectors/conn-envase/dist/simulador-cli.js "$T/da300-sim" < "$T/da300.in" > "$T/da300.log" 2>&1 &
node connectors/conn-clp/dist/simulador-cli.js 10102 < /dev/null > "$T/clp-sim.log" 2>&1 &
sleep 0.5
DATABASE_URL="$DB_ESTACAO" node apps/sync/dist/main.js > "$T/sync-estacao.log" 2>&1 &
DA300_PORTA="$T/da300-mestre" node connectors/conn-envase/dist/main.js > "$T/conn-envase.log" 2>&1 &
CENTRAL=1 CLP_HOST=127.0.0.1 CLP_PORTA=10102 node connectors/conn-clp/dist/main.js > "$T/conn-clp.log" 2>&1 &
DATABASE_URL="$DB_ESTACAO" node apps/core/dist/main.js > "$T/core-estacao.log" 2>&1 &
DATABASE_URL="$DB_ESTACAO" PORTA=18081 node apps/web/dist/main.js > "$T/web.log" 2>&1 &

set +e
node dev/e2e/cenario.ts "$MQTT" "$DB_ESTACAO" "$DB_UNIDADE" "$T/da300.in" http://127.0.0.1:18081
R=$?
set -e
for f in core-unidade sync-unidade sync-estacao core-estacao web conn-envase conn-clp clp-sim; do
  echo "=== $f"
  cat "$T/$f.log"
done
exit $R
