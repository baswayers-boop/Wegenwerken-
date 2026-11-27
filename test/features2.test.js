'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const { createApp } = require('../server');

const PW = 'demo-wachtwoord';
let server, base, dir;
const mails = [];
const pushes = [];
let pushAntwoord = { ok: true, gone: false };
const mailer = { live: true, send: async (m) => { mails.push(m); } };
const pushSender = async (abo, payload) => { pushes.push({ abo, payload }); return pushAntwoord; };

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wegenwerken-g-'));
  server = createApp({ dataFile: path.join(dir, 'db.json'), demo: true, mailer, pushSender, trustProxy: true, publicUrl: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); idp?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let ipTeller = 10;
function client(vastIp) {
  let cookie = ''; const ip = vastIp || `10.1.0.${ipTeller++}`;
  const call = async (p, { method = 'GET', body, headers = {}, raw } = {}) => {
    const res = await fetch(base + p, { method, redirect: 'manual',
      headers: { 'x-forwarded-for': ip, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = res.headers.getSetCookie?.() || [];
    for (const c of sc) if (c.startsWith('wi_session=')) cookie = c.split(';')[0].endsWith('=') ? '' : c.split(';')[0];
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* geen json */ }
    return { status: res.status, json, headers: res.headers, text, cookies: sc };
  };
  return { call, login: (email, password = PW) => call('/api/auth/login', { method: 'POST', body: { email, password } }) };
}
const anon = () => client();
const stil = () => new Promise((r) => setTimeout(r, 60));
const linkParam = (m, param) => new URL(m.text.match(/https?:\/\/\S+/)[0]).searchParams.get(param);

// ---------- nieuwsbrief ----------
async function schrijfIn(email, extra = {}, c = anon()) {
  mails.length = 0;
  const r = await c.call('/api/g/demo/nieuwsbrief', { method: 'POST', body: { email, toestemming: true, ...extra } });
  await stil();
  return { r, mail: mails.find((m) => m.to === email) };
}
async function bevestig(email, extra) {
  const { mail } = await schrijfIn(email, extra);
  const c = anon();
  const r = await c.call(`/api/g/demo/nieuwsbrief/bevestig/${linkParam(mail, 'bevestig')}`, { method: 'POST', body: {} });
  assert.equal(r.status, 200);
  return r.json;
}
const publiceer = async (werf, body = {}) => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  mails.length = 0; pushes.length = 0;
  const r = await g.call(`/api/admin/projects/${werf}/updates`, { method: 'POST', body: { status: 'afgesloten', bericht: 'Straat dicht tot 17u', omleiding: 'Via ring', vertragingMin: 10, ...body } });
  await stil(); await stil();
  return r;
};

test('nieuwsbrief: inschrijven vereist toestemming en geldig e-mail; honeypot en rem werken', async () => {
  const c = anon();
  const post = (b) => c.call('/api/g/demo/nieuwsbrief', { method: 'POST', body: b });
  assert.equal((await post({ email: 'a@x.test' })).status, 400);                                   // geen toestemming
  assert.equal((await post({ email: 'geen-mail', toestemming: true })).status, 400);
  assert.equal((await post({ email: 'a@x.test', toestemming: true, frequentie: 'elke-minuut' })).status, 400);
  assert.equal((await post({ email: 'a@x.test', toestemming: true, formaat: 'docx' })).status, 400);
  assert.equal((await post({ email: 'a@x.test', toestemming: true, werven: ['p-bestaatniet'] })).status, 400);
  mails.length = 0;
  assert.equal((await post({ email: 'bot@x.test', toestemming: true, website: 'http://spam' })).status, 200);
  await stil(); assert.equal(mails.length, 0);
  const vast = client('10.9.9.9'); mails.length = 0;
  for (let i = 0; i < 8; i++) await vast.call('/api/g/demo/nieuwsbrief', { method: 'POST', body: { email: `rem${i}@x.test`, toestemming: true } });
  await stil(); assert.equal(mails.length, 5);                                                        // 6e t/m 8e stil genegeerd
});

test('nieuwsbrief: dubbele opt-in – zonder bevestiging geen mails; bevestigen activeert', async () => {
  const { r, mail } = await schrijfIn('opt@x.test', { frequentie: 'direct', formaat: 'html' });
  assert.equal(r.status, 200);
  assert.match(mail.subject, /Bevestig/);
  const token = linkParam(mail, 'bevestig');
  await publiceer('p-nekkerspoel', { status: 'hinder' });
  assert.equal(mails.filter((m) => m.to === 'opt@x.test').length, 0);                                 // nog niet bevestigd
  const c = anon();
  assert.equal((await c.call('/api/g/demo/nieuwsbrief/bevestig/fout', { method: 'POST', body: {} })).status, 404);
  assert.equal((await c.call(`/api/g/andere/nieuwsbrief/bevestig/${token}`, { method: 'POST', body: {} })).status, 404);
  assert.equal((await c.call(`/api/g/demo/nieuwsbrief/bevestig/${token}`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await c.call(`/api/g/demo/nieuwsbrief/bevestig/${token}`, { method: 'POST', body: {} })).status, 404); // eenmalig
  await publiceer('p-nekkerspoel', { status: 'hinder' });
  assert.equal(mails.filter((m) => m.to === 'opt@x.test').length, 1);
});

test('nieuwsbrief HTML: inhoud, afmeldlinks, one-click header, HTML-escaping', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  await g.call('/api/admin/projects/p-kerkplein', { method: 'PATCH', body: { naam: 'Plein <img src=x onerror=alert(1)> & "co"' } });
  await bevestig('html@x.test', { werven: ['p-kerkplein'] });
  await publiceer('p-kerkplein', { bericht: 'Start <b>sloop</b>', status: 'hinder' });
  const m = mails.find((x) => x.to === 'html@x.test');
  assert.ok(m, 'geen mail ontvangen');
  assert.match(m.subject, /Hinder:/);
  assert.match(m.html, /Start &lt;b&gt;sloop&lt;\/b&gt;/);
  assert.doesNotMatch(m.html, /<img src=x/);
  assert.match(m.html, /Plein &lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;co&quot;/);
  assert.match(m.html, /\/g\/demo\?afmelden=n-[0-9a-f]+\.[\w-]{32}/);
  assert.match(m.text, /Afmelden: http/);
  assert.match(m.headers['List-Unsubscribe'], /^<http.*\/nieuwsbrief\/afmelden\/n-[0-9a-f]+\/[\w-]{32}>$/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(m.attachments, undefined);
});

test('nieuwsbrief: alleen gevolgde werven; PDF-formaat geeft een geldige bijlage', async () => {
  await bevestig('pdf@x.test', { werven: ['p-brusselsesteenweg'], formaat: 'pdf' });
  await publiceer('p-nekkerspoel', { status: 'actief' });
  assert.equal(mails.filter((m) => m.to === 'pdf@x.test').length, 0);                                 // andere werf
  await publiceer('p-brusselsesteenweg');
  const m = mails.find((x) => x.to === 'pdf@x.test');
  assert.ok(m);
  assert.equal(m.html, undefined);
  assert.equal(m.attachments.length, 1);
  assert.match(m.attachments[0].filename, /^wegenwerken-\d{4}-\d{2}-\d{2}\.pdf$/);
  assert.equal(m.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  assert.ok(m.attachments[0].content.toString('latin1').includes('Proefsteenweg'));
});

test('nieuwsbrief: afmelden (JSON én one-click zonder Origin/JSON); verkeerde code faalt', async () => {
  await bevestig('weg@x.test'); await bevestig('weg2@x.test');
  const sub = (e) => server.db.abonnees.find((s) => s.email === e);
  const a = sub('weg@x.test'), b = sub('weg2@x.test');
  const code = (id) => crypto.createHmac('sha256', server.db.geheim).update('afmeld|' + id).digest('base64url').slice(0, 32);
  const c = anon();
  assert.equal((await c.call('/api/g/demo/nieuwsbrief/afmelden', { method: 'POST', body: { id: a.id, code: 'x'.repeat(32) } })).status, 404);
  assert.equal((await c.call(`/api/g/demo/nieuwsbrief/afmelden/${a.id}/${'y'.repeat(32)}`, { method: 'POST', raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 404);
  assert.equal((await c.call('/api/g/demo/nieuwsbrief/afmelden', { method: 'POST', body: { id: a.id, code: code(a.id) } })).status, 200);
  assert.equal(sub('weg@x.test'), undefined);
  const een = await c.call(`/api/g/demo/nieuwsbrief/afmelden/${b.id}/${code(b.id)}`, { method: 'POST', raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://mail.google.com' } });
  assert.equal(een.status, 200);
  assert.equal(sub('weg2@x.test'), undefined);
});

test('nieuwsbrief: voorkeuren wijzigen gebeurt pas na bevestiging via de mail', async () => {
  await bevestig('wijzig@x.test', { frequentie: 'direct', formaat: 'html' });
  const { mail } = await schrijfIn('wijzig@x.test', { frequentie: 'wekelijks', formaat: 'pdf' });
  const s = server.db.abonnees.find((x) => x.email === 'wijzig@x.test');
  assert.deepEqual([s.frequentie, s.formaat, s.bevestigd], ['direct', 'html', true]);                // ongewijzigd tot bevestiging
  await anon().call(`/api/g/demo/nieuwsbrief/bevestig/${linkParam(mail, 'bevestig')}`, { method: 'POST', body: {} });
  assert.deepEqual([s.frequentie, s.formaat], ['wekelijks', 'pdf']);
});

test('nieuwsbrief: dagoverzicht wordt één keer verstuurd en bevat de wijziging', async () => {
  await bevestig('dag@x.test', { frequentie: 'dagelijks' });
  await publiceer('p-nekkerspoel', { status: 'afgesloten', bericht: 'Overzichtstest' });
  assert.equal(mails.filter((m) => m.to === 'dag@x.test').length, 0);                                 // geen direct-mail
  const morgen = Date.now() + 25 * 3600e3;
  mails.length = 0;
  await server.expose.digestRun(morgen, 'http://x.test');
  const m = mails.filter((x) => x.to === 'dag@x.test');
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /dagoverzicht/);
  assert.match(m[0].html, /Overzichtstest/);
  mails.length = 0;
  await server.expose.digestRun(morgen + 3600e3, 'http://x.test');                                  // te snel opnieuw
  assert.equal(mails.filter((x) => x.to === 'dag@x.test').length, 0);
  await server.expose.digestRun(morgen + 50 * 3600e3, 'http://x.test');                             // geen nieuwe updates
  assert.equal(mails.filter((x) => x.to === 'dag@x.test').length, 0);
});

test('nieuwsbrief beheer: enkel gemeente; test naar jezelf; echte verzending; AVG-verwijdering', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  assert.equal((await a.call('/api/admin/nieuwsbrief', { method: 'POST', body: { onderwerp: 'x', tekst: 'y' } })).status, 403);
  assert.equal((await a.call('/api/admin/nieuwsbrief')).status, 403);
  assert.equal((await g.call('/api/admin/nieuwsbrief', { method: 'POST', body: { onderwerp: '', tekst: 'y' } })).status, 400);
  assert.equal((await g.call('/api/admin/nieuwsbrief', { method: 'POST', body: { onderwerp: 'x', tekst: 'y'.repeat(5001) } })).status, 400);
  mails.length = 0;
  const test1 = await g.call('/api/admin/nieuwsbrief', { method: 'POST', body: { onderwerp: 'Proef', tekst: 'Alinea 1\n\nAlinea 2', metWerven: true, test: true } });
  assert.deepEqual(test1.json, { verzonden: 1, test: true });
  assert.deepEqual(mails.map((m) => m.to), ['gemeente@voorbeeld.test']);
  assert.match(mails[0].html, /Alinea 2/);
  const stats = (await g.call('/api/admin/nieuwsbrief')).json;
  assert.ok(stats.bevestigd >= 4);
  mails.length = 0;
  const echt = await g.call('/api/admin/nieuwsbrief', { method: 'POST', body: { onderwerp: 'Echte nieuwsbrief', tekst: 'Hallo allemaal', formaat: 'html' } });
  assert.equal(echt.json.verzonden, stats.bevestigd);
  assert.ok(mails.some((m) => m.to === 'pdf@x.test' && m.attachments), 'pdf-abonnee krijgt een PDF');
  assert.ok(mails.some((m) => m.to === 'html@x.test' && m.html));
  const del = await g.call('/api/admin/nieuwsbrief/verwijder', { method: 'POST', body: { email: 'html@x.test' } });
  assert.equal(del.json.verwijderd, 1);
  assert.equal(server.db.abonnees.some((s) => s.email === 'html@x.test'), false);
});

// ---------- push ----------
const abonnement = (host = 'fcm.googleapis.com') => {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  return { endpoint: `https://${host}/fcm/send/${crypto.randomBytes(6).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
};

test('push: sleutel, validatie van endpoint/sleutels; enkel bestaande werf-id\'s worden bewaard', async () => {
  const c = anon();
  const sleutel = (await c.call('/api/g/demo/push/sleutel')).json.publicKey;
  assert.equal(Buffer.from(sleutel, 'base64url').length, 65);
  const post = (subscription, werfIds = ['p-nekkerspoel']) => c.call('/api/g/demo/push', { method: 'POST', body: { subscription, werfIds } });
  for (const host of ['evil.example', '127.0.0.1', 'localhost']) assert.equal((await post(abonnement(host))).status, 400, host);
  assert.equal((await post({ ...abonnement(), endpoint: 'http://fcm.googleapis.com/x' })).status, 400);
  assert.equal((await post({ ...abonnement(), keys: { p256dh: 'kort', auth: 'kort' } })).status, 400);
  assert.equal((await c.call('/api/g/demo/push', { method: 'POST', body: { subscription: abonnement(), werfIds: 'alle' } })).status, 400);
  const ok = await post(abonnement(), ['p-nekkerspoel', 'p-bestaatniet', 42]);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.werven, 1);
  const bewaard = server.db.pushAbos.at(-1);
  assert.deepEqual(Object.keys(bewaard).sort(), ['aangemaakt', 'auth', 'endpoint', 'gemeenteId', 'id', 'p256dh', 'werfIds']); // geen locatiegegevens
});

test('push: melding enkel bij gevolgde werf; verdwenen abonnementen worden opgeruimd; afmelden', async () => {
  const c = anon();
  const a = abonnement(), b = abonnement('updates.push.services.mozilla.com');
  await c.call('/api/g/demo/push', { method: 'POST', body: { subscription: a, werfIds: ['p-brusselsesteenweg'] } });
  await c.call('/api/g/demo/push', { method: 'POST', body: { subscription: b, werfIds: ['p-nekkerspoel'] } });
  await publiceer('p-brusselsesteenweg', { bericht: 'Pushtest', status: 'afgesloten' });
  const naarA = pushes.filter((p) => p.abo.endpoint === a.endpoint), naarB = pushes.filter((p) => p.abo.endpoint === b.endpoint);
  assert.equal(naarA.length, 1);
  assert.equal(naarB.length, 0);
  assert.match(naarA[0].payload.titel, /⛔ Asfalteringswerken Proefsteenweg/);
  assert.match(naarA[0].payload.tekst, /Afgesloten: Pushtest/);
  assert.equal(naarA[0].payload.url, '/g/demo?werf=p-brusselsesteenweg');
  pushAntwoord = { ok: false, gone: true };
  await publiceer('p-brusselsesteenweg');
  pushAntwoord = { ok: true, gone: false };
  assert.equal(server.db.pushAbos.some((x) => x.endpoint === a.endpoint), false);                    // 410 => weg
  assert.equal(server.db.pushAbos.some((x) => x.endpoint === b.endpoint), true);
  assert.equal((await c.call('/api/g/demo/push', { method: 'DELETE', body: { endpoint: b.endpoint } })).status, 200);
  assert.equal(server.db.pushAbos.some((x) => x.endpoint === b.endpoint), false);
});

// ---------- audit, geojson, CORS ----------
test('audit-logboek: enkel gemeente, bevat acties, CSV is veilig tegen formule-injectie', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  assert.equal((await a.call('/api/admin/audit')).status, 403);
  assert.equal((await client().call('/api/admin/audit')).status, 401);
  const log = (await g.call('/api/admin/audit')).json;
  const acties = new Set(log.map((x) => x.actie));
  for (const verwacht of ['aanmelden.wachtwoord', 'update.gepubliceerd', 'werf.gewijzigd', 'nieuwsbrief.verzonden']) assert.ok(acties.has(verwacht), `ontbreekt: ${verwacht}`);
  assert.ok(log.every((x) => !('wachtwoord' in x) && !JSON.stringify(x).includes('hash')));
  server.db.audit.push({ tijd: new Date().toISOString(), gemeenteId: 'g-demo', userId: 'x', naam: '=HYPERLINK("http://evil")', actie: 'test', details: {} });
  const csv = await g.call('/api/admin/audit?formaat=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.ok(csv.text.includes(`"'=HYPERLINK(""http://evil"")"`), 'formule niet geneutraliseerd');
});

test('geojson en CORS: andere apps kunnen publiek lezen, maar niet beheren', async () => {
  const c = anon();
  const r = await c.call('/api/g/demo/werven.geojson');
  assert.match(r.headers.get('content-type'), /geo\+json/);
  assert.equal(r.json.type, 'FeatureCollection');
  const f = r.json.features[0];
  assert.equal(f.geometry.type, 'LineString');
  assert.ok(f.geometry.coordinates[0][0] < 10 && f.geometry.coordinates[0][1] > 50, 'GeoJSON moet [lengte, breedte] zijn');
  assert.ok(f.properties.url.includes('/g/demo?werf='));
  for (const p of ['/api/g/demo', '/api/g/demo/projects', '/api/g/demo/werven.geojson', '/api/g/demo/agenda.ics', '/api/g/demo/faq']) {
    assert.equal((await c.call(p, { headers: { origin: 'https://app.andere-gemeente.be' } })).headers.get('access-control-allow-origin'), '*', p);
  }
  for (const p of ['/api/admin/projects', '/api/auth/me', '/api/g/demo/berichten/b-x', '/api/g/demo/push/sleutel']) {
    assert.equal((await c.call(p)).headers.get('access-control-allow-origin'), null, p);
  }
});

// ---------- SSO met nagebootste identiteitsprovider ----------
let idp, idpUrl;
const codes = new Map();
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function startIdp() {
  idp = http.createServer((req, res) => {
    const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/.well-known/openid-configuration') return json({ issuer: idpUrl, authorization_endpoint: idpUrl + '/authorize', token_endpoint: idpUrl + '/token', jwks_uri: idpUrl + '/jwks' });
    if (req.url === '/jwks') return json({ keys: [jwk] });
    if (req.url === '/token' && req.method === 'POST') {
      let body = ''; req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const f = new URLSearchParams(body), c = codes.get(f.get('code'));
        codes.delete(f.get('code')); // codes zijn eenmalig
        const sha = (v) => crypto.createHash('sha256').update(v).digest('base64url');
        if (!c || f.get('client_secret') !== 'idp-geheim' || sha(f.get('code_verifier') || '') !== c.challenge || f.get('client_id') !== 'cid-1') return json({ error: 'invalid_grant' }, 400);
        const claims = { iss: idpUrl, aud: 'cid-1', exp: Math.floor(Date.now() / 1000) + 600, nonce: c.nonce, email: c.email, name: 'SSO Gebruiker', ...c.afwijking };
        const data = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}`;
        json({ id_token: `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}` });
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => idp.listen(0, '127.0.0.1', r));
  idpUrl = `http://127.0.0.1:${idp.address().port}`;
}

// Doorloopt de volledige flow: start -> (IdP) -> callback. Geeft de sessiecookie terug of undefined bij falen.
async function ssoInloggen(email, afwijking, { stateFout } = {}) {
  const c = anon();
  const start = await c.call('/api/auth/sso/demo/start');
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(loc.searchParams.get('client_id'), 'cid-1');
  const code = crypto.randomBytes(8).toString('hex');
  codes.set(code, { nonce: loc.searchParams.get('nonce'), challenge: loc.searchParams.get('code_challenge'), email, afwijking });
  const cookie = start.cookies.find((x) => x.startsWith('wi_sso=')).split(';')[0];
  const cb = await c.call(`/api/auth/sso/callback?code=${code}&state=${stateFout ? 'verkeerd' : loc.searchParams.get('state')}`, { headers: { cookie } });
  assert.equal(cb.status, 302);
  const sessie = cb.cookies.find((x) => x.startsWith('wi_session=') && !x.startsWith('wi_session=;'));
  return { doel: cb.headers.get('location'), sessie: sessie?.split(';')[0], cb };
}
const wie = async (cookie) => (await anon().call('/api/auth/me', { headers: { cookie } })).json?.user;

test('sso: configuratie enkel door de eigenaar; ongeldige invoer wordt geweigerd', async () => {
  await startIdp();
  process.env.TEST_SSO_SECRET = 'idp-geheim';
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  const body = { issuer: idpUrl, clientId: 'cid-1', secretEnv: 'TEST_SSO_SECRET', domeinen: ['voorbeeld.test'], autoAanmaken: false, verplicht: false };
  assert.equal((await a.call('/api/admin/gemeente/sso', { method: 'PUT', body })).status, 403);
  assert.equal((await client().call('/api/admin/gemeente/sso', { method: 'PUT', body })).status, 401);
  for (const slecht of [{ issuer: 'http://idp.gemeente.be' }, { domeinen: [] }, { domeinen: ['geen domein'] }, { clientId: '' }, { secretEnv: 'kleine letters' }]) {
    assert.equal((await g.call('/api/admin/gemeente/sso', { method: 'PUT', body: { ...body, ...slecht } })).status, 400, JSON.stringify(slecht));
  }
  assert.equal((await anon().call('/api/auth/sso/demo/start')).status, 404);                          // nog niet ingesteld
  const ok = await g.call('/api/admin/gemeente/sso', { method: 'PUT', body });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.verbinding, 'ok');
  assert.equal(ok.json.secretAanwezig, true);
  assert.equal(ok.json.redirectUri, `${base}/api/auth/sso/callback`);
  assert.equal(JSON.stringify(ok.json).includes('idp-geheim'), false);                                 // secret nooit terug naar de client
  assert.equal(JSON.stringify(server.db.gemeenten).includes('idp-geheim'), false);                    // en niet in de database
  assert.equal((await anon().call('/api/g/demo')).json.ssoActief, true);
});

test('sso: aanmelden van een bestaande medewerker lukt; sessie is geldig', async () => {
  const r = await ssoInloggen('Gemeente@Voorbeeld.Test');
  assert.equal(r.doel, '/beheer');
  assert.ok(r.sessie, 'geen sessiecookie');
  assert.match(r.cb.cookies.find((x) => x.startsWith('wi_session=') && x.includes('HttpOnly')), /SameSite=Strict/);
  assert.equal((await wie(r.sessie)).email, 'gemeente@voorbeeld.test');
  assert.ok(r.cb.cookies.some((x) => x.startsWith('wi_sso=;')), 'sso-cookie moet gewist worden');
});

test('sso: weigert onbekende gebruiker, vreemd domein, andere gemeente; en code is eenmalig', async () => {
  for (const [mail, reden] of [['onbekend@voorbeeld.test', 'geen account'], ['iemand@ander-domein.be', 'domein'], ['aannemer@bouwbedrijf.test', 'domein niet toegestaan']]) {
    const r = await ssoInloggen(mail);
    assert.equal(r.doel, '/beheer?sso=fout', reden);
    assert.equal(r.sessie, undefined, reden);
  }
  const eerste = await ssoInloggen('gemeente@voorbeeld.test');
  assert.ok(eerste.sessie);
});

test('sso: aanval-varianten – verkeerde state, nonce, audience, verlopen token, vervalste cookie', async () => {
  assert.equal((await ssoInloggen('gemeente@voorbeeld.test', undefined, { stateFout: true })).sessie, undefined);
  const exp = Math.floor(Date.now() / 1000);
  for (const afwijking of [{ nonce: 'aanvaller' }, { aud: 'andere-client' }, { exp: exp - 3600 }, { iss: 'https://evil.example' }]) {
    const r = await ssoInloggen('gemeente@voorbeeld.test', afwijking);
    assert.equal(r.sessie, undefined, JSON.stringify(afwijking));
    assert.equal(r.doel, '/beheer?sso=fout');
  }
  const c = anon();
  const lading = Buffer.from(JSON.stringify({ slug: 'demo', state: 's', nonce: 'n', v: 'v', exp: Date.now() + 1e6 })).toString('base64url');
  const cb = await c.call('/api/auth/sso/callback?code=x&state=s', { headers: { cookie: `wi_sso=${lading}.vervalste-handtekening` } });
  assert.equal(cb.headers.get('location'), '/beheer?sso=fout');
  assert.equal((await c.call('/api/auth/sso/callback?code=x&state=s')).headers.get('location'), '/beheer?sso=fout');   // zonder cookie
});

test('sso: automatisch aanmaken (enkel gemeente-rol, nooit eigenaar) en gedeactiveerde accounts', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const cfg = (extra) => g.call('/api/admin/gemeente/sso', { method: 'PUT', body: { issuer: idpUrl, clientId: 'cid-1', secretEnv: 'TEST_SSO_SECRET', domeinen: ['voorbeeld.test'], ...extra } });
  await cfg({ autoAanmaken: true });
  const r = await ssoInloggen('nieuwe.collega@voorbeeld.test');
  assert.ok(r.sessie);
  const u = await wie(r.sessie);
  assert.deepEqual([u.rol, u.eigenaar], ['gemeente', false]);
  assert.equal((await wie(r.sessie)).uitgenodigd, true);                                              // geen wachtwoord ingesteld
  const id = server.db.users.find((x) => x.email === 'nieuwe.collega@voorbeeld.test').id;
  await g.call('/api/admin/users/' + id, { method: 'PATCH', body: { actief: false } });
  assert.equal((await ssoInloggen('nieuwe.collega@voorbeeld.test')).sessie, undefined);               // gedeactiveerd
  assert.equal((await wie(r.sessie)), undefined);                                                     // sessie meteen weg
  await cfg({ autoAanmaken: false });
});

test('sso verplicht: wachtwoord-login geblokkeerd voor SSO-domein (eigenaar behoudt noodtoegang); reset-mail uit', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const inv = await g.call('/api/admin/users', { method: 'POST', body: { naam: 'Collega', email: 'collega@voorbeeld.test', rol: 'gemeente' } });
  const token = new URL(inv.json.uitnodigingsLink).searchParams.get('uitnodiging');
  await anon().call('/api/auth/invite/' + token, { method: 'POST', body: { password: 'collega-wachtwoord-1' } });
  assert.equal((await client().login('collega@voorbeeld.test', 'collega-wachtwoord-1')).status, 200);   // nog niet verplicht
  await g.call('/api/admin/gemeente/sso', { method: 'PUT', body: { issuer: idpUrl, clientId: 'cid-1', secretEnv: 'TEST_SSO_SECRET', domeinen: ['voorbeeld.test'], verplicht: true } });
  const blok = await client().login('collega@voorbeeld.test', 'collega-wachtwoord-1');
  assert.equal(blok.status, 403);
  assert.match(blok.json.error, /SSO/);
  assert.equal((await client().login('collega@voorbeeld.test', 'fout-wachtwoord-1')).status, 401);       // fout wachtwoord blijft 401
  assert.equal((await client().login('gemeente@voorbeeld.test')).status, 200);                            // eigenaar: noodtoegang
  assert.equal((await client().login('aannemer@bouwbedrijf.test')).status, 200);                          // ander domein: ongemoeid
  mails.length = 0;
  await anon().call('/api/auth/vergeten', { method: 'POST', body: { email: 'collega@voorbeeld.test' } });
  await stil(); assert.equal(mails.length, 0);
  assert.equal((await ssoInloggen('collega@voorbeeld.test')).doel, '/beheer');                          // SSO werkt wel
  const log = (await g.call('/api/admin/audit')).json.map((x) => x.actie);
  assert.ok(log.includes('aanmelden.sso') && log.includes('sso.ingesteld'));
  const uit = await g.call('/api/admin/gemeente/sso', { method: 'PUT', body: { issuer: '' } });
  assert.equal(uit.json.issuer, '');
  assert.equal((await anon().call('/api/g/demo')).json.ssoActief, false);
});
