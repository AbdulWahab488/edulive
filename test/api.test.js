'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'), path = require('path'), fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'edulive-'));
const { start } = require('../server/index');
const { io } = require('socket.io-client');

let server, base;
test.before(async () => { server = await start(0); base = `http://localhost:${server.address().port}`; });
test.after(() => server.close());

const call = async (path, { method = 'GET', body, cookie, form } = {}) => {
  const r = await fetch(base + '/api' + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: form || (body ? JSON.stringify(body) : undefined) });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};

let T, S, classId, code, quizId;
test('register validates input and issues a session cookie', async () => {
  assert.strictEqual((await call('/auth/register', { method: 'POST', body: { name: 'A', email: 'bad', password: '1' } })).status, 400);
  T = await call('/auth/register', { method: 'POST', body: { name: 'Teacher One', email: 't@x.com', password: 'password123', role: 'teacher' } });
  S = await call('/auth/register', { method: 'POST', body: { name: 'Student One', email: 's@x.com', password: 'password123' } });
  assert.strictEqual(T.status, 201); assert.ok(T.cookie.startsWith('edu_token='));
  assert.strictEqual((await call('/auth/register', { method: 'POST', body: { name: 'Dup', email: 'T@x.com', password: 'password123' } })).status, 409);
});
test('protected routes need a session; wrong password is rejected', async () => {
  assert.strictEqual((await call('/classes')).status, 401);
  assert.strictEqual((await call('/auth/login', { method: 'POST', body: { email: 't@x.com', password: 'nope' } })).status, 401);
});
test('teacher creates a class, student joins with the code', async () => {
  assert.strictEqual((await call('/classes', { method: 'POST', body: { title: 'Web Tech' }, cookie: S.cookie })).status, 403);
  const c = await call('/classes', { method: 'POST', body: { title: 'Web Tech' }, cookie: T.cookie });
  classId = c.data.id; code = c.data.code;
  assert.strictEqual((await call('/classes/join', { method: 'POST', body: { code: 'ZZZZZZ' }, cookie: S.cookie })).status, 404);
  assert.strictEqual((await call(`/classes/${classId}`, { cookie: S.cookie })).status, 404);
  assert.strictEqual((await call('/classes/join', { method: 'POST', body: { code }, cookie: S.cookie })).status, 200);
  assert.strictEqual((await call(`/classes/${classId}`, { cookie: S.cookie })).status, 200);
});
test('quiz answers are hidden until submitted, then graded server-side once', async () => {
  const qs = [{ q: 'Pick B please', o: ['A', 'B'], a: 1 }, { q: 'Pick A please', o: ['A', 'B'], a: 0 }];
  quizId = (await call(`/classes/${classId}/quizzes`, { method: 'POST', body: { title: 'Quiz 1', questions: qs }, cookie: T.cookie })).data.id;
  const list = (await call(`/classes/${classId}/quizzes`, { cookie: S.cookie })).data.quizzes;
  assert.strictEqual(list[0].questions[0].a, undefined);
  const r = await call(`/quizzes/${quizId}/submit`, { method: 'POST', body: { answers: [1, 1] }, cookie: S.cookie });
  assert.strictEqual(r.data.score, 1);
  assert.strictEqual((await call(`/quizzes/${quizId}/submit`, { method: 'POST', body: { answers: [1, 0] }, cookie: S.cookie })).status, 409);
});
test('assignment upload, submission, grading and file access control', async () => {
  const f = new FormData(); f.append('title', 'Lab 1'); f.append('max', '50');
  f.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'brief.pdf');
  const a = await call(`/classes/${classId}/assignments`, { method: 'POST', form: f, cookie: T.cookie });
  assert.strictEqual(a.status, 201);
  const bad = new FormData(); bad.append('file', new Blob(['x'], { type: 'text/html' }), 'x.html');
  assert.strictEqual((await call(`/assignments/${a.data.id}/submit`, { method: 'POST', form: bad, cookie: S.cookie })).status, 400);
  const ok = new FormData(); ok.append('file', new Blob(['%PDF-1.4 work'], { type: 'application/pdf' }), 'work.pdf');
  assert.strictEqual((await call(`/assignments/${a.data.id}/submit`, { method: 'POST', form: ok, cookie: S.cookie })).status, 200);
  const sub = (await call(`/classes/${classId}/assignments`, { cookie: T.cookie })).data.assignments[0].submissions[0];
  assert.strictEqual((await call(`/submissions/${sub.id}/grade`, { method: 'POST', body: { marks: 99 }, cookie: T.cookie })).status, 400);
  assert.strictEqual((await call(`/submissions/${sub.id}/grade`, { method: 'POST', body: { marks: 42, feedback: 'Good' }, cookie: T.cookie })).status, 200);
  const g = (await call(`/classes/${classId}/grades`, { cookie: S.cookie })).data.rows;
  assert.deepStrictEqual(g.map(r => r.pct).sort(), [50, 84]);
  const other = await call('/auth/register', { method: 'POST', body: { name: 'Other Kid', email: 'o@x.com', password: 'password123' } });
  assert.strictEqual((await fetch(`${base}/api/files/submission/${sub.id}`, { headers: { cookie: other.cookie } })).status, 404);
  assert.strictEqual((await fetch(`${base}/api/files/submission/${sub.id}`, { headers: { cookie: T.cookie } })).status, 200);
});
test('live class: attendance, hand queue, pulse, poll and signalling over sockets', async () => {
  const sock = c => new Promise((res, rej) => { const s = io(base, { extraHeaders: { cookie: c }, transports: ['websocket'] }); s.on('connect', () => res(s)); s.on('connect_error', rej); });
  const ask = (s, ev, p) => new Promise(r => s.emit(ev, p, r));
  const once = (s, ev) => new Promise(r => s.once(ev, r));
  const t = await sock(T.cookie), s = await sock(S.cookie);
  assert.ok((await ask(s, 'class:join', { classId })).error);
  assert.ok((await ask(s, 'class:start', { classId })).error);
  assert.ok((await ask(t, 'class:start', { classId })).ok);
  const tj = await ask(t, 'class:join', { classId }); assert.ok(tj.ok);
  const joined = once(t, 'group:state');
  const sj = await ask(s, 'class:join', { classId }); assert.strictEqual(sj.peers.length, 1);
  assert.strictEqual((await joined).peers[0].name, 'Student One');
  const sig = once(t, 'signal'); s.emit('signal', { to: tj.self, data: { sdp: 'x' } });
  assert.strictEqual((await sig).from, sj.self);
  const q = once(t, 'hand:queue'); s.emit('hand:toggle'); assert.strictEqual((await q).length, 1);
  const p = once(t, 'pulse:counts'); s.emit('pulse', { v: 3 }); assert.deepStrictEqual(await p, [0, 0, 1]);
  const ps = once(s, 'poll:state'); t.emit('poll:start', { q: 'Ready?', options: ['Yes', 'No'] }); await ps;
  const pv = once(t, 'poll:state'); s.emit('poll:vote', { i: 0 }); assert.deepStrictEqual((await pv).counts, [1, 0]);
  const att = (await call(`/classes/${classId}/attendance`, { cookie: T.cookie })).data.rows;
  assert.strictEqual(att[0].status, 'Present');
  const note = once(s, 'note'); t.emit('note:add', { text: 'Express routing' }); assert.strictEqual((await note).text, 'Express routing');
  const bo = once(s, 'breakout:state'); assert.ok((await ask(t, 'breakout:start', { rooms: 2 })).error); // needs 2 students
  void bo;
  await ask(t, 'class:end', { classId });
  const rc = (await call(`/classes/${classId}/recaps`, { cookie: S.cookie })).data.recaps[0];
  assert.strictEqual(rc.summary.present, 1); assert.strictEqual(rc.summary.notes[0].text, 'Express routing'); assert.strictEqual(rc.summary.polls[0].counts[0], 1);
  const lb = (await call(`/classes/${classId}/leaderboard`, { cookie: S.cookie })).data.rows; assert.strictEqual(lb[0].name, 'Student One');
  const nt = (await call('/notifications', { cookie: S.cookie })).data.items; assert.ok(Array.isArray(nt));
  const done = (await call(`/classes/${classId}/analytics`, { cookie: T.cookie })).data;
  assert.strictEqual(done.held, 1); assert.strictEqual(done.students[0].attendance, 100);
  t.close(); s.close();
});
