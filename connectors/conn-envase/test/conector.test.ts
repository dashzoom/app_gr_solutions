import { BarramentoMemoria } from '@envase/conector';
import { mensagens, uuidv7 } from '@envase/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConectorEnvase } from '../src/conector.js';
import { Da300 } from '../src/da300.js';
import { MestreRtu } from '../src/mestre.js';
import { Da300Simulado } from '../src/simulador.js';
import { parDeLinhas } from './par.js';

const estacao = { unidade: 'u1', estacao: 'acido' };

function montar() {
  const [a, b] = parDeLinhas();
  const sim = new Da300Simulado(b);
  const mestre = new MestreRtu(a, { timeoutMs: 100, intervaloMs: 1 });
  const da300 = new Da300(mestre, 1);
  const mqtt = new BarramentoMemoria();
  let agora = 1_000_000;
  const conector = new ConectorEnvase(da300, mqtt, {
    estacao,
    versao: '0.1.0',
    heartbeatMs: 1000,
    agora: () => agora,
  });
  return { sim, da300, mqtt, conector, avancar: (ms: number) => (agora += ms) };
}

describe('Da300 contra o simulador', () => {
  it('lê o estado sem tocar no registro 22', async () => {
    const { sim, da300 } = montar();
    sim.valores.peso_balanca = -9.625;
    sim.valores.setpoint = 5;
    sim.envasar(1.002);
    const e = await da300.lerEstado();
    expect(e.peso_balanca).toBe(-9.625);
    expect(e.setpoint).toBe(5);
    expect(e.fim_envase_apos_leitura).toBe(true);
    expect('valor_envasado' in e).toBe(false);
    expect(sim.valores.fim_envase_apos_leitura).toBe(true);
  });

  it('grava setpoint e frasco um float por vez e confere', async () => {
    const { sim, da300 } = montar();
    await da300.gravarSetpoint(5.5, 0.085);
    expect(sim.valores.setpoint).toBe(Math.fround(5.5));
    expect(sim.valores.valor_frasco).toBe(Math.fround(0.085));
    const gravacoes = sim.pedidos.filter((p) => p[1] === 0x10);
    expect(gravacoes.map((p) => p.readUInt16BE(4))).toEqual([2, 2]);
  });

  it('timeout quando o DA-300 não responde', async () => {
    const { sim, da300 } = montar();
    sim.mudo = true;
    await expect(da300.lerEstado()).rejects.toThrow(/timeout/);
  });
});

describe('ConectorEnvase', () => {
  let m: ReturnType<typeof montar>;
  beforeEach(() => {
    m = montar();
  });

  it('publica o status ok e o estado no primeiro ciclo', async () => {
    await m.conector.ciclo();
    const [status] = m.mqtt.em('/balanca/status');
    expect(status).toMatchObject({
      qos: 1,
      retain: true,
      payload: { estado: 'online', equipamento: 'ok' },
    });
    const [estado] = m.mqtt.em('/balanca/estado');
    expect(estado?.topico).toBe('u/u1/e/acido/balanca/estado');
    expect(mensagens.balancaEstado.safeParse(estado?.payload).success).toBe(true);
  });

  it('não repete estado igual antes do heartbeat, e repete depois', async () => {
    await m.conector.ciclo();
    await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/estado')).toHaveLength(1);
    m.avancar(1000);
    await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/estado')).toHaveLength(2);
  });

  it('publica cada envase uma vez só, com QoS 1', async () => {
    m.sim.envasar(1.002, 7.25, 'alto');
    await m.conector.ciclo();
    await m.conector.ciclo();
    const envases = m.mqtt.em('/balanca/envase');
    expect(envases).toHaveLength(1);
    expect(envases[0]).toMatchObject({
      qos: 1,
      payload: { peso_envasado: 1.002, tempo_envase: 7.25, peso_alto: true, peso_baixo: false },
    });
    expect(m.sim.valores.fim_envase_apos_leitura).toBe(false);
    m.sim.envasar(0.998);
    await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/envase')).toHaveLength(2);
  });

  it('o DA-300 levanta o flag de novo com o mesmo envase: publica uma vez só', async () => {
    m.sim.envasar(4.929, 18.822, 'baixo');
    await m.conector.ciclo();
    // Visto na bancada: 0,3 a 0,6 s depois, o flag volta com o mesmo peso e tempo.
    m.avancar(450);
    m.sim.valores.fim_envase_apos_leitura = true;
    await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/envase')).toHaveLength(1);
    expect(m.sim.valores.fim_envase_apos_leitura).toBe(false);
    // Um envase novo com peso e tempo iguais, bem depois, conta.
    m.avancar(5000);
    m.sim.envasar(4.929, 18.822, 'baixo');
    await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/envase')).toHaveLength(2);
  });

  it('marca sem_resposta depois de 3 falhas e ok quando volta', async () => {
    await m.conector.ciclo();
    m.sim.mudo = true;
    for (let i = 0; i < 3; i++) await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/status').at(-1)?.payload).toMatchObject({
      equipamento: 'sem_resposta',
      erro: expect.stringMatching(/timeout/),
    });
    m.sim.mudo = false;
    await m.conector.ciclo();
    expect(m.mqtt.em('/balanca/status').at(-1)?.payload).toMatchObject({ equipamento: 'ok' });
    expect(m.mqtt.em('/balanca/status')).toHaveLength(3);
  });

  it('aplica o setpoint recebido e publica o novo estado no ciclo seguinte', async () => {
    await m.conector.iniciar();
    await m.conector.parar();
    await m.conector.ciclo();
    const fn = m.mqtt.assinaturas.get('u/u1/e/acido/balanca/cmd/setpoint')!;
    const cmd = { ts: Date.now(), msg_id: uuidv7(), setpoint: 2.5, valor_frasco: 0.1 };
    fn(Buffer.from(JSON.stringify(cmd)));
    await new Promise((r) => setTimeout(r, 50));
    expect(m.sim.valores.setpoint).toBe(2.5);
    await m.conector.ciclo();
    const ultimo = m.mqtt.em('/balanca/estado').at(-1)?.payload as {
      valores: { setpoint: number; valor_frasco: number };
    };
    expect(ultimo.valores).toMatchObject({ setpoint: 2.5, valor_frasco: 0.1 });
  });

  it('ignora setpoint inválido', async () => {
    await m.conector.iniciar();
    await m.conector.parar();
    const fn = m.mqtt.assinaturas.get('u/u1/e/acido/balanca/cmd/setpoint')!;
    fn(Buffer.from(JSON.stringify({ setpoint: -1 })));
    fn(Buffer.from('lixo'));
    await new Promise((r) => setTimeout(r, 20));
    expect(m.sim.pedidos.filter((p) => p[1] === 0x10)).toHaveLength(0);
  });
});
