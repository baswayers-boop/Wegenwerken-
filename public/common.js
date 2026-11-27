/* Gedeelde frontend-helpers (inwoners-app, widget, beheer). */
const STATUS = {
  gepland:    { label: 'Gepland',       kleur: '#6b7280', icoon: '🗓️', ernst: 0 },
  actief:     { label: 'Werken bezig',  kleur: '#2563eb', icoon: '🚧', ernst: 1 },
  hinder:     { label: 'Hinder',        kleur: '#d97706', icoon: '⚠️', ernst: 2 },
  afgesloten: { label: 'Afgesloten',    kleur: '#dc2626', icoon: '⛔', ernst: 3 },
  afgerond:   { label: 'Klaar',         kleur: '#16a34a', icoon: '✅', ernst: -1 },
};
const CATEGORIE = { vraag: { icoon: '❓', label: 'Vraag' }, feedback: { icoon: '💡', label: 'Feedback' }, probleem: { icoon: '⚠️', label: 'Probleem' } };
const BERICHT_STATUS = { open: 'Wacht op antwoord', beantwoord: 'Beantwoord', gesloten: 'Gesloten' };
const BUFFER_ROUTE_M = 60;   // werf telt mee als hij binnen 60 m van de route ligt
const BUFFER_ADRES_M = 250;  // ... of binnen 250 m van een adres

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Er ging iets mis'), { status: res.status });
  return data;
}

function tijdGeleden(iso) {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return 'zonet';
  if (min < 60) return `${min} min geleden`;
  if (min < 1440) return `${Math.round(min / 60)} u geleden`;
  return new Date(iso).toLocaleDateString('nl-BE', { day: 'numeric', month: 'short' });
}

const statusBadge = (status) => {
  const s = STATUS[status] || STATUS.gepland;
  return `<span class="badge" style="--c:${s.kleur}">${s.icoon} ${esc(s.label)}</span>`;
};

// ---------- relevantie van werven ----------
const isLopend = (p) => p.huidig.status !== 'afgerond';
const isBinnenkort = (p) => p.huidig.status === 'gepland' && p.start && (new Date(p.start) - Date.now()) / 864e5 <= 7;
const isActueel = (p) => isLopend(p) && (p.huidig.status !== 'gepland' || isBinnenkort(p));
const nabijRoute = (punten, p) => Geo.isNear(punten, p.geometrie, BUFFER_ROUTE_M);
const nabijAdres = (plek, p) => Geo.pointToPolyline([plek.lat, plek.lng], p.geometrie) <= BUFFER_ADRES_M;

// ---------- kaart ----------
function baseMap(el, cfg) {
  const map = L.map(el).setView(cfg?.centrum || [50.85, 4.35], cfg?.zoom || 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  return map;
}
const pinIcon = (icoon, kleur, groot = false) =>
  L.divIcon({ className: 'pin-wrap', html: `<div class="pin${groot ? ' groot' : ''}" style="--c:${kleur}">${icoon}</div>`, iconSize: [36, 36], iconAnchor: [18, 18] });

function tekenWerven(layer, projecten) {
  for (const p of projecten) {
    const s = STATUS[p.huidig.status];
    const lijn = L.polyline(p.geometrie, { color: s.kleur, weight: 9, opacity: p.huidig.status === 'afgerond' ? 0.35 : 0.9, lineCap: 'round' });
    const mid = p.geometrie[Math.floor(p.geometrie.length / 2)];
    const popup = `<strong>${esc(p.naam)}</strong><br>${statusBadge(p.huidig.status)}<br>${esc(p.huidig.bericht)}`;
    lijn.bindPopup(popup).addTo(layer);
    if (p.huidig.status !== 'afgerond') L.marker(mid, { icon: pinIcon(s.icoon, s.kleur) }).bindPopup(popup).addTo(layer);
  }
}

// ---------- adres opzoeken (Nominatim/OpenStreetMap) ----------
// Het adres gaat enkel naar de geocoder, nooit naar onze server.
const POSTCODE = { be: /^\d{4}$/, nl: /^\d{4}\s?[A-Za-z]{2}$/ };
function controleerPostcode(pc, land = 'be') {
  return (POSTCODE[land] || /^[\w -]{3,10}$/).test(pc.trim());
}
async function zoekAdres({ postcode, straat, nr, land = 'be' }) {
  const vraag = async (met) => {
    const q = new URLSearchParams({
      format: 'jsonv2', limit: '1', countrycodes: land, postalcode: postcode.trim(),
      street: met ? `${nr.trim()} ${straat.trim()}` : straat.trim(),
    });
    const res = await fetch('https://nominatim.openstreetmap.org/search?' + q, { headers: { 'accept-language': 'nl' } });
    if (!res.ok) throw new Error('Adres opzoeken is momenteel niet beschikbaar');
    return res.json();
  };
  let r = nr.trim() ? await vraag(true) : [];
  let exact = r.length > 0;
  if (!r.length) r = await vraag(false); // huisnummer onbekend in de kaartdata: neem de straat
  if (!r.length) return null;
  return { lat: +r[0].lat, lng: +r[0].lon, exact, tekst: `${straat.trim()} ${nr.trim()}, ${postcode.trim()}`.replace(/\s+,/, ',') };
}
