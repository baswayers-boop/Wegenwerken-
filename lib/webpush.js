'use strict';
/* Web Push zonder dependencies: VAPID (RFC 8292) + berichtversleuteling aes128gcm (RFC 8188/8291).
 * Privacy: een abonnement bevat enkel endpoint, sleutels en een lijst werf-id's, nooit een locatie. */
const crypto = require('node:crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');

// Alleen bekende pushdiensten: voorkomt dat iemand de server laat "pushen" naar interne adressen (SSRF).
const TOEGESTANE_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com',
  'push.apple.com', 'notify.windows.com', 'push.microsoft.com'];
function endpointToegestaan(endpoint, extra = []) {
  let u; try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const h = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(h) || h.includes(':') || h === 'localhost') return false;
  return [...TOEGESTANE_HOSTS, ...extra].some((d) => h === d || h.endsWith('.' + d));
}

function maakVapid() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

function vapidHeader(endpoint, vapid, onderwerp, nu = Date.now()) {
  const kop = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nu / 1000) + 12 * 3600, sub: onderwerp }));
  const pub = unb64u(vapid.publicKey);
  const sleutel = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  const sig = crypto.sign('SHA256', Buffer.from(`${kop}.${claims}`), { key: sleutel, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${kop}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// RFC 8291 §3: versleutel `payload` voor een ontvanger (p256dh = publieke sleutel, auth = geheim).
function versleutel(payload, p256dh, authSecret, { asPrivate, salt } = {}) {
  const ua = unb64u(p256dh), auth = unb64u(authSecret);
  if (ua.length !== 65 || ua[0] !== 4 || auth.length !== 16) throw new Error('Ongeldige abonnementssleutels');
  const as = crypto.createECDH('prime256v1');
  if (asPrivate) as.setPrivateKey(unb64u(asPrivate)); else as.generateKeys();
  const asPublic = as.getPublicKey();
  const gedeeld = as.computeSecret(ua);
  const zout = salt ? unb64u(salt) : crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', gedeeld, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, zout, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, zout, Buffer.from('Content-Encoding: nonce\0'), 12));
  const platte = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); // 0x02 = laatste record
  if (platte.length > 4096 - 17) throw new Error('Bericht te groot voor één record');
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const cijfer = Buffer.concat([c.update(platte), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([zout, rs, Buffer.from([asPublic.length]), asPublic, cijfer]);
}

// Echte verzending. Geeft { ok, gone } terug; gone = abonnement bestaat niet meer (404/410) en moet weg.
async function stuurPush(abo, payload, vapid, { onderwerp, extraHosts = [], fetchImpl = fetch } = {}) {
  if (!endpointToegestaan(abo.endpoint, extraHosts)) return { ok: false, gone: true };
  const body = versleutel(JSON.stringify(payload), abo.p256dh, abo.auth);
  const res = await fetchImpl(abo.endpoint, {
    method: 'POST',
    headers: { Authorization: vapidHeader(abo.endpoint, vapid, onderwerp), TTL: '3600', Urgency: 'high',
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) },
    body, signal: AbortSignal.timeout(10_000),
  });
  return { ok: res.ok, gone: res.status === 404 || res.status === 410 };
}

module.exports = { maakVapid, vapidHeader, versleutel, stuurPush, endpointToegestaan, b64u, unb64u };
