#!/usr/bin/env bash
# Instala (ou atualiza) a unidade num IOT2050 pelo SSH.
# Uso: [VIA=root@<ihm>] deploy/instalar-unidade.sh root@<iot2050> [--preparar]
#   --preparar  só a preparação, uma vez: fuso, pacotes, Node e banco (deploy/unidade/preparar.sh)
#   VIA         quando o IOT2050 só é alcançado por uma IHM (ssh dentro do ssh, com a chave dela)
# Antes: npm run build.
set -euo pipefail
cd "$(dirname "$0")/.."
DESTINO=${1:?uso: [VIA=root@<ihm>] deploy/instalar-unidade.sh root@<iot2050> [--preparar]}
VIA=${VIA:-}

remoto() { # comando (lê a entrada padrão daqui)
  if [ -n "$VIA" ]; then ssh "$VIA" "ssh $DESTINO $(printf '%q' "$1")"; else ssh "$DESTINO" "$1"; fi
}

if [ "${2:-}" = "--preparar" ]; then
  remoto 'bash -s' < deploy/unidade/preparar.sh
  exit
fi

echo "enviando para $DESTINO${VIA:+ (via $VIA)}..."
deploy/comum/pacote.sh |
  remoto 'rm -rf /opt/envase/app.novo && mkdir -p /opt/envase/app.novo && tar -xzf - -C /opt/envase/app.novo'
deploy/comum/versao.sh producao | remoto 'cat > /opt/envase/app.novo/VERSAO'
remoto 'bash /opt/envase/app.novo/deploy/unidade/aplicar.sh'
