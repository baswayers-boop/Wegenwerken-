# Wegenwerken Interface

Digitaal platform voor gemeenten: wegenwerken zijn niet langer een statische pagina, maar een **dagelijks bijgewerkte status** die inwoners **op hun eigen adres en route** zien.

| Wie | Wat | Waar |
|---|---|---|
| **Inwoner** | Geeft postcode, straat en huisnummer in (thuis, werk…), bewaart routes en ziet in één oogopslag een stoplicht-status, extra reistijd en een vertrekadvies. Krijgt live meldingen. | `/g/<gemeente>` (PWA) |
| **Gemeente** (hoofdeigenaar) | Maakt werven aan, tekent het getroffen wegdeel, nodigt aannemers uit en geeft per werf toegang. Beheert de widget voor de eigen website. | `/beheer` |
| **Aannemer** | Ziet enkel de werven waartoe de gemeente toegang gaf en publiceert daarop de dagelijkse status. | `/beheer` |
| **Vragen & feedback** | Inwoners stellen een vraag, geven feedback of melden een probleem (algemeen of bij een werf); gemeente en aannemer antwoorden in het beheer; goede antwoorden worden FAQ. | tab *Vragen* / tab *Berichten* |
| **Gemeentelijke website** | Plakt één scriptregel en toont het overzicht, een kaart en een adrescontrole. | `/embed.js` |

## Snel starten

Node.js ≥ 20. Geen dependencies, geen build-stap.

```bash
npm start            # ontwikkeling: maakt een demo-gemeente met demo-accounts
npm test
```

Open daarna `http://localhost:3000/` (inwoners) en `/beheer`. Demo-accounts (enkel buiten productie), wachtwoord `demo-wachtwoord`:
`gemeente@voorbeeld.test` (eigenaar) en `aannemer@bouwbedrijf.test`.

### Productie

```bash
NODE_ENV=production PUBLIC_URL=https://wegenwerken.jouwgemeente.be DATA_FILE=/var/lib/wegenwerken/db.json npm start
npm run create-gemeente -- "Gemeente Naam" jouw-slug eigenaar@gemeente.be 51.02 4.47
# → geeft een eenmalige uitnodigingslink (7 dagen) voor de eigenaar
```
In productie bestaan er geen demo-accounts. Zet de server achter HTTPS (reverse proxy, `X-Forwarded-Proto`); cookies zijn dan `Secure`.

## Rollen en rechten

- **Gemeente = eigenaar.** Alleen een gemeente-account kan werven aanmaken/bewerken/verwijderen, mensen uitnodigen of deactiveren, toegang per werf toekennen en instellingen/widget beheren. De eigenaar kan niet gedeactiveerd worden.
- **Aannemer** wordt uitgenodigd via een persoonlijke, eenmalige link en kiest zelf een wachtwoord. Per werf bepaalt de gemeente wie mag publiceren; intrekken werkt meteen (sessies worden beëindigd).
- Elke update bewaart wie ze publiceerde (naam + bedrijf, altijd van het account, niet van de client).
- Alles is per gemeente afgeschermd (multi-tenant): een account ziet nooit data van een andere gemeente. Dit staat in `test/api.test.js`.

## Vragen en feedback

- **Zonder account.** Bij het versturen krijgt het toestel een geheime code (enkel de hash staat op de server). Met die code leest de inwoner het antwoord en kan hij reageren; zonder code is een gesprek niet te openen (404, ook niet als het bestaat). Een melding "nieuw antwoord" verschijnt live in de app (rode stip op de tab).
- **Wie ziet wat.** De gemeente ziet alle berichten, inclusief het (optionele) e-mailadres. Een aannemer ziet enkel berichten over werven waartoe hij toegang heeft, **zonder contactgegevens**, en de inwoner ziet van hem enkel de bedrijfsnaam.
- **FAQ.** De gemeente publiceert een geanonimiseerde vraag + antwoord bij een werf of algemeen. De publieke API toont nooit het oorspronkelijke bericht, naam of e-mail.
- **Misbruik.** Honeypot-veld, max. 5 nieuwe berichten en 30 reacties per uur per ip (zet `TRUST_PROXY=1` achter een reverse proxy), lengtelimieten, alles wordt geëscaped.
- **Privacy.** E-mail is optioneel en vereist een expliciete toestemming. Gesloten gesprekken worden na `RETENTION_DAYS` (standaard 365) automatisch gewist; een gepubliceerde FAQ blijft, zonder persoonsgegevens. De gemeente kan elk gesprek meteen definitief verwijderen (recht op uitwissing); verwijdert de gemeente een gesprek, dan verdwijnt het ook van het toestel van de inwoner. Pas de tekst bij de toestemming aan jullie privacyverklaring aan.

## Website-widget voor de gemeente

In `/beheer → Website & instellingen` staat de code, met voorbeeld:

```html
<script src="https://wegenwerken.jouwgemeente.be/embed.js" data-gemeente="jouw-slug" async></script>
```

De widget toont stoplicht-status, kaart, lijst met actuele werven en een adrescontrole. De iframe past zijn hoogte aan. Onder *Toegestane websites* beperk je welke sites de widget mogen insluiten (CSP `frame-ancestors`).

## Android, iOS en Android Auto

Zie [`docs/MOBILE.md`](docs/MOBILE.md). Kort: de app is nu installeerbaar als PWA op Android en iPhone; store-apps via Capacitor zijn uitgewerkt als aanpak maar niet gebouwd; **Android Auto/CarPlay vereist een apart native project en goedkeuring**, de snelste route naar de auto is een Waze-for-Cities-feed (`/api/g/<slug>/cifs`).

## Privacy en veiligheid

- Adressen en routes van inwoners blijven in `localStorage` op het toestel; de matching gebeurt in de app (`public/geo.js`). **Let op:** het adres wordt wel naar de geocoder (OpenStreetMap Nominatim) en de route naar OSRM gestuurd. Voor productie: eigen instanties of een verwerkersovereenkomst met een leverancier, en vermeld dit in de privacyverklaring.
- Wachtwoorden: scrypt met salt. Sessies: willekeurige tokens (enkel de hash wordt bewaard), `HttpOnly; SameSite=Strict`. Aanmelden is afgeremd (10 pogingen / 15 min). Mutaties vereisen JSON en dezelfde origin. Strikte CSP, geen externe scripts (Leaflet is meegeleverd in `public/vendor/`).

## Architectuur

```
Werfleider/aannemer ──(sessie)──▶ server.js ──SSE /api/g/<slug>/events──▶ Inwoners-app (PWA) / widget
                                     │                                          │
                               data/db.json                       adressen + routes in localStorage
                                                                  match: route ↔ werf ≤ 60 m, adres ↔ werf ≤ 250 m
```

```
server.js         HTTP, API, SSE, statische bestanden, CSP
lib/auth.js       scrypt, sessies, rem op aanmelden
lib/store.js      JSON-opslag, gemeenten aanmaken
lib/seed.js       demodata
scripts/          create-gemeente
public/           inwoners-app (index/app), widget (embed*, widget.js), beheer.*, PWA (sw.js, manifest)
mobile/, docs/    Capacitor-voorbeeldconfig, uitleg Android/iOS/Android Auto
test/             node:test – API, rollen, isolatie, geo
```

## Wat nog ontbreekt voor productie

| Onderwerp | Nu | Volgende stap |
|---|---|---|
| Meldingen | enkel als de app open staat | Web Push / FCM / APNs (zone i.p.v. exacte locatie) |
| Opslag | JSON-bestand | PostgreSQL + PostGIS, back-ups |
| E-mail | uitnodigingslink en antwoorden zien we enkel in de app; geen mails verstuurd | zelf mailen (SMTP), wachtwoord vergeten, 2FA/SSO via gemeente |
| Adressen/routes | Nominatim + OSRM-demo | eigen instanties of Geopunt/Mapbox; fiets/te voet/OV |
| Werven | één polylijn | meerdere fases/zones, planning per dag, foto's |
| Data | handmatig | GIPOD/DATEX II-koppeling en export, Waze-feed valideren |
| Beheer | gemeenten via CLI | platformbeheer, meertalig, toegankelijkheidsaudit |
