// Live class client. The session is a module-level singleton, so it keeps running (video, audio, chat)
// while the user browses other pages. The Live page only attaches a view to it.
import { h, html, $, toast, initial, clock, icon } from './ui.js';

const ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
let socket;
export const getSocket = () => socket || (socket = io());

// Video tiles live here while the Live page is not on screen, so remote audio keeps playing.
const holder = document.createElement('div');
holder.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;height:240px;overflow:hidden';
document.body.append(holder);

const fresh = () => ({
  joined: false, classId: null, cls: null, user: null, live: null, self: null, sessionId: null, startedAt: 0,
  group: 0, groupName: 'Main room', local: null, screen: null, micOn: true, camOn: true, handUp: false,
  myPulse: 0, myVote: null, pollQ: null, poll: null, hands: [], pulse: [0, 0, 0], chat: [], notes: [], breakout: null,
  rec: null, recording: false,
});
let S = fresh(), ui = null, bound = false;
const pcs = new Map(), pending = new Map(), tiles = new Map(), names = new Map(), subs = new Set();
const notify = () => subs.forEach(f => f());
const set = (sel, r) => { const e = ui && $(sel, ui.root); if (e) e.innerHTML = html(r); };
const teacher = () => S.user && S.user.role === 'teacher';

/* ---------- tiles + WebRTC ---------- */
function ensureTile(id, name, mine) {
  let d = tiles.get(id);
  if (!d) {
    d = document.createElement('div'); d.className = 'tile';
    d.innerHTML = html(h`<div class="av"></div><video autoplay playsinline ${mine ? 'muted' : ''}></video><span></span>`);
    tiles.set(id, d);
    if (mine && S.local) $('video', d).srcObject = S.local;
  }
  $('span', d).textContent = name + (mine ? ' (you)' : '');
  $('.av', d).textContent = initial(name);
  if (!d.parentNode) place(d);
  return d;
}
function place(d) {
  const box = ui && $('#tiles', ui.root);
  if (box) { const ph = $('.ph', box); if (ph) ph.remove(); }
  (box || holder).append(d);
  const v = $('video', d); if (v && v.srcObject) v.play().catch(() => {}); // moving a video element pauses it
}
function dropPeer(id) {
  const pc = pcs.get(id); if (pc) pc.close();
  pcs.delete(id); pending.delete(id);
  const d = tiles.get(id); if (d) { d.remove(); tiles.delete(id); }
}
// Match WebRTC connections to the peers the server says are in my room. The smaller socket id makes the offer.
function reconcile(peers) {
  const want = new Set(peers.map(p => p.id));
  peers.forEach(p => { names.set(p.id, p.name); ensureTile(p.id, p.name); if (!pcs.has(p.id) && S.self < p.id) callPeer(p.id); });
  [...tiles.keys()].forEach(id => { if (id !== S.self && !want.has(id)) dropPeer(id); });
  [...pcs.keys()].forEach(id => { if (!want.has(id)) dropPeer(id); });
}
function makePc(id) {
  const pc = new RTCPeerConnection({ iceServers: ICE });
  if (S.local) S.local.getTracks().forEach(t => pc.addTrack(t.kind === 'video' && S.screen ? S.screen.getVideoTracks()[0] : t, S.local));
  else { pc.addTransceiver('audio', { direction: 'recvonly' }); pc.addTransceiver('video', { direction: 'recvonly' }); }
  pc.onicecandidate = e => e.candidate && getSocket().emit('signal', { to: id, data: { ice: e.candidate } });
  pc.ontrack = e => { const d = ensureTile(id, names.get(id) || 'Participant'), v = $('video', d); if (v.srcObject !== e.streams[0]) v.srcObject = e.streams[0]; };
  return pc;
}
async function flush(id, pc) { for (const c of pending.get(id) || []) { try { await pc.addIceCandidate(c); } catch (_) {} } pending.delete(id); }
async function callPeer(id) {
  const pc = makePc(id); pcs.set(id, pc);
  await pc.setLocalDescription(await pc.createOffer());
  getSocket().emit('signal', { to: id, data: { sdp: pc.localDescription } });
}
async function onSignal({ from, data }) {
  if (!S.joined) return;
  let pc = pcs.get(from);
  if (data.sdp) {
    if (data.sdp.type === 'offer') {
      if (pc) { pc.close(); pcs.delete(from); }
      pc = makePc(from); pcs.set(from, pc);
      await pc.setRemoteDescription(data.sdp); await flush(from, pc);
      await pc.setLocalDescription(await pc.createAnswer());
      getSocket().emit('signal', { to: from, data: { sdp: pc.localDescription } });
    } else if (pc) { await pc.setRemoteDescription(data.sdp); await flush(from, pc); }
  } else if (data.ice) {
    if (pc && pc.remoteDescription) { try { await pc.addIceCandidate(data.ice); } catch (_) {} }
    else pending.set(from, [...(pending.get(from) || []), data.ice]);
  }
}

/* ---------- recording (teacher) ---------- */
function recTracks() {
  const a = S.local ? S.local.getAudioTracks() : [], v = S.screen ? S.screen.getVideoTracks() : (S.local ? S.local.getVideoTracks() : []);
  return [...a, ...v];
}
function startRec() {
  if (!window.MediaRecorder) return toast('Recording is not supported in this browser', 'err');
  const tr = recTracks(); if (!tr.length) return toast('Allow camera or microphone first to record', 'err');
  const type = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(new MediaStream(tr), type ? { mimeType: type, videoBitsPerSecond: 700000, audioBitsPerSecond: 64000 } : {});
  const chunks = []; rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  S.rec = { rec, chunks, startedAt: Date.now(), type: (rec.mimeType || type || 'video/webm').split(';')[0], sessionId: S.sessionId };
  rec.start(5000); S.recording = true; renderCtl();
}
function stopRec() {
  return new Promise(resolve => {
    const r = S.rec; if (!r) return resolve();
    S.rec = null; S.recording = false; renderCtl();
    r.rec.onstop = async () => {
      const blob = new Blob(r.chunks, { type: r.type });
      if (blob.size) {
        try {
          const res = await fetch(`/api/sessions/${r.sessionId}/recordings?started=${r.startedAt}`, { method: 'POST', headers: { 'Content-Type': r.type }, body: blob, credentials: 'same-origin' });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Upload failed');
          toast('Recording saved. Find it under Recaps.');
        } catch (e) { toast('Recording upload failed: ' + e.message, 'err'); }
      }
      resolve();
    };
    if (r.rec.state !== 'inactive') r.rec.stop(); else r.rec.onstop();
  });
}

/* ---------- join / leave ---------- */
async function join() {
  const s = getSocket();
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try { S.local = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 } }, audio: true }); }
    catch (_) { S.local = null; toast('Camera or microphone is blocked. You can still watch and chat.', 'err'); }
  } else toast('Camera needs HTTPS or localhost. You can still watch and chat.', 'err');
  s.emit('class:join', { classId: S.classId }, res => {
    if (res.error) { toast(res.error, 'err'); stopMedia(); return; }
    Object.assign(S, { joined: true, self: res.self, sessionId: res.sessionId, startedAt: res.startedAt, live: { startedAt: res.startedAt }, group: res.group, groupName: res.groupName,
      chat: res.chat, hands: res.hands, pulse: res.pulse, myPulse: res.myPulse, poll: res.poll, notes: res.notes, breakout: res.breakout, micOn: true, camOn: true });
    names.set(S.self, S.user.name);
    ensureTile(S.self, S.user.name, true); reconcile(res.peers);
    renderAll(); notify();
    toast(S.user.role === 'student' ? 'Joined. Your attendance is marked.' : 'You are live.');
  });
}
function stopMedia() { [S.local, S.screen].forEach(st => st && st.getTracks().forEach(t => t.stop())); S.local = S.screen = null; }
async function teardown(tellServer) {
  if (!S.joined && !S.local) return;
  const recording = stopRec(); // uploads before the media tracks are stopped below
  if (tellServer && S.joined) getSocket().emit('class:leave');
  pcs.forEach(pc => pc.close()); pcs.clear(); pending.clear();
  tiles.forEach(d => d.remove()); tiles.clear();
  const keep = { classId: S.classId, cls: S.cls, user: S.user, live: S.live };
  await recording; stopMedia();
  S = Object.assign(fresh(), keep);
  renderAll(); notify();
}
async function toggleShare() {
  if (S.screen) return stopShare();
  try {
    S.screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const track = S.screen.getVideoTracks()[0];
    pcs.forEach(pc => { const sd = pc.getSenders().find(x => x.track && x.track.kind === 'video'); if (sd) sd.replaceTrack(track); });
    const v = tiles.get(S.self) && $('video', tiles.get(S.self)); if (v) v.srcObject = S.screen;
    track.onended = stopShare;
    if (S.recording) { await stopRec(); startRec(); }
    renderCtl();
  } catch (_) { S.screen = null; }
}
async function stopShare() {
  if (!S.screen) return;
  S.screen.getTracks().forEach(t => t.stop()); S.screen = null;
  const cam = S.local && S.local.getVideoTracks()[0];
  pcs.forEach(pc => { const sd = pc.getSenders().find(x => x.track && x.track.kind === 'video'); if (sd && cam) sd.replaceTrack(cam); });
  const v = tiles.get(S.self) && $('video', tiles.get(S.self)); if (v && S.local) v.srcObject = S.local;
  if (S.recording) { await stopRec(); startRec(); }
  renderCtl();
}

/* ---------- rendering ---------- */
const mmss = ms => clock(ms).replace(/^00:/, '');
function renderStatus() {
  const lt = S.live ? h`<span class="air" style="background:rgba(214,69,69,.14);color:var(--live)"><span class="dot"></span>On air <b id="lt">${clock(Date.now() - S.live.startedAt)}</b></span>` : h`<span class="pill">Offline</span>`;
  set('#lstat', lt);
  const e = ui && $('#lsub', ui.root); if (!e) return;
  e.textContent = S.joined ? (S.breakout ? `You are in ${S.groupName}.` : 'You are in the class.') : S.live ? 'A class is running. Join to take part.' : (teacher() ? 'Start the class when you are ready.' : 'Waiting for your teacher to start the class.');
}
function renderCtl() {
  if (!ui) return;
  if (!S.joined) {
    set('#ctl', S.live ? h`<button class="go" data-l="join">${icon('video')}Join class</button>` : teacher() ? h`<button class="go" data-l="start">${icon('video')}Start class</button>` : h`<span class="mut">Nothing to join yet.</span>`);
    return;
  }
  set('#ctl', h`
    <button data-l="mic" aria-pressed="${String(!S.micOn)}" ${S.local ? '' : 'disabled'}>${icon('mic')}${S.micOn ? 'Mute mic' : 'Unmute mic'}</button>
    <button data-l="cam" aria-pressed="${String(!S.camOn)}" ${S.local ? '' : 'disabled'}>${icon('video')}${S.camOn ? 'Camera off' : 'Camera on'}</button>
    <button data-l="share" aria-pressed="${String(!!S.screen)}">${icon('share')}${S.screen ? 'Stop sharing' : 'Share screen'}</button>
    ${!teacher() && h`<button data-l="hand" aria-pressed="${String(S.handUp)}">${icon('hand')}${S.handUp ? 'Lower hand' : 'Raise hand'}</button>`}
    ${teacher() && h`<button data-l="rec" aria-pressed="${String(S.recording)}">${icon('rec')}${S.recording ? 'Stop recording' : 'Record'}</button>`}
    ${teacher() ? h`<button class="end" data-l="end">${icon('x')}End class</button>` : h`<button class="end" data-l="leave">${icon('out')}Leave</button>`}`);
}
function renderSide() {
  if (!ui) return;
  const side = $('#side', ui.root);
  if (!S.joined) { side.innerHTML = ''; return; }
  side.innerHTML = html(h`
    <div class="card"><h3>Class pulse</h3><p class="mut" style="margin:4px 0 0">${teacher() ? 'How well the class is following, anonymously.' : 'Tell your teacher how you are following. It is anonymous.'}</p>
      ${!teacher() && h`<div class="pulse">${[['Following', 1], ['Slow down', 2], ['Lost', 3]].map(([l, v]) => h`<button data-pulse="${v}" aria-pressed="false">${l}</button>`)}</div>`}
      <div class="meter"><i class="m1" style="width:0"></i><i class="m2" style="width:0"></i><i class="m3" style="width:0"></i></div><p class="mut" id="pt" style="margin:0"></p></div>
    <div class="card"><h3>Raised hands</h3><ul class="list hands" id="hands"></ul></div>
    <div class="card" id="pollc"></div>
    ${teacher() && h`<div class="card" id="boc"></div>`}
    <div class="card"><h3>Class notes</h3><ul class="list notes" id="notes"></ul>
      ${teacher() && h`<form id="nf" class="row" style="flex-wrap:nowrap;margin-top:12px"><input name="t" maxlength="400" placeholder="Add a note for everyone" aria-label="Add a note"><button class="btn sm">Add</button></form>`}</div>
    <div class="card"><h3>Chat <small class="mut" id="gn"></small></h3><div class="chat" id="chat"></div>
      <form id="cf" class="row" style="flex-wrap:nowrap"><input id="ci" maxlength="500" placeholder="Message ${S.breakout ? 'your room' : 'the class'}" aria-label="Chat message" autocomplete="off"><button class="btn">Send</button></form></div>`);
  renderPulse(S.pulse); renderHands(); renderPoll(); renderNotes(); renderChat(); renderBreakout(); markPulse();
}
function renderAll() {
  if (!ui) return;
  const box = $('#tiles', ui.root); box.innerHTML = '';
  if (tiles.size) tiles.forEach(d => place(d)); else box.innerHTML = html(h`<div class="tile ph"><span>Video starts when you join the class</span></div>`);
  renderStatus(); renderCtl(); renderSide();
}
function renderPulse(c) {
  S.pulse = c; if (!ui) return;
  const t = c[0] + c[1] + c[2];
  ui.root.querySelectorAll('.meter i').forEach((e, i) => { e.style.width = (t ? Math.round(c[i] / t * 100) : 0) + '%'; });
  const p = $('#pt', ui.root); if (p) p.textContent = t ? `${c[0]} following, ${c[1]} want it slower, ${c[2]} lost` : 'No responses yet.';
}
const markPulse = () => ui && ui.root.querySelectorAll('[data-pulse]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.pulse === S.myPulse)));
function renderHands() {
  set('#hands', S.hands.length ? S.hands.map((x, i) => h`<li><span><b>${i + 1}</b>${x.name}${S.breakout && h` <small class="mut">(${x.room})</small>`}</span>${teacher() && h`<button class="btn line sm" data-lower="${x.userId}">Lower</button>`}</li>`) : h`<li class="mut">No raised hands.</li>`);
}
function renderChat() {
  const c = ui && $('#chat', ui.root); if (!c) return;
  c.innerHTML = html(S.chat.map(m => h`<div class="msg ${m.userId === S.user.id ? 'me' : ''}"><small>${m.u}</small>${m.m}</div>`));
  c.scrollTop = c.scrollHeight;
  const g = $('#gn', ui.root); if (g) g.textContent = S.breakout ? `(${S.groupName})` : '';
}
function renderNotes() {
  set('#notes', S.notes.length ? S.notes.map(n => h`<li><span><b class="mut">${mmss(n.at - S.startedAt)}</b> ${n.text}</span></li>`) : h`<li class="mut">${teacher() ? 'Notes you add appear here and in the recap.' : 'No notes yet.'}</li>`);
}
function renderPoll() {
  const p = S.poll;
  if (!p || p.q !== S.pollQ) { S.myVote = null; S.pollQ = p ? p.q : null; }
  if (!p) {
    set('#pollc', teacher() ? h`<h3>Live poll</h3><form id="pf" class="form" style="margin-top:12px"><input name="q" placeholder="Ask a question" maxlength="200" required><textarea name="o" rows="3" placeholder="One option per line (2 to 5)" required></textarea><button class="btn">Start poll</button></form>` : h`<h3>Live poll</h3><p class="mut">No poll right now.</p>`);
    return;
  }
  set('#pollc', h`<h3>${p.q}</h3>
    ${p.options.map((o, i) => h`<button class="opt" data-vote="${i}" ${(teacher() || !p.active || S.myVote !== null) ? 'disabled' : ''}><i style="width:${p.total ? Math.round(p.counts[i] / p.total * 100) : 0}%"></i><span>${o}${S.myVote === i ? ' (your vote)' : ''}</span><span>${p.counts[i]}</span></button>`)}
    <p class="mut" style="margin:10px 0 0">${p.total} ${p.total === 1 ? 'vote' : 'votes'}${p.active ? '' : ', poll closed'}</p>
    ${teacher() && h`<div class="row" style="margin-top:10px">${p.active && h`<button class="btn line sm" data-l="pollend">Close poll</button>`}<button class="btn line sm" data-l="pollclear">Remove poll</button></div>`}`);
}
function renderBreakout() {
  if (!teacher()) return;
  const b = S.breakout;
  set('#boc', b ? h`<h3>Breakout rooms</h3><p class="mut" style="margin:4px 0 12px">Students are working in ${b.rooms.length} rooms. Visit one to join its video and chat.</p>
      <div class="row"><button class="btn sm ${S.group === 0 ? '' : 'line'}" data-bo="0">Main room</button>${b.rooms.map(r => h`<button class="btn sm ${S.group === r.id ? '' : 'line'}" data-bo="${r.id}">${r.name}</button>`)}</div>
      <form id="bm" class="row" style="flex-wrap:nowrap;margin-top:12px"><input name="m" maxlength="300" placeholder="Message to all rooms" aria-label="Message to all rooms"><button class="btn sm">Send</button></form>
      <button class="btn red sm" style="margin-top:12px" data-l="boend">Bring everyone back</button>`
    : h`<h3>Breakout rooms</h3><p class="mut" style="margin:4px 0 12px">Split students into small groups for group work. They are shuffled at random.</p>
      <form id="bf" class="row" style="flex-wrap:nowrap"><select name="n" aria-label="Number of rooms"><option>2</option><option>3</option><option>4</option><option>5</option><option>6</option></select><button class="btn sm" style="white-space:nowrap">Split into rooms</button></form>`);
}

/* ---------- UI events ---------- */
const act = {
  start: () => getSocket().emit('class:start', { classId: S.classId }, r => r.error ? toast(r.error, 'err') : join()),
  join,
  leave: () => teardown(true),
  end: async () => { if (!confirm('End the class for everyone?')) return; await stopRec(); getSocket().emit('class:end', { classId: S.classId }, r => r.error && toast(r.error, 'err')); },
  mic: () => { S.micOn = !S.micOn; S.local.getAudioTracks().forEach(t => { t.enabled = S.micOn; }); renderCtl(); },
  cam: () => { S.camOn = !S.camOn; S.local.getVideoTracks().forEach(t => { t.enabled = S.camOn; }); renderCtl(); },
  share: toggleShare,
  hand: () => getSocket().emit('hand:toggle'),
  rec: () => S.recording ? stopRec() : startRec(),
  pollend: () => getSocket().emit('poll:end'),
  pollclear: () => getSocket().emit('poll:clear'),
  boend: () => getSocket().emit('breakout:end'),
};
function bindUi(root) {
  root.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const s = getSocket();
    if (b.dataset.l) act[b.dataset.l]();
    else if (b.dataset.pulse) { S.myPulse = S.myPulse === +b.dataset.pulse ? 0 : +b.dataset.pulse; s.emit('pulse', { v: S.myPulse }); markPulse(); }
    else if (b.dataset.lower) s.emit('hand:lower', { userId: +b.dataset.lower });
    else if (b.dataset.vote) { S.myVote = +b.dataset.vote; s.emit('poll:vote', { i: S.myVote }); }
    else if (b.dataset.bo !== undefined) s.emit('breakout:visit', { group: +b.dataset.bo });
  });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const s = getSocket(), f = new FormData(e.target);
    if (e.target.id === 'cf') { const i = $('#ci', root); if (i.value.trim()) s.emit('chat', { m: i.value }); i.value = ''; }
    if (e.target.id === 'pf') s.emit('poll:start', { q: f.get('q'), options: String(f.get('o')).split('\n') });
    if (e.target.id === 'nf') { s.emit('note:add', { text: f.get('t') }); e.target.reset(); }
    if (e.target.id === 'bf') s.emit('breakout:start', { rooms: +f.get('n') }, r => r.error && toast(r.error, 'err'));
    if (e.target.id === 'bm') { s.emit('breakout:broadcast', { m: f.get('m') }); e.target.reset(); }
  });
}

/* ---------- socket events (bound once) ---------- */
function bind() {
  if (bound) return; bound = true;
  const s = getSocket();
  s.on('class:status', ({ classId, live }) => { if (classId !== S.classId || S.joined) return; S.live = live; renderCtl(); renderStatus(); notify(); });
  s.on('group:state', g => { if (!S.joined) return; S.group = g.group; S.groupName = g.name; reconcile(g.peers); renderStatus(); renderBreakout(); notify(); });
  s.on('chat:history', ({ chat }) => { S.chat = chat; renderChat(); });
  s.on('chat', m => { if (!S.joined || m.g !== S.group) return; S.chat.push(m); renderChat(); });
  s.on('signal', onSignal);
  s.on('hand:queue', list => { S.hands = list; S.handUp = list.some(x => x.userId === (S.user && S.user.id)); renderHands(); renderCtl(); });
  s.on('pulse:counts', renderPulse);
  s.on('poll:state', p => { S.poll = p; renderPoll(); });
  s.on('note', n => { S.notes.push(n); renderNotes(); });
  s.on('breakout:state', b => {
    S.breakout = b; if (!b) { S.group = 0; S.groupName = 'Main room'; }
    renderStatus(); renderBreakout(); renderChat();
    toast(b ? (teacher() ? 'Breakout rooms started.' : 'Breakout rooms started. You have been placed in a room.') : 'Breakout rooms closed. Everyone is back in the main room.');
  });
  s.on('breakout:message', ({ m, from }) => toast(`${from}: ${m}`));
  s.on('class:ended', () => { if (!S.joined) return; toast('The class has ended.'); S.live = null; teardown(false); });
  s.on('disconnect', () => { if (S.joined) { toast('Connection lost. Join the class again.', 'err'); S.live = null; teardown(false); } });
  window.addEventListener('beforeunload', () => { if (S.joined) s.emit('class:leave'); });
  setInterval(() => { const t = ui && $('#lt', ui.root); if (t && S.live) t.textContent = clock(Date.now() - S.live.startedAt); }, 1000);
}

/* ---------- public API ---------- */
export const live = {
  get joined() { return S.joined; },
  get classId() { return S.classId; },
  get title() { return S.cls && S.cls.title; },
  get startedAt() { return S.startedAt; },
  subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  leave: () => teardown(true),
  mount(root, cls, user) {
    bind();
    if (S.joined && S.classId !== cls.id) { toast(`You left ${S.cls.title}.`); teardown(true); }
    if (S.classId !== cls.id) S = Object.assign(fresh(), { classId: cls.id, cls, user, live: cls.live });
    S.cls = cls; S.user = user;
    ui = { root };
    root.innerHTML = html(h`
      <div class="row sp"><div><h1>${cls.title}</h1><p class="sub" id="lsub"></p></div><div id="lstat"></div></div>
      <div class="live"><div><div class="stage"><div class="tiles" id="tiles"></div><div class="ctl" id="ctl"></div></div></div><aside id="side"></aside></div>`);
    bindUi(root); renderAll();
    const s = getSocket();
    s.emit('class:watch', { classId: cls.id }, r => { if (!S.joined && r && !r.error) { S.live = r.live; renderCtl(); renderStatus(); notify(); } });
  },
  unmount() { tiles.forEach(d => { holder.append(d); const v = $('video', d); if (v && v.srcObject) v.play().catch(() => {}); }); ui = null; },
};
