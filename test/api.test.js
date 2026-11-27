'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../server');

const TOKEN = 'testtoken';
let server, base, dir;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wegenwerken-'));
  server = createApp({ dataFile: path.join(dir, 'db.json'), adminToken: TOKEN });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (p, { method = 'GET', body, token } = {}) =>
  fetch(base + p, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

test('werven zijn publiek leesbaar met huidige status', async () => {
  const res = await call('/api/projects');
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.ok(list.length >= 1);
  assert.ok(list[0].huidig.status);
  assert.equal(list[0].updates, undefined);
});

test('update publiceren vereist token', async () => {
  const id = (await (await call('/api/projects')).json())[0].id;
  const body = { status: 'hinder', bericht: 'Test' };
  assert.equal((await call(`/api/projects/${id}/updates`, { method: 'POST', body })).status, 401);
  assert.equal((await call(`/api/projects/${id}/updates`, { method: 'POST', body, token: 'fout' })).status, 401);
});

test('geldige update wordt de huidige status en komt in de historiek', async () => {
  const id = (await (await call('/api/projects')).json())[0].id;
  const res = await call(`/api/projects/${id}/updates`, {
    method: 'POST', token: TOKEN,
    body: { status: 'afgesloten', bericht: 'Volledig dicht', omleiding: 'Via ring', vertragingMin: 12 },
  });
  assert.equal(res.status, 201);
  const p = await res.json();
  assert.equal(p.huidig.status, 'afgesloten');
  assert.equal(p.updates[0].bericht, 'Volledig dicht');
  assert.equal(p.huidig.vertragingMin, 12);
});

test('ongeldige invoer wordt geweigerd', async () => {
  const id = (await (await call('/api/projects')).json())[0].id;
  const post = (body) => call(`/api/projects/${id}/updates`, { method: 'POST', token: TOKEN, body });
  assert.equal((await post({ status: 'kapot', bericht: 'x' })).status, 400);
  assert.equal((await post({ status: 'hinder', bericht: '' })).status, 400);
  assert.equal((await post({ status: 'hinder', bericht: 'x', vertragingMin: -5 })).status, 400);
  assert.equal((await post({ status: 'hinder', bericht: 'x', verwachtEinde: 'morgen' })).status, 400);
});

test('nieuwe werf aanmaken valideert geometrie', async () => {
  const bad = await call('/api/projects', { method: 'POST', token: TOKEN, body: { naam: 'X', geometrie: [[1, 2]] } });
  assert.equal(bad.status, 400);
  const ok = await call('/api/projects', {
    method: 'POST', token: TOKEN,
    body: { naam: 'Nieuwe werf', geometrie: [[51.0, 4.4], [51.001, 4.401]], start: '2026-12-01' },
  });
  assert.equal(ok.status, 201);
});

test('SSE-stroom meldt nieuwe updates', async () => {
  const id = (await (await call('/api/projects')).json())[0].id;
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/events', { signal: ctrl.signal });
  const reader = res.body.getReader();
  await reader.read(); // retry-regel
  await call(`/api/projects/${id}/updates`, { method: 'POST', token: TOKEN, body: { status: 'actief', bericht: 'Live' } });
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /event: update/);
  ctrl.abort();
});

test('pad-traversal wordt geblokkeerd', async () => {
  const res = await fetch(base + '/..%2fserver.js');
  assert.ok([403, 404].includes(res.status));
  assert.equal((await fetch(base + '/server.js')).status, 404);
});
