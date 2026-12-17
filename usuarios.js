'use strict';
/*
 * Usuários e sessões do painel.
 * Cada usuário tem login e senha; a senha nunca é guardada, só o resultado do scrypt com sal.
 * A sessão é um código aleatório num cookie que o JavaScript da página não lê; no banco fica só o hash dele.
 * Ela vale 7 dias a partir do login e não é renovada pelo uso: uma vez por semana é preciso entrar de novo.
 */
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const SESSION_MS = 7 * 24 * 3600000;
const COOKIE = 'painel_sessao';
const MIN_PASSWORD = 8;                   // para senhas criadas ou trocadas no painel
const FREE_TRIES = 5, WAIT_MS = 60000, MAX_WAIT_MS = 15 * 60000;

const loginKey = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(String(password), salt, 32)).toString('hex') };
}
async function checkPassword(user, password) {
  /* Login que não existe gasta o mesmo tempo, para a demora não revelar quais existem. */
  const salt = user ? user.salt : '00', want = user ? Buffer.from(user.hash, 'hex') : Buffer.alloc(32);
  const got = await scrypt(String(password), salt, 32);
  return crypto.timingSafeEqual(got, want) && !!user;
}
/* "Master:senha; Joao:senha:PLACA" -> [{ login, password, plate }]. Sem placa, é administrador. */
function parseList(text) {
  return String(text || '').replace(/^["']|["']$/g, '').split(/[;\n]/).map(s => s.trim()).filter(Boolean).map(s => {
    const [login, password, plate] = s.split(':').map(x => (x || '').trim());
    return login && password ? { login, password, plate: plate || '' } : null;
  }).filter(Boolean);
}
const newUser = async (o, id) => ({ id, login: o.login, role: o.role, vehicleId: o.vehicleId || '', plate: o.plate || '', active: true, createdAt: Date.now(), lastLogin: null, ...(await hashPassword(o.password)) });

/* Tentativas erradas por login: depois de 5, espera 1 min, e o tempo dobra a cada novo erro, até 15 min. */
const tries = new Map();
function waitFor(login) { const t = tries.get(loginKey(login)); return t && t.until > Date.now() ? t.until - Date.now() : 0; }
function failed(login) {
  const k = loginKey(login), t = tries.get(k) || { n: 0, until: 0 };
  t.n++; if (t.n >= FREE_TRIES) t.until = Date.now() + Math.min(MAX_WAIT_MS, WAIT_MS * 2 ** Math.min(t.n - FREE_TRIES, 10));
  tries.delete(k); tries.set(k, t);
  if (tries.size > 2000) tries.delete(tries.keys().next().value);
}
const succeeded = login => tries.delete(loginKey(login));

function readCookie(req) {
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim(); }
  return '';
}
const isHttps = req => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const setCookie = (req, value, maxAgeS) => COOKIE + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeS + (isHttps(req) ? '; Secure' : '');
function openSession(db, user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(token)] = { userId: user.id, exp: Date.now() + SESSION_MS };
  return token;
}
/* Sessão válida do pedido, ou null. */
function sessionOf(db, req) {
  const token = readCookie(req);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const key = sha(token), s = Object.prototype.hasOwnProperty.call(db.sessions, key) ? db.sessions[key] : null;
  if (!s || s.exp <= Date.now()) return null;
  const user = db.users.find(u => u.id === s.userId && u.active);
  return user ? { key, exp: s.exp, user } : null;
}
function closeSessions(db, userId, exceptKey) { let n = 0; for (const [k, s] of Object.entries(db.sessions)) if (s.userId === userId && k !== exceptKey) { delete db.sessions[k]; n++; } return n; }
function pruneSessions(db) { let n = 0; for (const [k, s] of Object.entries(db.sessions)) if (s.exp <= Date.now()) { delete db.sessions[k]; n++; } return n; }

module.exports = { SESSION_MS, MIN_PASSWORD, loginKey, hashPassword, checkPassword, parseList, newUser, waitFor, failed, succeeded, setCookie, openSession, sessionOf, closeSessions, pruneSessions };
