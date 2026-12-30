# Electrowright

Uma bancada de eletrônica em 3D que você e o Claude usam ao mesmo tempo. Ela tem uma réplica da placa, uma protoboard, peças e fios. Você mexe com o mouse, o Claude mexe pelo MCP, e os dois chamam as mesmas ferramentas.

O servidor é um MCP padrão por HTTP, em `/mcp`. Só foi testado com o Claude.

O desenho e as decisões em aberto estão em [docs/rfc.md](docs/rfc.md).

## Rodar no Mac

Precisa do Node 22 ou mais novo.

```sh
npm install
npm start
```

Abra http://127.0.0.1:4747. Tudo fica salvo em `~/.electrowright`.

Para desenvolver, com recarga automática, use `npm run dev` e abra o endereço que o Vite mostrar.

## Plugar no Claude Code

Com o servidor no ar:

```sh
claude mcp add --transport http electronics http://127.0.0.1:4747/mcp
```

Depois peça, por exemplo: "aponta onde vai o meio do potenciômetro".

## O que o Claude vê

A ferramenta `get_selection` diz o que está selecionado e em que vista, na aba em que você mexeu por último. Sem aba aberta, não há seleção. Isso não entra no Desfazer nem no arquivo do projeto.

## Usar

- **Meia tela (600 a 819 px):** a cena ocupa a largura toda. Circuito ou Detalhes e Diário abrem um por vez, pelos botões da barra de baixo, e a legenda começa fechada.
- **Pôr uma peça:** abra a categoria na barra da esquerda, clique na peça, leve com o mouse e clique onde ela vai. R gira, Esc cancela. Perto da protoboard, as pernas encaixam nos furos.
- **Selecionar:** o clique pega o que está na frente. Peça e fio ganham do furo que está embaixo. Delete tira.
- **Mover uma peça:** arraste.
- **Ligar um fio:** arraste de um pino até outro.
- **Ver um pino:** passe o mouse para a lupa, clique para os detalhes.
- **Balões:** quem apontou está escrito no alto. Clique para os detalhes, no × para fechar.
- **Ler o diário:** passe o mouse num pino citado para acendê-lo, clique para a câmera ir até ele. Clicar num pino na cena mostra só o que fala dele.
- **Câmera no trackpad:** dois dedos giram, Shift e dois dedos deslocam, pinça aproxima.
- **Câmera no mouse:** arraste o fundo para deslocar, botão direito gira, a roda aproxima.
- **Atalhos:** Cmd+Z desfaz, Cmd+Shift+Z refaz, Esc cancela ou solta a seleção.

Quando o Claude começa a usar a bancada e nenhuma aba está conectada, o servidor abre o navegador nela.

## Espelho ao vivo

Com um broker MQTT configurado, a bancada mostra o que uma placa de verdade diz, pelo [protocolo](docs/protocol.md). Ela só olha: nunca comanda a placa.

1. Suba o servidor com `ELECTROWRIGHT_MQTT_URL` e, se o broker pedir, usuário e senha.
2. Selecione a NodeMCU e, em "Aparelho", escolha o aparelho ou digite o id dele. O Claude faz o mesmo com `bind_device`.
3. O valor aparece ao lado de cada pino e o fio da ligação acende. Saída aparece como "comandado", porque não é medida. Sem notícia por 30 s, o valor esmaece com a hora da última leitura.

Sem placa nenhuma, dá para ver com um broker de teste e uma placa inventada, em dois terminais (precisa do Zig):

```sh
npx tsx scripts/fake-board.ts
ELECTROWRIGHT_MQTT_URL=mqtt://127.0.0.1:18830 npm start
```

Na bancada, ligue a NodeMCU ao aparelho `desk-lamp`. Os pinos da placa inventada são D1, D2 e A0.

## Modo Simulado

O modo Simulado roda a lógica de um firmware com as peças da própria bancada no lugar do hardware, sem placa e sem rede. Funciona na demo também. Ele não calcula corrente nem tensão: só diz o que está alto, baixo ou solto.

1. Monte o circuito. O firmware `bench`, que vem junto, espera um LED no D1, um botão do D2 ao GND, o IN1 do módulo relé no D5 (com VCC no 3V e GND no GND) e um potenciômetro com o meio no A0 e as pontas no 3V e no GND.
2. Toque em "Simulado". O botão ganha "Apertar", o potenciômetro um controle, o LED e o relé dizem como estão e acendem na cena.
3. "+1 s" e "+1 h" passam o tempo. O LED se apaga sozinho depois de 10 minutos.
4. "Real" volta ao que a placa de verdade diz.

O Claude faz o mesmo com `start_sim`, `set_input`, `step_sim` e `stop_sim`. O que acontece ali não entra no Diário, no Desfazer nem no arquivo do projeto.

Para rodar um firmware seu, compile com `npm run firmware` e suba o servidor com `ELECTROWRIGHT_FIRMWARE_DIR=build/firmware`.

## Gravação e Replay

Com o broker configurado, o servidor guarda o que cada placa conta, num arquivo por aparelho e por dia, por 30 dias. O Replay pega um desses dias, dá as mesmas entradas a um firmware e mostra onde ele faria outra coisa.

1. Toque em "Replay". Ele abre o dia mais novo do aparelho ligado à placa, com o firmware daquele tipo de aparelho e, se houver, da mesma versão.
2. A linha do tempo mostra em verde o que ficou igual, em vermelho as diferenças e tracejado o que não prova nada. Arraste, ou use ‹ e › para ir de uma diferença a outra.
3. Na cena, cada pino mostra o valor naquele momento. Onde o firmware decide diferente, aparece também o que foi gravado.
4. Escolha outro dia ou outro firmware na barra. "Real" volta ao que a placa diz agora.

O que foi gravado não reage à decisão nova. Isso serve para achar regressão, não para prever o que aconteceria.

O firmware do seu aparelho precisa estar em `ELECTROWRIGHT_FIRMWARE_DIR`. O Claude faz o mesmo com `list_recordings`, `start_replay`, `seek_replay` e `stop_replay`, e com `save_scenario` guarda um trecho como teste.

**A gravação mostra a rotina da casa.** Ela fica na pasta de dados do servidor, só quem roda o servidor consegue ler, e nunca vai para um repositório.

Para ver sem placa nenhuma, com dois dias inventados (precisa do Zig):

```sh
npx tsx scripts/invented-day.ts /tmp/porch
```

Ele escreve o comando para subir a bancada com esses dias.

## Projetos e versões

Clique no nome do projeto, no alto à esquerda. Dá para criar, salvar como, abrir, renomear, duplicar e apagar (vai para a lixeira, de onde volta). A bancada salva sozinha o projeto aberto.

"Salvar versão" guarda um ponto fixo, com uma nota se quiser. "Olhar" mostra a versão sem mexer em nada, e "Restaurar" salva o estado atual como versão antes de trocar. O Diário é mantido.

O Claude faz o mesmo pelo MCP, menos apagar.

| Arquivo | O que é |
| --- | --- |
| `current.json` | Qual projeto está aberto |
| `projects/<id>/project.json` | Um projeto |
| `projects/<id>/versions/<id>.json` | Uma versão |
| `trash/<id>/` | Projetos apagados |
| `recordings/<aparelho>/<dia>.jsonl` | O que a placa contou num dia. Some depois de 30 dias |
| `scenarios/<nome>.json` | Um trecho gravado, guardado como teste |
| `workspace.json` | A bancada de antes de existirem projetos. Vira o projeto "Ventilador" na primeira vez e não é mais escrita |

## Antes de encaixar um fio de verdade

A pinagem é a da NodeMCU V3 (LoLin), deduzida pelos rótulos A0, G, 3V e VU e pela largura da placa. Três pinagens publicadas concordam na ordem, e nenhuma é do fabricante. Todo pino começa como "falta conferir". Leia o rótulo na sua placa e clique em "Conferi na placa". Só você pode marcar isso, o Claude não.

A checagem do circuito procura erros conhecidos, como curto, 5 V num pino de 3,3 V, LED sem resistor e motor direto no pino. Ela não simula o circuito.

## Configuração

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `ELECTROWRIGHT_PORT` | `4747` | Porta do servidor |
| `ELECTROWRIGHT_OPEN` | ligado | `0` impede o servidor de abrir o navegador |
| `ELECTROWRIGHT_DATA_DIR` | `~/.electrowright` | Onde a bancada fica salva |
| `ELECTROWRIGHT_MQTT_URL` | nenhum | Endereço do broker, como `mqtt://192.0.2.10:1883` ou `mqtts://...`. Sem ele não há espelho ao vivo |
| `ELECTROWRIGHT_MQTT_USERNAME` | nenhum | Usuário do broker |
| `ELECTROWRIGHT_MQTT_PASSWORD` | nenhum | Senha do broker. Passe pelo ambiente, nunca num arquivo do repositório |
| `ELECTROWRIGHT_FIRMWARE_DIR` | nenhum | Pasta local com `.wasm` seus para o modo Simulado. Um nome igual ganha do que vem junto |
| `ELECTROWRIGHT_REMOTE_ORIGIN` | nenhum | Um endereço exato, como `https://maquina.tailnet.ts.net:4747`, que um proxy local pode encaminhar para a tela |

O projeto se chamava `claude-electronics-dev-kit`. Os nomes antigos das variáveis (`ELECTRONICS_KIT_*`) continuam aceitos. Na primeira vez, `~/.claude-electronics-dev-kit` é copiada para `~/.electrowright` e fica como estava. O que a demo guardou no navegador com a chave antiga também continua sendo lido.

O servidor não tem login. Ele só escuta em 127.0.0.1 e recusa pedidos vindos de outros sites.

Para abrir a tela em outro aparelho da sua tailnet, publique a porta com o Tailscale e suba o servidor com o mesmo endereço. Por ele passam só a tela e o WebSocket dela, não o `/mcp`.

```sh
tailscale serve --bg --https=4747 http://127.0.0.1:4747
ELECTROWRIGHT_REMOTE_ORIGIN=https://maquina.tailnet.ts.net:4747 npm start
```

## Código

| Pasta | O que tem |
| --- | --- |
| `lib/electrowright` | O núcleo do firmware: as regras de um aparelho sem o hardware. Ver [docs/firmware.md](docs/firmware.md) |
| `src/core` | Modelo, catálogo de peças, ferramentas, checagens e motor. Roda no Node e no navegador |
| `src/server` | HTTP, WebSocket, MCP e o arquivo salvo |
| `src/web` | A cena em Three.js, o vidro e os painéis em React |

`npm run check` confere os tipos e roda os testes. Os testes compilam o núcleo do firmware, então precisam do Zig 0.17.1: `brew install zig`, ou `pip install ziglang==0.17.1`, ou `ZIG=/caminho/do/zig`. `npm run build:demo` gera a versão de um arquivo só, sem servidor, em `dist/demo`.

`scripts/interact.mjs`, `scripts/live.mjs` e `scripts/shot.mjs` testam num navegador real. Antes, rode `npx playwright install chromium` e gere as builds.
