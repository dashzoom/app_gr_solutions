#!/usr/bin/env bash
# Instalado como /usr/local/sbin/envase-estacao-mqtt no IOT2050 (deploy/unidade/aplicar.sh).
# Cadastra (ou atualiza) a estação no broker da unidade: usuário estacao-<estacao> com o
# hash da senha lido da entrada (linha do mosquitto_passwd, gerada na IHM: a senha não
# sai de lá) e a ACL só com os tópicos da bridge dessa estação.
# Uso: envase-estacao-mqtt <estacao> <no_id da estação> < linha-do-passwd
set -euo pipefail
ESTACAO=${1:?uso: envase-estacao-mqtt <estacao> <no_id>}
NO_ID=${2:?uso: envase-estacao-mqtt <estacao> <no_id>}
[[ $ESTACAO =~ ^[a-z0-9_-]+$ ]] || { echo "estação inválida: $ESTACAO" >&2; exit 1; }
[[ $NO_ID =~ ^[0-9a-f-]{36}$ ]] || { echo "no_id inválido: $NO_ID" >&2; exit 1; }
# Caminhos ajustáveis só para o teste (dev/e2e/estacao.sh --ponte).
ETC_ENVASE=${ETC_ENVASE:-/etc/envase}
ETC_MOSQUITTO=${ETC_MOSQUITTO:-/etc/mosquitto}
# shellcheck disable=SC1091
. $ETC_ENVASE/unidade.env
USUARIO=estacao-$ESTACAO
read -r LINHA
[[ $LINHA == "$USUARIO:"* ]] || { echo "a linha do passwd não é do usuário $USUARIO" >&2; exit 1; }

PASTA=$ETC_ENVASE/mqtt-estacoes
install -d -m 700 $PASTA
umask 077
echo "$LINHA" > "$PASTA/$ESTACAO.passwd"
cat > "$PASTA/$ESTACAO.acl" <<ACL
user $USUARIO
topic write sync/up/$NO_ID
topic read sync/ack/$NO_ID
topic read sync/resp/$NO_ID
topic read sync/down/$UNIDADE
topic write sync/pull/$UNIDADE
topic write u/$UNIDADE/op/reserva
topic write u/$UNIDADE/e/$ESTACAO/#
topic read u/$UNIDADE/e/$ESTACAO/core/resposta
topic read u/$UNIDADE/e/$ESTACAO/monitor/pedido
ACL

# Os arquivos do mosquitto são remontados com todas as estações cadastradas.
cat $PASTA/*.passwd > $ETC_MOSQUITTO/envase.passwd
{ echo "# Gerado por envase-estacao-mqtt: não edite."; for f in $PASTA/*.acl; do cat "$f"; echo; done; } \
  > $ETC_MOSQUITTO/envase.acl
if [ -z "${SEM_RELOAD:-}" ]; then
  chown mosquitto:mosquitto $ETC_MOSQUITTO/envase.passwd $ETC_MOSQUITTO/envase.acl
  chmod 640 $ETC_MOSQUITTO/envase.passwd $ETC_MOSQUITTO/envase.acl
  systemctl reload mosquitto 2>/dev/null || systemctl restart mosquitto
fi
echo "estação $ESTACAO cadastrada no broker da unidade ($USUARIO)"

# O nó da estação no banco da unidade: a descida do sync manda a ele só os usuários e as
# atribuições que valem nessa estação.
if [ -f $ETC_ENVASE/db.env ] && command -v psql > /dev/null; then
  (
    set -a
    # shellcheck disable=SC1091
    . $ETC_ENVASE/db.env
    set +a
    psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -v no="$NO_ID" -v est="$ESTACAO" -v un="$UNIDADE" <<'SQL'
insert into no_sistema (id, tipo, unidade_id, estacao_codigo)
select :'no'::uuid, 'estacao', u.id, :'est' from unidade u where u.codigo = :'un' and u.excluido_em is null
on conflict (id) do update
  set tipo = 'estacao', unidade_id = excluded.unidade_id, estacao_codigo = excluded.estacao_codigo,
      excluido_em = null;
SQL
  )
  echo "nó $NO_ID registrado como a estação $ESTACAO"
fi
