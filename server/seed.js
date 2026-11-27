'use strict';
// Demo data: node server/seed.js  (safe to run twice, it skips if the demo teacher exists)
const { db } = require('./db');
const { hashPassword } = require('./auth');

function seedDemo() {
if (db.prepare("SELECT 1 FROM users WHERE email = 'teacher@edulive.test'").get()) return false;
const now = Date.now(), DAY = 864e5, pw = hashPassword('password123');
const user = (name, email, role) => db.prepare('INSERT INTO users(name,email,pass,role,created) VALUES(?,?,?,?,?)').run(name, email, pw, role, now).lastInsertRowid;

const teacher = user('Sir Imran Qureshi', 'teacher@edulive.test', 'teacher');
const students = [['Ayesha Khan', 'ayesha@edulive.test'], ['Hamza Ali', 'hamza@edulive.test'], ['Sara Memon', 'sara@edulive.test'], ['Bilal Ahmed', 'bilal@edulive.test']]
  .map(([n, e]) => user(n, e, 'student'));
const cid = db.prepare('INSERT INTO classes(title,code,teacher_id,created) VALUES(?,?,?,?)').run('Web Technologies, Section A', 'WEB101', teacher, now).lastInsertRowid;
students.forEach(s => db.prepare('INSERT INTO enrollments VALUES(?,?)').run(cid, s));

// Twelve past classes with a mix of Present / Late / Absent
const pattern = [['P', 'P', 'P', 'L'], ['P', 'P', 'A', 'P'], ['P', 'L', 'P', 'A'], ['P', 'P', 'P', 'P'], ['P', 'A', 'P', 'P'], ['L', 'P', 'P', 'A'],
  ['P', 'P', 'P', 'P'], ['P', 'P', 'A', 'L'], ['P', 'P', 'P', 'A'], ['P', 'L', 'P', 'P'], ['P', 'P', 'P', 'A'], ['P', 'P', 'P', 'P']];
pattern.forEach((row, i) => {
  const start = now - (12 - i) * 2 * DAY, sid = db.prepare('INSERT INTO sessions(class_id,started_at,ended_at) VALUES(?,?,?)').run(cid, start, start + 3600e3).lastInsertRowid;
  row.forEach((st, k) => st !== 'A' && db.prepare('INSERT INTO attendance VALUES(?,?,?,?,?)').run(sid, students[k], start + (st === 'L' ? 9 : 1) * 6e4, start + 3600e3, st === 'L' ? 'Late' : 'Present'));
});

const qs = [
  { q: 'Which HTML tag creates a hyperlink?', o: ['<a>', '<link>', '<href>', '<url>'], a: 0 },
  { q: 'Which CSS property changes text colour?', o: ['font-style', 'color', 'text-size', 'background'], a: 1 },
  { q: 'Which of these is a JavaScript data type?', o: ['Boolean', 'Float32', 'Char', 'Decimal'], a: 0 },
  { q: 'What does HTTP status 404 mean?', o: ['Server error', 'Redirect', 'Not found', 'OK'], a: 2 },
  { q: 'Which method adds an item to the end of an array?', o: ['push()', 'pop()', 'shift()', 'slice()'], a: 0 }];
const qid = db.prepare('INSERT INTO quizzes(class_id,title,questions,created) VALUES(?,?,?,?)').run(cid, 'Web Basics Quiz', JSON.stringify(qs), now - 5 * DAY).lastInsertRowid;
[[0, 4], [1, 5], [2, 3]].forEach(([k, s]) => db.prepare('INSERT INTO quiz_results VALUES(?,?,?,?,?,?)').run(qid, students[k], s, 5, '[]', now - 4 * DAY));
const due = new Date(now + 2 * DAY).toISOString().slice(0, 10);
db.prepare('INSERT INTO assignments(class_id,title,description,due,max_marks,created) VALUES(?,?,?,?,?,?)')
  .run(cid, 'HTML and CSS Assignment 1', 'Build a responsive profile page. Upload a PDF of your code and a screenshot.', due, 100, now - DAY);

return true;
}

module.exports = { seedDemo };

if (require.main === module) {
  console.log(seedDemo()
    ? 'Demo data created.\n  Teacher: teacher@edulive.test / password123\n  Student: ayesha@edulive.test / password123\n  Class code: WEB101'
    : 'Demo data already present.');
}
