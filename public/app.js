/* Inwoners-app. Adressen en routes staan enkel in localStorage op het toestel. */
const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* privémodus */ } },
};

let cfg, projects = [], slug;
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
  if ('Notification' in window && Notification.permission === 'granted') {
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
function notifKnop() {
  const kan = 'Notification' in window && Notification.permission === 'default' && (data.routes.length || data.plekken.length);
  $('#notif-box').classList.toggle('hidden', !kan);
}

// ---------- tabs & data ----------
function showTab(naam) {
  for (const s of ['vandaag', 'kaart', 'plekken']) $('#tab-' + s).classList.toggle('hidden', s !== naam);
  document.querySelectorAll('nav.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === naam)));
  if (heeftKaart) setTimeout(() => { mapV.invalidateSize(); mapK.invalidateSize(); }, 50);
  window.scrollTo(0, 0);
}
function renderAll() {
  renderVandaag(); renderPlekken(); notifKnop();
  $('#legend').innerHTML = Object.keys(STATUS).map(statusBadge).join('');
  tekenKaart(layerK, mapK);
}

async function laad(eerste = false) {
  try {
    projects = await api(`/g/${slug}/projects`);
    controleerWijzigingen(eerste);
    renderAll();
  } catch (e) { toast('Kon gegevens niet laden: ' + e.message); }
}

async function kiesGemeente() {
  const m = location.pathname.match(/^\/g\/([a-z0-9-]+)/);
  if (m) return m[1];
  const q = new URLSearchParams(location.search).get('g');
  if (q) return q;
  const lijst = await api('/gemeenten');
  if (lijst.length === 1) return lijst[0].slug;
  document.querySelector('main').innerHTML = `<div class="card"><h2>Kies je gemeente</h2>${
    lijst.map((g) => `<p><a class="btn" href="/g/${esc(g.slug)}">${esc(g.naam)}</a></p>`).join('') || '<p>Er zijn nog geen gemeenten.</p>'}</div>`;
  return null;
}

async function init() {
  slug = await kiesGemeente();
  if (!slug) return;
  try { cfg = await api('/g/' + slug); } catch { document.querySelector('main').innerHTML = '<div class="card"><h2>Gemeente niet gevonden</h2></div>'; return; }
  document.title = `Wegenwerken ${cfg.naam}`;
  $('#titel').textContent = `🚧 ${cfg.naam}`;
  document.documentElement.style.setProperty('--brand', cfg.kleur);
  data = store.get('wi.v2.' + slug, { plekken: [], routes: [] });
  seen = store.get('wi.seen.' + slug, {});

  if (heeftKaart) {
    mapV = baseMap('map-v', cfg); layerV = L.layerGroup().addTo(mapV);
    mapK = baseMap('map-k', cfg); layerK = L.layerGroup().addTo(mapK);
  } else {
    layerV = layerK = { clearLayers() {} };
    mapV = mapK = { invalidateSize() {}, setView() {} };
    document.querySelectorAll('.map').forEach((m) => { m.textContent = 'Kaart kon niet geladen worden.'; });
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-tab-go],[data-del-plek],[data-del-route],#a-bewaar');
    if (!t) return;
    if (t.dataset.tab || t.dataset.tabGo) showTab(t.dataset.tab || t.dataset.tabGo);
    else if (t.id === 'a-bewaar') adresBewaren();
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
  $('#route-form').addEventListener('submit', routeBewaren);
  $('#notif-btn').onclick = async () => { await Notification.requestPermission(); notifKnop(); };

  await laad(true);
  if (!data.plekken.length) showTab('plekken');
  const es = new EventSource(`/api/g/${slug}/events`);
  es.addEventListener('update', () => laad());
  es.addEventListener('project', () => laad());
  setInterval(() => laad(), 5 * 60 * 1000); // vangnet als de live-verbinding wegvalt
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
init();
