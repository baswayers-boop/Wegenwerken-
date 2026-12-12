# Plooiwerk tolerantie

Statische web-app (PWA): `index.html` + `manifest.webmanifest` + `sw.js` + `icons/`. Geen build, geen server-logica, geen afhankelijkheden. Draait op Windows, macOS, Linux, Android en iOS vanuit dezelfde code.

## Functies
- Tolerantie-opbouw over meerdere zetten (worst case + RSS) incl. plaatdikte, ISO 2768-1
- Materiaaldatabase (K-factor, r_min, springback, dikte-tolerantie), V-matrijs → radius → K, K-kalibratie per machine
- Normselectie op basis van design intent, breukrisico (r/t), buigsimulatie, gatvervorming
- Plooivolgorde- en aanslagadvies t.o.v. het plooimes, adviespaneel in vaste volgorde
- 3D-viewer (nominaal / min / max), 3D-import STL / OBJ / STEP
- Export: tekening (SVG, PDF via afdrukken), afwikkeling (DXF, SVG)

## Gebruiken
| Doel | Hoe |
|---|---|
| Snel proberen | `index.html` direct openen in een browser (werkt volledig, zonder offline-cache) |
| Installeren als app + offline | Serveer de map via **https** (of `localhost`) en kies *Installeren* / *Toevoegen aan beginscherm* |
| Lokaal testen | `python3 -m http.server 8000` in deze map, open `http://localhost:8000` |

Installeren: Chrome / Edge (Windows, macOS, Linux, Android) → installeer-icoon in de adresbalk; Safari (iOS/iPadOS) → Deel → *Zet op beginscherm*; Safari (macOS) → *Voeg toe aan Dock*.

Hosten kan op elke statische host (bijv. GitHub Pages, Netlify, een intranetserver). De paden zijn relatief, dus een submap werkt ook. Verhoog `VERSION` in `sw.js` bij elke release, zodat gebruikers de nieuwe versie krijgen.

## Offline
- De app zelf, het manifest en de iconen worden bij het eerste bezoek gecached.
- De STEP-kernel (occt-import-js, ~8 MB) wordt van jsDelivr geladen bij het eerste STEP-bestand en daarna ook gecached. STL en OBJ werken altijd offline.
- Database, kalibraties en instellingen staan in de `localStorage` van de browser (per apparaat).

## Bekende beperkingen per platform
- iOS: *PDF / afdrukken* kan beperkt zijn; gebruik dan *Tekening (SVG)* of *DXF* en open die in een andere app.
- Een native desktop- of mobiele app (Tauri/Capacitor) kan dezelfde bestanden ongewijzigd inpakken, maar is niet nodig voor installatie.

Alle waarden in de database zijn richtwaarden; controleer tegen norm, certificaat en proefzet.
