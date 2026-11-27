'use strict';
/* Wegenwerken Interface – server zonder externe dependencies.
 *  - Publieke API: werven + dagelijkse updates (lezen)
 *  - Beheer-API: werven aanmaken en updates publiceren (Bearer-token)
 *  - SSE-stroom (/api/events) zodat apps live updates krijgen
 * Routes van inwoners blijven op het toestel: de server ontvangt nooit locatiegegevens. */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { seed } = require('./lib/seed');

const STATUSSEN = ['gepland', 'actief', 'hinder', 'afgesloten', 'afgerond'];
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};

function createApp({ dataFile, adminToken }) {
  let db;
  try {
    db = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  } catch {
    db = seed();
    persist();
  }
  const clients = new Set();

  function persist() {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    const tmp = dataFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, dataFile); // atomisch
  }

  const huidig = (p) => {
    const laatste = p.updates[p.updates.length - 1];
    return laatste
      ? { status: laatste.status, bericht: laatste.bericht, omleiding: laatste.omleiding,
          vertragingMin: laatste.vertragingMin, tijdstip: laatste.tijdstip }
      : { status: 'gepland', bericht: '', omleiding: '', vertragingMin: 0, tijdstip: null };
  };
  const view = (p, metHistoriek = false) => {
    const { updates, ...rest } = p;
    return { ...rest, huidig: huidig(p), ...(metHistoriek ? { updates: [...updates].reverse() } : {}) };
  };

  function broadcast(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }

  // ---- validatie ----
  const tekst = (v, max, { verplicht = false } = {}) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (verplicht && !s) throw httpError(400, 'Verplicht veld ontbreekt');
    if (s.length > max) throw httpError(400, `Tekst te lang (max ${max})`);
    return s;
  };
  const datum = (v) => {
    if (v == null || v === '') return '';
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) {
      throw httpError(400, 'Ongeldige datum (verwacht JJJJ-MM-DD)');
    }
    return v;
  };
  const geometrie = (g) => {
    if (!Array.isArray(g) || g.length < 2 || g.length > 500) throw httpError(400, 'Geometrie: 2 tot 500 punten');
    for (const p of g) {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
          Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180) throw httpError(400, 'Ongeldig coördinaat');
    }
    return g;
  };

  function httpError(status, message) {
    return Object.assign(new Error(message), { status });
  }
  const id = (prefix) => `${prefix}-${crypto.randomBytes(5).toString('hex')}`;

  function authorized(req) {
    const header = req.headers.authorization || '';
    const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
    const expected = Buffer.from(adminToken);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }
  const requireAuth = (req) => { if (!authorized(req)) throw httpError(401, 'Niet toegestaan'); };

  async function readJson(req) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > 200_000) throw httpError(413, 'Aanvraag te groot');
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
    catch { throw httpError(400, 'Ongeldige JSON'); }
  }

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  // ---- API ----
  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // zonder 'api'
    const method = req.method;

    if (parts[0] === 'health') return send(res, 200, { ok: true });

    if (parts[0] === 'events' && method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive',
      });
      res.write('retry: 5000\n\n');
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }

    if (parts[0] === 'login' && method === 'POST') {
      return send(res, authorized(req) ? 200 : 401, { ok: authorized(req) });
    }

    if (parts[0] !== 'projects') throw httpError(404, 'Niet gevonden');

    if (parts.length === 1 && method === 'GET') return send(res, 200, db.projects.map((p) => view(p)));

    if (parts.length === 1 && method === 'POST') {
      requireAuth(req);
      const b = await readJson(req);
      const project = {
        id: id('p'),
        naam: tekst(b.naam, 120, { verplicht: true }),
        straat: tekst(b.straat, 120),
        beschrijving: tekst(b.beschrijving, 1000),
        geometrie: geometrie(b.geometrie),
        start: datum(b.start),
        einde: datum(b.einde),
        updates: [],
      };
      db.projects.push(project);
      persist();
      broadcast('project', { id: project.id });
      return send(res, 201, view(project, true));
    }

    const project = db.projects.find((p) => p.id === parts[1]);
    if (!project) throw httpError(404, 'Werf niet gevonden');

    if (parts.length === 2 && method === 'GET') return send(res, 200, view(project, true));

    if (parts[2] === 'updates' && parts.length === 3 && method === 'POST') {
      requireAuth(req);
      const b = await readJson(req);
      if (!STATUSSEN.includes(b.status)) throw httpError(400, 'Ongeldige status');
      const vertraging = Number(b.vertragingMin ?? 0);
      if (!Number.isInteger(vertraging) || vertraging < 0 || vertraging > 240) {
        throw httpError(400, 'Vertraging: geheel getal tussen 0 en 240 minuten');
      }
      const update = {
        id: id('u'),
        tijdstip: new Date().toISOString(),
        status: b.status,
        bericht: tekst(b.bericht, 600, { verplicht: true }),
        omleiding: tekst(b.omleiding, 400),
        vertragingMin: vertraging,
        verwachtEinde: datum(b.verwachtEinde),
        auteur: tekst(b.auteur, 80),
      };
      project.updates.push(update);
      if (project.updates.length > 365) project.updates.shift();
      persist();
      broadcast('update', { projectId: project.id, updateId: update.id });
      return send(res, 201, view(project, true));
    }

    throw httpError(404, 'Niet gevonden');
  }

  // ---- statische bestanden ----
  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    if (rel === '/beheer') rel = '/beheer.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Niet gevonden'); }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      });
      res.end(buf);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'Methode niet toegestaan');
      serveStatic(req, res, url);
    } catch (e) {
      if (res.headersSent) return res.end();
      const status = e.status || 500;
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Interne fout' : e.message });
    }
  });
  server.on('close', () => { for (const c of clients) c.end(); });
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const adminToken = process.env.ADMIN_TOKEN || 'werfleider';
  if (!process.env.ADMIN_TOKEN) {
    console.warn('⚠  ADMIN_TOKEN niet ingesteld: standaardtoken "werfleider" (alleen voor ontwikkeling!).');
  }
  const dataFile = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
  createApp({ dataFile, adminToken }).listen(port, () => {
    console.log(`Wegenwerken Interface draait op http://localhost:${port}`);
    console.log(`  Inwoners-app:  http://localhost:${port}/`);
    console.log(`  Werfleider:    http://localhost:${port}/beheer`);
  });
}
