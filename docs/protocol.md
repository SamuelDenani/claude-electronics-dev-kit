# Protocolo entre a placa e a bancada

Versão `1`. É o contrato entre a placa e o servidor, por MQTT. Vem das seções 3 e 4 da RFC (issue #5) e da issue #6.

| Onde | O que tem |
| --- | --- |
| [`src/core/device-protocol.ts`](../src/core/device-protocol.ts) | O leitor, `parseMessage(topic, payload)`, e os esquemas |
| [`protocol/examples`](../protocol/examples) | Um JSON por caso, aceito (`valid`) ou recusado (`invalid`) |

Este arquivo e o leitor dizem a mesma coisa. Quem mudar um muda o outro.

## Tópicos

| Tópico | Direção | O que leva | QoS | Retido |
| --- | --- | --- | --- | --- |
| `ew/<id>/hello` | placa para servidor | versão do protocolo, `kind`, placa, firmware, pinos | 1 | sim |
| `ew/<id>/event` | placa para servidor | uma entrada ou saída que mudou, a amostra por minuto de um sensor, boot, comando ou rede | 1 | não |
| `ew/<id>/live` | placa para servidor | amostras rápidas, só com alguém olhando | 0 | não |
| `ew/<id>/watch` | servidor para placa | alguém está olhando | 0 | não |
| `ew/<id>/ota/offer` | servidor para placa | manifesto assinado | 1 | não |
| `ew/<id>/ota/next` | placa para servidor | a partir de que byte continuar | 0 | não |
| `ew/<id>/ota/chunk` | servidor para placa | posição e bytes | 0 | não |
| `ew/<id>/ota/status` | placa para servidor | como vai a atualização | 1 | não |

**Online e offline** continuam em `home/<id>/availability`, que cada aparelho já tem. É a única fonte disso, e o leitor não trata esse tópico.

`<id>` é o nome do aparelho: `^[a-z0-9][a-z0-9-]{0,31}$`, ou seja, de 1 a 32 letras minúsculas, números e hífens, sem começar por hífen. Barra, `+` e `#` quebrariam o tópico.

## Regras para todas as mensagens

- O payload é um objeto JSON em UTF-8. A exceção é `ota/chunk`, que é binário.
- **Tamanho:** JSON de até 1024 bytes. `hello` e `ota/offer` de até 2048. Maior que isso é recusado antes de ler.
- **Campo que o leitor não conhece é ignorado.**
- **Inteiro de 32 bits** quer dizer inteiro de 0 a 4294967295.
- **Número** é qualquer número finito. Um valor que estoura, como `1e999`, é recusado.
- **Texto** é ASCII que se imprime (de espaço a `~`), então cada caractere é um byte na placa. O limite de cada campo está na tabela dele.
- **Lista fechada** (`dir`, `signal`, `type`, `state`): valor fora dela é recusado.
- A recusa nomeia o tópico e o campo, por exemplo `ew/desk-lamp/event: t: missing`. O leitor nunca lança erro.

## Versão

A versão é um número inteiro, no campo `proto` do `hello`. Hoje só existe a `1`.

- É versão desconhecida: `proto` ausente, que não seja inteiro, ou inteiro fora da lista das aceitas. `"1"` em texto também é.
- A recusa diz quem mandou, o que veio e o que é aceito: `Unsupported protocol version 2 from "desk-lamp". Supported: 1.`
- A versão é conferida antes dos outros campos, porque outra versão pode ter outros campos.
- `event` e `live` não repetem a versão. Vale a do último `hello`. **Quem teve o `hello` recusado não tem `event` nem `live` aceitos.** O leitor não guarda estado, então quem aplica essa regra é o servidor (fase 5).
- O manifesto do OTA também leva `proto`, com a mesma regra.

**O que muda a versão:** tirar, renomear ou mudar o sentido de um campo, e pôr um valor novo numa lista fechada, porque um leitor antigo o recusa. Campo novo e opcional não muda.

## `ew/<id>/hello`

A placa manda ao conectar.

**Direção:** placa para servidor. **QoS:** 1. **Retido:** sim.

| Campo | Tipo | Limite |
| --- | --- | --- |
| `proto` | inteiro | só `1` |
| `kind` | texto | 1 a 32. Que aparelho é |
| `board` | texto | 1 a 32. Que placa é |
| `firmware` | texto | 1 a 32. Versão do firmware |
| `boot` | inteiro de 32 bits | |
| `pins` | lista | pode ser vazia. Limitada pelo tamanho da mensagem |
| `pins[].pin` | texto | 1 a 16 |
| `pins[].dir` | `in` ou `out` | |
| `pins[].signal` | `digital` ou `analog` | |

A mensagem inteira tem até 2048 bytes.

```json
{"proto": 1, "kind": "desk-lamp", "board": "esp32-c3", "firmware": "1.3.0", "boot": 17,
 "pins": [{"pin": "D1", "dir": "out", "signal": "digital"}, {"pin": "A0", "dir": "in", "signal": "analog"}]}
```

**Estado inicial:** depois de cada `hello`, a placa manda um `event` por pino com o valor atual.

Por ser retido, o `hello` de um aparelho desligado continua no broker. Ele não diz que o aparelho está no ar: isso é o `availability`.

## `ew/<id>/event`

Sempre que uma entrada ou saída muda, e uma amostra por minuto de cada sensor. Antes de contar que uma saída mudou, a placa conta a leitura analógica daquele momento, se ela ainda não tinha ido.

**Direção:** placa para servidor. **QoS:** 1. **Retido:** não.

Todo evento leva:

| Campo | Tipo | O que é |
| --- | --- | --- |
| `boot` | inteiro de 32 bits | contador que cresce 1 a cada vez que a placa liga |
| `seq` | inteiro de 32 bits | começa em 0 a cada boot e conta só `event` |
| `t` | inteiro de 32 bits | milissegundos desde que a placa ligou |

**Sem `type`, é evento de pino:**

| Campo | Tipo | Limite |
| --- | --- | --- |
| `pin` | texto | 1 a 16 |
| `dir` | `in` ou `out` | |
| `value` | número | |

```json
{"boot": 17, "seq": 842, "t": 91234, "pin": "D1", "dir": "out", "value": 0}
```

**`value` de uma saída é o que a placa comandou, não o que foi medido.** `D1` em 1 quer dizer que a placa mandou, não que o relé fechou nem que o motor girou.

Com `type`, são os outros eventos, de que o [replay](rfc.md#gravação-e-replay) precisa:

| `type` | Campos a mais | Limite |
| --- | --- | --- |
| `boot` | nenhum | |
| `command` | `name`, `value` | `name`: texto de 1 a 32. `value`: texto de 0 a 64, mesmo quando é um número |
| `link` | `up` | `true` ou `false` |

```json
{"boot": 18, "seq": 0, "t": 850, "type": "boot"}
{"boot": 17, "seq": 843, "t": 91250, "type": "command", "name": "brightness", "value": "2"}
{"boot": 17, "seq": 844, "t": 95000, "type": "link", "up": false}
```

**Ordem, repetição e buraco:**

- Quem ordena usa `boot` e `seq`, nunca `t`. O `t` volta a zero depois de uns 49 dias ligado.
- Com QoS 1 a mesma mensagem pode chegar duas vezes. Mesmo `boot` e mesmo `seq` é repetição.
- `seq` que salta é evento perdido. Aparece como buraco, sem preencher.
- A hora de verdade é o servidor que carimba, quando a mensagem chega. Um evento guardado durante uma queda chega atrasado, com o `t` e o `seq` de quando aconteceu.
- Falhar em contar nunca atrasa o que a placa faz. Se a fila enche, a amostra cai e a entrada do botão não.

## `ew/<id>/live`

Amostras rápidas, para a tela. No máximo 10 mensagens por segundo, e **só com um `watch` valendo**.

**Direção:** placa para servidor. **QoS:** 0. **Retido:** não.

| Campo | Tipo | Limite |
| --- | --- | --- |
| `boot` | inteiro de 32 bits | |
| `t` | inteiro de 32 bits | |
| `samples` | lista | pelo menos 1. Limitada pelo tamanho da mensagem (1024 bytes) |
| `samples[].pin` | texto | 1 a 16 |
| `samples[].value` | número | |

```json
{"boot": 17, "t": 91300, "samples": [{"pin": "A0", "value": 512}]}
```

Não tem `seq`: perder amostra é aceito.

Enquanto vale o `watch`, vão as entradas analógicas que mudaram. Quando alguém começa a olhar, e depois a cada 10 s, vai o valor atual de todos os pinos, entradas e saídas. É o que mostra que uma placa parada continua no ar, e o que repõe um valor perdido. Como em `event`, o valor de uma saída é o comandado.

## `ew/<id>/watch`

Alguém está olhando o aparelho. O servidor renova a cada 10 s, e cada um vale 30 s.

**Direção:** servidor para placa. **QoS:** 0. **Retido:** não.

| Campo | Tipo | Limite |
| --- | --- | --- |
| `lease_s` | inteiro | 1 a 30. Por quantos segundos vale. O normal é 30 |

```json
{"lease_s": 30}
```

A placa ignora `watch` retido, como já faz com comando.

## `ew/<id>/ota/offer`

A oferta de um firmware novo. O servidor só oferece o que passou nos cenários do projeto.

**Direção:** servidor para placa. **QoS:** 1. **Retido:** não.

| Campo | Tipo | Limite |
| --- | --- | --- |
| `manifest` | base64 | os bytes de um JSON, o manifesto |
| `signature` | base64 | 256 bytes |

A mensagem inteira tem até 2048 bytes. O base64 é o padrão, com `+`, `/` e `=`, sem espaço nem quebra de linha.

O manifesto, depois de sair do base64:

| Campo | Tipo | Limite |
| --- | --- | --- |
| `proto` | inteiro | só `1` |
| `kind` | texto | 1 a 32 |
| `board` | texto | 1 a 32 |
| `version` | texto | 1 a 32 |
| `size` | inteiro | 1 a 4294967295. Bytes do `.bin` |
| `bin_sha256` | texto | 64 caracteres hexadecimais, minúsculos |
| `wasm_sha256` | texto | 64 caracteres hexadecimais, minúsculos |

```json
{"proto": 1, "kind": "desk-lamp", "board": "esp32-c3", "version": "1.4.0", "size": 412672,
 "bin_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
 "wasm_sha256": "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"}
```

E a mensagem que o carrega, com os valores cortados (a inteira está em [`ota-offer.json`](../protocol/examples/valid/ota-offer.json)):

```json
{"manifest": "eyJwcm90byI6MSwia2luZCI6...", "signature": "RkFLRSBTSUdOQVRVUkUs..."}
```

**Assinatura:** RSA-2048 com SHA-256, no esquema RSASSA-PKCS1-v1_5. Ela cobre os bytes exatos do manifesto, os que saem do base64, então ninguém precisa reescrever o JSON igual para conferir. A assinatura dos exemplos é um texto falso e não confere com chave nenhuma.

A placa confere a assinatura antes de baixar e o hash do `.bin` antes de trocar. Um firmware de outro `kind` ou `board` é recusado mesmo com assinatura válida. O leitor só confere o formato: conferir a assinatura é da fase 9.

## `ew/<id>/ota/next`

A placa pede o próximo pedaço. O firmware desce um pedido por vez, pela conexão que já existe.

**Direção:** placa para servidor. **QoS:** 0. **Retido:** não.

| Campo | Tipo | Limite |
| --- | --- | --- |
| `version` | texto | 1 a 32. A versão que ela está baixando |
| `offset` | inteiro de 32 bits | a posição do primeiro byte que falta |

```json
{"version": "1.4.0", "offset": 4096}
```

A `version` vai junto para um pedido velho não receber pedaço de outra versão. Se o pedaço não chega, a placa pede de novo. Depois do último byte (`offset` igual a `size`), ela para de pedir.

## `ew/<id>/ota/chunk`

Um pedaço do `.bin`. É o único payload binário: base64 custaria um terço a mais.

**Direção:** servidor para placa. **QoS:** 0. **Retido:** não.

| Bytes | O que é |
| --- | --- |
| 0 a 3 | posição do pedaço, inteiro sem sinal, big-endian |
| 4 em diante | de 1 a 1024 bytes do `.bin` |

Exemplo, na posição 4096, com os bytes do texto `abc`:

```
00 00 10 00 61 62 63
```

Num exemplo em JSON, o payload binário vai em `payload_base64`:

```json
{"topic": "ew/desk-lamp/ota/chunk", "payload_base64": "AAAQAGFiYw=="}
```

A placa aceita só o pedaço da posição que pediu. O pedaço não leva a versão: um atrasado, de outra versão e na mesma posição, passa por aqui e é o hash do `.bin` que o pega antes da troca.

## `ew/<id>/ota/status`

Como vai a atualização.

**Direção:** placa para servidor. **QoS:** 1. **Retido:** não.

| Campo | Tipo | Limite |
| --- | --- | --- |
| `state` | `downloading`, `rejected`, `installed`, `confirmed` ou `rolled_back` | |
| `version` | texto | 1 a 32 |
| `reason` | texto em snake_case | até 32. Obrigatório em `rejected` e `rolled_back` |

```json
{"state": "rejected", "version": "1.4.0", "reason": "wrong_board"}
```

## Exemplos

Cada arquivo em `protocol/examples` é assim:

```json
{"topic": "ew/desk-lamp/hello", "payload": {"proto": 2}, "error": "Unsupported protocol version"}
```

- `payload` é o JSON. O que não dá para escrever assim (binário, JSON quebrado, UTF-8 inválido) vai em `payload_base64`.
- `error` só existe nos inválidos, com um trecho da mensagem esperada.
- `note` é opcional, um comentário sobre o exemplo.
- Os aparelhos são inventados. Nada de dado gravado de casa: o repositório é público.

Ficam fora de `src` porque o firmware vai ler os mesmos arquivos em C++.
