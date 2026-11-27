'use strict';
// Gebruik: npm run create-gemeente -- "Gemeente Naam" slug eigenaar@gemeente.be [lat lng]
const path = require('node:path');
const { loadDb, createGemeente } = require('../lib/store');

const [naam, slug, email, lat, lng] = process.argv.slice(2);
if (!naam || !slug || !email) {
  console.error('Gebruik: npm run create-gemeente -- "Gemeente Naam" slug eigenaar@gemeente.be [lat lng]');
  process.exit(1);
}
const file = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
const { db, save } = loadDb(file, { demo: false });
const centrum = lat && lng ? [Number(lat), Number(lng)] : undefined;
const { gemeente, inviteToken } = createGemeente(db, { naam, slug, email, centrum });
save();
const base = process.env.PUBLIC_URL || 'http://localhost:3000';
console.log(`Gemeente "${gemeente.naam}" aangemaakt (${gemeente.slug}).`);
console.log(`Stuur de eigenaar deze link (7 dagen geldig, eenmalig):\n  ${base}/beheer?uitnodiging=${inviteToken}`);
console.log(`Inwoners-app: ${base}/g/${gemeente.slug}`);
