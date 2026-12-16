'use strict';

// Auth por cookie assinado (HMAC), mesma forma do auth.js do oee_box_dashzoom
// mas corrigindo cada falha encontrada lá: middleware BLOQUEIA de verdade,
// senha nunca em texto puro (scrypt), sem defaults inseguros (config/index.js
// já derruba o boot se AGENT_USER/AGENT_PASSWORD_HASH/AGENT_SECRET faltarem),
// cookie HttpOnly.
const crypto = require('crypto');
const fs = require('fs');
const config = require('../config');

const COOKIE = 'oeebox_agent_session';

function b64(s) {
  return Buffer.from(s).toString('base64url');
}

function sign(payload) {
  const body = b64(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', config.auth.secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verify(token) {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', config.auth.secret).update(body).digest('base64url');
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  } catch {
    return null;
  }
  if (!payload.exp || Date.now() / 1000 > payload.exp) return null;
  // Sessão emitida antes da última troca de senha não vale mais.
  if (payload.pv !== passwordVersion()) return null;
  return payload;
}

// Impressão digital do hash atual — muda a cada troca de senha e invalida as
// sessões abertas com a senha anterior (ver verify()).
function passwordVersion() {
  return crypto.createHash('sha256').update(config.auth.password_hash).digest('base64url').slice(0, 12);
}

function newSession(username) {
  const exp = Math.floor(Date.now() / 1000) + config.auth.session_ttl_s;
  return sign({ username, exp, pv: passwordVersion() });
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Formato de armazenamento: "scrypt$<saltHex>$<hashHex>".
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

// Verifica credenciais e devolve o token pronto pro cookie (ou null).
function login(username, password) {
  if (username !== config.auth.user) return null;
  if (!verifyPassword(password, config.auth.password_hash)) return null;
  return newSession(username);
}

const MIN_PASSWORD_LEN = 6;

// Troca a senha do admin: confere a atual, regrava AGENT_PASSWORD_HASH no .env
// (escrita atômica via tmp + rename) e atualiza a config em memória, sem
// precisar reiniciar o serviço. Devolve um token novo pra sessão de quem
// trocou — as demais caem (passwordVersion mudou).
function changePassword(username, current, next) {
  if (!verifyPassword(String(current || ''), config.auth.password_hash)) {
    throw new Error('senha atual incorreta');
  }
  next = String(next || '');
  if (next.length < MIN_PASSWORD_LEN) {
    throw new Error(`a nova senha precisa ter pelo menos ${MIN_PASSWORD_LEN} caracteres`);
  }
  const hash = hashPassword(next);

  const file = config.auth.env_path;
  const raw = fs.readFileSync(file, 'utf8');
  const line = `AGENT_PASSWORD_HASH=${hash}`;
  const re = /^[ \t]*AGENT_PASSWORD_HASH[ \t]*=.*$/m;
  // Replacer em função: o hash tem '$', que numa string de substituição vira padrão especial.
  const updated = re.test(raw) ? raw.replace(re, () => line) : `${raw.replace(/\n?$/, '\n')}${line}\n`;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, updated, { mode: fs.statSync(file).mode });
  fs.renameSync(tmp, file);

  config.auth.password_hash = hash;
  process.env.AGENT_PASSWORD_HASH = hash;
  return newSession(username);
}

// Ao contrário do middleware do oee_box_dashzoom (só decora req.user, nunca
// rejeita), este BLOQUEIA: sem sessão válida, 401 em rota de API e redirect
// pro /login em página.
function requireAuth(req, res, next) {
  const session = verify(parseCookies(req)[COOKIE]);
  if (!session) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ ok: false, message: 'não autenticado' });
    return res.redirect('/login');
  }
  req.user = session;
  next();
}

function cookieHeader(token) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${config.auth.session_ttl_s}`;
}

function clearCookieHeader() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

module.exports = { login, changePassword, requireAuth, cookieHeader, clearCookieHeader, hashPassword, verifyPassword };
