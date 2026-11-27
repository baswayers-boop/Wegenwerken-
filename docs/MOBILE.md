# Android, iOS en Android Auto

## Wat er nu is
De inwoners-app (`/g/<gemeente>`) is een **PWA**: installeerbaar op Android (Chrome: "Toevoegen aan startscherm") en iPhone (Safari: "Zet op beginscherm"), met eigen icoon, volledig scherm en offline app-shell. Dat werkt vandaag, zonder app store.

## Winkel-apps (Android + iOS) – aanpak
Dezelfde code verpak je als native app met [Capacitor](https://capacitorjs.com). Zo houd je één codebasis.

```bash
cd mobile
npm init -y && npm i @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios @capacitor/push-notifications
cp capacitor.config.example.json capacitor.config.json   # pas appId en server.url aan
npx cap add android && npx cap add ios
npx cap sync && npx cap open android   # of: npx cap open ios
```

Belangrijk om te weten:
- De app praat met `/api/...` op jouw server; daarom laadt de config de **gehoste** app (`server.url`) in plaats van een gebundelde kopie.
- **Apple** weigert apps die enkel een website tonen (richtlijn 4.2). Je hebt echt native meerwaarde nodig: **push-meldingen** (APNs) en eventueel locatie. Plan die in vóór je indient.
- **Push op de achtergrond** is dé reden voor een store-app: Android via Firebase Cloud Messaging, iOS via APNs. De server heeft daar nog een eindpunt voor nodig (toestel registreren met een geohash/zone in plaats van exacte locatie, zodat de privacybelofte blijft gelden). Dit is **nog niet gebouwd**.
- Een Apple Developer-account (99 USD/jaar) en Google Play-account (25 USD eenmalig) zijn nodig; builds voor iOS vereisen een Mac met Xcode. Dit kon niet in deze omgeving gebouwd of getest worden.

## Android Auto (en Apple CarPlay)
**Een webapp of Capacitor-app kan niet op Android Auto of CarPlay draaien.** Beide platformen laten enkel apps toe die gebouwd zijn met hun eigen sjablonen (Android: *Car App Library*; Apple: *CarPlay framework*) én in een door hen goedgekeurde categorie vallen (navigatie, parkeren, laden, enz.). "Wegenwerken-info" is geen standaardcategorie; een eigen auto-app vraagt dus een apart native project en een goedkeuring van Google/Apple. Dat is realistisch pas een latere fase.

**De snelste weg naar de auto is via navigatie-apps die al in de auto zitten:**
1. **Waze for Cities** (gratis voor overheden): de gemeente levert afsluitingen aan via een CIFS-feed. Die staat klaar op `/api/g/<slug>/cifs` (volledige afsluitingen). Waze toont ze dan aan bestuurders, ook op Android Auto en CarPlay.
   *Let op:* het feedformaat is opgesteld volgens de publiek beschikbare CIFS-specificatie, maar nog **niet gevalideerd bij Waze**. Meld de feed aan via het Waze for Cities-programma en pas aan waar hun validator dat vraagt.
2. **Open verkeersdata** (in België o.a. GIPOD/Verkeerscentrum; in Nederland NDW, DATEX II): publiceer de werven daar, zodat Google Maps, TomTom en HERE ze meenemen.
3. Pas later: een **eigen auto-app** (Car App Library) die dagelijkse hinder op je vaste route toont.
