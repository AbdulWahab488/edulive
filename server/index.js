'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const routes = require('./routes');
const attachLive = require('./live');
const { seedDemo } = require('./seed');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    if (process.env.NODE_ENV === 'production') {
      if (req.headers['x-forwarded-proto'] === 'http') return res.redirect(301, 'https://' + req.headers.host + req.originalUrl);
      res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    res.set({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-src 'self'; object-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
    });
    next();
  });
  app.use(routes);
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
  return app;
}

function start(port = process.env.PORT || 3000) {
  if (process.env.AUTO_SEED === 'true' && seedDemo()) console.log('Demo data created (AUTO_SEED).');
  const app = createApp();
  const server = http.createServer(app);
  attachLive(new Server(server));
  return new Promise(res => server.listen(port, () => res(server)));
}

module.exports = { createApp, start };
if (require.main === module) {
  start().then(s => console.log(`EduLive running on http://localhost:${s.address().port}`));
}
