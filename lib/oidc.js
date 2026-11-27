'use strict';
/* OpenID Connect (authorization code + PKCE) zonder dependencies. Werkt met Microsoft Entra ID (Azure AD), ADFS,
 * Keycloak, Okta, … Alleen RS256/ES256, strikte controle van iss, aud, exp, nonce en handtekening. */
const crypto = require('node:crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
const cache = new Map(); // issuer -> { cfg, jwks, tot }

function issuerToegestaan(issuer) {
  let u; try { u = new URL(issuer); } catch { return false; }
  return u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname); // http enkel voor lokaal testen
}

async function haalJson(url, opties) {
  const r = await fetch(url, { ...opties, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`OIDC-aanvraag mislukt (${r.status})`);
  return r.json();
}

async function ontdek(issuer, { vernieuw = false } = {}) {
  if (!issuerToegestaan(issuer)) throw new Error('Issuer moet https zijn');
  const c = cache.get(issuer);
  if (c && c.tot > Date.now() && !vernieuw) return c;
  const cfg = await haalJson(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration');
  if (cfg.issuer !== issuer && cfg.issuer !== issuer.replace(/\/$/, '')) throw new Error('Issuer in discovery komt niet overeen');
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) if (!issuerToegestaan(cfg[k] || '')) throw new Error(`Ongeldig ${k}`);
  const jwks = await haalJson(cfg.jwks_uri);
  const nieuw = { cfg, jwks, tot: Date.now() + 3600e3 };
  cache.set(issuer, nieuw);
  return nieuw;
}

const maakPkce = () => {
  const verifier = b64u(crypto.randomBytes(32));
  return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()) };
};

function authUrl(cfg, { clientId, redirectUri, state, nonce, challenge }) {
  const u = new URL(cfg.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: 'openid email profile',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
  return u.toString();
}

async function wisselCode(cfg, { code, verifier, clientId, clientSecret, redirectUri }) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier });
  if (clientSecret) body.set('client_secret', clientSecret);
  const r = await haalJson(cfg.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  if (!r.id_token) throw new Error('Geen id_token ontvangen');
  return r.id_token;
}

// Controleert de handtekening en alle verplichte claims. Gooit een Error bij elk probleem.
function valideerIdToken(token, { jwks, issuer, clientId, nonce, nu = Date.now() }) {
  const delen = String(token).split('.');
  if (delen.length !== 3) throw new Error('Ongeldig token');
  const kop = JSON.parse(Buffer.from(delen[0], 'base64url').toString());
  const claims = JSON.parse(Buffer.from(delen[1], 'base64url').toString());
  if (!['RS256', 'ES256'].includes(kop.alg)) throw new Error('Niet-toegestaan algoritme'); // geen "none", geen HS256
  const jwk = (jwks.keys || []).find((k) => k.kid === kop.kid && (!k.use || k.use === 'sig'));
  if (!jwk) throw new Error('Onbekende sleutel');
  if ((kop.alg === 'RS256') !== (jwk.kty === 'RSA')) throw new Error('Sleuteltype past niet bij algoritme');
  const sleutel = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const data = Buffer.from(`${delen[0]}.${delen[1]}`);
  const sig = Buffer.from(delen[2], 'base64url');
  const ok = kop.alg === 'RS256'
    ? crypto.verify('RSA-SHA256', data, sleutel, sig)
    : crypto.verify('SHA256', data, { key: sleutel, dsaEncoding: 'ieee-p1363' }, sig);
  if (!ok) throw new Error('Handtekening ongeldig');
  const s = nu / 1000;
  if (claims.iss !== issuer && claims.iss !== issuer.replace(/\/$/, '')) throw new Error('Verkeerde issuer');
  const aud = [].concat(claims.aud || []);
  if (!aud.includes(clientId) || (aud.length > 1 && claims.azp !== clientId)) throw new Error('Verkeerde audience');
  if (typeof claims.exp !== 'number' || claims.exp < s - 60) throw new Error('Token verlopen');
  if (typeof claims.nbf === 'number' && claims.nbf > s + 60) throw new Error('Token nog niet geldig');
  if (!nonce || claims.nonce !== nonce) throw new Error('Nonce klopt niet');
  return claims;
}

// E-mailadres uit de claims (Entra geeft soms enkel preferred_username/upn).
function emailUitClaims(c) {
  if (c.email_verified === false) return null;
  const kandidaat = [c.email, c.preferred_username, c.upn].find((x) => typeof x === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  return kandidaat ? kandidaat.toLowerCase() : null;
}

module.exports = { ontdek, maakPkce, authUrl, wisselCode, valideerIdToken, emailUitClaims, issuerToegestaan, cache };
