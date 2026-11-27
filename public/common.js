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

// ---------- huisstijl (thema) ----------
// Voorlopige preset op basis van het gemeentewapen van Grimbergen (blauw, goud). GEEN officiële huisstijl:
// controleer en pas aan met de huisstijlgids van de gemeente (Beheer → Website & instellingen).
const THEMA_PRESETS = {
  standaard:  { naam: 'Standaard (blauw)',         kleur: '#0b5cad', accent: '#f5b400', lettertype: 'systeem', radius: 'rond' },
  grimbergen: { naam: 'Grimbergen (voorlopig)',    kleur: '#1d4f91', accent: '#e2b007', lettertype: 'systeem', radius: 'strak' },
  warm:       { naam: 'Warm (donkerrood)',         kleur: '#a61e2b', accent: '#f0b429', lettertype: 'afgerond', radius: 'rond' },
  klassiek:   { naam: 'Klassiek (donkergroen)',    kleur: '#1f5f4a', accent: '#c9a227', lettertype: 'serif', radius: 'strak' },
};
const LETTERTYPES = {
  systeem: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  afgerond: "ui-rounded, 'Nunito', 'Segoe UI', system-ui, sans-serif",
};
function pasThemaToe(cfg) {
  const r = document.documentElement.style;
  r.setProperty('--brand', cfg.kleur);
  r.setProperty('--accent', cfg.accent || '#f5b400');
  r.setProperty('--radius', cfg.radius === 'strak' ? '6px' : '18px');
  r.setProperty('--font', LETTERTYPES[cfg.lettertype] || LETTERTYPES.systeem);
  const logo = document.getElementById('logo');
  if (logo) {
    logo.alt = cfg.naam ? `Logo ${cfg.naam}` : '';
    if (cfg.logoUrl) { logo.src = cfg.logoUrl; logo.classList.remove('hidden'); logo.onerror = () => logo.classList.add('hidden'); }
    else logo.classList.add('hidden');
  }
}

// ---------- agenda & timeline ----------
const HINDER = {
  geen:       { label: 'Geen hinder',      kleur: '#64748b', icoon: '🚧' },
  hinder:     { label: 'Hinder',           kleur: '#d97706', icoon: '⚠️' },
  afgesloten: { label: 'Afgesloten',       kleur: '#dc2626', icoon: '⛔' },
};
const DAG = 864e5;
const vandaagIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const dagenTussen = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAG);
const kortDatum = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('nl-BE', { day: 'numeric', month: 'short' });
function dagLabel(iso) {
  const n = dagenTussen(vandaagIso(), iso);
  if (n === 0) return 'Vandaag';
  if (n === 1) return 'Morgen';
  return new Date(iso + 'T12:00:00').toLocaleDateString('nl-BE', { weekday: 'long', day: 'numeric', month: 'long' });
}
// Fases van een werf; zonder planning valt het terug op de start- en einddatum van de werf.
const fasesVan = (p) => (p.fases && p.fases.length) ? p.fases
  : (p.start && p.einde ? [{ id: 'w', titel: p.naam, start: p.start, einde: p.einde, hinder: 'geen', omschrijving: '' }] : []);
const faseNu = (p, dag = vandaagIso()) => fasesVan(p).find((f) => f.start <= dag && dag <= f.einde);
const faseVolgende = (p, dag = vandaagIso()) => fasesVan(p).find((f) => f.start > dag);

// Chronologische gebeurtenissen (start/einde van fases) vanaf vandaag.
function agendaItems(projecten, { dagen = 120, dag = vandaagIso() } = {}) {
  const tot = new Date(Date.parse(dag) + dagen * DAG).toISOString().slice(0, 10);
  const items = [];
  for (const p of projecten.filter((x) => x.huidig.status !== 'afgerond')) {
    for (const f of fasesVan(p)) {
      const lopend = f.start <= dag && dag <= f.einde;
      if (f.start >= dag && f.start <= tot) items.push({ datum: f.start, soort: 'start', p, f });
      else if (lopend) items.push({ datum: dag, soort: 'bezig', p, f });
      if (f.einde >= dag && f.einde <= tot && f.start !== f.einde) items.push({ datum: f.einde, soort: 'einde', p, f });
    }
  }
  const volgorde = { bezig: 0, start: 1, einde: 2 };
  return items.sort((a, b) => a.datum.localeCompare(b.datum) || volgorde[a.soort] - volgorde[b.soort] || a.p.naam.localeCompare(b.p.naam));
}

function agendaHtml(items) {
  if (!items.length) return '<div class="card"><p class="muted">Geen geplande werken in de komende maanden.</p></div>';
  const groepen = new Map();
  for (const it of items) { if (!groepen.has(it.datum)) groepen.set(it.datum, []); groepen.get(it.datum).push(it); }
  return [...groepen].map(([datum, lijst]) => `<section class="agenda-dag">
    <h3 class="agenda-kop${datum === vandaagIso() ? ' vandaag' : ''}">${esc(dagLabel(datum))}</h3>
    ${lijst.map((it) => {
      const h = HINDER[it.f.hinder] || HINDER.geen;
      const werkwoord = it.soort === 'start' ? 'Start' : it.soort === 'einde' ? 'Einde' : 'Bezig';
      return `<div class="agenda-item" style="--c:${h.kleur}"><div class="ic">${it.soort === 'einde' ? '🏁' : h.icoon}</div><div>
        <strong>${werkwoord}: ${esc(it.f.titel)}</strong>
        <div class="muted">${esc(it.p.naam)}${it.soort === 'bezig' ? ' · tot ' + esc(kortDatum(it.f.einde)) : ''}</div>
        ${it.f.omschrijving ? `<div class="muted">${esc(it.f.omschrijving)}</div>` : ''}
        ${it.f.hinder !== 'geen' ? `<span class="badge" style="--c:${h.kleur}">${h.icoon} ${esc(h.label)}</span>` : ''}</div></div>`;
    }).join('')}</section>`).join('');
}

// Tijdlijn (Gantt) in gewone HTML/CSS: per werf een balk per fase, met een "vandaag"-lijn.
function tijdlijnHtml(projecten, { dag = vandaagIso() } = {}) {
  const lijst = projecten.filter((p) => p.huidig.status !== 'afgerond' && fasesVan(p).length);
  if (!lijst.length) return '<div class="card"><p class="muted">Geen geplande werken.</p></div>';
  const alle = lijst.flatMap(fasesVan);
  const plus = (iso, n) => new Date(Date.parse(iso) + n * DAG).toISOString().slice(0, 10);
  const min = alle.map((f) => f.start).sort()[0], max = alle.map((f) => f.einde).sort().at(-1);
  let van = min < plus(dag, -14) ? plus(dag, -14) : min;   // hoogstens 14 dagen terug
  if (van > dag) van = dag;                                  // "vandaag" moet in beeld zijn
  let tot = max > plus(dag, 150) ? plus(dag, 150) : max;     // hoogstens 150 dagen vooruit
  if (tot < plus(van, 60)) tot = plus(van, 60);              // minstens 60 dagen breed
  const span = dagenTussen(van, tot) + 1;
  const pct = (iso) => Math.max(0, Math.min(100, (dagenTussen(van, iso) / span) * 100));
  const maanden = [];
  for (let d = new Date(van + 'T12:00:00'); d <= new Date(tot + 'T12:00:00'); d.setDate(d.getDate() + 1)) {
    if (d.getDate() === 1) maanden.push({ iso: d.toISOString().slice(0, 10), label: d.toLocaleDateString('nl-BE', { month: 'short' }) });
  }
  const vandaagPct = pct(dag);
  const lijnen = (extra = '') => maanden.map((m) => `<i class="g-maand" style="left:${pct(m.iso)}%"${extra}></i>`).join('');
  return `<div class="gantt" role="list" aria-label="Tijdlijn van de werven">
    <div class="g-as" aria-hidden="true">${maanden.map((m) => `<span style="left:${pct(m.iso)}%">${esc(m.label)}</span>`).join('')}</div>
    ${lijst.map((p) => `<div class="g-rij" role="listitem"><div class="g-naam">${esc(p.naam)}</div>
      <div class="g-baan">${lijnen()}<i class="g-vandaag" style="left:${vandaagPct}%" title="Vandaag"></i>
        ${fasesVan(p).filter((f) => f.einde >= van && f.start <= tot).map((f) => {
          const l = pct(f.start < van ? van : f.start), r = pct(plus(f.einde, 1) > tot ? tot : plus(f.einde, 1));
          const h = HINDER[f.hinder] || HINDER.geen;
          return `<span class="g-balk${f.start <= dag && dag <= f.einde ? ' nu' : ''}" style="left:${l}%;width:${Math.max(r - l, 1.2)}%;--c:${h.kleur}"
            title="${esc(f.titel)}: ${esc(kortDatum(f.start))} – ${esc(kortDatum(f.einde))} (${esc(h.label)})" aria-label="${esc(f.titel)}, ${esc(kortDatum(f.start))} tot ${esc(kortDatum(f.einde))}, ${esc(h.label)}"></span>`;
        }).join('')}</div></div>`).join('')}
    <div class="legend" style="margin-top:10px">${Object.values(HINDER).map((h) => `<span class="badge" style="--c:${h.kleur}">${h.icoon} ${h.label}</span>`).join('')}<span class="muted">▏ = vandaag</span></div>
  </div>`;
}

const faseSamenvatting = (p) => {
  const nu = faseNu(p), volgende = faseVolgende(p);
  const delen = [];
  if (nu) delen.push(`Nu: <strong>${esc(nu.titel)}</strong> (tot ${esc(kortDatum(nu.einde))})`);
  if (volgende) delen.push(`Daarna: ${esc(volgende.titel)} (vanaf ${esc(kortDatum(volgende.start))})`);
  return delen.length ? `<p class="muted">📅 ${delen.join(' · ')}</p>` : '';
};
