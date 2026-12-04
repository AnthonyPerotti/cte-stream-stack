#!/bin/sh
# Gera a configuração final com a senha do .env e inicia o MediaMTX.
set -eu

# Não sobe com a senha de exemplo do .env.example (nem vazia)
case "${PUBLISH_PASS:-}" in
  ""|troque-esta-senha)
    echo "ERRO: defina PUBLISH_PASS no arquivo .env (ainda está vazia ou com o valor de exemplo)." >&2
    echo "      Gere uma com: openssl rand -base64 12" >&2
    exit 1 ;;
esac

# Escapa caracteres especiais para o sed
PASS_ESCAPED=$(printf '%s' "$PUBLISH_PASS" | sed -e 's/[\/&|]/\\&/g')

sed "s|__PUBLISH_PASS__|$PASS_ESCAPED|" /mediamtx.template.yml > /mediamtx.yml

exec /mediamtx /mediamtx.yml
