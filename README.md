# CTE Stream Stack

OBS Studio rodando em um servidor, operado pelo navegador. Feito para as transmissões e gravações da CTE-UFSM em prédios onde os computadores são fracos demais para rodar o OBS.

No prédio, basta abrir uma página: a webcam, o microfone ou a tela do computador local vão para o servidor por WebRTC, e toda a composição, codificação, transmissão para o YouTube e gravação acontecem no servidor.

## Como funciona

```
 PRÉDIO (PC fraco, só navegador)              SERVIDOR (Docker)
 ┌────────────────────┐                      ┌─────────────────────────────────────┐
 │ Navegador          │ webcam + mic + tela  │ MediaMTX (central de vídeo)         │
 │  • enviar.html ────┼──── WebRTC ─────────▶│  recebe WebRTC / RTSP / SRT         │
 │  • OBS (noVNC) ◀───┼──── HTTPS ───────────│          │                          │
 └────────────────────┘                      │          ▼  rtsp://mediamtx:8554/…  │
                                             │ OBS Studio sem monitor (Xvfb)       │
                                             │  cenas, fontes, encoder ────────────┼──▶ YouTube
                                             │  gravação ──────────────────────────┼──▶ /recordings
                                             │ Caddy (HTTPS, porta de entrada)     │
                                             └─────────────────────────────────────┘
```

| Serviço    | O que faz |
|------------|-----------|
| `web`      | Caddy: HTTPS, página inicial, página de envio e proxy para o OBS e o MediaMTX |
| `mediamtx` | Recebe as câmeras (WebRTC/WHIP pelo navegador, SRT do agente) e entrega ao OBS por RTSP |
| `obs`      | OBS Studio em tela virtual (Xvfb), exibido no navegador via noVNC; obs-websocket ligado |

## Instalação no servidor

Requisitos: Linux com Docker e Docker Compose (testado em LXC Debian no Proxmox).

```bash
git clone https://github.com/AnthonyPerotti/cte-stream-stack.git
cd cte-stream-stack
cp .env.example .env
nano .env          # preencha endereços e senhas
docker compose up -d --build
```

No `.env`, troque o IP do servidor (`SITE_ADDRESS`, `DEFAULT_SNI`, `SERVER_HOSTS`) e as três senhas:

| Variável | Para que serve |
|---|---|
| `PUBLISH_PASS` | Senha da página de envio de câmera/microfone (usuário `cte`) |
| `VNC_PASSWORD` | Senha para abrir o OBS no navegador (no máximo 8 caracteres) |
| `OBS_WS_PASSWORD` | Senha do obs-websocket (painel web das próximas fases) |

Para gerar uma senha: `openssl rand -base64 12`. Enquanto alguma senha estiver vazia ou com o valor de exemplo, o serviço correspondente não inicia e mostra qual variável falta em `docker compose logs`. Depois de mudar o `.env`, aplique com `docker compose up -d`.

Depois, de qualquer computador da rede: `https://<ip-do-servidor>`.

Na primeira visita o navegador avisa que o certificado não é confiável (é um certificado interno). Clique em **Avançado → Continuar**. O HTTPS é obrigatório: sem ele o navegador não libera câmera e microfone.

### Aceleração por GPU (Intel Quick Sync)

O i5-8400 tem iGPU UHD 630, que codifica H.264 por hardware (VA-API). Para usar:

1. Passe `/dev/dri` para o LXC/VM no Proxmox.
2. No `.env`, descomente `COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml` e ajuste `RENDER_GID`/`VIDEO_GID` (`getent group render video`).
3. No OBS, em **Configurações → Saída**, escolha o codificador **FFmpeg VAAPI H.264**.

## Uso

1. No computador do prédio, abra `https://<servidor>` → **Enviar câmera, microfone ou tela**. Tudo é enviado de uma única aba, o que poupa os computadores fracos.
2. Informe a senha de envio no topo e use **+ Adicionar fonte** para cada câmera, microfone ou tela. Em cada fonte:
   - dê um nome (`cam1`, `cam2`, `cam3`, `audio1`…);
   - escolha o vídeo (câmera, tela ou **Sem vídeo (só áudio)**) e o microfone;
   - clique em **Iniciar**, ou use **Iniciar tudo** / **Parar tudo** para todas de uma vez.
   As fontes e escolhas ficam salvas no navegador para a próxima vez.
3. Em outra aba, abra **Abrir o OBS**. As cenas **Câmera 1**, **Câmera 2** e **Câmera 3** já vêm com as fontes `cam1`, `cam2` e `cam3`, e o microfone `audio1` está em todas. Quem envia com esses nomes aparece direto na cena.
   - Para um nome diferente, adicione uma **Fonte de mídia**, desmarque **Arquivo local** e use `rtsp://mediamtx:8554/<nome>` com **Opções do FFmpeg** `rtsp_transport=tcp fflags=nobuffer`.
   - Deixe **Usar decodificação por hardware desmarcado**: o vídeo do navegador muda de resolução durante o envio e, com ela ligada, a imagem corrompe (verde/rosa).
4. Na página de envio, mantenha **Conexão: TCP** quando o computador não estiver na mesma rede cabeada do servidor (Tailscale, Wi-Fi, outro prédio). Nos computadores fracos, prefira Chrome ou Edge ao Firefox.
5. Configure a chave do YouTube em **Configurações → Transmissão**. As gravações vão para a pasta `RECORDINGS_DIR` do servidor.

## Roteiro

- **Fase 1 (atual):** OBS completo no navegador (noVNC) + envio de câmera/microfone/tela pelo navegador.
- **Fase 2:** painel web próprio (cenas, fontes, mixer, iniciar/parar transmissão e gravação, preview por WebRTC) usando o obs-websocket.
- **Fase 3:** agente local, derivado do [PrismCam](https://github.com/AnthonyPerotti/PrismCam), para os prédios onde o servidor não alcança a câmera IP: repassa o RTSP da Datavideo para o servidor via SRT (sem recodificar) e expõe o controle PTZ ao painel. O PrismCam original continua independente e em operação; o agente será uma cópia derivada dentro deste repositório.

## Rede entre prédios

Os prédios ficam atrás de outro MikroTik e não enxergam o servidor diretamente. Por enquanto os testes são feitos na rede local do servidor; depois, o acesso pode vir pelo Tailscale (instalado no PC do prédio ou como subnet router) ou por uma liberação junto ao CPD-UFSM.

## Licença

Uso não comercial, com créditos a Anthony Perotti — mesma licença do PrismCam (CC BY-NC 4.0 adaptada).
