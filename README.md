# Sistema de controle de envase

Controla o envase de produtos por OP em estações com IHM Linux (IXHUB 7"), sistema de envase
Alltronic DA-300 Touch e válvulas num CLP Siemens. Os dados são replicados em três camadas:
estação → unidade (IOT2050) → global.

A arquitetura, as decisões e o cronograma estão no documento
[Sistema de Controle de Envase — Arquitetura e Planejamento](https://claude.ai/artifact/PZdyHmtvQDdBz88R5JViwp).

## Estrutura

Monorepo TypeScript com npm workspaces. Todo nó roda o mesmo código; o papel (estação,
unidade ou global) vem da configuração.

| Pasta                 | O que é                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/core`           | Core do nó: na estação, o ciclo de envase; na unidade, as reservas de OP                                     |
| `apps/web`            | Telas: na estação, a tela de operação do envase (1024×600, toque), no visual DashZoom                        |
| `apps/sync`           | Sync-agent: replica o banco entre estação e unidade pelo MQTT (subida com confirmação, descida por pedido)   |
| `packages/shared`     | Contratos compartilhados: tópicos e mensagens MQTT (zod), registros do DA-300, layout da DB3 do CLP, UUID v7 |
| `packages/conector`   | Base comum dos conectores: MQTT com status retido e LWT, status do equipamento, barramento em memória        |
| `packages/migrations` | Schema Postgres (igual em todos os nós), replicação por outbox e o executor `envase-migrate`                 |
| `connectors/`         | Conectores de hardware: `conn-envase` (DA-300), `conn-clp` (S7, DB3); a criar: conn-leitor, conn-impressora  |
| `dev/`                | Postgres 13 e Mosquitto em Docker, só para desenvolvimento                                                   |
| `docs/`, `db/`        | Material de referência: manual do DA-300, DB3 do CLP, desenho do quadro, ERD original                        |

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

- a cada `CICLO_MS` (100) lê a Central[n] (o eco) e grava a Central inteira com LifeBit = 1;
- o CLP zera o LifeBit: se o conector não vê o zero em `LIFEBIT_TIMEOUT_MS` (1000), o status vai
  para `sem_resposta` ("o CLP não zera o LifeBit") e o eco sai com `conectado: false`;
- grava o que vier em `.../clp/cmd/envase` (validações, Comando, ValvulaAtiva e os valores do DA-300).
  **O core repete o comando** pelo menos a cada segundo: sem comando novo em `COMANDO_VALIDADE_MS`
  (3000), o conector grava validações e Comando zerados, para a válvula não ficar liberada com o core parado;
- publica `.../clp/estado` quando o eco muda (o LifeBit não conta) e a cada segundo;
- mantém `.../clp/status` retido, como o conn-envase.

O CLP precisa da DB3 não otimizada e do acesso PUT/GET liberado. Configuração por ambiente:
`UNIDADE`, `ESTACAO`, `CENTRAL` (1 a 16), `CLP_HOST` (obrigatórias), `CLP_PORTA` (102), `CLP_RACK` (0),
`CLP_SLOT` (1), `CLP_TIMEOUT_MS`, `CICLO_MS`, `LIFEBIT_TIMEOUT_MS`, `COMANDO_VALIDADE_MS`, `MQTT_*`.

Sem o CLP, use o simulador (DB3 em memória; a varredura zera o LifeBit e aplica a regra da válvula:
três validações + Comando + LifeBit vivo):

```bash
node connectors/conn-clp/dist/simulador-cli.js 10102    # "s" STOP/RUN, "c 1" mostra a Central 1
UNIDADE=dev ESTACAO=e1 CENTRAL=1 CLP_HOST=127.0.0.1 CLP_PORTA=10102 MQTT_URL=mqtt://localhost:1884 \
  node connectors/conn-clp/dist/main.js
```

## Core (apps/core)

O papel sai de `no_local.tipo`: numa IHM o core roda o ciclo de envase; no IOT2050, responde às
reservas de OP da unidade.

### Na estação

O ciclo de envase, ligado aos conectores pelo MQTT e ao banco local:

1. Crachá: usuário ativo com `envase.operar` num escopo que cubra a estação.
2. OP: existe, sem conclusão, com status em `OP_STATUS_LIBERADOS`, e a unidade concede a reserva
   (`u/{unidade}/op/reserva`, MQTT 5 com resposta). Sem resposta da unidade, só OP já reservada
   para esta estação no banco local.
3. Produto: na estrutura da OP e hoje numa válvula ativa da estação (dá a ValvulaAtiva).
4. Embalagem: na estrutura da OP.
5. Cada validação liga o seu bit na Central[n] na hora; com as quatro, a tela confirma
   (`.../core/cmd` `confirmar`), o core manda setpoint e frasco ao DA-300 e espera o DA-300 mostrá-los
   antes de abrir a `producao` e mandar Comando = 1.
6. O DA-300 envasa e corta; ao `balanca/envase`, o core conclui a `producao`, volta o Comando a 0 e
   pede a etiqueta. As leituras continuam valendo para o próximo envase (exceto `RELER_APOS_ENVASE`).

DA-300 ou CLP sem resposta, alarme do DA-300 ou LifeBit parado bloqueiam o início; durante um envase,
encerram a `producao` como `falha` e voltam o Comando a 0. O estado da estação sai retido em
`.../core/estado`, para as telas.

Provisório até definir a receita: setpoint = peso nominal da embalagem e frasco =
`equipamento_envase.parametros.valor_frasco`.

Numa IHM nova o core espera o cadastro da estação chegar pelo sync antes de começar.

Configuração por ambiente: `UNIDADE`, `ESTACAO`, `DATABASE_URL` (obrigatórias), `MQTT_*`,
`OP_STATUS_LIBERADOS` (`liberada`), `RELER_APOS_ENVASE` (vazio; `produto,embalagem`),
`RESERVA_TIMEOUT_MS`, `PREPARO_TIMEOUT_MS`, `ENVASE_TIMEOUT_MS`.

### Na unidade

Atende `u/{unidade}/op/reserva`: numa transação, trava a OP e concede a reserva à estação que pediu,
renova a de quem já a tem, ou recusa (reservada em outra estação, OP concluída, OP ou estação
desconhecida). A reserva concedida desce às estações pelo sync. Configuração: `UNIDADE`,
`DATABASE_URL`, `MQTT_*`.

### Teste de ponta a ponta

Sobe a unidade (core e sync, com a carga de teste) e uma estação com o banco vazio (sync, core, web,
conectores e os simuladores do DA-300 e do CLP). Faz o papel do leitor e do operador (pela API da
tela: digita a embalagem e inicia o envase) e confere o envase no banco da estação, no painel da tela
e, depois de subir, no banco da unidade (precisa de `npm run build`, `npm run db:up` e
`socat`):

```bash
dev/e2e/estacao.sh
```

## Tela da estação (apps/web)

Express + Handlebars + Tailwind 3.4 pré-compilado, no visual DashZoom (grafite, ciano, Poppins e
Material Symbols servidos localmente: a IHM fica sem internet). O Chromium do quiosque abre
`http://localhost`.

- O servidor assina o estado do core (`.../core/estado`) e o status dos conectores e monta o painel
  em `src/painel.ts` (toda a regra de apresentação, testada). O navegador recebe o painel pronto por
  SSE (`/eventos`) e só desenha (`public/js/estacao.js`).
- Botões: Iniciar envase (`core/cmd confirmar`), Cancelar envase (com confirmação) e Trocar operador
  (`sair`). As leituras de `DIGITACAO` podem ser digitadas num teclado na tela e vão ao core como
  leitura com `origem: 'tela'`; o crachá fica de fora por padrão.
- Do banco local: o nome da estação e os envases do dia. Com o core parado ou a conexão caída, uma
  cortina cobre a tela. Se a versão das telas mudar (atualização com o quiosque aberto), a página
  recarrega sozinha.
- Escuta só em `127.0.0.1` por padrão (`HOST`), porque a tela manda comandos ao core.

Mudou classe numa view ou no script? `npm run css -w @envase/web` e commite o `public/css/envase.css`.

Configuração: `UNIDADE`, `ESTACAO`, `DATABASE_URL`, `MQTT_*`, `PORTA` (8080; 80 na IHM), `HOST`,
`DIGITACAO` (`op,produto,embalagem`).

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
  dela para subir ao global, e não desce.

Configuração: `UNIDADE`, `DATABASE_URL`, `MQTT_*`.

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
