#!/usr/bin/env bash
# Monta o "CTE Agente.exe" para o pendrive (Windows 64 bits), num arquivo só:
# Node.js portátil + agente + FFmpeg + Tailscale embutido + chave.
#
# Precisa só de Docker (roda em Linux, no servidor ou em qualquer máquina).
# A chave vem de agente/tailscale-authkey.txt (fora do git) e fica embutida.
#
#   ./agente/pacote/montar.sh             -> agente/dist/CTE Agente.exe
#   ALVO=linux ./agente/pacote/montar.sh  -> versão de teste para Linux
set -euo pipefail

AQUI=$(cd "$(dirname "$0")" && pwd)
AGENTE=$(dirname "$AQUI")
ALVO=${ALVO:-windows}
M="$AQUI/.montagem"

case "$ALVO" in
  windows) NPM_OS=win32; EXT=.exe; SAIDA="CTE Agente.exe" ;;
  linux)   NPM_OS=linux; EXT=;     SAIDA="cte-agente-linux" ;;
  *) echo "ALVO deve ser windows ou linux"; exit 1 ;;
esac

echo "==> Programa"
rm -rf "$M"
mkdir -p "$M/app/node" "$M/app/bin" "$AGENTE/dist"
cp -r "$AGENTE/src" "$AGENTE/public" "$AGENTE/package.json" "$AGENTE/package-lock.json" "$M/app/"
rm -f "$M/app/src/embedded-key.js"

if [ -s "$AGENTE/tailscale-authkey.txt" ]; then
  KEY=$(tr -d '\r\n\t ' < "$AGENTE/tailscale-authkey.txt")
  printf 'module.exports = "%s";\n' "$KEY" > "$M/app/src/embedded-key.js"
  echo "    chave do Tailscale embutida"
else
  echo "    AVISO: sem agente/tailscale-authkey.txt; o .exe vai precisar de um tailscale.txt ao lado"
fi

echo "==> Dependências ($NPM_OS)"
docker run --rm -v "$M/app":/app -w /app node:22-bookworm-slim \
  npm ci --omit=dev --os="$NPM_OS" --cpu=x64 --no-audit --no-fund --loglevel=error </dev/null

echo "==> Modelo de detecção de pessoas (tracking), embutido para funcionar sem internet"
docker run --rm -v "$AGENTE/scripts":/s:ro -v "$M/app":/app -w /app node:22-bookworm-slim \
  node /s/fetch-models.js </dev/null

echo "==> Node.js portátil, Tailscale embutido e lançador"
docker run --rm -v "$AQUI":/p -v "$AGENTE/tailnet":/tailnet:ro -v cte-gocache:/go \
  -e ALVO="$ALVO" -e EXT="$EXT" -e SAIDA="$SAIDA" -e CGO_ENABLED=0 -e GOTOOLCHAIN=auto -e DEBIAN_FRONTEND=noninteractive \
  golang:1.25 bash -euo pipefail -c '
    apt-get -qq update >/dev/null && apt-get -qq install -y zip unzip xz-utils >/dev/null
    cd /p/.montagem
    GOOS=$ALVO; [ "$ALVO" = linux ] && GOOS=linux
    BASE=https://nodejs.org/dist/latest-v22.x
    curl -fsSL "$BASE/SHASUMS256.txt" -o sums
    if [ "$ALVO" = windows ]; then
      F=$(grep -o "node-v22[^ ]*-win-x64.zip" sums | head -1)
      curl -fsSLO "$BASE/$F" && grep " $F\$" sums | sha256sum -c --quiet
      unzip -j -q "$F" "*/node.exe" -d app/node
    else
      F=$(grep -o "node-v22[^ ]*-linux-x64.tar.xz" sums | head -1)
      curl -fsSLO "$BASE/$F" && grep " $F\$" sums | sha256sum -c --quiet
      tar -xJf "$F" --strip-components=2 -C app/node --wildcards "*/bin/node"
    fi
    echo "    $F"
    (cd /tailnet && GOOS=$GOOS GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o /p/.montagem/app/bin/cte-tailnet$EXT .)
    VER=$(sed -n "s/.*\"version\": *\"\([^\"]*\)\".*/\1/p" app/package.json | head -1)
    (cd app && zip -q -r -9 ../app.zip .)
    VERSAO="$VER-$(sha256sum app.zip | cut -c1-8)"
    cp app.zip /p/lancador/app.zip
    printf "%s" "$VERSAO" > /p/lancador/versao.txt
    # Windows: programa de janela (sem terminal); o lançador mostra erros em caixa de mensagem
    GUI=; [ "$ALVO" = windows ] && GUI="-H windowsgui"
    cd /p/lancador && GOOS=$GOOS GOARCH=amd64 go build -trimpath -ldflags "-s -w $GUI" -o "/p/.montagem/$SAIDA" .
    rm -f /p/lancador/app.zip /p/lancador/versao.txt
    echo "    versão $VERSAO"
  ' </dev/null

mv "$M/$SAIDA" "$AGENTE/dist/$SAIDA"
rm -rf "$M"
echo "==> Pronto: agente/dist/$SAIDA ($(du -h "$AGENTE/dist/$SAIDA" | cut -f1))"
