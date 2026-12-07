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
- O agente chega ao servidor pelo Tailscale embutido, de qualquer prédio. Sem a chave, usa a rede direta.

## No pendrive: CTE Agente.exe

No pendrive vai só o `CTE Agente.exe`. Ele traz tudo dentro (Node.js portátil, o agente, o FFmpeg, o Tailscale embutido e a chave), e nada é instalado nem gravado no PC.

1. Dê dois cliques em **CTE Agente.exe**.
   - Na primeira vez, ou depois de trocar o `.exe` por uma versão nova, ele prepara os arquivos na pasta `cte-agente-dados`, ao lado dele no pendrive. Leva alguns segundos.
2. Abre a janela do **CTE Stream**, na aba **Enviar**: o mesmo site do servidor, com Painel, Enviar e OBS completo, mais as câmeras IP com PTZ.
   - Enquanto o Tailscale conecta, a janela mostra "Conectando ao Tailscale…".
   - O console do agente some sozinho quando a janela abre.
3. **Fechar a janela encerra tudo**: os envios param e o PC sai do Tailscale.

Abrir o `.exe` de novo com o agente já aberto só reabre a janela.

A pasta `cte-agente-dados` guarda:

| Item | O que é |
|---|---|
| `config.json` | Câmeras e senha de envio |
| `navegador/` | Permissão de câmera, senha lembrada, fontes da aba Enviar |
| `agente.log` | Registro da última execução, para quando algo der errado |
| `tailscale.log` | Registro detalhado do Tailscale embutido, para quando ele não conectar |
| `app/` | O programa extraído; pode ser apagado, porque volta sozinho |

Para trocar a chave do Tailscale sem montar de novo, ponha um `tailscale.txt` com a chave nova ao lado do `.exe`.

O Windows pode avisar "O Windows protegeu o computador" na primeira vez, porque o `.exe` não tem assinatura digital: **Mais informações → Executar assim mesmo**.

### Baixar a versão pronta (releases)

Cada push na `main` que mexe em `agente/` gera uma release **CTE Agente 0.1.N** no GitHub, com o arquivo `CTE-Agente-0.1.N.exe` (workflow `.github/workflows/agente-release.yml`). Para gerar uma na hora, sem esperar um push: **GitHub → Actions → Release do CTE Agente → Run workflow**.

- O número final é o contador de execuções do workflow e nunca se repete. Para começar outra série, mude a versão em `agente/package.json` (ex.: `0.2.0`).
- O repositório é público, então o `.exe` da release vai **sem a chave do Tailscale**. No pendrive, deixe ao lado dele o arquivo `tailscale.txt` com a chave (uma linha, `tskey-auth-…`). Ao trocar de versão, só o `.exe` muda; o `tailscale.txt` continua.
- Para um `.exe` com a chave embutida, monte localmente com o `montar.sh` (abaixo) e não publique o arquivo.
- `[skip ci]` na mensagem do commit pula a release.

### Montar o .exe

Precisa só de Docker (no servidor ou em qualquer Linux). Com a chave em `agente/tailscale-authkey.txt`:

```bash
./agente/pacote/montar.sh        # gera agente/dist/CTE Agente.exe (~100 MB)
```

O script baixa o Node.js 22 portátil oficial e confere o SHA-256, instala as dependências com o FFmpeg do Windows, baixa o modelo de detecção de pessoas do seguir pessoa, compila o Tailscale embutido e o lançador (`agente/pacote/lancador`, em Go) e embute tudo num arquivo. `ALVO=linux` gera uma versão de teste para Linux.

Para desenvolver, continua valendo o `start.bat` (ou `npm start`).

### O que aparece ao abrir

O `.exe` é um programa de janela: não abre terminal. Na primeira vez num pendrive ele leva uns 10 segundos preparando os arquivos, sem mostrar nada; depois abre direto a janela do **CTE Stream** (Painel, Enviar e OBS completo), que é o programa em si. Enquanto o Tailscale conecta, a janela mostra "Conectando ao Tailscale…" e entra no site sozinha.

- Fechar a janela encerra o agente: os envios param e o PC sai do Tailscale. O site aberto em outro navegador pelo `127.0.0.1:3739` também para, porque passa pelo agente.
- O que antes aparecia no terminal fica em `cte-agente-dados/agente.log`. Erros ao abrir aparecem numa caixa de mensagem.
- Sem Edge nem Chrome, o site abre no navegador padrão e uma caixa "Clique em OK para encerrar o CTE Agente" fica aberta para encerrar.
- `http://localhost:3738` leva ao CTE Stream; a tela antiga do agente (herdada do PrismCam) fica em `http://localhost:3738/agente`.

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
- a identidade fica só na memória: dá para usar vários pendrives ao mesmo tempo;
- os arquivos de trabalho do Tailscale, que ele grava sem parar, ficam numa pasta temporária do PC (`%TEMP%\cte-agente-ts-…`) apagada ao fechar, e não no pendrive. Gravação constante no pendrive corrompe arquivos quando ele é tirado com o programa aberto.

Sem chave ou sem o ajudante, o agente usa a rede direta, como antes. A situação aparece em `GET /api/agent/settings` (`tailnet`).

**Chave** (Tailscale → Settings → Keys → *Generate auth key*: **Reusable** e **Ephemeral**, de preferência com uma tag como `tag:predio`). O agente procura nesta ordem:

1. `tailscale.txt` ao lado do `.exe` (ou na pasta de dados), para trocar a chave sem montar de novo;
2. a chave embutida na montagem do `.exe`;
3. `tailscale-authkey.txt` na pasta `agente/`, para desenvolvimento.

Os três ficam fora do git.

O `montar.sh` já compila o ajudante. Para desenvolver com o `start.bat`, compile só ele e ponha em `agente/bin/`:

```bash
cd agente/tailnet
docker run --rm -v "$PWD":/src -w /src -e CGO_ENABLED=0 -e GOTOOLCHAIN=auto -e GOOS=windows -e GOARCH=amd64 \
  golang:1.25 go build -trimpath -ldflags "-s -w" -o cte-tailnet.exe .
```

## Câmeras IP

A tela do próprio agente fica em `http://localhost:3738` (porta 3738, para não conflitar com o PrismCam na 3737). Em desenvolvimento, o agente abre com o `start.bat`, que na primeira vez baixa o Node.js portátil e as dependências.

1. Abra o agente (pelo `.exe` do pendrive, a janela já abre na aba **Enviar**) → seção **Câmeras IP**. Com o agente aberto neste PC, ela mostra:
   - as câmeras do agente, com **Enviar/Parar**, a situação do envio e a imagem (sob pedido, pelo canal leve da câmera);
   - **PTZ**: segure as setas para mover e solte para parar, zoom e foco (−/+, ou automático), ⌂ (posição inicial), velocidades de pan, tilt e zoom e as posições 1 a 9 (marque "Gravar posição no botão" e clique num número para salvar a posição atual), ou qualquer outra de 1 a 255; **Testar** confere a conexão; com o quadro da câmera clicado, o teclado também controla (setas/WASD, Q/E, 1–9, H, T);
   - **Seguir pessoa** (tracking do PrismCam): a câmera acompanha sozinha a pessoa em cena. A detecção roda no próprio PC, sem internet (modelo COCO-SSD Lite do TensorFlow.js, embutido no `.exe`), lendo o canal leve da câmera a 8 quadros por segundo. Velocidade, tolerância, altura do rosto e confiança ficam em "Velocidades, teclado e seguir pessoa" e são salvas em `settings.json`, na pasta de dados;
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

O agente só escuta em `127.0.0.1`: outros computadores da rede do prédio não o alcançam. Ele só aceita comandos vindos da própria tela e da ponte (`localhost`) e da página do servidor configurado. Antes de configurado, aceita páginas HTTPS de endereços de rede interna (10.x, 172.16–31.x, 192.168.x, Tailscale 100.64–127.x e `*.ts.net`); a primeira que envia uma câmera vira o servidor do agente. Qualquer outro site recebe "Origem não autorizada", para que uma página qualquer aberta no navegador não consiga mexer nas câmeras.

A situação de cada envio aparece na tela: **Enviando**, **Conectando…** ou **Com problema**, com o motivo (por exemplo, "Câmera: conexão recusada" ou "Senha recusada").

## Configuração

Fica em `config.json`, na pasta `cte-agente-dados` do pendrive (ou ao lado do `start.bat`, em desenvolvimento; fora do git, porque guarda a senha de envio e as senhas das câmeras):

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
| `GET` | `/api/tracking` | Situação do seguir pessoa (pessoas, alvo, quadros/s) |
| `POST` | `/api/tracking/:id/start` · `/stop` | Liga/desliga o seguir pessoa |
| `GET`/`PUT` | `/api/tracking/settings` | `{ "maxSpeed", "deadzone", "framingY", "minScore" }` |

## Trazendo novidades do PrismCam

O agente é uma cópia: o que muda no PrismCam não chega aqui sozinho. Os arquivos de `src/tracking/` são iguais aos do PrismCam (o `paths.js` e o `settings.js` do agente fazem a ponte); o resto foi adaptado. Do PrismCam 1.0.x vieram o tracking e as correções do FFmpeg; a doca do OBS, o instalador e a atualização automática não se aplicam (o OBS fica no servidor, e o agente é atualizado trocando o `.exe` pela release nova).

## Ainda falta

- Ícone e assinatura digital do `.exe`.
- Testar o PTZ e o RTSP com uma Datavideo de verdade (até agora, testado com uma câmera simulada no servidor).
