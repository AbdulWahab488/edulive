// Black-box security check. Start the server first (ideally with NODE_ENV=production AUTO_SEED=true), then: npm run security-check
// Set B=https://your-site.onrender.com to test a deployed copy.
const { io } = require('socket.io-client');
const B = process.env.B || 'http://localhost:3111';
const res = []; const t = (name, ok, note = '') => res.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '  -> ' + note : ''}`);
const J = (cookie, body, extra = {}) => ({ headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
const post = (p, body, cookie, extra) => fetch(B + '/api' + p, { method: 'POST', ...J(cookie, body, extra) });
const login = async (email) => (await post('/auth/login', { email, password: 'password123' })).headers.get('set-cookie').split(';')[0];
(async () => {
  const T = await login('teacher@edulive.test'), A = await login('ayesha@edulive.test'), Hh = await login('hamza@edulive.test');
  // make an outsider student (not enrolled) and a second teacher
  const O = (await post('/auth/register', { name: 'Outsider', email: 'o' + Date.now() + '@x.com', password: 'password123' })).headers.get('set-cookie').split(';')[0];
  const T2r = await post('/auth/register', { name: 'Evil Teacher', email: 't' + Date.now() + '@x.com', password: 'password123', role: 'teacher' }); t('Teacher self-signup is closed by default in production', T2r.status !== 201, 'status ' + T2r.status);
  const T2 = (T2r.headers.get('set-cookie') || '').split(';')[0];
  const g = (p, c) => fetch(B + '/api' + p, { headers: c ? { cookie: c } : {} });
  // 1 auth on every route
  for (const p of ['/classes', '/classes/1', '/classes/1/grades', '/classes/1/attendance.csv', '/notifications', '/files/assignment/1']) t('No cookie -> 401 ' + p, (await g(p)).status === 401);
  // IDOR
  t('IDOR: outsider cannot read class', (await g('/classes/1', O)).status === 404);
  t('IDOR: outsider cannot read grades', (await g('/classes/1/grades', O)).status === 404);
  t('IDOR: other teacher cannot read class', (await g('/classes/1', T2)).status === 404 || !T2);
  t('IDOR: other teacher cannot read analytics', (await g('/classes/1/analytics', T2)).status === 404 || !T2);
  t('IDOR: student cannot download teacher CSV', (await g('/classes/1/attendance.csv', A)).status === 403);
  t('IDOR: student cannot create quiz', (await post('/classes/1/quizzes', { title: 'x', questions: [] }, A)).status === 403);
  t('IDOR: student cannot grade', (await post('/submissions/1/grade', { marks: 1 }, A)).status === 404);
  t('IDOR: outsider cannot read recap', (await g('/classes/1/recaps', O)).status === 404);
  // SQL injection
  const sq = await post('/auth/login', { email: "' OR 1=1--", password: "' OR '1'='1" }); t('SQLi login', sq.status === 401);
  t('SQLi class code', (await post('/classes/join', { code: "' OR '1'='1" }, O)).status === 404);
  t('SQLi in id path', [400, 404].includes((await g('/classes/1%20OR%201=1', A)).status));
  // JWT tampering
  const tok = A.split('=')[1]; const [h, p, s] = tok.split('.');
  const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + Buffer.from('{"id":1}').toString('base64url') + '.';
  t('JWT alg=none rejected', (await g('/me', 'edu_token=' + none)).status === 200 && (await (await g('/me', 'edu_token=' + none)).json()).user === null);
  const forged = h + '.' + Buffer.from('{"id":1,"iat":1}').toString('base64url') + '.' + s; t('JWT payload tamper rejected', (await (await g('/me', 'edu_token=' + forged)).json()).user === null);
  // logout invalidates token?
  const L = await login('bilal@edulive.test'); await post('/auth/logout', null, L); t('Old token dead after logout', (await (await g('/me', L)).json()).user === null, 'stateless JWT');
  // file upload
  const fd = new FormData(); fd.append('title', 'Real title'); fd.append('file', new Blob(['<html><script>alert(1)</script></html>'], { type: 'application/pdf' }), 'evil.pdf');
  t('Upload: HTML disguised as PDF is rejected', (await fetch(B + '/api/classes/1/assignments', { method: 'POST', headers: { cookie: T }, body: fd })).status === 400, 'magic bytes');
  // brute force
  let last = 0; for (let i = 0; i < 12; i++) last = (await post('/auth/login', { email: 'bruteforce@x.com', password: 'p' + i })).status; t('Login brute force rate-limited', last === 429, 'last ' + last);
  // CSRF-style cross-origin write
  t('Cross-origin POST (Origin: evil.com) blocked', (await post('/classes', { title: 'csrf class' }, T, { Origin: 'https://evil.com' })).status === 403);
  // CSWSH
  const ws = await new Promise(r => { const s = io(B, { extraHeaders: { cookie: T, origin: 'https://evil.com' }, transports: ['websocket'] }); s.on('connect', () => { s.close(); r(true); }); s.on('connect_error', () => r(false)); setTimeout(() => r('timeout'), 3000); });
  t('WebSocket from foreign Origin rejected (CSWSH)', ws === false);
  // headers
  const hd = (await fetch(B + '/')).headers; for (const k of ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'strict-transport-security']) t('Header ' + k, !!hd.get(k) || (k === 'strict-transport-security' && process.env.PROD !== '1'), k === 'strict-transport-security' ? 'only sent when NODE_ENV=production' : '');
  t('No X-Powered-By', !hd.get('x-powered-by'));
  // traversal / exposed files
  for (const p of ['/..%2fserver%2fdb.js', '/server/db.js', '/data/edulive.db', '/.env', '/package.json', '/api/files/assignment/..%2f..%2fserver%2fdb.js']) { const r = await fetch(B + p); t('Not exposed: ' + p, [401, 404, 400].includes(r.status) || (await r.text()).includes('<!DOCTYPE html>') && !p.includes('package')); }
  // error leakage
  const bad = await fetch(B + '/api/classes', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: T }, body: '{bad json' }); const txt = await bad.text(); t('Malformed JSON gives no stack trace', !/at .*\.js:\d+/.test(txt), txt.slice(0, 60));
  console.log(res.join('\n')); console.log('\nFAILS:', res.filter(x => x.startsWith('FAIL')).length, 'of', res.length);
})();
