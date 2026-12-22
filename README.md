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
| Gebouwhoogte | In Vlaanderen gemeten uit lidar (oppervlaktemodel min terreinmodel, 90e percentiel), elders uit OpenStreetMap |
| Eigen gebouwen | IFC, GLB/glTF, OBJ + MTL, DAE, FBX, STL, PLY, 3DS, 3MF, CityJSON, CityGML |
| Geowebservices | WMS, WMTS, WFS, OGC API Features, ArcGIS REST, XYZ. WFS-vlakken kunnen in 3D op basis van een hoogteveld |
| Kaartbestanden | GeoJSON en shapefile (zip) |
| Analyse | Helling, oriëntatie, kromming, ruwheid, relatieve ligging, natheidsindex, laagtes, afstroming, afstroomgebied, waterpeil, zonuren |
| Zichten | Perspectief, axonometrie, plan, snede, lagen uiteen |
| Export | GLB, OBJ, STL, DXF, SVG, GeoTIFF, GeoJSON, PNG, laser-SVG |

Modellen met Lambert 72, Lambert 2008, UTM 31N of RD-coördinaten, of een IFC met `IfcMapConversion`, komen vanzelf op hun plaats.

## Beperkingen

- Een dienst moet oproepen vanuit de browser toelaten (CORS). Een `http://`-dienst werkt niet op een `https://`-site.
- `.skp`, `.dwg` en `.rvt` zijn niet leesbaar in een browser. Exporteer naar GLB, IFC, DAE of OBJ.
- Buiten Vlaanderen zijn gebouwhoogtes uit OpenStreetMap vaak geschat; de app vermeldt het aandeel. Gebouwen van na de lidarvlucht van DHMV II krijgen in Vlaanderen ook een geschatte hoogte.
- Waterpeil en afstroming zijn vereenvoudigd: duikers, riolering en dijken zijn niet meegerekend.
- Antwoordt OpenStreetMap (Overpass) niet, dan toont de app in Vlaanderen gebouwen, wegbaan en water uit het GRB. Bomen en groen ontbreken dan. De publieke servers van OpenStreetMap, Nominatim en Overpass zijn bedoeld voor beperkt gebruik. Voorzie eigen diensten bij veel bezoekers.

## Testen

```bash
npm test
```

```bash
npm run build && npm run test:e2e
```

De browsertest vereist Playwright en gebruikt nagebootste kaartdiensten.
