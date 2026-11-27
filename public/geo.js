/* Geo-hulpfuncties, gedeeld door browser en Node (tests).
 * Coördinaten zijn [lat, lng]. Afstanden in meter. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Geo = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const R = 6371008.8;
  const rad = (d) => (d * Math.PI) / 180;

  function haversine(a, b) {
    const dLat = rad(b[0] - a[0]);
    const dLng = rad(b[1] - a[1]);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // Afstand punt -> lijnstuk via lokale vlakke projectie (ruim voldoende op gemeenteschaal).
  function pointToSegment(p, a, b) {
    const k = Math.cos(rad(p[0]));
    const px = rad(p[1]) * k * R, py = rad(p[0]) * R;
    const ax = rad(a[1]) * k * R, ay = rad(a[0]) * R;
    const bx = rad(b[1]) * k * R, by = rad(b[0]) * R;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  // Voeg tussenpunten toe zodat geen twee punten verder dan `step` meter uit elkaar liggen.
  function densify(line, step = 25) {
    const out = [];
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i], b = line[i + 1];
      const n = Math.max(1, Math.ceil(haversine(a, b) / step));
      for (let j = 0; j < n; j++) {
        out.push([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n]);
      }
    }
    if (line.length) out.push(line[line.length - 1]);
    return out;
  }

  function pointToPolyline(p, line) {
    if (line.length === 1) return haversine(p, line[0]);
    let min = Infinity;
    for (let i = 0; i < line.length - 1; i++) {
      min = Math.min(min, pointToSegment(p, line[i], line[i + 1]));
    }
    return min;
  }

  // Minimale afstand tussen twee polylijnen (0 bij kruising, door densify).
  function minDistance(lineA, lineB) {
    if (!lineA.length || !lineB.length) return Infinity;
    const a = densify(lineA), b = densify(lineB);
    let min = Infinity;
    for (const p of a) min = Math.min(min, pointToPolyline(p, lineB));
    for (const p of b) min = Math.min(min, pointToPolyline(p, lineA));
    return min;
  }

  const isNear = (route, werk, bufferM = 60) => minDistance(route, werk) <= bufferM;

  return { haversine, pointToSegment, pointToPolyline, densify, minDistance, isNear };
});
