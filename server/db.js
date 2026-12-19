'use strict';
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOADS = path.join(DATA, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const db = new Database(process.env.DB_FILE || path.join(DATA, 'edulive.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('student','teacher')), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS classes(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, code TEXT NOT NULL UNIQUE,
  teacher_id INTEGER NOT NULL REFERENCES users(id), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS enrollments(
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(class_id, user_id));
CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS attendance(
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL, left_at INTEGER, status TEXT NOT NULL, PRIMARY KEY(session_id, user_id));
CREATE TABLE IF NOT EXISTS quizzes(
  id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  title TEXT NOT NULL, questions TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS quiz_results(
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score INTEGER NOT NULL, total INTEGER NOT NULL, answers TEXT NOT NULL, created INTEGER NOT NULL,
  PRIMARY KEY(quiz_id, user_id));
CREATE TABLE IF NOT EXISTS assignments(
  id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT, due TEXT, max_marks INTEGER NOT NULL DEFAULT 100,
  file_name TEXT, file_key TEXT, file_type TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS submissions(
  id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL, file_key TEXT NOT NULL, file_type TEXT NOT NULL,
  submitted_at INTEGER NOT NULL, late INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 1,
  marks REAL, feedback TEXT, graded_at INTEGER, UNIQUE(assignment_id, user_id));
CREATE TABLE IF NOT EXISTS notes(
  id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recordings(
  id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL, file_type TEXT NOT NULL, started_at INTEGER NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS password_resets(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id INTEGER, action TEXT NOT NULL, detail TEXT, ip TEXT);
`);
// Migrations for databases created by older versions.
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'tv')) db.exec('ALTER TABLE users ADD COLUMN tv INTEGER NOT NULL DEFAULT 0');
if (!db.prepare('PRAGMA table_info(sessions)').all().some(c => c.name === 'summary')) db.exec('ALTER TABLE sessions ADD COLUMN summary TEXT');

// A server restart kills every live room, so close sessions that were left open.
db.prepare('UPDATE sessions SET ended_at = started_at WHERE ended_at IS NULL').run();

/** Returns the class if the user may access it (teacher owner or enrolled student), else null. */
function classFor(user, classId) {
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!c) return null;
  if (user.role === 'teacher') return c.teacher_id === user.id ? c : null;
  const e = db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ?').get(classId, user.id);
  return e ? c : null;
}

module.exports = { db, UPLOADS, DATA, classFor };
