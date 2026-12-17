import { CATALOGO_PARAMETROS } from '@envase/shared';
import { describe, expect, it } from 'vitest';
import { PARAMETROS_PADRAO, esquemaParametros } from '../src/motor/parametros.js';

describe('catálogo dos parâmetros (tela de gerenciamento)', () => {
  it('tem as mesmas chaves do esquema do core, com o mesmo padrão', () => {
    expect(CATALOGO_PARAMETROS.map((p) => p.chave).sort()).toEqual(
      Object.keys(esquemaParametros.shape).sort(),
    );
    for (const p of CATALOGO_PARAMETROS) {
      expect(p.padrao, p.chave).toEqual(
        PARAMETROS_PADRAO[p.chave as keyof typeof PARAMETROS_PADRAO],
      );
    }
  });

  it('as opções do catálogo são aceitas pelo core', () => {
    for (const p of CATALOGO_PARAMETROS) {
      if (p.tipo !== 'opcao' && p.tipo !== 'lista') continue;
      for (const o of p.opcoes) {
        const valor = p.tipo === 'opcao' ? o.valor : [o.valor];
        const r =
          esquemaParametros.shape[p.chave as keyof typeof esquemaParametros.shape].parse(valor);
        expect(r, `${p.chave}=${o.valor}`).toEqual(valor);
      }
    }
  });
});
