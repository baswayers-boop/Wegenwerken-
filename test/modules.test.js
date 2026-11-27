'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildMessage } = require('../lib/mail');
const { maakPdf } = require('../lib/pdf');
const wp = require('../lib/webpush');
const oidc = require('../lib/oidc');

// ---------- MIME ----------
test('mail: HTML + bijlage geeft geneste multipart; bijlage is intact; headers zijn veilig', () => {
  const pdf = Buffer.from('%PDF-1.4 testinhoud\x00\xff', 'latin1');
  const m = buildMessage({ from: 'a@b.test', to: 'c@d.test', subject: 'Onderwerp – é', text: 'platte tekst', html: '<p>html €</p>',
    attachments: [{ filename: 'wegenwerken "x".pdf\r\nBcc: boef@x.test', contentType: 'application/pdf', content: pdf }],
    headers: { 'List-Unsubscribe': '<https://x.test/u>\r\nBcc: boef@x.test', 'Bad Header': 'x' } });
  assert.match(m, /Content-Type: multipart\/mixed; boundary=/);
  assert.match(m, /Content-Type: multipart\/alternative; boundary=/);
  assert.match(m, /Content-Type: text\/plain; charset=utf-8/);
  assert.match(m, /Content-Type: text\/html; charset=utf-8/);
  assert.match(m, /^List-Unsubscribe: <https:\/\/x\.test\/u> Bcc: boef@x\.test$/m); // CRLF verwijderd => geen extra header
  assert.doesNotMatch(m, /^Bcc:/m);
  assert.doesNotMatch(m, /Bad Header/);
  assert.match(m, /filename="wegenwerken _x_\.pdf Bcc_ boef_x\.test"/);
  const b64 = m.split('Content-Disposition: attachment')[1].split('\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, '');
  assert.deepEqual(Buffer.from(b64, 'base64'), pdf);
  const html = Buffer.from(m.split('text/html; charset=utf-8')[1].split('\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, ''), 'base64').toString();
  assert.equal(html, '<p>html €</p>');
  for (const lijn of m.split('\r\n')) assert.ok(lijn.length <= 998, 'regel te lang voor SMTP');
});

test('mail: enkel tekst blijft het eenvoudige formaat', () => {
  const m = buildMessage({ from: 'a@b.test', to: 'c@d.test', subject: 's', text: 'hoi' });
  assert.doesNotMatch(m, /multipart/);
  assert.match(m, /Content-Transfer-Encoding: base64/);
});

// ---------- PDF ----------
test('pdf: geldige structuur (xref-offsets), meerdere pagina\'s, speciale tekens', () => {
  const blokken = Array.from({ length: 14 }, (_, i) => ({ kop: `Werf ${i} – Eén ✅`, badge: { tekst: 'AFGESLOTEN', kleur: [220, 38, 38] },
    regels: [{ tekst: 'Rioolwerken à 40 €. (haakjes) \\ backslash – ’s ' .repeat(8) }, { tekst: 'https://x.test/g/demo?werf=1', stijl: 'klein' }] }));
  const buf = maakPdf({ titel: 'Wegenwerken – Grimbergen', ondertitel: 'Nieuwsbrief', kleur: '#1d4f91', blokken, voet: 'Grimbergen' });
  const s = buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4') && s.trimEnd().endsWith('%%EOF'));
  const start = Number(s.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.equal(s.slice(start, start + 4), 'xref');
  const n = Number(s.match(/xref\n0 (\d+)\n/)[1]);
  const regels = s.slice(start).split('\n').slice(2, 2 + n);
  regels.slice(1).forEach((r, i) => { // elk object moet exact op zijn offset beginnen
    const off = Number(r.slice(0, 10));
    assert.ok(s.slice(off).startsWith(`${i + 1} 0 obj`), `object ${i + 1} staat niet op offset ${off}`);
  });
  assert.ok(Number(s.match(/\/Count (\d+)/)[1]) >= 2);
});

test('pdf: onafhankelijke parser (pdfinfo/pdftotext) leest titel, tekens en pagina\'s', (t) => {
  try { execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' }); } catch { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { return t.skip('poppler niet beschikbaar'); } }
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-'));
  const f = path.join(d, 't.pdf');
  fs.writeFileSync(f, maakPdf({ titel: 'Wegenwerken – Test', ondertitel: 'Prijs € 40', blokken: [{ kop: 'Eén werf ✅', regels: [{ tekst: 'Omleiding via “Hoofdstraat” (nr. 5) – klaar’s' }] }], voet: 'x' }));
  const info = execFileSync('pdfinfo', [f]).toString();
  assert.match(info, /Title:\s+Wegenwerken – Test/);
  assert.match(info, /Pages:\s+1/);
  const tekst = execFileSync('pdftotext', ['-layout', f, '-']).toString();
  for (const s of ['Prijs € 40', 'Eén werf', 'Omleiding via “Hoofdstraat” (nr. 5) – klaar’s']) assert.ok(tekst.includes(s), `ontbreekt: ${s}`);
  fs.rmSync(d, { recursive: true, force: true });
});

// ---------- Web Push ----------
const RFC = { // RFC 8291 bijlage A
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', salt: 'DGv6ra1nlYgDCS1FRnbzlw', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  bericht: 'When I grow up, I want to be a watermelon',
  versleuteldStaart: '_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};
// Onafhankelijke ontsleuteling volgens RFC 8291 §4 (ontvangerskant).
function ontsleutel(body, uaPrivate, uaPublic, authSecret) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), cijfer = body.subarray(21 + idlen);
  const ua = crypto.createECDH('prime256v1'); ua.setPrivateKey(wp.unb64u(uaPrivate));
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ua.computeSecret(asPub), wp.unb64u(authSecret), Buffer.concat([Buffer.from('WebPush: info\0'), wp.unb64u(uaPublic), asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cijfer.subarray(-16));
  const plat = Buffer.concat([d.update(cijfer.subarray(0, -16)), d.final()]);
  assert.equal(plat.at(-1), 2); // padding-scheidingsteken
  return plat.subarray(0, -1).toString();
}

test('webpush: versleuteling komt overeen met het voorbeeld uit RFC 8291 (ciphertext + tag)', () => {
  const body = wp.versleutel(RFC.bericht, RFC.uaPublic, RFC.auth, { asPrivate: RFC.asPrivate, salt: RFC.salt });
  assert.ok(body.toString('base64url').endsWith(RFC.versleuteldStaart), 'ciphertext wijkt af van de RFC-vector');
  assert.equal(body.subarray(0, 16).toString('base64url'), RFC.salt);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body[20], 65);
  assert.equal(ontsleutel(body, RFC.uaPrivate, RFC.uaPublic, RFC.auth), RFC.bericht);
});

test('webpush: willekeurige sleutels – ronde heen en terug; manipulatie wordt gedetecteerd', () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const args = [ua.getPublicKey().toString('base64url'), auth.toString('base64url')];
  const body = wp.versleutel('{"titel":"⛔ Werf","tekst":"Afgesloten"}', ...args);
  assert.equal(ontsleutel(body, ua.getPrivateKey().toString('base64url'), args[0], args[1]), '{"titel":"⛔ Werf","tekst":"Afgesloten"}');
  const stuk = Buffer.from(body); stuk[stuk.length - 1] ^= 1;
  assert.throws(() => ontsleutel(stuk, ua.getPrivateKey().toString('base64url'), args[0], args[1]));
  assert.throws(() => wp.versleutel('x', 'kort', args[1]));
  assert.throws(() => wp.versleutel('x'.repeat(5000), ...args));
});

test('webpush: VAPID-header is een geldige ES256-JWT met juiste aud/exp/sub', () => {
  const v = wp.maakVapid();
  const nu = Date.UTC(2026, 0, 1);
  const h = wp.vapidHeader('https://fcm.googleapis.com/fcm/send/abc', v, 'mailto:a@b.test', nu);
  const [, t, k] = h.match(/^vapid t=([\w.-]+), k=([\w-]+)$/);
  assert.equal(k, v.publicKey);
  const [kop, claims, sig] = t.split('.');
  const pub = wp.unb64u(v.publicKey);
  const sleutel = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: wp.b64u(pub.subarray(1, 33)), y: wp.b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('SHA256', Buffer.from(`${kop}.${claims}`), { key: sleutel, dsaEncoding: 'ieee-p1363' }, wp.unb64u(sig)));
  const c = JSON.parse(wp.unb64u(claims));
  assert.deepEqual([c.aud, c.sub, c.exp], ['https://fcm.googleapis.com', 'mailto:a@b.test', Math.floor(nu / 1000) + 12 * 3600]);
});

test('webpush: enkel bekende pushdiensten (SSRF-bescherming)', () => {
  const ok = ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-par02p.notify.windows.com/x'];
  const fout = ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://evil.example/x',
    'https://fcm.googleapis.com.evil.example/x', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'niet-een-url'];
  for (const u of ok) assert.equal(wp.endpointToegestaan(u), true, u);
  for (const u of fout) assert.equal(wp.endpointToegestaan(u), false, u);
  assert.equal(wp.endpointToegestaan('https://push.eigen-bedrijf.be/x', ['eigen-bedrijf.be']), true);
});

test('webpush: stuurPush verwijdert niets bij succes en markeert 404/410 als verdwenen', async () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const abo = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  const v = wp.maakVapid();
  let gezien;
  const mk = (status) => async (url, o) => { gezien = { url, o }; return { ok: status < 300, status }; };
  assert.deepEqual(await wp.stuurPush(abo, { a: 1 }, v, { onderwerp: 'mailto:a@b.test', fetchImpl: mk(201) }), { ok: true, gone: false });
  assert.equal(gezien.o.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(gezien.o.headers.TTL, '3600');
  assert.equal((await wp.stuurPush(abo, { a: 1 }, v, { onderwerp: 'mailto:a@b.test', fetchImpl: mk(410) })).gone, true);
  assert.equal((await wp.stuurPush(abo, { a: 1 }, v, { onderwerp: 'mailto:a@b.test', fetchImpl: mk(500) })).gone, false);
  assert.equal((await wp.stuurPush({ ...abo, endpoint: 'https://evil.example/x' }, {}, v, { onderwerp: 'm', fetchImpl: async () => { throw new Error('mag niet'); } })).gone, true);
});

// ---------- OIDC ----------
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const jwks = { keys: [jwk] };
const ISS = 'https://login.example.test/tenant/v2.0', CID = 'client-123';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function maakToken(claims, { alg = 'RS256', kid = 'k1', sleutel = privateKey } = {}) {
  const data = `${b64({ alg, kid, typ: 'JWT' })}.${b64(claims)}`;
  const sig = alg === 'none' ? '' : crypto.sign('RSA-SHA256', Buffer.from(data), sleutel).toString('base64url');
  return `${data}.${sig}`;
}
const basis = { iss: ISS, aud: CID, exp: Math.floor(Date.now() / 1000) + 600, nonce: 'n1', email: 'Els@Gemeente.BE' };
const ctrl = { jwks, issuer: ISS, clientId: CID, nonce: 'n1' };

test('oidc: geldig token wordt aanvaard; e-mail uit claims, ook via preferred_username', () => {
  const c = oidc.valideerIdToken(maakToken(basis), ctrl);
  assert.equal(oidc.emailUitClaims(c), 'els@gemeente.be');
  assert.equal(oidc.emailUitClaims({ preferred_username: 'jan@gemeente.be' }), 'jan@gemeente.be');
  assert.equal(oidc.emailUitClaims({ preferred_username: 'geen-mail' }), null);
  assert.equal(oidc.emailUitClaims({ email: 'x@y.be', email_verified: false }), null);
});

test('oidc: ongeldige tokens worden geweigerd (handtekening, alg, issuer, audience, exp, nonce)', () => {
  const ander = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const gevallen = {
    'verkeerde handtekening': maakToken(basis, { sleutel: ander }),
    'alg none': maakToken(basis, { alg: 'none' }),
    'alg HS256 (key confusion)': maakToken(basis, { alg: 'HS256' }),
    'onbekende kid': maakToken(basis, { kid: 'x' }),
    'verkeerde issuer': maakToken({ ...basis, iss: 'https://evil.example' }),
    'verkeerde audience': maakToken({ ...basis, aud: 'iemand-anders' }),
    'meerdere audiences zonder azp': maakToken({ ...basis, aud: [CID, 'x'] }),
    'verlopen': maakToken({ ...basis, exp: Math.floor(Date.now() / 1000) - 3600 }),
    'zonder exp': maakToken({ ...basis, exp: undefined }),
    'verkeerde nonce': maakToken({ ...basis, nonce: 'andere' }),
    'zonder nonce': maakToken({ ...basis, nonce: undefined }),
    'nog niet geldig': maakToken({ ...basis, nbf: Math.floor(Date.now() / 1000) + 3600 }),
    'rommel': 'a.b.c',
  };
  for (const [naam, token] of Object.entries(gevallen)) assert.throws(() => oidc.valideerIdToken(token, ctrl), `zou moeten falen: ${naam}`);
  // gemanipuleerde payload met geldige oude handtekening
  const [k, , s] = maakToken(basis).split('.');
  assert.throws(() => oidc.valideerIdToken(`${k}.${b64({ ...basis, email: 'admin@gemeente.be' })}.${s}`, ctrl));
});

test('oidc: PKCE-challenge is S256 van de verifier; http enkel voor lokaal', () => {
  const { verifier, challenge } = oidc.maakPkce();
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
  assert.equal(oidc.issuerToegestaan('https://login.microsoftonline.com/t/v2.0'), true);
  assert.equal(oidc.issuerToegestaan('http://127.0.0.1:9000'), true);
  assert.equal(oidc.issuerToegestaan('http://idp.gemeente.be'), false);
  assert.equal(oidc.issuerToegestaan('javascript:alert(1)'), false);
});
