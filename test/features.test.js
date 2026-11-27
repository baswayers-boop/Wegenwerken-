'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createApp } = require('../server');
const { smtpSend } = require('../lib/mail');

const PW = 'demo-wachtwoord';
let server, base, dir;
const mails = []; // door de nep-mailer opgevangen
const mailer = { live: true, send: async (m) => { mails.push(m); } };

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wegenwerken-f-'));
  server = createApp({ dataFile: path.join(dir, 'db.json'), demo: true, mailer });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* geen json */ }
    return { status: res.status, json, headers: res.headers, text, buf: Buffer.from(text, 'latin1') };
  };
  return { call, login: (email, password = PW) => call('/api/auth/login', { method: 'POST', body: { email, password } }) };
}
const anon = client();
const tokenUit = (mail, param) => new URL(mail.text.match(/https?:\/\/\S+/)[0]).searchParams.get(param);

// ---------- SMTP ----------
test('SMTP: bericht komt correct aan (UTF-8, dot-stuffing, geen header-injectie)', async () => {
  let ontvangen = '';
  const smtp = net.createServer((s) => {
    let data = false, buf = '';
    s.write('220 test\r\n');
    s.on('data', (d) => {
      buf += d.toString();
      if (data) { if (buf.endsWith('\r\n.\r\n')) { ontvangen = buf; data = false; buf = ''; s.write('250 ok\r\n'); } return; }
      for (const l of buf.split('\r\n').filter(Boolean)) {
        if (/^EHLO/.test(l)) s.write('250-test\r\n250 OK\r\n');
        else if (/^(MAIL|RCPT)/.test(l)) s.write('250 ok\r\n');
        else if (/^DATA/.test(l)) { s.write('354 go\r\n'); data = true; }
        else if (/^QUIT/.test(l)) s.end('221 bye\r\n');
      }
      if (!data) buf = '';
    });
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  await smtpSend({ host: '127.0.0.1', port: smtp.address().port, secure: 'none', from: 'Wegenwerken <noreply@gemeente.test>' },
    { to: 'jan@x.test\r\nBcc: boef@x.test', subject: 'Wachtwoord – één\r\nBcc: boef@x.test', text: 'Hallo €\n.punt op beginregel' });
  smtp.close();
  assert.match(ontvangen, /^Subject: =\?UTF-8\?B\?/m);
  assert.doesNotMatch(ontvangen, /^Bcc:/m);
  const body = Buffer.from(ontvangen.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.equal(body.replace(/\r\n\.$/, ''), 'Hallo €\n.punt op beginregel'.replace(/\r\n\.$/, ''));
});

// ---------- wachtwoord vergeten ----------
test('wachtwoord vergeten: zelfde antwoord voor bekend en onbekend adres; enkel bekend krijgt mail', async () => {
  mails.length = 0;
  const a = await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'gemeente@voorbeeld.test' } });
  const b = await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'bestaat-niet@voorbeeld.test' } });
  assert.deepEqual([a.status, a.json], [b.status, b.json]);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'gemeente@voorbeeld.test');
  assert.match(mails[0].text, /\/beheer\?reset=/);
});

test('reset: eenmalige link, wachtwoordregels, andere sessies worden beëindigd', async () => {
  mails.length = 0;
  const c = client(); await c.login('aannemer@bouwbedrijf.test');
  assert.equal((await c.call('/api/auth/me')).status, 200);
  await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'aannemer@bouwbedrijf.test' } });
  const token = tokenUit(mails[0], 'reset');
  assert.equal((await anon.call('/api/auth/reset/' + token)).json.email, 'aannemer@bouwbedrijf.test');
  assert.equal((await anon.call('/api/auth/reset/fout')).status, 404);
  assert.equal((await anon.call('/api/auth/reset/' + token, { method: 'POST', body: { password: 'kort' } })).status, 400);
  assert.equal((await anon.call('/api/auth/reset/' + token, { method: 'POST', body: { password: 'nieuw-wachtwoord-123' } })).status, 200);
  assert.equal((await anon.call('/api/auth/reset/' + token, { method: 'POST', body: { password: 'nog-een-wachtwoord' } })).status, 404); // eenmalig
  assert.equal((await c.call('/api/auth/me')).status, 401);                                // oude sessie dood
  assert.equal((await client().login('aannemer@bouwbedrijf.test', PW)).status, 401);       // oud wachtwoord werkt niet
  assert.equal((await client().login('aannemer@bouwbedrijf.test', 'nieuw-wachtwoord-123')).status, 200);
  assert.ok(mails.some((m) => /gewijzigd/.test(m.subject)));                               // melding van wijziging
});

test('reset-link verloopt na een uur', async () => {
  mails.length = 0;
  await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'gemeente@voorbeeld.test' } });
  const token = tokenUit(mails[0], 'reset');
  server.db.users.find((u) => u.email === 'gemeente@voorbeeld.test').resetExpires = Date.now() - 1;
  assert.equal((await anon.call('/api/auth/reset/' + token)).status, 404);
});

test('niet-geaccepteerde uitnodiging: "vergeten" stuurt een nieuwe uitnodiging; gedeactiveerd niets', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const inv = await g.call('/api/admin/users', { method: 'POST', body: { naam: 'Nina', email: 'nina@w.test' } });
  assert.equal(inv.json.mailVerstuurd, true);
  mails.length = 0;
  await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'nina@w.test' } });
  assert.match(mails[0].text, /\/beheer\?uitnodiging=/);
  await g.call('/api/admin/users/' + inv.json.user.id, { method: 'PATCH', body: { actief: false } });
  mails.length = 0;
  await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'nina@w.test' } });
  assert.equal(mails.length, 0);
});

test('vergeten-aanvragen worden afgeremd (geen mailbombardement)', async () => {
  mails.length = 0;
  for (let i = 0; i < 8; i++) await anon.call('/api/auth/vergeten', { method: 'POST', body: { email: 'gemeente@voorbeeld.test' } });
  assert.ok(mails.length <= 3, `te veel mails: ${mails.length}`);
});

// ---------- inwoners: gesprekken herstellen ----------
test('inwoner vindt gesprekken terug op nieuw toestel via e-mail; oud toestel blijft werken', async () => {
  const r = await anon.call('/api/g/demo/berichten', { method: 'POST', body: { categorie: 'vraag', tekst: 'Wanneer is de straat weer open?', email: 'Marie@Voorbeeld.test', toestemming: true } });
  assert.equal(r.status, 201);
  mails.length = 0;
  const onbekend = await anon.call('/api/g/demo/berichten/herstel', { method: 'POST', body: { email: 'niemand@x.test' } });
  const bekend = await anon.call('/api/g/demo/berichten/herstel', { method: 'POST', body: { email: 'marie@voorbeeld.test' } });
  assert.deepEqual(onbekend.json, bekend.json);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'marie@voorbeeld.test');
  const token = tokenUit(mails[0], 'herstel');
  assert.equal((await anon.call('/api/g/demo/berichten/herstel/fout', { method: 'POST', body: {} })).status, 404);
  const uit = await anon.call('/api/g/demo/berichten/herstel/' + token, { method: 'POST', body: {} });
  assert.equal(uit.status, 200);
  assert.equal(uit.json.berichten[0].id, r.json.id);
  const nieuw = uit.json.berichten[0].token;
  assert.notEqual(nieuw, r.json.token);
  for (const t of [nieuw, r.json.token]) {
    assert.equal((await anon.call(`/api/g/demo/berichten/${r.json.id}`, { headers: { 'x-ticket-token': t } })).status, 200);
  }
  assert.equal((await anon.call('/api/g/demo/berichten/herstel/' + token, { method: 'POST', body: {} })).status, 404); // eenmalig
  // niet bruikbaar via andere gemeente
  assert.equal((await anon.call('/api/g/andere/berichten/herstel/' + token, { method: 'POST', body: {} })).status, 404);
});

// ---------- planning & agenda ----------
const fase = (o = {}) => ({ titel: 'Rioleringswerken', start: '2026-12-01', einde: '2026-12-10', hinder: 'hinder', omschrijving: 'Eén rijstrook, met komma; en puntkomma', ...o });

test('planning: gemeente en toegewezen aannemer mogen, anderen niet; validatie', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const a = client(); await a.login('aannemer@bouwbedrijf.test', 'nieuw-wachtwoord-123');
  const put = (c, id, fases) => c.call(`/api/admin/projects/${id}/fases`, { method: 'PUT', body: { fases } });
  assert.equal((await put(a, 'p-brusselsesteenweg', [fase()])).status, 200);
  assert.equal((await put(a, 'p-nekkerspoel', [fase()])).status, 403);
  assert.equal((await put(g, 'p-nekkerspoel', [fase({ start: '2026-12-10', einde: '2026-12-01' })])).status, 400);
  assert.equal((await put(g, 'p-nekkerspoel', [fase({ hinder: 'ramp' })])).status, 400);
  assert.equal((await put(g, 'p-nekkerspoel', [fase({ titel: '' })])).status, 400);
  assert.equal((await put(g, 'p-nekkerspoel', [fase({ start: '' })])).status, 400);
  assert.equal((await put(g, 'p-nekkerspoel', Array.from({ length: 31 }, () => fase()))).status, 400);
  const ok = await put(g, 'p-nekkerspoel', [fase({ titel: 'B', start: '2026-12-20', einde: '2026-12-22' }), fase({ titel: 'A' })]);
  assert.deepEqual(ok.json.fases.map((f) => f.titel), ['A', 'B']); // gesorteerd op start
  const publiek = (await anon.call('/api/g/demo/projects')).json.find((p) => p.id === 'p-nekkerspoel');
  assert.equal(publiek.fases.length, 2);
});

test('agenda.ics: geldige iCalendar met escaping, vouwen, exclusieve einddatum', async () => {
  const r = await anon.call('/api/g/demo/agenda.ics?werf=p-nekkerspoel');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/calendar/);
  const tekst = r.text;
  assert.ok(tekst.startsWith('BEGIN:VCALENDAR\r\n') && tekst.endsWith('END:VCALENDAR\r\n'));
  assert.equal((tekst.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(tekst, /DTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261211/);  // einde 10 dec => exclusief 11 dec
  assert.match(tekst.replace(/\r\n /g, ''), /Eén rijstrook\\, met komma\\; en puntkomma/); // ontvouwen, dan escaping controleren
  for (const lijn of tekst.split('\r\n')) assert.ok(Buffer.byteLength(lijn) <= 75, `regel te lang: ${lijn.length}`);
  assert.doesNotMatch(tekst, /[^\r]\n/); // enkel CRLF
  const alle = (await anon.call('/api/g/demo/agenda.ics')).text;
  assert.ok((alle.match(/BEGIN:VEVENT/g) || []).length >= 5);
  assert.equal((await anon.call('/api/g/bestaatniet/agenda.ics')).status, 404);
});

// ---------- delen (Facebook) ----------
test('deelpagina: Open Graph-tags, HTML wordt geëscaped, onbekende werf = 404', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  await g.call('/api/admin/projects/p-nekkerspoel', { method: 'PATCH', body: { naam: 'Werf <script>alert(1)</script> "x"' } });
  const r = await anon.call('/w/demo/p-nekkerspoel');
  assert.equal(r.status, 200);
  assert.match(r.text, /property="og:title" content="[^"]*Werf &lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;x&quot;/);
  assert.doesNotMatch(r.text, /<script>/);
  assert.match(r.text, /property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/og\/hinder\.png"/);
  assert.match(r.text, /http-equiv="refresh" content="0;url=http:\/\/127\.0\.0\.1:\d+\/g\/demo\?werf=p-nekkerspoel"/);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await anon.call('/w/demo/bestaat-niet')).status, 404);
  assert.equal((await anon.call('/w/andere/p-nekkerspoel')).status, 404);
});

test('og-afbeelding is een geldige PNG van 1200x630', async () => {
  const res = await fetch(base + '/og/afgesloten.png');
  assert.equal(res.headers.get('content-type'), 'image/png');
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(buf.readUInt32BE(16), 1200);
  assert.equal(buf.readUInt32BE(20), 630);
  assert.ok(buf.length < 100_000);
  assert.equal((await fetch(base + '/og/onzin.png')).status, 404);
});

// ---------- thema ----------
test('thema: huisstijl instelbaar en gevalideerd; logo enkel https', async () => {
  const g = client(); await g.login('gemeente@voorbeeld.test');
  const patch = (body) => g.call('/api/admin/gemeente', { method: 'PATCH', body });
  const ok = await patch({ kleur: '#123456', accent: '#abcdef', lettertype: 'serif', radius: 'rond', logoUrl: 'https://www.gemeente.test/logo.svg' });
  assert.equal(ok.status, 200);
  const pub = (await anon.call('/api/g/demo')).json;
  assert.deepEqual([pub.kleur, pub.accent, pub.lettertype, pub.radius, pub.logoUrl], ['#123456', '#abcdef', 'serif', 'rond', 'https://www.gemeente.test/logo.svg']);
  assert.equal((await patch({ accent: 'geel' })).status, 400);
  assert.equal((await patch({ lettertype: 'comic-sans' })).status, 400);
  assert.equal((await patch({ radius: 'rondjes' })).status, 400);
  assert.equal((await patch({ logoUrl: 'http://onveilig.be/l.png' })).status, 400);
  assert.equal((await patch({ logoUrl: 'javascript:alert(1)' })).status, 400);
  assert.equal((await patch({ logoUrl: '' })).json.logoUrl, '');
});
