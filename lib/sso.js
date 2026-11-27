'use strict';
/* Eenmalige aanmelding (SSO) voor medewerkers van de gemeente via OpenID Connect.
 * Compatibel met Microsoft Entra ID (Azure AD), ADFS, Keycloak, Okta. MFA, wachtwoordbeleid en offboarding blijven bij
 * de identiteitsprovider van de gemeente. Het client-secret staat NOOIT in de database, enkel in een omgevingsvariabele. */
const crypto = require('node:crypto');
const oidc = require('./oidc');
const { rid } = require('./store');

const COOKIE = 'wi_sso';
const domein = (e) => e.split('@')[1]?.toLowerCase() || '';

module.exports = function registreer(k) {
  const { db, save, route, send, readJson, httpError, needUser, gemeenteOr404, baseUrl, auth, audit, startSession, userView, gemeenteView } = k;
  const teken = (s) => crypto.createHmac('sha256', db.geheim).update('sso|' + s).digest('base64url');
  const redirectUri = (req) => `${baseUrl(req)}/api/auth/sso/callback`;
  const klaar = (g) => g.sso?.issuer && g.sso?.clientId && (g.sso.domeinen || []).length;
  const secure = (req) => k.opties.secureCookies || req.headers['x-forwarded-proto'] === 'https';
  const weg = (req) => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/auth/sso; Max-Age=0${secure(req) ? '; Secure' : ''}`;
  const terug = (res, req, kop, doel) => { res.writeHead(302, { location: doel, 'cache-control': 'no-store', 'set-cookie': kop }); res.end(); };

  route('GET', '/api/auth/sso/:slug/start', async (rq) => {
    const g = gemeenteOr404(rq.params.slug);
    if (!klaar(g)) throw httpError(404, 'SSO is niet ingesteld voor deze gemeente');
    const { cfg } = await oidc.ontdek(g.sso.issuer);
    const pkce = oidc.maakPkce();
    const state = crypto.randomBytes(16).toString('base64url'), nonce = crypto.randomBytes(16).toString('base64url');
    const lading = Buffer.from(JSON.stringify({ slug: g.slug, state, nonce, v: pkce.verifier, exp: Date.now() + 10 * 60e3 })).toString('base64url');
    const cookie = `${COOKIE}=${lading}.${teken(lading)}; HttpOnly; SameSite=Lax; Path=/api/auth/sso; Max-Age=600${secure(rq.req) ? '; Secure' : ''}`;
    terug(rq.res, rq.req, cookie, oidc.authUrl(cfg, { clientId: g.sso.clientId, redirectUri: redirectUri(rq.req), state, nonce, challenge: pkce.challenge }));
  });

  route('GET', '/api/auth/sso/callback', async (rq) => {
    const fout = (reden) => { console.error('SSO mislukt:', reden); terug(rq.res, rq.req, weg(rq.req), '/beheer?sso=fout'); };
    try {
      const raw = auth.parseCookies(rq.req.headers.cookie)[COOKIE] || '';
      const [lading, sig] = raw.split('.');
      if (!lading || !sig || sig !== teken(lading)) return fout('cookie ongeldig');
      const s = JSON.parse(Buffer.from(lading, 'base64url').toString());
      if (s.exp < Date.now()) return fout('sessie verlopen');
      const q = rq.url.searchParams;
      if (q.get('error')) return fout('IdP: ' + q.get('error'));
      const gestate = Buffer.from(q.get('state') || ''), verwacht = Buffer.from(s.state);
      if (gestate.length !== verwacht.length || !crypto.timingSafeEqual(gestate, verwacht)) return fout('state klopt niet');
      const g = db.gemeenten.find((x) => x.slug === s.slug);
      if (!g || !klaar(g)) return fout('gemeente zonder SSO');
      const { cfg, jwks } = await oidc.ontdek(g.sso.issuer);
      const secret = g.sso.secretEnv ? process.env[g.sso.secretEnv] : undefined;
      const idToken = await oidc.wisselCode(cfg, { code: q.get('code'), verifier: s.v, clientId: g.sso.clientId, clientSecret: secret, redirectUri: redirectUri(rq.req) });
      let claims;
      try { claims = oidc.valideerIdToken(idToken, { jwks, issuer: g.sso.issuer, clientId: g.sso.clientId, nonce: s.nonce }); }
      catch { const vers = await oidc.ontdek(g.sso.issuer, { vernieuw: true }); claims = oidc.valideerIdToken(idToken, { jwks: vers.jwks, issuer: g.sso.issuer, clientId: g.sso.clientId, nonce: s.nonce }); } // sleutelrotatie
      const mail = oidc.emailUitClaims(claims);
      if (!mail) return fout('geen (geverifieerd) e-mailadres');
      if (!g.sso.domeinen.includes(domein(mail))) return fout('domein niet toegestaan');
      let user = db.users.find((u) => u.email === mail);
      if (user && user.gemeenteId !== g.id) return fout('account hoort bij een andere gemeente');
      if (!user) {
        if (!g.sso.autoAanmaken) return fout('geen account (automatisch aanmaken staat uit)');
        user = { id: rid('u'), gemeenteId: g.id, email: mail, naam: String(claims.name || mail).slice(0, 80), bedrijf: '', rol: 'gemeente', eigenaar: false, actief: true, hash: null, salt: null, sso: true };
        db.users.push(user); save();
        audit(user, 'gebruiker.sso_aangemaakt', { email: mail });
      }
      if (!user.actief) return fout('account gedeactiveerd');
      audit(user, 'aanmelden.sso', {});
      terug(rq.res, rq.req, [startSession(rq.req, rq.res, user), weg(rq.req)], '/beheer');
    } catch (e) { fout(e.message); }
  });

  // ---- configuratie: enkel de eigenaar van de gemeente ----
  const eigenaar = (rq) => { const u = needUser(rq); if (u.rol !== 'gemeente' || !u.eigenaar) throw httpError(403, 'Enkel de eigenaar van de gemeente beheert SSO'); return u; };
  const toon = (g, req) => ({ issuer: g.sso?.issuer || '', clientId: g.sso?.clientId || '', secretEnv: g.sso?.secretEnv || '', domeinen: g.sso?.domeinen || [],
    autoAanmaken: !!g.sso?.autoAanmaken, verplicht: !!g.sso?.verplicht, secretAanwezig: !!(g.sso?.secretEnv && process.env[g.sso.secretEnv]), redirectUri: redirectUri(req) });

  route('GET', '/api/admin/gemeente/sso', (rq) => {
    const u = eigenaar(rq);
    send(rq.res, 200, toon(db.gemeenten.find((g) => g.id === u.gemeenteId), rq.req));
  });
  route('PUT', '/api/admin/gemeente/sso', async (rq) => {
    const u = eigenaar(rq);
    const g = db.gemeenten.find((x) => x.id === u.gemeenteId);
    const b = await readJson(rq.req);
    if (b.issuer === '') { g.sso = undefined; save(); audit(u, 'sso.uitgeschakeld', {}); return send(rq.res, 200, toon(g, rq.req)); }
    if (!oidc.issuerToegestaan(String(b.issuer || ''))) throw httpError(400, 'Issuer moet een https-adres zijn');
    const domeinen = [...new Set((Array.isArray(b.domeinen) ? b.domeinen : []).map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
    if (!domeinen.length || domeinen.length > 10 || !domeinen.every((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) throw httpError(400, 'Geef 1 tot 10 e-maildomeinen op (bv. gemeente.be)');
    const clientId = String(b.clientId || '').trim();
    if (!clientId || clientId.length > 200) throw httpError(400, 'Client-ID is verplicht');
    const secretEnv = String(b.secretEnv || '').trim();
    if (secretEnv && !/^[A-Z][A-Z0-9_]{2,60}$/.test(secretEnv)) throw httpError(400, 'Naam van de omgevingsvariabele: HOOFDLETTERS_EN_CIJFERS');
    g.sso = { issuer: String(b.issuer).trim(), clientId, secretEnv, domeinen, autoAanmaken: b.autoAanmaken === true, verplicht: b.verplicht === true };
    save(); audit(u, 'sso.ingesteld', { issuer: g.sso.issuer, domeinen });
    let verbinding = 'ok';
    try { await oidc.ontdek(g.sso.issuer, { vernieuw: true }); } catch (e) { verbinding = e.message; }
    send(rq.res, 200, { ...toon(g, rq.req), verbinding });
  });
};
