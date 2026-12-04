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

## Uso

1. Dê dois cliques em `start.bat`. Na primeira vez ele baixa o Node.js portátil e as dependências (precisa de internet); depois abre `http://localhost:3738`.
   A porta é 3738 para não conflitar com o PrismCam (3737), que pode estar aberto no mesmo PC.
2. Em **Câmeras** ou **Varredura**, cadastre a câmera (IP, usuário e senha).
3. Em **Enviar ao servidor**:
   - preencha o endereço do servidor (ex.: `172.16.1.227`) e a **senha de envio** (a mesma da aba Enviar da página do servidor) e salve;
   - dê um nome a cada câmera (ex.: `ipcam1`) e clique em **Enviar**.
4. No painel da CTE Stream, crie a cena com **+ Nova cena de câmera** usando o mesmo nome (`ipcam1`).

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

- Mostrar as câmeras IP e o PTZ dentro da aba **Enviar** da página do servidor (hoje é pela tela do próprio agente).
- Empacotar como `.exe` portátil, com o FFmpeg junto, sem baixar nada na primeira execução.
- Testar o PTZ e o RTSP com uma Datavideo de verdade (até agora, testado com uma câmera simulada no servidor).
