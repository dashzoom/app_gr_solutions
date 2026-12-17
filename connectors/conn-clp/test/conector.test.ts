import { BarramentoMemoria } from '@envase/conector';
import { da300Zerado, mensagens, uuidv7, type Mensagem } from '@envase/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ClpS7 } from '../src/clp.js';
import { ConectorClp, type ConfigClp } from '../src/conector.js';
import { ClienteS7 } from '../src/s7/cliente.js';
import { ClpSimulado } from '../src/simulador.js';

const estacao = { unidade: 'u1', estacao: 'acido' };
const CENTRAL = 2;
const TOPICO_CMD = 'u/u1/e/acido/clp/cmd/envase';
const TOPICO_DA300 = 'u/u1/e/acido/balanca/estado';
const TOPICO_ENVASE = 'u/u1/e/acido/balanca/envase';
const TOPICO_CONFIG = 'u/u1/e/acido/clp/config';

let limpar: (() => Promise<void>) | null = null;
afterEach(async () => {
  await limpar?.();
  limpar = null;
});

async function montar(o: { central?: number | null } = {}) {
  let agora = 1_000_000;
  const relogio = () => agora;
  const sim = new ClpSimulado({ agora: relogio, watchdogMs: 1000 });
  // Sem iniciar(): a varredura do CLP é chamada à mão, entre os ciclos.
  const porta = await sim.servidor.escutar();
  const clientes: ClienteS7[] = [];
  const configs: ConfigClp[] = [];
  const mqtt = new BarramentoMemoria();
  // O endereço do cadastro não importa aqui: todo CLP é o simulado.
  const fabrica = (c: ConfigClp) => {
    const cliente = new ClienteS7({ host: '127.0.0.1', porta, timeoutMs: 100 });
    clientes.push(cliente);
    configs.push(c);
    return new ClpS7(cliente, c.db);
  };
  const conector = new ConectorClp(fabrica, mqtt, {
    estacao,
    versao: '0.1.0',
    lifebitTimeoutMs: 1000,
    comandoValidadeMs: 3000,
    heartbeatMs: 1000,
    agora: relogio,
  });
  await conector.iniciar();
  await conector.parar(); // os ciclos são chamados à mão
  limpar = async () => {
    for (const c of clientes) await c.fechar();
    await sim.servidor.fechar();
  };
  /** O core publicando o CLP e a Central do cadastro (null: estação sem CLP). */
  const configurar = (central: number | null) =>
    mqtt.entregar(TOPICO_CONFIG, {
      ts: agora,
      msg_id: uuidv7(),
      clp: central === null ? null : { endereco: '192.168.10.1', db: 3, central },
    });
  const central = o.central === undefined ? CENTRAL : o.central;
  if (central !== null) configurar(central);
  /** Um ciclo do conector seguido de uma varredura do CLP, ms depois do anterior. */
  const passo = async (ms = 100) => {
    agora += ms;
    await conector.ciclo();
    sim.varrer();
  };
  const comandar = (sistema: Partial<Mensagem<'clpCmdEnvase'>['sistema']> = {}) =>
    mqtt.entregar(TOPICO_CMD, {
      ts: agora,
      msg_id: uuidv7(),
      sistema: {
        validacao_operador: true,
        validacao_produto: true,
        validacao_embalagem: true,
        reserva01: false,
        reserva02: false,
        reserva03: false,
        comando: true,
        valvula_ativa: 7,
        ...sistema,
      },
    });
  const { valor_envasado: _, ...estadoZerado } = da300Zerado();
  /** O conn-envase publicando o estado do DA-300. */
  const da300 = (valores: Partial<typeof estadoZerado> = {}) =>
    mqtt.entregar(TOPICO_DA300, {
      ts: agora,
      msg_id: uuidv7(),
      valores: { ...estadoZerado, setpoint: 5, valor_frasco: 0.05, peso_balanca: 1.25, ...valores },
    });
  const envase = (peso: number) =>
    mqtt.entregar(TOPICO_ENVASE, {
      ts: agora,
      msg_id: uuidv7(),
      peso_envasado: peso,
      tempo_envase: 12.5,
      peso_alto: false,
      peso_baixo: false,
    });
  const statusAtual = () => mqtt.em('/clp/status').at(-1)?.payload as Mensagem<'status'>;
  const ecos = () => mqtt.em('/clp/estado').map((p) => p.payload as Mensagem<'clpEstado'>);
  return {
    sim,
    mqtt,
    conector,
    passo,
    comandar,
    configurar,
    configs,
    da300,
    envase,
    statusAtual,
    ecos,
  };
}

describe('ConectorClp contra o CLP simulado', () => {
  it('grava a Central com LifeBit, o CLP zera, e o status fica ok', async () => {
    const m = await montar();
    await m.passo();
    expect(m.sim.lifebitVivo(CENTRAL)).toBe(true);
    expect(m.sim.central(CENTRAL).sistema.lifebit).toBe(false); // zerado pela varredura
    await m.passo();
    expect(m.statusAtual()).toMatchObject({ estado: 'online', equipamento: 'ok' });
    const eco = m.ecos().at(-1)!;
    expect(mensagens.clpEstado.parse(eco)).toMatchObject({ conectado: true, central: CENTRAL });
    // não escreve em outra Central
    expect(m.sim.central(CENTRAL + 1).sistema.lifebit).toBe(false);
    expect(m.sim.lifebitVivo(CENTRAL + 1)).toBe(false);
  });

  it('sem comando do core, grava a Central segura: válvula fechada', async () => {
    const m = await montar();
    await m.passo();
    await m.passo();
    const s = m.sim.central(CENTRAL).sistema;
    expect(s.comando).toBe(false);
    expect(s.valvula_ativa).toBe(0);
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(0);
  });

  it('aplica o comando do core e o CLP libera a ValvulaAtiva', async () => {
    const m = await montar();
    expect(m.comandar()).toBe(true);
    await m.passo();
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    await m.passo();
    expect(m.ecos().at(-1)!.sistema).toMatchObject({ comando: true, valvula_ativa: 7 });
  });

  it('repassa os valores do DA-300 ao CLP a cada ciclo, mesmo sem o core', async () => {
    const m = await montar();
    m.da300({ peso_balanca: 1.25, contador_envase: 7, alarme: 2 });
    await m.passo();
    let c = m.sim.central(CENTRAL);
    expect(c.balanca).toMatchObject({ setpoint: 5, valor_frasco: 0.05, peso_balanca: 1.25 });
    expect(c.balanca).toMatchObject({ contador_envase: 7, alarme: 2, valor_envasado: 0 });
    expect(c.sistema.comando).toBe(false); // sem core: válvula fechada, balança indo
    m.da300({ peso_balanca: 2.5 });
    await m.passo();
    expect(m.sim.central(CENTRAL).balanca.peso_balanca).toBe(2.5);
    m.envase(4.98);
    m.da300({ peso_balanca: 0.02 });
    await m.passo();
    c = m.sim.central(CENTRAL);
    expect(c.balanca).toMatchObject({ valor_envasado: 4.98, peso_balanca: 0.02 });
    m.da300({ peso_balanca: 0.5 }); // o valor envasado fica até o próximo envase
    await m.passo();
    expect(m.sim.central(CENTRAL).balanca.valor_envasado).toBe(4.98);
    await m.passo();
    expect(m.ecos().at(-1)!.balanca.peso_balanca).toBe(0.5);
  });

  it('balança do comando do core é ignorada: vale o que o conn-envase leu', async () => {
    const m = await montar();
    m.da300({ peso_balanca: 1.25 });
    m.mqtt.entregar(TOPICO_CMD, {
      ts: 1,
      msg_id: uuidv7(),
      sistema: {
        validacao_operador: true,
        validacao_produto: true,
        validacao_embalagem: true,
        reserva01: false,
        reserva02: false,
        reserva03: false,
        comando: true,
        valvula_ativa: 7,
      },
      balanca: { ...da300Zerado(), peso_balanca: 9 }, // core antigo
    });
    await m.passo();
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    expect(m.sim.central(CENTRAL).balanca.peso_balanca).toBe(1.25);
  });

  it('sem estado do DA-300 dentro da validade, a balança vai zerada', async () => {
    const m = await montar();
    m.comandar();
    m.da300({ peso_balanca: 1.25 });
    await m.passo();
    m.comandar();
    await m.passo(2900); // 3000 ms depois do estado: ainda vale
    expect(m.sim.central(CENTRAL).balanca.peso_balanca).toBe(1.25);
    m.comandar();
    await m.passo(200);
    const c = m.sim.central(CENTRAL);
    expect(c.balanca).toEqual(da300Zerado());
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7); // o comando do core segue valendo
    m.da300({ peso_balanca: 3 }); // o conn-envase voltou
    await m.passo();
    expect(m.sim.central(CENTRAL).balanca.peso_balanca).toBe(3);
  });

  it('sem o CLP no cadastro, não grava em nenhuma Central', async () => {
    const m = await montar({ central: null });
    m.comandar();
    m.da300();
    await m.passo();
    for (let n = 1; n <= 16; n++) expect(m.sim.lifebitVivo(n)).toBe(false);
    expect(m.statusAtual()).toBeUndefined(); // ainda pode chegar a configuração retida
    await m.passo(3000);
    expect(m.statusAtual()).toMatchObject({ equipamento: 'sem_resposta' });
    expect(m.statusAtual()!.erro).toContain('cadastro');
    expect(m.configs).toHaveLength(0);
    m.configurar(CENTRAL); // a estação ganhou CLP e Central no cadastro
    m.comandar(); // o core repete o comando
    await m.passo();
    await m.passo();
    expect(m.sim.lifebitVivo(CENTRAL)).toBe(true);
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    expect(m.statusAtual()).toMatchObject({ equipamento: 'ok' });
  });

  it('segue o cadastro: troca de Central deixa a antiga segura e passa à nova', async () => {
    const m = await montar();
    m.comandar();
    m.da300({ peso_balanca: 1.5 });
    await m.passo();
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    m.configurar(5);
    m.comandar();
    await m.passo();
    // a antiga zerada (válvula fechada, sem LifeBit novo); a nova com comando e balança
    expect(m.sim.central(CENTRAL).sistema).toMatchObject({ comando: false, valvula_ativa: 0 });
    expect(m.sim.central(CENTRAL).balanca).toEqual(da300Zerado());
    expect(m.sim.valvulaAberta(5)).toBe(7);
    expect(m.sim.central(5).balanca.peso_balanca).toBe(1.5);
    await m.passo();
    expect(m.ecos().at(-1)!.central).toBe(5);
    expect(m.conector.configAtual).toMatchObject({ central: 5, db: 3 });
    expect(m.configs.map((c) => c.central)).toEqual([CENTRAL, 5]);
    m.configurar(5); // a mesma configuração de novo (repetição retida): nada muda
    await m.passo();
    expect(m.configs).toHaveLength(2);
  });

  it('cadastro sem CLP: zera a Central e para de gravar', async () => {
    const m = await montar();
    m.comandar();
    await m.passo();
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    m.configurar(null);
    m.comandar();
    await m.passo();
    expect(m.sim.central(CENTRAL).sistema).toMatchObject({ comando: false, valvula_ativa: 0 });
    expect(m.statusAtual()).toMatchObject({ equipamento: 'sem_resposta' });
    await m.passo(1500);
    expect(m.sim.lifebitVivo(CENTRAL)).toBe(false); // ninguém mais grava ali
  });

  it('volta à Central segura se o core para de mandar comando', async () => {
    const m = await montar();
    m.comandar();
    await m.passo();
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    await m.passo(2900); // 3000 ms depois do comando: ainda vale
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
    await m.passo(200);
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(0);
    expect(m.sim.central(CENTRAL).sistema.validacao_operador).toBe(false);
    m.comandar(); // o core voltou
    await m.passo();
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(7);
  });

  it('CLP em STOP: sem_resposta e válvula fechada; em RUN de novo: ok', async () => {
    const m = await montar();
    m.comandar();
    await m.passo();
    await m.passo();
    m.sim.emRun = false;
    for (let i = 0; i < 10; i++) await m.passo(100);
    expect(m.statusAtual()).toMatchObject({ equipamento: 'ok' }); // 1000 ms: ainda no limite
    await m.passo(150);
    expect(m.statusAtual()).toMatchObject({ equipamento: 'sem_resposta' });
    expect(m.statusAtual().erro).toMatch(/LifeBit/);
    expect(m.ecos().at(-1)!.conectado).toBe(false);
    expect(m.sim.valvulaAberta(CENTRAL)).toBe(0);
    m.sim.emRun = true;
    m.comandar();
    await m.passo(); // grava, CLP zera
    await m.passo(); // vê o zero
    expect(m.statusAtual()).toMatchObject({ equipamento: 'ok' });
  });

  it('sem comunicação: sem_resposta depois de 3 falhas, e ok quando volta', async () => {
    const m = await montar();
    await m.passo();
    await m.passo();
    m.sim.servidor.mudo = true;
    await m.passo();
    await m.passo();
    expect(m.statusAtual()).toMatchObject({ equipamento: 'ok' });
    await m.passo();
    expect(m.statusAtual()).toMatchObject({ equipamento: 'sem_resposta' });
    expect(m.statusAtual().erro).toMatch(/não respondeu/);
    m.sim.servidor.mudo = false;
    await m.passo();
    await m.passo();
    expect(m.statusAtual()).toMatchObject({ equipamento: 'ok' });
  });

  it('publica o eco ao mudar e no heartbeat, não a cada troca do LifeBit', async () => {
    const m = await montar();
    await m.passo();
    await m.passo();
    const antes = m.ecos().length;
    for (let i = 0; i < 5; i++) await m.passo(100);
    expect(m.ecos().length).toBe(antes);
    await m.passo(600); // passou 1 s desde a última publicação
    expect(m.ecos().length).toBe(antes + 1);
    m.comandar({ valvula_ativa: 3 });
    await m.passo(); // grava
    await m.passo(); // lê o eco novo
    expect(m.ecos().at(-1)!.sistema.valvula_ativa).toBe(3);
  });

  it('ignora comando e estado do DA-300 inválidos', async () => {
    const m = await montar();
    m.mqtt.entregar(TOPICO_CMD, { ts: 1, msg_id: uuidv7(), sistema: { comando: true } });
    m.mqtt.entregar(TOPICO_CMD, Buffer.from('não é json'));
    m.mqtt.entregar(TOPICO_DA300, { ts: 1, msg_id: uuidv7(), valores: { peso_balanca: 9 } });
    m.mqtt.entregar(TOPICO_ENVASE, Buffer.from('não é json'));
    await m.passo();
    await m.passo();
    expect(m.sim.central(CENTRAL).sistema.comando).toBe(false);
    expect(m.sim.central(CENTRAL).balanca).toEqual(da300Zerado());
  });
});
