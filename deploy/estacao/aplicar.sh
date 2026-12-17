#!/usr/bin/env bash
# Roda na IHM (chamado por deploy/instalar-estacao.sh) a partir de /userdata/envase/app.novo:
# dependências, migrations, bridge com a unidade, units systemd, troca de versão e quiosque.
# Modo (1º argumento):
#   (nenhum)        unidade no IOT2050 (bridge com UNIDADE_HOST) e o CLP real (CLP_HOST)
#   --clp-simulado  unidade no IOT2050 e o CLP simulado na própria IHM
#   --bancada       unidade provisória na própria IHM (banco envase_unidade) e CLP simulado
set -euo pipefail
BASE=/userdata/envase
MODO=${1:-}
case "$MODO" in "" | --clp-simulado | --bancada) ;; *) echo "modo desconhecido: $MODO" >&2; exit 1 ;; esac
cd $BASE/app.novo
# shellcheck source=../comum/funcoes.sh
. deploy/comum/funcoes.sh
usar_node $BASE
npm ci --omit=dev --no-audit --no-fund --loglevel=error

mkdir -p /etc/envase
[ -f /etc/envase/estacao.env ] || cp deploy/estacao/estacao.env.exemplo /etc/envase/estacao.env
[ -f /etc/envase/db.env ] || { echo "falta /etc/envase/db.env (DATABASE_URL)" >&2; exit 1; }
# shellcheck disable=SC1091
. /etc/envase/estacao.env

echo "migrations da estação:"
migrar /etc/envase/db.env estacao

agente_host ixhub wlan0 eth0

SERVICOS="envase-core envase-sync envase-web envase-conn-envase envase-conn-leitor envase-conn-clp envase-host-agent"
BANCADA_UNIDADE="envase-bancada-core-unidade envase-bancada-sync-unidade"
if [ "$MODO" = "--bancada" ]; then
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
  SERVICOS="$BANCADA_UNIDADE $SERVICOS"
else
  # A unidade provisória sai de cena; o banco envase_unidade fica (ver "Da bancada para o
  # IOT2050" no README).
  # shellcheck disable=SC2086
  systemctl disable --now $BANCADA_UNIDADE 2>/dev/null || true
fi
# O CLP e a Central vêm do cadastro da estação (gestão); CLP_HOST só aponta para o simulador.
sed -i '/^CENTRAL=/d' /etc/envase/estacao.env
if [ -n "$MODO" ]; then
  SERVICOS="envase-bancada-clp-simulador $SERVICOS"
  if ! grep -q '^CLP_HOST=127.0.0.1' /etc/envase/estacao.env; then
    sed -i '/^CLP_HOST=/d; /^CLP_PORTA=/d' /etc/envase/estacao.env
    printf 'CLP_HOST=127.0.0.1\nCLP_PORTA=10102\n' >> /etc/envase/estacao.env
  fi
else
  sed -i '/^CLP_HOST=/d; /^CLP_PORTA=10102$/d' /etc/envase/estacao.env
  systemctl disable --now envase-bancada-clp-simulador 2>/dev/null || true
fi
cp deploy/bancada/*.service deploy/estacao/systemd/*.service /etc/systemd/system/

# Bridge do broker local com o da unidade. A senha da estação é gerada aqui e não sai da
# IHM: a unidade recebe só o hash (envase-estacao-mqtt, pelo ssh da IHM no IOT2050).
PONTE=/etc/mosquitto/conf.d/envase-bridge.conf
if [ "$MODO" = "--bancada" ] || [ -z "${UNIDADE_HOST:-}" ]; then
  if [ -f $PONTE ]; then rm -f $PONTE; systemctl restart mosquitto; echo "bridge com a unidade removida"; fi
  [ "$MODO" = "--bancada" ] || echo "AVISO: sem UNIDADE_HOST no /etc/envase/estacao.env, a estação fica sem unidade" >&2
else
  # Menu > Gerenciamento: as telas da unidade (apps/gestao), se ainda não foi configurado.
  grep -q '^GERENCIAMENTO_URL=' /etc/envase/estacao.env ||
    echo "GERENCIAMENTO_URL=http://$UNIDADE_HOST/" >> /etc/envase/estacao.env
  # A gestão saiu da porta 8090 para a 80.
  sed -i 's#^\(GERENCIAMENTO_URL=http://[^/:]*\):8090/#\1/#' /etc/envase/estacao.env
  [ -f /etc/envase/bridge.env ] ||
    ( umask 077; echo "SENHA_BRIDGE=$(openssl rand -hex 24)" > /etc/envase/bridge.env )
  NO_ID=$(no_id /etc/envase/db.env)
  ( set -a; . /etc/envase/bridge.env; set +a
    deploy/estacao/mosquitto/gerar-bridge.sh "$UNIDADE_HOST" "$UNIDADE" "$ESTACAO" "$NO_ID" > $PONTE.novo
    node deploy/comum/hash-mosquitto.js "estacao-$ESTACAO" > /etc/envase/bridge.hash )
  chown root:mosquitto $PONTE.novo
  chmod 640 $PONTE.novo
  if ssh -o BatchMode=yes -o ConnectTimeout=10 "root@$UNIDADE_HOST" \
    envase-estacao-mqtt "$ESTACAO" "$NO_ID" < /etc/envase/bridge.hash; then
    rm -f /etc/envase/bridge.hash
  else
    echo "AVISO: não cadastrou a estação no broker da unidade ($UNIDADE_HOST). No IOT2050:" >&2
    echo "  envase-estacao-mqtt $ESTACAO $NO_ID < (o /etc/envase/bridge.hash desta IHM)" >&2
  fi
  if cmp -s $PONTE.novo $PONTE; then rm -f $PONTE.novo; else
    mv $PONTE.novo $PONTE
    systemctl restart mosquitto
    echo "bridge com a unidade em $UNIDADE_HOST:1884"
  fi
fi

# Hora pela unidade (chrony do IOT2050): a IHM não tem rota própria para a internet.
if [ "$MODO" != "--bancada" ] && [ -n "${UNIDADE_HOST:-}" ]; then
  install -d /etc/systemd/timesyncd.conf.d
  printf '[Time]\nNTP=%s\n' "$UNIDADE_HOST" > /etc/systemd/timesyncd.conf.d/envase.conf.novo
  if cmp -s /etc/systemd/timesyncd.conf.d/envase.conf.novo /etc/systemd/timesyncd.conf.d/envase.conf; then
    rm -f /etc/systemd/timesyncd.conf.d/envase.conf.novo
  else
    mv /etc/systemd/timesyncd.conf.d/envase.conf.novo /etc/systemd/timesyncd.conf.d/envase.conf
    systemctl restart systemd-timesyncd
    echo "hora pelo IOT2050 ($UNIDADE_HOST)"
  fi
fi

# shellcheck disable=SC2086
systemctl stop $SERVICOS 2>/dev/null || true
trocar_versao $BASE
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
