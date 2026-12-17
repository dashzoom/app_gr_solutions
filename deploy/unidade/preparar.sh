#!/usr/bin/env bash
# Preparação do IOT2050 para a unidade, uma vez (deploy/instalar-unidade.sh --preparar):
# fuso, pacotes do Debian (Postgres, Mosquitto, nftables, chrony), Node 24 pelo nvm (como na IHM) e
# o banco envase com a senha gerada aqui, guardada só em /etc/envase/db.env (modo 600).
# Precisa de internet (eno2). Pode rodar de novo: o que já existe fica.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# Antes do Postgres: o initdb grava o fuso do sistema na config do banco.
timedatectl set-timezone America/Sao_Paulo

apt-get update -q
apt-get install -y -q postgresql mosquitto mosquitto-clients nftables chrony curl ca-certificates openssl

export NVM_DIR=/root/.nvm
if [ ! -s "$NVM_DIR/nvm.sh" ]; then
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
fi
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
nvm install 24 >/dev/null
nvm alias default 24 >/dev/null
echo "node $(node -v)"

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
su postgres -c "psql -qAt -c 'show timezone'"
systemctl enable --now postgresql mosquitto
