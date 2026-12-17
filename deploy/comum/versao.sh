#!/usr/bin/env bash
# Escreve na saída o arquivo VERSAO (lido pelo agente de host): commit, ramo, data e modo.
# Uso: versao.sh <modo>
set -euo pipefail
cd "$(dirname "$0")/../.."
COMMIT=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . 2>/dev/null || echo '+alterado')
printf 'commit=%s\nramo=%s\ninstalado=%s\nmodo=%s\n' "$COMMIT" "$(git rev-parse --abbrev-ref HEAD)" \
  "$(date '+%Y-%m-%d %H:%M')" "${1:-producao}"
