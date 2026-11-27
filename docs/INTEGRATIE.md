# Integratie: standalone app én module in bestaande gemeente-apps

We spelen op twee paarden:

1. **Standalone “Wegenwerker”**: één app waarin de inwoner zijn gemeente kiest (en onthoudt). Handig voor gemeenten zonder eigen app.
2. **Module in een bestaande app of website**: de gemeente (of haar app-leverancier) neemt de functionaliteit op, zodat inwoners niets extra moeten installeren.

Beide gebruiken dezelfde back-end en dezelfde gegevens. Wat de beheerder invoert, verschijnt overal.

## Wat bestaat er al in Vlaanderen? (onderzoek)

> Bron: webzoekopdrachten. De pagina's van Digitaal Vlaanderen zelf kon ik vanuit mijn werkomgeving **niet lezen**, dus onderstaande is geen volledig beeld. Controleer dit bij Digitaal Vlaanderen / Athumi en bij je leverancier.

- **Gemeente-apps op basis van Mijn Burgerprofiel (Digitaal Vlaanderen).** Een gemeente kan een lokale versie van de Mijn Burgerprofiel-app uitbrengen onder eigen naam, met extra lokale functies zoals meldingen aan de gemeente. Zie [Mijn Burgerprofiel-app en gemeente-apps](https://www.vlaanderen.be/uw-overheid/mijn-burgerprofiel/mijn-burgerprofiel-app-en-gemeente-apps) en [Uw gemeente-app met Mijn Burgerprofiel](https://www.vlaanderen.be/digitaal-vlaanderen/onze-diensten-en-platformen/mijn-burgerprofiel/gemeente-app). *Onbekend (niet kunnen nalezen):* of en hoe een derde partij een module kan toevoegen.
- **Onze Stad App (Fairville).** Een bron zegt dat ongeveer 30 % van de Vlaamse besturen deze app gebruikt en dat een lokale variant met eigen branding en lokale functies mogelijk is. Zie [Fairville](https://www.fairville.be/post/digitaalvlaanderen-onzestadapp). *Dit cijfer is niet door mij geverifieerd.*
- **Stadsapps met loket- en meldingenkoppeling**, bv. [Genk](https://www.greenvalleybelgium.be/genk-lanceert-de-stadsapp/) (SmartLoket). In 2018 meldde [Dendermonde](https://www.editiedendermonde.be/2018/04/22/dendermonde-werkt-aan-eigen-app/) dat er toen ongeveer 60 Vlaamse steden en gemeenten een eigen meldingen-app hadden. Verouderd cijfer.
- **Wegenwerken op kaart:** Geopunt heeft het kaartje [Hinder in Kaart](https://www.vlaanderen.be/geopunt/aan-de-slag/kaarttoepassingen/hinder-in-kaart) met de geplande innames op het openbaar domein. Het is **statisch en niet dagelijks per werf bijgewerkt door de werfleider**, en meldt niet op jouw route. Daar zit de meerwaarde van deze oplossing.
- **Geen van de gevonden bronnen vermeldt** dat deze apps pushmeldingen over wegenwerken in je buurt sturen.

**Conclusie:** er zijn meerdere bestaande kanalen waar gemeenten al op zitten. Daarom bieden we de functionaliteit als module aan, maar zorgen we dat de standalone variant volwaardig is.

## Integratie-opties (gebouwd en getest)

| Optie | Voor wie | Inspanning |
|---|---|---|
| **A. WebView/iframe** met `/embed/<slug>?onderdelen=status,kaart,planning` | App-leveranciers, CMS van de gemeente | Zeer laag |
| **B. Data-API**: GeoJSON, JSON, iCal, live stroom (SSE) | Leveranciers die zelf een scherm of pushmelding bouwen | Laag |
| **C. Deep links** `/g/<slug>?werf=<id>` | Meldingen, QR-codes, sociale media | Zeer laag |
| **D. Nieuwsbrief/e-mail en eigen push** | Gemeenten zonder app | Geen (ingebouwd) |

### A. WebView of iframe
```html
<iframe src="https://wegenwerken.jouwgemeente.be/embed/grimbergen?onderdelen=status,kaart,planning" title="Wegenwerken" style="width:100%;border:0;height:560px"></iframe>
```
`onderdelen` kiest uit: `status, kaart, lijst, planning, adres, nieuwsbrief, link`. De gemeente beperkt in het beheer welke websites mogen inbedden (CSP `frame-ancestors`); een native WebView is hierdoor niet geraakt. De beheerder kopieert de code in een HTML-blok van het CMS (WordPress, Drupal, Sitecore, …). Het script `embed.js` past de hoogte zelf aan.

### B. Data-API (publiek, leesbaar, `Access-Control-Allow-Origin: *`)
| Eindpunt | Inhoud |
|---|---|
| `GET /api/g/<slug>/werven.geojson` | Alle werven als GeoJSON (`LineString`, `[lengte, breedte]`) met status, bericht, omleiding, extra reistijd, link |
| `GET /api/g/<slug>/projects` | Dezelfde gegevens als JSON, plus planning (fases) en FAQ |
| `GET /api/g/<slug>/agenda.ics` | Planning als iCalendar (`?werf=<id>` voor één werf) |
| `GET /api/g/<slug>/events` | Server-Sent Events: `update`, `project`, `bericht`. Een partner kan hiermee zelf pushmeldingen in z'n eigen app sturen |
| `GET /api/g/<slug>/cifs` | Waze-for-Cities-feed met volledige afsluitingen (formaat nog te valideren bij Waze) |
| `GET /api/g/<slug>` | Gemeente-instellingen (naam, kleuren, centrum) |

Schrijven (updates, werven) kan enkel via het beheer, met een account, en is bewust niet publiek.

### C. Deep links
`/g/<slug>?werf=<id>` opent de kaart op die werf. `/w/<slug>/<id>` is de deelpagina met voorbeeldkaart (Facebook, WhatsApp).

### D. Nieuwsbrief en push
Inwoners zonder app schrijven zich in op de nieuwsbrief (dubbele opt-in, afmelden met één klik, e-mail of PDF). Pushmeldingen werken via Web Push; op iPhone enkel nadat de app aan het beginscherm is toegevoegd.

## Nog niet gebouwd: wegenwerken uit GIPOD overnemen
Zoekresultaten wijzen erop dat de **oude publieke GIPOD-API sinds 30/07/2024 niet meer beschikbaar is**, en dat de actuele open data via een **WFS** (`https://geo.api.vlaanderen.be/GIPOD/wfs`) en een **OGC API Features**-dienst (`https://geo.api.vlaanderen.be/GIPOD/ogc/features`) loopt, met alle innames en mobiliteitshinder van vandaag tot 6 maanden vooruit, zonder SLA ([catalogus](https://www.vlaanderen.be/datavindplaats/catalogus/gipod-publieke-informatie), [documentatie](https://vlaamseoverheid.atlassian.net/wiki/spaces/NGC/pages/6149669482/Open+data+-+public+API)). Deze hosts zijn vanuit mijn werkomgeving niet bereikbaar, dus ik kon het antwoordformaat niet nagaan en heb geen import gebouwd. Plan: werven uit GIPOD als “extern” importeren (alleen-lezen) zodat de gemeente ze kan overnemen, een aannemer toewijst en dagelijks aanvult.
