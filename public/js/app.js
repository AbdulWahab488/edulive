import { api } from './api.js';
import { h, html, $, $$, toast, initial, time, date, dateTime, clock, icon } from './ui.js';
import { live, getSocket } from './live.js';

const root = $('#root');
let user = null, demo = false, needCode = false, noteCount = 0, wired = false, classes = [], ticker = null, token = 0, authMode = 'login', tabNow = 'dashboard', resetToken = null;

/* ---------- boot + routing ---------- */
(async function boot() {
  try { user = (await api('/me')).user; const cfg = await api('/config'); demo = cfg.demo; needCode = cfg.teacherCode; } catch (_) {}
  const m = location.hash.match(/^#\/reset-password\?token=([^&]+)/);
  if (m && !user) { authMode = 'reset'; resetToken = decodeURIComponent(m[1]); }
  window.addEventListener('hashchange', route);
  route();
})();

function cleanup() { live.unmount(); clearInterval(ticker); }

async function route() {
  cleanup();
  const rm = location.hash.match(/^#\/reset-password\?token=([^&]+)/);
  if (rm) { authMode = 'reset'; resetToken = decodeURIComponent(rm[1]); }
  if (!user) return renderAuth();
  const my = ++token;
  try { classes = (await api('/classes')).classes; } catch (e) { if (e.status === 401) { user = null; return renderAuth(); } throw e; }
  if (my !== token) return;
  wire(); watchAll();
  if (location.hash === '#/reminders') { document.title = 'Reminders | EduLive'; const main = $('main', shell(null, 'reminders')); await remindersView(main); return; }
  const m = location.hash.match(/^#\/c\/(\d+)\/(\w+)/);
  if (!m) { document.title = 'Your classes | EduLive'; $('main', shell(null, 'classes')).innerHTML = html(classesView()); return; }
  const c = classes.find(x => x.id === +m[1]), tab = m[2];
  if (!c || !views[tab]) { location.hash = '#/classes'; return; }
  tabNow = tab; document.title = `${c.title} | EduLive`;
  const main = $('main', shell(c, tab));
  main.innerHTML = '<p class="mut">Loading...</p>';
  try { await views[tab](c, main, my); } catch (e) { if (my === token) main.innerHTML = html(h`<div class="card empty">${e.message}</div>`); }
}

function shell(c, tab) {
  const teacher = user.role === 'teacher';
  const tabs = [['dashboard', 'home', 'Dashboard'], ['live', 'video', 'Live class'], ['attendance', 'cal', 'Attendance'], ['quizzes', 'edit', 'Quizzes'], ['assignments', 'file', 'Assignments'], ['recaps', 'play', 'Recaps'], ['leaderboard', 'trophy', 'Leaderboard'], ['grades', 'chart', 'Gradebook'], ...(teacher ? [['analytics', 'users', 'Analytics']] : [])];
  root.innerHTML = html(h`<div class="shell"><aside class="side"><div class="logo"><b>E</b>EduLive</div>
    ${classes.length > 0 && h`<select id="cs" aria-label="Choose class">${!c && h`<option value="">Choose a class</option>`}${classes.map(k => h`<option value="${k.id}" ${c && k.id === c.id ? 'selected' : ''}>${k.title}</option>`)}</select>`}
    <a class="nav" href="#/classes" aria-current="${!c ? 'page' : 'false'}">${icon('grid')}Classes</a>
    ${c && tabs.map(([k, i, l]) => h`<a class="nav" href="#/c/${c.id}/${k}" aria-current="${tab === k ? 'page' : 'false'}">${icon(i)}${l}</a>`)}
    <a class="nav" href="#/reminders" aria-current="${tab === 'reminders' ? 'page' : 'false'}">${icon('bell')}Reminders${noteCount > 0 && h`<span class="badge">${noteCount}</span>`}</a>
    <div class="who"><div class="av">${initial(user.name)}</div><div>${user.name}<small>${user.role}</small></div><button data-act="logout" aria-label="Sign out">${icon('out')}</button></div></aside>
    <main></main></div><div class="livebar" id="livebar" hidden></div>`);
  updateBar();
  return root;
}

/* ---------- auth ---------- */
const pwField = (name, label, auto, extra) => h`<label>${label}<span class="pwwrap"><input name="${name}" type="password" autocomplete="${auto}" required ${extra || ''}><button type="button" class="pweye" data-act="togglePw" aria-label="Show password">${icon('eye')}</button></span></label>`;

function renderAuth() {
  document.title = 'Sign in | EduLive';
  const mode = authMode;
  let body;
  if (mode === 'forgot') {
    body = h`<form class="form" data-form="forgot"><h3 style="margin:0">Reset your password</h3><p class="mut" style="margin:0 0 4px">Enter your account email. If it exists, we will send a reset link.</p>
      <label>Email<input name="email" type="email" autocomplete="email" required></label>
      <button class="btn">Send reset link</button><button type="button" class="btn line" data-act="mode" data-mode="login">Back to sign in</button></form>`;
  } else if (mode === 'reset') {
    body = h`<form class="form" data-form="reset"><h3 style="margin:0">Choose a new password</h3>
      ${pwField('password', 'New password', 'new-password', 'minlength="8"')}<small class="mut" style="margin-top:-8px">At least 8 characters.</small>
      <button class="btn">Set new password</button></form>`;
  } else {
    const reg = mode === 'register';
    body = h`<div class="tabs" role="tablist"><button role="tab" data-act="mode" data-mode="login" aria-selected="${String(!reg)}">Sign in</button><button role="tab" data-act="mode" data-mode="register" aria-selected="${String(reg)}">Create account</button></div>
      <form class="form" data-form="${reg ? 'register' : 'login'}">
        ${reg && h`<label>Full name<input name="name" autocomplete="name" required minlength="2" maxlength="60"></label>`}
        <label>Email<input name="email" type="email" autocomplete="email" required></label>
        ${pwField('password', 'Password', reg ? 'new-password' : 'current-password', reg ? 'minlength="8"' : '')}
        ${reg && h`<small class="mut" style="margin-top:-8px">At least 8 characters.</small>`}
        ${!reg && h`<button type="button" class="linklike" data-act="mode" data-mode="forgot">Forgot password?</button>`}
        ${reg && h`<label>I am a<select name="role"><option value="student">Student</option><option value="teacher">Teacher</option></select></label>`}
        ${reg && needCode && h`<label>Teacher access code<input name="teacherCode" autocomplete="off"><small class="mut">Only needed if you sign up as a teacher.</small></label>`}
        ${reg && h`<input name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px">`}
        <button class="btn">${reg ? 'Create account' : 'Sign in'}</button>
      </form>`;
  }
  root.innerHTML = html(h`<div class="auth"><section class="auth-art"><div class="logo"><b>E</b>EduLive</div>
    <div><h1>Your classroom, wherever you are.</h1><p>Live video classes, automatic attendance, quizzes and assignments in one calm place.</p></div>
    <p>Built for universities and schools.</p></section>
    <section class="auth-form"><div class="auth-card">${body}</div></section></div>`);
}

/* ---------- views ---------- */
const dueTag = d => { const n = Math.ceil((new Date(d + 'T23:59:59') - Date.now()) / 864e5); return n < 0 ? ['Overdue', 'bad'] : n === 0 ? ['Today', 'bad'] : n === 1 ? ['Tomorrow', 'bad'] : [date(d + 'T00:00'), '']; };
const fileRow = (kind, id, name, type) => h`<div class="frow">${icon('file')}<b>${name}</b><span class="row" style="margin-left:auto"><a class="btn line sm" href="/api/files/${kind}/${id}" target="_blank" rel="noopener">View</a><a class="btn line sm" href="/api/files/${kind}/${id}?dl=1">Download</a></span></div>`;
const bar = p => h`<div class="bar"><i style="width:${p}%"></i></div>`;

function classesView() {
  const teacher = user.role === 'teacher';
  return h`<div class="view"><h1>Your classes</h1><p class="sub">${classes.length ? 'Pick a class to open its dashboard.' : teacher ? 'Create your first class to get started.' : 'Ask your teacher for a class code to join.'}</p>
    <div class="grid" style="margin-bottom:22px">${classes.map(c => h`<div class="card"><div class="row sp"><h3>${c.title}</h3>${c.live ? h`<span class="pill bad">Live</span>` : ''}</div>
      <p class="mut">${c.teacher}, ${c.students} ${c.students === 1 ? 'student' : 'students'}</p>
      <a class="btn" href="#/c/${c.id}/dashboard">Open class</a></div>`)}</div>
    <div class="card" style="max-width:520px"><h3>${teacher ? 'Create a class' : 'Join a class'}</h3>
      <form class="form" data-form="${teacher ? 'createClass' : 'joinClass'}" style="margin-top:14px">
        <label>${teacher ? 'Class name' : 'Class code'}<input name="${teacher ? 'title' : 'code'}" required maxlength="80" placeholder="${teacher ? 'e.g. Web Technologies, Section A' : 'e.g. WEB101'}"></label>
        <button class="btn">${teacher ? 'Create class' : 'Join class'}</button></form></div></div>`;
}

const views = {
  async dashboard(c, el, my) {
    const teacher = user.role === 'teacher';
    const [asg, gr, extra] = await Promise.all([api(`/classes/${c.id}/assignments`), api(`/classes/${c.id}/grades`), teacher ? api(`/classes/${c.id}/analytics`) : api(`/classes/${c.id}/streak`)]);
    if (my !== token) return;
    const due = asg.assignments.filter(a => a.due && !(teacher ? false : a.mine)).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 4);
    const toGrade = teacher ? asg.assignments.reduce((n, a) => n + a.submissions.filter(s => s.marks == null).length, 0) : 0;
    const recent = gr.rows.slice(0, 5).reverse();
    el.innerHTML = html(h`<div class="view"><h1>${c.title}</h1><p class="sub">Taught by ${c.teacher}</p>
      <div class="hero"><div><span class="air ${c.live ? '' : 'off'}"><span class="dot"></span>${c.live ? 'On air' : 'Offline'}</span>
        <h2>${c.live ? 'Class is live right now' : teacher ? 'Ready when you are' : 'No class is running'}</h2>
        <p>${c.live ? 'Joining on time keeps you marked Present.' : teacher ? 'Start a live class and students can join the moment it begins.' : 'Open the Live class tab. It switches on as soon as your teacher starts.'}</p>
        <div class="row" style="margin-top:18px"><a class="btn sand" href="#/c/${c.id}/live">${c.live ? 'Join class' : teacher ? 'Start a class' : 'Open live class'}</a></div></div>
        ${c.live && h`<div><div class="timer" id="tm">${clock(Date.now() - c.live.startedAt)}</div><p>since class started</p></div>`}</div>
      <div class="grid">
        ${teacher ? h`
          <div class="card"><h3>Class code</h3><p class="mut" style="margin:0">Students join with this code.</p><div class="code">${c.code}</div><p class="mut" style="margin:0">${c.students} enrolled</p></div>
          <div class="card"><h3>Needs attention</h3>${extra.atRisk ? h`<ul class="list">${extra.students.filter(s => s.reasons.length).map(s => h`<li><div>${s.name}<small>${s.reasons.join(', ')}</small></div><span class="pill bad">At risk</span></li>`)}</ul>` : h`<p class="mut">Nobody is at risk right now.</p>`}</div>
          <div class="card"><h3>To grade</h3><div class="timer" style="color:var(--ink)">${toGrade}</div><p class="mut" style="margin:0 0 12px">ungraded submissions</p><a class="btn line sm" href="#/c/${c.id}/assignments">Open assignments</a></div>` : h`
          <div class="card"><h3>Attendance streak</h3><p class="mut" style="margin:4px 0 14px">Your last ${extra.days.length || 'few'} classes.</p>
            ${extra.days.length ? h`<div class="streak">${extra.days.map(d => h`<i class="${d}" title="${d}"></i>`)}</div><div class="key"><span>Present</span><span class="kl">Late</span><span class="ka">Absent</span></div>` : h`<p class="mut">Your streak starts after your first class.</p>`}</div>
          <div class="card"><h3>Due soon</h3>${due.length ? h`<ul class="list">${due.map(a => { const [t, k] = dueTag(a.due); return h`<li><div>${a.title}<small>${a.max} marks</small></div><span class="pill ${k}">${t}</span></li>`; })}</ul>` : h`<p class="mut">Nothing due. Nice work.</p>`}</div>
          <div class="card"><h3>Recent scores</h3>${recent.length ? h`<div class="bars">${recent.map(r => h`<div style="height:${Math.max(r.pct, 6)}%" title="${r.title}"><span>${r.pct}</span></div>`)}</div>` : h`<p class="mut">Scores appear after your first quiz or graded assignment.</p>`}</div>`}
      </div></div>`);
    if (c.live) ticker = setInterval(() => { const t = $('#tm'); if (t) t.textContent = clock(Date.now() - c.live.startedAt); }, 1000);
  },

  async live(c, el) { live.mount(el, c, user); },

  async attendance(c, el, my) {
    const { rows } = await api(`/classes/${c.id}/attendance`); if (my !== token) return;
    const teacher = user.role === 'teacher'; let f = 'all';
    const draw = () => {
      const list = rows.filter(r => f === 'all' || r.status === f);
      el.innerHTML = html(h`<div class="view"><div class="row sp"><div><h1>Attendance</h1><p class="sub">Marked automatically when ${teacher ? 'students join' : 'you join'} a live class. Joining after 5 minutes counts as Late.</p></div>
        <div class="row"><select id="af" aria-label="Filter by status" style="width:auto">${['all', 'Present', 'Late'].map(o => h`<option value="${o}" ${o === f ? 'selected' : ''}>${o === 'all' ? 'All statuses' : o}</option>`)}</select>
        ${teacher && h`<a class="btn line" href="/api/classes/${c.id}/attendance.csv">Download CSV</a>`}</div></div>
        <div class="card">${list.length ? h`<div class="scroll"><table><tr>${teacher && h`<th>Student</th>`}<th>Date</th><th>Joined</th><th>Left</th><th>Minutes</th><th>Status</th></tr>
        ${list.map(r => h`<tr>${teacher && h`<td>${r.name}</td>`}<td>${date(r.started_at)}</td><td>${time(r.joined_at)}</td><td>${r.left_at ? time(r.left_at) : 'In class'}</td><td>${r.left_at ? Math.max(1, Math.round((r.left_at - r.joined_at) / 6e4)) : '-'}</td><td><span class="pill ${r.status === 'Late' ? 'late' : 'ok'}">${r.status}</span></td></tr>`)}</table></div>`
        : h`<div class="empty">No records yet. Join a live class and you will be marked automatically.</div>`}</div></div>`);
      $('#af').onchange = e => { f = e.target.value; draw(); };
    };
    draw();
  },

  async quizzes(c, el, my) {
    const { quizzes } = await api(`/classes/${c.id}/quizzes`); if (my !== token) return;
    const teacher = user.role === 'teacher';
    const result = z => h`<div class="result"><b>Score: ${z.result.score}/${z.result.total} (${Math.round(z.result.score / z.result.total * 100)}%)</b>
      ${z.questions.map((q, i) => h`<div class="q"><b>${i + 1}. ${q.q}</b>${q.o.map((o, j) => h`<label class="${j === q.a ? 'right' : j === z.result.answers[i] ? 'wrong' : ''}">${o}${j === q.a ? ' (correct)' : j === z.result.answers[i] ? ' (your answer)' : ''}</label>`)}</div>`)}</div>`;
    el.innerHTML = html(h`<div class="view"><h1>Quizzes</h1><p class="sub">${teacher ? 'Create quizzes. Answers are graded on the server and shown to students after they submit.' : 'Each quiz can be taken once. You see the right answers after submitting.'}</p>
      ${teacher && h`<div class="card"><h3>New quiz</h3><form class="form" data-form="newQuiz" style="margin-top:14px"><label>Title<input name="title" required maxlength="80"></label><div id="qbs">${qBlock(0)}${qBlock(1)}</div>
        <div class="row"><button type="button" class="btn line" data-act="addQ">Add question</button><button class="btn">Publish quiz</button></div></form></div>`}
      ${quizzes.length ? quizzes.map(z => h`<div class="card"><div class="row sp"><h3>${z.title}</h3>${teacher ? h`<span class="row"><span class="pill">${z.count} questions, ${z.submissions} submitted</span><button class="btn line sm" data-act="delQuiz" data-id="${z.id}">Delete</button></span>` : z.result ? h`<span class="pill ok">Done</span>` : h`<span class="pill">${z.count} questions</span>`}</div>
        ${teacher ? '' : z.result ? result(z) : h`<form data-form="takeQuiz" data-id="${z.id}" data-count="${z.count}">${z.questions.map((q, i) => h`<div class="q"><b>${i + 1}. ${q.q}</b>${q.o.map((o, j) => h`<label><input type="radio" name="q${i}" value="${j}">${o}</label>`)}</div>`)}<button class="btn">Submit quiz</button></form>`}</div>`)
      : h`<div class="card empty">${teacher ? 'No quizzes yet. Create one above.' : 'Your teacher has not published a quiz yet.'}</div>`}</div>`);
  },

  async assignments(c, el, my) {
    const { assignments } = await api(`/classes/${c.id}/assignments`); if (my !== token) return;
    const teacher = user.role === 'teacher';
    const subs = a => a.submissions.length ? h`<div class="scroll"><table><tr><th>Student</th><th>Work</th><th>Submitted</th><th>Marks / ${a.max}</th><th>Feedback</th><th></th></tr>
      ${a.submissions.map(s => h`<tr><td>${s.user}</td><td><span class="row"><a class="btn line sm" href="/api/files/submission/${s.id}" target="_blank" rel="noopener">View</a><a class="btn line sm" href="/api/files/submission/${s.id}?dl=1">Download</a></span></td>
        <td>${dateTime(s.submittedAt)}<small class="mut">Attempt ${s.attempts}</small>${s.late && h`<span class="pill late">Late</span>`}</td>
        <td><input form="g${s.id}" name="marks" type="number" min="0" max="${a.max}" step="0.5" value="${s.marks ?? ''}" style="width:90px" required aria-label="Marks"></td>
        <td><input form="g${s.id}" name="feedback" value="${s.feedback || ''}" maxlength="500" placeholder="Feedback" aria-label="Feedback"></td>
        <td><button class="btn sm" form="g${s.id}">Save</button></td></tr>`)}</table>${a.submissions.map(s => h`<form id="g${s.id}" data-form="grade" data-id="${s.id}"></form>`)}</div>` : h`<div class="empty">No submissions yet.</div>`;
    const mine = a => { const s = a.mine, over = a.due && Date.now() > new Date(a.due + 'T23:59:59');
      return h`<div class="row sp" style="margin-top:16px"><b>Your submission</b>${!s ? h`<span class="pill bad">Not submitted</span>` : s.marks != null ? h`<span class="pill ok">Graded ${s.marks}/${a.max}</span>` : h`<span class="pill">Submitted, attempt ${s.attempts}</span>`}</div>
      ${s && fileRow('submission', s.id, s.file, s.type)}${s && s.feedback ? h`<p class="result"><b>Teacher feedback:</b> ${s.feedback}</p>` : ''}${over ? h`<p class="no">The due date has passed. Late work is flagged.</p>` : ''}
      <form class="form cols" data-form="submitAsg" data-id="${a.id}" style="margin-top:12px"><input type="file" name="file" accept="application/pdf,image/*" required aria-label="Your file"><button class="btn">${s ? 'Resubmit work' : 'Submit work'}</button></form>`; };
    el.innerHTML = html(h`<div class="view"><h1>Assignments</h1><p class="sub">${teacher ? 'Publish a brief as a PDF or image. Students upload their work and you mark it here.' : 'Download the brief, then upload your finished work as a PDF or image (max 8 MB).'}</p>
      ${teacher && h`<div class="card"><h3>Publish an assignment</h3><form class="form" data-form="newAsg" style="margin-top:14px"><div class="form cols"><label>Title<input name="title" required maxlength="100"></label><label>Maximum marks<input name="max" type="number" min="1" max="1000" value="100"></label><label>Due date<input name="due" type="date"></label></div>
        <label>Instructions<textarea name="description" rows="2" maxlength="1000"></textarea></label><label>Brief file (optional)<input type="file" name="file" accept="application/pdf,image/*"></label><button class="btn" style="justify-self:start">Publish</button></form></div>`}
      ${assignments.length ? assignments.map(a => h`<div class="card"><div class="row sp"><h3>${a.title}</h3><span class="row">${a.due && (() => { const [t, k] = dueTag(a.due); return h`<span class="pill ${k}">Due ${t}</span>`; })()}<span class="pill">${a.max} marks</span>${teacher && h`<button class="btn line sm" data-act="delAsg" data-id="${a.id}">Delete</button>`}</span></div>
        ${a.description && h`<p class="mut">${a.description}</p>`}${a.file && fileRow('assignment', a.id, a.file.name, a.file.type)}
        ${teacher ? h`<h3 style="margin:18px 0 8px">Submissions</h3>${subs(a)}` : mine(a)}</div>`) : h`<div class="card empty">${teacher ? 'Nothing published yet. Use the form above.' : 'Your teacher has not published an assignment yet.'}</div>`}</div>`);
  },

  async leaderboard(c, el, my) {
    const { rows, you } = await api(`/classes/${c.id}/leaderboard`); if (my !== token) return;
    const teacher = user.role === 'teacher', top = teacher ? rows : rows.filter(r => r.rank <= 10 || r.id === you);
    el.innerHTML = html(h`<div class="view"><h1>Leaderboard</h1><p class="sub">Each class attended earns 10 points (5 if late). Every quiz or marked assignment earns up to 20 points, based on your score.</p>
      <div class="card">${top.length ? h`<div class="scroll"><table><tr><th>#</th><th>Student</th><th>Badges</th><th>Attendance</th><th>Scores</th><th>Points</th></tr>
      ${top.map(r => h`<tr ${r.id === you ? 'style="background:var(--soft)"' : ''}><td><b>${r.rank}</b></td><td>${r.name}${r.id === you ? ' (you)' : ''}</td><td>${r.badges.length ? r.badges.map(b => h`<span class="pill ok" title="${b.desc}" style="margin:2px">${b.label}</span>`) : h`<span class="mut">None yet</span>`}</td><td>${r.attPts}</td><td>${r.scorePts}</td><td><b>${r.points}</b></td></tr>`)}</table></div>` : h`<div class="empty">No students yet.</div>`}</div></div>`);
  },

  async recaps(c, el, my) {
    const { recaps } = await api(`/classes/${c.id}/recaps`); if (my !== token) return;
    const teacher = user.role === 'teacher', mm = ms => clock(ms).replace(/^00:/, '');
    const seekFor = (rc, n) => { const r = [...rc.recordings].reverse().find(x => x.startedAt <= n.at); return r && { rec: r.id, t: Math.max(0, (n.at - r.startedAt) / 1000) }; };
    el.innerHTML = html(h`<div class="view"><h1>Recaps</h1><p class="sub">Summary, notes and recording of every past class. The summary is generated automatically from notes, polls and chat (no AI involved).</p>
      ${recaps.length ? recaps.map(rc => { const s = rc.summary; return h`<div class="card"><div class="row sp"><h3>${dateTime(rc.startedAt)}</h3><span class="row">${s && h`<span class="pill">${mm(s.durationMs)} long</span>`}${!teacher && h`<span class="pill ${rc.myStatus === 'Absent' ? 'bad' : rc.myStatus === 'Late' ? 'late' : 'ok'}">You: ${rc.myStatus}</span>`}</span></div>
        ${s ? h`<p class="mut">${s.present + s.late} of ${s.enrolled} students attended${s.late ? ` (${s.late} late)` : ''}. Peak ${s.peak} in the room, ${s.handsRaised} hands raised${s.breakouts ? `, breakout rooms used` : ''}.</p>
          ${s.topics.length ? h`<div style="margin:8px 0">${s.topics.map(x => h`<span class="pill" style="margin:2px">${x}</span>`)}</div>` : ''}
          ${s.polls.length ? h`<h3 style="margin:14px 0 6px">Polls</h3>${s.polls.map(p => h`<p style="margin:4px 0"><b>${p.q}</b> ${p.options.map((o, i) => h`<span class="pill" style="margin:2px">${o}: ${p.counts[i]}</span>`)}</p>`)}` : ''}
          ${s.questions.length ? h`<h3 style="margin:14px 0 6px">Questions asked in chat</h3><ul class="list">${s.questions.map(q => h`<li>${q}</li>`)}</ul>` : ''}` : h`<p class="mut">No summary was saved for this class.</p>`}
        ${rc.notes.length ? h`<h3 style="margin:14px 0 6px">Notes</h3><ul class="list">${rc.notes.map(n => { const k = seekFor(rc, n); return h`<li><span><b class="mut">${mm(n.at - rc.startedAt)}</b> ${n.text}</span>${k && h`<button class="btn line sm" data-act="seek" data-rec="${k.rec}" data-t="${k.t}">Jump to video</button>`}</li>`; })}</ul>` : ''}
        ${rc.recordings.map((r, i) => h`<div style="margin-top:14px"><div class="row sp"><b>Recording${rc.recordings.length > 1 ? ' part ' + (i + 1) : ''} (${(r.size / 1048576).toFixed(1)} MB)</b>${teacher && h`<button class="btn line sm" data-act="delRec" data-id="${r.id}">Delete</button>`}</div><video id="rv${r.id}" controls preload="metadata" src="/api/files/recording/${r.id}" style="width:100%;border-radius:12px;margin-top:8px;background:#142A1D"></video></div>`)}</div>`; })
      : h`<div class="card empty">No finished classes yet. Recaps appear here after a live class ends.</div>`}</div>`);
  },

  async grades(c, el, my) {
    const { rows } = await api(`/classes/${c.id}/grades`); if (my !== token) return;
    const teacher = user.role === 'teacher', avg = rows.length ? Math.round(rows.reduce((t, r) => t + r.pct, 0) / rows.length) : 0;
    el.innerHTML = html(h`<div class="view"><div class="row sp"><div><h1>Gradebook</h1><p class="sub">Quiz scores and marked assignments in one place.</p></div>${teacher && h`<a class="btn line" href="/api/classes/${c.id}/grades.csv">Download CSV</a>`}</div>
      <div class="grid" style="margin-bottom:18px"><div class="card"><h3>Graded items</h3><div class="timer" style="color:var(--ink)">${rows.length}</div></div><div class="card"><h3>${teacher ? 'Class average' : 'Your average'}</h3><div class="timer" style="color:var(--ink)">${avg}%</div></div></div>
      <div class="card">${rows.length ? h`<div class="scroll"><table><tr>${teacher && h`<th>Student</th>`}<th>Type</th><th>Title</th><th>Score</th><th>Progress</th><th>Date</th></tr>
      ${rows.map(r => h`<tr>${teacher && h`<td>${r.user}</td>`}<td>${r.type}</td><td>${r.title}</td><td>${r.score}/${r.total}</td><td>${bar(r.pct)}</td><td>${date(r.time)}</td></tr>`)}</table></div>` : h`<div class="empty">Nothing here yet. Take a quiz or submit an assignment to see results.</div>`}</div></div>`);
  },

  async analytics(c, el, my) {
    if (user.role !== 'teacher') { location.hash = `#/c/${c.id}/dashboard`; return; }
    const [d, log] = await Promise.all([api(`/classes/${c.id}/analytics`), api('/audit')]); if (my !== token) return;
    el.innerHTML = html(h`<div class="view"><h1>Analytics</h1><p class="sub">${d.held} ${d.held === 1 ? 'class' : 'classes'} held. Students are flagged when attendance drops below 75% or their average is under 50%.</p>
      <div class="card">${d.students.length ? h`<div class="scroll"><table><tr><th>Student</th><th>Attendance</th><th>Average</th><th>Graded</th><th>Status</th></tr>
      ${d.students.map(s => h`<tr><td>${s.name}</td><td>${s.attendance === null ? '-' : h`<span class="row" style="flex-wrap:nowrap">${s.attendance}%${bar(s.attendance)}</span>`}</td><td>${s.average === null ? '-' : s.average + '%'}</td><td>${s.graded}</td><td>${s.reasons.length ? h`<span class="pill bad" title="${s.reasons.join(', ')}">At risk</span>` : h`<span class="pill ok">On track</span>`}</td></tr>`)}</table></div>` : h`<div class="empty">No students have joined this class yet. Share the code ${c.code}.</div>`}</div>
      <h3 style="margin:24px 0 10px">Activity log</h3><div class="card">${log.rows.length ? h`<div class="scroll"><table><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr>${log.rows.map(r => h`<tr><td>${dateTime(r.at)}</td><td>${r.name || 'Unknown'}</td><td>${r.action}</td><td>${r.detail}</td></tr>`)}</table></div>` : h`<div class="empty">Nothing logged yet.</div>`}</div></div>`);
  },
};

const qBlock = i => h`<div class="qb"><label>Question ${i + 1}<input name="q" required maxlength="300"></label>
  <div class="form cols">${[0, 1, 2, 3].map(k => h`<label>Option ${'ABCD'[k]}<input name="o${k}" ${k < 2 ? 'required' : ''} maxlength="150"></label>`)}</div>
  <label>Correct answer<select name="a">${[0, 1, 2, 3].map(k => h`<option value="${k}">${'ABCD'[k]}</option>`)}</select></label></div>`;

/* ---------- forms ---------- */
const val = (f, n) => f.elements[n].value.trim();
const forms = {
  async login(f) { user = (await api('/auth/login', { method: 'POST', body: { email: val(f, 'email'), password: f.elements.password.value } })).user; location.hash = '#/classes'; route(); },
  async register(f) { user = (await api('/auth/register', { method: 'POST', body: { name: val(f, 'name'), email: val(f, 'email'), password: f.elements.password.value, role: f.elements.role.value, teacherCode: f.elements.teacherCode ? f.elements.teacherCode.value : '', website: f.elements.website.value } })).user; location.hash = '#/classes'; route(); },
  async forgot(f) {
    const r = await api('/auth/forgot', { method: 'POST', body: { email: val(f, 'email') } });
    toast(r.devLink ? 'No email server is configured here, so the reset link was printed to the server console/logs.' : 'If that email exists, a reset link has been sent.');
    if (r.devLink) console.log('Password reset link:', r.devLink);
    authMode = 'login'; renderAuth();
  },
  async reset(f) {
    await api('/auth/reset', { method: 'POST', body: { token: resetToken, password: f.elements.password.value } });
    resetToken = null; authMode = 'login'; renderAuth(); location.hash = '';
    toast('Password updated. Sign in with your new password.');
  },
  async createClass(f) { const r = await api('/classes', { method: 'POST', body: { title: val(f, 'title') } }); toast(`Class created. Student code: ${r.code}`); location.hash = `#/c/${r.id}/dashboard`; },
  async joinClass(f) { const r = await api('/classes/join', { method: 'POST', body: { code: val(f, 'code') } }); toast('You joined the class'); location.hash = `#/c/${r.id}/dashboard`; },
  async newQuiz(f) {
    const questions = $$('.qb', f).map(b => { const all = [0, 1, 2, 3].map(k => [k, $(`[name=o${k}]`, b).value.trim()]).filter(x => x[1]); return { q: $('[name=q]', b).value.trim(), o: all.map(x => x[1]), a: all.findIndex(x => x[0] === +$('[name=a]', b).value) }; });
    await api(`/classes/${cid()}/quizzes`, { method: 'POST', body: { title: val(f, 'title'), questions } }); toast('Quiz published'); route();
  },
  async takeQuiz(f) {
    const answers = Array.from({ length: +f.dataset.count }, (_, i) => { const c = $(`input[name=q${i}]:checked`, f); return c ? +c.value : -1; });
    if (answers.includes(-1) && !confirm('Some questions are unanswered. Submit anyway?')) return;
    const r = await api(`/quizzes/${f.dataset.id}/submit`, { method: 'POST', body: { answers } }); toast(`Quiz graded: ${r.score}/${r.total}`); route();
  },
  async newAsg(f) { await api(`/classes/${cid()}/assignments`, { method: 'POST', form: new FormData(f) }); toast('Assignment published'); route(); },
  async submitAsg(f) { const r = await api(`/assignments/${f.dataset.id}/submit`, { method: 'POST', form: new FormData(f) }); toast(r.resubmitted ? 'Resubmitted. Your teacher will mark it again.' : 'Work submitted'); route(); },
  async grade(f) { const d = new FormData(f); await api(`/submissions/${f.dataset.id}/grade`, { method: 'POST', body: { marks: d.get('marks'), feedback: d.get('feedback') } }); toast('Marks saved'); route(); },
};
const cid = () => location.hash.match(/#\/c\/(\d+)/)[1];

document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-form]'); if (!f) return;
  e.preventDefault();
  const btns = $$('button:not([type=button])', f).concat($$(`button[form="${f.id}"]`)); btns.forEach(b => { b.disabled = true; });
  try { await forms[f.dataset.form](f); } catch (err) { toast(err.message, 'err'); } finally { btns.forEach(b => { b.disabled = false; }); }
});

const acts = {
  mode: b => { authMode = b.dataset.mode; renderAuth(); },
  togglePw: b => { const i = b.previousElementSibling, show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); b.innerHTML = html(icon(show ? 'eyeoff' : 'eye')); },
  seek: b => { const v = $('#rv' + b.dataset.rec); if (v) { v.currentTime = +b.dataset.t; v.play().catch(() => {}); v.scrollIntoView({ block: 'center', behavior: 'smooth' }); } },
  async delRec(b) { if (confirm('Delete this recording?')) { await api(`/recordings/${b.dataset.id}`, { method: 'DELETE' }); toast('Recording deleted'); route(); } },
  leaveLive: () => live.leave(),
  async enableNotifs() { if ('Notification' in window) { await Notification.requestPermission(); route(); } },
  async logout() {
    await live.leave(); await api('/auth/logout', { method: 'POST' }).catch(() => {}); user = null; location.hash = ''; route(); },
  addQ: b => { const box = $('#qbs'); box.insertAdjacentHTML('beforeend', html(qBlock(box.children.length))); },
  async delQuiz(b) { if (confirm('Delete this quiz and all results?')) { await api(`/quizzes/${b.dataset.id}`, { method: 'DELETE' }); toast('Quiz deleted'); route(); } },
  async delAsg(b) { if (confirm('Delete this assignment and all submissions?')) { await api(`/assignments/${b.dataset.id}`, { method: 'DELETE' }); toast('Assignment deleted'); route(); } },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || !acts[b.dataset.act]) return;
  try { await acts[b.dataset.act](b); } catch (err) { toast(err.message, 'err'); }
});
document.addEventListener('change', e => { if (e.target.id === 'cs') location.hash = e.target.value ? `#/c/${e.target.value}/${tabNow}` : '#/classes'; });

/* ---------- live bar, reminders, global class alerts ---------- */
function updateBar() {
  const b = $('#livebar'); if (!b) return;
  const on = live.joined && !location.hash.startsWith(`#/c/${live.classId}/live`);
  b.hidden = !on; if (!on) return;
  b.innerHTML = html(h`<span class="dot"></span><b>In class: ${live.title}</b><span id="lbt">${clock(Date.now() - live.startedAt)}</span><a class="btn sand sm" href="#/c/${live.classId}/live">Return</a><button class="btn red sm" data-act="leaveLive">Leave</button>`);
}
setInterval(() => { const e = $('#lbt'); if (e && live.joined) e.textContent = clock(Date.now() - live.startedAt); }, 1000);
live.subscribe(updateBar);
window.addEventListener('hashchange', updateBar);
window.addEventListener('edu:unauth', () => { if (user) { user = null; toast('Your session expired. Please sign in again.', 'err'); renderAuth(); } });

const seen = new Set(JSON.parse(localStorage.getItem('edu_seen') || '[]'));
function browserNotify(title, body, href) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body }); n.onclick = () => { window.focus(); location.hash = href; n.close(); };
}
async function pollNotes() {
  if (!user) return;
  try {
    const { items } = await api('/notifications'); noteCount = items.length;
    const nb = $('.nav .badge'), rn = $('a[href="#/reminders"]'); if (nb) nb.textContent = noteCount; else if (noteCount && rn) rn.insertAdjacentHTML('beforeend', `<span class="badge">${noteCount}</span>`);
    items.filter(i => i.urgent && !seen.has(i.id)).forEach(i => { seen.add(i.id); toast(i.title, '', i.href); browserNotify(i.title, i.detail, i.href); });
    localStorage.setItem('edu_seen', JSON.stringify([...seen].slice(-200)));
  } catch (_) {}
}
setInterval(pollNotes, 60000);

async function remindersView(main) {
  const { items } = await api('/notifications'); noteCount = items.length;
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  main.innerHTML = html(h`<div class="view"><div class="row sp"><div><h1>Reminders</h1><p class="sub">Deadlines, new quizzes, marks and live classes from all your classes.</p></div>
    ${perm === 'default' && h`<button class="btn line" data-act="enableNotifs">Turn on browser notifications</button>`}</div>
    <div class="card">${items.length ? h`<ul class="list">${items.map(i => h`<li><div><b>${i.title}</b><small>${i.detail}</small></div><a class="btn line sm" href="${i.href}">Open</a></li>`)}</ul>` : h`<div class="empty">You are all caught up.</div>`}</div>
    <p class="mut">Reminders appear while EduLive is open in a tab. Browser notifications need your permission.</p></div>`);
  const nb = $('.nav .badge'); if (nb) nb.textContent = noteCount;
}

const watched = new Set();
function watchAll() { classes.forEach(c => { if (!watched.has(c.id)) { watched.add(c.id); getSocket().emit('class:watch', { classId: c.id }, () => {}); } }); }
function wire() {
  if (wired) return; wired = true; pollNotes();
  const s = getSocket();
  s.on('connect', () => { watched.clear(); watchAll(); });
  s.on('class:status', ({ classId, live: l }) => {
    const c = classes.find(x => x.id === classId); if (!c) return;
    c.live = l ? { startedAt: l.startedAt } : null;
    if (l && user && user.role === 'student' && !(live.joined && live.classId === classId)) { toast(`${c.title} is live now. Tap to join.`, '', `#/c/${classId}/live`); browserNotify(`${c.title} is live`, 'Join the class', `#/c/${classId}/live`); }
    const dash = location.hash.match(/^#\/c\/(\d+)\/dashboard/);
    if ((dash && +dash[1] === classId) || location.hash === '#/classes' || !location.hash) route();
  });
}
