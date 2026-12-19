'use strict';
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { db, UPLOADS, classFor } = require('./db');
const A = require('./auth');
const RESET_MS = 30 * 60000;
const audit = (req, action, detail = '') => { try { db.prepare('INSERT INTO audit(at,user_id,action,detail,ip) VALUES(?,?,?,?,?)').run(Date.now(), req.user ? req.user.id : null, action, String(detail).slice(0, 200), req.ip); } catch (_) {} };
const MAGIC = [[/^application\/pdf$/, b => b.slice(0, 5).toString() === '%PDF-'], [/^image\/png$/, b => b.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
  [/^image\/jpeg$/, b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff], [/^image\/gif$/, b => b.slice(0, 4).toString() === 'GIF8'],
  [/^image\/webp$/, b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP'],
  [/^video\/webm$/, b => b.slice(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))], [/^video\/mp4$/, b => b.slice(4, 8).toString() === 'ftyp']];
// The declared MIME type comes from the client, so check the real file signature too.
function realType(file, type) {
  try {
    const fd = fs.openSync(file, 'r'), b = Buffer.alloc(12); fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd);
    const m = MAGIC.find(([re]) => re.test(type)); return !!m && m[1](b);
  } catch (_) { return false; }
}

const router = express.Router();
const api = express.Router();
const LATE_DEADLINE = d => new Date(d + 'T23:59:59').getTime();

const DUMMY_HASH = A.hashPassword('timing-equaliser'); // verified when the email is unknown, so both paths cost the same
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };
const wrap = fn => (req, res, next) => { try { Promise.resolve(fn(req, res, next)).catch(next); } catch (e) { next(e); } };
const str = (v, min, max, label) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) bad(`${label} must be ${min}-${max} characters`);
  return s;
};
const klass = req => classFor(req.user, +req.params.id) || bad('Class not found or no access', 404);
const ownClass = req => { const c = klass(req); if (req.user.role !== 'teacher') bad('Teachers only', 403); return c; };

/* ---------- uploads ---------- */
const OK_TYPES = /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/;
const upload = multer({
  storage: multer.diskStorage({ destination: UPLOADS, filename: (_r, _f, cb) => cb(null, crypto.randomBytes(16).toString('hex')) }),
  limits: { fileSize: 8 * 1048576, files: 1 },
  fileFilter: (_r, f, cb) => OK_TYPES.test(f.mimetype) ? cb(null, true) : cb(new HttpError(400, 'Only PDF or image files (PNG, JPG, GIF, WebP) are allowed')),
}).single('file');
const withUpload = (req, res, next) => upload(req, res, e => {
  if (e) return next(e.code === 'LIMIT_FILE_SIZE' ? new HttpError(400, 'File is larger than 8 MB') : e);
  if (req.file && !realType(req.file.path, req.file.mimetype)) { rmFile(req.file.filename); return next(new HttpError(400, 'The file content does not match its type')); }
  next();
});
const rmFile = key => key && fs.rm(path.join(UPLOADS, path.basename(key)), () => {});

/* ---------- auth ---------- */
api.post('/auth/register', wrap((req, res) => {
  if (A.loginLimited('reg' + req.ip)) bad('Too many sign-ups from this network. Try again in a minute.', 429);
  if (req.body.website) bad('Sign-up failed', 400); // honeypot field: real users never fill it
  if (req.body.role === 'teacher') {
    if (process.env.TEACHER_CODE) { if (String(req.body.teacherCode || '') !== process.env.TEACHER_CODE) bad('That teacher access code is not correct', 403); }
    else if (process.env.NODE_ENV === 'production' && process.env.OPEN_TEACHER_SIGNUP !== 'true') bad('Teacher sign-up is closed. Ask the site owner for a teacher account.', 403);
  }
  const name = str(req.body.name, 2, 60, 'Name');
  const email = str(req.body.email, 5, 120, 'Email').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad('Enter a valid email address');
  const pw = str(req.body.password, 8, 100, 'Password');
  const role = req.body.role === 'teacher' ? 'teacher' : 'student';
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) bad('An account with this email already exists', 409);
  const id = db.prepare('INSERT INTO users(name,email,pass,role,created) VALUES(?,?,?,?,?)')
    .run(name, email, A.hashPassword(pw), role, Date.now()).lastInsertRowid;
  const user = A.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  A.setSession(res, user); audit({ user, ip: req.ip }, 'register', user.role); res.status(201).json({ user });
}));

api.post('/auth/login', wrap((req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (A.loginLimited(req.ip + email)) bad('Too many attempts. Wait a minute and try again.', 429);
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const pwOk = A.verifyPassword(String(req.body.password || ''), u ? u.pass : DUMMY_HASH);
  if (!u || !pwOk) { audit({ ip: req.ip }, 'login_failed', email); bad('Email or password is incorrect', 401); }
  audit({ user: u, ip: req.ip }, 'login'); A.setSession(res, u); res.json({ user: A.publicUser(u) });
}));
api.post('/auth/forgot', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (A.limited('forgot' + req.ip, 5, 600000)) bad('Too many requests. Try again later.', 429);
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (u) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO password_resets(user_id,token_hash,expires,created) VALUES(?,?,?,?)').run(u.id, A.hashToken(token), Date.now() + RESET_MS, Date.now());
    const link = `${req.protocol}://${req.get('host')}/#/reset-password?token=${token}`;
    const emailed = await A.sendResetEmail(u.email, link);
    audit({ user: u, ip: req.ip }, 'password_reset_requested');
    return res.json({ ok: true, devLink: emailed ? undefined : link });
  }
  res.json({ ok: true });
}));
api.post('/auth/reset', wrap((req, res) => {
  const token = String(req.body.token || ''), pw = str(req.body.password, 8, 100, 'Password');
  const row = db.prepare('SELECT * FROM password_resets WHERE token_hash = ? AND used = 0 AND expires > ?').get(A.hashToken(token), Date.now());
  if (!row) bad('This reset link is invalid or has expired. Request a new one.', 400);
  db.prepare('UPDATE users SET pass = ?, tv = tv + 1 WHERE id = ?').run(A.hashPassword(pw), row.user_id);
  db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(row.id);
  audit({ user: { id: row.user_id }, ip: req.ip }, 'password_reset_done');
  res.json({ ok: true });
}));
api.post('/auth/logout', (req, res) => {
  const u = A.userFromCookie(req.headers.cookie);
  if (u) { db.prepare('UPDATE users SET tv = tv + 1 WHERE id = ?').run(u.id); audit({ user: u, ip: req.ip }, 'logout'); }
  res.clearCookie(A.COOKIE); res.json({ ok: true });
});

api.use((req, res, next) => {
  if (A.limited('api' + req.ip, 600, 60000)) return res.status(429).json({ error: 'Too many requests. Slow down.' });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !A.sameOrigin(req.headers.origin, req.headers.host)) return res.status(403).json({ error: 'Cross-site request blocked' });
  next();
});
api.get('/config', (_req, res) => res.json({ demo: process.env.AUTO_SEED === 'true', teacherCode: !!process.env.TEACHER_CODE }));
api.get('/me', (req, res) => res.json({ user: A.userFromCookie(req.headers.cookie) }));
api.use(A.requireAuth);

/* ---------- classes ---------- */
const liveOf = id => db.prepare('SELECT id, started_at FROM sessions WHERE class_id = ? AND ended_at IS NULL').get(id);
const decorate = c => ({
  id: c.id, title: c.title, code: c.code, teacher: c.teacher,
  students: db.prepare('SELECT COUNT(*) n FROM enrollments WHERE class_id = ?').get(c.id).n,
  live: liveOf(c.id) ? { startedAt: liveOf(c.id).started_at } : null,
});
api.get('/classes', (req, res) => {
  const rows = req.user.role === 'teacher'
    ? db.prepare('SELECT c.*, u.name teacher FROM classes c JOIN users u ON u.id = c.teacher_id WHERE c.teacher_id = ? ORDER BY c.id').all(req.user.id)
    : db.prepare('SELECT c.*, u.name teacher FROM classes c JOIN users u ON u.id = c.teacher_id JOIN enrollments e ON e.class_id = c.id WHERE e.user_id = ? ORDER BY c.id').all(req.user.id);
  res.json({ classes: rows.map(decorate) });
});
api.post('/classes', A.requireTeacher, wrap((req, res) => {
  const title = str(req.body.title, 3, 80, 'Class name');
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from(crypto.randomBytes(6), b => abc[b % abc.length]).join('');
  const id = db.prepare('INSERT INTO classes(title,code,teacher_id,created) VALUES(?,?,?,?)').run(title, code, req.user.id, Date.now()).lastInsertRowid;
  audit(req, 'class_create', title); res.status(201).json({ id, code });
}));
api.post('/classes/join', wrap((req, res) => {
  if (req.user.role !== 'student') bad('Only students can join with a code', 403);
  const c = db.prepare('SELECT * FROM classes WHERE code = ?').get(String(req.body.code || '').trim().toUpperCase());
  if (!c) bad('No class found with that code', 404);
  db.prepare('INSERT OR IGNORE INTO enrollments(class_id,user_id) VALUES(?,?)').run(c.id, req.user.id);
  res.json({ id: c.id });
}));
api.get('/classes/:id', wrap((req, res) => {
  const c = klass(req);
  const t = db.prepare('SELECT name FROM users WHERE id = ?').get(c.teacher_id);
  res.json({ class: decorate({ ...c, teacher: t.name }) });
}));

/* ---------- attendance ---------- */
const attendanceRows = (c, user) => db.prepare(`
  SELECT a.session_id, s.started_at, u.id user_id, u.name, a.joined_at, a.left_at, a.status
  FROM attendance a JOIN sessions s ON s.id = a.session_id JOIN users u ON u.id = a.user_id
  WHERE s.class_id = ? ${user.role === 'student' ? 'AND a.user_id = ?' : ''} ORDER BY a.joined_at DESC`).all(...(user.role === 'student' ? [c.id, user.id] : [c.id]));
api.get('/classes/:id/attendance', wrap((req, res) => res.json({ rows: attendanceRows(klass(req), req.user) })));
api.get('/classes/:id/attendance.csv', wrap((req, res) => {
  const c = ownClass(req), q = x => '"' + String(x ?? '').replace(/"/g, '""') + '"';
  const t = ms => ms ? new Date(ms).toISOString() : '';
  const lines = ['Student,Date,Joined,Left,Status', ...attendanceRows(c, req.user)
    .map(r => [r.name, new Date(r.started_at).toISOString().slice(0, 10), t(r.joined_at), t(r.left_at), r.status].map(q).join(','))];
  res.type('text/csv').attachment(`attendance-${c.code}.csv`).send(lines.join('\n'));
}));
api.get('/classes/:id/streak', wrap((req, res) => {
  const c = klass(req);
  const sess = db.prepare('SELECT id FROM sessions WHERE class_id = ? AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 28').all(c.id).reverse();
  const mine = new Map(db.prepare('SELECT session_id, status FROM attendance WHERE user_id = ?').all(req.user.id).map(r => [r.session_id, r.status]));
  res.json({ days: sess.map(s => mine.get(s.id) || 'Absent') });
}));

/* ---------- quizzes ---------- */
const parseQs = raw => {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) bad('Add between 1 and 30 questions');
  return raw.map((q, i) => {
    const text = str(q.q, 3, 300, `Question ${i + 1}`);
    if (!Array.isArray(q.o) || q.o.length < 2 || q.o.length > 6) bad(`Question ${i + 1} needs 2-6 options`);
    const o = q.o.map(x => str(x, 1, 150, `An option in question ${i + 1}`));
    if (!Number.isInteger(q.a) || q.a < 0 || q.a >= o.length) bad(`Pick the correct option for question ${i + 1}`);
    return { q: text, o, a: q.a };
  });
};
api.get('/classes/:id/quizzes', wrap((req, res) => {
  const c = klass(req), teacher = req.user.role === 'teacher';
  const mine = new Map(db.prepare('SELECT * FROM quiz_results WHERE user_id = ?').all(req.user.id).map(r => [r.quiz_id, r]));
  const quizzes = db.prepare('SELECT * FROM quizzes WHERE class_id = ? ORDER BY id DESC').all(c.id).map(z => {
    const qs = JSON.parse(z.questions), r = mine.get(z.id);
    return {
      id: z.id, title: z.title, count: qs.length,
      questions: teacher || r ? qs : qs.map(({ q, o }) => ({ q, o })),
      result: r ? { score: r.score, total: r.total, answers: JSON.parse(r.answers) } : null,
      submissions: teacher ? db.prepare('SELECT COUNT(*) n FROM quiz_results WHERE quiz_id = ?').get(z.id).n : undefined,
    };
  });
  res.json({ quizzes });
}));
api.post('/classes/:id/quizzes', wrap((req, res) => {
  const c = ownClass(req);
  const id = db.prepare('INSERT INTO quizzes(class_id,title,questions,created) VALUES(?,?,?,?)')
    .run(c.id, str(req.body.title, 3, 80, 'Quiz title'), JSON.stringify(parseQs(req.body.questions)), Date.now()).lastInsertRowid;
  audit(req, 'quiz_create', req.body.title); res.status(201).json({ id });
}));
api.delete('/quizzes/:qid', wrap((req, res) => {
  const z = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(+req.params.qid);
  if (!z || !classFor(req.user, z.class_id) || req.user.role !== 'teacher') bad('Quiz not found', 404);
  db.prepare('DELETE FROM quizzes WHERE id = ?').run(z.id); audit(req, 'quiz_delete', z.title); res.json({ ok: true });
}));
api.post('/quizzes/:qid/submit', wrap((req, res) => {
  const z = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(+req.params.qid);
  if (!z || !classFor(req.user, z.class_id)) bad('Quiz not found', 404);
  if (req.user.role !== 'student') bad('Only students submit quizzes', 403);
  if (db.prepare('SELECT 1 FROM quiz_results WHERE quiz_id = ? AND user_id = ?').get(z.id, req.user.id)) bad('You have already taken this quiz', 409);
  const qs = JSON.parse(z.questions), given = Array.isArray(req.body.answers) ? req.body.answers : [];
  const answers = qs.map((_, i) => Number.isInteger(given[i]) ? given[i] : -1);
  const score = qs.reduce((n, q, i) => n + (answers[i] === q.a ? 1 : 0), 0);
  db.prepare('INSERT INTO quiz_results(quiz_id,user_id,score,total,answers,created) VALUES(?,?,?,?,?,?)')
    .run(z.id, req.user.id, score, qs.length, JSON.stringify(answers), Date.now());
  res.json({ score, total: qs.length, answers, questions: qs });
}));

/* ---------- assignments ---------- */
api.get('/classes/:id/assignments', wrap((req, res) => {
  const c = klass(req), teacher = req.user.role === 'teacher';
  const list = db.prepare('SELECT * FROM assignments WHERE class_id = ? ORDER BY id DESC').all(c.id).map(a => {
    const sub = s => s && { id: s.id, user: s.name, file: s.file_name, type: s.file_type, submittedAt: s.submitted_at, late: !!s.late, attempts: s.attempts, marks: s.marks, feedback: s.feedback };
    const base = { id: a.id, title: a.title, description: a.description, due: a.due, max: a.max_marks, file: a.file_name ? { name: a.file_name, type: a.file_type } : null };
    return teacher
      ? { ...base, submissions: db.prepare('SELECT s.*, u.name FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.assignment_id = ? ORDER BY s.submitted_at').all(a.id).map(sub) }
      : { ...base, mine: sub(db.prepare('SELECT s.*, u.name FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.assignment_id = ? AND s.user_id = ?').get(a.id, req.user.id)) };
  });
  res.json({ assignments: list });
}));
api.post('/classes/:id/assignments', withUpload, wrap((req, res) => {
  const f = req.file;
  try {
    const c = ownClass(req);
    const due = /^\d{4}-\d{2}-\d{2}$/.test(req.body.due || '') ? req.body.due : null;
    const max = Math.min(1000, Math.max(1, parseInt(req.body.max, 10) || 100));
    const id = db.prepare('INSERT INTO assignments(class_id,title,description,due,max_marks,file_name,file_key,file_type,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(c.id, str(req.body.title, 3, 100, 'Title'), String(req.body.description || '').slice(0, 1000), due, max, f ? f.originalname.slice(0, 120) : null, f ? f.filename : null, f ? f.mimetype : null, Date.now()).lastInsertRowid;
    res.status(201).json({ id });
  } catch (e) { if (f) rmFile(f.filename); throw e; }
}));
api.delete('/assignments/:aid', wrap((req, res) => {
  const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(+req.params.aid);
  if (!a || !classFor(req.user, a.class_id) || req.user.role !== 'teacher') bad('Assignment not found', 404);
  db.prepare('SELECT file_key FROM submissions WHERE assignment_id = ?').all(a.id).forEach(s => rmFile(s.file_key));
  rmFile(a.file_key); db.prepare('DELETE FROM assignments WHERE id = ?').run(a.id); audit(req, 'assignment_delete', a.title); res.json({ ok: true });
}));
api.post('/assignments/:aid/submit', withUpload, wrap((req, res) => {
  const f = req.file;
  try {
    const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(+req.params.aid);
    if (!a || !classFor(req.user, a.class_id)) bad('Assignment not found', 404);
    if (req.user.role !== 'student') bad('Only students submit work', 403);
    if (!f) bad('Choose a file to upload');
    const late = a.due && Date.now() > LATE_DEADLINE(a.due) ? 1 : 0;
    const old = db.prepare('SELECT * FROM submissions WHERE assignment_id = ? AND user_id = ?').get(a.id, req.user.id);
    if (old) {
      db.prepare('UPDATE submissions SET file_name=?,file_key=?,file_type=?,submitted_at=?,late=?,attempts=attempts+1,marks=NULL,feedback=NULL,graded_at=NULL WHERE id=?')
        .run(f.originalname.slice(0, 120), f.filename, f.mimetype, Date.now(), late, old.id);
      rmFile(old.file_key);
    } else {
      db.prepare('INSERT INTO submissions(assignment_id,user_id,file_name,file_key,file_type,submitted_at,late) VALUES(?,?,?,?,?,?,?)')
        .run(a.id, req.user.id, f.originalname.slice(0, 120), f.filename, f.mimetype, Date.now(), late);
    }
    res.json({ ok: true, late: !!late, resubmitted: !!old });
  } catch (e) { if (f) rmFile(f.filename); throw e; }
}));
api.post('/submissions/:sid/grade', wrap((req, res) => {
  const s = db.prepare('SELECT s.*, a.max_marks, a.class_id FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').get(+req.params.sid);
  if (!s || !classFor(req.user, s.class_id) || req.user.role !== 'teacher') bad('Submission not found', 404);
  const marks = Number(req.body.marks);
  if (!Number.isFinite(marks) || marks < 0 || marks > s.max_marks) bad(`Marks must be between 0 and ${s.max_marks}`);
  db.prepare('UPDATE submissions SET marks=?, feedback=?, graded_at=? WHERE id=?').run(marks, String(req.body.feedback || '').slice(0, 500), Date.now(), s.id);
  audit(req, 'grade', `submission ${s.id}: ${marks}`); res.json({ ok: true });
}));
api.get('/files/:kind/:id', wrap((req, res) => {
  let row, ok = false;
  if (req.params.kind === 'assignment') {
    row = db.prepare('SELECT file_name, file_key, file_type, class_id FROM assignments WHERE id = ?').get(+req.params.id);
    ok = row && !!classFor(req.user, row.class_id);
  } else if (req.params.kind === 'submission') {
    row = db.prepare('SELECT s.file_name, s.file_key, s.file_type, s.user_id, a.class_id FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').get(+req.params.id);
    ok = row && (row.user_id === req.user.id || (req.user.role === 'teacher' && !!classFor(req.user, row.class_id)));
  }
  else if (req.params.kind === 'recording') {
    row = db.prepare("SELECT r.file_key, r.file_type, s.class_id, 'recording-' || r.id || '.webm' file_name FROM recordings r JOIN sessions s ON s.id = r.session_id WHERE r.id = ?").get(+req.params.id);
    ok = row && !!classFor(req.user, row.class_id);
  }
  if (!ok || !row.file_key) bad('File not found', 404);
  res.set({ 'Content-Type': row.file_type, 'X-Content-Type-Options': 'nosniff' });
  res.set('Content-Disposition', `${req.query.dl ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(row.file_name)}`);
  res.sendFile(path.join(UPLOADS, path.basename(row.file_key)));
}));

/* ---------- gradebook + analytics ---------- */
const gradeRows = (c, user) => {
  const only = user.role === 'student' ? ' AND u.id = ?' : '', args = user.role === 'student' ? [c.id, user.id] : [c.id];
  const quiz = db.prepare(`SELECT u.id uid, u.name user, 'Quiz' type, z.title, r.score, r.total, r.created time FROM quiz_results r JOIN quizzes z ON z.id = r.quiz_id JOIN users u ON u.id = r.user_id WHERE z.class_id = ?${only}`).all(...args);
  const asg = db.prepare(`SELECT u.id uid, u.name user, 'Assignment' type, a.title, s.marks score, a.max_marks total, s.graded_at time FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN users u ON u.id = s.user_id WHERE a.class_id = ? AND s.marks IS NOT NULL${only}`).all(...args);
  return quiz.concat(asg).map(r => ({ ...r, pct: Math.round(r.score / r.total * 100) })).sort((a, b) => b.time - a.time);
};
api.get('/classes/:id/grades', wrap((req, res) => res.json({ rows: gradeRows(klass(req), req.user) })));
api.get('/classes/:id/grades.csv', wrap((req, res) => {
  const c = ownClass(req), q = x => '"' + String(x ?? '').replace(/"/g, '""') + '"';
  const lines = ['Student,Type,Title,Score,Total,Percent', ...gradeRows(c, req.user).map(r => [r.user, r.type, r.title, r.score, r.total, r.pct].map(q).join(','))];
  res.type('text/csv').attachment(`grades-${c.code}.csv`).send(lines.join('\n'));
}));
api.get('/audit', A.requireTeacher, (req, res) => res.json({ rows: db.prepare('SELECT a.at, a.action, a.detail, a.ip, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id WHERE a.user_id = ? OR a.user_id IN (SELECT e.user_id FROM enrollments e JOIN classes c ON c.id = e.class_id WHERE c.teacher_id = ?) ORDER BY a.id DESC LIMIT 60').all(req.user.id, req.user.id) }));
const analyticsFor = c => {
  const held = db.prepare('SELECT COUNT(*) n FROM sessions WHERE class_id = ? AND ended_at IS NOT NULL').get(c.id).n;
  const grades = gradeRows(c, { role: 'teacher' });
  const overdue = db.prepare('SELECT id, due FROM assignments WHERE class_id = ? AND due IS NOT NULL').all(c.id).filter(a => Date.now() > LATE_DEADLINE(a.due)).map(a => a.id);
  const students = db.prepare('SELECT u.id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.class_id = ? ORDER BY u.name').all(c.id).map(s => {
    const att = db.prepare("SELECT COUNT(*) n FROM attendance a JOIN sessions x ON x.id = a.session_id WHERE x.class_id = ? AND a.user_id = ? AND x.ended_at IS NOT NULL").get(c.id, s.id).n;
    const g = grades.filter(r => r.uid === s.id);
    const attendance = held ? Math.round(att / held * 100) : null;
    const average = g.length ? Math.round(g.reduce((t, r) => t + r.pct, 0) / g.length) : null;
    const done = new Set(db.prepare('SELECT assignment_id FROM submissions WHERE user_id = ?').all(s.id).map(x => x.assignment_id));
    const missing = overdue.filter(id => !done.has(id)).length;
    const reasons = [];
    if (attendance !== null && attendance < 75) reasons.push('Attendance below 75%');
    if (average !== null && average < 50) reasons.push('Average below 50%');
    if (missing >= 2) reasons.push(`${missing} overdue assignments not submitted`);
    return { id: s.id, name: s.name, attendance, average, graded: g.length, missing, reasons };
  }).sort((a, b) => b.reasons.length - a.reasons.length || a.name.localeCompare(b.name));
  return { held, students, atRisk: students.filter(s => s.reasons.length).length };
};
api.get('/classes/:id/analytics', wrap((req, res) => res.json(analyticsFor(ownClass(req)))));

/* ---------- leaderboard + badges ---------- */
const BADGES = {
  perfect: ['Perfect attendance', 'Attended every class so far'],
  ontime: ['Always on time', 'Five or more classes and never late'],
  roll: ['On a roll', 'Attended the last five classes in a row'],
  ace: ['Quiz ace', 'Scored 100% on a quiz'],
  steady: ['Consistent', 'Average of 80% or more over three graded items'],
  topper: ['Class topper', 'Number one on the leaderboard'],
};
function leaderboard(c) {
  const held = db.prepare('SELECT id FROM sessions WHERE class_id = ? AND ended_at IS NOT NULL ORDER BY started_at').all(c.id).map(x => x.id);
  const att = db.prepare('SELECT a.user_id, a.session_id, a.status FROM attendance a JOIN sessions s ON s.id = a.session_id WHERE s.class_id = ? AND s.ended_at IS NOT NULL').all(c.id);
  const grades = gradeRows(c, { role: 'teacher' });
  const rows = db.prepare('SELECT u.id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.class_id = ?').all(c.id).map(s => {
    const mine = new Map(att.filter(a => a.user_id === s.id).map(a => [a.session_id, a.status]));
    const present = [...mine.values()].filter(x => x === 'Present').length, late = mine.size - present;
    let streak = 0; for (let i = held.length - 1; i >= 0 && mine.has(held[i]); i--) streak++;
    const g = grades.filter(r => r.uid === s.id), avg = g.length ? g.reduce((t, r) => t + r.pct, 0) / g.length : 0;
    const badges = [];
    if (held.length >= 3 && mine.size === held.length) badges.push('perfect');
    if (mine.size >= 5 && late === 0) badges.push('ontime');
    if (streak >= 5) badges.push('roll');
    if (g.some(r => r.type === 'Quiz' && r.pct === 100)) badges.push('ace');
    if (g.length >= 3 && avg >= 80) badges.push('steady');
    const attPts = present * 10 + late * 5, scorePts = Math.round(g.reduce((t, r) => t + r.pct / 5, 0));
    return { id: s.id, name: s.name, attPts, scorePts, points: attPts + scorePts, streak, badges };
  }).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  rows.forEach((r, i) => { r.rank = i + 1; if (i === 0 && r.points > 0) r.badges.push('topper'); r.badges = r.badges.map(id => ({ id, label: BADGES[id][0], desc: BADGES[id][1] })); });
  return rows;
}
api.get('/classes/:id/leaderboard', wrap((req, res) => res.json({ rows: leaderboard(klass(req)), you: req.user.id })));

/* ---------- recaps (summaries, notes, recordings) ---------- */
api.get('/classes/:id/recaps', wrap((req, res) => {
  const c = klass(req), teacher = req.user.role === 'teacher';
  const recaps = db.prepare('SELECT * FROM sessions WHERE class_id = ? AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 30').all(c.id).map(s => ({
    id: s.id, startedAt: s.started_at, endedAt: s.ended_at, summary: s.summary ? JSON.parse(s.summary) : null,
    notes: db.prepare('SELECT at, text FROM notes WHERE session_id = ? ORDER BY at').all(s.id),
    recordings: db.prepare('SELECT id, started_at startedAt, size FROM recordings WHERE session_id = ? ORDER BY started_at').all(s.id),
    myStatus: teacher ? undefined : (db.prepare('SELECT status FROM attendance WHERE session_id = ? AND user_id = ?').get(s.id, req.user.id) || { status: 'Absent' }).status,
  }));
  res.json({ recaps });
}));
// The browser streams the recorded video straight to disk (max 300 MB per part).
api.post('/sessions/:sid/recordings', wrap(async (req, res) => {
  const s = db.prepare('SELECT s.*, c.teacher_id FROM sessions s JOIN classes c ON c.id = s.class_id WHERE s.id = ?').get(+req.params.sid);
  if (!s || s.teacher_id !== req.user.id) bad('Session not found', 404);
  const type = String(req.headers['content-type'] || '').split(';')[0];
  if (!/^video\/(webm|mp4)$/.test(type)) bad('Unsupported recording format');
  const key = crypto.randomBytes(16).toString('hex'), file = path.join(UPLOADS, key), MAX = 300 * 1048576;
  let size = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    req.on('data', ch => { size += ch.length; if (size > MAX) req.destroy(new Error('too big')); });
    req.on('error', reject); req.on('aborted', () => reject(new Error('aborted')));
    out.on('error', reject); out.on('finish', resolve); req.pipe(out);
  }).catch(e => { fs.rm(file, () => {}); throw e.message === 'too big' ? new HttpError(413, 'Recording is larger than 300 MB') : e; });
  if (!size) { fs.rm(file, () => {}); bad('The recording was empty'); }
  if (!realType(file, type)) { fs.rm(file, () => {}); bad('The file content does not match a video recording'); }
  const started = +req.query.started > 0 ? +req.query.started : s.started_at;
  const id = db.prepare('INSERT INTO recordings(session_id,file_key,file_type,started_at,size,created) VALUES(?,?,?,?,?,?)').run(s.id, key, type, started, size, Date.now()).lastInsertRowid;
  res.status(201).json({ id });
}));
api.delete('/recordings/:rid', wrap((req, res) => {
  const r = db.prepare('SELECT r.*, c.teacher_id FROM recordings r JOIN sessions s ON s.id = r.session_id JOIN classes c ON c.id = s.class_id WHERE r.id = ?').get(+req.params.rid);
  if (!r || r.teacher_id !== req.user.id) bad('Recording not found', 404);
  rmFile(r.file_key); db.prepare('DELETE FROM recordings WHERE id = ?').run(r.id); audit(req, 'recording_delete', r.id); res.json({ ok: true });
}));

/* ---------- reminders ---------- */
api.get('/notifications', wrap((req, res) => {
  const u = req.user, now = Date.now(), items = [];
  const mine = u.role === 'teacher'
    ? db.prepare('SELECT * FROM classes WHERE teacher_id = ?').all(u.id)
    : db.prepare('SELECT c.* FROM classes c JOIN enrollments e ON e.class_id = c.id WHERE e.user_id = ?').all(u.id);
  const when = ms => { const h = Math.round(ms / 36e5); return h < 1 ? 'in less than an hour' : h < 24 ? `in ${h} hours` : h < 48 ? 'tomorrow' : `in ${Math.round(h / 24)} days`; };
  for (const c of mine) {
    const live = liveOf(c.id), href = `#/c/${c.id}/`;
    if (live) items.push({ id: `live-${live.id}`, type: 'live', urgent: true, rank: 0, title: `${c.title} is live now`, detail: 'Join the class', href: href + 'live' });
    if (u.role === 'teacher') {
      const n = db.prepare('SELECT COUNT(*) n FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ? AND s.marks IS NULL').get(c.id).n;
      if (n) items.push({ id: `grade-${c.id}-${n}`, type: 'grade', rank: 2, title: `${n} ${n === 1 ? 'submission needs' : 'submissions need'} marking`, detail: c.title, href: href + 'assignments' });
      const r = analyticsFor(c).atRisk;
      if (r) items.push({ id: `risk-${c.id}-${r}`, type: 'risk', rank: 2, title: `${r} ${r === 1 ? 'student is' : 'students are'} at risk`, detail: c.title, href: href + 'analytics' });
      continue;
    }
    for (const a of db.prepare('SELECT * FROM assignments WHERE class_id = ? AND due IS NOT NULL').all(c.id)) {
      if (db.prepare('SELECT 1 FROM submissions WHERE assignment_id = ? AND user_id = ?').get(a.id, u.id)) continue;
      const diff = LATE_DEADLINE(a.due) - now;
      if (diff < 0 && diff > -7 * 864e5) items.push({ id: `late-${a.id}`, type: 'due', urgent: true, rank: 1, title: `${a.title} is overdue`, detail: `${c.title}. Submit it now, late work is flagged.`, href: href + 'assignments' });
      else if (diff >= 0 && diff <= 2 * 864e5) items.push({ id: `due-${a.id}`, type: 'due', urgent: diff <= 864e5, rank: 2, title: `${a.title} is due ${when(diff)}`, detail: c.title, href: href + 'assignments' });
    }
    for (const z of db.prepare('SELECT id, title FROM quizzes WHERE class_id = ?').all(c.id)) {
      if (!db.prepare('SELECT 1 FROM quiz_results WHERE quiz_id = ? AND user_id = ?').get(z.id, u.id)) items.push({ id: `quiz-${z.id}`, type: 'quiz', rank: 4, title: `New quiz: ${z.title}`, detail: c.title, href: href + 'quizzes' });
    }
    for (const s of db.prepare('SELECT s.id, s.marks, s.graded_at, a.title, a.max_marks FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ? AND s.user_id = ? AND s.marks IS NOT NULL AND s.graded_at > ?').all(c.id, u.id, now - 3 * 864e5)) {
      items.push({ id: `mark-${s.id}-${s.graded_at}`, type: 'grade', urgent: true, rank: 3, title: `${s.title} was marked: ${s.marks}/${s.max_marks}`, detail: c.title, href: href + 'grades' });
    }
  }
  res.json({ items: items.sort((a, b) => a.rank - b.rank) });
}));

api.use((_req, res) => res.status(404).json({ error: 'Not found' }));
api.use((err, _req, res, _next) => {
  if (!(err instanceof HttpError) && !(err instanceof multer.MulterError)) console.error(err);
  const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
  res.status(status).json({ error: status === 500 ? 'Something went wrong on the server' : err.message });
});

router.use('/api', express.json({ limit: '100kb' }), api);
router.use((err, _req, res, _next) => {
  const s = err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(s).json({ error: s === 413 ? 'Request body is too large' : s < 500 ? 'Invalid request body' : 'Something went wrong on the server' });
});
module.exports = router;
