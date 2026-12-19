'use strict';
const crypto = require('crypto');
let mailer = null;
try { if (process.env.SMTP_HOST) { const nodemailer = require('nodemailer'); mailer = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 587), secure: process.env.SMTP_PORT === '465', auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined }); } } catch (_) {}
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
    const { id, tv } = jwt.verify(t, SECRET, { algorithms: ['HS256'] });
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return u && u.tv === (tv || 0) ? publicUser(u) : null; // logout bumps tv, which kills every older token
  } catch (_) { return null; }
}

function setSession(res, user) {
  const tv = db.prepare('SELECT tv FROM users WHERE id = ?').get(user.id).tv;
  const token = jwt.sign({ id: user.id, tv }, SECRET, { expiresIn: '7d', algorithm: 'HS256' });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 });
}

const requireAuth = (req, res, next) => {
  const u = userFromCookie(req.headers.cookie);
  if (!u) return res.status(401).json({ error: 'Please sign in' });
  req.user = u; next();
};
const requireTeacher = (req, res, next) =>
  req.user.role === 'teacher' ? next() : res.status(403).json({ error: 'Teachers only' });

// Tiny in-memory sliding-window limiter. Stale keys are swept so the map cannot grow forever.
const tries = new Map();
function limited(key, max = 8, windowMs = 60000) {
  const t = Date.now(), list = (tries.get(key) || []).filter(x => t - x < windowMs);
  list.push(t); tries.set(key, list);
  return list.length > max;
}
const loginLimited = key => limited(key, 8, 60000);
setInterval(() => { const t = Date.now(); tries.forEach((l, k) => { if (!l.length || t - l[l.length - 1] > 3600000) tries.delete(k); }); }, 600000).unref();

// Reject cross-site writes and WebSocket handshakes: the Origin header must match our own host.
function sameOrigin(origin, host) { if (!origin) return true; try { return new URL(origin).host === host; } catch (_) { return false; } }

const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');
async function sendResetEmail(to, link) {
  if (mailer) { await mailer.sendMail({ from: process.env.SMTP_FROM || 'EduLive <no-reply@edulive.local>', to, subject: 'Reset your EduLive password', text: `Reset your password: ${link}\nThis link expires in 30 minutes. If you did not request this, ignore this email.` }); return true; }
  console.log(`[EduLive] Password reset link for ${to}: ${link}`); // no SMTP configured: link goes to the server log instead
  return false;
}
module.exports = { limited, sameOrigin, hashToken, sendResetEmail, COOKIE, hashPassword, verifyPassword, publicUser, userFromCookie, setSession, requireAuth, requireTeacher, loginLimited };
