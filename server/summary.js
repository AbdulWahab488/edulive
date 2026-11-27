'use strict';
// Rule-based lecture summary. No external AI: it is built from what happened in the room
// (teacher notes, polls, student questions in chat, attendance, class pulse).
const STOP = new Set(('the and for that this with from have your you are was were what when which will about there their them then than into can could would should how why who our out not but all any one two just like also does did has had dont yes sir please thanks thank okay hello this these those here more some very much many been being over under again after before because while where whom whose such only same other another each both between during through above below having doing').split(' '));
const words = t => (String(t).toLowerCase().match(/[a-z][a-z0-9+#.-]{3,}/g) || []).map(w => w.replace(/[.-]+$/, '')).filter(w => w.length > 3 && !STOP.has(w));

function buildSummary(db, room, endedAt) {
  const sid = room.sessionId;
  const enrolled = db.prepare('SELECT COUNT(*) n FROM enrollments WHERE class_id = ?').get(room.classId).n;
  const count = st => db.prepare('SELECT COUNT(*) n FROM attendance WHERE session_id = ? AND status = ?').get(sid, st).n;
  const present = count('Present'), late = count('Late');
  const notes = db.prepare('SELECT at, text FROM notes WHERE session_id = ? ORDER BY at').all(sid);
  const polls = [...room.pollHist, ...(room.poll ? [room.poll] : [])].map(p => ({
    q: p.q, options: p.options, counts: p.options.map((_, i) => [...p.votes.values()].filter(v => v === i).length), total: p.votes.size,
  }));
  const questions = [...new Set(room.allChat.filter(m => m.role === 'student' && m.m.includes('?')).map(m => m.m))].slice(0, 5);
  const score = new Map(), add = (text, w) => words(text).forEach(x => score.set(x, (score.get(x) || 0) + w));
  notes.forEach(n => add(n.text, 3)); polls.forEach(p => add(p.q, 2)); room.allChat.forEach(m => add(m.m, 1));
  const topics = [...score].filter(([, n]) => n >= 2 || notes.length < 3).sort((a, b) => b[1] - a[1]).slice(0, 6).map(x => x[0]);
  return {
    durationMs: endedAt - room.startedAt, peak: room.peak, enrolled, present, late, absent: Math.max(0, enrolled - present - late),
    handsRaised: room.handsRaised, breakouts: room.breakoutCount, chatCount: room.allChat.length, maxLost: room.maxLost,
    polls, notes, questions, topics,
  };
}
module.exports = { buildSummary };
