'use strict';
// Demodata rond Mechelen (fictieve werven). Datums zijn relatief t.o.v. vandaag.

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
const at = (offset, hh, mm) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
};

function seed() {
  return {
    projects: [
      {
        id: 'p-nekkerspoel',
        naam: 'Heraanleg Nekkerspoelstraat',
        straat: 'Nekkerspoelstraat',
        beschrijving: 'Vernieuwing van rijweg en fietspad, nieuwe riolering.',
        geometrie: [[51.0268, 4.4682], [51.0285, 4.4730], [51.0302, 4.4781]],
        start: day(-10),
        einde: day(25),
        updates: [
          {
            id: 'u1', tijdstip: at(-1, 16, 30), status: 'hinder',
            bericht: 'Werken aan rioleringsput ter hoogte van nr. 40. Eén rijstrook vrij, verkeerslichten actief.',
            omleiding: '', vertragingMin: 8, verwachtEinde: day(25), auteur: 'W. Peeters',
          },
        ],
      },
      {
        id: 'p-brusselsesteenweg',
        naam: 'Asfalteringswerken Brusselsesteenweg',
        straat: 'Brusselsesteenweg',
        beschrijving: 'Nieuwe asfaltlaag tussen de rotonde en het station.',
        geometrie: [[51.0235, 4.4690], [51.0201, 4.4642], [51.0172, 4.4601]],
        start: day(0),
        einde: day(3),
        updates: [
          {
            id: 'u2', tijdstip: at(0, 6, 15), status: 'afgesloten',
            bericht: 'Volledig afgesloten tot vanavond 19u wegens asfalteren.',
            omleiding: 'Omleiding via Leuvensesteenweg en Colomalaan.', vertragingMin: 15,
            verwachtEinde: day(0), auteur: 'S. Janssens',
          },
        ],
      },
      {
        id: 'p-kerkplein',
        naam: 'Herinrichting Kerkplein',
        straat: 'Kerkplein',
        beschrijving: 'Nieuw plein met meer groen. Start na de herfstvakantie.',
        geometrie: [[51.0286, 4.4800], [51.0291, 4.4815]],
        start: day(7),
        einde: day(90),
        updates: [],
      },
    ],
  };
}

module.exports = { seed };
