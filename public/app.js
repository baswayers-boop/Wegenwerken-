/* Inwoners-app: toont wegenwerken op de eigen routes. Routes staan enkel in localStorage. */
const BUFFER_M = 60;
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* privémodus */ } },
};

let projects = [];
let routes = store.get('wi.routes', []);
let lastSeen = store.get('wi.seen', {}); // projectId -> tijdstip van laatst geziene update
let mapAll, mapPick, layerAll, layerPick;
let pick = { van: null, naar: null };

const $ = (s) => document.querySelector(s);

// ---------- relevantie ----------
function bindend(p) { return p.huidig.status !== 'afgerond'; }
function binnenkort(p) {
  if (p.huidig.status !== 'gepland' || !p.start) return false;
  return (new Date(p.start) - Date.now()) / 864e5 <= 7;
}
function geraakt(route) {
  return projects
    .filter((p) => bindend(p) && (p.huidig.status !== 'gepland' || binnenkort(p)))
    .filter((p) => Geo.isNear(route.punten, p.geometrie, BUFFER_M));
}
const ernst = { gepland: 0, actief: 1, hinder: 2, afgesloten: 3 };

// ---------- weergave: vandaag ----------
function renderVandaag() {
  const el = $('#vandaag');
  if (!routes.length) {
    el.innerHTML = `<div class="card"><h2>Welkom 👋</h2>
      <p>Voeg je vaste route toe (bv. thuis → werk) en je ziet hier elke dag of er werken op staan, met een advies over wanneer je best vertrekt.</p>
      <button class="primary" data-goto="routes">Route toevoegen</button></div>`;
    return;
  }
  el.innerHTML = routes.map((r) => {
    const lijst = geraakt(r).sort((a, b) => ernst[b.huidig.status] - ernst[a.huidig.status]);
    const extra = lijst.reduce((s, p) => s + (p.huidig.vertragingMin || 0), 0);
    const worst = lijst.length ? Math.max(...lijst.map((p) => ernst[p.huidig.status])) : -1;
    const klasse = worst >= 3 ? 'route-bad' : worst >= 2 ? 'route-warn' : 'route-ok';
    let advies = '✅ Geen hinder gemeld op deze route.';
    if (extra > 0) advies = `⏱ Plan ± ${extra} min extra in – vertrek best om ${vroeger(r.tijd, extra)}.`;
    else if (lijst.length) advies = 'ℹ️ Werken op je route, maar geen extra reistijd gemeld.';
    return `<article class="card ${klasse}">
      <h2>${esc(r.naam)} <span class="muted">· ${esc(r.tijd)}</span></h2>
      <p class="advies">${advies}</p>
      ${lijst.map(werfHtml).join('')}
    </article>`;
  }).join('');
}

function vroeger(tijd, min) {
  const [h, m] = tijd.split(':').map(Number);
  const t = (((h * 60 + m - min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function werfHtml(p) {
  const h = p.huidig;
  return `<div class="werf">
    <div>${statusBadge(h.status)} <strong>${esc(p.naam)}</strong></div>
    ${h.bericht ? `<p>${esc(h.bericht)}</p>` : `<p class="muted">${esc(p.beschrijving)}</p>`}
    ${h.omleiding ? `<p class="omleiding">${esc(h.omleiding)}</p>` : ''}
    <p class="muted">${h.tijdstip ? 'Update ' + tijdGeleden(h.tijdstip) : 'Start ' + esc(p.start || 'binnenkort')}${p.einde ? ' · tot ± ' + esc(p.einde) : ''}</p>
  </div>`;
}

// ---------- weergave: kaart ----------
function renderKaart() {
  $('#legend').innerHTML = Object.keys(STATUS).map((k) => statusBadge(k)).join('');
  layerAll.clearLayers();
  if (typeof L === 'undefined') { renderLijst(); return; }
  for (const p of projects) {
    const s = STATUS[p.huidig.status];
    L.polyline(p.geometrie, { color: s.kleur, weight: 7, opacity: p.huidig.status === 'afgerond' ? 0.4 : 0.9 })
      .bindPopup(`<strong>${esc(p.naam)}</strong><br>${esc(s.label)}<br>${esc(p.huidig.bericht)}`)
      .addTo(layerAll);
  }
  for (const r of routes) L.polyline(r.punten, { color: '#0b5cad', weight: 3, dashArray: '6 6' }).addTo(layerAll);
  renderLijst();
}

function renderLijst() {
  $('#lijst').innerHTML = projects.length
    ? projects.map((p) => `<article class="card">${werfHtml(p)}</article>`).join('')
    : '<p class="muted">Er zijn momenteel geen werven.</p>';
}

// ---------- mijn routes ----------
function renderRoutes() {
  $('#routes-lijst').innerHTML = routes.map((r) => `
    <div class="card"><div class="row" style="align-items:center">
      <div><strong>${esc(r.naam)}</strong><div class="muted">${esc(r.tijd)} · ${r.dagen === 'alle' ? 'elke dag' : 'werkdagen'}${r.benaderd ? ' · rechte lijn (geen routedienst)' : ''}</div></div>
      <button class="ghost danger" data-del="${esc(r.id)}" style="flex:0 0 auto">Verwijder</button>
    </div></div>`).join('');
}

function resetPick() {
  pick = { van: null, naar: null };
  layerPick.clearLayers();
  $('#pick-save').disabled = true;
  $('#pick-hint').innerHTML = 'Tik op de kaart om je <b>vertrekpunt</b> te kiezen.';
  $('#pick-status').textContent = '';
}

function onPick(e) {
  const pt = [e.latlng.lat, e.latlng.lng];
  if (!pick.van) {
    pick.van = pt;
    L.marker(pt).addTo(layerPick).bindTooltip('Vertrek', { permanent: true });
    $('#pick-hint').innerHTML = 'Tik nu op je <b>bestemming</b>.';
  } else if (!pick.naar) {
    pick.naar = pt;
    L.marker(pt).addTo(layerPick).bindTooltip('Aankomst', { permanent: true });
    $('#pick-hint').textContent = 'Klaar – geef de route een naam en sla ze op.';
    $('#pick-save').disabled = false;
  }
}

async function haalRoute(van, naar) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${van[1]},${van[0]};${naar[1]},${naar[0]}?overview=full&geometries=geojson`;
    const res = await fetch(url);
    const j = await res.json();
    if (j.code === 'Ok') return { punten: j.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]), benaderd: false };
  } catch { /* val terug */ }
  return { punten: [van, naar], benaderd: true };
}

async function saveRoute() {
  $('#pick-save').disabled = true;
  $('#pick-status').textContent = 'Route berekenen…';
  const { punten, benaderd } = await haalRoute(pick.van, pick.naar);
  routes.push({
    id: 'r' + Date.now().toString(36), naam: $('#r-naam').value.trim() || 'Mijn route',
    tijd: $('#r-tijd').value || '08:00', dagen: $('#r-dagen').value, punten, benaderd,
  });
  store.set('wi.routes', routes);
  $('#r-naam').value = '';
  resetPick();
  renderAll();
  toast('Route opgeslagen ✔');
  showTab('vandaag');
}

// ---------- meldingen ----------
function toast(msg) {
  const d = document.createElement('div');
  d.className = 'toast';
  d.textContent = msg;
  $('#toasts').append(d);
  setTimeout(() => d.remove(), 8000);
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
    const nieuw = lastSeen[p.id] !== t;
    lastSeen[p.id] = t;
    if (eerste || !nieuw) continue;
    const route = routes.find((r) => Geo.isNear(r.punten, p.geometrie, BUFFER_M));
    if (route) meld(`${p.naam} (${STATUS[p.huidig.status].label}) – raakt je route "${route.naam}": ${p.huidig.bericht}`);
  }
  store.set('wi.seen', lastSeen);
}

function notifKnop() {
  const box = $('#notif-box');
  const kan = 'Notification' in window && Notification.permission === 'default' && routes.length;
  box.classList.toggle('hidden', !kan);
}

// ---------- tabs & data ----------
function showTab(naam) {
  for (const s of ['vandaag', 'kaart', 'routes']) $('#tab-' + s).classList.toggle('hidden', s !== naam);
  document.querySelectorAll('nav.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === naam)));
  setTimeout(() => { mapAll.invalidateSize(); mapPick.invalidateSize(); }, 50);
}

function renderAll() { renderVandaag(); renderKaart(); renderRoutes(); notifKnop(); }

async function laad(eerste = false) {
  try {
    projects = await api('/projects');
    controleerWijzigingen(eerste);
    renderAll();
  } catch (e) { toast('Kon gegevens niet laden: ' + e.message); }
}

function live() {
  const es = new EventSource('/api/events');
  es.addEventListener('update', () => laad());
  es.addEventListener('project', () => laad());
}

function init() {
  if (typeof L !== 'undefined') {
    mapAll = baseMap('map-all'); layerAll = L.layerGroup().addTo(mapAll);
    mapPick = baseMap('map-pick'); layerPick = L.layerGroup().addTo(mapPick);
    mapPick.on('click', onPick);
  } else {
    // Kaartbibliotheek niet geladen: de lijstweergave blijft werken.
    layerAll = layerPick = { clearLayers() {}, addLayer() {} };
    mapAll = mapPick = { invalidateSize() {} };
    document.querySelectorAll('.map').forEach((m) => { m.textContent = 'Kaart kon niet geladen worden.'; });
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-goto],[data-del],[data-tab]');
    if (!t) return;
    if (t.dataset.goto) showTab(t.dataset.goto);
    if (t.dataset.tab) showTab(t.dataset.tab);
    if (t.dataset.del) {
      routes = routes.filter((r) => r.id !== t.dataset.del);
      store.set('wi.routes', routes);
      renderAll();
    }
  });
  $('#pick-reset').onclick = resetPick;
  $('#pick-save').onclick = saveRoute;
  $('#notif-btn').onclick = async () => { await Notification.requestPermission(); notifKnop(); };

  laad(true);
  live();
  setInterval(() => laad(), 5 * 60 * 1000); // vangnet als de live-verbinding wegvalt
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
init();
