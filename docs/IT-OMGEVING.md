# Aansluiten op de ICT-omgeving van de gemeente

Dit document is bedoeld voor de ICT-dienst en de functionaris gegevensbescherming (DPO). Het beschrijft wat de oplossing doet en wat nog bij de gemeente ligt.

## Architectuur in één oogopslag
- Eén Node.js-proces (≥ 20), **geen externe npm-dependencies** (kleiner aanvalsoppervlak, eenvoudige review). Opslag: één JSON-bestand op een volume.
- Stateless buiten dat bestand; één instantie volstaat voor een gemeente. Voor hoge beschikbaarheid of meerdere instanties is een database nodig (zie “Nog niet gebouwd”).
- Standaard draait de container als niet-root met enkel `/data` schrijfbaar (`Dockerfile`, `docker-compose.example.yml`).

## Aanmelden en rollen
| Wie | Hoe | Rechten |
|---|---|---|
| Medewerker gemeente | **SSO via OpenID Connect** (Microsoft Entra ID/Azure AD, ADFS, Keycloak, Okta) of wachtwoord | Eigenaar of gemeente-rol: alles voor eigen gemeente |
| Aannemer | Uitnodiging door de gemeente + eigen wachtwoord | Enkel toegewezen werven (updates, planning), geen contactgegevens van inwoners |
| Inwoner | Geen account | Eigen gegevens staan op het toestel |

**SSO instellen** (door de eigenaar, `Beheer → Website & instellingen → Eenmalige aanmelding`):
1. Registreer bij de identiteitsprovider een *web*-applicatie met de getoonde **redirect-URI** (`https://<host>/api/auth/sso/callback`).
2. Vul issuer, client-ID en toegestane e-maildomeinen in. Zet het client-secret als **omgevingsvariabele** op de server (bv. `OIDC_GRIMBERGEN_SECRET`) en vul alleen de *naam* in. Het secret staat nooit in de database.
3. Optioneel: automatisch accounts aanmaken (rol gemeente, nooit eigenaar) en SSO verplichten (wachtwoord uit voor die domeinen; **de eigenaar houdt een noodtoegang**).

Technisch: authorization code flow met PKCE (S256), `state` en `nonce`, strikte controle van handtekening (RS256/ES256), issuer, audience en geldigheid. MFA, wachtwoordbeleid en het intrekken van toegang bij uitdiensttreding regel je in de identiteitsprovider. Het is bewust niet opnieuw uitgevonden. *Getest met een nagebootste provider; nog niet tegen een echte Entra/ADFS-tenant. Plan een proefaansluiting.*

## Beveiliging (ingebouwd)
- Wachtwoorden: scrypt + salt. Sessies: willekeurige tokens (enkel de hash wordt bewaard), cookie `HttpOnly; SameSite=Strict` (+ `Secure` achter HTTPS), 14 dagen, direct ingetrokken bij deactiveren of wachtwoordwijziging.
- Brute-force- en misbruikremmen: aanmelden, wachtwoord vergeten, nieuwsbrief, push, berichten.
- CSRF: JSON-only + Origin-controle + SameSite. Strikte **CSP** (`script-src 'self'`, geen inline scripts), `frame-ancestors` per gemeente, `nosniff`, referrer-policy.
- Alle invoer wordt gevalideerd en uitvoer geëscaped (ook in e-mails). Push-endpoints worden beperkt tot bekende pushdiensten (SSRF-bescherming).
- **Activiteitenlogboek** (wie deed wat, wanneer; CSV-export) in het beheer. Geen wachtwoorden of tokens in het logboek.
- Elke bouwsteen heeft tests, waaronder aanvalsscenario's (vervalste tokens, verkeerde nonce/audience, SSRF, HTML-injectie, CSV-injectie). Zie `test/`. Er is **geen** externe penetratietest uitgevoerd; plan er een.

## Hosting en netwerk
- Plaats een reverse proxy met **HTTPS/TLS** voor de container (nginx, Traefik, Caddy of de bestaande load balancer). Zet `PUBLIC_URL`, en `TRUST_PROXY=1` enkel als de proxy `X-Forwarded-For` betrouwbaar invult (anders tellen alle inwoners als één IP voor de remmen).
- Uitgaande verbindingen: SMTP-server (of een mailrelay van de gemeente), de identiteitsprovider (SSO), pushdiensten van Google/Mozilla/Apple/Microsoft, en door de **browser** van de inwoner: OpenStreetMap (kaarttegels, adres opzoeken) en de publieke OSRM-server (routes). Voor productie: eigen instanties of een leverancier met verwerkersovereenkomst.
- **Health check:** `GET /api/health`. **Back-up:** het bestand `/data/db.json` (bevat accounts, werven, berichten, abonnees). Maak versleutelde back-ups en test het terugzetten.

## Omgevingsvariabelen
| Variabele | Betekenis |
|---|---|
| `PORT`, `DATA_FILE`, `NODE_ENV=production` | Basis; in productie geen demo-accounts |
| `PUBLIC_URL` | Publieke basis-URL (voor links in mails, SSO-redirect) |
| `TRUST_PROXY=1` | Vertrouw `X-Forwarded-For` van de proxy |
| `RETENTION_DAYS` | Bewaartermijn gesloten gesprekken (standaard 365) |
| `MAIL_TRANSPORT=smtp`, `SMTP_HOST/PORT/SECURE/USER/PASS`, `MAIL_FROM` | Uitgaande e-mail |
| `VAPID_CONTACT` | Contactadres in de pushberichten (verplicht aanbevolen) |
| `PUSH_HOSTS` | Extra toegelaten push-hosts (komma-gescheiden), zelden nodig |
| `OIDC_<NAAM>_SECRET` | Client-secrets voor SSO (naam vrij te kiezen in het beheer) |

## Gegevensbescherming (AVG)
| Gegeven | Waar | Bewaartermijn |
|---|---|---|
| Adres en routes van inwoners | Enkel op het toestel | Tot de inwoner ze verwijdert |
| Pushabonnement | Server: endpoint, sleutels, **lijst werf-id's** (geen locatie) | Tot afmelden of tot de pushdienst het abonnement als verlopen meldt |
| Vragen/feedback + optioneel e-mail | Server | Gesloten gesprekken na `RETENTION_DAYS`; verwijderbaar door de gemeente |
| Nieuwsbriefabonnee (e-mail, voorkeuren) | Server | Tot afmelden; dubbele opt-in; verwijderbaar op verzoek |
| Accounts medewerkers/aannemers | Server | Zolang actief; deactiveren kan |
| Logboek | Server | Laatste 5000 acties |

Aandachtspunten voor de DPO: verwerkersovereenkomst met de hostingpartij en eventueel de mailprovider; verwerkingsregister; **DPIA** (nuttig vanwege locatiegerelateerde meldingen, ook al blijft de locatie op het toestel); privacyverklaring (vermeld OpenStreetMap/OSRM en pushdiensten van Google, Apple, Mozilla, Microsoft); de tekst bij de toestemming voor e-mail en nieuwsbrief.

## Toegankelijkheid
Overheden moeten voldoen aan EN 301 549 (WCAG 2.1 AA). De interface gebruikt echte labels, toetsenbordbereikbare knoppen, voldoende contrast en kleur nooit als enige informatiedrager (altijd icoon + tekst). **Er is nog geen formele toegankelijkheidsaudit en geen toegankelijkheidsverklaring**; plan beide.

## Nog niet gebouwd
- Database (PostgreSQL) i.p.v. JSON-bestand; meerdere instanties/hoge beschikbaarheid.
- SAML 2.0 (OIDC dekt Entra, ADFS ≥ 2016, Keycloak, Okta); SCIM-provisioning.
- Import uit GIPOD; Google-Maps-/Geopunt-adreszoeker (zie `docs/INTEGRATIE.md`).
- Native iOS/Android-apps en Android Auto (zie `docs/MOBILE.md`).
