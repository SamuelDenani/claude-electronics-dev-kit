# claude-electronics-dev-kit

Uma bancada de eletrônica em 3D que você e o Claude usam ao mesmo tempo. Ela tem uma réplica da placa, uma protoboard, peças e fios. Você mexe com o mouse, o Claude mexe pelo MCP, e os dois chamam as mesmas ferramentas.

O desenho e as decisões em aberto estão em [docs/rfc.md](docs/rfc.md).

## Rodar no Mac

Precisa do Node 22 ou mais novo.

```sh
npm install
npm start
```

Abra http://127.0.0.1:4747. A bancada fica salva em `~/.claude-electronics-dev-kit/workspace.json`.

Para desenvolver, com recarga automática, use `npm run dev` e abra o endereço que o Vite mostrar.

## Plugar no Claude Code

Com o servidor no ar:

```sh
claude mcp add --transport http electronics http://127.0.0.1:4747/mcp
```

Depois peça, por exemplo: "aponta onde vai o meio do potenciômetro".

## Usar

- **Ligar um fio:** arraste de um pino até outro.
- **Ver um pino:** passe o mouse para a lupa, clique para os detalhes.
- **Ler o diário:** passe o mouse num pino citado para acendê-lo, clique para a câmera ir até ele. Clicar num pino na cena mostra só o que fala dele.
- **Mover uma peça:** clique nela e depois arraste. Perto da protoboard, as pernas encaixam nos furos.
- **Girar a cena:** arraste o fundo. Role para aproximar.
- **Atalhos:** Cmd+Z desfaz, Cmd+Shift+Z refaz, Delete tira a peça ou o fio, Esc solta tudo.

## Antes de encaixar um fio de verdade

A pinagem é a da NodeMCU V3 (LoLin), deduzida pelos rótulos A0, G, 3V e VU e pela largura da placa. Três pinagens publicadas concordam na ordem, e nenhuma é do fabricante. Todo pino começa como "falta conferir". Leia o rótulo na sua placa e clique em "Conferi na placa". Só você pode marcar isso, o Claude não.

A checagem do circuito procura erros conhecidos, como curto, 5 V num pino de 3,3 V, LED sem resistor e motor direto no pino. Ela não simula o circuito.

## Configuração

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `ELECTRONICS_KIT_PORT` | `4747` | Porta do servidor |
| `ELECTRONICS_KIT_DATA_DIR` | `~/.claude-electronics-dev-kit` | Onde a bancada fica salva |

O servidor não tem login. Ele só escuta em 127.0.0.1 e recusa pedidos vindos de outros sites.

## Código

| Pasta | O que tem |
| --- | --- |
| `src/core` | Modelo, catálogo de peças, ferramentas, checagens e motor. Roda no Node e no navegador |
| `src/server` | HTTP, WebSocket, MCP e o arquivo salvo |
| `src/web` | A cena em Three.js, o vidro e os painéis em React |

`npm run check` confere os tipos e roda os testes. `npm run build:demo` gera a versão de um arquivo só, sem servidor, em `dist/demo`.

`scripts/interact.mjs`, `scripts/live.mjs` e `scripts/shot.mjs` testam num navegador real. Antes, rode `npx playwright install chromium` e gere as builds.
