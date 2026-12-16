#!/bin/bash
# Quiosque da tela da estação: Chromium em tela cheia na tela local.
# Instalado em /usr/local/bin e iniciado pelo autostart do usuário do quiosque.
xset s off -dpms s noblank 2>/dev/null
URL=http://127.0.0.1:8080/
# Espera a tela responder (o serviço pode subir depois da sessão gráfica).
for _ in $(seq 60); do curl -sf -o /dev/null "$URL" && break; sleep 2; done
# Agente de host (https://127.0.0.1:8443, certificado próprio da IHM): confia só na chave
# dele, pela impressão gravada no deploy (exige --user-data-dir).
SPKI=$(cat /usr/local/share/envase/host-agent.spki 2>/dev/null || true)
exec /usr/bin/chromium --kiosk --noerrdialogs --disable-infobars \
  ${SPKI:+--ignore-certificate-errors-spki-list=$SPKI} \
  --disable-session-crashed-bubble --disable-features=Translate,TouchpadOverscrollHistoryNavigation \
  --overscroll-history-navigation=0 --disable-pinch --check-for-update-interval=31536000 \
  --password-store=basic --user-data-dir="$HOME/.config/envase-quiosque" "$URL"
