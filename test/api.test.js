'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../server');
const { createGemeente } = require('../lib/store');

const PW = 'demo-wachtwoord';
let server, base, dir, andere;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wegenwerken-'));
  server = createApp({ dataFile: path.join(dir, 'db.json'), demo: true });
  // tweede gemeente om isolatie te testen
  const r = createGemeente(server.db, { naam: 'Andere Gemeente', slug: 'andere', email: 'x@andere.test' });
  andere = r;
  server.saveDb();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// kleine client met cookie-jar
function client() {
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method, redirect: 'manual',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { /* geen json */ }
    return { status: res.status, json, headers: res.headers, text };
  };
  const login = (email, password = PW) => call('/api/auth/login', { method: 'POST', body: { email, password } });
  return { call, login };
}
const anon = client();
const projectsOf = async (c, slug = 'demo') => (await c.call(`/api/g/${slug}/projects`)).json;

test('inwoners lezen werven publiek per gemeente, zonder interne velden', async () => {
  const list = await projectsOf(anon);
  assert.equal(list.length, 3);
  assert.ok(list[0].huidig.status);
  assert.equal(list[0].toegang, undefined);
  assert.equal(list[0].updates, undefined);
  assert.equal(list[0].gemeenteId, undefined);
  assert.deepEqual(await projectsOf(anon, 'andere'), []);
  assert.equal((await anon.call('/api/g/bestaatniet/projects')).status, 404);
});

test('aanmelden: fout wachtwoord, juist wachtwoord, cookie is HttpOnly+SameSite', async () => {
  const c = client();
  assert.equal((await c.login('gemeente@voorbeeld.test', 'fout-wachtwoord')).status, 401);
  assert.equal((await c.call('/api/auth/me')).status, 401);
  const ok = await c.login('gemeente@voorbeeld.test');
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal(ok.json.user.rol, 'gemeente');
  assert.equal(ok.json.user.hash, undefined);
  assert.equal((await c.call('/api/auth/me')).status, 200);
  await c.call('/api/auth/logout', { method: 'POST', body: {} });
  assert.equal((await c.call('/api/auth/me')).status, 401);
});

test('aanmelden wordt afgeremd na te veel mislukte pogingen', async () => {
  const c = client();
  let laatste;
  for (let i = 0; i < 11; i++) laatste = await c.login('brute@voorbeeld.test', 'nope-nope-nope');
  assert.equal(laatste.status, 429);
});

test('aannemer ziet enkel toegewezen werven en kan geen werf aanmaken of team beheren', async () => {
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  const mine = (await a.call('/api/admin/projects')).json;
  assert.deepEqual(mine.map((p) => p.id), ['p-brusselsesteenweg']);
  const nieuw = { naam: 'X', geometrie: [[51, 4], [51.001, 4.001]] };
  assert.equal((await a.call('/api/admin/projects', { method: 'POST', body: nieuw })).status, 403);
  assert.equal((await a.call('/api/admin/users')).status, 403);
  assert.equal((await a.call('/api/admin/gemeente', { method: 'PATCH', body: { naam: 'Hack' } })).status, 403);
  assert.equal((await a.call('/api/admin/projects/p-brusselsesteenweg', { method: 'DELETE' })).status, 403);
});

test('aannemer publiceert update op eigen werf; auteur komt van het account', async () => {
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  const r = await a.call('/api/admin/projects/p-brusselsesteenweg/updates', {
    method: 'POST', body: { status: 'hinder', bericht: 'Nog 1 rijstrook', vertragingMin: 7, auteur: 'Valse naam' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.huidig.status, 'hinder');
  assert.match(r.json.updates[0].auteur, /Stijn Janssens \(Bouwbedrijf Janssens\)/);
  // niet-toegewezen werf: 403
  const nope = await a.call('/api/admin/projects/p-nekkerspoel/updates', { method: 'POST', body: { status: 'hinder', bericht: 'x' } });
  assert.equal(nope.status, 403);
});

test('gemeente geeft toegang en trekt die terug', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  const aannemerId = (await g.call('/api/admin/users')).json.find((u) => u.rol === 'aannemer').id;
  const body = { status: 'actief', bericht: 'Start werken' };

  assert.equal((await a.call('/api/admin/projects/p-kerkplein/updates', { method: 'POST', body })).status, 403);
  await g.call('/api/admin/projects/p-kerkplein', { method: 'PATCH', body: { toegang: [aannemerId] } });
  assert.equal((await a.call('/api/admin/projects/p-kerkplein/updates', { method: 'POST', body })).status, 201);
  await g.call('/api/admin/projects/p-kerkplein', { method: 'PATCH', body: { toegang: [] } });
  assert.equal((await a.call('/api/admin/projects/p-kerkplein/updates', { method: 'POST', body })).status, 403);
  // onbekende aannemer-id wordt geweigerd
  assert.equal((await g.call('/api/admin/projects/p-kerkplein', { method: 'PATCH', body: { toegang: ['u-bestaatniet'] } })).status, 400);
});

test('uitnodigen: aannemer stelt zelf wachtwoord in; deactiveren sluit direct buiten', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const inv = await g.call('/api/admin/users', { method: 'POST', body: { naam: 'Nina Wouters', bedrijf: 'Wegenbouw NV', email: 'nina@wegenbouw.test' } });
  assert.equal(inv.status, 201);
  const token = new URL(inv.json.uitnodigingsLink).searchParams.get('uitnodiging');
  assert.equal(inv.json.user.rol, 'aannemer');

  const n = client();
  assert.equal((await n.login('nina@wegenbouw.test')).status, 401); // nog geen wachtwoord
  assert.equal((await n.call('/api/auth/invite/' + token)).json.email, 'nina@wegenbouw.test');
  assert.equal((await n.call('/api/auth/invite/' + token, { method: 'POST', body: { password: 'kort' } })).status, 400);
  assert.equal((await n.call('/api/auth/invite/' + token, { method: 'POST', body: { password: 'een-goed-wachtwoord' } })).status, 200);
  assert.equal((await n.call('/api/auth/me')).status, 200);
  assert.equal((await n.call('/api/auth/invite/' + token)).status, 404); // eenmalig

  await g.call('/api/admin/users/' + inv.json.user.id, { method: 'PATCH', body: { actief: false } });
  assert.equal((await n.call('/api/auth/me')).status, 401);
  assert.equal((await n.login('nina@wegenbouw.test', 'een-goed-wachtwoord')).status, 401);
});

test('eigenaar kan niet gedeactiveerd worden; dubbele e-mail geweigerd', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const eigenaar = (await g.call('/api/admin/users')).json.find((u) => u.eigenaar);
  assert.equal((await g.call('/api/admin/users/' + eigenaar.id, { method: 'PATCH', body: { actief: false } })).status, 400);
  const dup = await g.call('/api/admin/users', { method: 'POST', body: { naam: 'X', email: 'aannemer@bouwbedrijf.test' } });
  assert.equal(dup.status, 409);
});

test('gemeenten zijn strikt gescheiden', async () => {
  const token = andere.inviteToken;
  const o = client();
  assert.equal((await o.call('/api/auth/invite/' + token, { method: 'POST', body: { password: 'ander-wachtwoord-1' } })).status, 200);
  assert.deepEqual((await o.call('/api/admin/projects')).json, []);
  assert.equal((await o.call('/api/admin/projects/p-kerkplein/updates', { method: 'POST', body: { status: 'actief', bericht: 'x' } })).status, 404);
  assert.equal((await o.call('/api/admin/projects/p-kerkplein', { method: 'DELETE' })).status, 404);
  assert.equal((await o.call('/api/admin/users')).json.length, 1);
});

test('validatie van werf en update', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const post = (b) => g.call('/api/admin/projects/p-nekkerspoel/updates', { method: 'POST', body: b });
  assert.equal((await post({ status: 'kapot', bericht: 'x' })).status, 400);
  assert.equal((await post({ status: 'hinder', bericht: '' })).status, 400);
  assert.equal((await post({ status: 'hinder', bericht: 'x', vertragingMin: -5 })).status, 400);
  assert.equal((await post({ status: 'hinder', bericht: 'x', verwachtEinde: 'morgen' })).status, 400);
  assert.equal((await g.call('/api/admin/projects', { method: 'POST', body: { naam: 'X', geometrie: [[1, 2]] } })).status, 400);
  const ok = await g.call('/api/admin/projects', { method: 'POST', body: { naam: 'Nieuw', geometrie: [[51, 4.4], [51.001, 4.401]] } });
  assert.equal(ok.status, 201);
  assert.equal((await g.call('/api/admin/projects/' + ok.json.id, { method: 'DELETE' })).status, 200);
});

test('CSRF-bescherming: andere origin of niet-JSON wordt geweigerd', async () => {
  const c = client(); await c.login('gemeente@voorbeeld.test');
  const evil = await c.call('/api/admin/gemeente', { method: 'PATCH', body: { naam: 'Gehackt' }, headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(res.status, 415);
});

test('instellingen: websites worden gevalideerd en bepalen frame-ancestors van de widget', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  assert.equal((await g.call('/api/admin/gemeente', { method: 'PATCH', body: { websites: ['javascript:alert(1)'] } })).status, 400);
  assert.equal((await g.call('/api/admin/gemeente', { method: 'PATCH', body: { websites: ['http://onveilig.be'] } })).status, 400);
  assert.equal((await g.call('/api/admin/gemeente', { method: 'PATCH', body: { kleur: 'rood' } })).status, 400);
  const ok = await g.call('/api/admin/gemeente', { method: 'PATCH', body: { websites: ['https://www.voorbeeld.be/pad?x=1'] } });
  assert.deepEqual(ok.json.websites, ['https://www.voorbeeld.be']);

  const embed = await anon.call('/embed/demo');
  assert.equal(embed.status, 200);
  assert.match(embed.headers.get('content-security-policy'), /frame-ancestors 'self' https:\/\/www\.voorbeeld\.be/);
  const app = await anon.call('/g/demo');
  assert.match(app.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match((await anon.call('/embed/onbekend')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('SSE: update verschijnt enkel in de stroom van de eigen gemeente', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/g/demo/events', { signal: ctrl.signal });
  const reader = res.body.getReader();
  await reader.read();
  await g.call('/api/admin/projects/p-nekkerspoel/updates', { method: 'POST', body: { status: 'actief', bericht: 'Live' } });
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: update/);
  ctrl.abort();
});

test('CIFS-feed bevat enkel volledige afsluitingen', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  await g.call('/api/admin/projects/p-brusselsesteenweg/updates', { method: 'POST', body: { status: 'afgesloten', bericht: 'Dicht' } });
  const feed = (await anon.call('/api/g/demo/cifs')).json;
  assert.equal(feed.incidents.length, 1);
  assert.equal(feed.incidents[0].type, 'ROAD_CLOSED');
  assert.match(feed.incidents[0].polyline, /^50\.\d+ 4\.\d+ /);
});

test('statische bestanden: geen pad-traversal, geen interne bestanden', async () => {
  assert.ok([403, 404].includes((await anon.call('/..%2fserver.js')).status));
  assert.equal((await anon.call('/server.js')).status, 404);
  assert.equal((await anon.call('/data/db.json')).status, 404);
});

// ---------- berichten: vragen & feedback ----------
const sendVraag = (body) => anon.call('/api/g/demo/berichten', { method: 'POST', body: { categorie: 'vraag', tekst: 'Kan ik mijn auto voor de deur laten staan?', ...body } });

test('inwoner stelt een vraag zonder account en leest het gesprek met de geheime code', async () => {
  const r = await sendVraag({ projectId: 'p-nekkerspoel', naam: 'Jan' });
  assert.equal(r.status, 201);
  const { id, token } = r.json;
  assert.ok(token.length >= 32);
  const ok = await anon.call(`/api/g/demo/berichten/${id}`, { headers: { 'x-ticket-token': token } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.berichten[0].auteur, 'Jij');
  assert.equal(ok.json.email, undefined);
  assert.equal(ok.json.tokenHash, undefined);
  // zonder of met foute code: 404, ook voor bestaande berichten
  assert.equal((await anon.call(`/api/g/demo/berichten/${id}`)).status, 404);
  assert.equal((await anon.call(`/api/g/demo/berichten/${id}`, { headers: { 'x-ticket-token': 'fout' } })).status, 404);
  // niet leesbaar via een andere gemeente
  assert.equal((await anon.call(`/api/g/andere/berichten/${id}`, { headers: { 'x-ticket-token': token } })).status, 404);
});

test('berichten: validatie en e-mail enkel met toestemming', async () => {
  assert.equal((await sendVraag({ categorie: 'spam' })).status, 400);
  assert.equal((await sendVraag({ tekst: 'hoi' })).status, 400);
  assert.equal((await sendVraag({ projectId: 'p-bestaatniet' })).status, 400);
  assert.equal((await sendVraag({ email: 'jan@voorbeeld.test' })).status, 400);                      // geen toestemming
  assert.equal((await sendVraag({ email: 'geen-mail', toestemming: true })).status, 400);
  assert.equal((await sendVraag({ email: 'jan@voorbeeld.test', toestemming: true })).status, 201);
});

test('honeypot: bots krijgen schijnsucces maar er wordt niets opgeslagen', async () => {
  const voor = server.db.berichten.length;
  const r = await sendVraag({ website: 'http://spam.example' });
  assert.equal(r.status, 201);
  assert.equal(server.db.berichten.length, voor);
});

test('rate limit: meer dan 5 nieuwe berichten per uur wordt afgeremd', async () => {
  let laatste;
  for (let i = 0; i < 8; i++) laatste = await sendVraag({ tekst: `Testbericht nummer ${i}` });
  assert.equal(laatste.status, 429);
});

test('gemeente ziet alles (met e-mail), aannemer enkel eigen werven (zonder e-mail)', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  const alle = (await g.call('/api/admin/berichten')).json;
  assert.ok(alle.length >= 2);
  assert.ok(alle.some((t) => t.email === 'jan@voorbeeld.test'));
  const mijn = (await a.call('/api/admin/berichten')).json;
  assert.ok(mijn.every((t) => t.projectId === 'p-brusselsesteenweg')); // enkel zijn toegewezen werf
  assert.ok(mijn.every((t) => t.email === undefined));
  assert.equal((await client().call('/api/admin/berichten')).status, 401);
});

test('antwoord door aannemer: inwoner ziet enkel bedrijfsnaam; gesprek loopt door', async () => {
  const ik = client(); // aparte ip-teller is niet nodig: rate limit zit bij anon, hier gebruiken we server-side aanmaak
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  // maak direct een ticket op de werf van de aannemer (rate-limit omzeilen via db)
  const token = 'testtoken-' + 'x'.repeat(30);
  const crypto = require('node:crypto');
  server.db.berichten.push({ id: 'b-test1', gemeenteId: 'g-demo', projectId: 'p-brusselsesteenweg', categorie: 'vraag',
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'), naam: '', email: '', status: 'open',
    aangemaakt: new Date().toISOString(), bijgewerkt: new Date().toISOString(), publiek: false, faqVraag: '', faqAntwoord: '',
    berichten: [{ id: 'm1', van: 'inwoner', auteur: '', tekst: 'Tot hoe laat is de straat dicht?', tijdstip: new Date().toISOString() }] });
  const r = await a.call('/api/admin/berichten/b-test1/reacties', { method: 'POST', body: { tekst: 'Tot 19u vanavond.' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.status, 'beantwoord');
  assert.equal(r.json.berichten[1].door, 'Stijn Janssens');
  const res = (await anon.call('/api/g/demo/berichten/b-test1', { headers: { 'x-ticket-token': token } })).json;
  assert.equal(res.berichten[1].auteur, 'Bouwbedrijf Janssens');
  assert.equal(res.berichten[1].door, undefined);
  assert.equal(res.status, 'beantwoord');
  // inwoner reageert: status gaat terug naar open
  const f = await anon.call('/api/g/demo/berichten/b-test1/reacties', { method: 'POST', headers: { 'x-ticket-token': token }, body: { tekst: 'Dank u, en morgen?' } });
  assert.equal(f.status, 201);
  assert.equal(f.json.status, 'open');
  // aannemer mag geen ticket van een andere werf beantwoorden
  const andereTicket = server.db.berichten.find((t) => t.projectId === 'p-nekkerspoel');
  assert.equal((await a.call(`/api/admin/berichten/${andereTicket.id}/reacties`, { method: 'POST', body: { tekst: 'Hallo daar' } })).status, 404);
});

test('FAQ publiceren: enkel gemeente; geen persoonsgegevens in de publieke API', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  const patch = (c, body) => c.call('/api/admin/berichten/b-test1', { method: 'PATCH', body });
  assert.equal((await patch(a, { publiek: true, faqVraag: 'x', faqAntwoord: 'y' })).status, 403);
  assert.equal((await patch(g, { publiek: true, faqVraag: '', faqAntwoord: 'y' })).status, 400);
  const ok = await patch(g, { publiek: true, faqVraag: 'Tot hoe laat is de straat dicht?', faqAntwoord: 'Tot 19u.' });
  assert.equal(ok.status, 200);
  const lijst = await projectsOf(anon);
  const werf = lijst.find((p) => p.id === 'p-brusselsesteenweg');
  assert.deepEqual(werf.faq.map((f) => [f.vraag, f.antwoord]), [['Tot hoe laat is de straat dicht?', 'Tot 19u.']]);
  assert.equal(JSON.stringify(lijst).includes('jan@voorbeeld.test'), false);
  // algemene FAQ (zonder werf)
  await patch(g, { projectId: null });
  assert.equal((await anon.call('/api/g/demo/faq')).json.length, 1);
  await patch(g, { publiek: false, projectId: 'p-brusselsesteenweg' });
  assert.equal((await anon.call('/api/g/demo/faq')).json.length, 0);
});

test('sluiten en verwijderen (gemeente) – andere gemeente kan niets zien', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test');
  assert.equal((await a.call('/api/admin/berichten/b-test1', { method: 'PATCH', body: { status: 'gesloten' } })).status, 200);
  assert.equal((await a.call('/api/admin/berichten/b-test1', { method: 'DELETE' })).status, 403);
  const o = client(); // account van 'andere' gemeente bestaat al uit eerdere test
  assert.equal((await o.call('/api/admin/berichten/b-test1', { method: 'PATCH', body: { status: 'open' } })).status, 401);
  assert.equal((await g.call('/api/admin/berichten/b-test1', { method: 'DELETE' })).status, 200);
  assert.equal(server.db.berichten.some((t) => t.id === 'b-test1'), false);
});

test('bewaartermijn: oude gesloten gesprekken verdwijnen; gepubliceerde FAQ blijft zonder persoonsgegevens', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wegenwerken-ret-'));
  const file = path.join(d, 'db.json');
  const eerste = createApp({ dataFile: file, demo: true });
  const oud = new Date(Date.now() - 400 * 864e5).toISOString();
  const mk = (id, extra) => ({ id, gemeenteId: 'g-demo', projectId: null, categorie: 'vraag', tokenHash: 'h', naam: 'Piet', email: 'piet@x.test',
    status: 'gesloten', aangemaakt: oud, bijgewerkt: oud, publiek: false, faqVraag: '', faqAntwoord: '',
    berichten: [{ id: 'm', van: 'inwoner', auteur: '', tekst: 'persoonlijke tekst', tijdstip: oud }], ...extra });
  eerste.db.berichten.push(
    mk('b-oud', {}), mk('b-faq', { publiek: true, faqVraag: 'Vraag?', faqAntwoord: 'Antwoord.' }),
    mk('b-open', { status: 'open' }), mk('b-recent', { bijgewerkt: new Date().toISOString() }));
  eerste.saveDb();
  const tweede = createApp({ dataFile: file, demo: true, retentionDays: 365 }); // opruimen bij opstart
  const ids = tweede.db.berichten.map((t) => t.id).sort();
  assert.deepEqual(ids, ['b-faq', 'b-open', 'b-recent']);
  const faq = tweede.db.berichten.find((t) => t.id === 'b-faq');
  assert.deepEqual([faq.naam, faq.email, faq.berichten.length, faq.faqAntwoord], ['', '', 0, 'Antwoord.']);
  fs.rmSync(d, { recursive: true, force: true });
});
