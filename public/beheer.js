/* Werfleiderspaneel: dagelijkse status publiceren en werven aanmaken. */
const $ = (s) => document.querySelector(s);
let token = '';
try { token = sessionStorage.getItem('wi.token') || ''; } catch { /* ignore */ }
let projects = [];
let mapNew, layerNew, draw = [];

function toast(msg) {
  const d = document.createElement('div');
  d.className = 'toast';
  d.textContent = msg;
  $('#toasts').append(d);
  setTimeout(() => d.remove(), 6000);
}

async function login() {
  token = $('#token').value || token;
  try {
    await api('/login', { method: 'POST', token });
    try { sessionStorage.setItem('wi.token', token); } catch { /* ignore */ }
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    startApp();
  } catch (e) {
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    if (token) toast('Aanmelden mislukt: ' + e.message);
  }
}

async function refresh(selectId) {
  projects = await api('/projects');
  const sel = $('#p-select');
  const huidig = selectId || sel.value;
  sel.innerHTML = projects.map((p) => `<option value="${esc(p.id)}">${esc(p.naam)}</option>`).join('');
  if (projects.some((p) => p.id === huidig)) sel.value = huidig;
  await toonProject();
}

async function toonProject() {
  const id = $('#p-select').value;
  if (!id) { $('#hist').innerHTML = ''; return; }
  const p = await api('/projects/' + encodeURIComponent(id));
  $('#p-huidig').innerHTML = `Huidige status: ${statusBadge(p.huidig.status)} ${p.huidig.tijdstip ? '· ' + tijdGeleden(p.huidig.tijdstip) : ''}`;
  $('#u-status').value = p.huidig.status === 'gepland' ? 'actief' : p.huidig.status;
  $('#hist').innerHTML = p.updates.length
    ? p.updates.map((u) => `<li>${statusBadge(u.status)} <span class="muted">${new Date(u.tijdstip).toLocaleString('nl-BE')}${u.auteur ? ' · ' + esc(u.auteur) : ''}</span>
        <div>${esc(u.bericht)}</div>${u.omleiding ? `<div class="omleiding">${esc(u.omleiding)}</div>` : ''}
        ${u.vertragingMin ? `<div class="muted">+${u.vertragingMin} min</div>` : ''}</li>`).join('')
    : '<li class="muted">Nog geen updates.</li>';
}

async function sendUpdate() {
  const btn = $('#u-send');
  btn.disabled = true;
  try {
    await api(`/projects/${encodeURIComponent($('#p-select').value)}/updates`, {
      method: 'POST', token,
      body: {
        status: $('#u-status').value, bericht: $('#u-bericht').value,
        omleiding: $('#u-omleiding').value, vertragingMin: Number($('#u-vertraging').value || 0),
        verwachtEinde: $('#u-einde').value, auteur: $('#u-auteur').value,
      },
    });
    $('#u-bericht').value = ''; $('#u-omleiding').value = ''; $('#u-vertraging').value = 0;
    toast('Update gepubliceerd – inwoners met deze route worden verwittigd ✔');
    await refresh();
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
}

function tekenNieuw() {
  layerNew.clearLayers();
  draw.forEach((p) => L.circleMarker(p, { radius: 5 }).addTo(layerNew));
  if (draw.length > 1) L.polyline(draw, { color: '#dc2626', weight: 6 }).addTo(layerNew);
}

async function saveProject() {
  try {
    const p = await api('/projects', {
      method: 'POST', token,
      body: {
        naam: $('#n-naam').value, straat: $('#n-straat').value, beschrijving: $('#n-besch').value,
        start: $('#n-start').value, einde: $('#n-einde').value, geometrie: draw,
      },
    });
    draw = []; tekenNieuw();
    for (const f of ['#n-naam', '#n-straat', '#n-besch', '#n-start', '#n-einde']) $(f).value = '';
    toast('Werf aangemaakt ✔');
    await refresh(p.id);
  } catch (e) { toast(e.message); }
}

let started = false;
function startApp() {
  if (started) return;
  started = true;
  $('#u-status').innerHTML = Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
  mapNew = baseMap('map-new'); layerNew = L.layerGroup().addTo(mapNew);
  mapNew.on('click', (e) => { draw.push([+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)]); tekenNieuw(); });
  $('#n-undo').onclick = () => { draw.pop(); tekenNieuw(); };
  $('#n-save').onclick = saveProject;
  $('#u-send').onclick = sendUpdate;
  $('#p-select').onchange = toonProject;
  refresh().catch((e) => toast(e.message));
}

$('#login-btn').onclick = login;
$('#token').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
if (token) login();
