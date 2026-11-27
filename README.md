# EduLive

An online class platform for universities and schools: **real-time video classes**, automatic attendance, quizzes with server-side grading, PDF/image assignments with marking, a gradebook and teacher analytics.

![Login](docs/login.png)

| Teacher dashboard | Live class |
|---|---|
| ![Dashboard](docs/dashboard.png) | ![Live class](docs/live-class.png) |

| Analytics | Mobile (dark mode) |
|---|---|
| ![Analytics](docs/analytics.png) | ![Mobile](docs/mobile.png) |

## Features

**Live classes**
- Real-time video and audio between browsers (WebRTC), screen sharing
- Chat, **hand-raise queue**, **live polls** with instant results
- **Class pulse**: students anonymously signal Following / Slow down / Lost and the teacher sees a live meter
- Attendance is recorded automatically when a student joins (Present, or Late after 5 minutes)
- The class keeps running while you browse other pages (a "Return to class" bar stays on screen)
- **Breakout rooms:** the teacher splits students into small rooms with their own video and chat, can visit any room, broadcast a message and bring everyone back
- **Class notes:** timestamped notes from the teacher, visible live and kept in the recap
- **Recording:** the teacher records the class (camera or shared screen). Students watch it under Recaps, and clicking a note jumps to that moment in the video
- **Auto summary:** after each class, a summary is built from notes, polls and chat questions (rule-based, no AI service): attendance, topics, polls, questions

**Learning**
- Classes with join codes, teacher and student roles enforced on the server
- Quizzes: teachers build them in the browser, answers are graded on the server, one attempt per student, answers revealed only after submitting
- Assignments: teacher uploads a PDF/image brief, students submit and resubmit, teacher marks with feedback, late work is flagged
- Gradebook for students, CSV export for teachers (grades and attendance)
- **Leaderboard and badges** (Perfect attendance, On a roll, Quiz ace, Consistent, Class topper)
- **Reminders:** upcoming and overdue deadlines, new quizzes, marks and live classes, with optional browser notifications while the app is open
- **Attendance streak** for students, **at-risk analytics** for teachers (low attendance, low average, or several overdue assignments)

## Tech stack

| Layer | Choice |
|---|---|
| Server | Node.js, Express |
| Real-time | Socket.IO (rooms, signalling), WebRTC (media) |
| Database | SQLite via better-sqlite3 |
| Auth | scrypt password hashing, signed JWT in an httpOnly cookie |
| Uploads | multer (type and size validated, stored outside the web root, access-checked downloads) |
| Frontend | Vanilla ES modules, no build step, self-hosted fonts (Plus Jakarta Sans, Inter) |
| Tests | node:test, integration tests over real HTTP and WebSocket connections |

## Quick start

Requires **Node.js 22 or newer**.

```bash
npm install
npm run seed     # optional: demo teacher, students, class and data
npm start        # http://localhost:3000
```

Demo accounts (after `npm run seed`), password `password123` for all:

| Role | Email |
|---|---|
| Teacher | teacher@edulive.test |
| Student | ayesha@edulive.test (also hamza@, sara@, bilal@) |

Class code: `WEB101`. To try a live class, sign in as the teacher in one browser and a student in another (or a private window), start the class and join from both.

```bash
npm test         # 6 integration tests
```

## Architecture

```
Browser (vanilla JS modules)
  |-- REST /api/*  -----> Express routes ----> SQLite (users, classes, sessions, attendance, quizzes, assignments)
  |-- Socket.IO  -------> live.js (rooms, chat, hands, pulse, polls, attendance)
  '-- WebRTC <------------------------------> other browsers (full mesh, signalled through Socket.IO)
```

```
server/   db.js (schema)  auth.js  routes.js (REST)  live.js (sockets)  seed.js  index.js
public/   index.html  css/style.css  js/{app,live,api,ui}.js  fonts/
test/     api.test.js
```

## Security notes

- Passwords hashed with scrypt and per-user salt; login attempts rate limited
- Session cookie is httpOnly, SameSite=Lax and Secure in production
- Every route checks class membership and role on the server; quiz answers never leave the server before submission
- All user content is HTML-escaped by the template helper (`h`), strict CSP with no inline scripts
- Uploads: PDF and images only, 8 MB limit, random file names, served with `nosniff`

## Deploying

- On Render (or any host): build command `npm install`, start command `npm start`. Set `NODE_ENV=production`, a long random `JWT_SECRET`, and `AUTO_SEED=true` if you want demo accounts recreated whenever the free disk resets.
- Camera and microphone need **HTTPS** (or localhost). Render, Railway and Fly provide it automatically.
- SQLite and uploads live in `DATA_DIR`. Mount a persistent disk there, or the data is lost on redeploy.
- Docker: `docker build -t edulive . && docker run -p 3000:3000 -v edulive-data:/data edulive`
- Behind strict corporate or university networks WebRTC may need a TURN server. Add one to `ICE` in `public/js/live.js`.

## Known limits and roadmap

- Video uses a full mesh, so it suits small classes (the room is capped at 8 video participants). Scaling further means an SFU such as mediasoup or LiveKit.
- Recording captures the teacher's camera or shared screen with their microphone, not the students. Files are stored in `DATA_DIR`, so free hosts with a resetting disk lose them.
- Reminders work while the app is open in a tab (no background push or email yet).
- Set `TEACHER_CODE` so only people who know the code can sign up as teachers.

## Author

Built by [Your Name].

## License

MIT (see LICENSE)
