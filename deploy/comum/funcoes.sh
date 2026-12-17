# Funções dos aplicar.sh da estação e da unidade (source, a partir da pasta do pacote novo).

# Node do nvm do root, com o link estável <base>/node usado pelas units.
usar_node() { # base
  export NVM_DIR=/root/.nvm
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null
  local dir
  dir=$(dirname "$(dirname "$(command -v node)")")
  ln -sfn "$dir" "$1/node"
  echo "node $(node -v) em $dir"
}

# Migrations: o NODE_ID já gravado no banco vale; num banco novo, gera um.
migrar() { # env-do-banco tipo
  ( set -a; . "$1"; set +a
    local id
    id=$(psql "$DATABASE_URL" -Atqc 'select no_id from no_local' 2>/dev/null || true)
    [ -n "$id" ] || id=$(cat /proc/sys/kernel/random/uuid)
    NODE_ID=$id NODE_TIPO=$2 node packages/migrations/dist/cli.js )
}

# no_id do nó, lido do banco.
no_id() { # env-do-banco
  ( set -a; . "$1"; set +a; psql "$DATABASE_URL" -Atqc 'select no_id from no_local' )
}

# Agente de host: configuração e certificado em /etc/envase, fora do app (sobrevivem às
# atualizações e à troca de senha pela tela dele). Certificado próprio de cada equipamento.
agente_host() { # plataforma interface-wifi interface-cabo
  local agente=/etc/envase/host-agent
  install -d -m 700 $agente
  if [ ! -f $agente/cert.pem ]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=$(hostname)" \
      -addext "subjectAltName=DNS:localhost,DNS:$(hostname),IP:127.0.0.1" \
      -keyout $agente/key.pem -out $agente/cert.pem 2>/dev/null
    chmod 600 $agente/key.pem
  fi
  # Impressão da chave pública (não é segredo): o quiosque confia só neste certificado.
  # Fora do /etc/envase (700, só root), para o usuário do quiosque ler.
  install -d -m 755 /usr/local/share/envase
  openssl x509 -in $agente/cert.pem -pubkey -noout | openssl pkey -pubin -outform der |
    openssl dgst -sha256 -binary | base64 > /usr/local/share/envase/host-agent.spki
  chmod 644 /usr/local/share/envase/host-agent.spki
  rm -f /etc/envase/host-agent.spki
  if [ ! -f /etc/envase/host-agent.env ]; then
    ( umask 077
      {
        echo "DEVICE_ID=$(hostname)"
        echo "HOST_PLATFORM=$1"
        echo "HTTPS_ENABLED=true"
        echo "HTTPS_PORT=8443"
        echo "TLS_CERT_PATH=$agente/cert.pem"
        echo "TLS_KEY_PATH=$agente/key.pem"
        echo "AGENT_WIFI_IFACE=$2"
        echo "AGENT_ETH_IFACE=$3"
        echo "MQTT_LOCAL_URL=mqtt://127.0.0.1:1883"
        echo "AGENT_USER=admin"
        echo "AGENT_PASSWORD_HASH=$(node apps/host-agent/scripts/hash-password.js admin)"
        echo "AGENT_SECRET=$(openssl rand -hex 32)"
      } > /etc/envase/host-agent.env )
    echo "agente de host: senha inicial admin/admin (troque na tela do agente)"
  fi
}

# Troca de versão: a atual vira app.anterior.
trocar_versao() { # base
  rm -rf "$1/app.anterior"
  [ -d "$1/app" ] && mv "$1/app" "$1/app.anterior"
  mv "$1/app.novo" "$1/app"
}
