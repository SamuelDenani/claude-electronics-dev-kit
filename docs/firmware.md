# Núcleo do firmware

`lib/electrowright` é a parte do firmware que não sabe em que hardware está. O mesmo código é compilado para a placa e para WebAssembly, então a bancada roda as regras de verdade, e não uma cópia delas. Vem da seção 1 da RFC (issue #5) e da issue #7.

| Onde | O que tem |
| --- | --- |
| [`src`](../lib/electrowright/src) | O núcleo: `Device`, `Event`, `Effect` e as mensagens do [protocolo](protocol.md) |
| [`shells`](../lib/electrowright/shells) | As cascas: `wasm.h` (bancada e servidor) e `host.h` (computador, guiada por um roteiro em texto) |
| [`examples/led-button`](../lib/electrowright/examples/led-button) | Um botão que liga e desliga um LED, e lembra do LED depois de faltar energia |
| [`examples/bench`](../lib/electrowright/examples/bench) | O firmware do modo Simulado: botão, LED, relé e potenciômetro |
| [`prebuilt`](../lib/electrowright/prebuilt) | Os exemplos já compilados, para a bancada simular sem precisar do Zig |

A casca da placa ainda não existe: ela é da fase 8.

## Como um aparelho é escrito

Herde de `ew::Device`, declare a tabela de pinos e escreva as regras.

| Método | Quando roda |
| --- | --- |
| `onBoot(saved)` | Uma vez, com o que foi guardado |
| `onInput(pin, value)` | Uma entrada mudou, ou foi lida pela primeira vez |
| `onCommand(name, value)` | Um comando do canal do produto |
| `onTick()` | A cada `tick` |

Dentro deles há `set(pin, value)`, `save(dados, n)`, `value(pin)`, `now()` e `linked()`.

A casca chama `boot` uma vez, depois `input` e `tick`, e depois de cada chamada tira todos os efeitos com `next`:

- **Entradas (`Event`):** leitura de pino, comando, rede no ar ou fora, e mensagem de um tópico `ew/<id>/...`. O `watch` é lido pelo núcleo, então o formato não é escrito duas vezes.
- **Saídas (`Effect`):** escrever um pino, guardar o estado e publicar. Saem nessa ordem: contar nunca atrasa fazer.

A casca da placa precisa ler cada entrada uma vez logo depois do `boot`, antes de avisar que há rede.

**Sem espaço para mandar:** a casca chama `next(effect, false)`. Pinos e gravação saem na hora, e as mensagens esperam na fila do núcleo.

**O que é só do produto:** um aparelho com canal próprio pode exportar funções dele no `main.cpp`, com `EW_EXPORT`, depois do `EW_DEVICE`. Quem carrega o `.wasm` as chama com `call(nome)`. O exemplo é [`tests/firmware/doorbell`](../tests/firmware/doorbell/main.cpp).

## Regras do núcleo

- C++17. Sem Arduino, sem memória dinâmica, sem relógio próprio e sem rede.
- O relógio é o `now` que a casca passa, em milissegundos desde que ligou. A volta dele a zero não atrapalha.
- Inclui só `stddef.h`, `stdint.h` e os próprios arquivos. `tests/core-rules.test.ts` recusa `Arduino.h`, `esp_*`, `millis`, `digitalRead`, `new`, `malloc` e `std::`, e o CI roda esse teste.
- Tudo tem tamanho fixo: até 24 pinos, 32 bytes guardados e 64 eventos na fila. São cerca de 4 KB de RAM.

## O que ele manda

O formato é o do [protocolo](protocol.md). O que o protocolo não dizia:

- **Sensor analógico:** manda a primeira leitura e uma amostra por minuto. Um pino com `step` também avisa quando mudou pelo menos isso, no máximo uma vez por segundo. Quando uma saída muda, a leitura que ainda não tinha sido contada vai logo antes dela, porque pode ser a que decidiu.
- **`live`:** as entradas analógicas que mudaram e, quando alguém começa a olhar e depois a cada 10 s, o valor de todos os pinos. Até 16 por mensagem e no máximo 10 mensagens por segundo.
- **Sem rede:** os eventos esperam na fila, com o `t` e o `seq` de quando aconteceram. Ao voltar saem o `hello`, a fila, o evento de rede e o valor de cada pino.
- **Fila cheia:** cai primeiro a amostra mais velha. Sem amostra na fila, cai o evento mais velho. O `seq` perdido aparece como buraco.
- **Comandos:** a fila guarda o texto dos 4 últimos. Um quinto na mesma queda apaga o mais velho.
- **No boot:** toda saída vai para o valor `safe` da tabela.

## Compilar

```sh
pip install ziglang==0.17.1   # ou brew install zig
npm run firmware              # gera build/firmware/<nome>.wasm e o programa de cada exemplo
```

Mudou o núcleo ou um exemplo? `npm run firmware:prebuilt` refaz os `.wasm` de `lib/electrowright/prebuilt`. Um teste compila de novo e compara byte a byte, então o CI recusa um arquivo velho.

O `.wasm` não importa nada: não tem como abrir arquivo nem rede. [`src/core/firmware.ts`](../src/core/firmware.ts) carrega e recusa um módulo que peça qualquer coisa de fora.

O programa para computador lê um roteiro, uma chamada por linha, e escreve os efeitos. O teste roda o mesmo roteiro nele e no `.wasm` e compara.

```sh
printf 'boot 0 0\npin D2 0 1\nlink up 2\npin D2 1 100\ntick 140\n' | build/firmware/led-button
```
