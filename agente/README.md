# CTE Agente

Programa que roda num computador do prédio e leva as **câmeras IP** (Datavideo, ONVIF) para o servidor da CTE Stream. O navegador não consegue pegar o vídeo de uma câmera de rede; o agente faz essa ponte.

É uma cópia derivada do [PrismCam](https://github.com/AnthonyPerotti/PrismCam): mantém a varredura de rede, o cadastro de câmeras e o controle PTZ, e acrescenta o envio ao servidor. O PrismCam original continua independente e em operação.

## Como funciona

```
 PRÉDIO                                         SERVIDOR
 Câmera Datavideo ──RTSP──▶ CTE Agente ──RTSP/TCP (porta 8554)──▶ MediaMTX ──▶ OBS
   (rede do prédio)          (este PC)        usuário cte + senha de envio      rtsp://mediamtx:8554/<nome>
```

- O vídeo **não é recodificado** (`-c:v copy`): quase não usa o processador do PC do prédio. O áudio vira AAC.
- Se a câmera, a rede ou o servidor caírem, o agente tenta de novo sozinho (espera 3, 6, 12… até 30 s).
- Ao abrir o agente de novo, os envios que estavam ligados recomeçam sozinhos.
- O agente precisa alcançar o servidor pela rede, igual à aba **Enviar** da página (rede local, Tailscale ou liberação do CPD).

## Ponte até o servidor

O agente também é a porta de saída do prédio para o servidor: o navegador abre `http://127.0.0.1:3739` e o agente repassa tudo ao servidor configurado.

- **Página, painel e OBS completo:** repassados por HTTPS, inclusive os websockets (obs-websocket e noVNC). O navegador trata `127.0.0.1` como seguro, então a câmera e o microfone funcionam sem aviso de certificado.
- **Webcam/tela (WebRTC):** o agente tira os candidatos da oferta do navegador e troca os da resposta do servidor por um só, `127.0.0.1:3740` por TCP. Essa porta é repassada à porta 8189 do MediaMTX, então o vídeo sempre passa pelo agente.
- Tudo escuta só em `127.0.0.1`: nada fica aberto para a rede do prédio, e o Windows não pede liberação de firewall.
- Ao abrir, com o servidor já configurado, o agente abre o site numa **janela própria**: o Edge (ou o Chrome) em modo aplicativo, sem barra de endereço nem abas, direto na aba **Enviar**. Fechar a janela encerra o agente e tira o PC do Tailscale.
  - A janela usa um perfil próprio na pasta `navegador/`, ao lado do agente (no pendrive). A permissão de câmera/microfone, a senha lembrada e as fontes da aba Enviar ficam salvas e valem em qualquer PC.
  - Sem Edge nem Chrome, ou com a variável `CTE_BROWSER=padrao`, o agente abre o navegador padrão.

As portas podem ser trocadas com as variáveis `BRIDGE_PORT` e `ICE_PORT`.

## Tailscale embutido

O agente leva o próprio Tailscale (`cte-tailnet`, em Go, com o [tsnet](https://tailscale.com/kb/1244/tsnet)). Nada é instalado no PC: não há serviço, driver nem placa de rede virtual, e não precisa de administrador. Quando há chave e o ajudante:

- ao abrir, o agente entra na rede do Tailscale como **dispositivo efêmero**, com o nome `cte-agente-<nome-do-pc>`;
- a ponte e o envio das câmeras IP saem por ele até o servidor (`100.126.51.31`, ou a variável `CTE_SERVER`), nas portas 443, 8189 e 8554;
- ao fechar, o agente sai da rede e o dispositivo some do painel do Tailscale;
- a identidade fica só na memória: dá para usar vários pendrives ao mesmo tempo.

Sem chave ou sem o ajudante, o agente usa a rede direta, como antes. A situação aparece em `GET /api/agent/settings` (`tailnet`).

**Chave** (Tailscale → Settings → Keys → *Generate auth key*: **Reusable** e **Ephemeral**, de preferência com uma tag como `tag:predio`). O agente procura nesta ordem:

1. `tailscale.txt` ao lado do agente, para trocar a chave sem montar de novo;
2. a chave embutida na montagem do `.exe`;
3. `tailscale-authkey.txt` na pasta `agente/`, para desenvolvimento.

Os três ficam fora do git.

**Montar o ajudante** (Docker, em qualquer máquina; gera `cte-tailnet.exe`, que vai em `agente/bin/`):

```bash
cd agente/tailnet
docker run --rm -v "$PWD":/src -w /src -e CGO_ENABLED=0 -e GOTOOLCHAIN=auto -e GOOS=windows -e GOARCH=amd64 \
  golang:1.25 go build -trimpath -ldflags "-s -w" -o cte-tailnet.exe .
```

## Uso

1. Dê dois cliques em `start.bat`. Na primeira vez ele baixa o Node.js portátil e as dependências (precisa de internet); depois abre `http://localhost:3738`.
   A porta é 3738 para não conflitar com o PrismCam (3737), que pode estar aberto no mesmo PC.
2. Abra a página do servidor (`https://<servidor>`) → aba **Enviar** → seção **Câmeras IP**. Com o agente aberto neste PC, ela mostra:
   - as câmeras do agente, com **Enviar/Parar**, a situação do envio e a imagem (sob pedido, pelo canal leve da câmera);
   - **PTZ**: segure as setas para mover e solte para parar, zoom −/+, ⌂ (posição inicial), velocidade e as posições 1 a 6 (marque "Gravar posição no botão" e clique num número para salvar a posição atual);
   - **+ Adicionar câmera** pelo IP e **Procurar na rede**.
   Ao clicar em **Enviar**, a página passa ao agente o endereço do servidor e a senha de envio do topo: não é preciso configurar o agente à mão.
   Com o agente fechado, a seção avisa para abri-lo.

Também dá para fazer tudo pela tela do próprio agente:

1. Em **Câmeras** ou **Varredura**, cadastre a câmera (IP, usuário e senha).
2. Em **Enviar ao servidor**:
   - preencha o endereço do servidor (ex.: `172.16.1.227`) e a **senha de envio** (a mesma da aba Enviar da página do servidor) e salve;
   - dê um nome a cada câmera (ex.: `ipcam1`) e clique em **Enviar**.
3. No painel da CTE Stream, crie a cena com **+ Nova cena de câmera** usando o mesmo nome (`ipcam1`).

## Segurança

O agente só aceita comandos vindos da própria tela (`localhost`) e da página do servidor configurado. Antes de configurado, aceita páginas HTTPS de endereços de rede interna (10.x, 172.16–31.x, 192.168.x, Tailscale 100.64–127.x e `*.ts.net`); a primeira que envia uma câmera vira o servidor do agente. Qualquer outro site recebe "Origem não autorizada", para que uma página qualquer aberta no navegador não consiga mexer nas câmeras.

A situação de cada envio aparece na tela: **Enviando**, **Conectando…** ou **Com problema**, com o motivo (por exemplo, "Câmera: conexão recusada" ou "Senha recusada").

## Configuração

Fica em `config.json`, ao lado do `start.bat` (fora do git, porque guarda a senha de envio e as senhas das câmeras):

```json
{
  "server": { "host": "172.16.1.227", "port": 8554, "user": "cte", "pass": "..." },
  "cameras": [
    { "id": "...", "ip": "192.168.0.50", "username": "admin", "password": "...", "type": "datavideo",
      "relay": { "name": "ipcam1", "enabled": true } }
  ]
}
```

Uma câmera fora do padrão pode ter `"rtspUrl"` com o endereço completo do vídeo; senão vale o padrão da Datavideo, `rtsp://usuario:senha@IP:554/live/av0`.

## API (além da do PrismCam)

| Método | Rota | Descrição |
|---|---|---|
| `GET` | `/api/agent/settings` | Dados do servidor (sem a senha) |
| `PUT` | `/api/agent/settings` | `{ "host", "port", "user", "pass" }` |
| `GET` | `/api/relay` | Situação do envio de cada câmera |
| `POST` | `/api/relay/:id/start` | `{ "name": "ipcam1" }` |
| `POST` | `/api/relay/:id/stop` | Para o envio |

## Ainda falta

- Empacotar como `.exe` portátil para pendrive, com o FFmpeg e a chave do Tailscale juntos, sem instalar nem baixar nada no PC.
- Testar a ponte num PC Windows com webcam de verdade (até agora, testada no servidor com Chromium e câmera falsa).
- Testar o PTZ e o RTSP com uma Datavideo de verdade (até agora, testado com uma câmera simulada no servidor).
