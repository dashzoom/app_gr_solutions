#!/usr/bin/env bash
# Escreve na saída o pacote da aplicação (tar.gz) que os instaladores enviam: package.json
# de cada workspace e os "files" dele (dist, sql, views...), o lock e o deploy/.
# Antes: npm run build.
set -euo pipefail
cd "$(dirname "$0")/../.."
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
# shellcheck disable=SC2086
tar -czf - --exclude='*.tsbuildinfo' --exclude='*.map' $LISTA
