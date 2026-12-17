// CSV para o Excel em português (; como separador, vírgula decimal e BOM) e a leitura do que
// volta dele: aceita ; ou , (o que aparecer no cabeçalho), aspas e quebras de linha nas aspas.

/** Gera o CSV. */
export function csv(cabecalho: string[], linhas: unknown[][]): string {
  const campo = (v: unknown) => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date)
      return v.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
    const t = typeof v === 'number' ? String(v).replace('.', ',') : String(v);
    return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return '\ufeff' + [cabecalho, ...linhas].map((l) => l.map(campo).join(';')).join('\r\n') + '\r\n';
}

/** Lê o CSV: uma linha = um objeto pelas colunas do cabeçalho (em minúsculas, sem espaços). */
export function lerCsv(texto: string): Record<string, string>[] {
  const t = texto.replace(/^\ufeff/, '');
  const primeira = t.split(/\r?\n/, 1)[0] ?? '';
  const sep =
    (primeira.match(/;/g)?.length ?? 0) >= (primeira.match(/,/g)?.length ?? 0) ? ';' : ',';
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = '';
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (aspas) {
      if (ch === '"' && t[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (ch === '"') aspas = false;
      else campo += ch;
    } else if (ch === '"') aspas = true;
    else if (ch === sep) {
      linha.push(campo);
      campo = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = '';
    } else campo += ch;
  }
  if (campo || linha.length) {
    linha.push(campo);
    linhas.push(linha);
  }
  const [cab, ...resto] = linhas.filter((l) => l.some((c) => c.trim()));
  if (!cab) return [];
  const chaves = cab.map((c) => c.trim().toLowerCase().replace(/\s+/g, '_'));
  return resto.map((l) => Object.fromEntries(chaves.map((k, i) => [k, (l[i] ?? '').trim()])));
}

/** Número do CSV: "1.234,5" (Excel em português), "1234.5" ou "1234,5". */
export function numeroCsv(v: string): number | null {
  const s = v.trim();
  if (!s) return null;
  const normal = /,\d*$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s;
  const n = Number(normal);
  return Number.isFinite(n) ? n : null;
}

const DATA =
  /^(?:(\d{1,2})\/(\d{1,2})\/(\d{4})|(\d{4})-(\d{2})-(\d{2}))(?:[ T,]+(\d{1,2}):(\d{2})(?::\d{2})?)?$/;

/** Data do CSV (dd/mm/aaaa ou aaaa-mm-dd, com hora opcional) no fuso do servidor; inválida = undefined. */
export function dataCsv(v: string): Date | null | undefined {
  const s = v.trim();
  if (!s) return null;
  const m = DATA.exec(s);
  if (!m) return undefined;
  const [dia, mes, ano] = m[3] ? [m[1], m[2], m[3]] : [m[6], m[5], m[4]];
  const d = new Date(
    Number(ano),
    Number(mes) - 1,
    Number(dia),
    Number(m[7] ?? 0),
    Number(m[8] ?? 0),
  );
  const ok =
    d.getDate() === Number(dia) &&
    d.getMonth() === Number(mes) - 1 &&
    d.getHours() === Number(m[7] ?? 0);
  return ok ? d : undefined;
}
