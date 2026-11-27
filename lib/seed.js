'use strict';
// Demodata (fictieve werven rond Grimbergen). Datums zijn relatief t.o.v. vandaag.
// Demo-accounts met bekende wachtwoorden worden ENKEL aangemaakt als demo = true.

const crypto = require('node:crypto');
const rid = (p) => `${p}-${crypto.randomBytes(5).toString('hex')}`;
const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };
const at = (offset, hh, mm) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hh, mm, 0, 0); return d.toISOString(); };

// Voorlopige Grimbergen-preset (op basis van de kleuren van het gemeentewapen: blauw, goud, rood).
// NIET de officiële huisstijl: pas aan met de huisstijlgids van de gemeente.
const sh = ([la, ln]) => [+(la - 0.0915).toFixed(5), +(ln - 0.101).toFixed(5)]; // demo-coördinaten naar Grimbergen

const DEMO_PASSWORD = 'demo-wachtwoord';

function seed({ demo, hashPassword }) {
  const db = { gemeenten: [], users: [], sessions: [], projects: [] };
  if (!demo) return db; // productie: gemeenten maak je aan met `npm run create-gemeente`

  const g = {
    id: 'g-demo', slug: 'demo', naam: 'Grimbergen (demo)', land: 'be',
    centrum: [50.934, 4.373], zoom: 14, kleur: '#1d4f91', accent: '#e2b007', lettertype: 'systeem', radius: 'strak', logoUrl: '', websites: [],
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
      id: 'p-nekkerspoel', gemeenteId: g.id, naam: 'Heraanleg Demostraat', straat: 'Demostraat',
      beschrijving: 'Vernieuwing van rijweg en fietspad, nieuwe riolering.',
      geometrie: [[51.0268, 4.4682], [51.0285, 4.4730], [51.0302, 4.4781]].map(sh),
      fases: [
        { id: 'f1', titel: 'Voorbereiding en signalisatie', start: day(-10), einde: day(-4), omschrijving: 'Opmeten, signalisatie, nutsmaatschappijen.', hinder: 'geen' },
        { id: 'f2', titel: 'Rioleringswerken', start: day(-3), einde: day(10), omschrijving: 'Eén rijstrook, verkeerslichten.', hinder: 'hinder' },
        { id: 'f3', titel: 'Fundering en asfalt', start: day(11), einde: day(20), omschrijving: 'Straat volledig afgesloten.', hinder: 'afgesloten' },
        { id: 'f4', titel: 'Afwerking en fietspad', start: day(21), einde: day(25), omschrijving: '', hinder: 'hinder' },
      ],
      start: day(-10), einde: day(25), toegang: [],
      updates: [{ id: 'u1', tijdstip: at(-1, 16, 30), status: 'hinder',
        bericht: 'Werken aan rioleringsput ter hoogte van nr. 40. Eén rijstrook vrij, verkeerslichten actief.',
        omleiding: '', vertragingMin: 8, verwachtEinde: day(25), auteur: 'Els Vermeulen', auteurId: owner.id }],
    },
    {
      id: 'p-brusselsesteenweg', gemeenteId: g.id, naam: 'Asfalteringswerken Proefsteenweg', straat: 'Proefsteenweg',
      beschrijving: 'Nieuwe asfaltlaag tussen de rotonde en het station.',
      geometrie: [[51.0235, 4.4690], [51.0201, 4.4642], [51.0172, 4.4601]].map(sh),
      fases: [
        { id: 'f1', titel: 'Asfalteren', start: day(0), einde: day(0), omschrijving: 'Volledig afgesloten tot 19u.', hinder: 'afgesloten' },
        { id: 'f2', titel: 'Markeringen en afwerking', start: day(1), einde: day(3), omschrijving: '', hinder: 'hinder' },
      ],
      start: day(0), einde: day(3), toegang: [aannemer.id],
      updates: [{ id: 'u2', tijdstip: at(0, 6, 15), status: 'afgesloten',
        bericht: 'Volledig afgesloten tot vanavond 19u wegens asfalteren.',
        omleiding: 'Omleiding via Leuvensesteenweg en Colomalaan.', vertragingMin: 15,
        verwachtEinde: day(0), auteur: 'Stijn Janssens', auteurId: aannemer.id }],
    },
    {
      id: 'p-kerkplein', gemeenteId: g.id, naam: 'Herinrichting Voorbeeldplein', straat: 'Voorbeeldplein',
      beschrijving: 'Nieuw plein met meer groen. Start na de herfstvakantie.',
      geometrie: [[51.0286, 4.4800], [51.0291, 4.4815]].map(sh),
      fases: [
        { id: 'f1', titel: 'Sloop en nutsleidingen', start: day(7), einde: day(21), omschrijving: '', hinder: 'hinder' },
        { id: 'f2', titel: 'Inrichting en groen', start: day(22), einde: day(70), omschrijving: '', hinder: 'geen' },
        { id: 'f3', titel: 'Afwerking', start: day(71), einde: day(90), omschrijving: '', hinder: 'geen' },
      ],
      start: day(7), einde: day(90), toegang: [], updates: [],
    },
  );
  return db;
}

module.exports = { seed, DEMO_PASSWORD };
