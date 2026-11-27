/* Widget voor op de gemeentelijke website: overzicht + adrescontrole. Geen account, geen opslag. */
const $ = (s) => document.querySelector(s);
let cfg, projects = [], map, layer, pin;

const werfRij = (p) => {
  const h = p.huidig, s = STATUS[h.status];
  return `<div class="werf" style="--c:${s.kleur}"><div class="ic">${s.icoon}</div><div>
    <div>${statusBadge(h.status)} <strong>${esc(p.naam)}</strong></div>
    <p>${esc(h.bericht || p.beschrijving)}</p>${h.omleiding ? `<p class="omleiding">${esc(h.omleiding)}</p>` : ''}
    <p class="muted">${h.tijdstip ? 'Update ' + tijdGeleden(h.tijdstip) : 'Start ' + esc(p.start || 'binnenkort')}${p.einde ? ' · tot ± ' + esc(p.einde) : ''}</p></div></div>`;
};

function render() {
  const actueel = projects.filter(isActueel).sort((a, b) => STATUS[b.huidig.status].ernst - STATUS[a.huidig.status].ernst);
  const worst = actueel.length ? STATUS[actueel[0].huidig.status].ernst : -1;
  $('#w-hero').innerHTML = worst >= 3 ? hero('bad', '⛔', `${actueel.filter((p) => p.huidig.status === 'afgesloten').length} weg(en) afgesloten`, 'Bekijk de omleidingen hieronder.')
    : worst >= 2 ? hero('warn', '⚠️', 'Hinder in de gemeente', 'Bekijk waar je rekening mee moet houden.')
    : worst >= 0 ? hero('ok', '🚧', 'Werken bezig', 'Geen grote hinder gemeld.')
    : hero('ok', '✅', 'Alles vrij', 'Momenteel geen werken met hinder.');
  $('#w-lijst').innerHTML = `<h3>Actuele werven</h3>${actueel.length ? actueel.map(werfRij).join('') : '<p class="muted">Geen actieve werven.</p>'}`;
  const komend = agendaItems(projects, { dagen: 60 }).filter((i) => i.soort !== 'bezig').slice(0, 6);
  $('#w-planning').innerHTML = `<h3>📅 Binnenkort</h3>${komend.length ? agendaHtml(komend) : '<p class="muted">Geen geplande wijzigingen.</p>'}
    <details><summary>📊 Tijdlijn van alle werven</summary>${tijdlijnHtml(projects)}</details>
    <p class="muted"><a href="/api/g/${esc(cfg.slug)}/agenda.ics">📲 Abonneer op de planning</a></p>`;
  if (typeof L !== 'undefined') { layer.clearLayers(); tekenWerven(layer, projects); }
  meldHoogte();
}
const hero = (k, i, t, p) => `<div class="hero ${k}"><div class="big-ic">${i}</div><div><h2>${t}</h2><p>${p}</p></div></div>`;

async function controleer(e) {
  e.preventDefault();
  const fout = $('#w-fout'); fout.classList.add('hidden'); $('#w-antwoord').innerHTML = '';
  const v = { postcode: $('#w-pc').value, straat: $('#w-straat').value, nr: $('#w-nr').value, land: cfg.land };
  const toon = (m) => { fout.textContent = m; fout.classList.remove('hidden'); meldHoogte(); };
  if (!controleerPostcode(v.postcode, cfg.land)) return toon('Controleer de postcode.');
  if (!v.straat.trim()) return toon('Vul een straatnaam in.');
  const knop = $('#w-zoek'); knop.disabled = true;
  try {
    const r = await zoekAdres(v);
    if (!r) return toon('Adres niet gevonden.');
    const dicht = projects.filter(isActueel).filter((p) => nabijAdres(r, p));
    $('#w-antwoord').innerHTML = dicht.length
      ? `<div class="hint">📍 ${esc(r.tekst)}: <strong>${dicht.length} werf${dicht.length > 1 ? 'en' : ''} binnen ${BUFFER_ADRES_M} m</strong></div>${dicht.map(werfRij).join('')}`
      : `<div class="hint">📍 ${esc(r.tekst)}: ✅ geen werken binnen ${BUFFER_ADRES_M} m.</div>`;
    if (typeof L !== 'undefined') {
      if (pin) pin.remove();
      pin = L.marker([r.lat, r.lng], { icon: pinIcon('📍', '#0b5cad', true) }).addTo(map);
      map.setView([r.lat, r.lng], 16);
    }
  } catch (err) { toon(err.message); } finally { knop.disabled = false; meldHoogte(); }
}

function meldHoogte() {
  if (window.parent !== window) {
    parent.postMessage({ type: 'wegenwerken:height', height: document.documentElement.scrollHeight }, '*');
  }
}

async function init() {
  const slug = location.pathname.split('/')[2];
  try { cfg = await api('/g/' + encodeURIComponent(slug)); }
  catch { document.body.innerHTML = '<p>Gemeente niet gevonden.</p>'; return; }
  pasThemaToe(cfg);
  $('#w-app').href = `/g/${cfg.slug}`;
  if (typeof L !== 'undefined') { map = baseMap('w-map', cfg); layer = L.layerGroup().addTo(map); }
  else $('#w-map').textContent = 'Kaart kon niet geladen worden.';
  // Onderdelen kiezen via ?onderdelen=status,kaart,lijst,planning,adres,nieuwsbrief,link (standaard alles)
  const gekozen = new URLSearchParams(location.search).get('onderdelen');
  if (gekozen) {
    const wil = new Set(gekozen.split(',').map((x) => x.trim()));
    for (const [naam, sel] of Object.entries({ status: '#w-hero', kaart: '#w-map', lijst: '#w-lijst', planning: '#w-planning', adres: '#w-form', nieuwsbrief: '#w-nb', link: '#w-footer' })) {
      if (!wil.has(naam)) $(sel).classList.add('hidden');
    }
  }
  $('#w-form').addEventListener('submit', controleer);
  $('#w-nb').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#w-nb-msg'); msg.classList.remove('hidden');
    if (!$('#w-nb-toest').checked) { msg.textContent = 'Vink aan dat je de nieuwsbrief wil ontvangen.'; return meldHoogte(); }
    try {
      await api(`/g/${slug}/nieuwsbrief`, { method: 'POST', body: { email: $('#w-nb-mail').value, werven: 'alle', frequentie: 'direct', formaat: 'html', toestemming: true, website: $('#w-nb-website').value } });
      msg.textContent = '📬 Bijna klaar! Bevestig je inschrijving via de mail die we net stuurden.';
    } catch (err) { msg.textContent = err.message; }
    meldHoogte();
  });
  const laad = async () => { projects = await api(`/g/${slug}/projects`); render(); };
  await laad();
  const es = new EventSource(`/api/g/${slug}/events`);
  es.addEventListener('update', laad); es.addEventListener('project', laad);
  new ResizeObserver(meldHoogte).observe(document.body);
}
init();
