#!/usr/bin/env bash
# Roda na IHM (chamado por deploy/instalar-estacao.sh) a partir de /userdata/envase/app.novo:
# dependências, troca de versão, migrations, units systemd e quiosque.
set -euo pipefail
BASE=/userdata/envase
NOVO=$BASE/app.novo
BANCADA=${1:-}
export NVM_DIR=/root/.nvm
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh" >/dev/null
NODE_DIR=$(dirname "$(dirname "$(command -v node)")")
ln -sfn "$NODE_DIR" $BASE/node
echo "node $(node -v) em $NODE_DIR"

cd $NOVO
npm ci --omit=dev --no-audit --no-fund --loglevel=error

mkdir -p /etc/envase
[ -f /etc/envase/estacao.env ] || cp deploy/estacao/estacao.env.exemplo /etc/envase/estacao.env
[ -f /etc/envase/db.env ] || { echo "falta /etc/envase/db.env (DATABASE_URL)" >&2; exit 1; }

# Migrations: o NODE_ID já gravado no banco vale; num banco novo, gera um.
migrar() { # env-do-banco tipo
  ( set -a; . "$1"; set +a
    local id
    id=$(psql "$DATABASE_URL" -Atqc 'select no_id from no_local' 2>/dev/null || true)
    [ -n "$id" ] || id=$(cat /proc/sys/kernel/random/uuid)
    NODE_ID=$id NODE_TIPO=$2 node packages/migrations/dist/cli.js )
}
echo "migrations da estação:"
migrar /etc/envase/db.env estacao

SERVICOS="envase-core envase-sync envase-web envase-conn-envase envase-conn-leitor"
if [ "$BANCADA" = "--bancada" ]; then
  [ -f /etc/envase/unidade.env ] || cp deploy/bancada/unidade.env /etc/envase/unidade.env
  if [ ! -f /etc/envase/unidade-db.env ]; then
    ( set -a; . /etc/envase/db.env; set +a
      umask 077
      echo "DATABASE_URL=${DATABASE_URL%/*}/envase_unidade" > /etc/envase/unidade-db.env )
    su postgres -c "psql -qc 'create database envase_unidade owner envase'"
  fi
  echo "migrations da unidade (bancada):"
  migrar /etc/envase/unidade-db.env unidade
  ( set -a; . /etc/envase/unidade-db.env; set +a
    if [ "$(psql "$DATABASE_URL" -Atqc 'select count(*) from unidade')" = 0 ]; then
      psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -f deploy/bancada/semente-unidade.sql
      echo "carga de teste aplicada"
    fi
    psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -f deploy/bancada/semente-incremental.sql )
  cp deploy/bancada/*.service /etc/systemd/system/
  SERVICOS="envase-bancada-core-unidade envase-bancada-sync-unidade envase-bancada-clp-simulador $SERVICOS envase-conn-clp"
  grep -q '^CLP_HOST=127.0.0.1' /etc/envase/estacao.env ||
    sed -i 's/^CLP_HOST=.*/CLP_HOST=127.0.0.1\nCLP_PORTA=10102/' /etc/envase/estacao.env
fi
cp deploy/estacao/systemd/*.service /etc/systemd/system/

# Troca de versão: a atual vira app.anterior.
# shellcheck disable=SC2086
systemctl stop $SERVICOS 2>/dev/null || true
rm -rf $BASE/app.anterior
[ -d $BASE/app ] && mv $BASE/app $BASE/app.anterior
mv $NOVO $BASE/app
systemctl daemon-reload
# shellcheck disable=SC2086
systemctl enable --now $SERVICOS

# Quiosque: autostart do usuário da sessão gráfica.
install -m 755 $BASE/app/deploy/estacao/quiosque/envase-quiosque.sh /usr/local/bin/envase-quiosque.sh
if id dashzoom >/dev/null 2>&1; then
  install -d -o dashzoom -g dashzoom /home/dashzoom/.config/autostart
  install -m 644 -o dashzoom -g dashzoom $BASE/app/deploy/estacao/quiosque/envase-quiosque.desktop \
    /home/dashzoom/.config/autostart/envase-quiosque.desktop
fi
sleep 3
# shellcheck disable=SC2086
systemctl --no-pager --lines=0 status $SERVICOS | grep -E '^●|Active:'
