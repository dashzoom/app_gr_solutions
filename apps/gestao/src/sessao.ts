// Sessão em cookie assinado (HMAC-SHA256): id do usuário e validade. Sem estado no servidor;
// as permissões são lidas do banco a cada pedido, então tirar um papel vale na hora.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'envase_gestao';

/** trocarSenha: entrou com a senha inicial e só pode trocá-la. */
export type DadosSessao = { usuarioId: string; expira: number; trocarSenha: boolean };

export class Sessoes {
  constructor(
    private readonly segredo: string,
    private readonly duracaoMs: number,
    private readonly agora: () => number = Date.now,
  ) {}

  private assinar(corpo: string): string {
    return createHmac('sha256', this.segredo).update(corpo).digest('base64url');
  }

  criar(usuarioId: string, trocarSenha = false): string {
    const dados: DadosSessao = { usuarioId, expira: this.agora() + this.duracaoMs, trocarSenha };
    const corpo = Buffer.from(JSON.stringify(dados)).toString('base64url');
    return `${corpo}.${this.assinar(corpo)}`;
  }

  /** Dados da sessão válida, ou null (assinatura errada, expirada ou malformada). */
  ler(token: string | undefined): DadosSessao | null {
    if (!token) return null;
    const [corpo, assinatura] = token.split('.');
    if (!corpo || !assinatura) return null;
    const esperada = Buffer.from(this.assinar(corpo));
    const recebida = Buffer.from(assinatura);
    if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) return null;
    try {
      const d = JSON.parse(Buffer.from(corpo, 'base64url').toString()) as DadosSessao;
      if (typeof d.usuarioId !== 'string' || typeof d.expira !== 'number') return null;
      return d.expira > this.agora() ? d : null;
    } catch {
      return null;
    }
  }

  /** Renova a validade a cada pedido (sessão expira só sem uso). */
  renovar(d: DadosSessao): string {
    return this.criar(d.usuarioId, d.trocarSenha);
  }

  /**
   * SameSite=Lax: a IHM abre o gerenciamento de outra origem (127.0.0.1:8080) e, com Strict, o
   * navegador não manda o cookie nessa navegação (o usuário via o login até recarregar). Lax só o
   * manda em GET de navegação; os POST de outro site continuam sem sessão.
   */
  cabecalho(token: string, segura: boolean): string {
    const max = Math.floor(this.duracaoMs / 1000);
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${max}${segura ? '; Secure' : ''}`;
  }

  static apagar(): string {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }
}

export function lerCookie(cabecalho: string | undefined, nome: string): string | undefined {
  for (const parte of (cabecalho ?? '').split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return v.join('=');
  }
  return undefined;
}
