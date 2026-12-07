#!/bin/sh
# Prepara a configuração do OBS e do VNC e inicia todos os processos.
set -eu

CFG=/home/obs/.config/obs-studio

# Não sobe com as senhas de exemplo do .env.example (nem vazias)
FALTA=""
case "${VNC_PASSWORD:-}" in ""|troque123) FALTA="$FALTA VNC_PASSWORD" ;; esac
case "${OBS_WS_PASSWORD:-}" in ""|troque-esta-senha) FALTA="$FALTA OBS_WS_PASSWORD" ;; esac
if [ -n "$FALTA" ]; then
  echo "ERRO: defina no arquivo .env:$FALTA (ainda vazias ou com o valor de exemplo)." >&2
  echo "      Gere uma com: openssl rand -base64 12  (VNC_PASSWORD: no máximo 8 caracteres)" >&2
  exit 1
fi

mkdir -p "$CFG/basic/profiles/CTE" "$CFG/basic/scenes" \
         "$CFG/plugin_config/obs-websocket" /home/obs/.vnc

# Pasta do socket do X (o Xvfb roda como usuário comum e não consegue criá-la)
mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix

# Senha do VNC (o protocolo VNC usa só os 8 primeiros caracteres)
x11vnc -storepasswd "$VNC_PASSWORD" /home/obs/.vnc/passwd >/dev/null 2>&1

# Configuração geral: pula o assistente da primeira execução, idioma pt-BR,
# perfil e coleção de cenas "CTE". Só é criada se ainda não existir.
for f in global.ini user.ini; do
  if [ ! -f "$CFG/$f" ]; then
    cat > "$CFG/$f" <<EOF
[General]
FirstRun=true
Language=pt-BR
EnableAutoUpdates=false

[Basic]
Profile=CTE
ProfileDir=CTE
SceneCollection=CTE
SceneCollectionFile=CTE
EOF
  fi
done

# Perfil "CTE": gravações em /recordings, usando o mesmo vídeo da transmissão.
# Com a iGPU Intel disponível: 1080p60 a 12 Mbps (o topo do recomendado pelo
# YouTube para 1080p60), codificado por VA-API (modo de saída avançado) em vez
# do processador. Sem GPU: 1080p30 a 6 Mbps com x264, que o processador aguenta.
# O Quick Sync do OBS não serve: no Ubuntu 26.04 só existe o runtime para Intel
# de 12ª geração em diante.
if [ -e /dev/dri/renderD128 ]; then MODE=Advanced; FPS=60; VBR=12000; else MODE=Simple; FPS=30; VBR=6000; fi
if [ ! -f "$CFG/basic/profiles/CTE/basic.ini" ]; then
  if [ "$MODE" = Advanced ]; then
    cat > "$CFG/basic/profiles/CTE/streamEncoder.json" <<EOF
{"rate_control": "CBR", "bitrate": $VBR, "keyint_sec": 2}
EOF
  fi
  cat > "$CFG/basic/profiles/CTE/basic.ini" <<EOF
[General]
Name=CTE

[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=$FPS

[Output]
Mode=$MODE

[SimpleOutput]
FilePath=/recordings
RecFormat2=mkv
RecQuality=Stream
VBitrate=$VBR
ABitrate=160

[AdvOut]
Encoder=ffmpeg_vaapi_tex
ApplyServiceSettings=true
Track1Bitrate=160
RecType=Standard
RecEncoder=none
RecFilePath=/recordings
RecFormat2=mkv
EOF
fi

# Buffer de áudio fixo e curto. No modo padrão, um áudio que chega atrasado pela
# rede faz o OBS aumentar o buffer até quase 1 s, e ele não volta a diminuir: o
# som de tudo fica atrasado em relação à imagem e o áudio estala quando o OBS
# reinicia a fonte. Garantido a cada início, também em perfis que já existem.
# A opção fica na configuração geral (user.ini; global.ini nas versões antigas).
for INI in "$CFG/user.ini" "$CFG/global.ini"; do
  if ! grep -q '^LowLatencyAudioBuffering=' "$INI"; then
    if grep -q '^\[Audio\]' "$INI"; then
      sed -i '/^\[Audio\]/a LowLatencyAudioBuffering=true' "$INI"
    else
      printf '\n[Audio]\nLowLatencyAudioBuffering=true\n' >> "$INI"
    fi
  fi
done

# Coleção de cenas "CTE": cenas "Câmera 1/2/3" com as fontes cam1, cam2, cam3
# e audio1 vindas do MediaMTX. Cada fonte aparece assim que alguém envia com
# aquele nome pela página de envio.
# Decodificação por hardware desligada: o vídeo do navegador muda de resolução
# durante a transmissão e, com ela ligada, o OBS mostra a imagem corrompida.
if [ ! -f "$CFG/basic/scenes/CTE.json" ]; then
  cp /usr/local/share/cte/scenes-cte.json "$CFG/basic/scenes/CTE.json"
fi

# obs-websocket (já vem dentro do OBS): sempre atualiza a senha a partir do .env
cat > "$CFG/plugin_config/obs-websocket/config.json" <<EOF
{
  "alerts_enabled": false,
  "auth_required": true,
  "first_load": false,
  "server_enabled": true,
  "server_password": "$OBS_WS_PASSWORD",
  "server_port": 4455
}
EOF

chown -R obs:obs /home/obs /recordings

exec /usr/bin/supervisord -c /etc/supervisor/supervisord.conf
