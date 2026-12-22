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

const only = process.argv[2];
const jobs = { main, analysis, fallback };
const results = await Promise.allSettled((only ? [jobs[only]] : Object.values(jobs)).map((f) => f()));
for (const r of results) if (r.status === 'rejected') check('scenario', false, r.reason.message.slice(0, 600));
await browser.close(); await server.close();
console.log(failures.length ? `\n${failures.length} fouten` : '\nAlles geslaagd');
process.exit(failures.length ? 1 : 0);
