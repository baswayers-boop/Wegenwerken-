'use strict';
/* Minimale PDF-generator zonder dependencies: A4, ingebouwde Helvetica (WinAnsi), gekleurde kop, tekstblokken met badge.
 * Bedoeld voor korte nieuwsbrieven, niet voor willekeurige documenten. Emoji en onbekende tekens worden weggelaten. */

const W = 595.28, H = 841.89, MARGE = 50, ONDER = 70;
const WIN = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };

function winAnsi(str) {
  let uit = '';
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    if (cp === 0x2192) uit += '->';
    else if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) uit += String.fromCharCode(cp);
    else if (cp >= 0x80 && cp <= 0x9f) uit += ch; // al WinAnsi (idempotent: dubbel omzetten mag niets kwijtraken)
    else if (WIN[ch]) uit += String.fromCharCode(WIN[ch]);
    else if (cp === 0x09 || cp === 0x0a) uit += ' ';
    // overige tekens (emoji, variatieselectors, …) vallen weg
  }
  return uit;
}
const esc = (s) => s.replace(/[\\()]/g, '\\$&');
const f2 = (n) => (Math.round(n * 100) / 100).toString();

// Grove breedtes voor Helvetica (in em), genoeg om netjes af te breken.
function breedte(tekst, size, vet) {
  let w = 0;
  for (const c of tekst) {
    w += /[iljtfI.,:;'|! ()\[\]]/.test(c) ? 0.28 : /[mwMW@]/.test(c) ? 0.83 : /[A-Z]/.test(c) ? 0.68 : /[0-9]/.test(c) ? 0.556 : 0.5;
  }
  return w * size * (vet ? 1.06 : 1);
}
function afbreken(tekst, size, max, vet) {
  const regels = [];
  for (const alinea of String(tekst).split('\n')) {
    let huidig = '';
    for (const woord of alinea.split(/\s+/).filter(Boolean)) {
      const proef = huidig ? huidig + ' ' + woord : woord;
      if (breedte(proef, size, vet) <= max || !huidig) huidig = proef; else { regels.push(huidig); huidig = woord; }
    }
    regels.push(huidig);
  }
  return regels;
}
const kleurOp = (c) => c.map((x) => f2(x / 255)).join(' ');
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function maakPdf({ titel, ondertitel = '', kleur = '#1d4f91', blokken = [], voet = '' }) {
  const hoofd = /^#[0-9a-f]{6}$/i.test(kleur) ? hex(kleur) : [29, 79, 145];
  const paginas = [];
  let c, y;
  const tekst = (x, yy, s, size, vet, kl = [20, 32, 43]) =>
    c.push(`BT /${vet ? 'F2' : 'F1'} ${size} Tf ${kleurOp(kl)} rg ${f2(x)} ${f2(yy)} Td (${esc(winAnsi(s))}) Tj ET`);
  const vlak = (x, yy, w, h, kl) => c.push(`${kleurOp(kl)} rg ${f2(x)} ${f2(yy)} ${f2(w)} ${f2(h)} re f`);
  const nieuw = (eerste) => {
    c = []; paginas.push(c);
    if (eerste) {
      vlak(0, H - 95, W, 95, hoofd);
      tekst(MARGE, H - 48, titel, 20, true, [255, 255, 255]);
      if (ondertitel) tekst(MARGE, H - 68, ondertitel, 10, false, [255, 255, 255]);
      y = H - 125;
    } else y = H - 60;
  };
  const ruimte = (nodig) => { if (y - nodig < ONDER) nieuw(false); };
  nieuw(true);

  for (const blok of blokken) {
    ruimte(60);
    if (blok.badge) {
      const bw = breedte(winAnsi(blok.badge.tekst), 9, true) + 12;
      vlak(MARGE, y - 4, bw, 15, blok.badge.kleur || [100, 116, 139]);
      tekst(MARGE + 6, y, blok.badge.tekst, 9, true, [255, 255, 255]);
      tekst(MARGE + bw + 8, y, blok.kop || '', 13, true);
    } else tekst(MARGE, y, blok.kop || '', 13, true);
    y -= 20;
    for (const r of blok.regels || []) {
      const size = r.stijl === 'klein' ? 8.5 : 10.5, vet = r.stijl === 'vet';
      const kl = r.stijl === 'grijs' || r.stijl === 'klein' ? [100, 116, 139] : [20, 32, 43];
      for (const regel of afbreken(winAnsi(r.tekst), size, W - 2 * MARGE, vet)) {
        ruimte(16); tekst(MARGE, y, regel, size, vet, kl); y -= size + 4.5;
      }
    }
    y -= 12;
    c.push(`0.88 0.9 0.93 RG 0.6 w ${f2(MARGE)} ${f2(y + 6)} m ${f2(W - MARGE)} ${f2(y + 6)} l S`);
    y -= 8;
  }
  paginas.forEach((pc, i) => {
    c = pc;
    tekst(MARGE, 32, `${voet}${voet ? '  ·  ' : ''}Pagina ${i + 1} van ${paginas.length}`, 8, false, [100, 116, 139]);
  });

  // ---- bestandsstructuur ----
  const objecten = []; // index = nummer - 1
  const nieuwObj = (inhoud) => { objecten.push(inhoud); return objecten.length; };
  nieuwObj('<< /Type /Catalog /Pages 2 0 R >>');
  nieuwObj(''); // Pages, later ingevuld
  nieuwObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  nieuwObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  // /Info-teksten zijn "text strings": UTF-16BE met BOM, niet WinAnsi.
  const utf16 = '<FEFF' + Buffer.from(String(titel), 'utf16le').swap16().toString('hex').toUpperCase() + '>';
  const info = nieuwObj(`<< /Title ${utf16} /Producer (Wegenwerken Interface) >>`);
  const kinderen = [];
  for (const pc of paginas) {
    const stroom = pc.join('\n');
    const inhoudId = nieuwObj(`<< /Length ${stroom.length} >>\nstream\n${stroom}\nendstream`);
    kinderen.push(nieuwObj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f2(W)} ${f2(H)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${inhoudId} 0 R >>`));
  }
  objecten[1] = `<< /Type /Pages /Kids [${kinderen.map((k) => `${k} 0 R`).join(' ')}] /Count ${kinderen.length} >>`;

  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objecten.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objecten.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objecten.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

module.exports = { maakPdf, winAnsi, hexNaarRgb: hex };
