/* Gedeelde frontend-helpers. */
const STATUS = {
  gepland:    { label: 'Gepland',        kleur: '#6b7280' },
  actief:     { label: 'Werken actief',  kleur: '#2563eb' },
  hinder:     { label: 'Hinder',         kleur: '#d97706' },
  afgesloten: { label: 'Afgesloten',     kleur: '#dc2626' },
  afgerond:   { label: 'Afgerond',       kleur: '#16a34a' },
};

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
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

function statusBadge(status) {
  const s = STATUS[status] || STATUS.gepland;
  return `<span class="badge" style="--c:${s.kleur}">${esc(s.label)}</span>`;
}

function baseMap(el) {
  const map = L.map(el, { zoomControl: true }).setView([51.0255, 4.474], 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  return map;
}
