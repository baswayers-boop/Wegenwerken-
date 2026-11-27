'use strict';
/* Nieuwsbrief: inschrijven met dubbele opt-in (AVG), afmelden met één klik, HTML- of PDF-versie,
 * direct bij elke update, als dagelijks/wekelijks overzicht, of als handmatige nieuwsbrief van de gemeente.
 * Inschrijvers hebben geen account; elke mail bevat een afmeldlink (geen opslag van meer dan nodig). */
const crypto = require('node:crypto');
const { maakPdf, hexNaarRgb } = require('./pdf');
const { newInvite, rid } = require('./store');

const FREQ = ['direct', 'dagelijks', 'wekelijks'];
const FORMAAT = ['html', 'pdf'];
const LABEL = { gepland: 'Gepland', actief: 'Werken bezig', hinder: 'Hinder', afgesloten: 'Afgesloten', afgerond: 'Klaar' };
const ICOON = { gepland: '🗓️', actief: '🚧', hinder: '⚠️', afgesloten: '⛔', afgerond: '✅' };
const KLEUR = { gepland: '#6b7280', actief: '#2563eb', hinder: '#d97706', afgesloten: '#dc2626', afgerond: '#16a34a' };
const h = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const kortDatum = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('nl-BE', { day: 'numeric', month: 'short' });
const VEILIG_KLEUR = (k, d = '#1d4f91') => (/^#[0-9a-f]{6}$/i.test(k) ? k : d);

module.exports = function registreer(k) {
  const { db, save, route, send, readJson, httpError, email, auth, mailer, gemeenteOr404, needGemeente, baseUrl, clientIp, huidig, audit } = k;
  const aanmeldLimiter = auth.createLimiter(5, 3600e3);
  const logFout = (e) => console.error('Nieuwsbrief verzenden mislukt:', e.message);

  const afmeldCode = (id) => crypto.createHmac('sha256', db.geheim).update('afmeld|' + id).digest('base64url').slice(0, 32);
  const codeOk = (id, code) => { const a = Buffer.from(afmeldCode(id)), b = Buffer.from(String(code)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const volgt = (sub, projectId) => sub.werven === 'alle' || (Array.isArray(sub.werven) && sub.werven.includes(projectId));

  // ---------- inhoud ----------
  function htmlMail({ g, titel, intro = [], items = [], komend = [], afmeld, base }) {
    const kleur = VEILIG_KLEUR(g.kleur), accent = VEILIG_KLEUR(g.accent, '#f5b400');
    const kaart = (it) => `<tr><td style="padding:0 0 12px"><table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e1e6ec;border-left:6px solid ${KLEUR[it.status]};border-radius:6px;background:#fff"><tr><td style="padding:12px 14px">
      <span style="background:${KLEUR[it.status]};color:#fff;border-radius:99px;padding:2px 9px;font-size:12px;font-weight:bold">${ICOON[it.status]} ${h(LABEL[it.status])}</span>
      <div style="font-size:16px;font-weight:bold;margin:6px 0 2px">${h(it.naam)}</div>
      ${it.bericht ? `<div style="font-size:14px;line-height:1.45">${h(it.bericht)}</div>` : ''}
      ${it.omleiding ? `<div style="font-size:14px;margin-top:4px">↪ <strong>Omleiding:</strong> ${h(it.omleiding)}</div>` : ''}
      ${it.vertragingMin ? `<div style="font-size:14px;margin-top:4px">⏱ Reken op ± ${h(it.vertragingMin)} min extra</div>` : ''}
      <div style="font-size:13px;margin-top:8px"><a href="${h(it.url)}" style="color:${kleur}">Bekijk details en jouw route →</a></div>
      </td></tr></table></td></tr>`;
    return `<!doctype html><html lang="nl"><body style="margin:0;background:#f1f4f8;font-family:Arial,Helvetica,sans-serif;color:#14202b">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%">
<tr><td style="background:${kleur};border-bottom:4px solid ${accent};padding:18px 20px;border-radius:6px 6px 0 0;color:#fff">
${g.logoUrl ? `<img src="${h(g.logoUrl)}" alt="" height="32" style="vertical-align:middle;background:#fff;border-radius:4px;padding:2px 5px;margin-right:8px">` : ''}
<span style="font-size:13px;opacity:.9">Wegenwerken ${h(g.naam)}</span><div style="font-size:21px;font-weight:bold;margin-top:6px">${h(titel)}</div></td></tr>
<tr><td style="padding:16px 0">
${intro.map((p) => `<p style="font-size:15px;line-height:1.5;margin:0 0 12px">${h(p).replace(/\n/g, '<br>')}</p>`).join('')}
<table width="100%" cellpadding="0" cellspacing="0">${items.map(kaart).join('')}</table>
${komend.length ? `<p style="font-weight:bold;margin:16px 0 6px">📅 Binnenkort</p><ul style="margin:0;padding-left:20px;font-size:14px;line-height:1.6">${komend.map((c) => `<li>${h(kortDatum(c.start))}: ${h(c.titel)} <span style="color:#5d6b79">(${h(c.naam)})</span></li>`).join('')}</ul>` : ''}
</td></tr>
<tr><td style="font-size:12px;color:#5d6b79;border-top:1px solid #e1e6ec;padding:12px 0">Je ontvangt deze mail omdat je je inschreef op de nieuwsbrief over wegenwerken van ${h(g.naam)}.
<a href="${h(afmeld)}" style="color:#5d6b79">Afmelden</a> · <a href="${h(base + '/g/' + g.slug)}" style="color:#5d6b79">Open de app</a></td></tr>
</table></td></tr></table></body></html>`;
  }

  function tekstMail({ g, titel, intro = [], items = [], komend = [], afmeld }) {
    return [titel, '', ...intro.flatMap((p) => [p, '']),
      ...items.flatMap((it) => [`${ICOON[it.status]} ${LABEL[it.status].toUpperCase()} – ${it.naam}`, it.bericht, it.omleiding && `↪ Omleiding: ${it.omleiding}`,
        it.vertragingMin && `⏱ Reken op ± ${it.vertragingMin} min extra`, it.url, '']),
      ...(komend.length ? ['Binnenkort:', ...komend.map((c) => `- ${kortDatum(c.start)}: ${c.titel} (${c.naam})`), ''] : []),
      `Afmelden: ${afmeld}`].filter((x) => x !== '' ? Boolean(x) : true).join('\n');
  }

  function pdfVan({ g, titel, intro = [], items = [], komend = [] }) {
    const blokken = [];
    if (intro.length) blokken.push({ kop: titel, regels: intro.map((tekst) => ({ tekst })) });
    for (const it of items) {
      blokken.push({ kop: it.naam, badge: { tekst: LABEL[it.status].toUpperCase(), kleur: hexNaarRgb(KLEUR[it.status]) },
        regels: [it.bericht && { tekst: it.bericht }, it.omleiding && { tekst: `Omleiding: ${it.omleiding}`, stijl: 'vet' },
          it.vertragingMin && { tekst: `Reken op ± ${it.vertragingMin} min extra` }, { tekst: it.url, stijl: 'klein' }].filter(Boolean) });
    }
    if (komend.length) blokken.push({ kop: 'Binnenkort', regels: komend.map((c) => ({ tekst: `${kortDatum(c.start)}: ${c.titel} (${c.naam})` })) });
    return maakPdf({ titel: `Wegenwerken ${g.naam}`, ondertitel: `${titel} · ${new Date().toLocaleDateString('nl-BE')}`, kleur: VEILIG_KLEUR(g.kleur), blokken, voet: g.naam });
  }

  const itemVan = (g, p, base) => { const x = huidig(p); return { id: p.id, naam: p.naam, status: x.status, bericht: x.bericht || p.beschrijving, omleiding: x.omleiding, vertragingMin: x.vertragingMin, url: `${base}/g/${g.slug}?werf=${p.id}` }; };

  // Komende fase-starten (14 dagen) van gevolgde werven.
  function komendeFases(g, sub, nu) {
    const van = new Date(nu).toISOString().slice(0, 10), tot = new Date(nu + 14 * 864e5).toISOString().slice(0, 10);
    return db.projects.filter((p) => p.gemeenteId === g.id && p.updates.at(-1)?.status !== 'afgerond' && (!sub || volgt(sub, p.id)))
      .flatMap((p) => (p.fases || []).filter((f) => f.start >= van && f.start <= tot).map((f) => ({ naam: p.naam, titel: f.titel, start: f.start })))
      .sort((a, b) => a.start.localeCompare(b.start)).slice(0, 8);
  }

  async function verstuur(g, sub, inhoud, onderwerp, base) {
    const afmeld = `${base}/g/${g.slug}?afmelden=${sub.id}.${afmeldCode(sub.id)}`;
    const data = { ...inhoud, g, afmeld, base };
    const mail = { to: sub.email, subject: onderwerp, text: tekstMail(data),
      headers: { 'List-Unsubscribe': `<${base}/api/g/${g.slug}/nieuwsbrief/afmelden/${sub.id}/${afmeldCode(sub.id)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
    if (sub.formaat === 'pdf') mail.attachments = [{ filename: `wegenwerken-${new Date().toISOString().slice(0, 10)}.pdf`, contentType: 'application/pdf', content: pdfVan(data) }];
    else mail.html = htmlMail(data);
    await mailer.send(mail);
  }

  // ---------- inschrijven ----------
  route('POST', '/api/g/:slug/nieuwsbrief', async (rq) => {
    const g = gemeenteOr404(rq.params.slug);
    const b = await readJson(rq.req);
    const ok = () => send(rq.res, 200, { ok: true }); // zelfde antwoord ongeacht of het adres al bestond
    if (b.website) return ok(); // honeypot
    const mail = email(b.email);
    if (b.toestemming !== true) throw httpError(400, 'Geef toestemming om de nieuwsbrief te ontvangen');
    let werven = 'alle';
    if (b.werven && b.werven !== 'alle') {
      if (!Array.isArray(b.werven) || b.werven.length > 30) throw httpError(400, 'Maximaal 30 werven');
      const geldig = new Set(db.projects.filter((p) => p.gemeenteId === g.id).map((p) => p.id));
      if (!b.werven.every((x) => geldig.has(x))) throw httpError(400, 'Onbekende werf');
      werven = [...new Set(b.werven)];
    }
    const frequentie = b.frequentie || 'direct', formaat = b.formaat || 'html';
    if (!FREQ.includes(frequentie)) throw httpError(400, 'Ongeldige frequentie');
    if (!FORMAAT.includes(formaat)) throw httpError(400, 'Ongeldig formaat');
    const kIp = 'ip|' + clientIp(rq.req), kMail = 'm|' + mail;
    if (aanmeldLimiter.blocked(kIp) || aanmeldLimiter.blocked(kMail)) return ok();
    aanmeldLimiter.fail(kIp); aanmeldLimiter.fail(kMail);

    let sub = db.abonnees.find((s) => s.gemeenteId === g.id && s.email === mail);
    if (!sub) {
      sub = { id: rid('n'), gemeenteId: g.id, email: mail, werven: 'alle', frequentie: 'direct', formaat: 'html', bevestigd: false, aangemaakt: new Date().toISOString(), laatstVerzonden: null };
      db.abonnees.push(sub);
    }
    const t = newInvite();
    // Wijzigingen (ook van bestaande abonnees) gelden pas na bevestiging via de mail: niemand kan andermans voorkeuren aanpassen.
    Object.assign(sub, { wacht: { werven, frequentie, formaat, toestemmingOp: new Date().toISOString() }, bevestigHash: t.hash, bevestigExpires: Date.now() + 48 * 3600e3 });
    save();
    const base = baseUrl(rq.req);
    mailer.send({ to: mail, subject: `Bevestig je inschrijving – Wegenwerken ${g.naam}`,
      text: `Dag,\n\nJe wil de nieuwsbrief over wegenwerken van ${g.naam} ontvangen (${frequentie === 'direct' ? 'bij elke update' : frequentie === 'dagelijks' ? 'dagelijks overzicht' : 'wekelijks overzicht'}, ${formaat === 'pdf' ? 'als PDF' : 'als e-mail'}).\nBevestig via deze link (48 uur geldig):\n${base}/g/${g.slug}?bevestig=${t.token}\n\nJij was dit niet? Negeer deze mail; er wordt dan niets ingesteld.\n` }).catch(logFout);
    ok();
  });

  route('POST', '/api/g/:slug/nieuwsbrief/bevestig/:token', (rq) => {
    const g = gemeenteOr404(rq.params.slug);
    const hs = auth.sha(rq.params.token);
    const sub = db.abonnees.find((s) => s.gemeenteId === g.id && s.bevestigHash === hs && s.bevestigExpires > Date.now() && s.wacht);
    if (!sub) throw httpError(404, 'Link ongeldig of verlopen');
    const nu = new Date().toISOString();
    Object.assign(sub, sub.wacht, { bevestigd: true, bevestigdOp: sub.bevestigdOp || nu, laatstVerzonden: sub.laatstVerzonden || nu, wacht: null, bevestigHash: null, bevestigExpires: null });
    save();
    send(rq.res, 200, { ok: true, frequentie: sub.frequentie, formaat: sub.formaat });
  });

  // ---------- afmelden ----------
  const afmelden = (g, id, code) => {
    const sub = db.abonnees.find((s) => s.gemeenteId === g.id && s.id === id);
    if (!sub || !codeOk(id, code)) throw httpError(404, 'Afmeldlink ongeldig');
    db.abonnees = db.abonnees.filter((s) => s !== sub); save();
  };
  route('POST', '/api/g/:slug/nieuwsbrief/afmelden', async (rq) => {
    const b = await readJson(rq.req);
    afmelden(gemeenteOr404(rq.params.slug), String(b.id || ''), b.code);
    send(rq.res, 200, { ok: true });
  });
  route('POST', '/api/g/:slug/nieuwsbrief/afmelden/:id/:code', (rq) => { // RFC 8058 "one-click" vanuit de mailclient
    afmelden(gemeenteOr404(rq.params.slug), rq.params.id, rq.params.code);
    send(rq.res, 200, { ok: true });
  });

  // ---------- verzenden: direct bij elke update ----------
  k.onUpdate(async (g, p, update) => {
    const base = k.publicBase || '';
    const ontvangers = db.abonnees.filter((s) => s.gemeenteId === g.id && s.bevestigd && s.frequentie === 'direct' && volgt(s, p.id)).slice(0, 2000);
    const x = huidig(p);
    for (const sub of ontvangers) {
      try { await verstuur(g, sub, { titel: `${ICOON[x.status]} ${p.naam}`, items: [itemVan(g, p, base)] }, `${ICOON[x.status]} ${LABEL[x.status]}: ${p.naam}`, base); } catch (e) { logFout(e); }
    }
  });

  // ---------- verzenden: overzichten ----------
  async function digestRun(nu = Date.now(), base = k.publicBase || '') {
    let verzonden = 0;
    for (const g of db.gemeenten) {
      for (const sub of db.abonnees.filter((s) => s.gemeenteId === g.id && s.bevestigd && s.frequentie !== 'direct')) {
        const interval = sub.frequentie === 'dagelijks' ? 20 * 3600e3 : 6.5 * 864e5;
        const sinds = Date.parse(sub.laatstVerzonden || sub.bevestigdOp);
        if (nu - sinds < interval) continue;
        const gewijzigd = db.projects.filter((p) => p.gemeenteId === g.id && volgt(sub, p.id) && p.updates.some((u) => Date.parse(u.tijdstip) > sinds));
        if (!gewijzigd.length) continue;
        try {
          await verstuur(g, sub, { titel: `Overzicht ${sub.frequentie === 'dagelijks' ? 'van vandaag' : 'van de week'}`, items: gewijzigd.map((p) => itemVan(g, p, base)), komend: komendeFases(g, sub, nu) },
            `Wegenwerken ${g.naam}: ${sub.frequentie === 'dagelijks' ? 'dagoverzicht' : 'weekoverzicht'}`, base);
          sub.laatstVerzonden = new Date(nu).toISOString(); verzonden++;
        } catch (e) { logFout(e); }
      }
    }
    if (verzonden) save();
    return verzonden;
  }
  const timer = setInterval(() => digestRun().catch(logFout), 3600e3);
  timer.unref();
  k.expose.digestRun = digestRun;
  k.expose.stopNieuwsbrief = () => clearInterval(timer);

  // ---------- beheer ----------
  const mijn = (u) => db.abonnees.filter((s) => s.gemeenteId === u.gemeenteId);
  route('GET', '/api/admin/nieuwsbrief', (rq) => {
    const u = needGemeente(rq);
    const lijst = mijn(u), ok = lijst.filter((s) => s.bevestigd);
    const tel = (sleutel, waarden) => Object.fromEntries(waarden.map((w) => [w, ok.filter((s) => s[sleutel] === w).length]));
    send(rq.res, 200, { bevestigd: ok.length, wachtend: lijst.length - ok.length, frequentie: tel('frequentie', FREQ), formaat: tel('formaat', FORMAAT) });
  });
  route('POST', '/api/admin/nieuwsbrief', async (rq) => {
    const u = needGemeente(rq);
    const g = gemeenteOr404(db.gemeenten.find((x) => x.id === u.gemeenteId).slug);
    const b = await readJson(rq.req);
    const onderwerp = String(b.onderwerp || '').trim(), tekst = String(b.tekst || '').trim();
    if (!onderwerp || onderwerp.length > 150) throw httpError(400, 'Onderwerp is verplicht (max 150 tekens)');
    if (!tekst || tekst.length > 5000) throw httpError(400, 'Tekst is verplicht (max 5000 tekens)');
    const base = baseUrl(rq.req);
    const items = b.metWerven ? db.projects.filter((p) => p.gemeenteId === g.id && huidig(p).status !== 'afgerond' && huidig(p).status !== 'gepland').map((p) => itemVan(g, p, base)) : [];
    const inhoud = { titel: onderwerp, intro: tekst.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean), items, komend: b.metWerven ? komendeFases(g, null, Date.now()) : [] };
    const ontvangers = b.test === true
      ? [{ id: 'test', email: u.email, formaat: b.formaat === 'pdf' ? 'pdf' : 'html' }]
      : mijn(u).filter((s) => s.bevestigd).slice(0, 10000);
    let verzonden = 0;
    for (const sub of ontvangers) {
      try { await verstuur(g, sub, inhoud, onderwerp, base); verzonden++; } catch (e) { logFout(e); }
    }
    audit(u, b.test === true ? 'nieuwsbrief.test' : 'nieuwsbrief.verzonden', { onderwerp, verzonden });
    send(rq.res, 200, { verzonden, test: b.test === true });
  });
  route('POST', '/api/admin/nieuwsbrief/verwijder', async (rq) => { // verzoek tot uitwissing (AVG)
    const u = needGemeente(rq);
    const b = await readJson(rq.req);
    const mail = email(b.email);
    const voor = db.abonnees.length;
    db.abonnees = db.abonnees.filter((s) => !(s.gemeenteId === u.gemeenteId && s.email === mail));
    save(); audit(u, 'nieuwsbrief.abonnee_verwijderd', {});
    send(rq.res, 200, { verwijderd: voor - db.abonnees.length });
  });
};
