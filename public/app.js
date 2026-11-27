/* Inwoners-app. Adressen en routes staan enkel in localStorage op het toestel. */
const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* privémodus */ } },
};

let cfg, projects = [], slug, algemeneFaq = [];
let tickets = [];        // [{id, token, gezien, data}] enkel op dit toestel
const bewaarTickets = () => store.set('wi.v2.msgs.' + slug, tickets.map(({ id, token, gezien }) => ({ id, token, gezien })));
let data = { plekken: [], routes: [] };
let seen = {};
let mapV, mapK, layerV, layerK, pending = null;
const heeftKaart = typeof L !== 'undefined';

const vandaagActief = (r) => r.dagen === 'alle' || ![0, 6].includes(new Date().getDay());
const plekById = (id) => data.plekken.find((p) => p.id === id);
const bewaar = () => store.set('wi.v2.' + slug, data);

// ---------- berekeningen ----------
function geraakt(route) {
  return projects.filter(isActueel).filter((p) => nabijRoute(route.punten, p))
    .sort((a, b) => STATUS[b.huidig.status].ernst - STATUS[a.huidig.status].ernst);
}
const inBuurt = (plek) => projects.filter(isActueel).filter((p) => nabijAdres(plek, p));

function vroeger(tijd, min) {
  const [h, m] = tijd.split(':').map(Number);
  const t = (((h * 60 + m - min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
function routeInfo(r) {
  const lijst = geraakt(r);
  const extra = lijst.reduce((s, p) => s + (p.huidig.vertragingMin || 0), 0);
  const ernst = lijst.length ? Math.max(...lijst.map((p) => STATUS[p.huidig.status].ernst)) : -1;
  return { lijst, extra, ernst };
}
const ernstKleur = (e) => (e >= 3 ? '#dc2626' : e >= 2 ? '#d97706' : e >= 0 ? '#2563eb' : '#16a34a');

// ---------- Vandaag ----------
function werfHtml(p) {
  const h = p.huidig, s = STATUS[h.status];
  return `<div class="werf" style="--c:${s.kleur}">
    <div class="ic">${s.icoon}</div>
    <div>
      <div>${statusBadge(h.status)} <strong>${esc(p.naam)}</strong></div>
      <p>${esc(h.bericht || p.beschrijving)}</p>
      ${h.omleiding ? `<p class="omleiding">${esc(h.omleiding)}</p>` : ''}
      <p class="muted">${h.tijdstip ? 'Update ' + tijdGeleden(h.tijdstip) : 'Start ' + esc(p.start || 'binnenkort')}${p.einde ? ' · tot ± ' + esc(p.einde) : ''}</p>
      ${faseSamenvatting(p)}
      <p><button class="ghost" data-vraag="${esc(p.id)}">💬 Vraag hierover</button> <button class="ghost" data-deel="${esc(p.id)}">↗ Delen</button></p>
    </div></div>`;
}

function renderVandaag() {
  const actieveRoutes = data.routes.filter(vandaagActief);
  const infos = actieveRoutes.map((r) => ({ r, ...routeInfo(r) }));
  const thuis = data.plekken[0];
  const buurt = thuis ? inBuurt(thuis) : [];
  const ernst = Math.max(-1, ...infos.map((i) => i.ernst), ...buurt.map((p) => STATUS[p.huidig.status].ernst));
  const extra = Math.max(0, ...infos.map((i) => i.extra));

  let hero;
  if (!data.plekken.length) {
    hero = `<div class="hero leeg"><div class="big-ic">👋</div><div><h2>Welkom bij ${esc(cfg.naam)}</h2>
      <p>Geef je adres in en je ziet meteen of er werken in jouw buurt of op je route zijn.</p></div></div>
      <button class="primary big" data-tab-go="plekken" style="margin-bottom:14px">📍 Adres invoeren</button>`;
  } else if (ernst >= 3) {
    hero = heroHtml('bad', '⛔', 'Route afgesloten', `Plan een omleiding${extra ? ` – reken op ± ${extra} min extra` : ''}.`);
  } else if (ernst >= 2) {
    hero = heroHtml('warn', '⚠️', 'Hinder op jouw route', extra ? `Reken op ± ${extra} min extra.` : 'Let op bij het vertrek.');
  } else if (ernst >= 0) {
    hero = heroHtml('ok', '🚧', 'Werken in de buurt', 'Geen extra reistijd gemeld.');
  } else {
    hero = heroHtml('ok', '✅', 'Alles vrij', 'Geen hinder gemeld op je routes of in je buurt.');
  }
  $('#hero').innerHTML = hero;

  $('#routekaarten').innerHTML = data.routes.map((r) => {
    const actief = vandaagActief(r);
    const { lijst, extra: ex, ernst: e } = routeInfo(r);
    const van = plekById(r.vanId), naar = plekById(r.naarId);
    let advies = '✅ Vrije doorgang';
    if (!actief) advies = '😴 Geen reisdag vandaag';
    else if (ex > 0) advies = `⏱ +${ex} min · vertrek om ${vroeger(r.tijd, ex)}`;
    else if (lijst.length) advies = 'ℹ️ Werken, maar geen extra tijd';
    return `<article class="route-card" style="--c:${actief ? ernstKleur(e) : '#9ca3af'}">
      <div class="van-naar">${esc(van?.label || '')} → ${esc(naar?.label || '')}</div>
      <div class="tijd">${esc(r.tijd)}</div>
      <div class="advies">${advies}</div>
      ${actief && lijst.length ? `<div class="chips">${lijst.map((p) => statusBadge(p.huidig.status)).join('')}</div>` : ''}
    </article>`;
  }).join('');
  $('#routekaarten').classList.toggle('hidden', !data.routes.length);

  const routeWerven = new Map();
  for (const i of infos) for (const p of i.lijst) routeWerven.set(p.id, p);
  for (const p of buurt) routeWerven.set(p.id, p);
  const lijst = [...routeWerven.values()].sort((a, b) => STATUS[b.huidig.status].ernst - STATUS[a.huidig.status].ernst);
  $('#buurt').innerHTML = !data.plekken.length ? '' : `<div class="card"><h3>Op jouw route en in jouw buurt</h3>${
    lijst.length ? lijst.map(werfHtml).join('') : '<p class="muted">Niets te melden. Goede reis! 👋</p>'}</div>`;

  tekenKaart(layerV, mapV);
}
const heroHtml = (klasse, icoon, titel, tekst) =>
  `<div class="hero ${klasse}"><div class="big-ic">${icoon}</div><div><h2>${titel}</h2><p>${tekst}</p></div></div>`;

function tekenKaart(layer, map) {
  if (!heeftKaart) return;
  layer.clearLayers();
  tekenWerven(layer, projects);
  for (const r of data.routes) L.polyline(r.punten, { color: '#0b5cad', weight: 4, dashArray: '2 8', lineCap: 'round' }).addTo(layer);
  for (const pl of data.plekken) L.marker([pl.lat, pl.lng], { icon: pinIcon(pl.icoon, '#0b5cad', true) }).bindTooltip(pl.label).addTo(layer);
}

// ---------- Mijn plekken ----------
function renderPlekken() {
  $('#plekken-lijst').innerHTML = data.plekken.map((p) => `
    <div class="card"><div class="plek"><span class="ic">${p.icoon}</span>
      <div><strong>${esc(p.label)}</strong><div class="muted">${esc(p.tekst)}${p.exact ? '' : ' · huisnummer niet gevonden, straat gebruikt'}</div></div>
      <button class="ghost danger" data-del-plek="${esc(p.id)}">Verwijder</button></div></div>`).join('');

  const opties = data.plekken.map((p) => `<option value="${esc(p.id)}">${p.icoon} ${esc(p.label)}</option>`).join('');
  $('#r-van').innerHTML = opties; $('#r-naar').innerHTML = opties;
  if (data.plekken.length > 1) $('#r-naar').selectedIndex = 1;
  const kan = data.plekken.length >= 2;
  $('#route-form').classList.toggle('hidden', !kan);
  $('#route-hint').classList.toggle('hidden', kan);

  $('#routes-lijst').innerHTML = data.routes.map((r) => `
    <div class="card"><div class="plek"><span class="ic">🧭</span>
      <div><strong>${esc(plekById(r.vanId)?.label || '?')} → ${esc(plekById(r.naarId)?.label || '?')}</strong>
        <div class="muted">${esc(r.tijd)} · ${r.dagen === 'alle' ? 'elke dag' : 'werkdagen'}${r.benaderd ? ' · rechte lijn (routedienst niet bereikbaar)' : ''}</div></div>
      <button class="ghost danger" data-del-route="${esc(r.id)}">Verwijder</button></div></div>`).join('');
}

function toonFout(id, msg) {
  const el = $(id);
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
}

async function adresZoeken(e) {
  e.preventDefault();
  toonFout('#a-fout', '');
  $('#a-resultaat').classList.add('hidden');
  const postcode = $('#a-pc').value, straat = $('#a-straat').value, nr = $('#a-nr').value;
  if (!controleerPostcode(postcode, cfg.land)) return toonFout('#a-fout', cfg.land === 'nl' ? 'Postcode: bv. 1011AB' : 'Postcode: 4 cijfers, bv. 2800');
  if (!straat.trim()) return toonFout('#a-fout', 'Vul je straatnaam in.');
  const knop = $('#a-zoek');
  knop.disabled = true; knop.textContent = 'Zoeken…';
  try {
    const r = await zoekAdres({ postcode, straat, nr, land: cfg.land });
    if (!r) return toonFout('#a-fout', 'We vonden dit adres niet. Controleer postcode en straatnaam.');
    pending = r;
    $('#a-resultaat').innerHTML = `<div class="hint">📍 Gevonden: <strong>${esc(r.tekst)}</strong>${r.exact ? '' : '<br>Dit huisnummer kennen we niet, we gebruiken de straat.'}</div>
      <button class="primary big" id="a-bewaar" type="button">✔ Klopt, bewaar dit adres</button>`;
    $('#a-resultaat').classList.remove('hidden');
    if (heeftKaart) { mapK.setView([r.lat, r.lng], 16); }
  } catch (err) {
    toonFout('#a-fout', err.message);
  } finally {
    knop.disabled = false; knop.textContent = '🔎 Adres zoeken';
  }
}

function adresBewaren() {
  const [icoon, ...rest] = $('#a-label').value.split(' ');
  data.plekken.push({ id: 'a' + Date.now().toString(36), icoon, label: rest.join(' '), ...pending });
  pending = null; bewaar();
  $('#a-resultaat').classList.add('hidden');
  for (const f of ['#a-pc', '#a-straat', '#a-nr']) $(f).value = '';
  if (data.plekken.length === 1) $('#a-label').selectedIndex = 1; // volgende suggestie: werk
  toast('Adres opgeslagen ✔');
  renderAll();
}

async function haalRoute(van, naar) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${van.lng},${van.lat};${naar.lng},${naar.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url);
    const j = await res.json();
    if (j.code === 'Ok') return { punten: j.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]), benaderd: false };
  } catch { /* val terug op rechte lijn */ }
  return { punten: [[van.lat, van.lng], [naar.lat, naar.lng]], benaderd: true };
}

async function routeBewaren(e) {
  e.preventDefault();
  toonFout('#r-fout', '');
  const vanId = $('#r-van').value, naarId = $('#r-naar').value;
  if (vanId === naarId) return toonFout('#r-fout', 'Kies twee verschillende adressen.');
  const knop = $('#r-save'); knop.disabled = true; knop.textContent = 'Route berekenen…';
  const { punten, benaderd } = await haalRoute(plekById(vanId), plekById(naarId));
  data.routes.push({ id: 'r' + Date.now().toString(36), vanId, naarId, tijd: $('#r-tijd').value || '08:00', dagen: $('#r-dagen').value, punten, benaderd });
  bewaar();
  knop.disabled = false; knop.textContent = '✔ Route opslaan';
  toast('Route opgeslagen ✔');
  renderAll(); showTab('vandaag');
}


// ---------- Vragen & feedback ----------
const ongelezen = (t) => t.data && t.data.berichten.filter((m) => m.van === 'medewerker').length > t.gezien;

function renderVragen() {
  const huidig = $('#v-werf').value;
  $('#v-werf').innerHTML = '<option value="">Algemeen (niet over één werf)</option>' +
    projects.filter(isLopend).map((p) => `<option value="${esc(p.id)}">${STATUS[p.huidig.status].icoon} ${esc(p.naam)}</option>`).join('');
  if ([...$('#v-werf').options].some((o) => o.value === huidig)) $('#v-werf').value = huidig;

  const werfNaam = (id) => projects.find((p) => p.id === id)?.naam;
  const concept = {}; // half getypte reacties bewaren tijdens het hertekenen
  document.querySelectorAll('form[data-reactie] input').forEach((i) => { concept[i.form.dataset.reactie] = i.value; });
  const hadFocus = document.activeElement?.closest?.('form[data-reactie]')?.dataset.reactie;
  $('#mijn-berichten').innerHTML = tickets.length ? tickets.map((t) => {
    if (!t.data) return `<div class="card muted">Bericht laden…</div>`;
    const d = t.data, c = CATEGORIE[d.categorie];
    return `<article class="card">
      <div class="plek"><span class="ic">${c.icoon}</span><div><strong>${esc(c.label)}${d.projectId && werfNaam(d.projectId) ? ' · ' + esc(werfNaam(d.projectId)) : ''}</strong>
        <div class="muted">${tijdGeleden(d.aangemaakt)}</div></div>
        <span class="statuschip ${ongelezen(t) ? 'nieuw' : ''}">${ongelezen(t) ? 'Nieuw antwoord' : esc(BERICHT_STATUS[d.status])}</span></div>
      <div class="thread">${d.berichten.map((m) => `<div class="bubble ${m.van === 'inwoner' ? 'mij' : ''}">
        <div class="wie">${esc(m.auteur)} · ${tijdGeleden(m.tijdstip)}</div><p>${esc(m.tekst)}</p></div>`).join('')}</div>
      <form data-reactie="${esc(t.id)}" novalidate><div class="row"><input maxlength="1500" placeholder="Reageer…" aria-label="Reactie"><button class="primary" style="flex:0 0 auto">Stuur</button></div></form>
      <p><button class="ghost danger" data-vergeet="${esc(t.id)}">Van dit toestel verwijderen</button></p></article>`;
  }).join('') : '<p class="muted">Je hebt nog geen berichten gestuurd.</p>';

  document.querySelectorAll('form[data-reactie] input').forEach((i) => { i.value = concept[i.form.dataset.reactie] || ''; });
  if (hadFocus) document.querySelector(`form[data-reactie="${CSS.escape(hadFocus)}"] input`)?.focus();
  const groepen = [['Algemeen', algemeneFaq], ...projects.filter((p) => p.faq?.length).map((p) => [p.naam, p.faq])].filter(([, f]) => f.length);
  $('#faq').innerHTML = groepen.length ? `<div class="card">${groepen.map(([titel, lijst]) =>
    `<h3 style="margin-top:6px">${esc(titel)}</h3>${lijst.map((f) => `<details class="faq"><summary>${esc(f.vraag)}</summary><p>${esc(f.antwoord)}</p></details>`).join('')}`).join('')}</div>`
    : '<p class="muted">Nog geen veelgestelde vragen.</p>';
  $('#vragen-dot').classList.toggle('hidden', !tickets.some(ongelezen));
}

async function laadBerichten(melding = false) {
  await Promise.all(tickets.map(async (t) => {
    try {
      const nieuw = await api(`/g/${slug}/berichten/${t.id}`, { headers: { 'x-ticket-token': t.token } });
      const vorig = t.data ? t.data.berichten.filter((m) => m.van === 'medewerker').length : null;
      t.data = nieuw;
      if (melding && vorig !== null && nieuw.berichten.filter((m) => m.van === 'medewerker').length > vorig) {
        meld('💬 Er is een antwoord op je bericht.');
      }
    } catch (e) { if (e.status === 404) t.weg = true; /* verwijderd door de gemeente */ }
  }));
  tickets = tickets.filter((t) => !t.weg); bewaarTickets();
  renderVragen();
  if (!$('#tab-vragen').classList.contains('hidden')) { // tab is open: meteen als gezien markeren
    for (const t of tickets) if (t.data) t.gezien = t.data.berichten.filter((m) => m.van === 'medewerker').length;
    bewaarTickets(); $('#vragen-dot').classList.add('hidden');
  }
}

async function vraagVerzenden(e) {
  e.preventDefault();
  toonFout('#v-fout', '');
  const mail = $('#v-mail').value.trim();
  if (mail && !$('#v-toestemming').checked) return toonFout('#v-fout', 'Vink de toestemming aan of laat het e-mailadres leeg.');
  const knop = $('#v-zend'); knop.disabled = true;
  try {
    const r = await api(`/g/${slug}/berichten`, { method: 'POST', body: {
      categorie: document.querySelector('input[name=v-cat]:checked').value, projectId: $('#v-werf').value || null,
      tekst: $('#v-tekst').value, naam: $('#v-naam').value, email: mail, toestemming: !!mail && $('#v-toestemming').checked,
      website: $('#v-website').value } });
    if (r.id !== 'x') { tickets.unshift({ id: r.id, token: r.token, gezien: 0 }); bewaarTickets(); }
    for (const f of ['#v-tekst', '#v-naam', '#v-mail']) $(f).value = '';
    $('#v-toestemming').checked = false; $('#v-toest').classList.add('hidden');
    toast('Bericht verstuurd ✔ Het antwoord verschijnt hier.');
    await laadBerichten();
  } catch (err) { toonFout('#v-fout', err.message); } finally { knop.disabled = false; }
}

async function reactieVerzenden(form) {
  const t = tickets.find((x) => x.id === form.dataset.reactie);
  const input = form.querySelector('input');
  if (!t || !input.value.trim()) return;
  try {
    t.data = await api(`/g/${slug}/berichten/${t.id}/reacties`, { method: 'POST', headers: { 'x-ticket-token': t.token }, body: { tekst: input.value } });
    renderVragen();
  } catch (err) { toast(err.message); }
}

// ---------- Agenda & tijdlijn ----------
function renderAgenda() {
  const weergave = document.querySelector('input[name=ag-weergave]:checked').value;
  let lijst = projects;
  if ($('#ag-mijn').checked) {
    const ids = new Set();
    for (const p of projects) {
      if (data.routes.some((r) => nabijRoute(r.punten, p)) || data.plekken.some((pl) => nabijAdres(pl, p))) ids.add(p.id);
    }
    lijst = projects.filter((p) => ids.has(p.id));
    if (!ids.size && (data.routes.length || data.plekken.length)) { $('#agenda-inhoud').innerHTML = '<div class="card"><p class="muted">Geen geplande werken op je routes of in je buurt. 🎉</p></div>'; return; }
  }
  $('#agenda-inhoud').innerHTML = weergave === 'lijst' ? agendaHtml(agendaItems(lijst)) : tijdlijnHtml(lijst);
}

function agendaLinks() {
  const pad = `/api/g/${slug}/agenda.ics`, abs = location.origin + pad;
  $('#ag-ics').href = pad;
  $('#ag-abonneer').href = abs.replace(/^https?:/, 'webcal:');
  $('#ag-google').href = 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(abs.replace(/^https?:/, 'webcal:'));
}

// ---------- Delen & deep links ----------
function deel(id) {
  const p = projects.find((x) => x.id === id);
  if (!p) return;
  const url = `${location.origin}/w/${slug}/${id}`; // deelpagina met voorbeeldkaart (Open Graph)
  const titel = `${STATUS[p.huidig.status].icoon} ${p.naam}: ${STATUS[p.huidig.status].label}`;
  if (navigator.share) navigator.share({ title: titel, text: p.huidig.bericht || p.beschrijving, url }).catch(() => {});
  else window.open('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url), '_blank', 'noopener');
}

function volgDeepLink() {
  const q = new URLSearchParams(location.search);
  const werf = projects.find((p) => p.id === q.get('werf'));
  if (werf && heeftKaart) {
    showTab('kaart');
    setTimeout(() => { mapK.invalidateSize(); mapK.fitBounds(L.latLngBounds(werf.geometrie).pad(0.8)); }, 120);
    toast(`${STATUS[werf.huidig.status].icoon} ${werf.naam}: ${werf.huidig.bericht || STATUS[werf.huidig.status].label}`);
    history.replaceState(null, '', location.pathname);
  }
}

async function volgHerstelLink() {
  const token = new URLSearchParams(location.search).get('herstel');
  if (!token) return false;
  history.replaceState(null, '', location.pathname);
  try {
    const r = await api(`/g/${slug}/berichten/herstel/${encodeURIComponent(token)}`, { method: 'POST', body: {} });
    for (const b of r.berichten) if (!tickets.some((t) => t.id === b.id)) tickets.push({ id: b.id, token: b.token, gezien: 0 });
    bewaarTickets(); await laadBerichten(); showTab('vragen');
    toast(`✔ ${r.berichten.length} gesprek${r.berichten.length === 1 ? '' : 'ken'} teruggevonden op dit toestel.`);
  } catch { toast('Deze herstel-link is ongeldig of verlopen. Vraag een nieuwe aan.'); showTab('vragen'); }
  return true;
}

async function herstelAanvragen(e) {
  e.preventDefault();
  try { await api(`/g/${slug}/berichten/herstel`, { method: 'POST', body: { email: $('#h-mail').value } }); } catch { /* altijd dezelfde uitleg */ }
  $('#h-uitleg').textContent = 'Als dit e-mailadres bij een bericht hoort, vind je binnen enkele minuten een mail met een link. Controleer ook je spam.';
  $('#h-uitleg').classList.remove('hidden');
}

// ---------- meldingen ----------
function toast(msg) {
  const d = document.createElement('div');
  d.className = 'toast'; d.textContent = msg;
  const wrap = $('#toasts');
  wrap.append(d);
  while (wrap.children.length > 2) wrap.firstChild.remove(); // nooit meer dan 2 tegelijk
  setTimeout(() => d.remove(), 6000);
}
function meld(msg) {
  toast(msg);
  if (voorkeur.push !== 'ja' && voorkeur.push !== 'nee' && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification('Wegenwerken', { body: msg, icon: '/icon.svg' }); } catch { /* sommige mobiele browsers */ }
  }
}
function controleerWijzigingen(eerste) {
  for (const p of projects) {
    const t = p.huidig.tijdstip;
    if (!t) continue;
    const nieuw = seen[p.id] !== t;
    seen[p.id] = t;
    if (eerste || !nieuw) continue;
    const raakt = data.routes.some((r) => nabijRoute(r.punten, p)) || data.plekken.some((pl) => nabijAdres(pl, p));
    if (raakt) meld(`${STATUS[p.huidig.status].icoon} ${p.naam}: ${p.huidig.bericht}`);
  }
  store.set('wi.seen.' + slug, seen);
}
// ---------- pushmeldingen: eerst vragen, dan pas inschakelen ----------
const pushKan = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const sleutelNaarBytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let voorkeur = { push: 'onbeslist' }; // onbeslist | ja | nee | geweigerd

const bewaarVoorkeur = () => store.set('wi.v2.voorkeur.' + slug, voorkeur);

// Enkel de werf-id's die voor dit toestel relevant zijn: de locatie zelf blijft op het toestel.
function relevanteWerven() {
  return projects.filter((p) => p.huidig.status !== 'afgerond')
    .filter((p) => data.routes.some((r) => nabijRoute(r.punten, p)) || data.plekken.some((pl) => nabijAdres(pl, p))).map((p) => p.id);
}

async function pushSynchroniseren(forceer = false) {
  if (voorkeur.push !== 'ja' || !pushKan()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) { voorkeur.push = 'onbeslist'; bewaarVoorkeur(); return; }
    const ids = relevanteWerven().sort();
    const sleutel = ids.join(',');
    if (!forceer && store.get('wi.v2.pushids.' + slug, null) === sleutel) return;
    await api(`/g/${slug}/push`, { method: 'POST', body: { subscription: sub.toJSON(), werfIds: ids } });
    store.set('wi.v2.pushids.' + slug, sleutel);
  } catch { /* volgende keer opnieuw */ }
}

async function pushActiveren() {
  if (!pushKan()) { toast('Dit toestel of deze browser ondersteunt geen pushmeldingen.'); return false; }
  const toestemming = await Notification.requestPermission();
  if (toestemming !== 'granted') { voorkeur.push = 'geweigerd'; bewaarVoorkeur(); renderMeldingen(); toast('Meldingen zijn geblokkeerd in je browser. Je kan dat wijzigen in de sitesettings.'); return false; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api(`/g/${slug}/push/sleutel`);
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: sleutelNaarBytes(publicKey) });
    voorkeur.push = 'ja'; bewaarVoorkeur();
    await pushSynchroniseren(true);
    toast('🔔 Pushmeldingen staan aan.');
    return true;
  } catch (e) { toast('Pushmeldingen aanzetten is niet gelukt: ' + e.message); return false; }
}

async function pushUitschakelen() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api(`/g/${slug}/push`, { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
  } catch { /* niets te doen */ }
  voorkeur.push = 'nee'; bewaarVoorkeur(); store.set('wi.v2.pushids.' + slug, null);
}

function notifKnop() { // de toestemmingsvraag op het startscherm
  const kan = voorkeur.push === 'onbeslist' && pushKan() && (data.routes.length || data.plekken.length);
  $('#notif-box').classList.toggle('hidden', !kan);
  $('#notif-ios').classList.toggle('hidden', !(isIos() && !standalone()));
}

function renderMeldingen() {
  const tekst = { ja: '✅ Aan: je krijgt een melding bij wijzigingen op je route of in je buurt.', nee: 'Uit. Je ziet wijzigingen enkel als je de app opent.',
    geweigerd: '🚫 Geblokkeerd in je browser. Zet meldingen aan in de sitesettings van je browser en probeer opnieuw.', onbeslist: 'Nog niet ingesteld.' };
  $('#push-status').textContent = pushKan() ? tekst[voorkeur.push] : 'Dit toestel ondersteunt geen pushmeldingen. Gebruik de nieuwsbrief hieronder.';
  const knop = $('#push-wissel');
  knop.classList.toggle('hidden', !pushKan());
  knop.textContent = voorkeur.push === 'ja' ? 'Pushmeldingen uitzetten' : 'Pushmeldingen aanzetten';
  knop.onclick = async () => { if (voorkeur.push === 'ja') await pushUitschakelen(); else await pushActiveren(); renderMeldingen(); notifKnop(); };
}

// ---------- nieuwsbrief ----------
async function nieuwsbriefInschrijven(e) {
  e.preventDefault();
  toonFout('#nb-fout', ''); $('#nb-klaar').classList.add('hidden');
  if (!$('#nb-toest').checked) return toonFout('#nb-fout', 'Vink aan dat je de nieuwsbrief wil ontvangen.');
  const mijn = document.querySelector('input[name=nb-scope]:checked').value === 'mijn';
  const werven = mijn ? relevanteWerven() : 'alle';
  if (mijn && !werven.length) return toonFout('#nb-fout', 'Voeg eerst een adres of route toe, of kies “Alle werven”.');
  try {
    await api(`/g/${slug}/nieuwsbrief`, { method: 'POST', body: { email: $('#nb-mail').value, werven, frequentie: $('#nb-freq').value, formaat: $('#nb-formaat').value, toestemming: true, website: $('#nb-website').value } });
    $('#nb-klaar').textContent = '📬 Bijna klaar! We stuurden een mail om je inschrijving te bevestigen. Controleer ook je spam.';
    $('#nb-klaar').classList.remove('hidden');
  } catch (err) { toonFout('#nb-fout', err.message); }
}

async function volgNieuwsbriefLinks() {
  const q = new URLSearchParams(location.search);
  const bevestig = q.get('bevestig'), afmeld = q.get('afmelden');
  if (!bevestig && !afmeld) return false;
  history.replaceState(null, '', location.pathname);
  try {
    if (bevestig) { await api(`/g/${slug}/nieuwsbrief/bevestig/${encodeURIComponent(bevestig)}`, { method: 'POST', body: {} }); toast('✅ Je inschrijving op de nieuwsbrief is bevestigd.'); }
    else { const [id, code] = afmeld.split('.'); await api(`/g/${slug}/nieuwsbrief/afmelden`, { method: 'POST', body: { id, code } }); toast('Je bent afgemeld van de nieuwsbrief. Tot ziens!'); }
  } catch { toast('Deze link is ongeldig of al gebruikt.'); }
  showTab('plekken');
  return true;
}

// ---------- tabs & data ----------
function showTab(naam) {
  for (const s of ['vandaag', 'kaart', 'agenda', 'plekken', 'vragen']) $('#tab-' + s).classList.toggle('hidden', s !== naam);
  document.querySelectorAll('nav.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === naam)));
  if (heeftKaart) setTimeout(() => { mapV.invalidateSize(); mapK.invalidateSize(); }, 50);
  if (naam === 'vragen') { for (const t of tickets) if (t.data) t.gezien = t.data.berichten.filter((m) => m.van === 'medewerker').length; bewaarTickets(); $('#vragen-dot').classList.add('hidden'); }
  window.scrollTo(0, 0);
}
function renderAll() {
  renderVandaag(); renderPlekken(); renderVragen(); renderAgenda(); renderMeldingen(); notifKnop();
  $('#legend').innerHTML = Object.keys(STATUS).map(statusBadge).join('');
  tekenKaart(layerK, mapK);
}

async function laad(eerste = false) {
  try {
    [projects, algemeneFaq] = await Promise.all([api(`/g/${slug}/projects`), api(`/g/${slug}/faq`)]);
    controleerWijzigingen(eerste);
    renderAll();
    pushSynchroniseren();
  } catch (e) { toast('Kon gegevens niet laden: ' + e.message); }
}

async function kiesGemeente() {
  const m = location.pathname.match(/^\/g\/([a-z0-9-]+)/);
  const q = new URLSearchParams(location.search);
  if (m) return m[1];
  if (q.get('g')) return q.get('g');
  const lijst = await api('/gemeenten');
  const laatste = store.get('wi.laatste', null);
  if (!q.get('kies')) {
    if (lijst.length === 1) return lijst[0].slug;
    if (laatste && lijst.some((g) => g.slug === laatste)) return laatste; // onthoud de gemeente (standalone app "Wegenwerker")
  }
  document.querySelector('main').innerHTML = `<div class="card"><h2>🚧 Kies je gemeente</h2>
    <input id="zoek-gemeente" placeholder="Zoek je gemeente…" aria-label="Zoek je gemeente" autofocus>
    <div id="gemeenten-lijst">${lijst.map((g) => `<p><a class="btn" style="display:block" href="/g/${esc(g.slug)}" data-slug="${esc(g.slug)}">${esc(g.naam)}</a></p>`).join('') || '<p>Er zijn nog geen gemeenten.</p>'}</div></div>`;
  $('#zoek-gemeente')?.addEventListener('input', (e) => {
    const t = e.target.value.toLowerCase();
    document.querySelectorAll('#gemeenten-lijst a').forEach((a) => a.parentElement.classList.toggle('hidden', !a.textContent.toLowerCase().includes(t)));
  });
  return null;
}

async function init() {
  slug = await kiesGemeente();
  if (!slug) return;
  try { cfg = await api('/g/' + slug); } catch { document.querySelector('main').innerHTML = '<div class="card"><h2>Gemeente niet gevonden</h2></div>'; return; }
  document.title = `Wegenwerken ${cfg.naam}`;
  $('#titel').textContent = `🚧 ${cfg.naam}`;
  pasThemaToe(cfg);
  data = store.get('wi.v2.' + slug, { plekken: [], routes: [] });
  seen = store.get('wi.seen.' + slug, {});
  tickets = store.get('wi.v2.msgs.' + slug, []);
  voorkeur = store.get('wi.v2.voorkeur.' + slug, { push: 'onbeslist' });
  store.set('wi.laatste', slug);
  api('/gemeenten').then((l) => { if (l.length > 1) $('#andere-gemeente').classList.remove('hidden'); }).catch(() => {});

  if (heeftKaart) {
    mapV = baseMap('map-v', cfg); layerV = L.layerGroup().addTo(mapV);
    mapK = baseMap('map-k', cfg); layerK = L.layerGroup().addTo(mapK);
  } else {
    layerV = layerK = { clearLayers() {} };
    mapV = mapK = { invalidateSize() {}, setView() {} };
    document.querySelectorAll('.map').forEach((m) => { m.textContent = 'Kaart kon niet geladen worden.'; });
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-tab-go],[data-del-plek],[data-del-route],[data-vraag],[data-deel],[data-vergeet],#a-bewaar');
    if (!t) return;
    if (t.dataset.tab || t.dataset.tabGo) showTab(t.dataset.tab || t.dataset.tabGo);
    else if (t.id === 'a-bewaar') adresBewaren();
    else if (t.dataset.deel) deel(t.dataset.deel);
    else if (t.dataset.vraag) { showTab('vragen'); $('#v-werf').value = t.dataset.vraag; $('#v-tekst').focus(); }
    else if (t.dataset.vergeet) { tickets = tickets.filter((x) => x.id !== t.dataset.vergeet); bewaarTickets(); renderVragen(); }
    else if (t.dataset.delPlek) {
      const id = t.dataset.delPlek;
      data.plekken = data.plekken.filter((p) => p.id !== id);
      data.routes = data.routes.filter((r) => r.vanId !== id && r.naarId !== id);
      bewaar(); renderAll();
    } else if (t.dataset.delRoute) {
      data.routes = data.routes.filter((r) => r.id !== t.dataset.delRoute); bewaar(); renderAll();
    }
  });
  $('#adres-form').addEventListener('submit', adresZoeken);
  $('#vraag-form').addEventListener('submit', vraagVerzenden);
  $('#herstel-form').addEventListener('submit', herstelAanvragen);
  document.querySelectorAll('input[name=ag-weergave]').forEach((i) => i.addEventListener('change', renderAgenda));
  $('#ag-mijn').addEventListener('change', renderAgenda);
  agendaLinks();
  $('#v-mail').addEventListener('input', () => $('#v-toest').classList.toggle('hidden', !$('#v-mail').value.trim()));
  document.addEventListener('submit', (e) => { const f = e.target.closest('form[data-reactie]'); if (f) { e.preventDefault(); reactieVerzenden(f); } });
  $('#route-form').addEventListener('submit', routeBewaren);
  $('#push-ja').onclick = async () => { await pushActiveren(); renderMeldingen(); notifKnop(); };
  $('#push-nee').onclick = () => { voorkeur.push = 'nee'; bewaarVoorkeur(); renderMeldingen(); notifKnop(); };
  $('#push-nieuwsbrief').onclick = () => { voorkeur.push = 'nee'; bewaarVoorkeur(); renderMeldingen(); notifKnop(); showTab('plekken'); setTimeout(() => $('#nb-form').scrollIntoView({ behavior: 'smooth' }), 100); };
  $('#nb-form').addEventListener('submit', nieuwsbriefInschrijven);

  await laad(true);
  await laadBerichten();
  const nbLink = await volgNieuwsbriefLinks();
  const herstelDoorgevoerd = (await volgHerstelLink()) || nbLink;
  if (!herstelDoorgevoerd && !data.plekken.length && !new URLSearchParams(location.search).get('werf')) showTab('plekken');
  volgDeepLink();
  const es = new EventSource(`/api/g/${slug}/events`);
  es.addEventListener('update', () => laad());
  es.addEventListener('project', () => laad());
  es.addEventListener('bericht', () => laadBerichten(true));
  setInterval(() => { laad(); laadBerichten(true); }, 5 * 60 * 1000); // vangnet als de live-verbinding wegvalt
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
init();
