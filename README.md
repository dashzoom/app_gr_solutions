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
| `packages/shared`     | Contratos compartilhados: tópicos e mensagens MQTT (zod), registros do DA-300, layout da DB3 do CLP, UUID v7 |
| `packages/migrations` | Schema Postgres (igual em todos os nós), replicação por outbox e o executor `envase-migrate`                 |
| `connectors/`         | Conectores de hardware (a criar: conn-envase, conn-clp, conn-leitor, conn-impressora)                        |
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
- Cada nó envia um fluxo único e ordenado (`sync/up/{no}`, `sync/down/{unidade}`), para que o pai de um
  registro chegue antes do filho.
