// Administrador inicial da unidade (ver admin.ts, chamado pelo deploy).
import { hashSenha } from '@envase/shared';
import type { GestaoPg } from './banco.js';

/** Senha inicial do admin criado na instalação: quem entra com ela só pode trocá-la. */
export const SENHA_INICIAL = 'admin';
const PAPEL_ADMIN = 'Administrador da unidade';

/**
 * Se nenhum usuário ativo com login e senha pode gerenciar usuários, cria (ou reativa) o
 * login "admin" com a senha inicial e o papel Administrador da unidade. Devolve true se mexeu.
 */
export async function garantirAdmin(dados: GestaoPg): Promise<boolean> {
  if ((await dados.quantosCom('usuario.gerenciar')) > 0) return false;
  const papel = (await dados.papeis()).find((p) => p.nome === PAPEL_ADMIN);
  if (!papel) throw new Error(`papel "${PAPEL_ADMIN}" não existe (migrations?)`);
  const existente = await dados.usuarioPorLogin('admin');
  const { id } = existente
    ? await dados.salvarUsuario(existente.id, {
        codigo: existente.codigo,
        nome: existente.nome,
        login: 'admin',
        ativo: true,
      })
    : await dados.salvarUsuario(null, {
        codigo: 'ADMIN',
        nome: 'Administrador',
        login: 'admin',
        ativo: true,
      });
  await dados.definirSenha(id, await hashSenha(SENHA_INICIAL));
  if (
    !(await dados.atribuicoes(id)).some(
      (a) => a.papel === PAPEL_ADMIN && a.escopo_tipo === 'unidade',
    )
  ) {
    await dados.atribuir(id, papel.id, null);
  }
  await dados.auditar(null, 'gestao.admin_inicial', 'usuario', id);
  return true;
}
