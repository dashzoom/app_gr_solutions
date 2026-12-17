# Agente de host - Envase DashZoom

O `host_agent_dashzoom` da borda OEE Box (programa_borda_oee_box, commit `629bf3f`), mantido
e adaptado ao envase como o doc de arquitetura prevê:

- **Plataformas** (`HOST_PLATFORM`): `ixhub` (estação, IHM 7") e `iot2050` (unidade, gateway).
- **Serviços por plataforma** em vez da lista fixa `app/conector/vpn/mqtt`: cada adapter declara
  os seus (`src/platforms/ixhub.js`, `iot2050.js`, via `systemd.js`); a tela lista só as units
  instaladas (`GET /api/services`, MQTT `services`). VPN só no IOT2050 (`openvpn-automazoom`).
- **Hardware no tópico da estação**: `u/<unidade>/e/<estacao>/agente/hardware` (sem estação, no
  IOT2050: `u/<unidade>/agente/hardware`), com `UNIDADE`/`ESTACAO` do `/etc/envase/estacao.env`.
- **Rede, Wi-Fi e VPN por plataforma** (`redes`, `wifi`, `vpn` no adapter): a IHM tem o cabo e o
  Wi-Fi; o IOT2050 tem duas placas cabeadas, `eno1` (rede local: máquinas e IHMs) e `eno2`
  (internet; outro nome em `AGENT_ETH2_IFACE`), sem Wi-Fi (a tela não mostra e a API recusa).
- **VPN do IOT2050 por usuário e senha** (`GET /api/vpn`, `POST /api/vpn/credenciais`, só na web):
  regrava o `auth.cfg` do `auth-user-pass` (600, atômico, o anterior em `auth.cfg.anterior`;
  outro caminho em `AGENT_VPN_AUTH`), reinicia a `openvpn-automazoom` e confere o `tun0` por até
  45 s. Se a VPN estava no ar e não volta com as novas, restaura as anteriores sozinho. A tela e o
  log nunca mostram as credenciais; o `.ovpn` e o certificado ficam como estão.
- **Internet para a rede local** (`nat` no adapter, só no IOT2050; `GET /api/nat`, `POST /api/nat`
  com `{"ligado": true|false}`, só na web): só firewall. Ligada, põe o `accept` na chain
  `lan_internet` (LAN → `eno2`) e o NAT da `eno2` (tabela `ip envase_nat`), em
  `/etc/nftables.d/envase-nat.nft`, conferido com `nft -c` antes; vale na hora e no boot. Desligada
  por padrão: serve para as IHMs atualizarem. Não mexe no `ip_forward`, que fica sempre em 1 (a VPN
  usa o IOT2050 como gateway para a rede local).
- **Fora**: o envio do `.ovpn` (só usuário e senha) e o atalho `app/restart`.
- **Configuração** em `AGENT_ENV_PATH` (`/etc/envase/host-agent.env`, modo 600) e certificado em
  `/etc/envase/host-agent/`, fora do app: sobrevivem às atualizações. Versão lida de `<app>/VERSAO`
  (gravado pelo `deploy/instalar-estacao.sh`).
- **Quiosque**: o menu da tela de operação (Configurações do equipamento) abre
  `https://127.0.0.1:8443/`; o Chromium confia só na chave deste certificado
  (`--ignore-certificate-errors-spki-list`, impressão em `/usr/local/share/envase/host-agent.spki`). O
  "Voltar à operação" aparece quando aberto na própria IHM.
- **Teclado virtual** (`public/teclado.js`): o onboard do sistema não abre no quiosque. Na própria IHM,
  tocar num campo sobe um teclado na base da tela (letras, ⇧ para uma maiúscula, `?123` para
  símbolos; OK vai ao próximo campo e, no último, envia). Aberto pela rede, não aparece.
- Código no estilo de origem (fora do lint e do Prettier da raiz); testes com `node --test`
  (`npm test -w @envase/host-agent`, também no `npm test` da raiz).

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
| `GET /api/services` | sim | serviços da plataforma instalados (`[{name, rotulo}]`) |
| `GET /api/service/status?name=` | sim | um dos `name` da plataforma |
| `POST /api/service/restart` | sim | `{name}` (allowlist) |
| `GET /api/network/:iface` | sim | IP atual (DHCP/fixo) — `:iface` = `eth\|wifi` (IHM), `eth\|eth2` (IOT2050) |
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

**IP fixo/DHCP**: `:iface` na API é um nome **lógico** (`eth`/`wifi` na IHM, `eth`/`eth2` no
IOT2050, a lista `redes` da plataforma), nunca o device real — resolvido via
`AGENT_ETH_IFACE`/`AGENT_WIFI_IFACE`/`AGENT_ETH2_IFACE` no `.env` (ou o padrão da plataforma) e,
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
| `services` | — | serviços da plataforma instalados |
| `service/restart` | `{"name":"core"}` | reinicia (só nomes da plataforma) |
| `vpn/restart` | — | atalho (compat. com o agente bash antigo; só no IOT2050) |
| `network/status` | `{"iface":"eth"}` | IP atual (`iface`: `wifi\|eth`) |
| `network/dhcp` | `{"iface":"eth"}` | volta pra DHCP |
| `network/static` | `{"iface":"eth","address":"192.168.1.50/24","gateway":"192.168.1.1","dns":"8.8.8.8"}` | IP fixo |
| `hostname` | — | hostname atual |
| `hostname/set` | `{"hostname":"dashzoom-linha-3"}` | troca o nome do equipamento (D7) |
| `reboot` | — | reinicia o dispositivo |

Resposta em `device/<DEVICE_ID>/res/<ação>`.

**Hardware do equipamento (D6):** o agente publica a coleta do hardware
(`src/core/hardware.js`: serial, modelo, versão, rede, CPU/RAM/disco,
temperaturas, serviços, quedas da VPN) em `u/<unidade>/e/<estacao>/agente/hardware`
(qos 1, retido) ao conectar, a cada 15 min e a cada mensagem em
`.../agente/hardware/coletar`; sobe para a unidade pela bridge. Na web: `GET /api/hardware`, mostrado no card **Hardware** do painel (temperatura, processador, memória, ligado há, discos, modelo, sistema; atualiza a cada minuto).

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

Pelo instalador do envase (`deploy/instalar-estacao.sh` → `deploy/estacao/aplicar.sh`): unit
`envase-host-agent.service` (root), certificado autoassinado da IHM em `/etc/envase/host-agent/`
e, na primeira vez, `/etc/envase/host-agent.env` com a senha inicial **`admin`/`admin`** e um
segredo aleatório. Troque a senha no card **Senha do admin**.

## Teste rápido

```bash
# Web
curl -k https://localhost:8443/health

# MQTT
mosquitto_pub -h localhost -u dashzoom -P <senha> \
  -t device/<DEVICE_ID>/cmd/wifi/scan -n
mosquitto_sub -h localhost -u dashzoom -P <senha> \
  -t device/<DEVICE_ID>/res/#
```
