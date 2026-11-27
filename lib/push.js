'use strict';
/* Pushmeldingen (Web Push). Het toestel rekent zelf uit welke werven bij hem horen en geeft enkel die werf-id's door:
 * de server kent dus nooit een adres of route. Voorkeur "toegestaan of niet" wordt in de app gevraagd. */
const wp = require('./webpush');
const { rid } = require('./store');

const ICOON = { gepland: '🗓️', actief: '🚧', hinder: '⚠️', afgesloten: '⛔', afgerond: '✅' };
const LABEL = { gepland: 'Gepland', actief: 'Werken bezig', hinder: 'Hinder', afgesloten: 'Afgesloten', afgerond: 'Klaar' };

module.exports = function registreer(k) {
  const { db, save, route, send, readJson, httpError, auth, gemeenteOr404, clientIp, huidig } = k;
  if (!db.vapid) { db.vapid = wp.maakVapid(); save(); }
  const extraHosts = (process.env.PUSH_HOSTS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const onderwerp = `mailto:${process.env.VAPID_CONTACT || 'beheer@example.invalid'}`;
  const limiter = auth.createLimiter(30, 3600e3);
  // pushSender is injecteerbaar zodat tests niet echt het internet op gaan
  const sender = k.opties.pushSender || ((abo, payload) => wp.stuurPush(abo, payload, db.vapid, { onderwerp, extraHosts }));

  route('GET', '/api/g/:slug/push/sleutel', ({ res, params }) => {
    gemeenteOr404(params.slug);
    send(res, 200, { publicKey: db.vapid.publicKey });
  });

  route('POST', '/api/g/:slug/push', async (rq) => {
    const g = gemeenteOr404(rq.params.slug);
    const ip = clientIp(rq.req);
    if (limiter.blocked(ip)) throw httpError(429, 'Te veel aanvragen');
    limiter.fail(ip);
    const b = await readJson(rq.req);
    const s = b.subscription || {};
    const endpoint = String(s.endpoint || ''), p256dh = String(s.keys?.p256dh || ''), authKey = String(s.keys?.auth || '');
    if (endpoint.length > 600 || !wp.endpointToegestaan(endpoint, extraHosts)) throw httpError(400, 'Ongeldig of niet-ondersteund push-endpoint');
    if (wp.unb64u(p256dh).length !== 65 || wp.unb64u(authKey).length !== 16) throw httpError(400, 'Ongeldige sleutels');
    if (!Array.isArray(b.werfIds) || b.werfIds.length > 200) throw httpError(400, 'werfIds: lijst van maximaal 200');
    const geldig = new Set(db.projects.filter((p) => p.gemeenteId === g.id).map((p) => p.id));
    const werfIds = [...new Set(b.werfIds.filter((x) => typeof x === 'string' && geldig.has(x)))];
    let abo = db.pushAbos.find((x) => x.endpoint === endpoint);
    if (!abo) { abo = { id: rid('s'), endpoint, aangemaakt: new Date().toISOString() }; db.pushAbos.push(abo); }
    Object.assign(abo, { gemeenteId: g.id, p256dh, auth: authKey, werfIds }); // enkel werf-id's, geen locatie
    save();
    send(rq.res, 200, { ok: true, werven: werfIds.length });
  });

  route('DELETE', '/api/g/:slug/push', async (rq) => {
    gemeenteOr404(rq.params.slug);
    const b = await readJson(rq.req);
    const voor = db.pushAbos.length;
    db.pushAbos = db.pushAbos.filter((x) => x.endpoint !== b.endpoint);
    if (db.pushAbos.length !== voor) save();
    send(rq.res, 200, { ok: true });
  });

  k.onUpdate(async (g, p, update) => {
    const x = huidig(p);
    const payload = { titel: `${ICOON[x.status]} ${p.naam}`, tekst: `${LABEL[x.status]}: ${(update.bericht || '').slice(0, 140)}`,
      url: `/g/${g.slug}?werf=${p.id}`, tag: p.id };
    const weg = [];
    for (const abo of db.pushAbos.filter((a) => a.gemeenteId === g.id && a.werfIds.includes(p.id)).slice(0, 5000)) {
      try { const r = await sender(abo, payload); if (r && r.gone) weg.push(abo.endpoint); }
      catch (e) { console.error('Push mislukt:', e.message); }
    }
    if (weg.length) { db.pushAbos = db.pushAbos.filter((a) => !weg.includes(a.endpoint)); save(); }
  });
};
