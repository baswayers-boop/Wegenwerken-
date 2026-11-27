# Wegenwerken Interface

Digitaal platform voor gemeenten: wegenwerken zijn niet langer een statische pagina, maar een **dagelijks bijgewerkte status** die inwoners **op hun eigen route** zien.

- **Werfleider** geeft elke dag de actuele situatie door via een eenvoudige webinterface (`/beheer`): status, uitleg, omleiding, extra reistijd.
- **Inwoners** slaan hun vaste route(s) op (bv. thuis → werk, met vertrektijd) in de app (`/`). Ze zien meteen of er werken op hun route liggen, krijgen een concreet advies (*"vertrek best om 07:25"*) en een live melding zodra de werfleider iets wijzigt.

## Snel starten

Vereist Node.js ≥ 20. Geen dependencies, geen build-stap.

```bash
ADMIN_TOKEN=kies-een-geheime-code npm start
# Inwoners-app  → http://localhost:3000/
# Werfleider    → http://localhost:3000/beheer
npm test
```

Bij de eerste start wordt demodata (3 fictieve werven rond Mechelen) aangemaakt in `data/db.json`.
Zonder `ADMIN_TOKEN` geldt de ontwikkelcode `werfleider`. **Gebruik dat nooit in productie.**

## Hoe het werkt

```
 Werfleider (/beheer) ──POST update──▶ server.js ──SSE /api/events──▶ Inwoners-app (PWA)
                                          │                                │
                                    data/db.json                  routes in localStorage
                                                                  match: route ↔ werf ≤ 60 m
```

- **Matching** gebeurt op het toestel (`public/geo.js`): de route (via OSRM of rechte lijn) wordt vergeleken met de getekende werfzone. Daardoor **verlaat de locatie van inwoners nooit hun toestel** (privacy by design, vereenvoudigt AVG).
- **Live updates** via Server-Sent Events; de app toont een melding en (na toestemming) een systeemnotificatie.
- **Opslag**: JSON-bestand, atomisch geschreven. Eenvoudig te vervangen door een database.
- **API**: `GET /api/projects`, `GET /api/projects/:id`, `POST /api/projects`, `POST /api/projects/:id/updates` (laatste twee met `Authorization: Bearer <ADMIN_TOKEN>`).
- Leaflet is meegeleverd in `public/vendor/` (geen externe scripts). Kaarttegels komen van OpenStreetMap, routes van de publieke OSRM-demoserver.

## Wat dit nog níet is (volgende stappen)

| Onderwerp | Nu | Voor productie |
|---|---|---|
| Aanmelden | één gedeelde toegangscode | accounts per werfleider/aannemer (SSO van de gemeente), rollen, audit-log |
| Meldingen | enkel wanneer de app open staat | **Web Push** (VAPID) / native app, ook op de achtergrond; vertrektijd- en dagenfilter |
| Routering | publieke OSRM-demo | eigen OSRM/Valhalla/GraphHopper, naast auto ook fiets/te voet/OV |
| Adressen | kaart aantikken | adres zoeken (Nominatim/Geopunt) |
| Opslag | JSON-bestand | PostgreSQL + PostGIS |
| Werven | één polylijn per werf | meerdere fases/zones, planning per dag, foto's |
| Data | handmatig | koppeling met vergunnings-/GIPOD-data, open-data-export (DATEX II) |
| Overig | — | meertalig, toegankelijkheidsaudit, rate limiting, HTTPS/reverse proxy |

## Structuur

```
server.js        HTTP-server, API, SSE, statische bestanden
lib/seed.js      demodata
public/          inwoners-app (index.html, app.js), werfleider (beheer.*), PWA (sw.js, manifest)
public/geo.js    geo-matching, gedeeld door browser en tests
test/            node:test – API en geo-logica
```
