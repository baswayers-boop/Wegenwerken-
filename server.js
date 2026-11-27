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
const crypto = require('node:crypto');
const auth = require('./lib/auth');
const { loadDb, newInvite, rid } = require('./lib/store');
const { createMailer } = require('./lib/mail');
const zlib = require('node:zlib');
const registreerNieuwsbrief = require('./lib/nieuwsbrief');
const registreerPush = require('./lib/push');
const registreerSso = require('./lib/sso');

const STATUSSEN = ['gepland', 'actief', 'hinder', 'afgesloten', 'afgerond'];
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const CSP_BASE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: https:; " +
  "connect-src 'self' https://nominatim.openstreetmap.org https://router.project-osrm.org; " +
  "base-uri 'none'; form-action 'self'; object-src 'none'";

const httpError = (status, message) => Object.assign(new Error(message), { status });

function createApp({ dataFile, demo = false, publicUrl = '', secureCookies = false, trustProxy = false, retentionDays = 365, mailer = createMailer(), pushSender }) {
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
  const HINDER = ['geen', 'hinder', 'afgesloten'];
  const fasesVal = (f) => {
    if (!Array.isArray(f) || f.length > 30) throw httpError(400, 'Planning: maximaal 30 fases');
    return f.map((x) => {
      const start = datum(x.start), einde = datum(x.einde);
      if (!start || !einde) throw httpError(400, 'Elke fase heeft een start- en einddatum nodig');
      if (start > einde) throw httpError(400, 'Een fase kan niet eindigen voor ze begint');
      if (!HINDER.includes(x.hinder || 'geen')) throw httpError(400, 'Ongeldige hinder');
      return { id: rid('f'), titel: tekst(x.titel, 80, { verplicht: true, label: 'Titel van de fase' }), start, einde,
        omschrijving: tekst(x.omschrijving, 300), hinder: x.hinder || 'geen' };
    }).sort((a, b) => a.start.localeCompare(b.start));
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

  const faqVan = (gemeenteId, projectId) => db.berichten
    .filter((t) => t.gemeenteId === gemeenteId && t.publiek && t.projectId === projectId)
    .map((t) => ({ id: t.id, vraag: t.faqVraag, antwoord: t.faqAntwoord }));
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
    faq: faqVan(p.gemeenteId, p.id), fases: p.fases || [],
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
    accent: g.accent || '#f5b400', lettertype: g.lettertype || 'systeem', radius: g.radius || 'rond', logoUrl: g.logoUrl || '',
    ssoActief: !!(g.sso?.issuer && g.sso?.clientId && (g.sso.domeinen || []).length),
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

  const clientIp = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;

  // ---------- hooks, audit ----------
  const updateHooks = [];
  const onUpdate = (fn) => updateHooks.push(fn);
  function audit(u, actie, details = {}) {
    db.audit.push({ tijd: new Date().toISOString(), gemeenteId: u.gemeenteId, userId: u.id, naam: u.naam, actie, details });
    if (db.audit.length > 5000) db.audit.splice(0, db.audit.length - 5000);
    save();
  }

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
  // Bij verplichte SSO kunnen medewerkers met een SSO-domein niet met een wachtwoord aanmelden; de eigenaar blijft
  // een noodtoegang (break-glass) houden voor als de identiteitsprovider uitvalt.
  const ssoVerplicht = (u) => {
    const sso = gemeenteOf(u)?.sso;
    return !!(sso?.verplicht && !u.eigenaar && (sso.domeinen || []).includes(u.email.split('@')[1]));
  };
  route('POST', '/api/auth/login', async (ctx) => {
    const b = await readJson(ctx.req);
    const mail = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const key = `${clientIp(ctx.req)}|${mail}`;
    if (limiter.blocked(key)) throw httpError(429, 'Te veel pogingen, probeer later opnieuw');
    const user = db.users.find((u) => u.email === mail && u.actief);
    if (!user || !auth.verifyPassword(String(b.password ?? ''), user)) {
      limiter.fail(key);
      throw httpError(401, 'E-mail of wachtwoord klopt niet');
    }
    limiter.clear(key);
    if (ssoVerplicht(user)) throw httpError(403, 'Je gemeente vraagt aanmelden via SSO (eenmalige aanmelding)');
    audit(user, 'aanmelden.wachtwoord', {});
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
      toegang: b.toegang ? toegangIds(u, b.toegang) : [], updates: [], fases: b.fases ? fasesVal(b.fases) : [],
    };
    db.projects.push(p); save();
    broadcast(u.gemeenteId, 'project', { id: p.id });
    audit(u, 'werf.aangemaakt', { werf: p.naam });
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
    audit(u, 'werf.gewijzigd', { werf: p.naam, velden: Object.keys(b) });
    send(ctx.res, 200, adminView(p));
  });
  route('DELETE', '/api/admin/projects/:id', (ctx) => {
    const u = needGemeente(ctx);
    const p = findProject(u, ctx.params.id);
    db.projects = db.projects.filter((x) => x !== p); save();
    audit(u, 'werf.verwijderd', { werf: p.naam });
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
    audit(u, 'update.gepubliceerd', { werf: p.naam, status: update.status });
    kit.publicBase = baseUrl(ctx.req);
    for (const hk of updateHooks) Promise.resolve().then(() => hk(gemeenteOf(u), p, update)).catch((e) => console.error('Hook mislukt:', e.message));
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
    audit(u, 'gebruiker.uitgenodigd', { email: mail, rol });
    const link = `${baseUrl(ctx.req)}/beheer?uitnodiging=${inv.token}`;
    mailUitnodiging(nieuw, link);
    send(ctx.res, 201, { user: userView(nieuw), uitnodigingsLink: link, mailVerstuurd: mailer.live });
  });
  route('POST', '/api/admin/users/:id/uitnodiging', (ctx) => {
    const u = needGemeente(ctx);
    const t = db.users.find((x) => x.id === ctx.params.id && x.gemeenteId === u.gemeenteId);
    if (!t) throw httpError(404, 'Gebruiker niet gevonden');
    const inv = newInvite();
    Object.assign(t, { inviteHash: inv.hash, inviteExpires: inv.expires }); save();
    const link = `${baseUrl(ctx.req)}/beheer?uitnodiging=${inv.token}`;
    mailUitnodiging(t, link);
    send(ctx.res, 200, { uitnodigingsLink: link, mailVerstuurd: mailer.live });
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
      audit(u, b.actief ? 'gebruiker.geheractiveerd' : 'gebruiker.gedeactiveerd', { email: t.email });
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
    if ('accent' in b) {
      if (!/^#[0-9a-fA-F]{6}$/.test(b.accent)) throw httpError(400, 'Accentkleur: #rrggbb');
      g.accent = b.accent;
    }
    if ('lettertype' in b) {
      if (!['systeem', 'serif', 'afgerond'].includes(b.lettertype)) throw httpError(400, 'Ongeldig lettertype');
      g.lettertype = b.lettertype;
    }
    if ('radius' in b) {
      if (!['rond', 'strak'].includes(b.radius)) throw httpError(400, 'Ongeldige hoekstijl');
      g.radius = b.radius;
    }
    if ('logoUrl' in b) {
      if (b.logoUrl === '') g.logoUrl = '';
      else {
        let u; try { u = new URL(String(b.logoUrl)); } catch { throw httpError(400, 'Ongeldige logo-URL'); }
        if (u.protocol !== 'https:' || String(b.logoUrl).length > 300) throw httpError(400, 'Logo: een https-link (max 300 tekens)');
        g.logoUrl = u.href;
      }
    }
    if ('centrum' in b) {
      if (!Array.isArray(b.centrum) || b.centrum.length !== 2 || !b.centrum.every(Number.isFinite)) throw httpError(400, 'Ongeldig centrum');
      g.centrum = b.centrum;
    }
    save(); audit(u, 'instellingen.gewijzigd', { velden: Object.keys(b) });
    send(ctx.res, 200, gemeenteView(g));
  });

  // -- planning (fases) --
  route('PUT', '/api/admin/projects/:id/fases', async (ctx) => {
    const u = needUser(ctx);
    const p = findProject(u, ctx.params.id);
    if (!toegankelijk(u, p)) throw httpError(403, 'Je hebt geen toegang tot deze werf');
    const b = await readJson(ctx.req);
    p.fases = fasesVal(b.fases); save();
    broadcast(u.gemeenteId, 'project', { id: p.id });
    send(ctx.res, 200, adminView(p));
  });

  // -- agenda-feed (.ics) om te abonneren in Google/Apple/Outlook --
  const icsEsc = (t) => String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const icsFold = (line) => {
    const out = []; let cur = ''; let bytes = 0;
    for (const ch of line) {
      const n = Buffer.byteLength(ch);
      if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
      cur += ch; bytes += n;
    }
    out.push(cur);
    return out.join('\r\n ');
  };
  const ymd = (d) => d.replace(/-/g, '');
  const dagNa = (d) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
  function agendaIcs(g, projecten, base) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wegenwerken Interface//NL', 'CALSCALE:GREGORIAN',
      `X-WR-CALNAME:${icsEsc('Wegenwerken ' + g.naam)}`];
    for (const p of projecten) {
      const items = (p.fases || []).length
        ? p.fases.map((f) => ({ id: f.id, titel: `${p.naam}: ${f.titel}`, start: f.start, einde: f.einde, tekst: f.omschrijving, hinder: f.hinder }))
        : (p.start && p.einde ? [{ id: 'w', titel: p.naam, start: p.start, einde: p.einde, tekst: p.beschrijving, hinder: 'geen' }] : []);
      for (const it of items) {
        const icoon = it.hinder === 'afgesloten' ? '⛔' : it.hinder === 'hinder' ? '⚠️' : '🚧';
        const beschr = [it.tekst, it.hinder !== 'geen' ? `Verwachte impact: ${it.hinder}` : '', `Actuele status: ${base}/g/${g.slug}?werf=${p.id}`].filter(Boolean).join('\n');
        lines.push('BEGIN:VEVENT', `UID:${p.id}-${it.id}@wegenwerken`, `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${ymd(it.start)}`, `DTEND;VALUE=DATE:${ymd(dagNa(it.einde))}`,
          `SUMMARY:${icsEsc(icoon + ' ' + it.titel)}`, `DESCRIPTION:${icsEsc(beschr)}`,
          p.straat ? `LOCATION:${icsEsc(p.straat)}` : null, 'TRANSP:TRANSPARENT', 'END:VEVENT');
      }
    }
    lines.push('END:VCALENDAR');
    return lines.filter(Boolean).map(icsFold).join('\r\n') + '\r\n';
  }
  route('GET', '/api/g/:slug/agenda.ics', ({ req, res, params, url }) => {
    const g = gemeenteOr404(params.slug);
    let lijst = db.projects.filter((p) => p.gemeenteId === g.id);
    const werf = url.searchParams.get('werf');
    if (werf) lijst = lijst.filter((p) => p.id === werf);
    res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'public, max-age=300',
      'content-disposition': 'inline; filename="wegenwerken.ics"' });
    res.end(agendaIcs(g, lijst, baseUrl(req)));
  });

  // -- wachtwoord vergeten (gemeente & aannemer) --
  const resetLimiter = auth.createLimiter(5, 3600e3);
  const logMailFout = (e) => console.error('Mail verzenden mislukt:', e.message);
  const mailKop = (g) => `${g.naam} – Wegenwerken`;
  function mailUitnodiging(u, link) {
    const g = gemeenteOf(u);
    mailer.send({ to: u.email, subject: `Uitnodiging ${mailKop(g)}`,
      text: `Dag ${u.naam},\n\n${g.naam} nodigt je uit voor het beheer van wegenwerken (${u.rol === 'gemeente' ? 'gemeente' : 'aannemer'}).\nKies hier je wachtwoord (7 dagen geldig, eenmalig):\n${link}\n\nVerwachtte je dit niet? Dan kan je deze mail negeren.\n` }).catch(logMailFout);
  }
  route('POST', '/api/auth/vergeten', async (ctx) => {
    const b = await readJson(ctx.req);
    const mail = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const ok = () => send(ctx.res, 200, { ok: true }); // altijd hetzelfde antwoord: geen account-enumeratie
    if (mail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return ok();
    const kIp = 'ip|' + clientIp(ctx.req), kMail = 'm|' + mail;
    if (resetLimiter.blocked(kIp) || resetLimiter.blocked(kMail)) return ok();
    resetLimiter.fail(kIp); resetLimiter.fail(kMail);
    const u = db.users.find((x) => x.email === mail && x.actief);
    if (u && !ssoVerplicht(u)) {
      const t = newInvite();
      if (u.hash) {
        Object.assign(u, { resetHash: t.hash, resetExpires: Date.now() + 3600e3 }); save();
        const g = gemeenteOf(u);
        mailer.send({ to: u.email, subject: `Wachtwoord opnieuw instellen – ${mailKop(g)}`,
          text: `Dag ${u.naam},\n\nJe vroeg om je wachtwoord opnieuw in te stellen. Via deze link kies je een nieuw wachtwoord (1 uur geldig, eenmalig):\n${baseUrl(ctx.req)}/beheer?reset=${t.token}\n\nJe hebt dit niet gevraagd? Negeer deze mail; je wachtwoord blijft ongewijzigd.\n` }).catch(logMailFout);
      } else { // uitnodiging nog niet geaccepteerd: stuur een nieuwe uitnodiging
        Object.assign(u, { inviteHash: t.hash, inviteExpires: t.expires }); save();
        mailUitnodiging(u, `${baseUrl(ctx.req)}/beheer?uitnodiging=${t.token}`);
      }
    }
    ok();
  });
  const resetUser = (token) => { const h = auth.sha(token); return db.users.find((u) => u.resetHash === h && u.resetExpires > Date.now() && u.actief); };
  route('GET', '/api/auth/reset/:token', ({ res, params }) => {
    const u = resetUser(params.token);
    if (!u) throw httpError(404, 'Link ongeldig of verlopen');
    send(res, 200, { email: u.email });
  });
  route('POST', '/api/auth/reset/:token', async (ctx) => {
    const u = resetUser(ctx.params.token);
    if (!u) throw httpError(404, 'Link ongeldig of verlopen');
    const b = await readJson(ctx.req);
    Object.assign(u, auth.hashPassword(wachtwoord(b.password)), { resetHash: null, resetExpires: null });
    endSessions(u.id); save(); // overal afgemeld
    mailer.send({ to: u.email, subject: `Je wachtwoord is gewijzigd – ${mailKop(gemeenteOf(u))}`,
      text: `Dag ${u.naam},\n\nJe wachtwoord is zonet gewijzigd en je bent overal afgemeld. Was jij dit niet? Neem dan meteen contact op met je gemeente.\n` }).catch(logMailFout);
    send(ctx.res, 200, { ok: true });
  });

  // -- inwoners: gesprekken terugvinden op een nieuw toestel (enkel als ze een e-mail opgaven) --
  const herstelLimiter = auth.createLimiter(5, 3600e3);
  route('POST', '/api/g/:slug/berichten/herstel', async (ctx) => {
    const g = gemeenteOr404(ctx.params.slug);
    const b = await readJson(ctx.req);
    const mail = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const ok = () => send(ctx.res, 200, { ok: true });
    if (mail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return ok();
    const kIp = 'ip|' + clientIp(ctx.req), kMail = 'm|' + mail;
    if (herstelLimiter.blocked(kIp) || herstelLimiter.blocked(kMail)) return ok();
    herstelLimiter.fail(kIp); herstelLimiter.fail(kMail);
    const eigen = db.berichten.filter((t) => t.gemeenteId === g.id && t.email === mail);
    if (eigen.length) {
      const t = newInvite();
      for (const x of eigen) Object.assign(x, { herstelHash: t.hash, herstelExpires: Date.now() + 3600e3 });
      save();
      mailer.send({ to: mail, subject: `Je berichten terugvinden – ${mailKop(g)}`,
        text: `Dag,\n\nJe vroeg om je berichten aan ${g.naam} (${eigen.length}) terug te vinden op een nieuw toestel. Open deze link op dat toestel (1 uur geldig, eenmalig):\n${baseUrl(ctx.req)}/g/${g.slug}?herstel=${t.token}\n\nJe hebt dit niet gevraagd? Negeer deze mail.\n` }).catch(logMailFout);
    }
    ok();
  });
  route('POST', '/api/g/:slug/berichten/herstel/:token', async (ctx) => {
    const g = gemeenteOr404(ctx.params.slug);
    const h = auth.sha(ctx.params.token);
    const lijst = db.berichten.filter((t) => t.gemeenteId === g.id && t.herstelHash === h && t.herstelExpires > Date.now());
    if (!lijst.length) throw httpError(404, 'Link ongeldig of verlopen');
    const uit = lijst.slice(0, 50).map((t) => {
      const token = auth.newToken();
      (t.extraTokenHashes ||= []).push(auth.sha(token)); // andere toestellen blijven werken
      t.herstelHash = null; t.herstelExpires = null;
      return { id: t.id, token };
    });
    save();
    send(ctx.res, 200, { berichten: uit });
  });

  // -- berichten: vragen & feedback van inwoners --
  const CATEGORIEEN = ['vraag', 'feedback', 'probleem'];
  const STAT_BERICHT = ['open', 'beantwoord', 'gesloten'];
  const MAX_REACTIES = 50;
  const ticketLimiter = auth.createLimiter(5, 3600e3);   // nieuwe berichten per uur per ip
  const replyLimiter = auth.createLimiter(30, 3600e3);   // reacties per uur per ip

  const gemeenteOr404 = (slug) => { const g = gemeenteBySlug(slug); if (!g) throw httpError(404, 'Gemeente niet gevonden'); return g; };
  const tokenOk = (t, token) => {
    const a = Buffer.from(auth.sha(token));
    return [t.tokenHash, ...(t.extraTokenHashes || [])].some((h) => {
      const b = Buffer.from(h);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    });
  };
  function residentTicket(g, id, req) {
    const t = db.berichten.find((x) => x.id === id && x.gemeenteId === g.id);
    const token = String(req.headers['x-ticket-token'] || '');
    if (!t || !token || !tokenOk(t, token)) throw httpError(404, 'Bericht niet gevonden'); // lekt niet of het bestaat
    return t;
  }
  const residentView = (t) => ({
    id: t.id, categorie: t.categorie, projectId: t.projectId, status: t.status,
    aangemaakt: t.aangemaakt, bijgewerkt: t.bijgewerkt,
    berichten: t.berichten.map((m) => ({ van: m.van, auteur: m.van === 'inwoner' ? 'Jij' : m.auteur, tekst: m.tekst, tijdstip: m.tijdstip })),
  });
  const kanZien = (u, t) => {
    if (t.gemeenteId !== u.gemeenteId) return false;
    if (u.rol === 'gemeente') return true;
    const p = t.projectId && db.projects.find((x) => x.id === t.projectId);
    return !!p && p.toegang.includes(u.id);
  };
  const adminTicketView = (t, u) => ({
    id: t.id, categorie: t.categorie, projectId: t.projectId,
    projectNaam: db.projects.find((p) => p.id === t.projectId)?.naam || null,
    status: t.status, aangemaakt: t.aangemaakt, bijgewerkt: t.bijgewerkt,
    naam: t.naam, email: u.rol === 'gemeente' ? t.email : undefined, // aannemers zien geen contactgegevens
    publiek: t.publiek, faqVraag: t.faqVraag, faqAntwoord: t.faqAntwoord,
    berichten: t.berichten.map((m) => ({ van: m.van, auteur: m.van === 'inwoner' ? (t.naam || 'Inwoner') : m.auteur, door: m.door, tekst: m.tekst, tijdstip: m.tijdstip })),
  });
  const bericht = (b) => {
    const s = tekst(b.tekst, 1500, { verplicht: true, label: 'Bericht' });
    if (s.length < 5) throw httpError(400, 'Bericht is te kort');
    return s;
  };

  route('GET', '/api/g/:slug/faq', ({ res, params }) => {
    const g = gemeenteOr404(params.slug);
    send(res, 200, faqVan(g.id, null));
  });
  route('POST', '/api/g/:slug/berichten', async (ctx) => {
    const g = gemeenteOr404(ctx.params.slug);
    const ip = clientIp(ctx.req);
    if (ticketLimiter.blocked(ip)) throw httpError(429, 'Je stuurde net veel berichten. Probeer het later opnieuw.');
    const b = await readJson(ctx.req);
    if (b.website) { ticketLimiter.fail(ip); return send(ctx.res, 201, { id: 'x', token: 'x' }); } // honeypot: bots doen alsof gelukt
    if (!CATEGORIEEN.includes(b.categorie)) throw httpError(400, 'Kies vraag, feedback of probleem');
    const projectId = b.projectId ? String(b.projectId) : null;
    if (projectId && !db.projects.some((p) => p.id === projectId && p.gemeenteId === g.id)) throw httpError(400, 'Onbekende werf');
    let mail = '';
    if (b.email) {
      mail = email(b.email);
      if (b.toestemming !== true) throw httpError(400, 'Geef toestemming om je e-mailadres te gebruiken, of laat het leeg');
    }
    const token = auth.newToken();
    const nu = new Date().toISOString();
    const t = {
      id: rid('b'), gemeenteId: g.id, projectId, categorie: b.categorie,
      tokenHash: auth.sha(token), naam: tekst(b.naam, 60), email: mail,
      status: 'open', aangemaakt: nu, bijgewerkt: nu, publiek: false, faqVraag: '', faqAntwoord: '',
      berichten: [{ id: rid('m'), van: 'inwoner', auteur: '', tekst: bericht(b), tijdstip: nu }],
    };
    ticketLimiter.fail(ip);
    db.berichten.push(t); save();
    broadcast(g.id, 'bericht', {});
    send(ctx.res, 201, { id: t.id, token });
  });
  route('GET', '/api/g/:slug/berichten/:id', ({ req, res, params }) => {
    const t = residentTicket(gemeenteOr404(params.slug), params.id, req);
    send(res, 200, residentView(t));
  });
  route('POST', '/api/g/:slug/berichten/:id/reacties', async (ctx) => {
    const g = gemeenteOr404(ctx.params.slug);
    const t = residentTicket(g, ctx.params.id, ctx.req);
    const ip = clientIp(ctx.req);
    if (replyLimiter.blocked(ip)) throw httpError(429, 'Te veel reacties, probeer later opnieuw');
    if (t.berichten.length >= MAX_REACTIES) throw httpError(409, 'Dit gesprek is vol. Start een nieuw bericht.');
    const b = await readJson(ctx.req);
    replyLimiter.fail(ip);
    t.berichten.push({ id: rid('m'), van: 'inwoner', auteur: '', tekst: bericht(b), tijdstip: new Date().toISOString() });
    t.status = 'open'; t.bijgewerkt = new Date().toISOString(); save();
    broadcast(g.id, 'bericht', {});
    send(ctx.res, 201, residentView(t));
  });

  // beheer: berichten
  const staffTicket = (u, id) => {
    const t = db.berichten.find((x) => x.id === id);
    if (!t || !kanZien(u, t)) throw httpError(404, 'Bericht niet gevonden');
    return t;
  };
  route('GET', '/api/admin/berichten', (ctx) => {
    const u = needUser(ctx);
    const lijst = db.berichten.filter((t) => kanZien(u, t)).sort((a, b) => b.bijgewerkt.localeCompare(a.bijgewerkt));
    send(ctx.res, 200, lijst.map((t) => adminTicketView(t, u)));
  });
  route('POST', '/api/admin/berichten/:id/reacties', async (ctx) => {
    const u = needUser(ctx);
    const t = staffTicket(u, ctx.params.id);
    if (t.berichten.length >= MAX_REACTIES) throw httpError(409, 'Dit gesprek is vol');
    const b = await readJson(ctx.req);
    const g = gemeenteOf(u);
    t.berichten.push({
      id: rid('m'), van: 'medewerker', tijdstip: new Date().toISOString(), tekst: bericht(b),
      auteur: u.rol === 'gemeente' ? g.naam : (u.bedrijf || 'Aannemer'), door: u.naam, // inwoner ziet enkel gemeente/bedrijf
    });
    t.status = 'beantwoord'; t.bijgewerkt = new Date().toISOString(); save();
    broadcast(u.gemeenteId, 'bericht', {});
    send(ctx.res, 201, adminTicketView(t, u));
  });
  route('PATCH', '/api/admin/berichten/:id', async (ctx) => {
    const u = needUser(ctx);
    const t = staffTicket(u, ctx.params.id);
    const b = await readJson(ctx.req);
    if ('status' in b) {
      if (!STAT_BERICHT.includes(b.status)) throw httpError(400, 'Ongeldige status');
      t.status = b.status;
    }
    if ('publiek' in b || 'projectId' in b) {
      if (u.rol !== 'gemeente') throw httpError(403, 'Enkel de gemeente mag berichten publiceren of verplaatsen');
      if ('projectId' in b) {
        const pid = b.projectId ? String(b.projectId) : null;
        if (pid && !db.projects.some((p) => p.id === pid && p.gemeenteId === u.gemeenteId)) throw httpError(400, 'Onbekende werf');
        t.projectId = pid;
      }
      if ('publiek' in b) {
        if (b.publiek === true) {
          t.faqVraag = tekst(b.faqVraag, 500, { verplicht: true, label: 'Vraag' });
          t.faqAntwoord = tekst(b.faqAntwoord, 1500, { verplicht: true, label: 'Antwoord' });
          t.publiek = true;
        } else { t.publiek = false; t.faqVraag = ''; t.faqAntwoord = ''; }
      }
    }
    t.bijgewerkt = new Date().toISOString(); save();
    broadcast(u.gemeenteId, 'project', {}); // widget/app verversen hun FAQ
    send(ctx.res, 200, adminTicketView(t, u));
  });
  route('DELETE', '/api/admin/berichten/:id', (ctx) => {
    const u = needGemeente(ctx);
    const t = staffTicket(u, ctx.params.id);
    db.berichten = db.berichten.filter((x) => x !== t); save();
    send(ctx.res, 200, { ok: true });
  });

  // Bewaartermijn: gesloten gesprekken verdwijnen na `retentionDays`; een gepubliceerde FAQ blijft, zonder persoonsgegevens.
  function opruimen() {
    const grens = Date.now() - retentionDays * 864e5;
    const oud = (t) => t.status === 'gesloten' && Date.parse(t.bijgewerkt) < grens;
    const voor = db.berichten.length;
    for (const t of db.berichten.filter(oud)) {
      if (t.publiek) Object.assign(t, { berichten: [], naam: '', email: '', tokenHash: auth.sha(auth.newToken()), extraTokenHashes: [], herstelHash: null });
    }
    db.berichten = db.berichten.filter((t) => !(oud(t) && !t.publiek));
    if (db.berichten.length !== voor) save();
  }
  opruimen();
  const opruimTimer = setInterval(opruimen, 24 * 3600e3);
  opruimTimer.unref();

  // ---------- koppelingen voor andere apps ----------
  route('GET', '/api/g/:slug/werven.geojson', ({ req, res, params }) => {
    const g = gemeenteOr404(params.slug), base = baseUrl(req);
    send(res, 200, { type: 'FeatureCollection', features: db.projects.filter((p) => p.gemeenteId === g.id).map((p) => {
      const x = huidig(p);
      return { type: 'Feature', id: p.id,
        geometry: { type: 'LineString', coordinates: p.geometrie.map(([la, ln]) => [ln, la]) }, // GeoJSON = [lengte, breedte]
        properties: { id: p.id, naam: p.naam, straat: p.straat, status: x.status, bericht: x.bericht, omleiding: x.omleiding, vertragingMin: x.vertragingMin,
          bijgewerkt: x.tijdstip, start: p.start, einde: p.einde, url: `${base}/g/${g.slug}?werf=${p.id}` } };
    }) }, { 'content-type': 'application/geo+json; charset=utf-8' });
  });

  route('GET', '/api/admin/audit', (rq) => {
    const u = needGemeente(rq);
    const lijst = db.audit.filter((a) => a.gemeenteId === u.gemeenteId).slice(-500).reverse();
    if (rq.url.searchParams.get('formaat') === 'csv') {
      const cel = (v) => `"${String(typeof v === 'object' ? JSON.stringify(v) : v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`; // CSV-injectie voorkomen
      rq.res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="logboek.csv"' });
      return rq.res.end(['tijd,gebruiker,actie,details', ...lijst.map((a) => [a.tijd, a.naam, a.actie, a.details].map(cel).join(','))].join('\r\n'));
    }
    send(rq.res, 200, lijst);
  });

  const kit = {
    db, save, route, send, readJson, httpError, tekst, email, datum, auth, mailer, gemeenteOr404, gemeenteBySlug, gemeenteOf, needUser, needGemeente,
    baseUrl, clientIp, huidig, broadcast, audit, onUpdate, startSession, endSessions, userView, gemeenteView,
    opties: { pushSender, secureCookies }, publicBase: publicUrl, expose: {},
  };
  registreerNieuwsbrief(kit);
  registreerPush(kit);
  registreerSso(kit);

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

  // ---------- deelpagina's voor Facebook & co (Open Graph) ----------
  const crcTabel = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTabel[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const pngChunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ogKleur = { gepland: [107, 114, 128], actief: [37, 99, 235], hinder: [217, 119, 6], afgesloten: [220, 38, 38], afgerond: [22, 163, 74] };
  const ogCache = new Map();
  function ogPng(status) { // 1200x630 statuskleur met waarschuwingsstrepen en uitroepteken (geen lettertypes nodig)
    if (ogCache.has(status)) return ogCache.get(status);
    const [W, H] = [1200, 630], c = ogKleur[status] || ogKleur.gepland, raw = Buffer.alloc((W * 3 + 1) * H);
    for (let y = 0; y < H; y++) {
      raw[y * (W * 3 + 1)] = 0;
      for (let x = 0; x < W; x++) {
        let px = c;
        if (y < 56 || y > H - 57) px = ((x + y) >> 6) & 1 ? [245, 180, 0] : [20, 32, 43];
        else {
          const d = Math.hypot(x - 600, y - 315);
          if (d < 170) {
            px = [255, 255, 255];
            if (status !== 'afgerond' && status !== 'gepland' && status !== 'actief') {
              if (Math.abs(x - 600) < 18 && y > 235 && y < 340) px = c;
              if (Math.hypot(x - 600, y - 380) < 20) px = c;
            }
          }
        }
        const o = y * (W * 3 + 1) + 1 + x * 3; raw[o] = px[0]; raw[o + 1] = px[1]; raw[o + 2] = px[2];
      }
    }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
    ogCache.set(status, png);
    return png;
  }
  const html = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const ICOON = { gepland: '🗓️', actief: '🚧', hinder: '⚠️', afgesloten: '⛔', afgerond: '✅' };
  const LABEL = { gepland: 'Gepland', actief: 'Werken bezig', hinder: 'Hinder', afgesloten: 'Afgesloten', afgerond: 'Klaar' };
  function deelPagina(req, res, slug, id) {
    const g = gemeenteBySlug(slug);
    const p = g && db.projects.find((x) => x.id === id && x.gemeenteId === g.id);
    if (!p) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Niet gevonden'); }
    const h = huidig(p), base = baseUrl(req);
    const titel = `${ICOON[h.status]} ${LABEL[h.status]}: ${p.naam} (${g.naam})`;
    const omschr = [h.bericht || p.beschrijving, h.omleiding && `Omleiding: ${h.omleiding}`, h.vertragingMin && `± ${h.vertragingMin} min extra`].filter(Boolean).join(' · ').slice(0, 280);
    const doel = `${base}/g/${g.slug}?werf=${encodeURIComponent(p.id)}`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff' });
    res.end(`<!doctype html><html lang="nl-BE"><head><meta charset="utf-8"><title>${html(titel)}</title>
<meta property="og:type" content="article"><meta property="og:site_name" content="${html('Wegenwerken ' + g.naam)}">
<meta property="og:title" content="${html(titel)}"><meta property="og:description" content="${html(omschr)}">
<meta property="og:url" content="${html(`${base}/w/${g.slug}/${p.id}`)}"><meta property="og:image" content="${html(`${base}/og/${h.status}.png`)}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0;url=${html(doel)}"></head><body><p><a href="${html(doel)}">Bekijk de actuele status van ${html(p.naam)}</a></p></body></html>`);
  }

  // ---------- server ----------
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        // Mutaties enkel vanaf dezelfde origin (naast SameSite=Strict en JSON-only).
        // Publieke leesroutes mogen door andere apps/websites gelezen worden (geen cookies, geen schrijfrechten).
        if (req.method === 'GET' && /^\/api\/g\/[a-z0-9-]+(\/(projects|faq|werven\.geojson|agenda\.ics|events))?$/.test(url.pathname)) res.setHeader('access-control-allow-origin', '*');
        const eenKlik = /^\/api\/g\/[a-z0-9-]+\/nieuwsbrief\/afmelden\/[\w-]+\/[\w-]+$/.test(url.pathname); // mailclients sturen een eigen/geen Origin; de link zelf is het geheim
        if (req.method !== 'GET' && req.headers.origin && !eenKlik) {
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
      const w = url.pathname.match(/^\/w\/([a-z0-9-]+)\/([A-Za-z0-9-]+)$/);
      if (w) return deelPagina(req, res, w[1], w[2]);
      const og = url.pathname.match(/^\/og\/(gepland|actief|hinder|afgesloten|afgerond)\.png$/);
      if (og) { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return res.end(ogPng(og[1])); }
      serveStatic(req, res, url);
    } catch (e) {
      if (res.headersSent) return res.end();
      const status = e.status || 500;
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Interne fout' : e.message });
    }
  });
  server.on('close', () => { clearInterval(opruimTimer); kit.expose.stopNieuwsbrief?.(); for (const set of streams.values()) for (const c of set) c.end(); });
  server.db = db; // voor tests en CLI
  server.expose = kit.expose;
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
    dataFile, demo, publicUrl: process.env.PUBLIC_URL || '', secureCookies: production, trustProxy: process.env.TRUST_PROXY === '1',
    retentionDays: Number(process.env.RETENTION_DAYS) || 365,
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
