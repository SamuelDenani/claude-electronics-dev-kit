# RFC: bancada 3D compartilhada com o Claude

Estado: primeira versão funcionando. As decisões em aberto estão no fim.

## Problema

Hoje o Claude explica uma ligação em texto e você traduz isso para a placa na mão. É lento, e um pino trocado pode queimar peça. Falta um lugar onde ele possa apontar para o pino, e onde você possa mostrar o que montou.

## Ideia central

Cada ação da plataforma é uma ferramenta, e existe uma vez só. A tela e o MCP são duas camadas finas sobre a mesma lista.

```
 você: mouse, teclado            Claude: Claude Code
          |                               |
   src/web (UI)                    src/server/mcp.ts
          |  WebSocket                    |  HTTP em /mcp
          +---------- Engine.call --------+
                         |
          ferramenta -> estado novo -> evento
                         |
            todas as telas abertas recebem
```

`Engine.call(nome, entrada, quem)` é o único jeito de mudar a bancada. Ele valida a entrada, roda a ferramenta numa cópia do estado e só troca o estado se der certo. Uma ferramenta que falha não deixa nada pela metade.

Uma ferramenta nova em `src/core/tools.ts` já aparece no MCP e em `/api/tools`, sem outra mudança. A UI só precisa de um botão que a chame.

## Ferramentas

| Grupo | Nomes |
| --- | --- |
| Ler | `get_workspace`, `list_catalog`, `describe_part`, `check_circuit`, `capture_view` |
| Montar | `add_part`, `move_part`, `remove_part`, `connect`, `disconnect` |
| Mostrar | `point_at`, `clear_pointers`, `trace_net`, `set_view`, `set_hologram` |
| Desenhar | `sketch`, `erase_sketch` |
| Conferir | `set_pin_status` |
| Voltar | `undo`, `redo`, `clear_workspace` |

`capture_view` devolve uma foto da cena com a câmera em que você está, então o Claude vê o que você vê.

## Modelo de dados

- **Peça (`Part`):** tipo, posição em milímetros, rotação e parâmetros. Se as pernas estão na protoboard, guarda em qual furo cada uma entrou.
- **Definição (`PartDef`):** medidas, terminais e quais terminais já são o mesmo nó por dentro. Uma placa nova é uma definição nova, mais um modelo 3D.
- **Terminal:** sempre `peça.pino`, como `board1.A0`, `pot1.W` ou `bb1.j12`. Rótulos repetidos na placa ganham número: `G_1` a `G_5`, `3V_1` a `3V_3`.
- **Fio (`Wire`):** dois terminais, cor e quem ligou.
- **Rede:** não fica guardada. É calculada a partir dos fios, das trilhas da protoboard e das pernas.

## Ao vivo

Depois de cada chamada o servidor manda o estado inteiro e o evento para todas as telas. O estado é pequeno, uns poucos KB, então mandar tudo evita uma classe inteira de bugs de sincronia. A cena compara com o que já tem e anima só a diferença: o fio cresce, a peça desce, o pino acende.

A demo usa o mesmo motor dentro da página, sem servidor. Por isso ela não é uma versão paralela.

## Pinos e confiança

Um pino apontado errado custa uma peça, então a dúvida faz parte do modelo.

| Estado | Quer dizer |
| --- | --- |
| `source` | Vem de pinagem publicada |
| `seen` | O rótulo foi lido numa foto da sua placa, a posição não |
| `verified` | Você conferiu na placa |
| `mismatch` | Na sua placa é diferente. A checagem trata como perigo |

Só uma pessoa marca `verified`. O Claude recebe um aviso em cada pino que ainda não foi conferido.

Fontes da pinagem: [hardwarebook.info](https://www.hardwarebook.info/NodeMCU_v3), [olerast.com](https://olerast.com/en/tools/pinout/nodemcu-v3-lolin), [chiptron.eu](https://chiptron.eu/pinouts/esp8266-nodemcu-pinout/). Avisos de boot: [Random Nerd Tutorials](https://randomnerdtutorials.com/esp8266-pinout-reference-gpios/). Limites de 12 mA por pino e 3,6 V: [datasheet da Espressif](https://documentation.espressif.com/0a-esp8266ex_datasheet_en.html).

## Vidro

Os painéis não usam `backdrop-filter`. A versão dele que distorce, com filtro SVG, não funciona no Safari. A cena é desenhada numa textura, e um shader desenha cada painel por cima: a borda curva desloca a leitura da textura, com um deslocamento diferente por comprimento de onda. É isso que separa as cores. O HTML cuida só do texto e dos cliques.

Se a máquina não acompanhar, a resolução da cena cai sozinha.

## Limites de hoje

- Os fios encostam nos pinos por cima. Na placa real, com os pinos para baixo, o jumper entra por baixo ou na protoboard.
- A protoboard simplificada tem 30 linhas e trilhas laterais contínuas. Algumas reais têm a trilha partida no meio.
- O módulo relé e a fonte são desenhos típicos, não cópias das suas peças.
- A checagem conhece erros comuns. Ela não calcula corrente nem tensão.

## Decisões em aberto

1. **Leitura real da placa na cena.** Um processo lê a serial e chama uma ferramenta `set_reading`, e o valor do A0 aparece em cima do pino. Recomendo que seja o próximo passo, porque liga a réplica ao que está acontecendo na mesa.
2. **Próxima placa.** Uno, Pico, ESP32 com câmera ou Pi 3. Recomendo fechar a ESP8266 com uma foto de cima antes, e depois a placa que o ventilador for usar.
3. **Onde roda.** Hoje é local, sem login. No homelab daria para usar pelo celular, mas aí precisa de autenticação. Recomendo ficar local até a leitura real funcionar.
4. **Licença.** O repo está como privado e sem licença. Recomendo deixar assim e decidir se um dia for abrir.
