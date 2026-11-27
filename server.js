'use strict';
/* Wegenwerken Interface – server zonder externe dependencies.
 *
 * Rollen
 *   gemeente  = hoofdeigenaar van zijn gemeente: werven, team, instellingen, embed
 *   aannemer  = uitgenodigd door de gemeente; mag enkel updates publiceren op werven
 *               waartoe de gemeente toegang heeft gegeven
 * Inwoners hebben geen account: hun adressen/routes blijven op hun toestel.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const auth = require('./lib/auth');
const { loadDb, newInvite, rid } = require('./lib/store');

const STATUSSEN = ['gepland', 'actief', 'hinder', 'afgesloten', 'afgerond'];
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const CSP_BASE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: https://*.tile.openstreetmap.org; " +
  "connect-src 'self' https://nominatim.openstreetmap.org https://router.project-osrm.org; " +
  "base-uri 'none'; form-action 'self'; object-src 'none'";

const httpError = (status, message) => Object.assign(new Error(message), { status });

function createApp({ dataFile, demo = false, publicUrl = '', secureCookies = false }) {
  const { db, save } = loadDb(dataFile, { demo });
  const limiter = auth.createLimiter();
  const streams = new Map(); // gemeenteId -> Set<res>

  // ---------- helpers ----------
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  async function readJson(req) {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw httpError(415, 'JSON verwacht');
    let size = 0; const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > 200_000) throw httpError(413, 'Aanvraag te groot');
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
    catch { throw httpError(400, 'Ongeldige JSON'); }
  }

  const tekst = (v, max, { verplicht = false, label = 'Veld' } = {}) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (verplicht && !s) throw httpError(400, `${label} is verplicht`);
    if (s.length > max) throw httpError(400, `${label} is te lang (max ${max})`);
    return s;
  };
  const datum = (v) => {
    if (v == null || v === '') return '';
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw httpError(400, 'Ongeldige datum (JJJJ-MM-DD)');
    return v;
  };
  const geometrie = (g) => {
    if (!Array.isArray(g) || g.length < 2 || g.length > 500) throw httpError(400, 'Geometrie: 2 tot 500 punten');
    for (const p of g) {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180) throw httpError(400, 'Ongeldig coördinaat');
    }
    return g;
  };
  const email = (v) => {
    const s = tekst(v, 120, { verplicht: true, label: 'E-mail' }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw httpError(400, 'Ongeldig e-mailadres');
    return s;
  };
  const wachtwoord = (v) => {
    if (typeof v !== 'string' || v.length < auth.MIN_PASSWORD) throw httpError(400, `Wachtwoord: minstens ${auth.MIN_PASSWORD} tekens`);
    if (v.length > 200) throw httpError(400, 'Wachtwoord te lang');
    return v;
  };

  const gemeenteBySlug = (slug) => db.gemeenten.find((g) => g.slug === slug);
  const gemeenteOf = (user) => db.gemeenten.find((g) => g.id === user.gemeenteId);

  const huidig = (p) => {
    const l = p.updates[p.updates.length - 1];
    return l
      ? { status: l.status, bericht: l.bericht, omleiding: l.omleiding, vertragingMin: l.vertragingMin, tijdstip: l.tijdstip, verwachtEinde: l.verwachtEinde }
      : { status: 'gepland', bericht: '', omleiding: '', vertragingMin: 0, tijdstip: null, verwachtEinde: '' };
  };
  const publicView = (p) => ({
    id: p.id, naam: p.naam, straat: p.straat, beschrijving: p.beschrijving,
    geometrie: p.geometrie, start: p.start, einde: p.einde, huidig: huidig(p),
  });
  const adminView = (p) => ({
    ...publicView(p), toegang: p.toegang,
    updates: [...p.updates].reverse(),
  });
  const userView = (u) => ({
    id: u.id, email: u.email, naam: u.naam, bedrijf: u.bedrijf, rol: u.rol, eigenaar: !!u.eigenaar,
    actief: u.actief, uitgenodigd: !u.hash,
  });
  const gemeenteView = (g) => ({
    slug: g.slug, naam: g.naam, land: g.land, centrum: g.centrum, zoom: g.zoom, kleur: g.kleur, websites: g.websites,
  });

  function broadcast(gemeenteId, event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams.get(gemeenteId) || []) res.write(msg);
  }

  // ---------- sessies ----------
  function currentUser(req) {
    const token = auth.parseCookies(req.headers.cookie).wi_session;
    if (!token) return null;
    const h = auth.sha(token);
    const s = db.sessions.find((x) => x.hash === h && x.expires > Date.now());
    const u = s && db.users.find((x) => x.id === s.userId);
    return u && u.actief ? u : null;
  }
  function startSession(req, res, user) {
    const token = auth.newToken();
    db.sessions = db.sessions.filter((s) => s.expires > Date.now());
    db.sessions.push({ hash: auth.sha(token), userId: user.id, expires: Date.now() + auth.SESSION_DAYS * 864e5 });
    save();
    const secure = secureCookies || req.headers['x-forwarded-proto'] === 'https';
    return `wi_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${auth.SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  }
  const endSessions = (userId) => { db.sessions = db.sessions.filter((s) => s.userId !== userId); };

  const needUser = (ctx) => { if (!ctx.user) throw httpError(401, 'Niet aangemeld'); return ctx.user; };
  const needGemeente = (ctx) => {
    const u = needUser(ctx);
    if (u.rol !== 'gemeente') throw httpError(403, 'Enkel de gemeente mag dit');
    return u;
  };
  const baseUrl = (req) => publicUrl || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler) =>
    routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

  // -- publiek (inwoners, widget) --
  route('GET', '/api/health', ({ res }) => send(res, 200, { ok: true }));
  route('GET', '/api/gemeenten', ({ res }) => send(res, 200, db.gemeenten.map((g) => ({ slug: g.slug, naam: g.naam }))));

  route('GET', '/api/g/:slug', ({ res, params }) => {
    const g = gemeenteBySlug(params.slug);
    if (!g) throw httpError(404, 'Gemeente niet gevonden');
    send(res, 200, gemeenteView(g));
  });
  route('GET', '/api/g/:slug/projects', ({ res, params }) => {
    const g = gemeenteBySlug(params.slug);
    if (!g) throw httpError(404, 'Gemeente niet gevonden');
    send(res, 200, db.projects.filter((p) => p.gemeenteId === g.id).map(publicView));
  });
  route('GET', '/api/g/:slug/events', ({ req, res, params }) => {
    const g = gemeenteBySlug(params.slug);
    if (!g) throw httpError(404, 'Gemeente niet gevonden');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 5000\n\n');
    if (!streams.has(g.id)) streams.set(g.id, new Set());
    streams.get(g.id).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); streams.get(g.id).delete(res); });
    return 'stream';
  });
  // Waze for Cities (CIFS)-achtige feed met volledige afsluitingen. Zie README: valideren bij Waze.
  route('GET', '/api/g/:slug/cifs', ({ res, params }) => {
    const g = gemeenteBySlug(params.slug);
    if (!g) throw httpError(404, 'Gemeente niet gevonden');
    const incidents = db.projects.filter((p) => p.gemeenteId === g.id && huidig(p).status === 'afgesloten').map((p) => ({
      id: p.id, type: 'ROAD_CLOSED', subtype: 'ROAD_CLOSED_CONSTRUCTION', street: p.straat,
      description: huidig(p).bericht, polyline: p.geometrie.map(([la, ln]) => `${la} ${ln}`).join(' '),
      starttime: p.start ? `${p.start}T00:00:00+00:00` : undefined,
      endtime: (huidig(p).verwachtEinde || p.einde) ? `${huidig(p).verwachtEinde || p.einde}T23:59:00+00:00` : undefined,
    }));
    send(res, 200, { incidents });
  });

  // -- authenticatie --
  route('POST', '/api/auth/login', async (ctx) => {
    const b = await readJson(ctx.req);
    const mail = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const key = `${ctx.req.socket.remoteAddress}|${mail}`;
    if (limiter.blocked(key)) throw httpError(429, 'Te veel pogingen, probeer later opnieuw');
    const user = db.users.find((u) => u.email === mail && u.actief);
    if (!user || !auth.verifyPassword(String(b.password ?? ''), user)) {
      limiter.fail(key);
      throw httpError(401, 'E-mail of wachtwoord klopt niet');
    }
    limiter.clear(key);
    send(ctx.res, 200, { user: userView(user), gemeente: gemeenteView(gemeenteOf(user)) },
      { 'set-cookie': startSession(ctx.req, ctx.res, user) });
  });
  route('POST', '/api/auth/logout', async ({ req, res, user }) => {
    if (user) { endSessions(user.id); save(); }
    send(res, 200, { ok: true }, { 'set-cookie': 'wi_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  });
  route('GET', '/api/auth/me', (ctx) => {
    const u = needUser(ctx);
    send(ctx.res, 200, { user: userView(u), gemeente: gemeenteView(gemeenteOf(u)) });
  });
  const inviteUser = (token) => {
    const h = auth.sha(token);
    return db.users.find((u) => u.inviteHash === h && u.inviteExpires > Date.now());
  };
  route('GET', '/api/auth/invite/:token', ({ res, params }) => {
    const u = inviteUser(params.token);
    if (!u) throw httpError(404, 'Uitnodiging ongeldig of verlopen');
    send(res, 200, { naam: u.naam, email: u.email, rol: u.rol, gemeente: gemeenteOf(u).naam });
  });
  route('POST', '/api/auth/invite/:token', async (ctx) => {
    const u = inviteUser(ctx.params.token);
    if (!u) throw httpError(404, 'Uitnodiging ongeldig of verlopen');
    const b = await readJson(ctx.req);
    Object.assign(u, auth.hashPassword(wachtwoord(b.password)), { inviteHash: null, inviteExpires: null, actief: true });
    send(ctx.res, 200, { user: userView(u), gemeente: gemeenteView(gemeenteOf(u)) },
      { 'set-cookie': startSession(ctx.req, ctx.res, u) });
  });

  // -- beheer: werven --
  const toegankelijk = (u, p) => p.gemeenteId === u.gemeenteId && (u.rol === 'gemeente' || p.toegang.includes(u.id));
  const findProject = (u, id) => {
    const p = db.projects.find((x) => x.id === id && x.gemeenteId === u.gemeenteId);
    if (!p) throw httpError(404, 'Werf niet gevonden');
    return p;
  };
  const toegangIds = (u, ids) => {
    if (!Array.isArray(ids)) throw httpError(400, 'toegang moet een lijst zijn');
    const geldig = new Set(db.users.filter((x) => x.gemeenteId === u.gemeenteId && x.rol === 'aannemer').map((x) => x.id));
    for (const id of ids) if (!geldig.has(id)) throw httpError(400, 'Onbekende aannemer');
    return [...new Set(ids)];
  };

  route('GET', '/api/admin/projects', (ctx) => {
    const u = needUser(ctx);
    send(ctx.res, 200, db.projects.filter((p) => toegankelijk(u, p)).map(adminView));
  });
  route('POST', '/api/admin/projects', async (ctx) => {
    const u = needGemeente(ctx);
    const b = await readJson(ctx.req);
    const p = {
      id: rid('p'), gemeenteId: u.gemeenteId,
      naam: tekst(b.naam, 120, { verplicht: true, label: 'Naam' }), straat: tekst(b.straat, 120),
      beschrijving: tekst(b.beschrijving, 1000), geometrie: geometrie(b.geometrie),
      start: datum(b.start), einde: datum(b.einde),
      toegang: b.toegang ? toegangIds(u, b.toegang) : [], updates: [],
    };
    db.projects.push(p); save();
    broadcast(u.gemeenteId, 'project', { id: p.id });
    send(ctx.res, 201, adminView(p));
  });
  route('PATCH', '/api/admin/projects/:id', async (ctx) => {
    const u = needGemeente(ctx);
    const p = findProject(u, ctx.params.id);
    const b = await readJson(ctx.req);
    if ('naam' in b) p.naam = tekst(b.naam, 120, { verplicht: true, label: 'Naam' });
    if ('straat' in b) p.straat = tekst(b.straat, 120);
    if ('beschrijving' in b) p.beschrijving = tekst(b.beschrijving, 1000);
    if ('geometrie' in b) p.geometrie = geometrie(b.geometrie);
    if ('start' in b) p.start = datum(b.start);
    if ('einde' in b) p.einde = datum(b.einde);
    if ('toegang' in b) p.toegang = toegangIds(u, b.toegang);
    save(); broadcast(u.gemeenteId, 'project', { id: p.id });
    send(ctx.res, 200, adminView(p));
  });
  route('DELETE', '/api/admin/projects/:id', (ctx) => {
    const u = needGemeente(ctx);
    const p = findProject(u, ctx.params.id);
    db.projects = db.projects.filter((x) => x !== p); save();
    broadcast(u.gemeenteId, 'project', { id: p.id });
    send(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/admin/projects/:id/updates', async (ctx) => {
    const u = needUser(ctx);
    const p = findProject(u, ctx.params.id);
    if (!toegankelijk(u, p)) throw httpError(403, 'Je hebt geen toegang tot deze werf');
    const b = await readJson(ctx.req);
    if (!STATUSSEN.includes(b.status)) throw httpError(400, 'Ongeldige status');
    const vertraging = Number(b.vertragingMin ?? 0);
    if (!Number.isInteger(vertraging) || vertraging < 0 || vertraging > 240) throw httpError(400, 'Extra reistijd: 0 tot 240 minuten');
    const update = {
      id: rid('u'), tijdstip: new Date().toISOString(), status: b.status,
      bericht: tekst(b.bericht, 600, { verplicht: true, label: 'Bericht' }),
      omleiding: tekst(b.omleiding, 400), vertragingMin: vertraging, verwachtEinde: datum(b.verwachtEinde),
      auteur: u.bedrijf ? `${u.naam} (${u.bedrijf})` : u.naam, auteurId: u.id, // altijd van het account, nooit van de client
    };
    p.updates.push(update);
    if (p.updates.length > 365) p.updates.shift();
    save();
    broadcast(u.gemeenteId, 'update', { projectId: p.id, updateId: update.id });
    send(ctx.res, 201, adminView(p));
  });

  // -- beheer: team (enkel gemeente) --
  route('GET', '/api/admin/users', (ctx) => {
    const u = needGemeente(ctx);
    send(ctx.res, 200, db.users.filter((x) => x.gemeenteId === u.gemeenteId).map(userView));
  });
  route('POST', '/api/admin/users', async (ctx) => {
    const u = needGemeente(ctx);
    const b = await readJson(ctx.req);
    const mail = email(b.email);
    if (db.users.some((x) => x.email === mail)) throw httpError(409, 'Dit e-mailadres is al in gebruik');
    const rol = b.rol === 'gemeente' ? 'gemeente' : 'aannemer';
    const inv = newInvite();
    const nieuw = {
      id: rid('u'), gemeenteId: u.gemeenteId, email: mail,
      naam: tekst(b.naam, 80, { verplicht: true, label: 'Naam' }), bedrijf: tekst(b.bedrijf, 80),
      rol, eigenaar: false, actief: true, hash: null, salt: null, inviteHash: inv.hash, inviteExpires: inv.expires,
    };
    db.users.push(nieuw); save();
    send(ctx.res, 201, { user: userView(nieuw), uitnodigingsLink: `${baseUrl(ctx.req)}/beheer?uitnodiging=${inv.token}` });
  });
  route('POST', '/api/admin/users/:id/uitnodiging', (ctx) => {
    const u = needGemeente(ctx);
    const t = db.users.find((x) => x.id === ctx.params.id && x.gemeenteId === u.gemeenteId);
    if (!t) throw httpError(404, 'Gebruiker niet gevonden');
    const inv = newInvite();
    Object.assign(t, { inviteHash: inv.hash, inviteExpires: inv.expires }); save();
    send(ctx.res, 200, { uitnodigingsLink: `${baseUrl(ctx.req)}/beheer?uitnodiging=${inv.token}` });
  });
  route('PATCH', '/api/admin/users/:id', async (ctx) => {
    const u = needGemeente(ctx);
    const t = db.users.find((x) => x.id === ctx.params.id && x.gemeenteId === u.gemeenteId);
    if (!t) throw httpError(404, 'Gebruiker niet gevonden');
    if (t.eigenaar || t.id === u.id) throw httpError(400, 'De eigenaar of jezelf kan je niet deactiveren');
    const b = await readJson(ctx.req);
    if (typeof b.actief === 'boolean') {
      t.actief = b.actief;
      if (!b.actief) endSessions(t.id); // toegang direct afgesneden
    }
    save();
    send(ctx.res, 200, userView(t));
  });

  // -- beheer: gemeente-instellingen --
  route('PATCH', '/api/admin/gemeente', async (ctx) => {
    const u = needGemeente(ctx);
    const g = gemeenteOf(u);
    const b = await readJson(ctx.req);
    if ('naam' in b) g.naam = tekst(b.naam, 80, { verplicht: true, label: 'Naam' });
    if ('kleur' in b) {
      if (!/^#[0-9a-fA-F]{6}$/.test(b.kleur)) throw httpError(400, 'Kleur: #rrggbb');
      g.kleur = b.kleur;
    }
    if ('websites' in b) {
      if (!Array.isArray(b.websites) || b.websites.length > 10) throw httpError(400, 'Maximaal 10 websites');
      g.websites = [...new Set(b.websites.map((w) => {
        try {
          const url = new URL(String(w));
          if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error();
          return url.origin;
        } catch { throw httpError(400, `Ongeldige website: ${String(w).slice(0, 60)} (gebruik https://…)`); }
      }))];
    }
    if ('centrum' in b) {
      if (!Array.isArray(b.centrum) || b.centrum.length !== 2 || !b.centrum.every(Number.isFinite)) throw httpError(400, 'Ongeldig centrum');
      g.centrum = b.centrum;
    }
    save();
    send(ctx.res, 200, gemeenteView(g));
  });

  // ---------- statische bestanden ----------
  function frameAncestors(gemeente) {
    if (!gemeente) return "'none'";
    return gemeente.websites.length ? `'self' ${gemeente.websites.join(' ')}` : '*';
  }
  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    let embedGemeente;
    if (rel === '/' || /^\/g\/[a-z0-9-]+$/.test(rel)) rel = '/index.html';
    else if (rel === '/beheer') rel = '/beheer.html';
    else if (/^\/embed\/[a-z0-9-]+$/.test(rel)) { embedGemeente = gemeenteBySlug(rel.split('/')[2]); rel = '/embed.html'; }
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Niet gevonden'); }
      const isEmbed = rel === '/embed.html';
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin',
        'content-security-policy': `${CSP_BASE}; frame-ancestors ${isEmbed ? frameAncestors(embedGemeente) : "'none'"}`,
        ...(path.extname(file) === '.html' ? { 'cache-control': 'no-cache' } : {}),
      });
      res.end(buf);
    });
  }

  // ---------- server ----------
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        // Mutaties enkel vanaf dezelfde origin (naast SameSite=Strict en JSON-only).
        if (req.method !== 'GET' && req.headers.origin) {
          let ok = false;
          try { ok = new URL(req.headers.origin).host === req.headers.host; } catch { /* ongeldig */ }
          if (!ok) throw httpError(403, 'Origin niet toegestaan');
        }
        const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
        if (!r) throw httpError(404, 'Niet gevonden');
        const params = url.pathname.match(r.re).groups || {};
        const result = await r.handler({ req, res, url, params, user: currentUser(req) });
        if (result === 'stream') return;
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'Methode niet toegestaan');
      serveStatic(req, res, url);
    } catch (e) {
      if (res.headersSent) return res.end();
      const status = e.status || 500;
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Interne fout' : e.message });
    }
  });
  server.on('close', () => { for (const set of streams.values()) for (const c of set) c.end(); });
  server.db = db; // voor tests en CLI
  server.saveDb = save;
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const production = process.env.NODE_ENV === 'production';
  const dataFile = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
  const demo = !production && process.env.DEMO !== '0';
  const app = createApp({
    dataFile, demo, publicUrl: process.env.PUBLIC_URL || '', secureCookies: production,
  });
  app.listen(port, () => {
    console.log(`Wegenwerken Interface draait op http://localhost:${port}`);
    console.log(`  Inwoners-app: /g/<gemeente>    Beheer: /beheer    Widget: /embed/<gemeente>`);
    if (app.db.users.some((u) => u.email.endsWith('.test'))) {
      console.log('  DEMO-accounts (alleen ontwikkeling): gemeente@voorbeeld.test / aannemer@bouwbedrijf.test, wachtwoord "demo-wachtwoord"');
    }
    if (!app.db.gemeenten.length) console.log('  Nog geen gemeenten. Maak er een aan met: npm run create-gemeente -- <naam> <slug> <e-mail>');
  });
}
