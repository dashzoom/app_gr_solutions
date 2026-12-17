#!/usr/bin/env bash
# Escreve na saída a config da bridge da estação (envase-bridge.conf.modelo preenchido).
# A senha vem pela variável SENHA_BRIDGE, para não aparecer na lista de processos.
# Uso: SENHA_BRIDGE=... gerar-bridge.sh <host da unidade> <unidade> <estacao> <no_id>
set -euo pipefail
HOST=${1:?host da unidade} UNIDADE=${2:?unidade} ESTACAO=${3:?estacao} NO_ID=${4:?no_id}
: "${SENHA_BRIDGE:?falta SENHA_BRIDGE}"
for v in "$HOST" "$UNIDADE" "$ESTACAO" "$NO_ID" "$SENHA_BRIDGE"; do
  [[ $v =~ ^[A-Za-z0-9._-]+$ ]] || { echo "valor inválido para a bridge (só letras, números, . _ -)" >&2; exit 1; }
done
sed -e "s/@UNIDADE_HOST@/$HOST/g" -e "s/@UNIDADE@/$UNIDADE/g" -e "s/@ESTACAO@/$ESTACAO/g" \
  -e "s/@NO_ID@/$NO_ID/g" -e "s/@SENHA@/$SENHA_BRIDGE/g" \
  "$(dirname "$0")/envase-bridge.conf.modelo"
