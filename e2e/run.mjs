// Browsertest: echte rendering, nagebootste kaartdiensten. Vereist `npm run build` en Playwright.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { preview } from 'vite';
import * as fx from './fixtures.mjs';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(`${process.env.NODE_PATH?.split(':')[0] ?? '/opt/node22/lib/node_modules'}/playwright`)); }
const out = new URL('./output/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const server = await preview({ preview: { port: 4179, strictPort: false }, logLevel: 'error' });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const failures = [];
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FOUT'} ${name}${detail !== '' ? ` (${detail})` : ''}`); if (!ok) failures.push(name); };

async function openPage(options = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...options });
  const seen = [];
  page.on('pageerror', (e) => check('geen scriptfout', false, e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) check('geen consolefout', false, m.text().slice(0, 300)); });
  const cors = { 'access-control-allow-origin': '*' };
  await page.route((u) => !u.href.startsWith(base) && !/^(blob|data):/.test(u.href), async (route) => {
    const u = new URL(route.request().url()), q = Object.fromEntries([...u.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
    seen.push(u.href);
    const reply = (contentType, body) => route.fulfill({ contentType, body, headers: cors });
    if (u.host === 'tile.openstreetmap.org') return reply('image/png', fx.png(256, 256, (x, y) => (x < 0.01 || y < 0.01 ? [200, 200, 195, 255] : [235, 235, 230, 255])));
    if (u.host.includes('overpass') && options.osmDown?.()) return reply('application/xhtml+xml', '<?xml version="1.0"?><html><body><p><strong>Error</strong>: runtime error: The server is probably too busy to handle your request.</p></body></html>');
    if (u.host.includes('overpass')) return reply('application/json', fx.overpass());
    if (u.pathname.includes('el-dsm')) return options.noWcs ? route.fulfill({ status: 503, headers: cors }) : reply('image/tiff', fx.geotiff(+q.width, +q.height, q.bbox.split(',').map(Number), 9));
    if (u.pathname.includes('el-dtm')) return options.noWcs ? route.fulfill({ status: 503, headers: cors }) : reply('image/tiff', fx.geotiff(+q.width, +q.height, q.bbox.split(',').map(Number)));
    if (u.host === 'dienst.test' && q.service === 'WMS') {
      if (q.request === 'GetCapabilities') return reply('text/xml', fx.wmsCaps);
      if (q.request === 'GetFeatureInfo') return reply('text/html', '<html><body><table><tr><td>zone</td><td>Woongebied</td></tr></table><script>window.gehackt=1</script></body></html>');
      return reply('image/png', fx.png(512, 512, (x, y) => (Math.floor(x * 8) + Math.floor(y * 8)) % 2 ? [220, 90, 60, 150] : [60, 120, 200, 150]));
    }
    if (u.host === 'metadata.vlaanderen.be') return reply('application/json', fx.catalog(route.request().postData() ?? ''));
    if (/mercator|dov\.vlaanderen|waterinfo/.test(u.host) || (u.pathname.includes('/GRB/wfs') && /ADP|GBG/.test(q.typenames ?? '') && options.screening)) {
      const name = q.typenames ?? u.pathname;
      if (q.request === 'GetMap') return reply('image/png', fx.png(64, 64, () => [200, 40, 90, 120]));
      if (name.includes('ps_ven') && options.screening?.fail) return route.fulfill({ status: 500, headers: cors });
      return reply('application/json', fx.zones(name));
    }
    if (/histcart|OKZ|OMW/.test(u.pathname)) {
      if (options.eraDown?.(q.layers)) return route.fulfill({ status: 404, headers: cors });
      return reply('image/png', fx.period(q.layers));
    }
    if (u.pathname.includes('/GRB/wfs')) return reply('application/json', fx.wfsData());
    if (u.host === 'dienst.test' && q.service === 'WFS') return q.request === 'GetCapabilities' ? reply('text/xml', fx.wfsCaps) : reply('application/json', fx.wfsData());
    if (u.host === 's3.amazonaws.com') return reply('image/png', fx.png(256, 256, (x, y) => [128, 15 + Math.floor(x * 8 + y * 4), 0, 255]));
    return route.abort();
  });
  await page.goto(`${base}${options.hash ?? ''}`);
  return { page, seen };
}
const idle = (page) => page.waitForFunction(() => document.querySelector('.busy').hidden && document.querySelectorAll('.right .facts dd').length > 0, null, { timeout: 60000 });
const fact = (page, name) => page.evaluate((n) => { const dt = [...document.querySelectorAll('.right dt')].find((d) => d.textContent === n); return dt?.nextElementSibling.textContent; }, name);

async function main() {
  const { page, seen } = await openPage();
  await page.screenshot({ path: `${out}1-kaart.png` });
  await page.getByRole('button', { name: 'Maak 3D-model' }).click();
  await idle(page);
  check('hoogte uit WCS', /^1\d,\d tot 3\d,\d m$/.test(await fact(page, 'Hoogte')), await fact(page, 'Hoogte'));
  check('gebouwen uit OSM', Number(await fact(page, 'Gebouwen')) > 50, await fact(page, 'Gebouwen'));
  check('gebouwhoogte gemeten uit DSM', (await fact(page, 'Hoogte geschat')) === '0%');
  check('WCS-vraag klopt', seen.some((u) => u.includes('EL.GridCoverage.DTM') && u.includes('WIDTH=1010')));
  await page.waitForTimeout(600); await page.screenshot({ path: `${out}2-model.png` });

  for (const [service, title] of [['WMS', 'Testraster Lambert 72'], ['WFS', 'Testgebouwen 3D']]) {
    await page.getByRole('button', { name: 'Dienst toevoegen' }).click();
    await page.getByLabel('Adres van de dienst').fill(`https://dienst.test/ows?service=${service}`);
    check(`${service} herkend`, (await page.getByLabel('Type dienst').inputValue()) === service.toLowerCase());
    await page.getByRole('button', { name: 'Lagen ophalen' }).click();
    await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
    await page.getByRole('button', { name: 'Sluiten', exact: true }).click();
    await page.locator('.layer.ready', { hasText: title }).waitFor({ timeout: 20000 });
  }
  check('WMS vraagt Lambert 72', seen.some((u) => u.includes('REQUEST=GetMap') && u.includes('CRS=EPSG%3A31370')));
  check('OSM-gebouwen uitgezet na gebouwenlaag', Number(await fact(page, 'Gebouwen')) === 2);
  await page.locator('summary', { hasText: 'Omgeving uit' }).click(); await page.getByLabel('Gebouwen', { exact: true }).check();
  check('hoogteveld herkend', (await page.locator('.layer', { hasText: 'Testgebouwen' }).getByLabel('Hoogteveld').inputValue()) === 'HN_P99');

  await page.setInputFiles('#files', [{ name: 'blok.obj', mimeType: 'text/plain', buffer: Buffer.from(fx.obj()) }]);
  await page.getByRole('heading', { name: 'blok' }).waitFor();
  const size = await page.locator('.right p.muted').first().textContent();
  check('OBJ: assen en maten', size.includes('20,0 × 12,0 m, 15,0 m hoog'), size);
  const [ex, ey] = fx.lambert(-150, 120), X = Number(await page.getByLabel('X, Lambert 72').inputValue()), Y = Number(await page.getByLabel('Y, Lambert 72').inputValue());
  check('OBJ op Lambertcoördinaten', Math.abs(X - ex - 10) < 0.1 && Math.abs(Y - ey - 6) < 0.1, `${X} ${Y}`);
  await page.setInputFiles('#files', [{ name: 'huis.ifc', mimeType: 'text/plain', buffer: Buffer.from(fx.ifc()) }]);
  await page.getByRole('heading', { name: 'huis' }).waitFor({ timeout: 30000 });
  const ifcSize = await page.locator('.right p.muted').first().textContent();
  check('IFC: maten', ifcSize.includes('12,0 × 8,0 m, 10,0 m hoog'), ifcSize);
  const [ix, iy] = fx.lambert(60, 150), IX = Number(await page.getByLabel('X, Lambert 72').inputValue()), IY = Number(await page.getByLabel('Y, Lambert 72').inputValue());
  check('IFC via IfcMapConversion', Math.abs(IX - ix - 6) < 0.1 && Math.abs(IY - iy - 4) < 0.1, `${IX} ${IY}`);
  await page.waitForTimeout(500); await page.screenshot({ path: `${out}3-lagen-modellen.png` });
  await page.getByRole('button', { name: 'Selectie sluiten' }).click();

  await page.getByRole('button', { name: 'Plan' }).click(); await page.waitForTimeout(400);
  const c = await page.locator('#scene canvas').boundingBox();
  await page.mouse.click(c.x + c.width / 2 + 90, c.y + c.height / 2 + 120);
  await page.locator('.feature pre').waitFor();
  check('GetFeatureInfo als tekst', (await page.locator('.feature pre').textContent()) === 'zone: Woongebied' && !(await page.evaluate(() => window.gehackt)));
  await page.screenshot({ path: `${out}4-plan.png` });

  const names = { GLB: 'glTF', DXF: '  0', GeoTIFF: 'II', STL: '', 'Laser-SVG': '<?xml', SVG: '<?xml', GeoJSON: '{"type":"FeatureCollection"', OBJ: '', PNG: '' };
  await page.getByRole('button', { name: 'Downloaden' }).click();
  await page.screenshot({ path: `${out}5-download.png` });
  let glb;
  for (const name of Object.keys(names)) {
    const wait = page.waitForEvent('download', { timeout: 30000 });
    await page.locator('dialog').getByRole('button', { name, exact: true }).click();
    const file = await (await wait).path(), data = readFileSync(file);
    if (name === 'GLB') glb = data;
    check(`export ${name}`, data.length > 500 && (name === 'DXF' ? data.toString('latin1', 0, 12).startsWith('0\r\nSECTION') : name === 'GeoTIFF' ? /^(II|MM)/.test(data.toString('latin1', 0, 2)) : data.toString('latin1', 0, 40).startsWith(names[name])), `${Math.round(data.length / 1024)} kB`);
  }
  await page.getByRole('button', { name: 'Sluiten', exact: true }).click();
  await page.setInputFiles('#files', [{ name: 'terug.glb', mimeType: 'model/gltf-binary', buffer: glb }]);
  await page.getByRole('heading', { name: 'terug' }).waitFor({ timeout: 30000 });
  check('GLB opnieuw ingelezen', (await page.locator('.right p.muted').first().textContent()).includes('1.000,0 × 1.000,0 m'));
  await page.getByRole('button', { name: 'Verwijderen', exact: true }).last().click();

  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Project bewaren' }).click();
  const project = readFileSync(await (await wait).path());
  const fresh = await openPage();
  await fresh.page.setInputFiles('#project', [{ name: 'p.json', mimeType: 'application/json', buffer: project }]);
  await fresh.page.locator('.list li', { hasText: 'huis' }).waitFor({ timeout: 40000 }); await idle(fresh.page);
  check('project heropend', (await fresh.page.locator('.list li').count()) === 2 && (await fresh.page.locator('.layer').count()) === 2);
  await fresh.page.close(); await page.close();
}

async function analysis() {
  const { page } = await openPage();
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  await page.locator('summary', { hasText: 'Analyse' }).click();
  for (const v of ['slope', 'aspect', 'curvature', 'roughness', 'position', 'wetness', 'ponding', 'sun']) {
    await page.getByLabel('Kaart op het terrein').selectOption(v);
    await page.waitForFunction(() => document.querySelector('.busy').hidden && !document.querySelector('.legend').hidden);
    await page.waitForTimeout(150);
    check(`analyse ${v}`, await page.locator('.legend').isVisible(), (await page.locator('.legend').textContent()).slice(0, 60));
  }
  await page.screenshot({ path: `${out}6-zonuren.png` });
  await page.getByLabel('Kaart op het terrein').selectOption('slope');
  await page.getByLabel('Afstroomlijnen').check(); await page.getByLabel('Waterpeil', { exact: true }).check();
  await page.getByText('gebouwen liggen onder dit peil').waitFor({ timeout: 5000 }); check('waterpeil telt', true);
  await page.getByLabel('Waterpeil', { exact: true }).uncheck();
  await page.getByRole('button', { name: 'Axo' }).click();
  await page.locator('#explode').evaluate((e) => { e.value = '1.5'; e.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(700); await page.screenshot({ path: `${out}7-uiteen.png` });
  await page.locator('#explode').evaluate((e) => { e.value = '0'; e.dispatchEvent(new Event('change')); });
  await page.getByRole('button', { name: 'Zonnebanen' }).click(); await page.getByRole('button', { name: 'Afstroming', exact: true }).click(); await page.getByRole('button', { name: 'Persp' }).click();
  await page.waitForTimeout(1500); await page.screenshot({ path: `${out}8-live.png` });
  await page.getByRole('button', { name: 'Snede' }).click(); await page.waitForTimeout(500); await page.screenshot({ path: `${out}9-snede.png` });
  await page.close();
}

async function fallback() {
  const { page } = await openPage({ noWcs: true });
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  check('terugval op wereldwijde hoogte', (await page.locator('.credits').textContent()).includes('Terrain Tiles'), await fact(page, 'Hoogte'));
  await page.close();
  let down = true;
  const reload = async (page) => {
    await page.getByText('Omgeving uit OpenStreetMap', { exact: true }).click();
    await page.getByRole('button', { name: 'OpenStreetMap opnieuw laden' }).click();
    await page.getByRole('button', { name: 'OpenStreetMap opnieuw laden' }).waitFor({ state: 'detached', timeout: 20000 }); await idle(page);
  };
  // In Vlaanderen neemt het GRB over, daarbuiten volgt een leesbare melding.
  for (const [plek, hash] of [['Vlaanderen', ''], ['Lyon', '#45.76000,4.83500,800']]) {
    down = true;
    const { page: p } = await openPage({ osmDown: () => down, hash });
    await p.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(p);
    const text = await p.locator('body').innerText();
    if (hash) check('storing OSM leesbaar gemeld', text.includes('overpass-api.de is overbelast.') && !text.includes('Unexpected token'));
    else check('GRB vervangt OSM bij storing', text.includes('uit het GRB') && Number(await fact(p, 'Gebouwen')) > 0 && (await p.locator('.credits').textContent()).includes('Referentiebestand'), await fact(p, 'Gebouwen'));
    down = false; await reload(p);
    check(`OSM opnieuw geladen, ${plek}`, (await p.locator('.credits').textContent()).includes('OpenStreetMap'), await fact(p, 'Gebouwen'));
    await p.close();
  }
  const phone = await openPage({ viewport: { width: 390, height: 844 } });
  await phone.page.screenshot({ path: `${out}10-gsm-kaart.png` });
  await phone.page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(phone.page); await phone.page.waitForTimeout(500);
  await phone.page.screenshot({ path: `${out}11-gsm-model.png` });
  await phone.page.close();
}

async function screening() {
  const state = { fail: true };
  const { page, seen } = await openPage({ screening: state });
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  await page.getByText('Ruimtelijke doorlichting', { exact: true }).click();
  await page.getByRole('button', { name: 'Doorlichting starten' }).click();
  const report = page.locator('dialog .report');
  await report.waitFor({ timeout: 30000 });
  const cells = (title) => report.locator('.theme', { has: page.getByRole('heading', { name: title, exact: true }) }).locator('tbody tr').allInnerTexts();
  const zone = await cells('Gewestplan, bestemming');
  check('zones met oppervlakte en aandeel', zone.length === 2 && /woongebieden/.test(zone[0]) && /51,0%/.test(zone[0]) && /49,0%/.test(zone[1]), zone.join(' / ').replace(/\s+/g, ' '));
  check('mislukte laag gemeld', /Niet opgehaald/.test(await report.innerText()) && /VEN- en IVON/.test(await report.locator('.failed').innerText()));
  await page.screenshot({ path: `${out}13-doorlichting.png` });
  state.fail = false;
  await page.getByRole('button', { name: 'Mislukte lagen opnieuw proberen' }).click();
  await report.locator('.failed').waitFor({ state: 'detached', timeout: 10000 });
  check('mislukte laag opnieuw opgehaald', true);
  for (const [knop, ext] of [['Tabel (CSV)', 'csv'], ['Rapport (HTML)', 'html']]) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: knop }).click()]);
    await d.saveAs(`${out}doorlichting.${ext}`);
    check(`${knop} gedownload`, d.suggestedFilename().endsWith(ext));
  }
  await page.getByRole('button', { name: 'Toon op het model' }).first().click();
  await page.getByRole('button', { name: 'Sluiten', exact: true }).click(); await idle(page);
  check('laag uit rapport op het model', seen.some((u) => /GetMap/.test(u) && /lu_gwp_gv/.test(u)));

  // Perceel aanklikken in planzicht: het midden van het terrein ligt in het testperceel.
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.locator('.left label.field:has(span:text-is("Gebied")) select').selectOption('parcels');
  const c = await page.locator('#scene canvas').boundingBox();
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await page.getByText('34022A0001/00_000').waitFor({ timeout: 10000 });
  await page.waitForTimeout(500); await page.screenshot({ path: `${out}14-perceel.png` });
  check('perceel gekozen', /Oppervlakte: 1\.600 m²/.test(await page.locator('.left').innerText()));
  await page.getByRole('button', { name: 'Doorlichting starten' }).click(); await report.waitFor();
  check('perceel ligt volledig in één zone', /100%/.test((await cells('Gewestplan, bestemming')).join()));
  await page.getByRole('button', { name: 'Sluiten', exact: true }).click();

  await page.locator('.left label.field:has(span:text-is("Gebied")) select').selectOption('draw');
  for (const [dx, dy] of [[-60, -60], [60, -60], [60, 60], [-60, 60]]) await page.mouse.click(c.x + c.width / 2 + dx, c.y + c.height / 2 + dy);
  await page.getByRole('button', { name: 'Grens sluiten' }).click();
  check('getekend gebied', (await page.locator('.left').innerText()).includes('Getekend gebied'));
  const project = page.waitForEvent('download'); await page.getByRole('button', { name: 'Project bewaren' }).click(); await (await project).saveAs(`${out}studie.json`);
  await page.locator('.left label.field:has(span:text-is("Gebied")) select').selectOption('all');
  await page.locator('input[type=file]').first().setInputFiles(`${out}studie.json`); await page.locator('.left').getByText('Getekend gebied').waitFor({ timeout: 15000 }).catch(() => {});
  check('gebied bewaard in project', (await page.locator('.left').innerText()).includes('Getekend gebied'), (await page.locator('.toasts').innerText().catch(() => '')).slice(0, 200));
  await page.close();
}

async function era() {
  let down = false;
  const { page, seen } = await openPage({ eraDown: (l) => down && /OMW/.test(l) });
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  // Gemiddelde kleur van een strook in het 3D-beeld (0 tot 1, van links naar rechts).
  const colour = (from, to) => page.evaluate(([a, b]) => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const src = document.querySelector('#scene canvas'), c = document.createElement('canvas'); c.width = c.height = 100;
    const g = c.getContext('2d'); g.drawImage(src, 0, 0, 100, 100);
    const d = g.getImageData(a * 100, 30, (b - a) * 100, 30).data, s = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k] / (d.length / 4);
    done(s.map(Math.round));
  }))), [from, to]);
  const green = ([r, g, b]) => g > r + 40 && g > b + 20, blue = ([r, , b]) => b > r + 40, neutral = ([r, g, b]) => Math.abs(r - g) < 25 && Math.abs(g - b) < 40;
  const tag = (side, text) => page.locator(`.${side}-tag`, { hasText: text }).waitFor({ timeout: 20000 });
  const before = await colour(0.3, 0.7);
  await page.getByText('Tijdreis', { exact: true }).click();
  await page.getByRole('button', { name: 'Tijdreis starten' }).click();
  await tag('left', 'Ferrariskaart'); await page.waitForTimeout(400);
  check('historische kaart op het terrein', neutral(before) && green(await colour(0.3, 0.7)), `${before} -> ${await colour(0.3, 0.7)}`);
  const range = page.getByLabel('Periode, tijdlijn');
  check('periodes zonder kaart weggelaten', (await range.getAttribute('max')) === '24', await range.getAttribute('max'));
  check('proefopname is klein', seen.some((u) => /LAYERS=pourbus/.test(u) && /WIDTH=9\d/.test(u)) && !seen.some((u) => /LAYERS=pourbus/.test(u) && /WIDTH=\d{4}/.test(u)));
  check('bron vermeld', /Ferrariskaart, 1771-1778, Digitaal Vlaanderen/.test(await page.locator('.credits').innerText()));

  await page.getByLabel('Twee periodes vergelijken').check(); await page.waitForTimeout(800);
  const halves = [await colour(0.2, 0.45), await colour(0.55, 0.8)];
  check('links historisch, rechts vandaag', green(halves[0]) && neutral(halves[1]), halves.join(' / '));
  await page.screenshot({ path: `${out}15-tijdreis.png` });
  const grip = page.getByRole('slider', { name: 'Schuiflijn tussen twee periodes' }), g = await grip.boundingBox();
  await page.mouse.move(g.x + 20, g.y + 20); await page.mouse.down(); await page.mouse.move(g.x + 280, g.y + 20, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(400);
  check('schuiflijn versleept', green(await colour(0.55, 0.7)), `${await colour(0.55, 0.7)}`);
  await grip.press('PageDown'); await grip.press('PageDown'); await grip.press('PageDown');
  await page.getByLabel('Rechts, tijdlijn').fill('4'); await tag('right', '1971'); await page.waitForTimeout(400);
  check('twee periodes naast elkaar', green(await colour(0.2, 0.4)) && blue(await colour(0.7, 0.85)), `${await colour(0.2, 0.4)} / ${await colour(0.7, 0.85)}`);

  // Klik op een gebouw dat in deze periode niet getoond wordt: enkel het punt mag verschijnen.
  const c = await page.locator('#scene canvas').boundingBox();
  const hit = async () => { for (let i = 0; i < 12; i++) { await page.mouse.click(c.x + c.width * (0.36 + (i % 4) * 0.03), c.y + c.height * (0.4 + Math.floor(i / 4) * 0.05)); await page.waitForTimeout(60); if (await page.getByRole('button', { name: 'Verberg gebouw' }).count()) return true; } return false; };
  check('verborgen gebouwen niet aanklikbaar', !(await hit()));
  await page.getByLabel('Gebouwen en bomen van vandaag').check();
  check('gebouwen op verzoek terug', await hit());
  await page.getByRole('button', { name: 'Selectie sluiten' }).click();
  await page.getByLabel('Gebouwen en bomen van vandaag').uncheck();

  await page.getByRole('button', { name: 'Downloaden' }).click();
  const [png] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PNG', exact: true }).click()]);
  await png.saveAs(`${out}tijdreis.png`); check('beeld met periode bewaard', readFileSync(`${out}tijdreis.png`).length > 20000);
  await page.keyboard.press('Escape');
  const project = page.waitForEvent('download'); await page.getByRole('button', { name: 'Project bewaren' }).click(); await (await project).saveAs(`${out}tijdreis.json`);
  const saved = JSON.parse(readFileSync(`${out}tijdreis.json`, 'utf8')).settings.era;
  check('tijdreis in project', saved.on && saved.compare && saved.left === 'ferraris' && saved.right === 'OKZPAN71VL', JSON.stringify(saved));

  await page.getByLabel('Twee periodes vergelijken').uncheck();
  down = true;
  await page.getByLabel('Periode, tijdlijn').fill('10');
  await page.locator('.timeline .error', { hasText: 'Niet geladen' }).waitFor({ timeout: 10000 });
  check('mislukte periode laat het juiste opschrift staan', /Ferrariskaart/.test(await page.locator('.left-tag').innerText()));
  down = false;
  await page.locator('.timeline').getByRole('button', { name: 'Opnieuw' }).click(); await tag('left', 'Luchtfoto winter');
  await page.getByLabel('Periode, tijdlijn').fill('22'); await tag('left', '2025');
  await page.getByRole('button', { name: 'Speel af' }).click(); await tag('left', '2026'); await tag('left', 'Model van vandaag');
  await page.getByRole('button', { name: 'Speel af' }).waitFor({ timeout: 6000 }); check('afspelen stopt bij vandaag', true);
  await page.getByRole('button', { name: 'Tijdreis stoppen' }).click(); await page.waitForTimeout(500);
  check('model hersteld', JSON.stringify(await colour(0.3, 0.7)) === JSON.stringify(before), `${before} / ${await colour(0.3, 0.7)}`);
  await page.locator('input[type=file]').first().setInputFiles(`${out}tijdreis.json`); await tag('right', '1971');
  check('tijdreis hersteld uit project', true);
  await page.close();
}

/** Catalogus, eigen lijst, laagsets en delen via een link. */
async function sets() {
  const { page, seen } = await openPage({ permissions: ['clipboard-read', 'clipboard-write'] });
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  const dialog = page.locator('dialog');
  const close = () => dialog.getByRole('button', { name: 'Sluiten', exact: true }).click();
  await page.getByRole('button', { name: 'Dienst toevoegen' }).click();
  await page.getByLabel('Trefwoord').fill('onbestaand'); await page.getByLabel('Trefwoord').press('Enter');
  await dialog.getByText('Niets gevonden').waitFor(); check('zoeken zonder resultaat', true);
  await page.getByLabel('Trefwoord').fill('testraster'); await page.getByLabel('Trefwoord').press('Enter');
  const entry = (t) => dialog.locator('.entry', { hasText: t });
  await entry('Testdienst').first().waitFor(); check('datasets gevonden', (await dialog.locator('.entry').count()) === 2);
  await page.screenshot({ path: `${out}20-catalogus.png` });
  await entry('Beschrijving').first().getByRole('button', { name: 'Toevoegen' }).click();
  await entry('Beschrijving').first().getByRole('button', { name: 'Toegevoegd' }).waitFor();
  await entry('Beschrijving').first().getByRole('button', { name: 'Als vector' }).click();
  await entry('foute naam').getByRole('button', { name: 'Toevoegen' }).click();
  await entry('foute naam').getByText('Kies zelf').waitFor(); check('foute laagnaam geeft een keuzelijst', (await entry('foute naam').locator('.result li').innerText()).includes('Testraster Lambert 72'));
  await close();
  await page.locator('.layer.ready', { hasText: 'Testraster Lambert 72' }).waitFor(); await page.locator('.layer.ready', { hasText: 'Testgebouwen 3D' }).waitFor();
  check('lagen uit de catalogus op het model', (await page.locator('.layer').count()) === 2);

  await page.getByLabel('Testraster Lambert 72 in mijn lijst').click();
  await page.locator('button[aria-pressed=true][title="Mijn lijst"]').waitFor({ timeout: 5000 }); check('laag gemerkt', true);
  await page.locator('.layer', { hasText: 'Testraster' }).getByLabel('Dekking').fill('0.4');
  await page.getByRole('button', { name: 'Laagsets' }).click();
  await page.getByLabel('Naam van de set').fill('Proefset'); await dialog.getByRole('button', { name: 'Bewaren' }).click();
  await dialog.getByRole('button', { name: 'Overschrijven' }).waitFor();
  const row = dialog.locator('li', { hasText: 'Proefset' });
  check('set bewaard', (await row.innerText()).includes('2 lagen'));
  await row.getByRole('button', { name: 'Link kopiëren' }).click();
  const link = await page.getByLabel('Link naar de laagset').inputValue();
  check('link op het klembord', (await page.evaluate(() => navigator.clipboard.readText())) === link && link.includes('#50.82800,3.26490,1000&lagen='), `${link.length} tekens`);
  await page.screenshot({ path: `${out}21-laagsets.png` });
  await close();
  await page.getByLabel('Testraster Lambert 72 verwijderen').click();
  await page.getByRole('button', { name: 'Laagsets' }).click(); await row.getByRole('button', { name: 'Openen' }).click();
  await page.locator('.layer.ready', { hasText: 'Testraster' }).waitFor();
  check('set geopend met dekking', (await page.locator('.layer').count()) === 2 && (await page.locator('.layer', { hasText: 'Testraster' }).getByLabel('Dekking').inputValue()) === '0.4');
  await page.reload();
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  await page.getByRole('button', { name: 'Dienst toevoegen' }).click();
  await page.locator('.layer.ready', { hasText: 'Testgebouwen 3D' }).waitFor({ timeout: 10000 }); check('3D-laag hersteld na herladen', true);
  check('eigen lijst blijft bewaard', (await dialog.getByRole('button', { name: 'Testraster Lambert 72 uit mijn lijst' }).count()) === 1);
  await close();
  await page.getByRole('button', { name: 'Laagsets' }).click();
  await row.getByRole('button', { name: 'Proefset verwijderen' }).click(); check('verwijderen vraagt bevestiging', (await row.count()) === 1);
  await row.getByRole('button', { name: 'Proefset verwijderen' }).click(); check('set verwijderd', (await row.count()) === 0);
  await page.close();

  const { page: other, seen: requests } = await openPage({ hash: link.slice(link.indexOf('#')) });
  await other.locator('dialog', { hasText: 'Gedeelde laagset' }).waitFor();
  check('gedeelde link vraagt eerst toestemming', !requests.some((u) => u.includes('dienst.test')) && (await other.locator('dialog').innerText()).includes('dienst.test'));
  await other.screenshot({ path: `${out}22-gedeeld.png` });
  await other.getByLabel('Bewaar deze set ook in mijn laagsets').check();
  await other.locator('dialog').getByRole('button', { name: 'Openen' }).click(); await idle(other);
  await other.locator('.layer.ready', { hasText: 'Testraster' }).waitFor(); await other.locator('.layer.ready', { hasText: 'Testgebouwen' }).waitFor();
  check('gedeelde set staat op het model', (await other.locator('.layer', { hasText: 'Testraster' }).getByLabel('Dekking').inputValue()) === '0.4' && other.url().endsWith('#50.82800,3.26490,1000'), other.url());
  await other.getByRole('button', { name: 'Laagsets' }).click(); check('gedeelde set bewaard', (await other.locator('dialog li', { hasText: 'Proefset' }).count()) === 1);
  await other.locator('dialog').getByRole('button', { name: 'Sluiten', exact: true }).click();
  await other.evaluate(() => { location.hash = '#lagen=kapot'; });
  await other.locator('.toast.error', { hasText: 'onvolledig' }).waitFor(); check('kapotte link gemeld', true);
  await other.close();
}

const only = process.argv[2];
const jobs = { main, analysis, fallback, screening, era, sets };
const results = await Promise.allSettled((only ? [jobs[only]] : Object.values(jobs)).map((f) => f()));
for (const r of results) if (r.status === 'rejected') check('scenario', false, r.reason.message.slice(0, 600));
await browser.close(); await server.close();
console.log(failures.length ? `\n${failures.length} fouten` : '\nAlles geslaagd');
process.exit(failures.length ? 1 : 0);
