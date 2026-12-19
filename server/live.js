'use strict';
// Real-time layer: live-class rooms, WebRTC signalling, chat, hand queue, class pulse, polls,
// teacher notes, breakout rooms and attendance. State lives in memory; the DB gets attendance, notes and the summary.
const { db, classFor } = require('./db');
const { userFromCookie, sameOrigin } = require('./auth');
const { buildSummary } = require('./summary');

const LATE_MIN = 5;
const MAX_PEERS = 8;          // full-mesh WebRTC: every peer connects to every other peer in its room
const TEACHER_GRACE_MS = 120000; // class ends by itself if the teacher is gone this long
const rooms = new Map();      // classId -> room
const clip = (s, n) => String(s || '').trim().slice(0, n);

module.exports = function attach(io) {
  io.use((socket, next) => {
    const u = userFromCookie(socket.handshake.headers.cookie);
    if (!sameOrigin(socket.handshake.headers.origin, socket.handshake.headers.host)) return next(new Error('forbidden origin'));
    if (!u) return next(new Error('unauthorized'));
    socket.user = u; next();
  });

  const grp = (r, g) => `grp:${r.classId}:${g}`;
  const gname = (r, g) => g === 0 ? 'Main room' : (r.breakout && r.breakout.rooms.find(x => x.id === g) || { name: 'Room ' + g }).name;
  const members = (r, g) => [...r.people].filter(([, p]) => p.group === g);
  const pulseCounts = r => { const c = [0, 0, 0]; r.pulse.forEach(v => c[v - 1]++); return c; };
  const pollView = p => p && { q: p.q, options: p.options, counts: p.options.map((_, i) => [...p.votes.values()].filter(v => v === i).length), total: p.votes.size, active: p.active };
  const handList = r => r.hands.map(id => { const p = r.people.get(id); return p && { userId: p.userId, name: p.name, room: gname(r, p.group) }; }).filter(Boolean);
  const status = (classId, live) => io.to('watch:' + classId).emit('class:status', { classId, live });
  const view = (r, id) => { const p = r.people.get(id); return { id, userId: p.userId, name: p.name, role: p.role }; };
  const chatFor = (r, g) => r.chat.filter(m => m.g === g).slice(-100);
  const sock = id => io.sockets.sockets.get(id);

  // Tell everyone in group g who else is in it. Clients connect or drop WebRTC peers to match.
  function sendGroup(r, g, except) {
    const all = members(r, g);
    all.forEach(([id]) => { if (id !== except) io.to(id).emit('group:state', { group: g, name: gname(r, g), peers: all.filter(([x]) => x !== id).map(([x]) => view(r, x)) }); });
  }
  function setGroup(r, id, g) {
    const p = r.people.get(id), s = sock(id); if (!p || !s) return;
    s.leave(grp(r, p.group)); p.group = g; s.join(grp(r, g));
  }

  function leaveRoom(socket) {
    const classId = socket.data.classId; if (!classId) return;
    socket.data.classId = null;
    const r = rooms.get(classId); if (!r) return;
    const p = r.people.get(socket.id); r.people.delete(socket.id);
    socket.leave('room:' + classId);
    if (!p) return;
    socket.leave(grp(r, p.group));
    if (![...r.people.values()].some(x => x.userId === p.userId)) {
      db.prepare('UPDATE attendance SET left_at = ? WHERE session_id = ? AND user_id = ?').run(Date.now(), r.sessionId, p.userId);
      r.pulse.delete(p.userId);
    }
    r.hands = r.hands.filter(id => r.people.has(id));
    sendGroup(r, p.group);
    io.to('room:' + classId).emit('hand:queue', handList(r));
    io.to('room:' + classId).emit('pulse:counts', pulseCounts(r));
    // Teacher gone for good? Close the class so attendance and the summary are saved.
    if (p.role === 'teacher' && ![...r.people.values()].some(x => x.role === 'teacher')) {
      clearTimeout(r.timer);
      r.timer = setTimeout(() => { if (rooms.get(classId) === r && ![...r.people.values()].some(x => x.role === 'teacher')) endRoom(r); }, TEACHER_GRACE_MS);
    }
  }

  function endRoom(r) {
    clearTimeout(r.timer);
    const t = Date.now();
    db.prepare('UPDATE attendance SET left_at = ? WHERE session_id = ? AND left_at IS NULL').run(t, r.sessionId);
    let summary = null;
    try { summary = JSON.stringify(buildSummary(db, r, t)); } catch (e) { console.error('summary failed', e); }
    db.prepare('UPDATE sessions SET ended_at = ?, summary = ? WHERE id = ?').run(t, summary, r.sessionId);
    io.to('room:' + r.classId).emit('class:ended', { sessionId: r.sessionId });
    [...r.people.keys()].forEach(id => { const s = sock(id); if (s) { s.rooms.forEach(x => x !== s.id && (x.startsWith('room:') || x.startsWith('grp:')) && s.leave(x)); s.data.classId = null; } });
    rooms.delete(r.classId); status(r.classId, null);
  }

  io.on('connection', socket => {
    const user = socket.user, teacher = user.role === 'teacher';
    const mine = () => rooms.get(socket.data.classId);
    const hits = []; // flood control: at most 12 chat/note/poll/hand events per 5 seconds per socket
    const flood = () => { const t = Date.now(); while (hits.length && t - hits[0] > 5000) hits.shift(); hits.push(t); return hits.length > 12; };
    const me = r => r.people.get(socket.id);

    socket.on('class:watch', ({ classId }, cb) => {
      if (!classFor(user, classId)) return cb && cb({ error: 'No access' });
      socket.join('watch:' + classId);
      const s = db.prepare('SELECT started_at FROM sessions WHERE class_id = ? AND ended_at IS NULL').get(classId);
      cb && cb({ live: s ? { startedAt: s.started_at } : null });
    });

    socket.on('class:start', ({ classId }, cb = () => {}) => {
      if (!classFor(user, classId) || !teacher) return cb({ error: 'Only the class teacher can start a class' });
      if (rooms.has(classId)) return cb({ ok: true });
      const startedAt = Date.now();
      const sessionId = db.prepare('INSERT INTO sessions(class_id, started_at) VALUES(?,?)').run(classId, startedAt).lastInsertRowid;
      rooms.set(classId, { classId, sessionId, startedAt, people: new Map(), chat: [], allChat: [], hands: [], pulse: new Map(), poll: null, pollHist: [],
        breakout: null, breakoutCount: 0, peak: 0, handsRaised: 0, maxLost: 0, timer: null });
      status(classId, { startedAt }); cb({ ok: true });
    });

    socket.on('class:end', ({ classId }, cb = () => {}) => {
      const r = rooms.get(classId);
      if (!r || !teacher || !classFor(user, classId)) return cb({ error: 'Not allowed' });
      endRoom(r); cb({ ok: true });
    });

    socket.on('class:join', ({ classId }, cb = () => {}) => {
      if (!classFor(user, classId)) return cb({ error: 'No access to this class' });
      const r = rooms.get(classId);
      if (!r) return cb({ error: 'This class is not live right now' });
      if (r.people.size >= MAX_PEERS) return cb({ error: `Room is full (${MAX_PEERS} video participants)` });
      leaveRoom(socket);
      clearTimeout(r.timer);
      let g = 0;
      if (r.breakout && !teacher) { // late joiners go to the emptiest breakout room
        g = r.breakout.rooms.map(x => [x.id, members(r, x.id).length]).sort((a, b) => a[1] - b[1])[0][0];
      }
      r.people.set(socket.id, { userId: user.id, name: user.name, role: user.role, group: g });
      r.peak = Math.max(r.peak, r.people.size);
      socket.data.classId = classId; socket.join('room:' + classId); socket.join(grp(r, g));
      if (!teacher) {
        const late = Date.now() - r.startedAt > LATE_MIN * 60000;
        const ex = db.prepare('SELECT 1 FROM attendance WHERE session_id = ? AND user_id = ?').get(r.sessionId, user.id);
        if (ex) db.prepare('UPDATE attendance SET left_at = NULL WHERE session_id = ? AND user_id = ?').run(r.sessionId, user.id);
        else db.prepare('INSERT INTO attendance(session_id,user_id,joined_at,status) VALUES(?,?,?,?)').run(r.sessionId, user.id, Date.now(), late ? 'Late' : 'Present');
      }
      sendGroup(r, g, socket.id);
      cb({
        ok: true, self: socket.id, startedAt: r.startedAt, sessionId: r.sessionId, group: g, groupName: gname(r, g),
        peers: members(r, g).filter(([x]) => x !== socket.id).map(([x]) => view(r, x)), chat: chatFor(r, g),
        hands: handList(r), pulse: pulseCounts(r), myPulse: r.pulse.get(user.id) || 0, poll: pollView(r.poll),
        notes: db.prepare('SELECT id, at, text FROM notes WHERE session_id = ? ORDER BY at').all(r.sessionId), breakout: r.breakout,
      });
    });

    socket.on('class:leave', () => leaveRoom(socket));
    socket.on('disconnect', () => leaveRoom(socket));

    // WebRTC signalling: only between two peers that are in the same (breakout) room.
    socket.on('signal', ({ to, data }) => {
      const r = mine(), a = r && me(r), b = r && r.people.get(to);
      if (a && b && a.group === b.group) io.to(to).emit('signal', { from: socket.id, data });
    });

    socket.on('chat', ({ m }) => {
      const r = mine(), p = r && me(r), text = clip(m, 500); if (!p || !text || flood()) return;
      const msg = { u: user.name, userId: user.id, role: user.role, m: text, t: Date.now(), g: p.group };
      r.chat.push(msg); r.allChat.push(msg);
      if (r.chat.length > 600) r.chat.shift(); if (r.allChat.length > 800) r.allChat.shift();
      io.to(grp(r, p.group)).emit('chat', msg);
    });

    socket.on('hand:toggle', () => {
      const r = mine(); if (!r || teacher || flood()) return;
      const ids = r.hands.filter(id => r.people.get(id)?.userId === user.id);
      if (ids.length) r.hands = r.hands.filter(id => !ids.includes(id)); else { r.hands.push(socket.id); r.handsRaised++; }
      io.to('room:' + r.classId).emit('hand:queue', handList(r));
    });
    socket.on('hand:lower', ({ userId }) => {
      const r = mine(); if (!r || !teacher) return;
      r.hands = r.hands.filter(id => r.people.get(id)?.userId !== userId);
      io.to('room:' + r.classId).emit('hand:queue', handList(r));
    });

    // Class pulse: anonymous understanding check. 1 = following, 2 = slow down, 3 = lost, 0 = clear.
    socket.on('pulse', ({ v }) => {
      const r = mine(); if (!r || teacher) return;
      if ([1, 2, 3].includes(v)) r.pulse.set(user.id, v); else r.pulse.delete(user.id);
      const c = pulseCounts(r); r.maxLost = Math.max(r.maxLost, c[2]);
      io.to('room:' + r.classId).emit('pulse:counts', c);
    });

    // Live polls (class-wide)
    socket.on('poll:start', ({ q, options }) => {
      const r = mine(); if (!r || !teacher) return;
      const opts = (Array.isArray(options) ? options : []).map(o => clip(o, 80)).filter(Boolean).slice(0, 5);
      if (!clip(q, 200) || opts.length < 2) return;
      if (r.poll && r.poll.votes.size) r.pollHist.push(r.poll);
      r.poll = { q: clip(q, 200), options: opts, votes: new Map(), active: true };
      io.to('room:' + r.classId).emit('poll:state', pollView(r.poll));
    });
    socket.on('poll:vote', ({ i }) => {
      const r = mine(), p = r && r.poll; if (!p || !p.active || teacher || flood()) return;
      if (!Number.isInteger(i) || i < 0 || i >= p.options.length || p.votes.has(user.id)) return;
      p.votes.set(user.id, i); io.to('room:' + r.classId).emit('poll:state', pollView(p));
    });
    socket.on('poll:end', () => {
      const r = mine(); if (!r || !r.poll || !teacher) return;
      r.poll.active = false; io.to('room:' + r.classId).emit('poll:state', pollView(r.poll));
    });
    socket.on('poll:clear', () => {
      const r = mine(); if (!r || !teacher) return;
      if (r.poll && r.poll.votes.size) r.pollHist.push(r.poll);
      r.poll = null; io.to('room:' + r.classId).emit('poll:state', null);
    });

    // Teacher notes with timestamps (shown live, synced to recordings later)
    socket.on('note:add', ({ text }) => {
      const r = mine(), t = clip(text, 400); if (!r || !teacher || !t || flood()) return;
      const at = Date.now(), id = db.prepare('INSERT INTO notes(session_id, at, text) VALUES(?,?,?)').run(r.sessionId, at, t).lastInsertRowid;
      io.to('room:' + r.classId).emit('note', { id, at, text: t });
    });

    // Breakout rooms
    socket.on('breakout:start', ({ rooms: n }, cb = () => {}) => {
      const r = mine(); if (!r || !teacher) return cb({ error: 'Teachers only' });
      const students = [...r.people].filter(([, p]) => p.role === 'student').map(([id]) => id);
      if (students.length < 2) return cb({ error: 'You need at least 2 students in the class' });
      const count = Math.max(2, Math.min(+n || 2, 6, students.length));
      r.breakout = { rooms: Array.from({ length: count }, (_, i) => ({ id: i + 1, name: 'Room ' + (i + 1) })) };
      r.breakoutCount++;
      students.sort(() => Math.random() - .5).forEach((id, i) => setGroup(r, id, (i % count) + 1));
      [0, ...r.breakout.rooms.map(x => x.id)].forEach(g => sendGroup(r, g));
      r.people.forEach((p, id) => io.to(id).emit('chat:history', { chat: chatFor(r, p.group) }));
      io.to('room:' + r.classId).emit('breakout:state', r.breakout); cb({ ok: true });
    });
    socket.on('breakout:visit', ({ group }) => {
      const r = mine(), p = r && me(r); if (!r || !teacher || !r.breakout) return;
      const g = group === 0 || r.breakout.rooms.some(x => x.id === group) ? group : p.group; const old = p.group;
      setGroup(r, socket.id, g); sendGroup(r, old); sendGroup(r, g);
      socket.emit('chat:history', { chat: chatFor(r, g) });
    });
    socket.on('breakout:end', () => {
      const r = mine(); if (!r || !teacher || !r.breakout) return;
      const used = r.breakout.rooms.map(x => x.id);
      r.people.forEach((_, id) => setGroup(r, id, 0));
      r.breakout = null;
      [0, ...used].forEach(g => sendGroup(r, g));
      r.people.forEach((_, id) => io.to(id).emit('chat:history', { chat: chatFor(r, 0) }));
      io.to('room:' + r.classId).emit('breakout:state', null);
    });
    socket.on('breakout:broadcast', ({ m }) => {
      const r = mine(), text = clip(m, 300); if (!r || !teacher || !text) return;
      io.to('room:' + r.classId).emit('breakout:message', { m: text, from: user.name });
    });
  });
};
