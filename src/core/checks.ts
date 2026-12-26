import { FAN_SPEEDS, isRelayScrew, relayStates, takesMains, type RelayState } from './mains.js';
import { buildNets, terminalIndex, type Net } from './nets.js';
import type { Finding, PinRole, PinStatus, Workspace } from './types.js';

const POWER: Partial<Record<PinRole, string>> = { '3v3': '3,3 V', '5v': '5 V', '12v': '12 V' };
const LOGIC: PinRole[] = ['gpio', 'adc', 'control', 'flash'];

export function pinStatusOf(ws: Workspace, ref: string, catalogStatus: PinStatus | undefined): PinStatus | undefined {
  return ws.pinStatus[ref]?.status ?? catalogStatus;
}

/**
 * Static rules over the netlist. They catch the mistakes that burn parts, and they are not a simulation:
 * a clean result means no known mistake was found, not that the circuit is right.
 */
export function checkCircuit(ws: Workspace): Finding[] {
  const index = terminalIndex(ws);
  const { nets, netOf } = buildNets(ws);
  const findings: Finding[] = [];
  const add = (rule: string, severity: Finding['severity'], message: string, terminals: string[]) =>
    findings.push({ rule, severity, message, terminals });

  const meaningful = (net: Net) => net.terminals.filter((ref) => index.get(ref)?.terminal.role !== 'hole');
  const withRole = (net: Net, roles: PinRole[]) => net.terminals.filter((ref) => roles.includes(index.get(ref)!.terminal.role));
  const name = (ref: string) => {
    const hit = index.get(ref)!;
    return `${hit.terminal.label} (${hit.partId})`;
  };

  for (const net of nets) {
    const live = meaningful(net);
    if (live.length < 2) continue;
    const grounds = withRole(net, ['gnd']);
    const supplies = net.terminals.filter((ref) => POWER[index.get(ref)!.terminal.role]);
    const voltages = [...new Set(supplies.map((ref) => index.get(ref)!.terminal.role))];
    const logic = withRole(net, LOGIC);

    if (grounds.length && supplies.length) {
      add('short', 'danger', `Curto: ${name(supplies[0]!)} está ligado direto no ${name(grounds[0]!)}.`, [supplies[0]!, grounds[0]!]);
    }
    if (voltages.length > 1) {
      add('mixed-supplies', 'danger', `${voltages.map((v) => POWER[v]).join(' e ')} estão no mesmo fio.`, supplies);
    }
    const tooHigh = supplies.find((ref) => ['5v', '12v'].includes(index.get(ref)!.terminal.role));
    if (tooHigh && logic.length) {
      add('overvoltage', 'danger', `${POWER[index.get(tooHigh)!.terminal.role]} chegando em ${name(logic[0]!)}. O chip aguenta no máximo 3,6 V.`, [tooHigh, logic[0]!]);
    }

    for (const ref of live) {
      const { terminal, kind } = index.get(ref)!;
      if (kind !== 'nodemcu-v3') continue;
      if (terminal.role === 'flash') {
        add('flash-pin', 'danger', `${name(ref)} é da memória flash. Com algo ligado aqui a placa trava.`, [ref]);
      }
      if (['D3', 'D4', 'D8'].includes(terminal.id)) {
        add('strapping-pin', 'warning', `${name(ref)} decide o boot. ${terminal.warning}`, [ref]);
      }
    }
  }

  for (const part of Object.values(ws.parts)) {
    const net = (id: string) => netOf(`${part.id}.${id}`);
    const has = (id: string, roles: PinRole[]) => withRole(net(id), roles).length > 0;

    if (part.kind === 'led') {
      const drive: PinRole[] = ['3v3', '5v', '12v', 'gpio'];
      if (has('A', drive) && has('K', ['gnd', 'gpio'])) {
        add('led-without-resistor', 'danger', `${part.label} está sem resistor em série. Pode queimar o LED ou o pino.`, [`${part.id}.A`, `${part.id}.K`]);
      }
      if (has('K', ['3v3', '5v', '12v']) && has('A', ['gnd'])) {
        add('led-reversed', 'warning', `${part.label} está invertido. A perna longa vai no positivo.`, [`${part.id}.A`, `${part.id}.K`]);
      }
    }
    if (part.kind === 'dc-motor') {
      for (const id of ['M+', 'M-']) {
        if (has(id, LOGIC)) {
          add('motor-on-pin', 'danger', `${part.label} ligado num pino da placa. O pino dá 12 mA, um motor desses pede muito mais. Passe pelo relé.`, [`${part.id}.${id}`]);
        }
        if (withRole(net(id), ['3v3', '5v']).some((ref) => index.get(ref)!.kind === 'nodemcu-v3')) {
          add('motor-on-board-supply', 'danger', `${part.label} puxando energia da placa. Use a fonte separada.`, [`${part.id}.${id}`]);
        }
      }
    }
    if (part.kind === 'potentiometer') {
      for (const [supply, ground] of [[['3v3', '5v', '12v'], ['gnd']], [['gnd'], ['3v3', '5v', '12v']]] as [PinRole[], PinRole[]][]) {
        if (has('W', supply) && (has('1', ground) || has('2', ground))) {
          add('pot-wiper-short', 'danger', `O meio do ${part.label} está na alimentação. Girado até o fim ele vira um curto. O meio vai no A0.`, [`${part.id}.W`]);
          break;
        }
      }
    }
    if (part.kind === 'relay-2ch') {
      // The coils run from JD-VCC. VCC only feeds the optocouplers, where 3.3 V is right.
      const coil = withRole(net('JD-VCC'), ['3v3', '5v', '12v']).map((ref) => index.get(ref)!.terminal.role);
      if (coil.includes('12v')) {
        add('relay-overvoltage', 'danger', `${part.label} com 12 V no JD-VCC. A bobina é de 5 V.`, [`${part.id}.JD-VCC`]);
      }
      if (coil.includes('3v3')) {
        add('relay-undervoltage', 'warning', `${part.label} com 3,3 V no JD-VCC. A bobina é de 5 V e pode não armar.`, [`${part.id}.JD-VCC`]);
      }
      if (has('VCC', ['12v'])) {
        add('relay-overvoltage', 'danger', `${part.label} com 12 V no VCC. Este módulo é de 5 V.`, [`${part.id}.VCC`]);
      }
      if (net('JD-VCC') === net('VCC') && has('VCC', ['3v3'])) {
        add('relay-jumper', 'danger', `${part.label} com JD-VCC ligado ao VCC, que está no 3V da placa. Isso joga 5 V no 3V. Tire essa ligação.`, [`${part.id}.JD-VCC`, `${part.id}.VCC`]);
      }
      const drivenByPin = ['IN1', 'IN2'].filter((id) => has(id, ['gpio']));
      const ground = withRole(net('GND'), ['gnd']);
      if (drivenByPin.length && !ground.some((ref) => index.get(ref)!.kind === 'nodemcu-v3')) {
        add('no-common-ground', 'warning', `${part.label} é acionado pela placa, mas os GNDs não estão juntos. Sem isso o sinal não tem referência.`, [`${part.id}.GND`]);
      }
    }
  }

  const relays = Object.values(ws.parts).filter((p) => p.kind === 'relay-2ch').length;
  const when = ({ on }: RelayState) => {
    if (!on.length) return '';
    const names = on.map(({ part, channel }) => (relays > 1 ? `${channel} de ${ws.parts[part]!.label}` : `${channel}`));
    return on.length > 1 ? `, com os relés ${names.join(' e ')} ligados` : `, com o relé ${names[0]} ligado`;
  };
  // The same mistake shows up in several relay positions, so it is told once, for the first one.
  const told = new Set<string>();
  const once = (rule: string, severity: Finding['severity'], key: string, message: string, terminals: string[]) => {
    if (told.has(rule + key)) return;
    told.add(rule + key);
    add(rule, severity, message, terminals);
  };
  const states = relayStates(ws);
  for (const state of states) {
    for (const group of state.live) {
      const of = (test: (hit: { kind: string; terminal: { id: string; role: PinRole } }) => boolean) =>
        group.terminals.filter((ref) => test(index.get(ref)!));
      const line = of((h) => h.terminal.role === 'line');
      const neutral = of((h) => h.terminal.role === 'neutral');
      if (group.line && group.neutral) {
        once('mains-short', 'danger', line[0]! + neutral[0]!, `Curto na rede: Fase e Neutro juntos${when(state)}. Não ligue na tomada.`, [line[0]!, neutral[0]!]);
      }
      const low = of((h) => !takesMains(h.kind, h.terminal.id));
      if (low.length) {
        const pin = low.find((ref) => index.get(ref)!.terminal.role !== 'hole') ?? low[0]!;
        const source = of((h) => ['mains-plug', 'ac-fan-motor'].includes(h.kind))[0]!;
        once('mains-on-low-voltage', 'danger', pin, `Tensão da rede chegando em ${name(pin)}${when(state)}. Isso queima a placa e dá choque.`, [pin, source]);
      }
      if (group.neutral) {
        const screws = of((h) => isRelayScrew(h.kind, h.terminal.id));
        if (screws.length) {
          once('neutral-through-relay', 'warning', screws[0]!, `O neutro passa pelo relé em ${name(screws[0]!)}. Ligue o neutro direto e deixe o relé cortar a fase.`, screws);
        }
      }
    }
    for (const fan of Object.values(ws.parts).filter((p) => p.kind === 'ac-fan-motor')) {
      const powered = FAN_SPEEDS.map((id) => `${fan.id}.${id}`).filter((ref) => state.live.some((g) => g.line && g.terminals.includes(ref)));
      if (powered.length > 1) {
        once('fan-two-speeds', 'danger', fan.id, `${powered.map((ref) => index.get(ref)!.terminal.label).join(' e ')} com fase ao mesmo tempo${when(state)}. Isso queima o motor.`, powered);
      }
    }
  }

  const unfused = relayStates(ws, false);
  for (const charger of Object.values(ws.parts).filter((p) => p.kind === 'usb-charger')) {
    // Either input may be the one on the line: a charger has no polarity.
    const inputs = ['L', 'N'].map((id) => `${charger.id}.${id}`);
    const fedBy = ({ live }: RelayState) => inputs.find((ref) => live.some((g) => g.line && g.terminals.includes(ref)));
    const input = states.map(fedBy).find(Boolean);
    if (input && !states.every(fedBy)) {
      add('charger-switched', 'warning', `${charger.label} ligado depois do relé: desligaria junto com o motor. Tire a fase dele de antes do relé.`, [input]);
    }
    const bare = unfused.map(fedBy).find(Boolean);
    if (bare) add('charger-unfused', 'warning', `${charger.label} sem fusível antes. Passe a fase pelo fusível.`, [bare]);
  }

  const wired = new Set(Object.values(ws.wires).flatMap((w) => [w.from, w.to]));
  for (const fan of Object.values(ws.parts).filter((p) => p.kind === 'ac-fan-motor')) {
    if (![...wired].some((ref) => ref.startsWith(`${fan.id}.`))) continue;
    for (const ref of FAN_SPEEDS.map((id) => `${fan.id}.${id}`).filter((r) => !wired.has(r))) {
      add('loose-lead', 'info', `${index.get(ref)!.terminal.label} está sem fio: isole a ponta. Ela pode ter tensão com o motor ligado.`, [ref]);
    }
  }
  const mismatched = [...wired].filter((ref) => ws.pinStatus[ref]?.status === 'mismatch');
  for (const ref of mismatched) {
    add('pin-mismatch', 'danger', `${name(ref)} foi marcado como diferente na sua placa. Não ligue antes de resolver.`, [ref]);
  }
  const unverified = [...wired].filter((ref) => {
    const hit = index.get(ref);
    const status = hit ? pinStatusOf(ws, ref, hit.terminal.status) : undefined;
    return status === 'source' || status === 'seen';
  });
  if (unverified.length) {
    const labels = unverified.map((ref) => index.get(ref)!.terminal.label).join(', ');
    add('unverified-pins', 'info', `Falta conferir na peça real: ${labels}. Confira antes de ligar o fio.`, unverified);
  }

  const order = { danger: 0, warning: 1, info: 2 };
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}
