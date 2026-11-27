'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const auth = require('./auth');
const { seed } = require('./seed');

const rid = (prefix) => `${prefix}-${crypto.randomBytes(5).toString('hex')}`;

function loadDb(file, { demo = false } = {}) {
  let db;
  try {
    db = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!db.gemeenten) throw new Error('oud formaat'); // v0.1-bestand: opnieuw beginnen
  } catch {
    db = seed({ demo, hashPassword: auth.hashPassword });
  }
  db.sessions ||= [];
  db.berichten ||= [];
  db.abonnees ||= [];
  db.pushAbos ||= [];
  db.audit ||= [];
  db.geheim ||= crypto.randomBytes(32).toString('hex'); // voor HMAC's (afmeldlinks, SSO-cookie)
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file); // atomisch
  };
  save();
  return { db, save };
}

// Maak een gemeente met een eigenaar-account (uitnodigingslink, 7 dagen geldig).
function createGemeente(db, { naam, slug, email, eigenaarNaam = 'Beheerder', centrum, land = 'be' }) {
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) throw new Error('slug: 2-40 tekens a-z, 0-9, -');
  if (db.gemeenten.some((g) => g.slug === slug)) throw new Error('slug bestaat al');
  const gemeente = {
    id: rid('g'), slug, naam, land, centrum: centrum || [50.85, 4.35], zoom: 14,
    kleur: '#0b5cad', accent: '#f5b400', lettertype: 'systeem', radius: 'rond', logoUrl: '', websites: [],
  };
  db.gemeenten.push(gemeente);
  const invite = newInvite();
  db.users.push({
    id: rid('u'), gemeenteId: gemeente.id, email: email.toLowerCase(), naam: eigenaarNaam, bedrijf: '',
    rol: 'gemeente', eigenaar: true, actief: true, hash: null, salt: null,
    inviteHash: invite.hash, inviteExpires: invite.expires,
  });
  return { gemeente, inviteToken: invite.token };
}

function newInvite() {
  const token = auth.newToken();
  return { token, hash: auth.sha(token), expires: Date.now() + 7 * 864e5 };
}

module.exports = { loadDb, createGemeente, newInvite, rid };
