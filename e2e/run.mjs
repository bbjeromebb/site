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
  // De meeste scenario's draaien op OpenStreetMap; `flanders` neemt de standaard, de Vlaamse bronnen.
  if (!options.flanders) await page.addInitScript(() => { if (location.protocol === 'http:' && !localStorage.getItem('terreinmodel.v1')) localStorage.setItem('terreinmodel.v1', JSON.stringify({ settings: { source: 'osm' }, layers: [] })); });
  page.on('pageerror', (e) => check('geen scriptfout', false, e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) check('geen consolefout', false, m.text().slice(0, 300)); });
  const cors = { 'access-control-allow-origin': '*' };
  await page.route((u) => !u.href.startsWith(base) && !/^(blob|data):/.test(u.href), async (route) => {
    const u = new URL(route.request().url()), q = Object.fromEntries([...u.searchParams].map(([k, v]) => [k.toLowerCase(), v]));
    seen.push(u.href);
    const reply = (contentType, body) => route.fulfill({ contentType, body, headers: cors });
    if (u.host === 'tile.openstreetmap.org') return reply('image/png', fx.png(256, 256, (x, y) => (x < 0.01 || y < 0.01 ? [200, 200, 195, 255] : [235, 235, 230, 255])));
    if (u.host.includes('overpass') && options.osmDown?.()) return reply('application/xhtml+xml', '<?xml version="1.0"?><html><body><p><strong>Error</strong>: runtime error: The server is probably too busy to handle your request.</p></body></html>');
    if (u.host.includes('overpass') && options.osmWait) await options.osmWait(u.host);
    if (u.host.includes('overpass')) return reply('application/json', fx.overpass()).catch(() => {});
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
    if (u.pathname.includes('/ANB/wcs')) return options.greenDown?.() ? route.fulfill({ status: 503, headers: cors }) : reply('image/tiff', fx.green(+q.width, +q.height, q.bbox.split(',').map(Number), options.border));
    if (u.pathname.includes('/GRB/wfs')) return options.grbDown ? route.fulfill({ status: 503, headers: cors }) : reply('application/json', fx.grb(q.typenames ?? ''));
    if (u.host === 'dienst.test' && q.service === 'WFS') return q.request === 'GetCapabilities' ? reply('text/xml', fx.wfsCaps) : reply('application/json', fx.wfsData());
    if (u.host === 's3.amazonaws.com') return reply('image/png', fx.png(256, 256, (x, y) => [128, 15 + Math.floor(x * 8 + y * 4), 0, 255]));
    return route.abort();
  });
  await page.goto(`${base}${options.hash ?? ''}`);
  return { page, seen };
}
const idle = (page) => page.waitForFunction(() => document.querySelector('.busy').hidden && document.body.dataset.osm !== 'loading' && document.querySelectorAll('.right :is(.facts dd, h2)').length > 0, null, { timeout: 60000 });
// De app tekent panelen in het volgende beeld: wacht dus tot de knop de nieuwe toestand toont.
const tab = async (page, name) => { await page.getByRole('tab', { name, exact: true }).click(); await page.getByRole('tab', { name, exact: true, selected: true }).waitFor(); };
/** Opent een onderdeel in de navigatie, zonder het weer dicht te klikken als het al open staat. */
const go = async (page, name) => { const b = page.locator('.nav').getByRole('button', { name, exact: true }); if ((await b.getAttribute('aria-expanded')) !== 'true') { await b.click(); await page.locator('.nav').getByRole('button', { name, exact: true, expanded: true }).waitFor(); } };
const fact = async (page, name) => {
  const read = () => page.evaluate((n) => [...document.querySelectorAll('.right dt')].find((d) => d.textContent === n)?.nextElementSibling.textContent, name);
  const now = await read();
  if (now !== undefined) return now;
  await tab(page, 'Gebied'); return read();
};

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
  await page.locator('summary', { hasText: 'Gebouwen, wegen en groen' }).click(); await page.getByLabel('Gebouwen', { exact: true }).check();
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
  await go(page, 'Analyse');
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
  await page.screenshot({ path: `${out}27-analyse.png` }); await page.getByLabel('Waterpeil', { exact: true }).uncheck(); await page.getByLabel('Bewegende afstroming').check(); await go(page, 'Weergave');
  await page.getByRole('button', { name: 'Axo' }).click();
  await page.locator('#explode').evaluate((e) => { e.value = '1.5'; e.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(700); await page.screenshot({ path: `${out}7-uiteen.png` });
  await page.locator('#explode').evaluate((e) => { e.value = '0'; e.dispatchEvent(new Event('change')); });
  await go(page, 'Analyse'); await page.getByLabel('Zonnebanen').check(); await page.getByRole('button', { name: 'Persp' }).click();
  await page.waitForTimeout(1500); await page.screenshot({ path: `${out}8-live.png` });
  await page.getByRole('button', { name: 'Snede' }).click(); await page.waitForTimeout(500); await page.screenshot({ path: `${out}9-snede.png` });
  await page.close();
}

/** Indeling: onderdelen, inklappen, selectie en smal scherm. */
async function layout() {
  const { page } = await openPage(), shown = (l) => page.locator(l).isVisible();
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  const titles = async () => (await page.locator('.left .paneltop h2, .left > details > summary').allInnerTexts()).join(', ');
  check('context samen', (await titles()) === 'Context, Eigen 3D-gebouwen, Terrein, Gebouwen, wegen en groen, Geowebservices en kaartlagen', await titles());
  const [view, source] = await Promise.all(['#scene canvas', '.credits'].map((l) => page.locator(l).boundingBox()));
  check('bronvermelding onder het model, niet erover', Math.round(view.y + view.height) <= Math.round(source.y), `${view.y + view.height} / ${source.y}`);
  await go(page, 'Meten'); check('meten samen', (await titles()) === 'Meten, Afstandszones, Meten en notities', await titles());
  await go(page, 'Weergave'); check('weergave samen', (await titles()) === 'Weergave, Stijl en model, Standpunten en presentatie', await titles()); await page.screenshot({ path: `${out}47-weergave.png` }); await go(page, 'Meten');
  const width = async () => (await page.locator('#scene').boundingBox()).width, start = await width();
  // Een nieuwe maat wist het canvas: deze waarnemer kijkt vlak na die van de app of er al opnieuw getekend is.
  await page.evaluate(() => {
    const canvas = document.querySelector('#scene canvas'), t = document.createElement('canvas'), g = t.getContext('2d', { willReadFrequently: true }); t.width = t.height = 1; window.frames3d = [];
    new ResizeObserver(() => { g.clearRect(0, 0, 1, 1); g.drawImage(canvas, 5, 5, 1, 1, 0, 0, 1, 1); window.frames3d.push(g.getImageData(0, 0, 1, 1).data[3]); }).observe(document.querySelector('#scene'));
  });
  await page.getByRole('button', { name: 'Rapport inklappen' }).click(); await page.locator('.right').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.frames3d.length > 1); const alpha = await page.evaluate(() => window.frames3d.slice(1));
  check('geen leeg beeld bij inklappen', alpha.every((a) => a === 255), alpha.join());
  await page.locator('.nav').getByRole('button', { name: 'Meten' }).click(); await page.locator('.left').waitFor({ state: 'hidden' });
  check('beide panelen ingeklapt', (await width()) > start + 500, `${start} -> ${await width()}`);
  const c = await page.locator('#scene canvas').boundingBox();
  await page.mouse.click(c.x + c.width / 2, c.y + c.height * 0.6); await page.locator('.right').waitFor();
  check('selectie klapt het rapport uit', await page.getByRole('tab', { name: 'Selectie', selected: true }).isVisible());
  await page.keyboard.press('Escape'); await page.locator('.right').waitFor({ state: 'hidden' }); check('rapport klapt weer in na de selectie', true);
  await page.reload(); await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await page.locator('.right .facts').waitFor({ state: 'attached', timeout: 60000 });
  check('indeling onthouden', !(await shown('.left')) && !(await shown('.right')));
  const order = (await page.locator('.nav button:visible').allInnerTexts()).join(', '); check('volgorde van de knoppen', order === 'Context, Weergave, Meten, Ontwerp, Analyse, Tijdreis', order);
  await go(page, 'Analyse'); check('analyse, zon en doorlichting samen', (await titles()) === 'Analyse, Terreinanalyse, Zon en schaduw, Ruimtelijke doorlichting', await titles());
  await page.close();
  const { page: phone } = await openPage({ viewport: { width: 390, height: 844 } });
  await phone.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(phone);
  await go(phone, 'Rapport'); check('smal scherm: rapport in plaats van paneel', await phone.locator('.right').isVisible() && !(await phone.locator('.left').isVisible()));
  await go(phone, 'Context'); check('smal scherm: paneel in plaats van rapport', await phone.locator('.left').isVisible() && !(await phone.locator('.right').isVisible()));
  const dl = await phone.getByRole('button', { name: 'Downloaden' }).boundingBox(); check('smal scherm: downloadknop in beeld', dl.x + dl.width <= 390, String(Math.round(dl.x + dl.width)));
  check('smal scherm: niets te breed', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await phone.close();
}

async function fallback() {
  const { page } = await openPage({ noWcs: true });
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  check('terugval op wereldwijde hoogte', (await page.locator('.credits').textContent()).includes('Terrain Tiles'), await fact(page, 'Hoogte'));
  await page.close();
  let down = true;
  const reload = async (page) => {
    await page.getByText('Gebouwen, wegen en groen', { exact: true }).click();
    await page.getByRole('button', { name: 'Opnieuw laden' }).click();
    await page.getByRole('button', { name: 'Opnieuw laden' }).waitFor({ state: 'detached', timeout: 20000 }); await idle(page);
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
  // Trage hoofdserver: het GRB staat er meteen en de tweede server neemt over.
  let release; const gate = new Promise((r) => { release = r; }), asked = [];
  const slow = await openPage({ osmWait: async (host) => { asked.push(host); if (host === 'overpass-api.de') await new Promise((r) => setTimeout(r, 25000)); else await gate; } }), q = slow.page;
  const t0 = Date.now(); await q.getByRole('button', { name: 'Maak 3D-model' }).click();
  await q.waitForFunction(() => document.querySelector('.credits').textContent.includes('Referentiebestand') && document.querySelector('.busy').hidden, null, { timeout: 15000 });
  check('GRB staat er terwijl OSM nog laadt', (await q.evaluate(() => document.body.dataset.osm)) === 'loading' && Number(await fact(q, 'Gebouwen')) === 2, `${Date.now() - t0} ms`);
  await q.mouse.click(720, 450); await q.waitForTimeout(200);
  await q.waitForTimeout(6000); release(); await idle(q);
  check('tweede server neemt over', asked.join() === 'overpass-api.de,overpass.private.coffee' && Number(await fact(q, 'Gebouwen')) > 50 && Date.now() - t0 < 20000, `${asked.join()} ${Date.now() - t0} ms`);
  // Na herladen en in een kleiner gebied komt alles uit de browser.
  await q.reload(); await q.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(q);
  check('OSM uit de browser na herladen', asked.length === 2 && Number(await fact(q, 'Gebouwen')) > 50);
  await q.getByRole('button', { name: 'Nieuw gebied' }).click(); await q.locator('#size').fill('600'); await q.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(q);
  check('kleiner gebied uit de browser', asked.length === 2 && Number(await fact(q, 'Gebouwen')) > 10, await fact(q, 'Gebouwen'));
  await q.close();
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
  await go(page, 'Analyse');
  await page.getByRole('button', { name: 'Doorlichting starten' }).click();
  const report = page.locator('.right .report');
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
  await page.getByRole('button', { name: 'Toon op het model' }).first().click(); await idle(page);
  await page.getByRole('button', { name: 'Staat op het model' }).waitFor();
  const width = async () => (await page.locator('#scene').boundingBox()).width, narrow = await width();
  await page.getByRole('button', { name: 'Rapport inklappen' }).click(); await page.locator('.right').waitFor({ state: 'hidden' });
  check('model wordt breder zonder rapport', (await width()) > narrow + 300 && !(await page.locator('.right').isVisible()), `${narrow} -> ${await width()}`);
  await page.getByRole('button', { name: 'Rapport uitklappen' }).click(); await report.waitFor({ timeout: 5000 }); check('rapport opnieuw uitgeklapt', true);
  check('laag uit rapport op het model', seen.some((u) => /GetMap/.test(u) && /lu_gwp_gv/.test(u)));

  // Perceel aanklikken in planzicht: het midden van het terrein ligt in het testperceel.
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.locator('.left label.field:has(span:text-is("Gebied")) select').selectOption('parcels');
  const c = await page.locator('#scene canvas').boundingBox();
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await page.getByText('34022A0001/00_000').waitFor({ timeout: 10000 });
  await page.waitForTimeout(500); await page.screenshot({ path: `${out}14-perceel.png` });
  check('perceel gekozen', /Oppervlakte: 1\.600 m²/.test(await page.locator('.left').innerText()));
  await page.getByRole('button', { name: 'Doorlichting starten' }).click(); await report.locator('dd', { hasText: '34022A0001' }).waitFor();
  check('perceel ligt volledig in één zone', /100%/.test((await cells('Gewestplan, bestemming')).join()));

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
  const tag = (side, text) => page.locator(`.${side}-tag`, { hasText: text }).waitFor({ timeout: 60000 });
  const before = await colour(0.3, 0.7);
  await go(page, 'Tijdreis');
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

/** Model in bovenaanzicht, met een functie om op meters vanaf het midden te klikken. */
async function planView(options = {}) {
  const { page } = await openPage(options);
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  await page.getByRole('button', { name: 'Plan', exact: true }).click(); await page.waitForTimeout(400);
  const c = await page.locator('#scene canvas').boundingBox();
  // Bovenaanzicht: het midden van het beeld is het midden van het gebied.
  const k = c.height / (1000 * 1.12 * Math.max(1, 1.15 / (c.width / c.height)));
  const at = (x, z) => [c.x + c.width / 2 + x * k, c.y + c.height / 2 + z * k];
  const click = async (x, z) => { await page.mouse.move(...at(x, z)); await page.mouse.click(...at(x, z)); await page.waitForTimeout(60); };
  const open = (t) => go(page, t), state = async (v) => { await go(page, 'Ontwerp'); await page.getByLabel('Toestand in het model').selectOption(v); };
  const near = (a, b, tol) => Math.abs(a - b) <= tol, num = (t) => Number((t ?? '').replace(/[^\d,-]/g, '').replace(',', '.'));
  return { page, at, click, open, state, near, num, before: Number(await fact(page, 'Gebouwen')) };
}
/** Bouwvolumes en varianten. */
async function design() {
  const { page, at, click, open, state, near, num, before } = await planView();
  await open('Ontwerp');
  await page.getByRole('button', { name: 'Rechthoek tekenen' }).click();
  await click(-60, -40); await click(60, -40); await page.mouse.move(...at(60, 40)); await page.waitForTimeout(120);
  check('maten tijdens het tekenen', /1\d\d,\d × [78]\d,\d m/.test(await page.locator('.hint output').innerText()), await page.locator('.hint output').innerText());
  await page.screenshot({ path: `${out}23-tekenen.png` });
  await click(60, 40);
  await page.getByRole('heading', { name: 'Volume 1' }).waitFor();
  check('grondvlak van het volume', near(num(await fact(page, 'Grondvlak')), 9600, 250), await fact(page, 'Grondvlak'));
  check('vloeroppervlakte volgt de bouwlagen', near(num(await fact(page, 'Bruto vloeroppervlakte')), 3 * num(await fact(page, 'Grondvlak')), 3));
  await page.getByLabel('Bouwlagen').fill('5'); await page.getByLabel('Bouwlagen').press('Tab');
  await page.getByLabel('Dakvorm').selectOption('gable'); await page.getByLabel('Dakhoogte, m').fill('8'); await page.getByLabel('Dakhoogte, m').press('Tab');
  await page.locator('.right dd', { hasText: '23,0 m' }).waitFor({ timeout: 3000 }).catch(() => {});
  check('hoogte met zadeldak', (await fact(page, 'Totale hoogte')) === '23,0 m', await fact(page, 'Totale hoogte'));
  await page.keyboard.press('Escape'); await page.getByRole('tab', { name: 'Gebied', exact: true, selected: true }).waitFor(); check('rapport keert terug na de selectie', true);
  const inA = Number(await fact(page, 'Gebouwen'));
  check('bestaande gebouwen onder het volume verdwijnen', inA < before, `${before} -> ${inA}`);
  check('schets staat bij het beeld', (await page.locator('.left-tag').innerText()) === 'Variant A (schets)');

  // Kopie met een klik op de nieuwe plek, in dezelfde variant.
  await page.getByRole('button', { name: 'Volume 1 kopiëren' }).click(); await page.locator('.hint', { hasText: 'Klik waar de kopie moet komen' }).waitFor();
  await page.mouse.move(...at(-150, 160)); await page.waitForTimeout(150); await page.screenshot({ path: `${out}25-kopie.png` });
  await click(-150, 160); await page.locator('.left .list li', { hasText: 'Volume 1 kopie' }).waitFor(); await click(190, 160); await page.locator('.left .list li', { hasText: 'Volume 1 kopie 2' }).waitFor();
  await click(495, 160); await page.locator('.toast.error', { hasText: 'buiten het gebied' }).waitFor();
  check('kopieën in dezelfde variant', (await page.locator('.left .list li').count()) === 3 && (await page.getByLabel('Toestand in het model').locator('option').count()) === 2);
  await page.keyboard.press('Escape'); await page.locator('.hint').waitFor({ state: 'hidden' });
  await page.locator('.left .list').getByRole('button', { name: /^Volume 1 kopie ?5/ }).click(); await page.getByRole('heading', { name: 'Volume 1 kopie' }).waitFor();
  check('kopie houdt maat en dak', near(num(await fact(page, 'Grondvlak')), 9600, 250) && (await fact(page, 'Totale hoogte')) === '23,0 m', await fact(page, 'Grondvlak'));
  await page.keyboard.press('Escape');
  for (const n of ['Volume 1 kopie 2', 'Volume 1 kopie']) await page.getByRole('button', { name: `${n} verwijderen`, exact: true }).click();

  await page.getByRole('button', { name: 'Variant kopiëren' }).click();
  await page.getByRole('button', { name: 'Volume 1 verwijderen' }).click();
  await page.getByRole('button', { name: 'Vrije vorm tekenen' }).click();
  await click(100, 100); await click(180, 100); await click(100, 180); await click(180, 180); await page.getByRole('button', { name: 'Klaar' }).click();
  await page.locator('.toast.error', { hasText: 'kruist zichzelf' }).waitFor(); check('kruisende omtrek geweigerd', true);
  await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
  await click(180, 180); await click(100, 180); await click(100, 100);
  await page.getByRole('heading', { name: 'Volume 1' }).waitFor(); check('sluiten op het eerste punt', near(num(await fact(page, 'Grondvlak')), 6400, 250), await fact(page, 'Grondvlak'));
  await page.keyboard.press('Escape');

  // Links de lege middenplek in variant B, rechts het volume uit variant A.
  await page.getByLabel('Vergelijken met een schuiflijn').check();
  await page.getByLabel('Rechts van de lijn').selectOption({ label: 'Variant A' }); await page.waitForTimeout(500);
  check('opschrift per kant', (await page.locator('.left-tag').innerText()) === 'Variant B (schets)' && (await page.locator('.right-tag').innerText()) === 'Variant A (schets)');
  const pixel = (x, z) => page.evaluate(([px, py]) => { const src = document.querySelector('#scene canvas'), r = src.getBoundingClientRect(), t = document.createElement('canvas'); t.width = t.height = 1; const g = t.getContext('2d'); const s = src.width / r.width; g.drawImage(src, (px - r.left) * s, (py - r.top) * s, 1, 1, 0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); }, at(x, z));
  const warm = ([r, , b]) => r - b > 45, l = await pixel(-30, 25), rr = await pixel(30, 25);
  check('volume enkel aan de kant van zijn variant', !warm(l) && warm(rr), `${l} / ${rr}`);
  await click(30, 25); check('volume rechts aanklikbaar', (await page.locator('.right p.muted').first().innerText()).startsWith('Variant A'));
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Persp' }).click(); await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}24-varianten.png` });
  await page.getByRole('button', { name: 'Downloaden' }).click();
  const [png] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PNG', exact: true }).click()]); await png.saveAs(`${out}varianten.png`);
  const [geo] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'GeoJSON', exact: true }).click()]);
  const sketches = JSON.parse(readFileSync(await geo.path())).features.filter((f) => f.properties.status === 'schets');
  check('export met het volume van de linkse variant', sketches.length === 1 && sketches[0].properties.variant === 'Variant B', JSON.stringify(sketches[0]?.properties));
  await page.keyboard.press('Escape');

  await go(page, 'Tijdreis'); await page.getByRole('button', { name: 'Tijdreis starten' }).click();
  await page.locator('.left-tag', { hasText: 'Ferrariskaart' }).waitFor({ timeout: 20000 });
  check('historische kaart onder beide varianten', /Ferraris.*Variant B/.test(await page.locator('.left-tag').innerText()) && /Ferraris.*Variant A/.test(await page.locator('.right-tag').innerText()));
  await page.getByLabel('Twee periodes vergelijken').check(); await page.waitForTimeout(500);
  await open('Ontwerp'); check('een vergelijking tegelijk', !(await page.getByLabel('Vergelijken met een schuiflijn').isChecked())); await open('Tijdreis');
  await page.getByLabel('Twee periodes vergelijken').uncheck(); await page.getByRole('button', { name: 'Tijdreis stoppen' }).click();
  await state(''); await page.waitForTimeout(300);
  check('bestaande toestand ongewijzigd', Number(await fact(page, 'Gebouwen')) === before && !(await page.locator('.left-tag').isVisible()), await fact(page, 'Gebouwen'));

  await page.close();
}
/** Afstandszones, metingen, notities en standpunten, met twee varianten. */
async function survey() {
  const { page, click, open, state, near, num, before } = await planView();
  await open('Ontwerp');
  await page.getByRole('button', { name: 'Rechthoek tekenen' }).click(); for (const p of [[-60, -40], [60, -40], [60, 40]]) await click(...p);
  await page.getByRole('heading', { name: 'Volume 1' }).waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Nieuwe variant' }).click(); await state(''); await page.waitForTimeout(300);
  await open('Meten');
  await page.getByRole('button', { name: 'Afstand', exact: true }).click(); await click(-200, 0); await click(200, 0); await click(200, 0);
  const row = (t) => page.locator('.left .list li', { hasText: t });
  await row('Afstand').waitFor(); const length = num((await row('Afstand').locator('small').innerText()).split(' m')[0]);
  check('afstand gemeten', near(length, 400, 4), String(length));
  await page.getByRole('button', { name: 'Oppervlakte', exact: true }).click(); for (const p of [[-300, -300], [-200, -300], [-200, -200], [-300, -200]]) await click(...p); await page.keyboard.press('Enter');
  await row('Oppervlakte').waitFor(); check('oppervlakte gemeten', /^(0,9\d|1,0\d) ha/.test(await row('Oppervlakte').locator('small').innerText()), await row('Oppervlakte').locator('small').innerText());
  await page.getByRole('button', { name: 'Notitie', exact: true }).click(); await click(-150, 150);
  await page.locator('dialog textarea').fill('Groene as'); await page.locator('dialog textarea').press('Enter'); await row('Groene as').waitFor(); check('notitie geplaatst', true);

  await page.getByRole('button', { name: 'Rond een punt' }).click(); await click(0, 0);
  const zone = page.locator('.left .layer', { hasText: 'Punt' }); await zone.waitFor();
  const counted = async () => (await zone.locator('dd').first().innerText()).match(/\d+/g).map(Number);
  const wide = await counted();
  await zone.getByLabel('Afstand, m').fill('150'); await zone.getByLabel('Afstand, m').press('Tab'); await page.waitForTimeout(400);
  const tight = await counted();
  check('zone telt gebouwen', wide[1] === before && tight[0] > 0 && tight[0] < wide[0], `${wide} / ${tight}`);
  await page.waitForTimeout(300); await page.screenshot({ path: `${out}25-zone-meten.png` });
  await zone.getByLabel('Afstand, m').fill('700'); await zone.getByLabel('Afstand, m').press('Tab');
  await zone.getByText('loopt buiten het model').waitFor(); check('waarschuwing buiten het model', true);
  await zone.getByLabel('Afstand, m').fill('150'); await zone.getByLabel('Afstand, m').press('Tab');

  // Gebouw uit de testdata met hoekpunten (102, 12) en (145, 34), zie fixtures.
  await page.getByRole('button', { name: 'Rond een object' }).click();
  await click(123, -23); await page.waitForTimeout(200);
  check('zone rond een gebouw', (await page.locator('.left .layer small', { hasText: /^Gebouw$/ }).count()) === 1);
  await open('Context'); await page.getByRole('button', { name: 'Dienst toevoegen' }).click(); await page.getByLabel('Adres van de dienst').fill('https://dienst.test/ows?service=WFS');
  await page.getByRole('button', { name: 'Lagen ophalen' }).click(); await page.getByRole('button', { name: 'Toevoegen', exact: true }).click(); await page.getByRole('button', { name: 'Sluiten', exact: true }).click();
  await page.locator('.layer.ready', { hasText: 'Testgebouwen 3D' }).waitFor({ timeout: 20000 });
  await open('Meten'); await page.getByLabel('Rond alle objecten van een laag').selectOption({ label: 'Testgebouwen 3D' });
  await page.locator('.left .layer small', { hasText: '2 objecten uit Testgebouwen 3D' }).waitFor(); check('zone rond alle objecten van een laag', true);
  await state({ label: 'Variant B' }); await page.waitForTimeout(200);
  const shown = Number(await fact(page, 'Gebouwen')); await click(-45, 45);
  await page.getByRole('button', { name: 'Slopen in Variant B' }).click(); await page.waitForTimeout(200);
  const left = Number(await fact(page, 'Gebouwen'));
  await state(''); await page.waitForTimeout(200);
  check('gebouw enkel gesloopt in de variant', left === shown - 1 && Number(await fact(page, 'Gebouwen')) === shown, `${shown} -> ${left}`);

  await open('Weergave');
  await page.getByRole('button', { name: 'Huidig zicht bewaren' }).click();
  await page.getByRole('button', { name: 'Persp' }).click();
  await state({ label: 'Variant A' });
  await open('Weergave'); await page.getByRole('button', { name: 'Huidig zicht bewaren' }).click();
  await row('Standpunt 1').locator('.link').click(); await page.waitForTimeout(600);
  check('standpunt herstelt zicht en variant', (await page.getByRole('button', { name: 'Plan', exact: true }).getAttribute('aria-pressed')) === 'true' && !(await page.locator('.left-tag').isVisible()));
  await page.getByRole('button', { name: 'Presentatie starten' }).click(); await page.waitForTimeout(500);
  check('presentatie schermvullend', (await page.locator('#scene').boundingBox()).width === 1440 && !(await page.locator('.left').isVisible()));
  await page.keyboard.press('ArrowRight'); await page.locator('.show', { hasText: '2 van 2' }).waitFor().catch(() => {}); await page.locator('.left-tag', { hasText: 'Variant A' }).waitFor().catch(() => {});
  check('volgend standpunt', (await page.locator('.show').innerText()).includes('2 van 2') && (await page.locator('.left-tag').innerText()) === 'Variant A (schets)');
  await page.screenshot({ path: `${out}26-presentatie.png` });
  await page.keyboard.press('Escape'); await page.locator('.left').waitFor(); check('presentatie gesloten', (await page.locator('.show').count()) === 0);

  const saved = page.waitForEvent('download'); await page.getByRole('button', { name: 'Project bewaren' }).click(); await (await saved).saveAs(`${out}ontwerp.json`);
  await page.reload(); await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  check('onderdeel blijft open na herladen', await page.getByRole('button', { name: 'Presentatie starten' }).isVisible()); await open('Ontwerp');
  check('ontwerp blijft in de browser', (await page.getByLabel('Toestand in het model').locator('option').count()) === 3);
  await page.close();
  const { page: other } = await openPage();
  await other.locator('#project').setInputFiles(`${out}ontwerp.json`); await idle(other);
  let items = 0;
  for (const g of ['Ontwerp', 'Meten', 'Weergave']) { await go(other, g); items += await other.locator('.left .list li').count(); }
  check('ontwerp uit projectbestand', items === 6 && (await other.locator('.left-tag').innerText()) === 'Variant A (schets)', String(items));
  await other.close();
}

const addService = async (page, service) => {
  await go(page, 'Context'); await page.getByRole('button', { name: 'Dienst toevoegen' }).click();
  await page.getByLabel('Adres van de dienst').fill(`https://dienst.test/ows?service=${service}`); await page.getByRole('button', { name: 'Lagen ophalen' }).click();
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click(); await page.getByRole('button', { name: 'Sluiten', exact: true }).click();
};
/** Kaartlagen elk apart naar DXF en pdf. */
async function layers() {
  const { page } = await openPage();
  await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page);
  await addService(page, 'WMS'); await addService(page, 'WFS'); await idle(page);
  await page.waitForFunction(() => document.querySelectorAll('.layer.ready').length === 2);
  await page.getByRole('button', { name: /opslaan als DXF of pdf/ }).first().click();
  const names = await page.locator('.perlayer .candidates strong').allInnerTexts(); check('elke laag in de lijst', names.length === 2, names.join(', '));
  await page.getByLabel('Gebouwen en wegen als ondergrond in de pdf').check();
  const get = async (label, file) => { const [d] = await Promise.all([page.waitForEvent('download'), page.locator('dialog').getByRole('button', { name: label, exact: true }).click()]); await d.saveAs(`${out}${file}`); return { name: d.suggestedFilename(), data: readFileSync(`${out}${file}`) }; };
  const kinds = await page.locator('.perlayer .candidates small').allInnerTexts(), vector = names[kinds.findIndex((k) => k.startsWith('Lijnen'))], image = names[kinds.findIndex((k) => k === 'Kaartbeeld')];
  const a = await get(`${vector} als DXF`, 'laag-vector.dxf'); check('vectorlaag als DXF', a.name.endsWith('.dxf') && a.data.toString('latin1').split('POLYLINE').length === 3, a.name);
  const b = await get(`${image} als DXF`, 'laag-beeld.zip'); check('beeldlaag als zip met DXF en beeld', b.name.endsWith('.zip') && ['.dxf', '.png', '.pgw'].every((x) => b.data.includes(x)), b.name);
  for (const [n, f] of [[vector, 'laag-vector.pdf'], [image, 'laag-beeld.pdf'], ['Alle lagen', 'lagen.pdf']]) { const p = await get(`${n} als pdf`, f); check(`${n} als pdf`, p.name.endsWith('.pdf') && p.data.toString('latin1', 0, 8) === '%PDF-1.4', `${p.name} ${Math.round(p.data.length / 1024)} kB`); }
  await get('Alle lagen als DXF', 'lagen.zip');
  await page.locator('.perlayer').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${out}30-lagen-apart.png` });
  await page.close();
}
/** Een beeld delen via een link. */
async function share() {
  const { page, at, click, open } = await planView();
  await addService(page, 'WFS'); await page.waitForFunction(() => document.querySelectorAll('.layer.ready').length === 1);
  await open('Ontwerp'); await page.getByRole('button', { name: 'Rechthoek tekenen' }).click(); for (const p of [[-60, -40], [60, -40], [60, 40]]) await click(...p);
  await page.getByRole('heading', { name: 'Volume 1' }).waitFor(); await page.keyboard.press('Escape');
  await open('Meten'); await page.getByRole('button', { name: 'Afstand', exact: true }).click(); await click(-200, 200); await click(200, 200); await page.getByRole('button', { name: 'Klaar' }).click();
  await go(page, 'Weergave'); await page.getByRole('button', { name: 'Donker' }).click();
  await go(page, 'Analyse'); await page.getByLabel('Kaart op het terrein').selectOption('slope');
  await page.getByRole('button', { name: 'Persp' }).click();
  // Een eigen camerastand: gedraaid en ingezoomd.
  const [cx, cy] = at(0, 0); await page.mouse.move(cx, cy); await page.mouse.down({ button: 'right' }); await page.mouse.move(cx + 160, cy - 40, { steps: 6 }); await page.mouse.up({ button: 'right' }); await page.mouse.wheel(0, -400);
  await page.locator('.nav').getByRole('button', { name: 'Analyse', exact: true }).click(); if (await page.locator('.right').isVisible()) await page.locator('.right').getByRole('button', { name: /inklappen/i }).click();
  await page.waitForTimeout(1500);
  const shot = async (p, file) => { const s = await p.locator('#scene canvas').screenshot({ path: `${out}${file}` }); return s.toString('base64'); };
  const mine = await shot(page, '31-gedeeld-afzender.png');
  await page.getByRole('button', { name: 'Delen' }).click(); await page.getByLabel('Titel, niet verplicht').fill('Zicht op variant A');
  await page.waitForFunction(() => !document.querySelector('dialog .primary').disabled); await page.waitForTimeout(400);
  const link = await page.getByLabel('Link naar dit beeld').inputValue(); check('link naar het beeld', /#[\d.]+,[\d.]+,1000&zicht=/.test(link), `${link.length} tekens`);
  await page.screenshot({ path: `${out}32-delen.png` });
  // Ontvanger met eigen werk in de browser.
  const { page: other } = await openPage(); await other.evaluate(() => localStorage.setItem('terreinmodel.ontwerp.v1', JSON.stringify({ variants: [{ id: 'e', name: 'Eigen variant', color: '#e0a458', volumes: [], removed: [] }], active: 'e' })));
  const hash = link.slice(link.indexOf('#'));
  await other.goto('about:blank'); await other.goto(`${base}${hash}`);
  await other.locator('dialog', { hasText: 'dienst.test' }).waitFor(); check('onbekende dienst vraagt toestemming', true); await other.getByRole('button', { name: 'Openen', exact: true }).click();
  await other.waitForFunction(() => document.body.dataset.osm === 'ready' && document.querySelector('.busy').hidden, null, { timeout: 60000 }); await other.locator('.guest', { hasText: 'Zicht op variant A' }).waitFor(); await other.waitForTimeout(1200);
  await other.evaluate(() => { for (const e of document.querySelectorAll('.guest,.toasts,.toast')) e.style.visibility = 'hidden'; });
  const theirs = await shot(other, '33-gedeeld-ontvanger.png');
  const differ = await page.evaluate(async ([x, y]) => {
    const px = async (b) => { const i = new Image(); i.src = `data:image/png;base64,${b}`; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
    const [p, q] = [await px(x), await px(y)]; if (p.width !== q.width || p.height !== q.height) return `${p.width}x${p.height} / ${q.width}x${q.height}`;
    let n = 0; for (let i = 0; i < p.data.length; i += 4) if (Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]) > 60) n++; return n / (p.data.length / 4);
  }, [mine, theirs]);
  check('ontvanger ziet hetzelfde beeld', typeof differ === 'number' && differ < 0.005, typeof differ === 'number' ? `${(differ * 100).toFixed(2)}% van de pixels wijkt af` : differ);
  check('eigen werk van de ontvanger blijft bewaard', (await other.evaluate(() => localStorage.getItem('terreinmodel.ontwerp.v1'))).includes('Eigen variant') && other.url().includes('zicht='));
  await other.reload(); await other.getByRole('button', { name: 'Openen', exact: true }).click(); await other.locator('.guest').waitFor(); check('herladen toont het beeld opnieuw', true);
  await other.getByRole('button', { name: 'Naar eigen werk' }).click(); await other.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(other); await go(other, 'Ontwerp');
  check('terug naar het eigen werk', (await other.getByLabel('Toestand in het model').locator('option:checked').innerText()) === 'Eigen variant'); await other.close();
  const phone = await openPage({ viewport: { width: 390, height: 844 }, hash }); await phone.page.getByRole('button', { name: 'Openen', exact: true }).click(); await phone.page.waitForFunction(() => document.body.dataset.osm === 'ready' && document.querySelector('.busy').hidden, null, { timeout: 60000 }); await phone.page.waitForTimeout(800);
  await phone.page.screenshot({ path: `${out}34-gedeeld-gsm.png` }); const top = phone.page.locator('.top button').last(), r = await top.boundingBox(); check('gsm: knoppen passen in de kop', r.x + r.width <= 390, String(Math.round(r.x + r.width))); await phone.page.close();
  const bad = await openPage({ hash: hash.slice(0, -40) }); await bad.page.locator('.toast.error', { hasText: 'onvolledig of beschadigd' }).waitFor(); check('afgekapte link leesbaar gemeld', true); await bad.page.close();
  await page.close();
}

/** Gebouwen, wegen en groen uit de Vlaamse bronnen: de standaard in Vlaanderen. */
async function flanders() {
  const start = async (options) => { const o = await openPage({ flanders: true, ...options }); await o.page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(o.page); await o.page.getByText('Gebouwen, wegen en groen', { exact: true }).click(); return o; };
  const status = (p) => p.locator('.left p.muted').allInnerTexts().then((t) => t.join(' ')), trees = (t) => Number((/([\d.]+) bomen/.exec(t)?.[1] ?? '0').replace('.', ''));
  const credits = (p) => p.locator('.credits').textContent();
  let down = false;
  await Promise.all([
    (async () => {
      const { page, seen } = await start({}), text = await status(page);
      check('Vlaamse bronnen zonder oproep naar OpenStreetMap', !seen.some((u) => u.includes('overpass')) && !(await credits(page)).includes('OpenStreetMap') && (await credits(page)).includes('Groenkaart'));
      check('gebouwen, wegen en groen in het rapport', (await fact(page, 'Gebouwen')) === '2' && Number((await fact(page, 'Wegen')).replace(',', '.').split(' ')[0]) === 0.8 && /^1[0-4],/.test(await fact(page, 'Hoog groen')), `${await fact(page, 'Wegen')}, ${await fact(page, 'Hoog groen')}`);
      check('bomen uit hoog groen met hoogte uit lidar', trees(text) > 200 && /waarvan [\d.]+ met een hoogte uit lidar/.test(text), text.slice(0, 200));
      await page.getByRole('button', { name: 'Plan', exact: true }).click(); await page.waitForTimeout(600); await page.screenshot({ path: `${out}35-vlaamse-bronnen.png` });
      // Klik op het eerste gebouw: het adres komt uit het adressenbestand.
      await page.getByRole('button', { name: 'Centreer' }).click(); await page.waitForTimeout(400);
      const box = await page.locator('#scene canvas').boundingBox(); let found = false;
      for (const [dx, dy] of [[-28, 28], [-34, 34], [-22, 22], [-40, 30], [-30, 40]]) { await page.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy); found = await page.locator('.right', { hasText: 'Proefstraat 7' }).waitFor({ timeout: 1500 }).then(() => true, () => false); if (found) break; }
      check('adres van een aangeklikt gebouw', found);
      await page.getByRole('combobox', { name: /^Bron/ }).selectOption('osm'); await page.waitForFunction(() => document.querySelector('.credits').textContent.includes('OpenStreetMap') && document.body.dataset.osm === 'ready', null, { timeout: 20000 });
      check('wisselen naar OpenStreetMap', Number(await fact(page, 'Gebouwen')) > 50);
      await page.reload(); await page.getByRole('button', { name: 'Maak 3D-model' }).click(); await idle(page); check('keuze blijft na herladen', Number(await fact(page, 'Gebouwen')) > 50); await page.close();
    })(),
    (async () => {
      const { page, seen } = await start({ border: true }), text = await status(page), n = Number(await fact(page, 'Gebouwen'));
      check('OpenStreetMap vult aan buiten Vlaanderen', seen.some((u) => u.includes('overpass')) && text.includes('Buiten Vlaanderen: OpenStreetMap') && n > 15 && n < 60 && (await credits(page)).includes('OpenStreetMap'), `${n} gebouwen`);
      await page.getByRole('button', { name: 'Plan', exact: true }).click(); await page.waitForTimeout(600); await page.screenshot({ path: `${out}36-grens.png` }); await page.close();
      const cut = await start({ border: true, osmDown: () => true }); check('storing aan de grens gemeld', (await status(cut.page)).includes('buiten Vlaanderen ontbreken') && (await fact(cut.page, 'Gebouwen')) === '2'); await cut.page.close();
    })(),
    (async () => {
      down = true; const { page } = await start({ greenDown: () => down });
      check('storing van de Groenkaart gemeld', (await status(page)).includes('Groenkaart antwoordt niet') && (await fact(page, 'Gebouwen')) === '2');
      down = false; await page.getByRole('button', { name: 'Opnieuw laden' }).click(); await page.getByText(/bomen, waarvan/).waitFor({ timeout: 20000 }); check('Groenkaart opnieuw geladen', true); await page.close();
      const { page: p } = await start({ grbDown: true }); check('OpenStreetMap neemt over als het GRB uitvalt', Number(await fact(p, 'Gebouwen')) > 50, await fact(p, 'Gebouwen')); await p.close();
    })(),
  ]);
}

/** Bomen aanklikken, verbergen en in een variant rooien. */
async function trees() {
  const { page, click, open } = await planView({ flanders: true });
  // Midden in het bos van de nagebootste Groenkaart.
  const spot = [300, -300], place = async () => (await page.locator('.right').innerText()).match(/Lat, lon\s+([\d., ]+)/)?.[1].trim();
  const pick = async () => { await click(...spot); await page.locator('.right').getByRole('heading', { name: /^(Boom|Punt)$/ }).first().waitFor(); await page.waitForTimeout(500); return place(); };
  const first = await pick();
  check('boom aanklikbaar met hoogte', await page.getByRole('heading', { name: 'Boom', exact: true }).isVisible() && /Boomhoogte\s+9,0 m/.test(await page.locator('.right').innerText()), first);
  await page.screenshot({ path: `${out}37-boom.png` });
  await page.getByRole('button', { name: 'Verberg boom' }).click(); await page.getByRole('button', { name: 'Verberg boom' }).waitFor({ state: 'detached' });
  check('verborgen boom is weg', (await pick()) !== first);
  await open('Context'); await page.getByText('Gebouwen, wegen en groen', { exact: true }).click();
  const back = page.getByRole('button', { name: '1 verborgen boom terugzetten' }); await back.waitFor();
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Project bewaren' }).click()]); await d.saveAs(`${out}bomen.json`);
  await back.click(); await back.waitFor({ state: 'detached' }); check('boom teruggezet', (await pick()) === first);
  await open('Ontwerp'); await page.getByRole('button', { name: 'Nieuwe variant' }).click(); await pick();
  await page.getByRole('button', { name: /^Rooien in/ }).click(); await page.getByRole('button', { name: '1 gerooide boom terugzetten' }).waitFor();
  check('boom gerooid in de variant', (await pick()) !== first);
  await page.getByLabel('Toestand in het model').selectOption(''); await page.waitForTimeout(300); check('boom blijft in de bestaande toestand', (await pick()) === first);
  await page.locator('#project').setInputFiles(`${out}bomen.json`); await page.waitForTimeout(500); await idle(page); await open('Context');
  await page.getByRole('button', { name: '1 verborgen boom terugzetten' }).waitFor({ timeout: 20000 }); check('verborgen boom uit projectbestand', true);
  await page.close();
}

/** Zelf een snede trekken, verschuiven, omkeren en bewaren. */
async function cut() {
  const { page, at, click, open } = await planView();
  const rail = page.locator('.rail'), slider = page.getByLabel('Plaats van de snede'), box = await page.locator('#scene canvas').boundingBox();
  const shot = async (n) => { await page.screenshot({ path: `${out}${n}.png` }); return (await page.screenshot({ clip: { ...box, width: box.width - 100 } })).toString('base64'); };
  const says = async (t) => { await rail.locator('.cut', { hasText: t }).waitFor({ timeout: 8000 }); return true; };
  await rail.getByRole('button', { name: 'Snede' }).click(); check('snede start van west naar oost', await says('Z ↔ N'));
  await page.waitForTimeout(400); const plain = await shot('38-snede-vast');
  await rail.getByRole('button', { name: 'Trek lijn' }).click(); await page.locator('.hint', { hasText: 'begin (A)' }).waitFor();
  await page.keyboard.press('Escape'); check('afbreken keert terug naar de snede', await says('Z ↔ N'));
  await rail.getByRole('button', { name: 'Trek lijn' }).click(); await page.waitForTimeout(400);
  await click(-200, 200); await page.mouse.move(...at(200, -200)); await page.waitForTimeout(300);
  const live = await page.locator('.hint output').innerText(); check('lengte tijdens het trekken', /^lengte 5[67]\d,\d m$/.test(live), live);
  await click(200, -200); await says('ZO ↔ NW'); await page.waitForTimeout(500);
  const text = await rail.innerText(); check('lijn van zuidwest naar noordoost', /ZO ↔ NW/.test(text) && /A-B\s+5[67]\d m/.test(text), text.replace(/\s+/g, ' '));
  const own = await shot('39-snede-eigen'); check('beeld toont de eigen snede', own !== plain);
  await slider.evaluate((e) => { e.value = '30'; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(400);
  check('snede schuift evenwijdig', (await shot('40-snede-verschoven')) !== own && /ZO ↔ NW/.test(await rail.innerText()));
  await rail.getByRole('button', { name: 'Keer om' }).click(); await page.waitForTimeout(400); check('snede omgekeerd', (await says('NW ↔ ZO')) && (await slider.inputValue()) === '-30', await slider.inputValue());
  await shot('41-snede-omgekeerd');
  await rail.getByRole('button', { name: 'Plan' }).click(); await page.waitForTimeout(400); await shot('42-snede-plan');
  await open('Context'); const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Project bewaren' }).click()]); await d.saveAs(`${out}snede.json`);
  await rail.getByRole('button', { name: 'Snede' }).click(); await rail.getByRole('button', { name: 'Wis lijn' }).click();
  check('gewist: opnieuw west-oost', (await says('Z ↔ N')) && (await page.getByRole('button', { name: 'Wis lijn' }).count()) === 0);
  await page.waitForTimeout(400); check('beeld weer zoals in het begin', (await shot('43-snede-gewist')) === plain);
  await page.locator('#project').setInputFiles(`${out}snede.json`); await page.waitForTimeout(500); await idle(page);
  await rail.getByRole('button', { name: 'Snede' }).click(); await rail.getByRole('button', { name: 'Wis lijn' }).waitFor({ timeout: 20000 }); check('snede uit projectbestand', /NW ↔ ZO/.test(await rail.innerText()));
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(500);
  const low = await rail.getByRole('button', { name: 'Wis lijn' }).boundingBox(), scene = await page.locator('#scene').boundingBox(); await page.screenshot({ path: `${out}44-snede-gsm.png` });
  check('gsm: snedeknoppen vrij van het paneel', low.y + low.height <= scene.y + scene.height && low.x >= 0, `${Math.round(low.y + low.height)} / ${Math.round(scene.y + scene.height)}`);
  await page.close();
}

/** Bouwbreedte en bouwdiepte van een getekend volume aanpassen. */
async function resize() {
  const { page, click, open, near, num } = await planView();
  const set = async (label, v) => { await page.getByLabel(label).fill(String(v)); await page.getByLabel(label).press('Tab'); await page.waitForTimeout(400); };
  const area = async () => num(await fact(page, 'Grondvlak')), value = async (label) => Number(await page.getByLabel(label).inputValue());
  await open('Ontwerp'); await page.getByRole('button', { name: 'Rechthoek tekenen' }).click(); await click(-60, 40); await click(60, 40); await click(60, -40);
  await page.getByRole('heading', { name: 'Volume 1' }).waitFor();
  check('getekende breedte en diepte', near(await value('Bouwbreedte, m'), 120, 3) && near(await value('Bouwdiepte, m'), 80, 3), `${await value('Bouwbreedte, m')} × ${await value('Bouwdiepte, m')}`);
  await page.getByLabel('Dakvorm').selectOption('gable'); await page.screenshot({ path: `${out}45-maat-voor.png` });
  await set('Bouwbreedte, m', 60); await set('Bouwdiepte, m', 100);
  check('nieuwe maten', (await area()) === 6000 && (await value('Bouwbreedte, m')) === 60 && (await value('Bouwdiepte, m')) === 100, String(await area()));
  await page.screenshot({ path: `${out}46-maat-na.png` });
  await page.getByRole('button', { name: 'Andere voorgevel kiezen' }).click(); await page.waitForTimeout(400); check('andere voorgevel wisselt breedte en diepte', (await value('Bouwbreedte, m')) === 100 && (await value('Bouwdiepte, m')) === 60 && (await area()) === 6000);
  await set('Bouwdiepte, m', 900); await page.locator('.toast.error', { hasText: 'buiten het gebied' }).waitFor(); check('te grote maat geweigerd', (await area()) === 6000 && (await value('Bouwdiepte, m')) === 60, String(await value('Bouwdiepte, m')));
  await page.close();
}

const only = process.argv[2];
const jobs = { main, layout, analysis, fallback, screening, era, sets, design, survey, layers, share, flanders, trees, cut, resize };
const results = await Promise.allSettled((only ? [jobs[only]] : Object.values(jobs)).map((f) => f()));
for (const r of results) if (r.status === 'rejected') check('scenario', false, r.reason.message.slice(0, 600));
await browser.close(); await server.close();
console.log(failures.length ? `\n${failures.length} fouten` : '\nAlles geslaagd');
process.exit(failures.length ? 1 : 0);
