#!/usr/bin/env bash
# Preparação da IHM (IXHUB, Debian 11) para a estação, uma vez (deploy/instalar-estacao.sh --preparar):
# tira o OEE Box se houver, fuso, Postgres com o cluster em /userdata (a raiz tem só 2 GB),
# Mosquitto local (só 127.0.0.1; o bridge com a unidade vem do aplicar.sh), o banco envase com a
# senha gerada aqui, guardada só em /etc/envase/db.env (modo 600), e a chave SSH da IHM, que
# entra no IOT2050 para cadastrar a estação no broker da unidade.
# Node 24 (nvm em /root/.nvm) já vem na imagem da IXHUB.
# Precisa de internet para o apt; sem rota, APT_PROXY=socks5h://127.0.0.1:1080 com ssh -R 1080.
# Pode rodar de novo: o que já existe fica.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
# O ssh repassa o LANG de quem instala, que a imagem pode não ter (e o pg_createcluster recusa).
export LANG=C.UTF-8 LC_ALL=C.UTF-8
cd /
APT=(apt-get -q)
if [ -n "${APT_PROXY:-}" ]; then
  APT+=(-o "Acquire::http::Proxy=$APT_PROXY" -o "Acquire::https::Proxy=$APT_PROXY")
fi

# OEE Box: serviços, app, quiosque e broker com senha (o envase usa o broker local sem senha).
for u in $(systemctl list-unit-files --no-legend 'oeebox*' | awk '{print $1}'); do
  systemctl disable --now "$u" 2>/dev/null || true
  rm -f "/etc/systemd/system/$u"
done
systemctl daemon-reload
rm -rf /userdata/oeebox
rm -f /etc/mosquitto/conf.d/oeebox.conf /etc/mosquitto/oeebox.passwd
rm -f /home/dashzoom/.config/autostart/oeebox-kiosk.desktop /home/dashzoom/start_kiosk_oeebox.sh
pkill -f 'chromium.*--kiosk' 2>/dev/null || true

timedatectl set-timezone America/Sao_Paulo

# O LTS do bullseye acabou: as atualizações de segurança estão no archive.
if grep -q '^deb .*security.debian.org.* bullseye-security' /etc/apt/sources.list; then
  cp -n /etc/apt/sources.list /etc/apt/sources.list.orig
  sed -i 's|^deb .*security.debian.org.* bullseye-security|deb http://archive.debian.org/debian-security bullseye-security|' \
    /etc/apt/sources.list
fi
"${APT[@]}" update
# Cluster em /userdata, criado à mão abaixo (C.UTF-8, só localhost, que é o padrão).
"${APT[@]}" install -y postgresql-common
install -d /etc/postgresql-common/createcluster.d
cat > /etc/postgresql-common/createcluster.d/envase.conf <<'CONF'
create_main_cluster = false
data_directory = '/userdata/postgresql/%v/%c'
CONF
"${APT[@]}" install -y postgresql mosquitto mosquitto-clients openssl
PG=$(ls /usr/lib/postgresql | sort -n | tail -1)
install -d /etc/systemd/system/postgresql@.service.d
printf '[Unit]\nRequiresMountsFor=/userdata\n' > /etc/systemd/system/postgresql@.service.d/userdata.conf
systemctl daemon-reload
if ! pg_lsclusters -h | grep -q "^$PG main "; then
  install -d -o postgres -g postgres /userdata/postgresql
  pg_createcluster --locale C.UTF-8 "$PG" main
fi
systemctl enable --now postgresql "postgresql@$PG-main"

cat > /etc/mosquitto/conf.d/envase.conf <<'CONF'
# Broker local da estação: só os serviços da própria IHM.
listener 1883 127.0.0.1
allow_anonymous true
CONF
systemctl enable mosquitto
systemctl restart mosquitto

install -d -m 700 /etc/envase
if [ ! -f /etc/envase/db.env ]; then
  SENHA=$(openssl rand -hex 24)
  su postgres -c "psql -q -v ON_ERROR_STOP=1" <<SQL
create role envase login password '$SENHA';
create database envase owner envase;
SQL
  ( umask 077; echo "DATABASE_URL=postgres://envase:$SENHA@127.0.0.1:5432/envase" > /etc/envase/db.env )
  echo "banco envase criado (senha em /etc/envase/db.env)"
fi
su postgres -c "psql -qAt -c 'show data_directory' -c 'show timezone'"

[ -f /root/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -C "envase-$(hostname)" -f /root/.ssh/id_ed25519
echo "chave da IHM (autorizar no IOT2050): $(cat /root/.ssh/id_ed25519.pub)"
