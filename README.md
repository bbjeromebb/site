# Terreinmodel

Webapp die van elk gebied (200 m tot 6 km) een 3D-terreinmodel maakt, met eigen gebouwen en geowebservices. Alles draait in de browser; er is geen server of account nodig.

## Starten

```bash
npm install
```

```bash
npm run dev
```

`npm run build` maakt een statische site in `dist/`, geschikt voor elke webhosting.

## Functies

| Onderdeel | Inhoud |
| --- | --- |
| Hoogte | Digitaal Hoogtemodel Vlaanderen II via WCS, wereldwijde terugval (Terrain Tiles), eigen WCS of GeoTIFF |
| Gebouwen, wegen en water | In Vlaanderen uit het GRB en het Wegenregister, daarbuiten uit OpenStreetMap; ook te kiezen in Context |
| Bomen en groen | In Vlaanderen uit de Groenkaart 2024, met boomhoogte uit lidar |
| Bomen verbergen | Klik op een boom om die te verbergen, of enkel in een variant te rooien; ook bewaard in project en gedeelde link |
| Adres | Klik op een GRB-gebouw toont de adressen in dat gebouw |
| Gebouwhoogte | In Vlaanderen gemeten uit lidar (oppervlaktemodel min terreinmodel, 90e percentiel), elders uit OpenStreetMap |
| Eigen gebouwen | IFC, GLB/glTF, OBJ + MTL, DAE, FBX, STL, PLY, 3DS, 3MF, CityJSON, CityGML |
| Bouwvolumes | Grondvlak tekenen op het terrein, met bouwlagen, plat dak, zadeldak, schilddak of lessenaarsdak. Verschuiven, draaien, en kopiëren met een klik op de nieuwe plek |
| Varianten | Bestaande toestand en eigen varianten naast elkaar met een schuiflijn. Bestaande gebouwen slopen per variant |
| Afstandszones | Zone rond een punt, object, lijn, vlak of volledige laag, met telling van gebouwen en objecten |
| Meten en notities | Afstand, hoogteverschil, oppervlakte en tekst in het model |
| Standpunten | Camerastand met datum, uur, snede en variant bewaren en afspelen als presentatie |
| Geowebservices | WMS, WMTS, WFS, OGC API Features, ArcGIS REST, XYZ. WFS-vlakken kunnen in 3D op basis van een hoogteveld |
| Kaartlagen per thema | 69 Vlaamse lagen met één klik: plannen, water, bodem, erfgoed, natuur, historische kaarten, luchtfoto's |
| Zoeken op trefwoord | Datasets met een kaartdienst uit de catalogus achter de Vlaamse datavindplaats, als kaartbeeld of als vector |
| Eigen lijst en laagsets | Lagen merken met een ster, vaste combinaties bewaren en delen via een link |
| Tijdreis | Historische kaarten en luchtfoto's van 1571 tot nu op het reliëf, met tijdlijn, afspelen en een schuiflijn tussen twee periodes |
| Ruimtelijke doorlichting | Oppervlakte en aandeel per zone voor het terrein, kadastrale percelen, een getekend gebied of een vlak uit een kaartlaag. Rapport als afdruk, HTML en CSV |
| Kaartbestanden | GeoJSON en shapefile (zip) |
| Analyse | Helling, oriëntatie, kromming, ruwheid, relatieve ligging, natheidsindex, laagtes, afstroming, afstroomgebied, waterpeil, zonuren |
| Zichten | Perspectief, axonometrie, plan, snede, lagen uiteen |
| Vrije snede | Zelf een lijn A-B trekken in het plan, ze evenwijdig verschuiven en van beide kanten bekijken |
| Export | GLB, OBJ, STL, DXF, SVG, GeoTIFF, GeoJSON, PNG, laser-SVG |
| Export per kaartlaag | Elke toegevoegde laag apart naar DXF (Lambert 72) of pdf (A4 of A3 op schaal, met schaalbalk, bron en legende) |
| Beeld delen | Link die camera, lagen, stijl, zon, analyse, variant en metingen overneemt, zonder server |

## Indeling van het scherm

| Plaats | Inhoud |
| --- | --- |
| Links, Context | Eigen 3D-gebouwen, terrein, gebouwen, wegen en groen, geowebservices |
| Links, Weergave | Stijl, verticale schaal, lagen uiteen, standpunten en presentatie |
| Links, Meten | Afstandszones, meten en notities |
| Links, Ontwerp | Bouwvolumes en varianten |
| Links, Analyse | Terreinanalyse met waterpeil, zon en schaduw, ruimtelijke doorlichting |
| Links, Tijdreis | Historische kaarten en luchtfoto's |
| Rechts, inklapbaar | Selectie, gebiedsrapport en rapport van de ruimtelijke doorlichting |

De app onthoudt in de browser welke panelen open staan. Op een smal scherm staan de onderdelen onderaan en delen het linkerpaneel en het rapport dezelfde plek.

Modellen met Lambert 72, Lambert 2008, UTM 31N of RD-coördinaten, of een IFC met `IfcMapConversion`, komen vanzelf op hun plaats.

## Beperkingen

- Een dienst moet oproepen vanuit de browser toelaten (CORS). Een `http://`-dienst werkt niet op een `https://`-site.
- `.skp`, `.dwg` en `.rvt` zijn niet leesbaar in een browser. Exporteer naar GLB, IFC, DAE of OBJ.
- Buiten Vlaanderen zijn gebouwhoogtes uit OpenStreetMap vaak geschat; de app vermeldt het aandeel. Gebouwen van na de lidarvlucht van DHMV II krijgen in Vlaanderen ook een geschatte hoogte.
- Waterpeil en afstroming zijn vereenvoudigd: duikers, riolering en dijken zijn niet meegerekend.
- Met OpenStreetMap als bron toont de app in Vlaanderen eerst het GRB en haalt ze OpenStreetMap (Overpass) op de achtergrond op. Lukt dat niet, dan blijft het GRB staan en ontbreken bomen en groen. De app probeert het nog twee keer en bewaart geslaagde gebieden dertig dagen in de browser. De publieke servers van OpenStreetMap, Nominatim en Overpass zijn bedoeld voor beperkt gebruik. Voorzie eigen diensten bij veel bezoekers.

## Bronnen van gebouwen, wegen en groen

| Onderdeel | Vlaamse bronnen (standaard in Vlaanderen) |
| --- | --- |
| Gebouwen, wegbaan, water, sporen | GRB, Digitaal Vlaanderen (`GBG`, `WBN`, `WTZ`, `WRL`) |
| Wegassen en paden | Wegenregister, via het GRB (`Wegsegment`), enkel wegen in gebruik |
| Groen | Groenkaart Vlaanderen 2024, Agentschap voor Natuur en Bos, raster van 1 m |
| Boomhoogte | DHMV II, oppervlak min maaiveld, vlucht 2013-2015 |

- Een boom in het model is een afgeleide plaats, geen ingemeten boom. De app zet er een op elke top in de lidar binnen hoog groen (hoger dan 3 m) en vult de rest op. In dicht bos klopt het aantal bomen dus niet.
- De lidar is ouder dan de Groenkaart. Bomen die sindsdien groeiden, krijgen een geschatte hoogte van 5 tot 9 m; gemeten bomen kunnen nu hoger zijn. Het paneel toont beide aantallen.
- Een verborgen boom wordt herkend aan zijn plaats. In een ander kader kan een boom iets verschuiven; de app neemt dan de dichtste binnen 2 m.
- Boven 6000 bomen staat een boom met een grotere kruin voor een groepje.
- Aan de grens vult OpenStreetMap enkel het deel aan dat de Groenkaart niet indeelt. In Brussel en buiten Vlaanderen is OpenStreetMap de enige bron.
- Antwoordt het GRB niet, dan neemt OpenStreetMap over. Antwoordt de Groenkaart niet, dan blijven gebouwen en wegen staan en volgt er een nieuwe poging.
- Projecten en links van voor deze keuze blijven op OpenStreetMap als ze gebouwen daaruit verbergen of aanpassen.

## Ruimtelijke doorlichting

- Werkt enkel in Vlaanderen. Bronnen: Mercator (Departement Omgeving, Onroerend Erfgoed, Natuur en Bos), DOV, VMM en het GRB. De lijst staat in `src/screening/themes.ts`.
- Het resultaat is louter informatief. De app bepaalt niet welk plan juridisch geldt: een RUP of BPA kan het gewestplan vervangen.
- RUP-lagen bevatten ook plannen in opmaak en vernietigde plannen. De fase staat daarom bij elk plan.
- Een laag die niet of onvolledig binnenkomt, staat apart als "Niet opgehaald" en telt niet als "niets gevonden".
- Oppervlaktes zijn berekend in Lambert 72. Binnen een laag kunnen vlakken elkaar overlappen, waardoor de som boven 100% kan uitkomen.

## Catalogus en laagsets

- De app zoekt in `metadata.vlaanderen.be` (Digitaal Vlaanderen) en toont enkel datasets met een WMS, WMTS, WFS of OGC API. Een dienst in de catalogus laat niet altijd oproepen vanuit de browser toe.
- De laag wordt uit de dienst zelf gelezen. Noemt de fiche een laag die de dienst niet kent, dan kies je zelf uit de lijst.
- De eigen lijst en de laagsets staan in de browser (localStorage), niet op een server.
- Een gedeelde link bevat de volledige set achter `#lagen=`. De ontvanger ziet eerst welke lagen en servers erin zitten. Opgeladen bestanden en gebouwen gaan niet mee; gebruik daarvoor een projectbestand.

## Ontwerp en varianten

- Volumes, varianten, zones, metingen en standpunten staan in de browser (localStorage) en gaan mee in het projectbestand. Ze houden hun geografische plek als je het gebied verschuift.
- Een volume is een schets. De app toetst het niet aan voorschriften en zet "schets" bij het beeld, ook in een PNG.
- De bouwdiepte telt haaks op de voorgevel, de bouwbreedte erlangs. De voorgevel is de eerst getekende zijde; je kunt een andere kiezen. Een vrije vorm rekt in haar geheel mee.
- De vloeroppervlakte is grondvlak maal bouwlagen, zonder zolder of kelder.
- Een opgeladen model hoort bij elke toestand, of bij een gekozen variant.
- De schuiflijn vergelijkt twee varianten of twee periodes, niet allebei tegelijk. Een historische kaart kan wel onder twee varianten liggen.
- Een export (GLB, OBJ, STL, DXF, SVG, GeoJSON) bevat de variant links van de schuiflijn. Metingen, notities en opschriften van zones gaan enkel mee in een PNG.
- Een eigen snedelijn blijft op haar plek liggen en gaat mee in het projectbestand, een gedeelde link en een standpunt in snede. De snede loopt door het hele model; het zicht zoomt in op het stuk tussen A en B. Gebouwen zijn hol: enkel het terrein krijgt een gevuld snijvlak.
- Afstandszones zijn gemeten in vogelvlucht. Een gebouw telt mee zodra een deel ervan in de zone ligt. Wat buiten het model valt, is niet geteld.
- Een zone rond een laag neemt de objecten van dat moment over en volgt latere wijzigingen in de laag niet.
- Meten gebeurt in een lokale projectie rond het midden van het gebied, met een afwijking onder 0,1% tegenover Lambert 72.

## Kaartlagen exporteren

- Een vectorlaag (WFS, OGC API, ArcGIS, bestand) wordt een DXF met lijnen, vlakken en punten op hoogte 0. Objecten die het gebied raken, blijven volledig.
- Een kaartbeeld (WMS, WMTS, XYZ) bevat geen lijnen. De export is dan een zip met een DXF, het beeld als PNG en een wereldbestand. Pak alles uit in dezelfde map.
- De pdf vraagt een legende met enkel de klassen in het gebied (GeoServer, `hideEmptyRules`). Toont de legende van Mercator enkel codes, zoals bij het gewestplan, dan haalt de app de namen bij de objecten zelf (`src/services/legend.ts`). Andere legendes staan er zoals de bron ze levert.
- De DXF's zijn gecontroleerd met ezdxf, niet met AutoCAD zelf.

## Beeld delen

- Alle gegevens staan in de link, achter `#zicht=`. De browser stuurt dat deel niet naar de server. Wie de link heeft, kan alles lezen, en een link is niet in te trekken.
- Kaartlagen komen bij het openen opnieuw van hun dienst. Wijzigt de dienst, dan wijzigt het beeld mee. De link bewaart de bron van gebouwen, wegen en groen. Met de Vlaamse bronnen is OpenStreetMap enkel nodig buiten Vlaanderen. Voor een vast beeld is er de PNG.
- Opgeladen 3D-modellen en een eigen GeoTIFF gaan niet mee, een kaartbestand enkel als het klein genoeg is. De app meldt wat ontbreekt; het projectbestand bevat wel alles.
- Een gedeeld beeld overschrijft het eigen werk van de ontvanger niet, tenzij die op "Overnemen" klikt.
- Verwijst een link naar een onbekende kaartdienst, dan vraagt de app eerst toestemming.

## Tijdreis

- Werkt enkel in Vlaanderen. Bron: Digitaal Vlaanderen (historische cartografie, orthofoto's). De lijst staat in `src/time/periods.ts`; voeg daar een nieuwe jaargang toe.
- Kaarten die het gebied niet dekken, vallen weg na een kleine proefopname.
- Het reliëf blijft dat van vandaag. Historische kaarten zijn achteraf ingepast, dus de ligging kan merkbaar afwijken.
- Een bewaard beeld (PNG) krijgt de periode en de bron. Een 3D-export (GLB) neemt de linkse kaart mee, samen met de gebouwen van vandaag.

## Testen

```bash
npm test
```

```bash
npm run build && npm run test:e2e
```

De browsertest vereist Playwright en gebruikt nagebootste kaartdiensten.
