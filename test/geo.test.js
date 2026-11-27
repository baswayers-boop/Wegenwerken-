'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Geo = require('../public/geo');

test('haversine: ±111 km per graad breedte', () => {
  const d = Geo.haversine([51, 4], [52, 4]);
  assert.ok(Math.abs(d - 111195) < 300);
});

test('route die de werf kruist (zonder gedeeld punt) is dichtbij', () => {
  const route = [[51.000, 4.000], [51.002, 4.000]];      // noord-zuid
  const werf = [[51.001, 3.999], [51.001, 4.001]];        // oost-west, kruist de route
  assert.ok(Geo.minDistance(route, werf) < 1);
  assert.ok(Geo.isNear(route, werf, 60));
});

test('parallelle straat op ±200 m valt buiten de buffer', () => {
  const route = [[51.000, 4.000], [51.002, 4.000]];
  const werf = [[51.000, 4.0029], [51.002, 4.0029]];      // ±200 m oostwaarts
  const d = Geo.minDistance(route, werf);
  assert.ok(d > 150 && d < 250, `afstand ${d}`);
  assert.equal(Geo.isNear(route, werf, 60), false);
});

test('lege lijnen geven Infinity', () => {
  assert.equal(Geo.minDistance([], [[1, 1], [2, 2]]), Infinity);
});

test('densify houdt eindpunten en beperkt stapgrootte', () => {
  const line = [[51, 4], [51.01, 4]];
  const dense = Geo.densify(line, 50);
  assert.deepEqual(dense[0], line[0]);
  assert.deepEqual(dense[dense.length - 1], line[1]);
  for (let i = 1; i < dense.length; i++) assert.ok(Geo.haversine(dense[i - 1], dense[i]) <= 51);
});
