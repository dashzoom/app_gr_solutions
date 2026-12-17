#!/usr/bin/env bash
# Instala (ou atualiza) a aplicação numa IHM de estação pelo SSH.
# Uso: deploy/instalar-estacao.sh root@<ihm> [--clp-simulado | --bancada]
#   (nenhum)        unidade no IOT2050 (UNIDADE_HOST do /etc/envase/estacao.env)
#   --clp-simulado  unidade no IOT2050 e o CLP simulado na IHM, para testar sem o CLP
#   --bancada       também a unidade provisória na própria IHM (banco envase_unidade, com a
#                   carga de teste) e o CLP simulado, para testar sem o IOT2050 e sem o CLP
# Antes: npm run build. Na IHM: Node 24 (nvm), Postgres com /etc/envase/db.env e Mosquitto.
set -euo pipefail
cd "$(dirname "$0")/.."
DESTINO=${1:?uso: deploy/instalar-estacao.sh root@<ihm> [--clp-simulado | --bancada]}
MODO=${2:-}

echo "enviando para $DESTINO..."
deploy/comum/pacote.sh |
  ssh "$DESTINO" 'rm -rf /userdata/envase/app.novo && mkdir -p /userdata/envase/app.novo && tar -xzf - -C /userdata/envase/app.novo'
# Versão instalada (lida pelo agente de host).
deploy/comum/versao.sh "${MODO#--}" | ssh "$DESTINO" 'cat > /userdata/envase/app.novo/VERSAO'
ssh "$DESTINO" "bash /userdata/envase/app.novo/deploy/estacao/aplicar.sh $MODO"
