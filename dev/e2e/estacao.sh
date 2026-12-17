#!/usr/bin/env bash
# Teste de ponta a ponta: unidade (core + sync) e estação (sync, core, web, conn-envase e
# conn-clp com os simuladores do DA-300 e do CLP), num broker só.
# A estação começa com o banco vazio: o cadastro chega pelo sync, a reserva da OP é
# pedida à unidade e o envase sobe de volta para ela.
# Com --ponte, unidade e estação têm cada uma o seu broker (containers na rede do host,
# portas 1883/1884 da unidade e 1885 da estação), ligados pela bridge do deploy: a config
# do broker da unidade, o cadastro da estação (estacao-mqtt.sh) e a bridge gerada.
# Precisa de: npm run build, npm run db:up e socat (com --ponte, só o Postgres do db:up).
set -euo pipefail
cd "$(dirname "$0")/../.."
PONTE=${1:-}
T=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; docker rm -f envase-e2e-unidade envase-e2e-estacao >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
MQTT=mqtt://localhost:1884
MQTT_UNIDADE=$MQTT
export UNIDADE=u1
if [ "$PONTE" = "--ponte" ]; then
  NO_ESTACAO=0190a000-0000-7000-8000-0000000000e1 # o de dev/e2e/banco.ts
  mkdir -p "$T/ponte/envase" "$T/ponte/mosquitto"
  echo "UNIDADE=u1" > "$T/ponte/envase/unidade.env"
  SENHA_BRIDGE=$(openssl rand -hex 16)
  export SENHA_BRIDGE
  node deploy/comum/hash-mosquitto.js estacao-acido |
    ETC_ENVASE="$T/ponte/envase" ETC_MOSQUITTO="$T/ponte/mosquitto" SEM_RELOAD=1 \
      deploy/unidade/estacao-mqtt.sh acido $NO_ESTACAO
  chmod 644 "$T/ponte/mosquitto/"*
  { printf 'persistence false\nlog_dest stdout\nconnection_messages true\n'
    cat deploy/unidade/mosquitto/envase-unidade.conf; } > "$T/ponte/unidade.conf"
  { printf 'listener 1885 127.0.0.1\nallow_anonymous true\npersistence false\nlog_dest stdout\n'
    deploy/estacao/mosquitto/gerar-bridge.sh 127.0.0.1 u1 acido $NO_ESTACAO; } > "$T/ponte/estacao.conf"
  chmod 644 "$T/ponte/"*.conf
  docker run -d --name envase-e2e-unidade --network host \
    -v "$T/ponte/unidade.conf:/mosquitto/config/mosquitto.conf:ro" \
    -v "$T/ponte/mosquitto/envase.passwd:/etc/mosquitto/envase.passwd:ro" \
    -v "$T/ponte/mosquitto/envase.acl:/etc/mosquitto/envase.acl:ro" eclipse-mosquitto:2.0 >/dev/null
  docker run -d --name envase-e2e-estacao --network host \
    -v "$T/ponte/estacao.conf:/mosquitto/config/mosquitto.conf:ro" eclipse-mosquitto:2.0 >/dev/null
  sleep 2
  MQTT_UNIDADE=mqtt://127.0.0.1:1883
  MQTT=mqtt://127.0.0.1:1885
fi
export MQTT_URL=$MQTT

{ read -r DB_UNIDADE; read -r DB_ESTACAO; } < <(node dev/e2e/banco.ts postgres://envase:envase@localhost:5433/envase)
echo "unidade: $DB_UNIDADE"
echo "estação: $DB_ESTACAO"

# Unidade
DATABASE_URL="$DB_UNIDADE" MQTT_URL=$MQTT_UNIDADE node apps/sync/dist/main.js > "$T/sync-unidade.log" 2>&1 &
DATABASE_URL="$DB_UNIDADE" MQTT_URL=$MQTT_UNIDADE node apps/core/dist/main.js > "$T/core-unidade.log" 2>&1 &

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
if [ "$PONTE" = "--ponte" ]; then
  for b in unidade estacao; do echo "=== broker da $b"; docker logs envase-e2e-$b 2>&1 | grep -v -i "senha\|password"; done
fi
exit $R
