'use strict';
const crypto = require('node:crypto');

const MIN_PASSWORD = 10;
const SESSION_DAYS = 14;

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') };
}

function verifyPassword(pw, user) {
  // Ook voor onbekende gebruikers rekenen we een hash uit, zodat timing niets verraadt.
  const salt = user?.salt || 'x'.repeat(32);
  const given = crypto.scryptSync(pw, salt, 64);
  if (!user?.hash) return false;
  const expected = Buffer.from(user.hash, 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Eenvoudige in-memory rem op mislukte aanmeldingen (per sleutel, bv. ip+e-mail).
function createLimiter(max = 10, windowMs = 15 * 60 * 1000) {
  const hits = new Map();
  return {
    blocked(key) {
      const h = hits.get(key);
      if (!h) return false;
      if (Date.now() > h.reset) { hits.delete(key); return false; }
      return h.n >= max;
    },
    fail(key) {
      const h = hits.get(key);
      if (!h || Date.now() > h.reset) hits.set(key, { n: 1, reset: Date.now() + windowMs });
      else h.n++;
    },
    clear(key) { hits.delete(key); },
  };
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

module.exports = { MIN_PASSWORD, SESSION_DAYS, sha, newToken, hashPassword, verifyPassword, createLimiter, parseCookies };
