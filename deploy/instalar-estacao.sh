#!/usr/bin/env bash
# Instala (ou atualiza) a aplicação numa IHM de estação pelo SSH.
# Uso: deploy/instalar-estacao.sh root@<ihm> [--bancada]
#   --bancada: também a unidade provisória na própria IHM (banco envase_unidade, com a
#   carga de teste) e o CLP simulado, para testar sem o IOT2050 e sem o CLP.
# Antes: npm run build. Na IHM: Node 24 (nvm), Postgres com /etc/envase/db.env e Mosquitto.
set -euo pipefail
cd "$(dirname "$0")/.."
DESTINO=${1:?uso: deploy/instalar-estacao.sh root@<ihm> [--bancada]}
BANCADA=${2:-}

# Só o que roda: package.json de cada workspace e os "files" dele (dist, sql, views...).
LISTA=$(node -e '
const fs = require("fs"), path = require("path");
const raiz = require("./package.json");
const saida = ["package.json", "package-lock.json", "deploy"];
for (const padrao of raiz.workspaces) {
  const pasta = padrao.replace("/*", "");
  for (const nome of fs.readdirSync(pasta)) {
    const pj = path.join(pasta, nome, "package.json");
    if (!fs.existsSync(pj)) continue;
    saida.push(pj);
    for (const f of require("./" + pj).files ?? []) {
      const p = path.join(pasta, nome, f);
      if (fs.existsSync(p)) saida.push(p);
    }
  }
}
console.log(saida.join("\n"));')
for d in $(echo "$LISTA" | grep '/dist$'); do
  [ -d "$d" ] || { echo "falta $d: rode npm run build" >&2; exit 1; }
done

echo "enviando para $DESTINO..."
# shellcheck disable=SC2086
tar -czf - --exclude='*.tsbuildinfo' --exclude='*.map' $LISTA |
  ssh "$DESTINO" 'rm -rf /userdata/envase/app.novo && mkdir -p /userdata/envase/app.novo && tar -xzf - -C /userdata/envase/app.novo'
# Versão instalada (lida pelo agente de host): commit, ramo, data e modo.
COMMIT=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . 2>/dev/null || echo '+alterado')
printf 'commit=%s\nramo=%s\ninstalado=%s\nmodo=%s\n' "$COMMIT" "$(git rev-parse --abbrev-ref HEAD)" \
  "$(date '+%Y-%m-%d %H:%M')" "$([ -n "$BANCADA" ] && echo bancada || echo producao)" | ssh "$DESTINO" 'cat > /userdata/envase/app.novo/VERSAO'
ssh "$DESTINO" "bash /userdata/envase/app.novo/deploy/estacao/aplicar.sh $BANCADA"
