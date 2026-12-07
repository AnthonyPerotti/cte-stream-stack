# CTE Stream Stack

OBS Studio rodando em um servidor, operado pelo navegador. Feito para as transmissões e gravações da CTE-UFSM em prédios onde os computadores são fracos demais para rodar o OBS.

No prédio, basta abrir o **CTE Agente.exe** do pendrive (ou, na rede do servidor, a página `https://<servidor>`). A webcam, o microfone, a tela do computador e as câmeras IP vão para o servidor, e toda a composição, codificação, transmissão para o YouTube e gravação acontecem lá.

## Como funciona

```
 PRÉDIO (PC fraco, nada instalado)               SERVIDOR (Docker)
 ┌──────────────────────────────┐               ┌─────────────────────────────────────┐
 │ CTE Agente.exe (pendrive)    │               │ MediaMTX (central de vídeo)         │
 │  janela do CTE Stream:       │  Tailscale    │  recebe WebRTC / RTSP               │
 │  • aba Enviar: webcam, mic, ─┼── embutido ──▶│          │                          │
 │    tela (WebRTC)             │   (efêmero)   │          ▼  rtsp://mediamtx:8554/…  │
 │  • câmeras IP (RTSP) + PTZ   │               │ OBS Studio sem monitor (Xvfb),      │
 │  • Painel e OBS completo ◀───┼── HTTPS ──────│  desenhando pela placa de vídeo     │
 └──────────────────────────────┘               │  cenas, fontes, encoder VA-API ─────┼──▶ YouTube
                                                │  gravação ──────────────────────────┼──▶ /recordings
                                                │ Caddy (HTTPS, porta de entrada)     │
                                                └─────────────────────────────────────┘
```

| Serviço    | O que faz |
|------------|-----------|
| `web`      | Caddy: HTTPS, página inicial, painel, página de envio e proxy para o OBS e o MediaMTX |
| `mediamtx` | Recebe as câmeras (WebRTC/WHIP pelo navegador, RTSP do CTE Agente na porta 8554) e entrega ao OBS por RTSP |
| `obs`      | OBS Studio em tela virtual (Xvfb): controlado pelo painel (obs-websocket) ou aberto inteiro via noVNC |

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
| `OBS_WS_PASSWORD` | Senha do painel de controle (obs-websocket) |

Para gerar uma senha: `openssl rand -base64 12`. Enquanto alguma senha estiver vazia ou com o valor de exemplo, o serviço correspondente não inicia e mostra qual variável falta em `docker compose logs`. Depois de mudar o `.env`, aplique com `docker compose up -d`.

Depois, de qualquer computador da rede: `https://<ip-do-servidor>`.

Na primeira visita o navegador avisa que o certificado não é confiável (é um certificado interno). Clique em **Avançado → Continuar**. O HTTPS é obrigatório: sem ele o navegador não libera câmera e microfone.

### Aceleração por GPU (Intel)

O i5-8400 tem iGPU UHD 630, que codifica H.264 por hardware (VA-API) e tira esse peso do processador. Para usar:

1. Passe `/dev/dri` para o LXC/VM no Proxmox.
2. No `.env`, descomente `COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml` e ajuste `RENDER_GID`/`VIDEO_GID` (`getent group render video`).
3. Na primeira subida com a GPU presente, o perfil do OBS já vem em **1080p60** com o codificador **FFmpeg VAAPI H.264**, 12 Mbps CBR e quadro-chave a cada 2 s (modo de saída avançado), e a gravação usa o mesmo vídeo da transmissão. Sem GPU, o perfil usa 1080p30 a 6 Mbps com x264 no processador.
4. O OBS também **desenha a imagem pela GPU**. A tela virtual (Xvfb) não tem aceleração, então a imagem vem do [VirtualGL](https://virtualgl.org), já incluído na imagem do OBS: o OBS desenha na GPU (EGL) e o resultado é copiado para a tela virtual (veja `obs/obs-gpu.sh`). Sem GPU, ele desenha no processador.
   - Medido no i5-8400 com duas câmeras 1080p: no processador, 17 fps e 30% dos quadros atrasados; na GPU, 30 fps sem nenhum atrasado.
   - No processador, o atraso também faz o áudio das fontes reiniciar ("audio is lagging" no log), e o YouTube chega a acusar áudio a 0 kbps.
   - Para conferir: o log do OBS diz "OBS: desenhando pela placa de vídeo (VirtualGL)" (`docker compose logs obs`), e em **Ajuda → Arquivos de log** aparece "Mesa Intel(R) UHD Graphics 630" em vez de "llvmpipe".

O codificador **QuickSync** que aparece no OBS não funciona nessa GPU: no Ubuntu 26.04 só existe o runtime da Intel para processadores de 12ª geração em diante. Use o VAAPI.

O perfil só é criado se ainda não existir. Para recriá-lo com esses padrões, apague `basic/profiles/CTE/basic.ini` do volume `obs-config` com o OBS parado.

## Uso

Tudo fica numa página só, `https://<servidor>`, com as abas **Painel**, **Enviar** e **OBS completo** no topo. Trocar de aba ali não recarrega a página: a câmera continua enviando enquanto se usa o painel ou o OBS. O envio só para se a página for fechada ou recarregada.

1. No computador do prédio, abra o **CTE Agente.exe** do pendrive. A janela do CTE Stream abre na aba **Enviar**; veja o [README do agente](agente/README.md). Na rede do próprio servidor também dá para abrir `https://<servidor>` direto no navegador. Todas as fontes vão desta mesma página, o que poupa os computadores fracos.
2. Informe a senha de envio no topo e use **+ Adicionar fonte** para cada câmera, microfone ou tela. Em cada fonte:
   - dê um nome (`cam1`, `cam2`, `cam3`, `audio1`…);
   - escolha o vídeo (câmera, tela ou **Sem vídeo (só áudio)**) e o microfone;
   - na **Tela**, deixe marcado **Levar o áudio da tela** e, ao escolher, marque **Compartilhar áudio**. O Chrome e o Edge levam o som de uma aba ou da tela inteira; numa janela avulsa, só quando o navegador oferecer a opção. Com microfone escolhido, os dois sons vão juntos;
   - escolha a resolução, a taxa (de 1,5 a 20 Mbps; 10–12 Mbps para 1080p60) e os **quadros por segundo** (25, 30, 50 ou 60). A live sai a 60 fps, então use 60 nas fontes que mexem bastante. Se a câmera ou a tela não der conta daquela resolução, a linha de estado avisa quantos fps chegam de fato;
   - clique em **Iniciar**, ou use **Iniciar tudo** / **Parar tudo** para todas de uma vez.
   As fontes e escolhas ficam salvas no navegador para a próxima vez.
   Câmeras de rede (Datavideo, ONVIF) ficam na seção **Câmeras IP**, no fim da aba: com o [CTE Agente](agente/README.md) aberto no mesmo computador, elas aparecem com envio, imagem, **Testar** conexão e o controle completo do PrismCam:
   - movimento, zoom e foco (manual ou automático), com velocidades de pan, tilt e zoom guardadas por câmera;
   - posições 1 a 9 num clique, e qualquer outra de 1 a 255 para ir ou gravar;
   - teclado, depois de clicar no quadro da câmera: setas ou WASD movem, Q/E ou −/+ dão zoom, 1 a 9 vão às posições e H volta ao início;
   - **Seguir pessoa** (ou tecla T): a câmera acompanha sozinha a pessoa em cena, com a detecção rodando no próprio PC.
3. Na página de envio, mantenha **Conexão: TCP** quando o computador não estiver na mesma rede cabeada do servidor (Tailscale, Wi-Fi, outro prédio). Nos computadores fracos, prefira Chrome ou Edge ao Firefox.
4. Na aba **Painel** (com a senha `OBS_WS_PASSWORD`; dá para marcar **Lembrar neste computador**):
   - **Cenas:** um clique troca o que está no ar. As cenas **Câmera 1**, **Câmera 2** e **Câmera 3** já vêm com as fontes `cam1`, `cam2` e `cam3`, e o microfone `audio1` está em todas. **+ Nova cena de câmera** cria a cena "Câmera N" com a câmera `camN` já configurada (ocupando a tela) e o `audio1`. **+ Cena com duas câmeras** monta uma cena com duas câmeras no modelo **Lado a lado** (metade da tela para cada uma) ou **Câmera no canto** (a principal na tela toda e a segunda pequena no canto inferior direito).
   - **Fontes da cena:** clique para mostrar ou ocultar cada fonte da cena atual; ✕ tira da cena. **+ Adicionar à cena** põe uma fonte que já existe, ou cria uma câmera/microfone novo pelo nome usado na aba Enviar (ex.: `cam4`, `audio2`). Uma fonte tirada da última cena em que estava é apagada pelo OBS, mas pode ser adicionada de novo pelo nome.
   - **Áudio:** volume, mudo e medidor de cada fonte, com o aviso **recebendo** / **sem sinal** de quem está enviando.
   - **Transmissão e Gravação:** iniciar e encerrar, tempo no ar, taxa, quadros perdidos e tamanho do arquivo. Encerrar pede confirmação.
   - **Chave do YouTube:** cole a chave do YouTube Studio e salve. O painel configura o OBS com servidor personalizado `rtmp://a.rtmp.youtube.com/live2` e essa chave. A chave não é exibida depois de salva.
   - **Prévia:** imagem do que está saindo, de 1 a 5 por segundo, ou desligada para poupar o computador.
   As gravações vão para a pasta `RECORDINGS_DIR` do servidor.
5. Para o que o painel não faz (outras montagens, imagens, textos, filtros, configurações), use a aba **OBS completo**:
   - Para câmeras com outro nome, adicione uma **Fonte de mídia**, desmarque **Arquivo local** e use `rtsp://mediamtx:8554/<nome>` com **Opções do FFmpeg** `rtsp_transport=tcp fflags=nobuffer`.
   - Deixe **Usar decodificação por hardware desmarcado**: o vídeo do navegador muda de resolução durante o envio e, com ela ligada, a imagem corrompe (verde/rosa).

## Roteiro

- **Fase 1:** OBS completo no navegador (noVNC) + envio de câmera/microfone/tela pelo navegador.
- **Fase 2 (concluída):** painel web próprio (cenas, fontes, áudio, iniciar/parar transmissão e gravação, prévia) usando o obs-websocket. A prévia é por capturas de imagem; uma prévia em vídeo de verdade (WebRTC) fica para depois.
- **Fase 3 (em andamento):** [CTE Agente](agente/README.md), derivado do [PrismCam](https://github.com/AnthonyPerotti/PrismCam), roda num PC do prédio e leva as câmeras IP (Datavideo) ao servidor: repassa o RTSP sem recodificar, pela porta 8554 com a senha de envio, e reconecta sozinho. As câmeras IP aparecem na aba Enviar, com envio, imagem e PTZ (testado com câmera simulada). O agente também é a ponte do prédio: o navegador abre `http://127.0.0.1:3739` e página, painel, webcam e câmeras IP passam por ele e pelo Tailscale embutido, sem instalar nada no PC. Tudo vai num arquivo só, o `CTE Agente.exe` do pendrive, que abre o site numa janela própria (testado em PCs Windows). Falta testar com uma Datavideo de verdade. O PrismCam original continua independente e em operação.

## Gravações no TrueNAS

As gravações do OBS vão direto para o TrueNAS, na pasta compartilhada `\\172.16.1.160\CTE-Salas\105\multiweb\Gravações Anteriores`:

- o Proxmox monta o compartilhamento (SMB 3) em `/mnt/truenas-cte-gravacoes`, pelo `/etc/fstab`, com montagem automática sob demanda (`x-systemd.automount`) e `nofail`, para o Proxmox iniciar mesmo com o TrueNAS fora do ar;
- o usuário e a senha ficam em `/root/.smb-truenas-cte` (só o root lê), fora do git;
- os arquivos aparecem como do usuário `101000`, que é o usuário `obs` do LXC sem privilégios;
- o LXC 110 recebe a pasta em `/opt/cte-recordings` (`mp0` no Proxmox), que é o `RECORDINGS_DIR` do `.env`, e o OBS grava em `/recordings`, em MKV. Se a rede cair no meio, o MKV gravado até ali continua aproveitável.

Para conferir: `findmnt /mnt/truenas-cte-gravacoes` no Proxmox.

## Rede entre prédios

Os prédios ficam atrás de outro MikroTik e não enxergam o servidor diretamente. O CTE Agente leva um Tailscale embutido que entra na rede como dispositivo efêmero: basta abrir o agente do pendrive no PC do prédio.

No servidor (LXC 110, conta do suporte da CTE):

- o Tailscale está instalado no próprio LXC (`/dev/net/tun` repassado no Proxmox), com o nome `cte-stream`, IP `100.126.51.31` e `--accept-dns=false`;
- o `.env` inclui o endereço do Tailscale no certificado e no vídeo:
  - `SITE_ADDRESS=https://172.16.1.227, https://100.126.51.31, https://cte-stream.tail8ebdc0.ts.net`
  - `SERVER_HOSTS=172.16.1.227,100.126.51.31`
- a chave do agente é reutilizável e efêmera (Tailscale → Settings → Keys). Fica em `agente/tailscale-authkey.txt`, fora do git, e é embutida no `.exe` quando ele é montado localmente. O `.exe` das releases (repositório público) vai sem chave: no pendrive, ela fica num `tailscale.txt` ao lado dele.

## Licença

Uso não comercial, com créditos a Anthony Perotti — mesma licença do PrismCam (CC BY-NC 4.0 adaptada).
