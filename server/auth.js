'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { db, DATA } = require('./db');

// JWT secret: env var, else a random one persisted in data/ so sessions survive restarts.
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const f = path.join(DATA, '.secret');
  try { return fs.readFileSync(f, 'utf8'); } catch (_) {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}
const SECRET = loadSecret();
const COOKIE = 'edu_token';

const hashPassword = pw => {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
};
const verifyPassword = (pw, stored) => {
  const [s, h] = String(stored).split(':');
  if (!s || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const parseCookies = header => Object.fromEntries(String(header || '').split(';').map(p => p.trim()).filter(Boolean)
  .map(p => { const i = p.indexOf('='); return [p.slice(0, i), decodeURIComponent(p.slice(i + 1))]; }));

const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role });

function userFromCookie(header) {
  const t = parseCookies(header)[COOKIE];
  if (!t) return null;
  try {
    const { id } = jwt.verify(t, SECRET);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return u ? publicUser(u) : null;
  } catch (_) { return null; }
}

function setSession(res, user) {
  const token = jwt.sign({ id: user.id }, SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 });
}

const requireAuth = (req, res, next) => {
  const u = userFromCookie(req.headers.cookie);
  if (!u) return res.status(401).json({ error: 'Please sign in' });
  req.user = u; next();
};
const requireTeacher = (req, res, next) =>
  req.user.role === 'teacher' ? next() : res.status(403).json({ error: 'Teachers only' });

// Tiny in-memory limiter for login attempts: 8 per minute per ip+email.
const tries = new Map();
function loginLimited(key) {
  const t = Date.now(), list = (tries.get(key) || []).filter(x => t - x < 60000);
  list.push(t); tries.set(key, list);
  return list.length > 8;
}

module.exports = { COOKIE, hashPassword, verifyPassword, publicUser, userFromCookie, setSession, requireAuth, requireTeacher, loginLimited };
