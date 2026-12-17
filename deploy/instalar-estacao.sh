#!/usr/bin/env bash
# Instala (ou atualiza) a aplicação numa IHM de estação pelo SSH.
# Uso: [VIA=root@<iot2050>] deploy/instalar-estacao.sh root@<ihm> [--preparar | --clp-simulado | --bancada]
#   --preparar      só a preparação, uma vez: tira o OEE Box, Postgres, Mosquitto, banco e chave SSH
#                   (deploy/estacao/preparar.sh; APT_PROXY se a IHM não tiver rota para a internet)
#   (nenhum)        unidade no IOT2050 (UNIDADE_HOST do /etc/envase/estacao.env)
#   --clp-simulado  unidade no IOT2050 e o CLP simulado na IHM, para testar sem o CLP
#   --bancada       também a unidade provisória na própria IHM (banco envase_unidade, com a
#                   carga de teste) e o CLP simulado, para testar sem o IOT2050 e sem o CLP
#   VIA             quando a IHM só é alcançada pelo IOT2050 (ssh dentro do ssh, com a chave dele)
# Antes: npm run build. Na IHM: Node 24 (nvm), Postgres com /etc/envase/db.env e Mosquitto.
set -euo pipefail
cd "$(dirname "$0")/.."
DESTINO=${1:?uso: [VIA=root@<iot2050>] deploy/instalar-estacao.sh root@<ihm> [--clp-simulado | --bancada]}
MODO=${2:-}
VIA=${VIA:-}

remoto() { # comando (lê a entrada padrão daqui)
  if [ -n "$VIA" ]; then ssh "$VIA" "ssh $DESTINO $(printf '%q' "$1")"; else ssh "$DESTINO" "$1"; fi
}

if [ "$MODO" = "--preparar" ]; then
  remoto "APT_PROXY=${APT_PROXY:-} bash -s" < deploy/estacao/preparar.sh
  exit
fi

echo "enviando para $DESTINO${VIA:+ (via $VIA)}..."
deploy/comum/pacote.sh |
  remoto 'rm -rf /userdata/envase/app.novo && mkdir -p /userdata/envase/app.novo && tar -xzf - -C /userdata/envase/app.novo'
# Versão instalada (lida pelo agente de host).
deploy/comum/versao.sh "${MODO#--}" | remoto 'cat > /userdata/envase/app.novo/VERSAO'
remoto "bash /userdata/envase/app.novo/deploy/estacao/aplicar.sh $MODO"
