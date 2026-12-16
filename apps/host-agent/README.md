# Agente de host - Dashzoom OEE

Roda no **sistema operacional** do dispositivo (não em container) e executa o
que só o host consegue fazer — wifi (`nmcli`), reiniciar serviços, reboot —
por **duas portas de entrada**: uma interface **web** local (pra um técnico
configurar o device na rede ou na própria tela de 7") e o **MQTT local**
existente (pra automação/plataforma). As duas chamam exatamente as mesmas
funções — não há lógica duplicada entre elas.

## Por que existe

O núcleo do OEEBox (`oee_box_dashzoom`) não tem (e não deve ter) acesso a
`nmcli`/systemd/reboot — isso muda por hardware/SO, e o núcleo precisa ficar
igual em qualquer dispositivo. Em vez de acoplar essa lógica lá, o Node-RED/
oee_box só **publica um comando** ou aponta o usuário pra cá, e o agente
executa. O que muda por dispositivo fica isolado em `src/platforms/` — hoje
`ixhub.js` e `orangepi-pc-plus.js` (systemd nativo, sem Docker), escolhido
por `HOST_PLATFORM` (o `instalar.sh` de cada hardware grava no `.env`).

## Interface web

| Rota | Auth | Ação |
|---|---|---|
| `GET/POST /login` | pública | login (usuário/senha do `.env`) |
| `POST /logout` | sim | encerra sessão |
| `POST /api/senha` | sim | `{atual, nova, confirmacao}` — troca a senha do admin (regrava `AGENT_PASSWORD_HASH` no `.env`) |
| `GET /` | sim | dashboard (status, hardware, rede, wifi, serviços, nome do equipamento, reboot) |
| `GET /api/status` | sim | device_id, plataforma, versão (git), uptime |
| `GET /api/interfaces` | sim | `ip -j a` |
| `GET /api/wifi/scan` | sim | redes visíveis |
| `GET /api/wifi/connections` | sim | perfis wifi salvos (nmcli) |
| `POST /api/wifi/connections/up` | sim | `{name}` — reconecta um perfil salvo |
| `POST /api/wifi/connections/delete` | sim | `{name}` — apaga um perfil salvo |
| `POST /api/wifi/connect` | sim | `{ssid, psk}` — conecta (cria/atualiza o perfil) |
| `GET /api/service/status?name=` | sim | `app\|conector\|vpn\|mqtt` |
| `POST /api/service/restart` | sim | `{name}` (allowlist) |
| `GET /api/network/:iface` | sim | IP atual (DHCP/fixo) — `:iface` = `wifi\|eth` |
| `POST /api/network/:iface/dhcp` | sim | volta pra DHCP |
| `POST /api/network/:iface/static` | sim | `{address, gateway, dns}` — IP fixo |
| `GET /api/hostname` | sim | hostname atual do equipamento e o `padrao` (`dashzoom-<MAC do cabo>`, ou null) |
| `POST /api/hostname` | sim | `{hostname}` — troca o nome do equipamento (D7, ver abaixo) |
| `POST /api/reboot` | sim | reinicia o dispositivo |
| `GET /health` | pública | health check (kiosk/monitoramento) |

Login exige `AGENT_USER`/`AGENT_PASSWORD_HASH`/`AGENT_SECRET` configurados no
`.env` — sem eles o agente recusa subir (sem default inseguro). Toda ação
mutável é `POST`, cookie de sessão `HttpOnly`. Gere o hash da senha com:

```bash
node scripts/hash-password.js "<senha>"
```

Depois de instalado, a senha pode ser trocada pelo card **"Senha do admin"**
no painel (senha atual + nova + confirmação, mínimo 6 caracteres): vale na
hora, sem reiniciar, e as outras sessões abertas caem (o token carrega a
versão da senha).

Há também um link direto pra cá na tela do OEEBox (menu Administração →
"Agente de Host") e um link de volta daqui pro OEEBox — montados pelo
hostname atual, então funcionam em qualquer rede/IP.

**IP fixo/DHCP**: `:iface` na API é um nome **lógico** (`wifi`/`eth`), nunca o
device real — resolvido via `AGENT_WIFI_IFACE`/`AGENT_ETH_IFACE` no `.env` e,
por baixo, pro profile nmcli associado a esse device (cabo e wifi são só
"connections" de tipo diferente pro NetworkManager, mesma API pros dois).
⚠️ Aplicar um IP fixo errado na interface que você está usando pra acessar
esta própria tela derruba o acesso até alguém corrigir com acesso
físico/console — confirme os dados antes de aplicar.

## MQTT local (mantido, aditivo)

Mesmo protocolo de sempre — automações existentes continuam funcionando:

| Comando (`device/<DEVICE_ID>/cmd/...`) | Payload | Ação |
|---|---|---|
| `wifi/scan` | — | lista redes |
| `wifi/connections` | — | perfis wifi salvos |
| `wifi/connections/up` | `{"name":"X"}` | reconecta um perfil salvo |
| `wifi/connections/delete` | `{"name":"X"}` | apaga um perfil salvo |
| `wifi/connect` | `{"ssid":"X","psk":"Y"}` | conecta no WiFi (cria/atualiza o perfil) |
| `interfaces` | — | `ip -j a` |
| `version` | — | commit/branch instalado |
| `service/status` | `{"name":"vpn"}` | status do serviço |
| `service/restart` | `{"name":"vpn"}` | reinicia (allowlist: app/conector/vpn/mqtt) |
| `vpn/restart`, `app/restart` | — | atalhos (compat. com o agente bash antigo) |
| `network/status` | `{"iface":"eth"}` | IP atual (`iface`: `wifi\|eth`) |
| `network/dhcp` | `{"iface":"eth"}` | volta pra DHCP |
| `network/static` | `{"iface":"eth","address":"192.168.1.50/24","gateway":"192.168.1.1","dns":"8.8.8.8"}` | IP fixo |
| `hostname` | — | hostname atual |
| `hostname/set` | `{"hostname":"dashzoom-linha-3"}` | troca o nome do equipamento (D7) |
| `reboot` | — | reinicia o dispositivo |

Resposta em `device/<DEVICE_ID>/res/<ação>`.

**Hardware do equipamento (D6):** o agente publica a coleta do hardware
(`src/core/hardware.js`: serial, modelo, versão, rede, CPU/RAM/disco,
temperaturas, serviços, quedas da VPN) em `oeebox/equipamento/hardware`
(qos 1, retido) ao conectar, a cada 15 min e a cada mensagem em
`oeebox/equipamento/hardware/coletar`. O OEEBox repassa para a plataforma.
Contrato: `oee_box_dashzoom/docs/CONTRATOS.md` (3.x). Na web: `GET /api/hardware`, mostrado no card **Hardware** do painel (temperatura, processador, memória, ligado há, discos, modelo, sistema; atualiza a cada minuto).

**Nome do equipamento (hostname, D7):** card **Dispositivo** do painel,
`POST /api/hostname` ou o comando `hostname/set` (`src/core/hostname.js`).
Só letras minúsculas, números e hífen, até 63, sem hífen nas pontas (sugestão:
`dashzoom-…`). Vale na hora, sem reiniciar: troca o hostname
(`hostnamectl`), o `127.0.1.1` do `/etc/hosts`, comenta o `hostname …` de
fábrica do `/etc/rc.local` (senão o boot desfaria), copia o cookie do X do
nome antigo para o novo nos `.Xauthority` (teclado e kiosk continuam abrindo
janela) e aponta a trava do perfil do Chromium para o nome novo. Depois faz uma
coleta do hardware na hora: o nome novo chega à plataforma em segundos (o
heartbeat do OEEBox também já leva). O botão **Usar o padrão** preenche
`dashzoom-<MAC da placa de cabo>` (sem `:`, minúsculas; a placa do
`AGENT_ETH_IFACE`, padrão `eth0`, senão a primeira de cabo) e salva com a
mesma confirmação; sem placa de cabo o botão não aparece. Não mudam: o `DEVICE_ID` do agente
(tópicos acima) e os certificados HTTPS (o kiosk abre `https://localhost`).

Testes: `npm test`.

## Instalação

Já integrada ao instalador da stack — ver
[`../deploy/comum/instalar-borda.sh`](../deploy/comum/instalar-borda.sh) (`npm install` +
`.env` com senha de bootstrap `admin`/`admin` + unit `oeebox-agent.service`).
Pra rodar manualmente:

```bash
cd host_agent_dashzoom
npm install
cp .env.example .env   # DEVICE_ID = identidade do equipamento (ex.: hostname), HOST_PLATFORM=ixhub
node scripts/hash-password.js "<senha>"   # cole em AGENT_PASSWORD_HASH no .env
openssl rand -hex 32                       # cole em AGENT_SECRET no .env
npm start
```

## Teste rápido

```bash
# Web
curl http://localhost:4006/health

# MQTT
mosquitto_pub -h localhost -u dashzoom -P <senha> \
  -t device/<DEVICE_ID>/cmd/wifi/scan -n
mosquitto_sub -h localhost -u dashzoom -P <senha> \
  -t device/<DEVICE_ID>/res/#
```

## Nota sobre `agent.sh` (bash, legado)

Os arquivos `agent.sh`, `install.sh`, `dashzoom-agent.service` e
`dashzoom-agent.env.example` são a implementação anterior (bash, só MQTT,
sem web) — mantidos por enquanto só como referência/rollback até a
reescrita acima ser validada em campo, depois serão removidos.
