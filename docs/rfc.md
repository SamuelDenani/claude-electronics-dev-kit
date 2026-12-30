# RFC: Electrowright, bancada 3D compartilhada com o Claude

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
| Anotar | `add_note` |
| Conferir | `set_pin_status` |
| Ao vivo | `bind_device`, `get_live` |
| Simulado | `start_sim`, `set_input`, `step_sim`, `stop_sim` |
| Replay | `list_recordings`, `start_replay`, `seek_replay`, `save_scenario`, `stop_replay` |
| Voltar | `undo`, `redo`, `clear_workspace` |

`capture_view` devolve uma foto da cena com a câmera em que você está, então o Claude vê o que você vê.

## Modelo de dados

- **Peça (`Part`):** tipo, posição em milímetros, rotação e parâmetros. Se as pernas estão na protoboard, guarda em qual furo cada uma entrou.
- **Definição (`PartDef`):** medidas, terminais e quais terminais já são o mesmo nó por dentro. Uma placa nova é uma definição nova, mais um modelo 3D.
- **Terminal:** sempre `peça.pino`, como `board1.A0`, `pot1.W` ou `bb1.j12`. Rótulos repetidos na placa ganham número: `G_1` a `G_5`, `3V_1` a `3V_3`.
- **Fio (`Wire`):** dois terminais, cor e quem ligou.
- **Feed:** o que aconteceu e o que foi anotado, em ordem. É salvo junto com a bancada e o desfazer não mexe nele.
- **Rede:** não fica guardada. É calculada a partir dos fios, das trilhas da protoboard e das pernas.

## Ao vivo

Depois de cada chamada o servidor manda o estado inteiro e o evento para todas as telas. O estado é pequeno, uns poucos KB mais o feed (no máximo 500 entradas, perto de 100 KB), e num servidor local mandar tudo evita uma classe inteira de bugs de sincronia. A cena compara com o que já tem e anima só a diferença: o fio cresce, a peça desce, o pino acende.

A demo usa o mesmo motor dentro da página, sem servidor. Por isso ela não é uma versão paralela.

## Espelho da placa de verdade

O servidor assina um broker MQTT e mostra em cima de cada pino o que a placa diz, pelo [protocolo](protocol.md). `bind_device` liga uma placa da bancada a um aparelho e `get_live` devolve ao Claude o mesmo que a tela mostra.

- **Só olha.** A única coisa que o servidor publica é `ew/<id>/watch`, que pede à placa amostras rápidas enquanto há alguém olhando. Nada comanda o aparelho.
- **O valor não é parte da bancada.** O vínculo é salvo no projeto e se desfaz. Os valores ficam na memória do servidor, viajam numa mensagem própria do WebSocket e não entram no Desfazer, no arquivo do projeto nem no Diário. Reiniciar o servidor esquece tudo que foi ouvido.
- **Não inventa.** Saída aparece como "comandado", porque não é medida. Sem notícia por 30 s, o valor esmaece com a hora da última leitura. Evento perdido aparece como buraco, e o valor anterior a ele fica marcado com "?". Aparelho com versão de protocolo recusada não tem nada aceito.
- **Uma fonte por vez.** A barra Real, Simulado e Replay diz de onde vêm os valores.

## Modo Simulado

O `.wasm` do firmware roda no mesmo motor da bancada, e as peças ligadas à placa são o hardware: botão, chave e potenciômetro entram, LED e relé saem. O relógio é virtual e só anda quando alguém manda, então uma hora roda em menos de um segundo e o mesmo roteiro dá sempre o mesmo resultado.

- **Só níveis.** Cada ponto está alto, baixo ou solto, seguindo fios, trilhas, contatos e resistores. Não há conta de corrente nem de tensão. Uma entrada solta lê alto, como com o pull-up da placa, a não ser que o botão dela leve ao 3V. O módulo relé fecha com entrada baixa.
- **Sem rede.** A placa simulada nunca é ligada à rede, então não publica nada, e um relé simulado não alcança o de verdade. O `.wasm` não importa nada.
- **De onde vem o firmware.** Só pelo nome, do que vem junto em `lib/electrowright/prebuilt` ou de uma pasta local (`ELECTROWRIGHT_FIRMWARE_DIR`). Manifesto assinado, para firmware de fora, fica para quando houver instalação em placa.
- **Fora da bancada.** A simulação não entra no Diário, no Desfazer nem no arquivo, e acaba ao trocar de projeto ou tirar a placa. Quem mexeu aparece no registro dela, no painel.

## Gravação e Replay

O servidor guarda os `event` de cada aparelho, e o Replay os dá de novo a um firmware. Vem da seção 5 da RFC (issue #5) e da issue #12.

**O arquivo.** `recordings/<aparelho>/<dia>.jsonl`, uma linha por evento, com a hora em que o servidor ouviu. O dia é o do relógio do servidor. No começo do arquivo e a cada boot vai também o `hello`, que diz versão e pinos. Só entra o que o espelho aceitou. Um arquivo tem no máximo 64 MB: passou disso, o resto do dia vira buraco.

**O que é repetido.** Só as entradas: boot, pinos de entrada, comandos e rede. O firmware roda num relógio virtual em passos de 10 ms, sem rede. As saídas gravadas só servem para comparar.

**Igual ou diferente.** Duas mudanças para o mesmo valor, a até 50 ms uma da outra, são a mesma. Qualquer outra abre uma diferença, que dura até as duas concordarem de novo.

**O que não prova nada.** Aparece na linha do tempo, com o motivo, e não conta nem como igual nem como diferente:

| Motivo | Por quê | Até quando |
| --- | --- | --- |
| Buraco (`hole`) | O evento perdido podia ser uma entrada | O próximo boot |
| Sem começo (`start`) | A placa já estava ligada quando a gravação começou, e não se sabe o que ela tinha na memória | O próximo boot |
| Memória (`memory`) | O firmware guarda algo na flash, a gravação não leva isso, e apareceu uma diferença | O próximo boot |

Se o dia começa com a placa já ligada, o servidor busca o boot nos dias anteriores e roda desde lá. Só o dia pedido é julgado.

**O que a gravação não conta.** Um sensor analógico manda uma amostra por minuto, as mudanças grandes e a leitura do momento em que uma saída muda. Uma regra que usa a média ou o tempo entre leituras que não foram contadas ainda pode sair diferente no replay, mesmo com a versão igual. Com a mesma versão, a tela diz que a causa é a simulação ou algo que a gravação não conta.

Cada espera do firmware termina na volta seguinte do loop, então uma placa com loop lento atrasa um pouco em cada uma. Com voltas de até 20 ms, duas esperas seguidas ainda cabem nos 50 ms. Com mais que isso, pode aparecer uma diferença que não é erro.

Também pode aparecer uma diferença quando duas coisas quase empatam, como um botão apertado no instante em que uma espera termina: a placa e o replay podem decidir cada um para um lado.

**O ventilador.** `tests/fan-day.test.ts` repete um dia inventado de 24 h no `.wasm` do `googly-fan`, preso a um commit. Dá as mesmas saídas, e com a espera entre os relés trocada de 500 para 800 ms cada mudança de velocidade é apontada. O firmware dele guarda a velocidade na flash, então o primeiro boot gravado de uma placa que já rodava pode cair em `memory`.

**O mundo não responde.** Se o firmware novo ligasse o ventilador antes, a temperatura gravada não mudaria. A tela diz isso o tempo todo.

**Cenário.** `save_scenario` guarda um trecho provado em `scenarios/`, sem aparelho e sem data, com o que a placa comandou como resultado esperado. `runScenario`, em `src/core/replay.ts`, roda um deles num `.wasm` e devolve as diferenças. Ele ainda é dado de casa: no repositório só entra cenário inventado, como os de `lib/electrowright/examples/bench/scenarios`.

**Fora da bancada.** Como o Simulado, não entra no Diário, no Desfazer nem no arquivo, e acaba ao trocar de projeto ou tirar a placa. Um modo desliga o outro.

## Feed e notas

A bancada é uma visão em comum: duas pessoas olhando para as mesmas coisas. O feed não é chat. Ele fica embaixo à direita, com o mais novo embaixo, e mostra duas coisas na mesma linha do tempo:

- **Ações:** o que você e o Claude fizeram, numa linha curta.
- **Notas:** o que o Claude quer deixar registrado, por exemplo que A0 é uma porta analógica e não recebe nada digital. Ficam maiores, com um filete na cor de quem escreveu, sem balão.

**A ferramenta.** `add_note` recebe `text`, de até 600 caracteres. Está em `src/core/tools.ts` como as outras, então vale para a tela e para o MCP. Hoje só o Claude tem um jeito de usá-la: a tela não tem campo para escrever.

**Referências.** Cada pino, furo ou peça citado é um link dentro da frase, `[texto](ref)`:

```
[A0](board1.A0) é analógica. O meio do [potenciômetro](pot1) chega pelo [furo j12](bb1.j12).
```

Todas as referências são conferidas antes de gravar. Uma que não existe na bancada, ou um link mal escrito, volta como erro para o Claude e nada é gravado. As ações usam a mesma marcação, por isso os pinos delas também são links. Se a peça sair depois, o nome continua no texto e deixa de ser link.

**Na tela.** Passar o mouse num link acende o ponto na cena, só para quem passou. Clicar leva a câmera até ele. Clicar num pino na cena filtra o feed para o que cita aquele pino, e "Ver tudo" desfaz. Quem está lendo o que é antigo não é puxado para baixo: aparece o botão "Ir para o mais novo".

**O que fica de fora.** As leituras (`get_workspace`, `describe_part`, `list_catalog`) e os movimentos de câmera feitos por você. Quando o feed enche, as ações antigas saem antes das notas. O Claude recebe as últimas 20 notas em `get_workspace`, então uma sessão nova sabe o que já foi dito.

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
- O módulo relé segue a foto do seu (7 pinos), mas a ordem dos parafusos não foi conferida. A fonte é um desenho típico, não uma cópia da sua.
- A checagem conhece erros comuns. Ela não calcula corrente nem tensão.
- Uma peça nova pode herdar o id de uma que saiu (`led1`). Aí uma nota antiga sobre a primeira passa a apontar para a segunda.

## Decisões em aberto

1. **Leitura real da placa na cena.** Decidida e substituída. A ideia era um processo ler a serial e chamar uma ferramenta `set_reading`. No lugar entrou o espelho ao vivo por MQTT, acima: a placa na parede não tem cabo, e um valor lido não pode virar parte da bancada.
2. **Próxima placa.** Uno, Pico, ESP32 com câmera ou Pi 3. Recomendo fechar a ESP8266 com uma foto de cima antes, e depois a placa que o ventilador for usar.
3. **Onde roda.** Hoje é local, sem login. No homelab daria para usar pelo celular, mas aí precisa de autenticação. Recomendo ficar local até o espelho ser usado com uma placa de verdade.
4. **Licença.** O repo está como privado e sem licença. Recomendo deixar assim e decidir se um dia for abrir.
