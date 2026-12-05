#!/bin/sh
# Abre o OBS desenhando a imagem pela placa de vídeo, quando ela existe.
#
# A tela virtual (Xvfb) não tem aceleração: sem isto o OBS desenha tudo no
# processador (llvmpipe), e com duas câmeras 1080p ele não dá conta (quadros
# atrasados, áudio das fontes reiniciando). O VirtualGL faz o OBS desenhar na
# placa (EGL em /dev/dri/renderD128) e só copia o resultado para a tela virtual.
# Medido no i5-8400 com duas câmeras 1080p: 17 fps e 30% de quadros atrasados
# no processador; 30 fps e nenhum atrasado na placa.
VGL=/opt/VirtualGL/bin
if [ -e /dev/dri/renderD128 ] && [ -x "$VGL/vglrun" ] && "$VGL/eglinfo" egl >/dev/null 2>&1; then
  echo "OBS: desenhando pela placa de vídeo (VirtualGL)"
  exec "$VGL/vglrun" -d egl /usr/local/bin/obs "$@"
fi
echo "OBS: sem placa de vídeo, desenhando no processador"
exec /usr/local/bin/obs "$@"
