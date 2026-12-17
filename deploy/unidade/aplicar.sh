#!/usr/bin/env bash
# Roda no IOT2050 (chamado por deploy/instalar-unidade.sh) a partir de /opt/envase/app.novo:
# dependências, migrations, broker da unidade, agente de host, units e troca de versão.
# Antes, uma vez: deploy/instalar-unidade.sh <destino> --preparar.
set -euo pipefail
BASE=/opt/envase
cd $BASE/app.novo
# shellcheck source=../comum/funcoes.sh
. deploy/comum/funcoes.sh
usar_node $BASE
npm ci --omit=dev --no-audit --no-fund --loglevel=error

[ -f /etc/envase/db.env ] || { echo "falta /etc/envase/db.env: rode antes o --preparar" >&2; exit 1; }
[ -f /etc/envase/unidade.env ] || cp deploy/unidade/unidade.env.exemplo /etc/envase/unidade.env

echo "migrations da unidade:"
migrar /etc/envase/db.env unidade

agente_host iot2050 wlan0 eno1

# Gerenciamento em https://<IOT2050>/: certificado próprio (uma vez), com o nome e os IPs da LAN
# e da VPN (não o da internet, eno2). O navegador pede para aceitar uma vez por computador.
if [ ! -f /etc/envase/gestao/cert.pem ]; then
  install -d -m 700 /etc/envase/gestao
  SAN="DNS:$(hostname),DNS:localhost,IP:127.0.0.1"
  for ip in $(ip -4 -o addr show scope global | awk '$2 != "eno2" { split($4, a, "/"); print a[1] }'); do
    SAN="$SAN,IP:$ip"
  done
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj "/CN=$(hostname)" -addext "subjectAltName=$SAN" \
    -keyout /etc/envase/gestao/key.pem -out /etc/envase/gestao/cert.pem 2> /dev/null
  chmod 600 /etc/envase/gestao/key.pem
  echo "gestão: certificado próprio ($SAN)"
fi

# Gerenciamento: segredo das sessões (uma vez) e o admin inicial, se não houver administrador.
[ -f /etc/envase/gestao.env ] ||
  ( umask 077; echo "GESTAO_SEGREDO=$(openssl rand -hex 32)" > /etc/envase/gestao.env )
( set -a; . /etc/envase/unidade.env; . /etc/envase/db.env; set +a; node apps/gestao/dist/admin.js )

# Broker: porta local para os serviços e 1884 para as estações (usuário e ACL por estação).
for f in envase.passwd envase.acl; do
  [ -f /etc/mosquitto/$f ] || install -m 640 -o mosquitto -g mosquitto /dev/null /etc/mosquitto/$f
done
install -m 755 deploy/unidade/estacao-mqtt.sh /usr/local/sbin/envase-estacao-mqtt
CONF=/etc/mosquitto/conf.d/envase-unidade.conf
if ! cmp -s deploy/unidade/mosquitto/envase-unidade.conf $CONF; then
  install -m 644 deploy/unidade/mosquitto/envase-unidade.conf $CONF
  systemctl restart mosquitto
  echo "broker da unidade: 127.0.0.1:1883 (serviços) e :1884 (estações)"
fi

# Encaminhamento sempre ligado: a VPN usa o IOT2050 como gateway para a rede local. O que passa
# é o firewall que decide (a internet para a rede local é a chave do agente de host).
printf 'net.ipv4.ip_forward = 1\n' > /etc/sysctl.d/90-envase-forward.conf
rm -f /etc/sysctl.d/90-envase-nat.conf # da chave antiga, que também mexia no ip_forward
sysctl -q -p /etc/sysctl.d/90-envase-forward.conf

# Firewall (deploy/unidade/nftables/nftables.conf): LAN e VPN abertas, WAN fechada. Inclui a
# chave do agente de host (/etc/nftables.d), conferido antes de trocar.
install -d -m 755 /etc/nftables.d
if ! cmp -s deploy/unidade/nftables/nftables.conf /etc/nftables.conf; then
  nft -c -f deploy/unidade/nftables/nftables.conf
  [ -f /etc/nftables.conf.original ] || cp /etc/nftables.conf /etc/nftables.conf.original 2>/dev/null || true
  install -m 755 deploy/unidade/nftables/nftables.conf /etc/nftables.conf
  nft -f /etc/nftables.conf
  echo "firewall aplicado (/etc/nftables.conf)"
fi
systemctl enable --quiet nftables

# Hora: NTP.br para a unidade e servidor de hora da rede local (deploy/unidade/chrony).
if command -v chronyd > /dev/null && ! cmp -s deploy/unidade/chrony/chrony.conf /etc/chrony/chrony.conf; then
  [ -f /etc/chrony/chrony.conf.original ] || cp /etc/chrony/chrony.conf /etc/chrony/chrony.conf.original
  install -m 644 deploy/unidade/chrony/chrony.conf /etc/chrony/chrony.conf
  systemctl restart chrony
  echo "chrony: hora do NTP.br, servida para a rede local"
fi

SERVICOS="envase-core envase-sync envase-gestao envase-host-agent"
cp deploy/unidade/systemd/*.service /etc/systemd/system/
# shellcheck disable=SC2086
systemctl stop $SERVICOS 2>/dev/null || true
trocar_versao $BASE
systemctl daemon-reload
# shellcheck disable=SC2086
systemctl enable --now $SERVICOS
sleep 3
# shellcheck disable=SC2086
systemctl --no-pager --lines=0 status $SERVICOS mosquitto | grep -E '^●|Active:'
