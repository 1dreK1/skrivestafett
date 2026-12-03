'use strict';

// Lokal utviklingsserver. På Vercel brukes api/index.js og statiske filer fra public/.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handle } = require('./lib/app');
const { getDb } = require('./lib/db');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  if (rel === '/teacher') rel = '/teacher.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Ikke funnet');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return handle(req, res);
  if (req.method === 'GET') return serveStatic(req, res, url);
  res.writeHead(405);
  res.end();
});

getDb()
  .then((db) => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log('\nSkrivestafett kjører lokalt (database: ' + db.kind + ')\n');
      console.log('  Lærerkonsoll:  http://localhost:' + PORT + '/teacher');
      for (const list of Object.values(os.networkInterfaces())) {
        for (const i of list || []) {
          if (i.family === 'IPv4' && !i.internal) console.log('  Elever:        http://' + i.address + ':' + PORT);
        }
      }
      if (!process.env.TEACHER_PASSWORD) console.log('\n  Lærerpassord (lokalt standardpassord): laerer');
      console.log('');
    });
  })
  .catch((e) => {
    console.error('Kunne ikke koble til databasen:', e.message);
    process.exit(1);
  });
