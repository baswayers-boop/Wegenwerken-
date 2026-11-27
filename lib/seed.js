'use strict';
// Demodata rond Mechelen (fictieve werven). Datums zijn relatief t.o.v. vandaag.
// Demo-accounts met bekende wachtwoorden worden ENKEL aangemaakt als demo = true.

const crypto = require('node:crypto');
const rid = (p) => `${p}-${crypto.randomBytes(5).toString('hex')}`;
const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };
const at = (offset, hh, mm) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hh, mm, 0, 0); return d.toISOString(); };

const DEMO_PASSWORD = 'demo-wachtwoord';

function seed({ demo, hashPassword }) {
  const db = { gemeenten: [], users: [], sessions: [], projects: [] };
  if (!demo) return db; // productie: gemeenten maak je aan met `npm run create-gemeente`

  const g = {
    id: 'g-demo', slug: 'demo', naam: 'Voorbeeldgemeente', land: 'be',
    centrum: [51.0255, 4.474], zoom: 14, kleur: '#0b5cad', websites: [],
  };
  db.gemeenten.push(g);
  const mk = (naam, email, rol, bedrijf, eigenaar) => ({
    id: rid('u'), gemeenteId: g.id, email, naam, bedrijf, rol, eigenaar, actief: true,
    ...hashPassword(DEMO_PASSWORD),
  });
  const owner = mk('Els Vermeulen', 'gemeente@voorbeeld.test', 'gemeente', '', true);
  const aannemer = mk('Stijn Janssens', 'aannemer@bouwbedrijf.test', 'aannemer', 'Bouwbedrijf Janssens', false);
  db.users.push(owner, aannemer);

  db.projects.push(
    {
      id: 'p-nekkerspoel', gemeenteId: g.id, naam: 'Heraanleg Nekkerspoelstraat', straat: 'Nekkerspoelstraat',
      beschrijving: 'Vernieuwing van rijweg en fietspad, nieuwe riolering.',
      geometrie: [[51.0268, 4.4682], [51.0285, 4.4730], [51.0302, 4.4781]],
      start: day(-10), einde: day(25), toegang: [],
      updates: [{ id: 'u1', tijdstip: at(-1, 16, 30), status: 'hinder',
        bericht: 'Werken aan rioleringsput ter hoogte van nr. 40. Eén rijstrook vrij, verkeerslichten actief.',
        omleiding: '', vertragingMin: 8, verwachtEinde: day(25), auteur: 'Els Vermeulen', auteurId: owner.id }],
    },
    {
      id: 'p-brusselsesteenweg', gemeenteId: g.id, naam: 'Asfalteringswerken Brusselsesteenweg', straat: 'Brusselsesteenweg',
      beschrijving: 'Nieuwe asfaltlaag tussen de rotonde en het station.',
      geometrie: [[51.0235, 4.4690], [51.0201, 4.4642], [51.0172, 4.4601]],
      start: day(0), einde: day(3), toegang: [aannemer.id],
      updates: [{ id: 'u2', tijdstip: at(0, 6, 15), status: 'afgesloten',
        bericht: 'Volledig afgesloten tot vanavond 19u wegens asfalteren.',
        omleiding: 'Omleiding via Leuvensesteenweg en Colomalaan.', vertragingMin: 15,
        verwachtEinde: day(0), auteur: 'Stijn Janssens', auteurId: aannemer.id }],
    },
    {
      id: 'p-kerkplein', gemeenteId: g.id, naam: 'Herinrichting Kerkplein', straat: 'Kerkplein',
      beschrijving: 'Nieuw plein met meer groen. Start na de herfstvakantie.',
      geometrie: [[51.0286, 4.4800], [51.0291, 4.4815]],
      start: day(7), einde: day(90), toegang: [], updates: [],
    },
  );
  return db;
}

module.exports = { seed, DEMO_PASSWORD };
