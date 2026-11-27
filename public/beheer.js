/* Beheer: gemeente (hoofdeigenaar) en aannemers. Rechten worden server-side afgedwongen;
 * deze UI toont enkel wat de rol toelaat. */
const $ = (s) => document.querySelector(s);
let me = null;       // { user, gemeente }
let projects = [];
let users = [];
let tab = 'werven';
let berichten = [], openBericht = null, berichtFilter = 'open', es = null;
let openId = null;   // geopende werf (detail), 'nieuw' voor aanmaken
let map, layer, draw = [];

const isGemeente = () => me.user.rol === 'gemeente';

function toast(msg) {
  const d = document.createElement('div');
  d.className = 'toast'; d.textContent = msg;
  $('#toasts').append(d);
  setTimeout(() => d.remove(), 6000);
}
const fail = (e) => toast(e.message || 'Er ging iets mis');
const show = (id, on) => $(id).classList.toggle('hidden', !on);

// ---------- aanmelden / uitnodiging ----------
async function start() {
  const invite = new URLSearchParams(location.search).get('uitnodiging');
  const reset = new URLSearchParams(location.search).get('reset');
  if (invite) return startInvite(invite);
  if (reset) return startReset(reset);
  if (new URLSearchParams(location.search).get('sso') === 'fout') { toast('Aanmelden met SSO is niet gelukt. Controleer of je werkaccount toegang heeft, of vraag het na bij je ICT-dienst.'); history.replaceState(null, '', '/beheer'); }
  try { me = await api('/auth/me'); enter(); } catch { showLogin(); ssoKnop(); }
}

// SSO-knop tonen als de gemeente (via ?g=slug of de laatst gebruikte) eenmalige aanmelding heeft ingesteld.
async function ssoKnop() {
  let slug = new URLSearchParams(location.search).get('g');
  try { slug = slug || localStorage.getItem('wi.beheer.slug'); } catch { /* ignore */ }
  if (!slug) return;
  try {
    const g = await api('/g/' + encodeURIComponent(slug));
    if (g.ssoActief) { $('#sso-knop').href = `/api/auth/sso/${encodeURIComponent(slug)}/start`; $('#sso-knop').textContent = `🔐 Aanmelden met SSO – ${g.naam}`; show('#sso-rij', true); }
  } catch { /* geen SSO */ }
}
function showLogin() { show('#v-login', true); show('#v-vergeten', false); show('#v-reset', false); show('#v-invite', false); show('#v-app', false); show('#logout', false); $('#wie').textContent = ''; }


async function startReset(token) {
  try {
    const r = await api('/auth/reset/' + encodeURIComponent(token));
    $('#r-tekst').textContent = `Kies een nieuw wachtwoord voor ${r.email}. Je wordt daarna overal afgemeld.`;
    show('#v-reset', true);
    $('#reset-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('/auth/reset/' + encodeURIComponent(token), { method: 'POST', body: { password: $('#r-pw').value } });
        history.replaceState(null, '', '/beheer');
        show('#v-reset', false); showLogin(); toast('Wachtwoord gewijzigd ✔ Meld je nu aan.');
      } catch (err) { fail(err); }
    };
  } catch { toast('Deze link is ongeldig of verlopen. Vraag een nieuwe aan.'); show('#v-reset', false); show('#v-vergeten', true); }
}
$('#naar-vergeten').onclick = (e) => { e.preventDefault(); show('#v-login', false); show('#v-vergeten', true); $('#v-mail').value = $('#l-mail').value; };
$('#terug-login').onclick = (e) => { e.preventDefault(); show('#v-vergeten', false); $('#v-klaar').classList.add('hidden'); show('#v-login', true); };
$('#vergeten-form').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/auth/vergeten', { method: 'POST', body: { email: $('#v-mail').value } }); } catch { /* zelfde uitleg: geen informatie lekken */ }
  $('#v-klaar').classList.remove('hidden');
};

async function startInvite(token) {
  try {
    const inv = await api('/auth/invite/' + encodeURIComponent(token));
    $('#i-naam').textContent = inv.naam;
    $('#i-tekst').textContent = `${inv.gemeente} nodigt je uit als ${inv.rol === 'gemeente' ? 'medewerker van de gemeente' : 'aannemer'} (${inv.email}).`;
    show('#v-invite', true);
    $('#invite-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        me = await api('/auth/invite/' + encodeURIComponent(token), { method: 'POST', body: { password: $('#i-pw').value } });
        history.replaceState(null, '', '/beheer');
        show('#v-invite', false); enter();
      } catch (err) { fail(err); }
    };
  } catch { toast('Deze uitnodiging is ongeldig of verlopen. Vraag een nieuwe aan.'); showLogin(); }
}

async function enter() {
  try { localStorage.setItem('wi.beheer.slug', me.gemeente.slug); } catch { /* ignore */ }
  show('#v-login', false); show('#v-app', true); show('#logout', true);
  pasThemaToe(me.gemeente);
  $('#titel').textContent = `🦺 ${me.gemeente.naam}`;
  $('#wie').innerHTML = `${esc(me.user.naam)}<span class="rol">${me.user.rol === 'gemeente' ? (me.user.eigenaar ? 'Gemeente · eigenaar' : 'Gemeente') : 'Aannemer' + (me.user.bedrijf ? ' · ' + esc(me.user.bedrijf) : '')}</span>`;
  await laadAlles();
  renderTabs();
  renderTab();
  if (!es) { // live: nieuwe vragen verschijnen meteen
    es = new EventSource(`/api/g/${me.gemeente.slug}/events`);
    es.addEventListener('bericht', async () => {
      berichten = await api('/admin/berichten').catch(() => berichten);
      renderTabs(); if (tab === 'berichten' && !openBericht) renderBerichten();
      else if (tab === 'berichten' && openBericht) { const k = $('#b-reactie')?.value; renderBerichten(); if (k && $('#b-reactie')) $('#b-reactie').value = k; }
    });
  }
}

function renderTabs() {
  const n = berichten.filter((b) => b.status === 'open').length;
  const tabs = [['werven', '🚧 Werven'], ['berichten', `💬 Berichten${n ? ` <span class="statuschip nieuw">${n}</span>` : ''}`]];
  if (isGemeente()) tabs.push(['nieuwsbrief', '📰 Nieuwsbrief'], ['team', '👥 Team & toegang'], ['site', '🌐 Website & instellingen']);
  $('#tabs-top').innerHTML = tabs.map(([k, l]) => `<button role="tab" data-tabgo="${k}" aria-selected="${k === tab}">${l}</button>`).join('');
}

async function laadAlles() {
  [projects, berichten] = await Promise.all([api('/admin/projects'), api('/admin/berichten')]);
  users = isGemeente() ? await api('/admin/users') : [];
}
function renderTab() {
  for (const t of ['werven', 'berichten', 'nieuwsbrief', 'team', 'site']) show('#p-' + t, t === tab);
  document.querySelectorAll('#tabs-top button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tabgo === tab)));
  if (tab === 'werven') renderWerven();
  if (tab === 'berichten') renderBerichten();
  if (tab === 'nieuwsbrief') renderNieuwsbrief();
  if (tab === 'team') renderTeam();
  if (tab === 'site') renderSite();
}

// ---------- werven ----------
const aannemers = () => users.filter((u) => u.rol === 'aannemer' && u.actief);
const naamVan = (id) => { const u = users.find((x) => x.id === id); return u ? `${u.naam}${u.bedrijf ? ' (' + u.bedrijf + ')' : ''}` : 'onbekend'; };

function renderWerven() {
  const el = $('#p-werven');
  if (openId === 'nieuw') return renderEdit(null);
  const p = projects.find((x) => x.id === openId);
  if (p) return renderDetail(p);
  openId = null;
  el.innerHTML = `${isGemeente() ? '<p><button class="primary" data-act="nieuw">➕ Nieuwe werf</button></p>' : ''}
    ${projects.length ? projects.map((p) => `
      <div class="card"><div class="werf" style="--c:${STATUS[p.huidig.status].kleur};grid-template-columns:46px 1fr auto;border:0;padding:0">
        <div class="ic">${STATUS[p.huidig.status].icoon}</div>
        <div><strong>${esc(p.naam)}</strong><div>${statusBadge(p.huidig.status)} <span class="muted">${p.huidig.tijdstip ? tijdGeleden(p.huidig.tijdstip) : 'nog geen update'}</span></div>
          ${isGemeente() ? `<div class="muted">Toegang: ${p.toegang.length ? p.toegang.map(naamVan).map(esc).join(', ') : 'enkel gemeente'}</div>` : ''}</div>
        <button class="primary" data-open="${esc(p.id)}">Open</button></div></div>`).join('')
      : `<div class="card"><p>${isGemeente() ? 'Nog geen werven. Maak je eerste werf aan.' : 'De gemeente heeft je nog geen werven toegewezen.'}</p></div>`}`;
}

function renderDetail(p) {
  const el = $('#p-werven');
  el.innerHTML = `<p><button class="ghost" data-act="terug">← Alle werven</button></p>
    <div class="card"><h2>${STATUS[p.huidig.status].icoon} ${esc(p.naam)}</h2>
      <div class="muted">${esc(p.straat)} ${p.start ? '· ' + esc(p.start) : ''}${p.einde ? ' → ' + esc(p.einde) : ''}</div>
      <h3 style="margin-top:16px">Status vandaag doorgeven</h3>
      <form id="u-form">
        <label>Snel invullen</label>
        <div class="kleurstaal">${SJABLONEN.map((t) => `<button type="button" data-sjabloon="${t.id}">${esc(t.label)}</button>`).join('')}${p.updates.length ? '<button type="button" data-sjabloon="herhaal">↺ Herhaal vorige update</button>' : ''}</div>
        <label for="u-status">Status</label>
        <select id="u-status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${(p.huidig.status === 'gepland' ? 'actief' : p.huidig.status) === k ? ' selected' : ''}>${v.icoon} ${esc(v.label)}</option>`).join('')}</select>
        <label for="u-bericht">Wat is de situatie? (zichtbaar voor inwoners)</label>
        <textarea id="u-bericht" maxlength="600" required placeholder="Bv. Rijbaan volledig afgesloten tot 17u wegens asfalteren."></textarea>
        <label for="u-omleiding">Omleiding (optioneel)</label>
        <input id="u-omleiding" maxlength="400" placeholder="Bv. Via Leuvensesteenweg">
        <div class="row">
          <div><label for="u-vertraging">Extra reistijd (min)</label><input id="u-vertraging" type="number" min="0" max="240" value="${p.huidig.vertragingMin || 0}"></div>
          <div><label for="u-einde">Verwacht einde</label><input id="u-einde" type="date" value="${esc(p.huidig.verwachtEinde || p.einde || '')}"></div>
        </div>
        <p><button class="primary big" type="submit">📣 Publiceer update</button></p>
        <p class="muted">Inwoners met een adres of route in de buurt krijgen meteen een melding.</p>
      </form></div>
    <div class="card"><h3>📅 Planning (fases)</h3>
      <p class="muted">Verdeel de werf in fases met een verwachte impact. Inwoners zien dit in de agenda en de tijdlijn, en kunnen de planning in hun eigen agenda zetten.</p>
      <div id="fase-editor"></div>
      <p><button class="ghost" data-fase="nieuw" type="button">➕ Fase toevoegen</button> <button class="primary" data-fase="opslaan" type="button">Planning opslaan</button></p>
      <div id="fase-preview"></div></div>
    <div class="card"><h3>📣 Delen op Facebook</h3>
      <p class="muted">Facebook laat apps niet meer automatisch in groepen posten. Kopieer onderstaand bericht en plaats het in de pagina van de gemeente of in een “Ge zijt van…”-groep. Vraag de groepsbeheerder het bericht vast te pinnen. De link toont een voorbeeldkaart met de actuele status.</p>
      <textarea id="fb-tekst" class="code" style="min-height:150px">${esc(facebookTekst(p))}</textarea>
      <p><button class="primary" data-fb="kopieer" type="button">📋 Kopieer bericht</button>
      <a class="ghost btn-link" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(location.origin + '/w/' + me.gemeente.slug + '/' + p.id)}">Open Facebook-delen</a></p>
      <p class="muted">Het bericht wordt opgebouwd uit de laatste update; publiceer eerst je update en kopieer dan.</p></div>
    ${isGemeente() ? `<div class="card"><h3>Toegang voor aannemers</h3>
      <div class="checks">${aannemers().length ? aannemers().map((u) => `<label><input type="checkbox" data-toegang="${esc(u.id)}"${p.toegang.includes(u.id) ? ' checked' : ''}> ${esc(u.naam)} ${u.bedrijf ? '· ' + esc(u.bedrijf) : ''}</label>`).join('') : '<p class="muted">Nog geen aannemers. Nodig er een uit via “Team & toegang”.</p>'}</div>
      <p><button class="ghost" data-act="toegang-opslaan">Toegang opslaan</button>
      <button class="ghost" data-act="bewerk">✏️ Werf bewerken</button>
      <button class="ghost danger" data-act="verwijder">🗑 Verwijderen</button></p></div>` : ''}
    <div class="card"><h3>Historiek</h3><ul class="hist">${p.updates.length ? p.updates.map((u) => `<li>${statusBadge(u.status)}
      <span class="muted">${new Date(u.tijdstip).toLocaleString('nl-BE')} · ${esc(u.auteur)}</span>
      <div>${esc(u.bericht)}</div>${u.omleiding ? `<div class="omleiding">${esc(u.omleiding)}</div>` : ''}
      ${u.vertragingMin ? `<div class="muted">+${u.vertragingMin} min</div>` : ''}</li>`).join('') : '<li class="muted">Nog geen updates.</li>'}</ul></div>`;
  fasen = (p.fases || []).map((f) => ({ ...f })); tekenFases(p);
  $('#u-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const upd = await api(`/admin/projects/${encodeURIComponent(p.id)}/updates`, { method: 'POST', body: {
        status: $('#u-status').value, bericht: $('#u-bericht').value, omleiding: $('#u-omleiding').value,
        vertragingMin: Number($('#u-vertraging').value || 0), verwachtEinde: $('#u-einde').value } });
      projects = projects.map((x) => (x.id === upd.id ? upd : x));
      toast('Update gepubliceerd ✔'); renderWerven();
    } catch (err) { fail(err); }
  };
}

function renderEdit(p) {
  const el = $('#p-werven');
  draw = p ? p.geometrie.map((x) => [...x]) : [];
  el.innerHTML = `<p><button class="ghost" data-act="terug">← Annuleren</button></p>
    <div class="card"><h2>${p ? 'Werf bewerken' : 'Nieuwe werf'}</h2>
      <div class="hint">Tik op de kaart om het getroffen wegdeel te tekenen (minstens 2 punten).</div>
      <div id="map-edit" class="map small"></div>
      <button class="ghost" data-act="undo" type="button">↩ Laatste punt weg</button>
      <form id="e-form">
        <label for="e-naam">Naam van de werf</label><input id="e-naam" maxlength="120" required value="${esc(p?.naam)}">
        <label for="e-straat">Straat</label><input id="e-straat" maxlength="120" value="${esc(p?.straat)}">
        <label for="e-besch">Beschrijving</label><textarea id="e-besch" maxlength="1000">${esc(p?.beschrijving)}</textarea>
        <div class="row">
          <div><label for="e-start">Start</label><input id="e-start" type="date" value="${esc(p?.start)}"></div>
          <div><label for="e-einde">Einde (gepland)</label><input id="e-einde" type="date" value="${esc(p?.einde)}"></div>
        </div>
        <p><button class="primary big" type="submit">${p ? 'Opslaan' : 'Werf aanmaken'}</button></p>
      </form></div>`;
  if (typeof L !== 'undefined') {
    map = baseMap('map-edit', me.gemeente); layer = L.layerGroup().addTo(map);
    map.on('click', (e) => { draw.push([+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)]); tekenEdit(); });
    tekenEdit();
    if (draw.length) map.fitBounds(L.latLngBounds(draw).pad(0.4));
  }
  $('#e-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = { naam: $('#e-naam').value, straat: $('#e-straat').value, beschrijving: $('#e-besch').value,
      start: $('#e-start').value, einde: $('#e-einde').value, geometrie: draw };
    try {
      const res = await api(p ? `/admin/projects/${encodeURIComponent(p.id)}` : '/admin/projects', { method: p ? 'PATCH' : 'POST', body });
      toast(p ? 'Werf opgeslagen ✔' : 'Werf aangemaakt ✔');
      await laadAlles(); openId = res.id; renderWerven();
    } catch (err) { fail(err); }
  };
}
function tekenEdit() {
  layer.clearLayers();
  draw.forEach((pt) => L.circleMarker(pt, { radius: 5 }).addTo(layer));
  if (draw.length > 1) L.polyline(draw, { color: '#dc2626', weight: 7 }).addTo(layer);
}



// ---------- planning-editor & Facebook ----------
let fasen = [];
function facebookTekst(p) {
  const h = p.huidig, s = STATUS[h.status];
  const nu = faseNu(p), volgende = faseVolgende(p);
  const kern = [
    `${s.icoon} ${s.label.toUpperCase()} – ${p.naam}`,
    h.bericht || p.beschrijving,
    h.omleiding && `↪ Omleiding: ${h.omleiding}`,
    h.vertragingMin > 0 && `⏱ Reken op ± ${h.vertragingMin} min extra.`,
    nu && `📅 Nu: ${nu.titel} (tot ${kortDatum(nu.einde)})${volgende ? ` · Daarna: ${volgende.titel} (vanaf ${kortDatum(volgende.start)})` : ''}`,
  ].filter(Boolean);
  return [...kern, '', `👉 Actuele status en meldingen op jouw route: ${location.origin}/w/${me.gemeente.slug}/${p.id}`].join('\n');
}

function tekenFases(p) {
  $('#fase-editor').innerHTML = fasen.length ? fasen.map((f, i) => `<div class="fase">
    <label for="fa-t${i}">Titel</label><input id="fa-t${i}" data-fi="${i}" data-veld="titel" maxlength="80" value="${esc(f.titel)}" placeholder="Bv. Rioleringswerken">
    <div class="row"><div><label for="fa-s${i}">Start</label><input id="fa-s${i}" type="date" data-fi="${i}" data-veld="start" value="${esc(f.start)}"></div>
      <div><label for="fa-e${i}">Einde</label><input id="fa-e${i}" type="date" data-fi="${i}" data-veld="einde" value="${esc(f.einde)}"></div>
      <div><label for="fa-h${i}">Impact</label><select id="fa-h${i}" data-fi="${i}" data-veld="hinder">${Object.entries(HINDER).map(([k, v]) => `<option value="${k}"${f.hinder === k ? ' selected' : ''}>${v.icoon} ${esc(v.label)}</option>`).join('')}</select></div></div>
    <label for="fa-o${i}">Toelichting (optioneel)</label><input id="fa-o${i}" data-fi="${i}" data-veld="omschrijving" maxlength="300" value="${esc(f.omschrijving)}">
    <div><button class="ghost danger" data-fase="weg" data-i="${i}" type="button">Fase verwijderen</button></div></div>`).join('')
    : '<p class="muted">Nog geen fases. Zonder planning gebruiken we enkel de start- en einddatum van de werf.</p>';
  tekenFasePreview(p);
}
function tekenFasePreview(p) {
  const geldig = fasen.filter((f) => f.start && f.einde && f.start <= f.einde);
  $('#fase-preview').innerHTML = geldig.length ? tijdlijnHtml([{ ...p, fases: geldig }]) : '';
}

document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-fi]');
  if (!el) return;
  fasen[Number(el.dataset.fi)][el.dataset.veld] = el.value;
  const p = projects.find((x) => x.id === openId);
  if (p) tekenFasePreview(p);
});

// ---------- berichten ----------
function renderBerichten() {
  const el = $('#p-berichten');
  const b = berichten.find((x) => x.id === openBericht);
  if (!b) { openBericht = null; return renderBerichtLijst(el); }
  const eerste = b.berichten[0]?.tekst || '';
  const laatsteAntwoord = [...b.berichten].reverse().find((m) => m.van === 'medewerker')?.tekst || '';
  const c = CATEGORIE[b.categorie];
  el.innerHTML = `<p><button class="ghost" data-bact="terug">← Alle berichten</button></p>
    <div class="card"><div class="plek"><span class="ic">${c.icoon}</span>
      <div><strong>${esc(c.label)}${b.projectNaam ? ' · ' + esc(b.projectNaam) : ' · algemeen'}</strong>
        <div class="muted">${esc(b.naam || 'Anonieme inwoner')} · ${tijdGeleden(b.aangemaakt)}</div></div>
      <span class="statuschip ${b.status === 'open' ? 'nieuw' : ''}">${esc(BERICHT_STATUS[b.status])}</span></div>
      ${isGemeente() && b.email ? `<p class="muted">📧 ${esc(b.email)}</p>` : ''}
      <div class="thread">${b.berichten.map((m) => `<div class="bubble ${m.van === 'medewerker' ? 'mij' : ''}">
        <div class="wie">${esc(m.auteur)}${m.door ? ' (' + esc(m.door) + ')' : ''} · ${new Date(m.tijdstip).toLocaleString('nl-BE')}</div><p>${esc(m.tekst)}</p></div>`).join('')}</div>
      <form id="b-form"><label for="b-reactie">Antwoord (de inwoner ziet dit in de app)</label>
        <textarea id="b-reactie" maxlength="1500" required></textarea>
        <p><button class="primary" type="submit">📨 Verstuur antwoord</button>
        <button class="ghost" type="button" data-bact="${b.status === 'gesloten' ? 'heropen' : 'sluit'}">${b.status === 'gesloten' ? '↺ Heropenen' : '✔ Afhandelen & sluiten'}</button></p></form></div>
    ${isGemeente() ? `<div class="card"><h3>📚 Veelgestelde vragen</h3>
      ${b.publiek ? `<div class="hint">Gepubliceerd bij ${esc(b.projectNaam || 'algemene vragen')}.</div>` : '<p class="muted">Publiceer een geanonimiseerde versie zodat andere inwoners dit ook zien. Haal persoonsgegevens uit de tekst.</p>'}
      <form id="faq-form">
        <label for="f-vraag">Vraag (publiek)</label><textarea id="f-vraag" maxlength="500" required>${esc(b.publiek ? b.faqVraag : eerste.slice(0, 500))}</textarea>
        <label for="f-antwoord">Antwoord (publiek)</label><textarea id="f-antwoord" maxlength="1500" required>${esc(b.publiek ? b.faqAntwoord : laatsteAntwoord)}</textarea>
        <label for="f-werf">Hoort bij</label>
        <select id="f-werf"><option value="">Algemeen</option>${projects.map((p) => `<option value="${esc(p.id)}"${p.id === b.projectId ? ' selected' : ''}>${esc(p.naam)}</option>`).join('')}</select>
        <p><button class="primary" type="submit">${b.publiek ? 'FAQ bijwerken' : 'Publiceer als FAQ'}</button>
        ${b.publiek ? '<button class="ghost" type="button" data-bact="faq-weg">Niet meer publiceren</button>' : ''}</p>
      </form>
      <p><button class="ghost danger" data-bact="verwijder">🗑 Gesprek definitief verwijderen</button></p></div>` : ''}`;
  $('#b-form').onsubmit = async (e) => {
    e.preventDefault();
    try { await bewerkBericht(await api(`/admin/berichten/${encodeURIComponent(b.id)}/reacties`, { method: 'POST', body: { tekst: $('#b-reactie').value } })); toast('Antwoord verstuurd ✔'); }
    catch (err) { fail(err); }
  };
  if (isGemeente()) $('#faq-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await bewerkBericht(await api(`/admin/berichten/${encodeURIComponent(b.id)}`, { method: 'PATCH', body: {
        publiek: true, faqVraag: $('#f-vraag').value, faqAntwoord: $('#f-antwoord').value, projectId: $('#f-werf').value || null } }));
      toast('FAQ gepubliceerd ✔');
    } catch (err) { fail(err); }
  };
}

async function bewerkBericht(nieuw) {
  berichten = berichten.map((x) => (x.id === nieuw.id ? nieuw : x)).sort((a, c) => c.bijgewerkt.localeCompare(a.bijgewerkt));
  renderTabs(); renderBerichten();
}

function renderBerichtLijst(el) {
  const lijst = berichten.filter((b) => berichtFilter === 'alle' || (berichtFilter === 'open' ? b.status !== 'gesloten' : b.status === 'gesloten'));
  const chip = (k, l) => `<button class="ghost" data-bfilter="${k}" aria-pressed="${berichtFilter === k}" style="${berichtFilter === k ? 'background:var(--brand);color:#fff' : ''}">${l}</button>`;
  el.innerHTML = `<p style="display:flex;gap:8px;flex-wrap:wrap">${chip('open', 'Lopend')}${chip('gesloten', 'Gesloten')}${chip('alle', 'Alle')}</p>
    ${lijst.length ? lijst.map((b) => { const c = CATEGORIE[b.categorie]; return `<div class="card"><div class="plek">
      <span class="ic">${c.icoon}</span>
      <div><strong>${esc(b.berichten[0]?.tekst.slice(0, 90) || '')}${(b.berichten[0]?.tekst.length || 0) > 90 ? '…' : ''}</strong>
        <div class="muted">${esc(b.projectNaam || 'Algemeen')} · ${esc(b.naam || 'anoniem')} · ${tijdGeleden(b.bijgewerkt)}</div></div>
      <div><span class="statuschip ${b.status === 'open' ? 'nieuw' : ''}">${esc(BERICHT_STATUS[b.status])}</span><br><button class="primary" style="margin-top:6px" data-bopen="${esc(b.id)}">Open</button></div></div></div>`; }).join('')
      : '<div class="card"><p class="muted">Geen berichten in deze weergave.</p></div>'}`;
}

// ---------- nieuwsbrief ----------
async function renderNieuwsbrief() {
  const el = $('#p-nieuwsbrief');
  let st = { bevestigd: 0, wachtend: 0, frequentie: {}, formaat: {} };
  try { st = await api('/admin/nieuwsbrief'); } catch (e) { fail(e); }
  el.innerHTML = `<div class="card"><h2>📰 Abonnees</h2>
      <p><strong>${st.bevestigd}</strong> bevestigde abonnees <span class="muted">(${st.wachtend} wachten op bevestiging)</span></p>
      <p class="muted">Direct: ${st.frequentie.direct || 0} · Dagelijks: ${st.frequentie.dagelijks || 0} · Wekelijks: ${st.frequentie.wekelijks || 0} · E-mail: ${st.formaat.html || 0} · PDF: ${st.formaat.pdf || 0}</p>
      <p class="muted">Inwoners schrijven zich in via de app of de widget (met bevestiging via e-mail) en krijgen automatisch een bericht bij elke update die ze volgen. Elke mail bevat een afmeldlink.</p></div>
    <form class="card" id="nb-stuur"><h2>✍️ Nieuwsbrief opstellen</h2>
      <p class="muted">Een extra bericht naar alle bevestigde abonnees, in hun eigen formaat (e-mail of PDF).</p>
      <label for="nb-onderwerp">Onderwerp</label><input id="nb-onderwerp" maxlength="150" required>
      <label for="nb-tekst">Tekst (laat een lege regel tussen alinea's)</label><textarea id="nb-tekst" maxlength="5000" style="min-height:160px" required></textarea>
      <label class="check"><input type="checkbox" id="nb-werven" checked> Voeg de actuele werven en de planning van de komende weken toe</label>
      <div class="row" style="margin-top:12px"><button class="ghost" type="button" data-nb="test">📧 Stuur test naar mezelf</button>
        <button class="primary" type="button" data-nb="stuur">📨 Verstuur naar ${st.bevestigd} abonnees</button></div></form>
    <div class="card"><h3>🗑 Abonnee verwijderen (recht op uitwissing)</h3>
      <div class="row"><input id="nb-del-mail" type="email" placeholder="e-mailadres" aria-label="E-mailadres"><button class="ghost danger" style="flex:0 0 auto" data-nb="verwijder">Verwijder</button></div></div>`;
}
async function nbActie(actie) {
  if (actie === 'verwijder') {
    const r = await api('/admin/nieuwsbrief/verwijder', { method: 'POST', body: { email: $('#nb-del-mail').value } });
    toast(r.verwijderd ? 'Abonnee verwijderd ✔' : 'Dit adres stond niet in de lijst.'); return renderNieuwsbrief();
  }
  const test = actie === 'test';
  if (!test && !confirm('Deze nieuwsbrief nu naar alle bevestigde abonnees versturen? Dit kan niet ongedaan gemaakt worden.')) return;
  const r = await api('/admin/nieuwsbrief', { method: 'POST', body: { onderwerp: $('#nb-onderwerp').value, tekst: $('#nb-tekst').value, metWerven: $('#nb-werven').checked, test } });
  toast(test ? 'Testmail verstuurd naar jezelf ✔' : `Verstuurd naar ${r.verzonden} abonnees ✔`);
}

// ---------- team ----------
let laatsteLink = '';
function renderTeam() {
  $('#p-team').innerHTML = `
    <div class="card"><h2>Iemand uitnodigen</h2>
      <p class="muted">De uitgenodigde krijgt een persoonlijke link om zelf een wachtwoord te kiezen. Daarna geef je per werf toegang.</p>
      <form id="t-form">
        <div class="row"><div><label for="t-naam">Naam</label><input id="t-naam" maxlength="80" required></div>
          <div><label for="t-bedrijf">Bedrijf</label><input id="t-bedrijf" maxlength="80"></div></div>
        <label for="t-mail">E-mail</label><input id="t-mail" type="email" required>
        <label for="t-rol">Rol</label><select id="t-rol"><option value="aannemer">Aannemer (enkel toegewezen werven)</option><option value="gemeente">Gemeente-medewerker (volledig beheer)</option></select>
        <p><button class="primary" type="submit">Uitnodiging maken</button></p>
      </form>
      ${laatsteLink ? `<div class="hint">Stuur deze link (7 dagen geldig, eenmalig):<br><input id="t-link" readonly value="${esc(laatsteLink)}"><p><button class="ghost" data-act="kopieer-link">📋 Kopieer</button></p></div>` : ''}
    </div>
    <div class="card"><h2>Team</h2>${users.map((u) => `
      <div class="plek" style="padding:8px 0;border-top:1px solid var(--line)"><span class="ic">${u.rol === 'gemeente' ? '🏛️' : '👷'}</span>
        <div><strong>${esc(u.naam)}</strong><span class="rol">${u.eigenaar ? 'eigenaar' : u.rol}</span>${u.uitgenodigd ? '<span class="rol">uitnodiging open</span>' : ''}${!u.actief ? '<span class="rol">gedeactiveerd</span>' : ''}
          <div class="muted">${esc(u.email)}${u.bedrijf ? ' · ' + esc(u.bedrijf) : ''}</div></div>
        ${u.eigenaar || u.id === me.user.id ? '' : `<div>
          ${u.uitgenodigd ? `<button class="ghost" data-reinvite="${esc(u.id)}">Nieuwe link</button>` : ''}
          <button class="ghost ${u.actief ? 'danger' : ''}" data-toggle="${esc(u.id)}" data-actief="${u.actief}">${u.actief ? 'Toegang intrekken' : 'Heractiveren'}</button></div>`}
      </div>`).join('')}</div>
    <div class="card"><h2>🧾 Activiteitenlogboek</h2>
      <p class="muted">Wie deed wat en wanneer (aanmeldingen, updates, wijzigingen). <a href="/api/admin/audit?formaat=csv">Download als CSV</a></p><div id="logboek"><p class="muted">Laden…</p></div></div>`;
  laadLogboek();
  $('#t-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/admin/users', { method: 'POST', body: { naam: $('#t-naam').value, bedrijf: $('#t-bedrijf').value, email: $('#t-mail').value, rol: $('#t-rol').value } });
      laatsteLink = r.uitnodigingsLink; users = await api('/admin/users'); renderTeam();
      toast(r.mailVerstuurd ? 'Uitnodiging gemaild ✔ (de link staat ook hieronder)' : 'Uitnodiging gemaakt ✔ Stuur de link zelf door (er is geen mailserver ingesteld).');
    } catch (err) { fail(err); }
  };
}

async function laadLogboek() {
  const el = document.getElementById('logboek');
  if (!el) return;
  try {
    const log = await api('/admin/audit');
    el.innerHTML = log.length ? log.slice(0, 40).map((a) => `<div class="plek" style="padding:6px 0;border-top:1px solid var(--line)"><div><strong>${esc(a.actie)}</strong>
      <div class="muted">${new Date(a.tijd).toLocaleString('nl-BE')} · ${esc(a.naam)}${a.details && Object.keys(a.details).length ? ' · ' + esc(JSON.stringify(a.details)) : ''}</div></div></div>`).join('') : '<p class="muted">Nog geen activiteit.</p>';
  } catch { /* geen toegang */ }
}


// ---------- snelle updates ----------
const SJABLONEN = [
  { id: 'vrij', label: '✅ Geen hinder', status: 'actief', bericht: 'Geen hinder vandaag. De werken verlopen volgens planning.', omleiding: '', vertraging: 0 },
  { id: 'strook', label: '⚠️ Eén rijstrook vrij', status: 'hinder', bericht: 'Eén rijstrook beschikbaar, verkeerslichten actief. Reken op wat vertraging.', omleiding: '', vertraging: 8 },
  { id: 'dicht', label: '⛔ Afgesloten', status: 'afgesloten', bericht: 'Straat volledig afgesloten tot 17u. Plaatselijk verkeer enkel te voet.', omleiding: 'Volg de omleidingsborden.', vertraging: 15 },
  { id: 'klaar', label: '🏁 Vandaag afgerond', status: 'actief', bericht: 'Werken voor vandaag afgerond. De rijbaan is weer vrij.', omleiding: '', vertraging: 0 },
];
function sjabloonToepassen(id) {
  const p = projects.find((x) => x.id === openId);
  const t = id === 'herhaal'
    ? (p?.updates[0] && { status: p.updates[0].status, bericht: p.updates[0].bericht, omleiding: p.updates[0].omleiding, vertraging: p.updates[0].vertragingMin })
    : SJABLONEN.find((x) => x.id === id);
  if (!t) return;
  $('#u-status').value = t.status; $('#u-bericht').value = t.bericht; $('#u-omleiding').value = t.omleiding || ''; $('#u-vertraging').value = t.vertraging || 0;
  $('#u-bericht').focus();
}

// ---------- SSO-instellingen (enkel eigenaar) ----------
async function laadSso() {
  const el = document.getElementById('sso-kaart');
  if (!el) return;
  let c;
  try { c = await api('/admin/gemeente/sso'); } catch { return; }
  el.innerHTML = `<div class="card"><h2>🔐 Eenmalige aanmelding (SSO)</h2>
    <p class="muted">Laat medewerkers aanmelden met hun werkaccount (Microsoft Entra ID / Azure AD, ADFS, Keycloak, …). Meervoudige verificatie, wachtwoordbeleid en het intrekken van toegang blijven bij de ICT-dienst van de gemeente. Aannemers blijven aanmelden met hun uitnodiging.</p>
    <div class="hint">Registreer bij je identiteitsprovider een “web”-applicatie met deze <strong>redirect-URI</strong>:<br><code>${esc(c.redirectUri)}</code><br>Toegang via <code>${esc(location.origin)}/beheer?g=${esc(me.gemeente.slug)}</code></div>
    <form id="sso-form">
      <label for="sso-issuer">Issuer-URL (OpenID Connect)</label><input id="sso-issuer" value="${esc(c.issuer)}" placeholder="https://login.microsoftonline.com/<tenant-id>/v2.0">
      <label for="sso-client">Client-ID (application ID)</label><input id="sso-client" value="${esc(c.clientId)}" maxlength="200">
      <label for="sso-secret">Naam van de omgevingsvariabele met het client-secret</label><input id="sso-secret" value="${esc(c.secretEnv)}" placeholder="OIDC_GRIMBERGEN_SECRET" maxlength="60">
      <p class="muted">Het secret zelf plaatst je ICT-dienst op de server in die variabele. Het wordt nooit in de database of in dit scherm bewaard. ${c.secretEnv ? (c.secretAanwezig ? '✅ Variabele gevonden.' : '⚠️ Variabele niet gevonden op de server.') : ''}</p>
      <label for="sso-domeinen">Toegestane e-maildomeinen (één per regel)</label><textarea id="sso-domeinen" placeholder="gemeente.be">${esc(c.domeinen.join('\n'))}</textarea>
      <label class="check"><input type="checkbox" id="sso-auto"${c.autoAanmaken ? ' checked' : ''}> Medewerkers met een toegestaan domein automatisch een account geven (rol: gemeente, nooit eigenaar)</label>
      <label class="check"><input type="checkbox" id="sso-verplicht"${c.verplicht ? ' checked' : ''}> SSO verplichten voor deze domeinen (wachtwoord-aanmelden uitschakelen; de eigenaar behoudt een noodtoegang)</label>
      <p><button class="primary" type="button" data-act="sso-opslaan">Opslaan en verbinding testen</button></p>
      <div id="sso-resultaat"></div>
    </form></div>`;
}
async function ssoOpslaan() {
  const body = { issuer: $('#sso-issuer').value.trim(), clientId: $('#sso-client').value, secretEnv: $('#sso-secret').value.trim(),
    domeinen: $('#sso-domeinen').value.split('\n').map((x) => x.trim()).filter(Boolean), autoAanmaken: $('#sso-auto').checked, verplicht: $('#sso-verplicht').checked };
  const r = await api('/admin/gemeente/sso', { method: 'PUT', body });
  $('#sso-resultaat').innerHTML = r.issuer === '' ? '<div class="hint">SSO uitgeschakeld.</div>'
    : r.verbinding === 'ok' ? '<div class="hint">✅ Verbinding met de identiteitsprovider werkt.</div>' : `<div class="fout">Opgeslagen, maar de verbinding mislukt: ${esc(r.verbinding)}</div>`;
  toast('SSO-instellingen opgeslagen ✔');
}

// ---------- embed-code met onderdelen ----------
const ONDERDELEN = [['status', 'Status'], ['kaart', 'Kaart'], ['lijst', 'Lijst met werven'], ['planning', 'Planning'], ['adres', 'Adrescontrole'], ['nieuwsbrief', 'Nieuwsbrief-inschrijving'], ['link', 'Link naar de app']];
const embedCode = (slug, gekozen) => `<script src="${location.origin}/embed.js" data-gemeente="${slug}"${gekozen.length && gekozen.length < ONDERDELEN.length ? ` data-onderdelen="${gekozen.join(',')}"` : ''} async></script>`;

// ---------- website & instellingen ----------
function renderSite() {
  const g = me.gemeente;
  const embed = embedCode(g.slug, ONDERDELEN.map(([k]) => k));
  $('#p-site').innerHTML = `
    <div class="card"><h2>🌐 Op de website van de gemeente</h2>
      <p>Kopieer deze code in een HTML-blok op de gemeentelijke website. Bezoekers zien meteen de actuele werven, de planning, een kaart en een adrescontrole, in de huisstijl hieronder.</p>
      <label>Welke onderdelen tonen?</label>
      <div class="checks">${ONDERDELEN.map(([k, l]) => `<label><input type="checkbox" data-onderdeel="${k}" checked> ${esc(l)}</label>`).join('')}</div>
      <textarea class="code" id="s-code" readonly>${esc(embed)}</textarea>
      <p><button class="ghost" data-act="kopieer-code">📋 Kopieer code</button></p>
      <p class="muted">Link naar de app voor inwoners: <a href="/g/${esc(g.slug)}" target="_blank" rel="noopener">${esc(location.origin)}/g/${esc(g.slug)}</a><br>
      Agenda om te abonneren: <a href="/api/g/${esc(g.slug)}/agenda.ics">${esc(location.origin)}/api/g/${esc(g.slug)}/agenda.ics</a></p>
    </div>
    <div id="sso-kaart"></div>
    <div class="card"><h2>🎨 Huisstijl</h2>
      <div class="hint">De presets zijn <strong>voorlopig</strong>. Voor de officiële huisstijl van de gemeente (kleurcodes, lettertype, logo) vraag je de huisstijlgids aan de communicatiedienst en vul je de waarden hieronder in.</div>
      <label>Start vanaf een voorbeeld</label>
      <div class="kleurstaal">${Object.entries(THEMA_PRESETS).map(([k, t]) => `<button type="button" data-preset="${k}"><i style="background:${t.kleur}"></i><i style="background:${t.accent}"></i> ${esc(t.naam)}</button>`).join('')}</div>
      <form id="s-form">
        <label for="s-naam">Naam van de gemeente</label><input id="s-naam" maxlength="80" value="${esc(g.naam)}">
        <div class="row">
          <div><label for="s-kleur">Hoofdkleur</label><input id="s-kleur" type="color" value="${esc(g.kleur)}" style="height:48px"></div>
          <div><label for="s-accent">Accentkleur</label><input id="s-accent" type="color" value="${esc(g.accent)}" style="height:48px"></div>
        </div>
        <div class="row">
          <div><label for="s-letter">Lettertype</label><select id="s-letter">${[['systeem', 'Systeemlettertype (neutraal)'], ['serif', 'Serif (klassiek)'], ['afgerond', 'Afgerond (vriendelijk)']].map(([k, l]) => `<option value="${k}"${g.lettertype === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
          <div><label for="s-radius">Hoeken</label><select id="s-radius"><option value="rond"${g.radius === 'rond' ? ' selected' : ''}>Afgerond</option><option value="strak"${g.radius === 'strak' ? ' selected' : ''}>Strak</option></select></div>
        </div>
        <label for="s-logo">Logo (https-link naar een afbeelding, optioneel)</label>
        <input id="s-logo" type="url" maxlength="300" placeholder="https://www.jouwgemeente.be/logo.svg" value="${esc(g.logoUrl)}">
        <p class="muted">Gebruik enkel een logo waarvoor de gemeente zelf de rechten beheert. Je logo wordt van jullie eigen website geladen.</p>
        <label for="s-sites">Toegestane websites voor de widget (één per regel, https://…)</label>
        <textarea id="s-sites" placeholder="https://www.jouwgemeente.be">${esc(g.websites.join('\n'))}</textarea>
        <p class="muted">Enkel deze websites mogen de widget insluiten. Laat leeg om overal toe te staan (niet aanbevolen).</p>
        <p><button class="primary" type="submit">Opslaan</button></p>
      </form></div>
    <div class="card"><h2>Voorbeeld</h2><iframe class="preview" id="s-voorbeeld" src="/embed/${esc(g.slug)}" title="Voorbeeld van de widget"></iframe></div>`;

  document.querySelectorAll('[data-onderdeel]').forEach((c) => c.addEventListener('change', () => {
    const gekozen = [...document.querySelectorAll('[data-onderdeel]:checked')].map((x) => x.dataset.onderdeel);
    $('#s-code').value = embedCode(g.slug, gekozen);
    $('#s-voorbeeld').src = `/embed/${g.slug}` + (gekozen.length && gekozen.length < ONDERDELEN.length ? `?onderdelen=${gekozen.join(',')}` : '');
  }));
  if (me.user.eigenaar) laadSso();
  const vul = (t) => { $('#s-kleur').value = t.kleur; $('#s-accent').value = t.accent; $('#s-letter').value = t.lettertype; $('#s-radius').value = t.radius; };
  document.querySelectorAll('[data-preset]').forEach((b) => { b.onclick = () => { vul(THEMA_PRESETS[b.dataset.preset]); voorbeeld(); }; });
  // direct meekijken in de beheerpagina zelf; opslaan maakt het definitief
  const voorbeeld = () => pasThemaToe({ ...me.gemeente, kleur: $('#s-kleur').value, accent: $('#s-accent').value, lettertype: $('#s-letter').value, radius: $('#s-radius').value, logoUrl: $('#s-logo').value.trim() || '' });
  ['#s-kleur', '#s-accent', '#s-letter', '#s-radius'].forEach((id) => $(id).addEventListener('input', voorbeeld));

  $('#s-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      me.gemeente = await api('/admin/gemeente', { method: 'PATCH', body: {
        naam: $('#s-naam').value, kleur: $('#s-kleur').value, accent: $('#s-accent').value, lettertype: $('#s-letter').value,
        radius: $('#s-radius').value, logoUrl: $('#s-logo').value.trim(),
        websites: $('#s-sites').value.split('\n').map((x) => x.trim()).filter(Boolean) } });
      pasThemaToe(me.gemeente);
      $('#titel').textContent = `🦺 ${me.gemeente.naam}`;
      toast('Instellingen opgeslagen ✔'); renderSite();
    } catch (err) { pasThemaToe(me.gemeente); fail(err); }
  };
}

// ---------- events ----------
async function kopieer(tekst) {
  try { await navigator.clipboard.writeText(tekst); toast('Gekopieerd ✔'); } catch { toast('Kopiëren mislukt, selecteer de tekst handmatig'); }
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-nb],[data-sjabloon],[data-fase],[data-fb],[data-tabgo],[data-open],[data-act],[data-reinvite],[data-toggle],[data-bopen],[data-bact],[data-bfilter]');
  if (!t) return;
  try {
    if (t.dataset.nb) await nbActie(t.dataset.nb);
    else if (t.dataset.sjabloon) sjabloonToepassen(t.dataset.sjabloon);
    else if (t.dataset.fase) {
      const p = projects.find((x) => x.id === openId);
      if (t.dataset.fase === 'nieuw') { const laatste = fasen.at(-1); fasen.push({ titel: '', start: laatste ? laatste.einde : '', einde: laatste ? laatste.einde : '', hinder: 'geen', omschrijving: '' }); tekenFases(p); }
      else if (t.dataset.fase === 'weg') { fasen.splice(Number(t.dataset.i), 1); tekenFases(p); }
      else if (t.dataset.fase === 'opslaan') {
        const upd = await api(`/admin/projects/${encodeURIComponent(openId)}/fases`, { method: 'PUT', body: { fases: fasen } });
        projects = projects.map((x) => (x.id === upd.id ? upd : x)); fasen = upd.fases.map((f) => ({ ...f })); tekenFases(upd); toast('Planning opgeslagen ✔');
      }
    } else if (t.dataset.fb) { kopieer($('#fb-tekst').value); }
    else if (t.dataset.tabgo) { tab = t.dataset.tabgo; openId = null; openBericht = null; renderTabs(); renderTab(); }
    else if (t.dataset.open) { openId = t.dataset.open; renderWerven(); }
    else if (t.dataset.bopen) { openBericht = t.dataset.bopen; renderBerichten(); }
    else if (t.dataset.bfilter) { berichtFilter = t.dataset.bfilter; renderBerichten(); }
    else if (t.dataset.bact) {
      const id = openBericht, pad = `/admin/berichten/${encodeURIComponent(id)}`;
      switch (t.dataset.bact) {
        case 'terug': openBericht = null; renderBerichten(); break;
        case 'sluit': await bewerkBericht(await api(pad, { method: 'PATCH', body: { status: 'gesloten' } })); toast('Gesloten ✔'); break;
        case 'heropen': await bewerkBericht(await api(pad, { method: 'PATCH', body: { status: 'open' } })); break;
        case 'faq-weg': await bewerkBericht(await api(pad, { method: 'PATCH', body: { publiek: false } })); toast('Niet meer gepubliceerd'); break;
        case 'verwijder':
          if (confirm('Dit gesprek en alle persoonsgegevens definitief verwijderen?')) {
            await api(pad, { method: 'DELETE' }); berichten = berichten.filter((x) => x.id !== id); openBericht = null; renderTabs(); renderBerichten(); toast('Verwijderd');
          } break;
      }
    }
    else if (t.dataset.reinvite) {
      const r = await api(`/admin/users/${encodeURIComponent(t.dataset.reinvite)}/uitnodiging`, { method: 'POST', body: {} });
      laatsteLink = r.uitnodigingsLink; renderTeam(); toast(r.mailVerstuurd ? 'Nieuwe uitnodiging gemaild ✔' : 'Nieuwe link gemaakt');
    } else if (t.dataset.toggle) {
      await api(`/admin/users/${encodeURIComponent(t.dataset.toggle)}`, { method: 'PATCH', body: { actief: t.dataset.actief !== 'true' } });
      users = await api('/admin/users'); renderTeam();
    } else switch (t.dataset.act) {
      case 'nieuw': openId = 'nieuw'; renderWerven(); break;
      case 'terug': openId = null; renderWerven(); break;
      case 'undo': draw.pop(); tekenEdit(); break;
      case 'bewerk': renderEdit(projects.find((p) => p.id === openId)); break;
      case 'verwijder':
        if (confirm('Deze werf en de volledige historiek definitief verwijderen?')) {
          await api(`/admin/projects/${encodeURIComponent(openId)}`, { method: 'DELETE' });
          await laadAlles(); openId = null; renderWerven(); toast('Werf verwijderd');
        } break;
      case 'toegang-opslaan': {
        const ids = [...document.querySelectorAll('[data-toegang]:checked')].map((c) => c.dataset.toegang);
        const upd = await api(`/admin/projects/${encodeURIComponent(openId)}`, { method: 'PATCH', body: { toegang: ids } });
        projects = projects.map((x) => (x.id === upd.id ? upd : x)); toast('Toegang opgeslagen ✔'); renderWerven(); break;
      }
      case 'kopieer-link': kopieer($('#t-link').value); break;
      case 'sso-opslaan': await ssoOpslaan(); break;
      case 'kopieer-code': kopieer($('#s-code').value); break;
    }
  } catch (err) { fail(err); }
});

$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  try { me = await api('/auth/login', { method: 'POST', body: { email: $('#l-mail').value, password: $('#l-pw').value } }); $('#l-pw').value = ''; enter(); }
  catch (err) { fail(err); }
};
$('#logout').onclick = async () => { await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {}); me = null; openId = null; openBericht = null; berichten = []; es?.close(); es = null; showLogin(); };

start();
