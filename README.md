# Sistema de controle de envase

Controla o envase de produtos por OP em estações com IHM Linux (IXHUB 7"), sistema de envase
Alltronic DA-300 Touch e válvulas num CLP Siemens. Os dados são replicados em três camadas:
estação → unidade (IOT2050) → global.

A arquitetura, as decisões e o cronograma estão no documento
[Sistema de Controle de Envase — Arquitetura e Planejamento](https://claude.ai/artifact/PZdyHmtvQDdBz88R5JViwp).

## Estrutura

Monorepo TypeScript com npm workspaces. Todo nó roda o mesmo código; o papel (estação,
unidade ou global) vem da configuração.

| Pasta                 | O que é                                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apps/core`           | Core do nó: na estação, o ciclo de envase; na unidade, as reservas de OP                                                   |
| `apps/web`            | Telas: na estação, a tela de operação do envase (1024×600, toque), no visual DashZoom                                      |
| `apps/gestao`         | Gerenciamento da unidade (no IOT2050): estações, CLP, válvulas, embalagens, parâmetros e usuários                          |
| `apps/sync`           | Sync-agent: replica o banco entre estação e unidade pelo MQTT (subida com confirmação, descida por pedido)                 |
| `packages/shared`     | Contratos compartilhados: tópicos e mensagens MQTT (zod), registros do DA-300, layout da DB3 do CLP, UUID v7               |
| `packages/conector`   | Base comum dos conectores: MQTT com status retido e LWT, status do equipamento, barramento em memória                      |
| `packages/migrations` | Schema Postgres (igual em todos os nós), replicação por outbox e o executor `envase-migrate`                               |
| `connectors/`         | Conectores de hardware: `conn-envase` (DA-300), `conn-clp` (S7, DB3), `conn-leitor` (leitor USB); a criar: conn-impressora |
| `dev/`                | Postgres 13 e Mosquitto em Docker, só para desenvolvimento                                                                 |
| `docs/`, `db/`        | Material de referência: manual do DA-300, DB3 do CLP, desenho do quadro, ERD original                                      |

Os equipamentos não usam Docker: lá os serviços sobem pelo systemd, com o pacote de instalação
adaptado do deploy da borda OEE Box.

## Começar

Precisa de Node 22 ou mais novo e Docker (só no notebook).

```bash
npm install
npm run db:up                 # Postgres 13 em localhost:5433 e Mosquitto em localhost:1884
cp .env.example .env
npm test                      # os testes de banco usam o Postgres do db:up
```

Migrar um banco e gravar nele a identidade do nó:

```bash
DATABASE_URL=postgres://envase:envase@localhost:5433/envase \
NODE_ID=<uuid do nó> NODE_TIPO=estacao npm run migrate
```

A identidade fica na tabela `no_local` (uma linha, não replica), então o usuário dono do banco
basta, sem superusuário. Trocar o `NODE_ID` de um banco já configurado só com `NODE_TROCAR=1`.

| Comando                             | Faz                                                        |
| ----------------------------------- | ---------------------------------------------------------- |
| `npm run build`                     | Compila os pacotes para `dist/`                            |
| `npm test`                          | Testes (vitest)                                            |
| `npm run typecheck`                 | Confere os tipos, testes incluídos                         |
| `npm run lint` / `npm run format`   | ESLint e Prettier                                          |
| `npm run db:up` / `npm run db:down` | Sobe e derruba o ambiente de desenvolvimento               |
| `npm run migrate`                   | Aplica as migrations pendentes (`DATABASE_URL`, `NODE_ID`) |
| `npm run db:schema`                 | Regera `db/schema.sql` a partir das migrations             |

A estrutura inteira do banco fica em [`db/schema.sql`](db/schema.sql), gerada (não editar à mão):
migra um banco temporário e grava o `pg_dump --schema-only`. Toda migration nova vem com
`npm run db:schema` no mesmo commit; um teste falha se a lista de migrations do arquivo ficar para
trás.

## conn-envase (DA-300)

Lê o DA-300 pela RS-485 (Modbus RTU) e conversa com o core pelo MQTT da estação:

- publica `u/{unidade}/e/{estacao}/balanca/estado` quando muda e a cada segundo;
- publica `.../balanca/envase` (QoS 1) uma vez por envase, ao ver o FIM ENVASE APÓS LEITURA;
- aplica `.../balanca/cmd/setpoint` (setpoint e frasco) e confere lendo de volta;
- mantém `.../balanca/status` retido: `online` com `equipamento` `ok` ou `sem_resposta`, e `offline` no LWT.

Configuração por ambiente: `UNIDADE`, `ESTACAO` (obrigatórias), `MQTT_URL`, `MQTT_USUARIO`, `MQTT_SENHA`,
`DA300_PORTA` (`/dev/ttyS5`, a COM5 da IXHUB), `DA300_BAUD` (19200), `DA300_ID` (1), `CICLO_MS`.

Sem o equipamento, use o simulador numa serial virtual:

```bash
socat pty,raw,echo=0,link=/tmp/da300-sim pty,raw,echo=0,link=/tmp/da300-mestre &
node connectors/conn-envase/dist/simulador-cli.js /tmp/da300-sim   # "e 1.002" simula um envase
DA300_PORTA=/tmp/da300-mestre UNIDADE=dev ESTACAO=e1 MQTT_URL=mqtt://localhost:1884 \
  node connectors/conn-envase/dist/main.js
```

## conn-clp (CLP S7, DB3)

Escreve a Central[n] da estação na DB3 do CLP por S7 PUT/GET (cliente próprio, sem dependências,
conferido contra o python-snap7) e conversa com o core pelo MQTT da estação:

- **o CLP e a Central vêm do cadastro da estação** (gestão: Estação → CLP e "Posição na DB3"). O core lê
  do banco local a cada 5 s e publica retido em `.../clp/config` (endereço, DB e Central). Se o cadastro
  muda, o conector zera a Central antiga (válvula fechada) e passa à nova. Se a estação não tem CLP e
  Central no cadastro, não grava em nenhuma Central e o status fica `sem_resposta`. A ligação da IHM com
  a estação é pelo código (`ESTACAO`), definido na instalação;

- a cada `CICLO_MS` (100) lê a Central[n] (o eco) e grava a Central inteira com LifeBit = 1;
- o CLP zera o LifeBit: se o conector não vê o zero em `LIFEBIT_TIMEOUT_MS` (1000), o status vai
  para `sem_resposta` ("o CLP não zera o LifeBit") e o eco sai com `conectado: false`;
- **valores do DA-300 em ciclo, direto do conn-envase**: assina `.../balanca/estado` e
  `.../balanca/envase` e grava o último estado (peso, setpoint, frasco, contador, alarme...) e o último
  valor envasado a cada ciclo, com ou sem o core, porque o CLP faz as verificações dele com esses
  valores. Sem estado novo do DA-300 em `BALANCA_VALIDADE_MS` (3000), grava a balança zerada;
- grava o que vier em `.../clp/cmd/envase` (validações, Comando e ValvulaAtiva, conforme o processo).
  **O core repete o comando** pelo menos a cada segundo: sem comando novo em `COMANDO_VALIDADE_MS`
  (3000), o conector grava validações e Comando zerados, para a válvula não ficar liberada com o core parado;
- publica `.../clp/estado` quando o eco muda (o LifeBit não conta) e a cada segundo;
- mantém `.../clp/status` retido, como o conn-envase.

O CLP precisa da DB3 não otimizada e do acesso PUT/GET liberado. Configuração por ambiente:
`UNIDADE`, `ESTACAO` (obrigatórias), `CLP_PORTA` (102), `CLP_RACK` (0), `CLP_SLOT` (1),
`CLP_HOST` (só para o CLP simulado: substitui o endereço do cadastro), `CLP_TIMEOUT_MS`, `CICLO_MS`, `LIFEBIT_TIMEOUT_MS`, `COMANDO_VALIDADE_MS`,
`BALANCA_VALIDADE_MS`, `MQTT_*`.

Sem o CLP, use o simulador (DB3 em memória; a varredura zera o LifeBit e aplica a regra da válvula:
três validações + Comando + LifeBit vivo; a Central continua vindo do cadastro, pelo core):

```bash
node connectors/conn-clp/dist/simulador-cli.js 10102    # "s" STOP/RUN, "c 1" mostra a Central 1
UNIDADE=dev ESTACAO=e1 CLP_HOST=127.0.0.1 CLP_PORTA=10102 MQTT_URL=mqtt://localhost:1884 \
  node connectors/conn-clp/dist/main.js
```

## conn-leitor (leitor de código USB)

Cada código lido vai a `.../leitor/leitura` com tipo `desconhecido` e `origem: 'leitor'`; o mesmo
código repetido dentro de `LEITOR_REPETIDO_MS` (1000) é ignorado. Status retido `ok` com o leitor
aberto; desplugado, `sem_resposta`, e tenta abrir de novo a cada 2 s.

- `LEITOR_MODO=teclado` (padrão): lê os eventos de tecla do `/dev/input` (teclado americano, Shift,
  Enter ou Tab fecham a leitura). `LEITOR_DISPOSITIVO=auto` pega o primeiro teclado USB em
  `/dev/input/by-id` (o Keyence HR-X é `usb-KEYENCE_HR-X_Series_…-if02-event-kbd`).
- `LEITOR_MODO=serial`: USB CDC (`/dev/ttyACM0`, `LEITOR_BAUD` 9600), uma leitura por linha.

## Instalar

### Unidade (IOT2050)

```bash
npm run build
deploy/instalar-unidade.sh root@<iot2050> --preparar   # uma vez: fuso, pacotes, Node 24, banco
deploy/instalar-unidade.sh root@<iot2050>              # aplicação (e a cada atualização)
VIA=root@<ihm> deploy/instalar-unidade.sh root@192.168.11.254   # quando só a IHM alcança o IOT2050
```

Vai para `/opt/envase/app` (a anterior em `app.anterior`) com as units `envase-core`, `envase-sync`,
`envase-gestao` e `envase-host-agent` (plataforma `iot2050`). Configuração em `/etc/envase/unidade.env` (modelo em
`deploy/unidade/unidade.env.exemplo`); o `--preparar` cria o banco com senha aleatória, guardada só em
`/etc/envase/db.env` (600). O broker da unidade (`deploy/unidade/mosquitto/envase-unidade.conf`) tem
duas portas: `127.0.0.1:1883` para os serviços dela, sem senha, e `:1884` para as estações, com usuário
`estacao-<estacao>` e ACL só com os tópicos da bridge. O cadastro é o `envase-estacao-mqtt` (de
`deploy/unidade/estacao-mqtt.sh`), chamado pelo instalador da estação. O segredo das sessões do
gerenciamento é gerado uma vez em `/etc/envase/gestao.env` (600).

### Estação (IHM)

```bash
npm run build
deploy/instalar-estacao.sh root@<ihm> --preparar       # uma vez: tira o OEE Box, Postgres, Mosquitto, banco, chave SSH
deploy/instalar-estacao.sh root@<ihm>                  # unidade no IOT2050
deploy/instalar-estacao.sh root@<ihm> --clp-simulado   # unidade no IOT2050 e CLP simulado na IHM
deploy/instalar-estacao.sh root@<ihm> --bancada        # unidade local com carga de teste e CLP simulado
```

Envia só o que roda (os `files` de cada workspace, `deploy/comum/pacote.sh`) para `/userdata/envase/app`
(a versão anterior fica em `app.anterior`), roda `npm ci --omit=dev`, as migrations, instala as units
`envase-*`, o agente de host e o quiosque (autostart do usuário `dashzoom`,
`/usr/local/bin/envase-quiosque.sh`). Configuração em `/etc/envase/estacao.env` (modelo em
`deploy/estacao/estacao.env.exemplo`) e o `DATABASE_URL` em `/etc/envase/db.env` (600). Sem modo, o
conn-clp fala com o CLP real do cadastro da estação, na Central do cadastro (testado em 17/12/2026:
192.168.10.1, uma conexão por IHM; o CLP aceita só 3 simultâneas). O `aplicar.sh` tira do
`estacao.env` o `CENTRAL` e o `CLP_HOST` das versões anteriores.

**Preparação (`--preparar`, `deploy/estacao/preparar.sh`):** tira o OEE Box da imagem da IXHUB, acerta o
fuso, instala o Postgres com o cluster em `/userdata/postgresql` (a raiz tem só 2 GB), deixa o Mosquitto
local só em 127.0.0.1, cria o banco `envase` (senha só no `/etc/envase/db.env`) e a chave SSH da IHM.
A IHM sai para a internet pelo IOT2050: ligue "Internet para a rede local" no agente de host da
unidade antes do `--preparar` e da instalação (o `npm ci`), e desligue depois. Numa IHM nova, confira
o relógio (`date`): até a primeira instalação ela não acerta a hora, e o apt recusa os índices com a
data errada. Sem o IOT2050, o apt pode usar a internet do PC por um túnel SOCKS:
`ssh -R 1080 root@<ihm> "APT_PROXY=socks5h://127.0.0.1:1080 bash -s" < deploy/estacao/preparar.sh`.
Depois, no IOT2050, a chave da IHM entra no `/root/.ssh/authorized_keys` presa ao cadastro da própria
estação, e a IHM recebe a chave do IOT2050 conferida no `known_hosts`:

```
restrict,command="set -f; set -- $SSH_ORIGINAL_COMMAND; [ \"$1\" = envase-estacao-mqtt ] && [ \"$2\" = <estacao> ] && exec /usr/local/sbin/envase-estacao-mqtt \"$2\" \"$3\"" ssh-ed25519 … envase-<hostname>
```

**Bridge com a unidade:** com `UNIDADE_HOST` no `estacao.env`, o `aplicar.sh` gera a senha da estação
(fica só na IHM, em `/etc/envase/bridge.env`), escreve `/etc/mosquitto/conf.d/envase-bridge.conf` (de
`deploy/estacao/mosquitto/envase-bridge.conf.modelo`, MQTT 5, para levar as respostas da reserva e do
sync) e cadastra a estação no broker da unidade mandando só o hash, pelo ssh da IHM no IOT2050. Sobem
`sync/up/<no>`, `sync/pull/<u>`, `u/<u>/op/reserva`, o hardware e os status da estação; descem
`sync/ack/<no>`, `sync/down/<u>`, `sync/resp/<no>` e `u/<u>/e/<e>/core/resposta`.

**Da bancada para o IOT2050:** o banco da unidade provisória (`envase_unidade`, na IHM) vai inteiro para
o IOT2050, com o mesmo `no_id`: a estação continua de onde estava, sem refazer a carga. Uma vez, com o
IOT2050 preparado e a unidade instalada:

```bash
# no IOT2050 (que entra na IHM com a chave dele): para a unidade da IHM e a do IOT2050,
# troca o banco novo pela cópia da bancada e sobe de novo
ssh root@192.168.11.253 systemctl stop envase-bancada-core-unidade envase-bancada-sync-unidade
systemctl stop envase-core envase-sync
su postgres -c "psql -q -c 'drop database envase with (force)' -c 'create database envase owner envase'"
ssh root@192.168.11.253 "su postgres -c 'pg_dump -Fc envase_unidade'" |
  su postgres -c 'pg_restore -d envase --no-owner --role=envase'
systemctl start envase-core envase-sync
# daqui: estação sem a unidade local, com a bridge (e o CLP ainda simulado)
VIA=root@192.168.11.254 deploy/instalar-estacao.sh root@192.168.11.253 --clp-simulado
```

Feito na bancada em 16/12/2026: o IOT2050 de teste é a unidade `u1` e a IHM roda com `--clp-simulado`.
O firewall do IOT2050 (`deploy/unidade/nftables/nftables.conf`) abre a LAN e a VPN e fecha a WAN
(a `eno2` tem IPv6 público): lá só entram o SSH pelo IPv4, o DHCP e o ICMP. Ele inclui
`/etc/nftables.d/*.nft`, onde o agente de host grava a chave "Internet para a rede local" (a
liberação LAN → WAN na chain `lan_internet` e o NAT; desligada por padrão). O `ip_forward` fica
sempre em 1 (`/etc/sysctl.d/90-envase-forward.conf`): a VPN usa o IOT2050 como gateway para a LAN.

**Hora:** o IOT2050 acerta pelo NTP.br e serve a hora para a rede local (chrony,
`deploy/unidade/chrony/chrony.conf`; sem internet, serve o próprio relógio). O `aplicar.sh` da estação
aponta o `systemd-timesyncd` da IHM para o `UNIDADE_HOST` (`/etc/systemd/timesyncd.conf.d/envase.conf`).

A bancada (`deploy/bancada/`) é provisória: some quando a IHM ligar no CLP real. As cargas da bancada
saem de `node deploy/bancada/gerar-semente.ts` (operadores com PIN 1001 e 1004, senha 1234).

## Core (apps/core)

O papel sai de `no_local.tipo`: numa IHM o core roda o ciclo de envase; no IOT2050, responde às
reservas de OP da unidade.

### Na estação

O ciclo de envase, ligado aos conectores pelo MQTT e ao banco local. O leitor manda os códigos sem
tipo (`desconhecido`); o core reconhece pelo cadastro, preferindo a leitura esperada agora. O
operador pode tocar num campo da tela (`core/cmd selecionar`): a próxima leitura vai para ele. Depois
do operador, OP, produto e embalagem vêm em qualquer ordem e cada leitura é validada com o que já foi
lido (o que foi lido antes da OP e não é dela fica marcado como erro quando a OP chega). Leitura
recusada fica no campo (`erros` no estado; vermelho na tela).

Cada campo aceita só os modos que o administrador permite (`entrada.*`): `leitor`, `digitado`,
`lista` e, no operador, `pin`. Ex.: tudo só pelo leitor, ou a OP só pela lista das OPs prontas para a
estação (com `op.confirmar_*` desligados, produto e embalagem vêm da estrutura e a válvula libera).

1. Operador: crachá, ou PIN (`usuario.login`) e senha (`usuario.senha_hash`, scrypt) pela tela; usuário
   ativo com `envase.operar` num escopo que cubra a estação. Cinco PINs errados seguidos travam a
   identificação por PIN por 60 s. Com
   `operador.identificacao = por_op`, o crachá é lido a cada OP (encerrar a OP tira o operador); com
   `por_turno`, vale por `operador.turno_horas` e várias OPs seguem sem novo crachá.
2. OP: na integração (existe, sem conclusão, status em `OP_STATUS_LIBERADOS`) e com a reserva
   concedida pela unidade (`u/{unidade}/op/reserva`, MQTT 5 com resposta; sem resposta, só OP já
   reservada para esta estação). O **produto acabado** é o da OP (`produto_final_id`), e o granel e a
   embalagem vêm da estrutura: o granel precisa estar numa válvula da estação (só um; dois graneis da
   OP nas válvulas daqui recusam a OP). Com `op.confirmar_produto`, o operador **valida o produto lendo
   o código do produto acabado** (o granel não é lido); com `op.confirmar_embalagem`, lê a embalagem.
   Também dá para digitar ou escolher na lista, conforme `entrada.*`.
3. OP fora da integração (`op.permitir_manual`): a tela pergunta; confirmada, vira OP manual (sem
   reserva), o operador lê o produto acabado (um dos da estação, `estacao_produto`, ou qualquer um se
   não houver vínculo); a estrutura dele (`produto_estrutura`) diz o granel (numa válvula daqui) e a
   embalagem, que é lida, digitada ou escolhida (sem embalagem na estrutura, só as vinculadas à
   estação em `estacao_embalagem`, se houver).
4. Tudo confirmado e sem bloqueio: o core manda ao DA-300 **setpoint = peso do produto acabado** e
   **frasco = peso da embalagem** (o campo Peso do cadastro de produtos; sem ele, a OP ou a leitura é
   recusada) e, quando o DA-300 os mostra, libera (Comando = 1). Cada `balanca/envase` vira uma `producao` concluída com os
   `consumo`s (produto em kg, embalagem 1 un) numa transação, e a etiqueta é pedida com o UUID da
   produção. A estação segue liberada para o próximo envase até encerrar a OP; `envase.reler` lista
   as leituras a confirmar de novo a cada envase.
5. Plano da OP (do ERP): envases previstos = soma das embalagens da estrutura (sem elas, a quantidade
   da OP) e kg previstos = soma dos produtos. Os envases e os kg já feitos nesta estação contam desde
   o banco (retomar a OP continua de onde parou). Com `op.bloquear_ao_completar` (true), ao chegar
   nos previstos o Comando volta a 0, a válvula fecha e a tela troca Encerrar OP por **Concluir OP**
   (`core/cmd concluir_op`): grava `data_conclusao` e status `concluida` na OP, fecha a reserva da
   estação (tudo sobe para a unidade) e a OP sai das listas. Ler de novo uma OP já completa também
   é recusado. OP manual não tem plano: só conta envases e kg, e termina com Encerrar OP.
6. Filtros de repique do sinal de envase (um envase ignorado vira evento `envase_ignorado`, com o
   motivo, e aviso na tela): `envase.intervalo_minimo_s` (2): um envase menos de N s depois do
   anterior não conta; `envase.peso_rearme` (null = o valor de frasco do DA-300; 0 desliga): depois
   de um envase, o próximo só conta quando a balança tiver descido abaixo desse peso (a embalagem
   cheia saiu). No conn-envase, o mesmo envase relido (peso e tempo iguais em até 3 s, quando o DA-300
   levanta o flag de novo) não é publicado.
7. **Cancelar a OP** (lida ou escolhida errada): botão "Cancelar OP" no cartão da OP, com o motivo.
   Com `op.cancelar_exige_supervisor` (true), pede PIN e senha de quem tem a permissão `op.cancelar`
   na estação (Supervisor e administradores, migration 0012); desligado, o próprio operador cancela.
   A reserva da OP é liberada (`reserva_op.fim` e `liberada_por`) para outra estação, a válvula fecha e
   ficam o evento `op_cancelada` e a auditoria `op.cancelar`. Os envases já feitos continuam
   registrados (cancele-os na consulta, se preciso).

Cancelar envase (na consulta da tela): com `envase.cancelar_exige_supervisor` (true) pede PIN e senha
de quem tem `envase.cancelar`; desligado, fica em nome do operador identificado (sem operador, recusa).

Cada validação liga o seu bit na Central[n] na hora. A tela mostra, no cartão "Comando da válvula",
o que o core manda à Central agora (`clp_comando` no estado): **Mandando abrir** com Comando 1 e a
válvula ativa, ou **Fechada** (Comando 0, com a válvula selecionada ou nenhuma), as três validações
(O, P, E) e o aviso se o CLP estiver sem resposta. DA-300 ou CLP sem resposta, alarme do DA-300 ou
LifeBit parado bloqueiam: o Comando volta a 0 e a estação libera de novo sozinha quando o bloqueio
some. Se o DA-300 não confirmar o setpoint, a tela oferece tentar de novo (`core/cmd liberar`). O
estado da estação sai retido em `.../core/estado`, para as telas.

Parâmetros na tabela `parametro` (valor da unidade, sobrescrito pelo da estação): `operador.identificacao`
(`por_op`), `operador.turno_horas` (8), `op.confirmar_produto` (true), `op.confirmar_embalagem` (true),
`op.permitir_manual` (true), `op.cancelar_exige_supervisor` (true), `envase.cancelar_exige_supervisor`
(true), `op.bloquear_ao_completar` (true),
`envase.reler` ([]),
`envase.intervalo_minimo_s` (2), `envase.peso_rearme` (null), `entrada.operador` (`["leitor","pin"]`),
`entrada.op`, `entrada.produto` e `entrada.embalagem` (`["leitor","digitado","lista"]`).

Numa IHM nova o core espera o cadastro da estação chegar pelo sync antes de começar.

Configuração por ambiente: `UNIDADE`, `ESTACAO`, `DATABASE_URL` (obrigatórias), `MQTT_*`,
`OP_STATUS_LIBERADOS` (`liberada`), `RESERVA_TIMEOUT_MS`, `PREPARO_TIMEOUT_MS`.

### Na unidade

Atende `u/{unidade}/op/reserva`: numa transação, trava a OP e concede a reserva à estação que pediu,
renova a de quem já a tem, ou recusa (reservada em outra estação, OP concluída, OP ou estação
desconhecida). A reserva concedida desce às estações pelo sync. Configuração: `UNIDADE`,
`DATABASE_URL`, `MQTT_*`.

### Teste de ponta a ponta

Sobe a unidade (core e sync, com a carga de teste) e uma estação com o banco vazio (sync, core, web,
conectores e os simuladores do DA-300 e do CLP). Faz o papel do leitor e do operador (pela API da
tela: PIN e senha, embalagem escolhida na lista, encerrar a OP), envasa a OP3 inteira (4 de 4: a
válvula fecha sozinha; um envase repetido pelo DA-300 é descartado), conclui a OP e confere produções e consumos no banco da estação, o progresso, os registros
e as consultas da tela e, depois de subir, o banco da unidade (precisa de `npm run build`, `npm run db:up` e
`socat`):

```bash
dev/e2e/estacao.sh
dev/e2e/estacao.sh --ponte   # unidade e estação em brokers separados, ligados pela bridge do deploy
```

O `--ponte` usa as configs reais do deploy: o broker da unidade, o cadastro da estação
(`estacao-mqtt.sh`, com o hash de `deploy/comum/hash-mosquitto.js`) e a bridge gerada. Sobe dois
Mosquitto em container na rede do host (portas 1883 e 1884 da unidade, 1885 da estação): pare antes
o Mosquitto do `db:up`, que usa a 1884.

## Tela da estação (apps/web)

Express + Handlebars + Tailwind 3.4 pré-compilado, no visual DashZoom (grafite, ciano, Poppins e
Material Symbols servidos localmente: a IHM fica sem internet). O Chromium do quiosque abre
`http://127.0.0.1:8080`.

- O servidor assina o estado do core (`.../core/estado`) e o status dos conectores e monta o painel
  em `src/painel.ts` (toda a regra de apresentação, testada). O navegador recebe o painel pronto por
  SSE (`/eventos`) e só desenha (`public/js/estacao.js`).
- Layout em três colunas: à esquerda as identificações em cartões compactos; no centro a OP em
  andamento (lote, data prevista, contagem `2/4`, kg feitos / previstos, barra de progresso e a
  tabela dos envases da OP, do banco local); à direita a balança, o último envase, o dia e os botões.
- Cada campo é um cartão: verde validado, vermelho lido e recusado (com o código e o motivo). Tocar
  num cartão seleciona o campo (`/api/selecionar`) e abre o que o administrador permite: ler com o
  leitor, a lista (`/api/opcoes/:campo`, escolha em `/api/escolher`), o teclado (`/api/leitura`) ou,
  no operador, PIN e senha (`/api/identificar`). A lista de OPs é uma tabela (OP, produto, lote,
  data, quantidade, embalagem e envases feitos/previstos). As listas saem do banco local: OPs liberadas com
  produto numa válvula daqui e embalagem com peso na estrutura, sem reserva em outra estação; os
  produtos das válvulas (da OP, se houver); as embalagens da OP ou as vinculadas à estação.
- Barra superior: o nome da estação com a Central do CLP do cadastro ("Central 1"; vem do
  `clp/config` do core) e, embaixo, a unidade com o endereço e a DB do CLP.
- Limpar leituras (embaixo dos cartões, com confirmação): leituras erradas saem (OP, produto,
  embalagem e as recusas) e o operador continua; evento `leituras_limpas` quando havia OP. A reserva
  da OP fica com a estação, como na troca de operador; para soltá-la, Cancelar OP.
- Botões: Encerrar OP (com confirmação), Cancelar OP (no cartão da OP, com motivo e, se o parâmetro
  pedir, PIN e senha do supervisor), Tentar de novo quando o DA-300 não confirma o setpoint
  (`core/cmd liberar`) e Trocar operador (`sair`). OP fora da integração abre a pergunta (usar como OP
  manual ou descartar).
- Os IDs curtos na tela são os 8 últimos caracteres do UUID (o começo de um UUIDv7 é o relógio e se
  repete entre envases próximos); a etiqueta leva o UUID inteiro.
- Menu (canto superior direito): consulta de envases (OP atual, hoje, 7 dias; `/api/consulta/envases`,
  ou `?op=` para uma OP), OPs da estação (`/api/consulta/ops?de=&ate=`: as da integração com data
  prevista ou envases no período, e as manuais; situação liberada, em andamento, completa, concluída
  ou manual; cada OP abre a lista dos envases dela), Configurações do equipamento, que abre o agente
  de host (`AGENTE_URL`), e Gerenciamento, que abre
  `GERENCIAMENTO_URL` (a tela de administração da unidade, fases F3/F4) ou avisa que ainda não está
  instalada.
- Cancelar envase (na consulta de envases): motivo, depois PIN e senha de quem tem `envase.cancelar`
  na estação. A tela pede ao core por MQTT 5 com resposta (`.../core/supervisor`, só no broker
  local); o core confere, marca a produção como cancelada, audita e volta o contador da OP. O
  teclado tem ⇧ para minúsculas.
- O core audita a entrada, a recusa e a saída do operador e a conclusão da OP.
- O leitor USB também digita como teclado no Chromium: a página descarta as teclas, para um Enter do
  leitor não apertar um botão.
- Do banco local: o nome da estação e os envases do dia. Com o core parado ou a conexão caída, uma
  cortina cobre a tela. Se a versão das telas mudar (atualização com o quiosque aberto), a página
  recarrega sozinha.
- Escuta só em `127.0.0.1` por padrão (`HOST`), porque a tela manda comandos ao core.

Mudou classe numa view ou no script? `npm run css -w @envase/web` e commite o `public/css/envase.css`.

Configuração: `UNIDADE`, `ESTACAO`, `DATABASE_URL`, `MQTT_*`, `PORTA` (8080), `HOST`,
`OP_STATUS_LIBERADOS` (`liberada`, o mesmo do core), `GERENCIAMENTO_URL` (o gerenciamento da
unidade; o menu acrescenta `?quiosque=1`), `AGENTE_URL`
(`https://127.0.0.1:8443/`).

## Gerenciamento da unidade (apps/gestao)

Telas web no IOT2050 (`http://` e `https://` direto no endereço dele, portas 80 e 443) para configurar a unidade, com o menu em grupos
(Gerenciamento: painel, programação, ordens de produção e relatórios; Configurações: estações e válvulas, produtos, CLP,
parâmetros e grade de horários; Acesso: usuários e papéis; Outros: auditoria e monitor de dados e comunicação).
Parâmetros: padrão, valor da unidade ou próprio da estação, catálogo em
`packages/shared/src/parametros.ts`. Usuários com papéis por escopo. Grava no banco da unidade; o sync desce às estações. Abre na IHM pelo Menu > Gerenciamento
(`GERENCIAMENTO_URL` do `estacao.env`) com `?quiosque=1`, que liga o teclado virtual e o "Voltar à
operação"; no notebook, pela VPN, em `https://192.168.11.254/` (certificado próprio, gerado pelo `aplicar.sh` em
`/etc/envase/gestao/`: o navegador pede para aceitar uma vez) ou `http://192.168.11.254/`.

- Entra quem tem permissão de gestão (`config.*.editar`, `usuario.gerenciar`, `producao.ver` ou
  `relatorio.ver`); o menu mostra só as áreas permitidas. Login e falhas vão para a auditoria.
- Sem nenhum usuário com `usuario.gerenciar`, o instalador cria (ou reativa) `admin` / `admin`, como
  Administrador da unidade, que troca a senha no primeiro acesso. À mão:
  `node apps/gestao/dist/admin.js` com `UNIDADE` e `DATABASE_URL`.
- Ninguém desativa a si mesmo, nem tira os próprios papéis ou a própria senha.
- Papéis: criar, alterar e excluir (só sem usuários). Quem edita só marca ou desmarca as
  permissões que tem, e só dá ou tira papéis cujas permissões tem; papel usado no escopo global
  não se altera na unidade; ninguém tira de si o acesso aos usuários.
- Produtos (`config.produto.editar`): um cadastro só, por tipo: `granel` (o das válvulas, a
  matéria-prima), `acabado` (o produto final da OP), `embalagem` e `outro`, com a estrutura
  (componentes e quantidades). Os que vêm do ERP (`origem = erp`) não se excluem.
- Estação: as válvulas ficam dentro dela (cada uma com um produto a granel), e ela tem os produtos
  acabados que pode envasar e as embalagens liberadas (`estacao_produto`, `estacao_embalagem`).
  Sem nenhum acabado marcado, a estação aceita qualquer OP; com algum, recusa OP de outro produto.
- Ordens de produção (`producao.ver` para consultar, `programacao.editar` para mexer): as do ERP
  (`origem = erp`, padrão da coluna: só consulta) e as manuais, cadastradas aqui com a estrutura
  do produto vezes a quantidade (o produto precisa ter estrutura). OP manual sem envase se exclui;
  com envase, cancela-se pelo status.
- Programação (`programacao.editar`, dos administradores e do supervisor), como no OEE Box: quadro
  com uma coluna por estação e a fila geral (sem estação = qualquer estação com o produto numa
  válvula), arrastar ou setas e "Mover para…"; lista; exportar e importar CSV (`estacao`, `op`,
  `produto_codigo`, `quantidade`, `lote`, `data_prevista`, `inicio_previsto`, `observacao`; OP
  nova vira manual, OP aberta que já existe só muda a programação). Fica em `programacao_op`
  (estação, posição, início previsto, observação), separada da OP porque a OP também é gravada
  pela estação e pelo conn-erp. Não programa para estação incompatível (granel fora das válvulas,
  acabado fora da lista) nem tira de estação uma OP em envase. Na estação, a lista de OPs mostra
  as programadas para ela pela fila, depois as da fila geral; o core e a reserva na unidade
  recusam OP programada para outra estação.
- Crachá (`usuario.gerenciar`): cartão CR80 para imprimir, com o QR do `usuario.codigo`, que o
  leitor da estação lê no login. "Gerar código novo" troca o código e invalida o crachá antigo.
- Grade de horários (`config.horario.editar`): versões por unidade com vigência, cada uma com os
  turnos (nome, início, fim, dias e cor; fim antes do início vira o dia seguinte; turnos não se
  sobrepõem). Versão em vigor ou passada não se edita: cria-se outra a partir dela. A função
  `envase_turno(unidade, ts)` dá o turno de um instante; os relatórios filtram e agrupam por turno
  e o painel mostra o turno atual.
- Relatórios (`relatorio.ver`): totais do período, agrupados por dia, estação, produto,
  embalagem, operador ou OP; lista dos envases; a OP com planejado × feito e consumido; CSV para o
  Excel em português (`;`, vírgula decimal).
- Auditoria (`auditoria.ver`, dos administradores): logins, alterações e ações de supervisor, do
  gerenciamento e das estações (que sobem pelo sync), com o que mudou em cada registro.
- Monitor de dados e comunicação (`monitor.ver`, dos administradores): as últimas 300 mensagens do broker da
  unidade, em memória, ao vivo (SSE), com filtro por tipo, origem e texto, pausa, limpeza e
  download em JSON; senha, PIN, hash, segredo e token aparecem mascarados. Mostra os conectores de
  cada estação (status retido e a última mensagem). O tráfego que fica só na estação (balança, CLP,
  leitor, tela) chega pelo espelho: o botão "Espelhar" publica `u/{u}/e/{e}/monitor/pedido` com
  `{ ate }` (3 min, renovado enquanto a página está aberta, no máximo 10 min) e o sync da estação
  copia o tráfego local para `u/{u}/e/{e}/monitor/espelho`, mascarado e limitado a 25 mensagens
  por segundo. Fechou a página, ele para.

```bash
npm run build -w @envase/gestao
npm run css -w @envase/gestao      # mudou classe numa view? commite o public/css/gestao.css
```

Configuração: `UNIDADE`, `DATABASE_URL`, `MQTT_URL` (`mqtt://127.0.0.1:1883`), `PORTA` (80), `PORTA_HTTPS` (443; 0 desliga), `GESTAO_CERT` e `GESTAO_CHAVE`
(`/etc/envase/gestao/cert.pem` e `key.pem`),
`HOST`, `GESTAO_SEGREDO` (32+ caracteres), `GESTAO_SESSAO_MIN` (60), `OPERACAO_URL`
(`http://127.0.0.1:8080/`, o "Voltar à operação" do quiosque). `AGENTE_URL` (vazio: o menu
"Agente da unidade" abre `https://<endereço da gestão>:8443/`; não aparece no quiosque da IHM).

## Sync-agent (apps/sync)

Replica o banco entre a estação e a unidade pelo MQTT; o papel sai de `no_local.tipo`.

- Subida: o nó publica o seu `sync_outbox` em `sync/up/{no}`, um lote por vez, em ordem. O pai aplica
  numa transação (upsert por `id` que só troca por `versao` maior), guarda o cursor do remetente em
  `sync_cursor` e confirma em `sync/ack/{no}`; sem confirmação, o lote é reenviado. Reenviar é seguro.
- Descida: a unidade publica retido em `sync/down/{unidade}` o último seq que tem para descer. A
  estação pede o que falta com `sync/pull/{unidade}` (MQTT 5 com resposta em `sync/resp/{no}`), a
  partir do seu cursor, até alcançar; também pede a cada 10 s. Uma estação nova pede desde o 0 e
  recebe a carga inteira, por isso o outbox da unidade não é podado.
- Só entidades de `sync_entidade` são aceitas. O que a unidade recebe de uma estação entra no outbox
  dela para subir ao global e também desce para as outras estações (ex.: a reserva fechada por
  Cancelar ou Concluir OP); a própria estação recebe de volta a mesma versão, e o upsert a ignora.
- Um item que o banco recusa por uma regra de integridade (chave estrangeira para um registro que
  ainda não chegou, índice único que outro item vai liberar) não trava a replicação: dentro do
  lote ele volta para o fim enquanto houver progresso; se ainda assim não entrar, fica em
  `sync_pendente` (com o erro e as tentativas), o cursor segue e ele é tentado de novo a cada lote do
  mesmo remetente, até entrar ou chegar uma versão mais nova do registro. O log do sync avisa
  ("item(ns) esperando outro registro"). Outro erro (coluna que não existe: versões diferentes entre
  os nós) ainda falha o lote, que é pedido de novo depois da atualização.
- Usuários e atribuições descem só para onde valem: a unidade acha a estação do nó em
  `no_sistema` (registrada pelo `envase-estacao-mqtt` na instalação) e manda os usuários com
  atribuição global, da unidade ou daquela estação. Com cada atribuição vai o usuário como está
  agora, para quem ganha acesso depois. Nó sem registro recebe o resto, sem usuários; quando a
  estação passa a ser conhecida (cadastrada, reativada, código trocado ou IHM registrada), as
  atribuições que valem nela voltam ao outbox e os usuários descem. Colunas que apontam para um
  usuário (`reserva_op.liberada_por`, `valvula_produto.usuario_id`) descem vazias onde ele não vale,
  e o usuário que vale vai no lote antes da linha que aponta para ele. A resposta
  traz `ate_seq` (até onde leu) e só vai ao tópico do próprio nó, então uma estação não pede pela
  outra.

- Na estação, com `ESTACAO` no ambiente (o `estacao.env`), uma segunda conexão atende o espelho do
  monitor de dados e comunicação da gestão (ver acima); sem pedido, não assina nada além do tópico do pedido.

Configuração: `UNIDADE`, `DATABASE_URL`, `MQTT_*`, `ESTACAO` (só na estação).

## Convenções

- Nomes em português e `snake_case` no banco, nas mensagens MQTT e nas colunas, como na borda OEE Box.
- Chave técnica UUID v7 em todas as tabelas. Códigos do Totvs são únicos por unidade.
- Migration aplicada não se edita: crie uma nova. O executor recusa uma migration já aplicada que mudou.

## Replicação no banco

Toda tabela replicada tem `origem_no_id`, `versao`, `criado_em`, `atualizado_em` e `excluido_em`.
Os gatilhos fazem o resto, na mesma transação da gravação:

- Gravação local: `versao` começa em 1 e sobe a cada alteração, e `origem_no_id` é o nó que criou.
- Toda gravação entra no `sync_outbox`, marcada para subir ao pai e/ou descer aos filhos conforme
  `sync_entidade`. Nada volta para quem enviou: o que veio do pai não sobe, o que veio de um filho não desce.
- Ao aplicar dados recebidos, o sync-agent usa `set local envase.sync_origem = 'pai'` (ou `'filho'`), e
  os valores de origem são mantidos.
- Exclusão física é recusada: preencha `excluido_em`, que também replica.
- Cada nó envia um fluxo único e ordenado (`sync/up/{no}` para cima; para baixo, pedido pelo filho), para
  que o pai de um registro chegue antes do filho.
