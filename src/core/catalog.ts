import type { PartDef, TerminalDef, PinRole, PinStatus } from './types.js';

export const PITCH = 2.54;

type PinRow = [label: string, role: PinRole, gpio: string | undefined, detail: string, warning?: string, status?: PinStatus];

const FLASH_WARNING = 'Ligado à memória flash do módulo. Usar este pino trava a placa.';
const gnd = (): PinRow => ['G', 'gnd', undefined, 'Terra (GND)', undefined, 'seen'];
const v3 = (): PinRow => ['3V', '3v3', undefined, 'Saída de 3,3 V do regulador', undefined, 'seen'];

/**
 * NodeMCU V3 (LoLin), seen from above with the USB toward the viewer and the antenna away.
 * The order was cross-checked in three independent pinouts (see NODEMCU_SOURCES). None is from the manufacturer,
 * so no pin starts as "verified".
 */
const LEFT: PinRow[] = [
  ['A0', 'adc', 'ADC0', 'Entrada analógica, 0 a 3,3 V pelo divisor da placa, leitura de 0 a 1024', 'O chip só aceita até 1 V. Quem permite 3,3 V é o divisor da placa. Nunca ligue 5 V aqui.', 'seen'],
  gnd(),
  ['VU', '5v', undefined, '5 V direto da USB', 'São 5 V. Nenhum outro pino da placa aguenta isso.', 'seen'],
  ['S3', 'flash', 'GPIO10', 'SD3 da flash', FLASH_WARNING],
  ['S2', 'flash', 'GPIO9', 'SD2 da flash', FLASH_WARNING],
  ['S1', 'flash', 'GPIO8', 'SD1 da flash', FLASH_WARNING],
  ['SC', 'flash', 'GPIO11', 'CMD da flash', FLASH_WARNING],
  ['S0', 'flash', 'GPIO7', 'SD0 da flash', FLASH_WARNING],
  ['SK', 'flash', 'GPIO6', 'CLK da flash', FLASH_WARNING],
  gnd(),
  v3(),
  ['EN', 'control', undefined, 'Liga o chip. Alto é ligado', 'Em nível baixo o chip desliga.'],
  ['RST', 'control', undefined, 'Reset. Baixo reinicia', 'Encostar no GND reinicia a placa.'],
  gnd(),
  ['VIN', 'vin', undefined, 'Entrada de alimentação do regulador', 'Só para alimentar a placa por fora. Não use junto com a USB sem conferir o esquema.'],
];

const RIGHT: PinRow[] = [
  ['D0', 'gpio', 'GPIO16', 'Digital. Acorda do deep sleep', 'Sem interrupção. Fica alto no boot.'],
  ['D1', 'gpio', 'GPIO5', 'Digital, PWM, SCL do I2C'],
  ['D2', 'gpio', 'GPIO4', 'Digital, PWM, SDA do I2C'],
  ['D3', 'gpio', 'GPIO0', 'Digital, PWM. É o botão FLASH', 'Se estiver baixo ao ligar, a placa entra em modo de gravação.'],
  ['D4', 'gpio', 'GPIO2', 'Digital, PWM. LED da placa', 'Se estiver baixo ao ligar, a placa não inicia.'],
  v3(),
  gnd(),
  ['D5', 'gpio', 'GPIO14', 'Digital, PWM, SCK do SPI'],
  ['D6', 'gpio', 'GPIO12', 'Digital, PWM, MISO do SPI'],
  ['D7', 'gpio', 'GPIO13', 'Digital, PWM, MOSI do SPI'],
  ['D8', 'gpio', 'GPIO15', 'Digital, PWM, CS do SPI', 'Se estiver alto ao ligar, a placa não inicia.'],
  ['RX', 'gpio', 'GPIO3', 'Recebe a serial da USB', 'Dividido com a USB. Usar aqui atrapalha gravar.'],
  ['TX', 'gpio', 'GPIO1', 'Envia a serial da USB', 'Dividido com a USB. Solta dados ao ligar.'],
  gnd(),
  v3(),
];

export const NODEMCU_SOURCES = [
  'https://www.hardwarebook.info/NodeMCU_v3',
  'https://olerast.com/en/tools/pinout/nodemcu-v3-lolin',
  'https://chiptron.eu/pinouts/esp8266-nodemcu-pinout/',
  'https://randomnerdtutorials.com/esp8266-pinout-reference-gpios/',
  'https://documentation.espressif.com/0a-esp8266ex_datasheet_en.html',
];

/** Distance between the two header rows, 1.1 in. */
export const NODEMCU_ROW_SPACING = 27.94;
export const NODEMCU_PCB_TOP = 10.6;

function headerTerminals(): TerminalDef[] {
  const seen = new Map<string, number>();
  const all = [...LEFT, ...RIGHT].map((row) => row[0]);
  const repeated = new Set(all.filter((label, i) => all.indexOf(label) !== i));
  const build = (rows: PinRow[], side: -1 | 1): TerminalDef[] =>
    rows.map(([label, role, gpio, detail, warning, status], i) => {
      // Repeated labels get a number that counts down the left row, then down the right one: G_1..G_5, 3V_1..3V_3.
      const n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      return {
        id: repeated.has(label) ? `${label}_${n}` : label,
        label,
        x: (side * NODEMCU_ROW_SPACING) / 2,
        z: (i - 7) * PITCH - 1,
        y: NODEMCU_PCB_TOP,
        role,
        detail,
        warning,
        gpio,
        status: status ?? 'source',
      };
    });
  return [...build(LEFT, -1), ...build(RIGHT, 1)];
}

/** The micro USB connector, toward the viewer. It is not a header pin. */
const USB_INPUT: TerminalDef = {
  id: 'USB', label: 'USB', x: 0, z: 31, y: NODEMCU_PCB_TOP + 1.4, role: '5v', detail: 'Entrada micro USB, por onde a placa recebe 5 V',
};

const nodemcuTerminals = [...headerTerminals(), USB_INPUT];
const idsWithRole = (role: PinRole) => nodemcuTerminals.filter((t) => t.role === role).map((t) => t.id);

export const BREADBOARD_TOP = 8.5;
export const BREADBOARD_ROWS = 30;
/** x of each lettered column. The centre gap is 7.62 mm so chips straddle it. */
export const BREADBOARD_COLUMNS: Record<string, number> = Object.fromEntries(
  'abcdefghij'.split('').map((c, i) => [c, i < 5 ? -3.81 - (4 - i) * PITCH : 3.81 + (i - 5) * PITCH]),
);
export const BREADBOARD_RAILS: Record<string, number> = { 'L+': -24.13, 'L-': -21.59, 'R+': 21.59, 'R-': 24.13 };

function breadboard(): Pick<PartDef, 'terminals' | 'internalNets'> {
  const terminals: TerminalDef[] = [];
  const internalNets: string[][] = [];
  const rowZ = (row: number) => (row - 1 - (BREADBOARD_ROWS - 1) / 2) * PITCH;
  for (let row = 1; row <= BREADBOARD_ROWS; row++) {
    for (const [letter, x] of Object.entries(BREADBOARD_COLUMNS)) {
      terminals.push({ id: `${letter}${row}`, label: `${letter}${row}`, x, z: rowZ(row), y: BREADBOARD_TOP, role: 'hole' });
    }
    internalNets.push('abcde'.split('').map((c) => `${c}${row}`), 'fghij'.split('').map((c) => `${c}${row}`));
  }
  for (const [rail, x] of Object.entries(BREADBOARD_RAILS)) {
    const net: string[] = [];
    for (let i = 0; i < 25; i++) {
      const id = `${rail}${i + 1}`;
      net.push(id);
      terminals.push({ id, label: id, x, z: rowZ(1 + i + Math.floor(i / 5) + 0.5), y: BREADBOARD_TOP, role: 'hole' });
    }
    internalNets.push(net);
  }
  return { terminals, internalNets };
}

const leg = (id: string, label: string, x: number, detail: string, z = 0): TerminalDef => ({
  id, label, x, z, y: 0, role: 'passive', detail,
});
const screw = (id: string, x: number, z: number, y: number, role: PinRole, detail: string): TerminalDef => ({
  id, label: id, x, z, y, role, detail,
});

const mainsLead = (id: string, label: string, x: number, z: number, role: PinRole, detail: string): TerminalDef => ({
  id, label, x, z, y: 4, role, detail, status: 'source',
  warning: 'Tensão de rede, 127 ou 220 V. Ligue só com o plugue fora da tomada.',
});

const relayPin = (id: string, label: string, x: number, role: PinRole, detail: string): TerminalDef => ({
  id, label, x, z: 22.5, y: 8, role, detail, status: 'seen',
});
const relayScrew = (id: string, x: number, detail: string): TerminalDef => ({
  ...screw(id, x, -21, 11, 'passive', `${detail}. Ordem não conferida: o rótulo não aparece na foto`),
  status: 'source',
});

const buttonLeg = (id: string, x: number, z: number, side: 1 | 2): TerminalDef => leg(id, `perna ${id}`, x, `Contato ${side}. Apertar junta o contato 1 com o 2`, z);

const DEFINITIONS: PartDef[] = [
  {
    kind: 'nodemcu-v3',
    name: 'ESP8266 NodeMCU V3 (LoLin)',
    short: 'ESP8266',
    size: { w: 31, d: 58, h: 14 },
    terminals: nodemcuTerminals,
    internalNets: [idsWithRole('gnd'), idsWithRole('3v3')],
    mountable: false,
    confidence:
      'Modelo inferido pelos rótulos A0, G, 3V e VU e pela largura. Falta conferir cada pino contra a placa real.',
    sources: NODEMCU_SOURCES,
  },
  {
    kind: 'breadboard-400',
    name: 'Protoboard de 30 linhas',
    short: 'Protoboard',
    size: { w: 55, d: 82, h: BREADBOARD_TOP },
    ...breadboard(),
    mountable: false,
  },
  {
    kind: 'potentiometer',
    name: 'Potenciômetro',
    short: 'Potenciômetro',
    size: { w: 17, d: 17, h: 24 },
    terminals: [
      leg('1', 'ponta 1', -5.08, 'Uma ponta da trilha'),
      leg('W', 'meio', 0, 'Cursor: a tensão que muda quando gira'),
      leg('2', 'ponta 2', 5.08, 'A outra ponta da trilha'),
    ],
    internalNets: [],
    mountable: true,
    defaults: { value: 'B1K' },
  },
  {
    kind: 'resistor',
    name: 'Resistor',
    short: 'Resistor',
    size: { w: 10.16, d: 2.5, h: 4 },
    terminals: [leg('1', '1', -5.08, 'Uma perna'), leg('2', '2', 5.08, 'Outra perna')],
    internalNets: [],
    mountable: true,
    defaults: { ohms: 220 },
  },
  {
    kind: 'led',
    name: 'LED',
    short: 'LED',
    size: { w: 5, d: 5, h: 15 },
    terminals: [
      leg('A', 'anodo (+)', -1.27, 'Perna longa, lado positivo'),
      leg('K', 'catodo (-)', 1.27, 'Perna curta, lado do GND'),
    ],
    internalNets: [],
    mountable: true,
    defaults: { color: 'red' },
  },
  {
    kind: 'ldr',
    name: 'Sensor de luz (LDR)',
    short: 'LDR',
    size: { w: 5, d: 4.3, h: 12 },
    terminals: [leg('1', '1', -1.27, 'Uma perna'), leg('2', '2', 1.27, 'Outra perna')],
    internalNets: [],
    mountable: true,
  },
  {
    kind: 'dc-motor',
    name: 'Motor DC (provável RS-385SH)',
    short: 'Motor DC',
    size: { w: 28, d: 70, h: 28 },
    terminals: [
      screw('M+', -7.5, 21, 21, 'passive', 'Um fio do motor. Trocar os dois inverte o giro'),
      screw('M-', 7.5, 21, 21, 'passive', 'O outro fio do motor'),
    ],
    internalNets: [],
    mountable: false,
    confidence: 'Modelo provável, lido na foto da caixa.',
  },
  {
    kind: 'relay-2ch',
    name: 'Módulo relé de 2 canais',
    short: 'Relé 2 canais',
    size: { w: 39, d: 50, h: 19 },
    // Ids without a suffix are the ones benches saved before the 3-pin header already use.
    terminals: [
      relayPin('JD-VCC', 'JD-VCC', -8.89, 'passive', 'Alimentação das bobinas, 5 V. Grupo de 3 pinos'),
      relayPin('VCC_2', 'VCC', -6.35, 'passive', 'VCC do grupo de 3, o mesmo do grupo de 4'),
      relayPin('GND_2', 'GND', -3.81, 'gnd', 'Terra, grupo de 3 pinos'),
      relayPin('GND', 'GND', 1.27, 'gnd', 'Terra, grupo de 4 pinos'),
      relayPin('IN1', 'IN1', 3.81, 'passive', 'Aciona o relé 1 em nível baixo (LOW)'),
      relayPin('IN2', 'IN2', 6.35, 'passive', 'Aciona o relé 2 em nível baixo (LOW)'),
      relayPin('VCC', 'VCC', 8.89, 'passive', 'Alimentação dos optoacopladores, grupo de 4 pinos. Na ESP8266 vai no 3V'),
      relayScrew('NO1', -15, 'Relé 1: fecha quando aciona'),
      relayScrew('COM1', -10, 'Relé 1: comum'),
      relayScrew('NC1', -5, 'Relé 1: aberto quando aciona'),
      relayScrew('NO2', 5, 'Relé 2: fecha quando aciona'),
      relayScrew('COM2', 10, 'Relé 2: comum'),
      relayScrew('NC2', 15, 'Relé 2: aberto quando aciona'),
    ],
    // Usual wiring of this module: both headers share VCC and GND. JD-VCC only meets VCC through a jumper.
    internalNets: [['GND', 'GND_2'], ['VCC', 'VCC_2']],
    mountable: false,
    confidence:
      'Pinos lidos numa foto. A ordem dos parafusos (COM, NA, NF) não foi conferida, e a ligação interna entre os dois VCC e os dois GND é a usual deste módulo.',
  },
  {
    kind: 'mains-plug',
    name: 'Tomada (plugue com cabo)',
    short: 'Tomada',
    size: { w: 28, d: 66, h: 20 },
    terminals: [
      mainsLead('L', 'Fase', -5, 30, 'line', 'Ponta do cabo ligada na fase da rede'),
      mainsLead('N', 'Neutro', 5, 30, 'neutral', 'Ponta do cabo ligada no neutro da rede'),
    ],
    internalNets: [],
    mountable: false,
    confidence: 'Desenho genérico. Qual ponta do cabo é a fase não foi conferido.',
  },
  {
    kind: 'ac-fan-motor',
    name: 'Motor de ventilador AC, 3 velocidades',
    short: 'Ventilador AC',
    size: { w: 70, d: 82, h: 66 },
    terminals: [
      mainsLead('N', 'Neutro', -18, 38, 'passive', 'Comum dos enrolamentos. Cor do fio não conferida'),
      mainsLead('A', 'Velocidade A', -6, 38, 'passive', 'Uma das três velocidades. Cor do fio não conferida'),
      mainsLead('B', 'Velocidade B', 6, 38, 'passive', 'Uma das três velocidades. Cor do fio não conferida'),
      mainsLead('C', 'Velocidade C', 18, 38, 'passive', 'Uma das três velocidades. Cor do fio não conferida'),
    ],
    internalNets: [],
    mountable: false,
    confidence: 'Motor genérico. A cor real dos fios e qual é cada velocidade não foram conferidas.',
  },
  {
    kind: 'slide-switch',
    name: 'Chave deslizante de 3 pinos',
    short: 'Chave',
    size: { w: 9, d: 4.5, h: 9 },
    terminals: [
      leg('1', 'lado 1', -2.54, 'Junta com o meio quando a chave está deste lado'),
      leg('C', 'meio', 0, 'Comum: junta com o lado para onde a chave está'),
      leg('2', 'lado 2', 2.54, 'Junta com o meio quando a chave está deste lado'),
    ],
    internalNets: [],
    mountable: true,
    confidence: 'Fica travada onde você deixa, ligada ou desligada. A bancada não simula a posição.',
  },
  {
    kind: 'push-button',
    name: 'Botão de toque de 4 pernas',
    short: 'Botão',
    size: { w: 8.4, d: 6.6, h: 7 },
    // 7.62 mm apart, so the legs straddle the centre gap of a breadboard.
    terminals: [buttonLeg('1a', -3.81, -2.54, 1), buttonLeg('1b', 3.81, -2.54, 1), buttonLeg('2a', -3.81, 2.54, 2), buttonLeg('2b', 3.81, 2.54, 2)],
    internalNets: [['1a', '1b'], ['2a', '2b']],
    mountable: true,
    confidence: 'Só conta enquanto está apertado. Quais pernas já são juntas por dentro não foi conferido: usando duas em diagonal, dá certo de qualquer jeito.',
  },
  {
    kind: 'fuse',
    name: 'Porta-fusível em linha',
    short: 'Fusível',
    size: { w: 40, d: 12, h: 11 },
    terminals: [
      mainsLead('1', 'entrada', 19, 0, 'passive', 'Ponta que vem da fase'),
      mainsLead('2', 'saída', -19, 0, 'passive', 'Fase já protegida pelo fusível'),
    ],
    internalNets: [],
    mountable: false,
    planned: true,
    confidence: 'Desenho genérico. O valor do fusível não foi escolhido.',
  },
  {
    kind: 'usb-charger',
    name: 'Carregador de celular (saída USB 5 V)',
    short: 'Carregador',
    size: { w: 30, d: 36, h: 18 },
    terminals: [
      mainsLead('L', 'Fase', -6, -21, 'passive', 'Entrada de rede do carregador'),
      mainsLead('N', 'Neutro', 6, -21, 'passive', 'Outra entrada de rede do carregador'),
      { id: 'USB', label: 'USB 5 V', x: 0, z: 20, y: 9, role: '5v', detail: 'Saída USB de 5 V', status: 'source' },
    ],
    internalNets: [],
    mountable: false,
    planned: true,
    confidence: 'Desenho genérico de um carregador de celular.',
  },
  {
    kind: 'pc-psu',
    name: 'Fonte de PC',
    short: 'Fonte de PC',
    size: { w: 46, d: 30, h: 22 },
    terminals: [
      screw('12V', -12, 13, 13, '12v', 'Fio amarelo, 12 V'),
      screw('GND', 0, 13, 13, 'gnd', 'Fio preto, terra'),
      screw('5V', 12, 13, 13, '5v', 'Fio vermelho, 5 V'),
    ],
    internalNets: [],
    mountable: false,
    confidence: 'Desenho simplificado, só com as três saídas que interessam aqui.',
  },
];

export const CATALOG: Record<string, PartDef> = Object.fromEntries(DEFINITIONS.map((def) => [def.kind, def]));

export const PART_KINDS = Object.keys(CATALOG) as [string, ...string[]];

/** Prefix used to name new parts: board1, bb1, pot1... */
export const ID_PREFIX: Record<string, string> = {
  'nodemcu-v3': 'board',
  'breadboard-400': 'bb',
  potentiometer: 'pot',
  resistor: 'r',
  led: 'led',
  ldr: 'ldr',
  'dc-motor': 'motor',
  'relay-2ch': 'relay',
  'pc-psu': 'psu',
  'mains-plug': 'plug',
  'ac-fan-motor': 'fan',
  'slide-switch': 'sw',
  'push-button': 'btn',
  fuse: 'fuse',
  'usb-charger': 'charger',
};
