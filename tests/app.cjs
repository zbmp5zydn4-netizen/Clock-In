/* Spielt die App im Browser durch: node tests/app.cjs  (braucht Playwright mit Chromium) */
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'text/plain' }).end(fs.readFileSync(p));
});

const BUERO = { latitude: 52.52, longitude: 13.405, accuracy: 15 };
const WEG = { latitude: 52.53, longitude: 13.405, accuracy: 15 };
const SHOT = process.env.SHOTS;

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, locale: 'de-DE', timezoneId: 'Europe/Berlin', permissions: ['geolocation'], geolocation: BUERO, serviceWorkers: 'block', acceptDownloads: true });
  // Diese Tests prüfen die App ohne Konto
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.ZE_CONFIG = {};' }));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.clock.install({ time: new Date('2026-11-27T07:58:00+01:00') });
  await page.goto(url);
  const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('zeiterfassung.v1')));
  const step = async (name, fn) => { await fn(); console.log('  ok  ' + name); };
  const shot = async (n) => SHOT && page.screenshot({ path: path.join(SHOT, n + '.png'), fullPage: true });

  await step('Start: leer, Hinweis auf fehlenden Arbeitsort', async () => {
    await page.getByText('Nicht eingestempelt').waitFor();
    await page.getByText('Noch kein Arbeitsort eingestellt').waitFor();
  });

  await step('Arbeitsort aus aktuellem Standort übernehmen', async () => {
    await page.getByRole('button', { name: 'Arbeitsort festlegen' }).click();
    await page.locator('#o-name').fill('Büro');
    await page.getByRole('button', { name: /Standort übernehmen/ }).click();
    await page.getByText(/Standort übernommen/).waitFor();
    const s = await state();
    assert.equal(s.settings.ort.name, 'Büro');
    assert.ok(Math.abs(s.settings.ort.lat - 52.52) < 1e-5);
  });

  await step('Automatik: stempelt nach einer Minute ein, rückwirkend ab Ankunft', async () => {
    await page.locator('#tabs button[data-tab=heute]').click();
    await page.getByText('Am Arbeitsort').waitFor();
    await page.clock.runFor(30000);
    assert.equal((await state()).entries.length, 0);
    await page.clock.runFor(35000);
    await page.getByText(/Eingestempelt seit 07:58/).waitFor();
    const s = await state();
    assert.equal(s.entries.length, 1);
    assert.equal(s.entries[0].auto, true);
    assert.equal(s.entries[0].amOrt, true);
  });

  await step('Automatik: stempelt nach dem Verlassen aus', async () => {
    await page.clock.runFor(4 * 3600000);
    await ctx.setGeolocation(WEG);
    await page.clock.runFor(60000);
    assert.equal((await state()).entries[0].end, null);
    await page.clock.runFor(90000);
    await page.getByText('Nicht eingestempelt').waitFor();
    const e = (await state()).entries[0];
    assert.ok(e.end && e.end - e.start > 3.9 * 3600000 && e.end - e.start < 4.1 * 3600000);
    await page.getByText('Nicht am Arbeitsort.').waitFor();
  });

  await step('Zurück am Ort: wieder eingestempelt; von Hand aus -> Automatik wartet', async () => {
    await page.clock.runFor(30 * 60000);
    await ctx.setGeolocation(BUERO);
    await page.clock.runFor(75000);
    assert.equal((await state()).entries.length, 2);
    await page.clock.runFor(2 * 3600000);
    await page.getByRole('button', { name: 'Ausstempeln' }).click();
    await page.clock.runFor(10 * 60000);
    const s = await state();
    assert.equal(s.entries.length, 2);
    assert.equal(s.sperre, true);
    await page.getByText(/die Automatik wartet/).waitFor();
  });

  await step('Homeoffice von Hand: läuft auch fern vom Arbeitsort weiter', async () => {
    await ctx.setGeolocation(WEG);
    await page.clock.runFor(5 * 60000);
    assert.equal((await state()).sperre, false);
    await page.getByRole('button', { name: 'Homeoffice' }).click();
    await page.getByRole('button', { name: 'Einstempeln' }).click();
    await page.clock.runFor(60 * 60000);
    const s = await state();
    assert.equal(s.entries[2].end, null);
    assert.equal(s.entries[2].ort, 'Homeoffice');
    await page.getByRole('button', { name: 'Ausstempeln' }).click();
    await shot('heute');
  });

  await step('Zeit nachtragen, Überschneidung wird abgelehnt', async () => {
    await page.locator('#tabs button[data-tab=uebersicht]').click();
    await page.getByRole('button', { name: 'Zeit für anderen Tag nachtragen' }).click();
    await page.locator('#e-datum').fill('2026-11-27');
    await page.locator('#e-von').fill('09:00');
    await page.locator('#e-bis').fill('10:00');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText(/Überschneidet sich/).waitFor();
    await page.locator('#e-datum').fill('2026-11-26');
    await page.locator('#e-von').fill('08:00');
    await page.locator('#e-bis').fill('17:00');
    await page.locator('#e-notiz').fill('Inventur <b>');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText('Inventur <b>').waitFor();
    assert.equal((await state()).entries.length, 4);
  });

  await step('Übersicht: Woche rechnet mit Pausenabzug', async () => {
    // Do 9:00 Anwesenheit -> 8:30; Fr 4:00 + 2:00 + 1:00 mit Lücken -> 7:00
    const soll = await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('zeiterfassung.v1')); return ZE.fmtDur(ZE.rangeSummary(s, '2026-11-23', '2026-11-29', Date.now()).netto); });
    assert.ok(/^15:3\d$/.test(soll), soll);
    assert.equal(await page.locator('.kachel.gross .zahl').textContent(), soll);
    await page.getByRole('button', { name: 'Zeitraum', exact: true }).click();
    await page.locator('#f-von').fill('2026-11-26');
    await page.locator('#f-bis').fill('2026-11-26');
    await page.locator('#f-bis').blur();
    await page.waitForFunction(() => document.querySelector('.kachel.gross .zahl').textContent === '8:30');
    await page.getByRole('button', { name: 'Dieser Monat' }).click();
  });

  await step('Krankheitstage: Zeitraum ohne Wochenende', async () => {
    await page.locator('#tabs button[data-tab=krank]').click();
    await page.locator('#k-von').fill('2026-11-19');
    await page.locator('#k-bis').fill('2026-11-24');
    await page.locator('#k-bis').blur();
    await page.getByRole('button', { name: 'Eintragen' }).click();
    assert.deepEqual(Object.keys((await state()).krank).sort(), ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24']);
    await shot('krank');
  });

  await step('CSV: Monat Tag für Tag und Gesamtübersicht', async () => {
    await page.locator('#tabs button[data-tab=uebersicht]').click();
    await shot('uebersicht');
    const [d1] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Diesen Zeitraum/ }).click()]);
    assert.equal(d1.suggestedFilename(), 'arbeitszeit_2026-11-01_bis_2026-11-30.csv');
    const t1 = fs.readFileSync(await d1.path(), 'utf8');
    assert.ok(t1.startsWith('﻿Datum;Wochentag;Beginn'));
    assert.ok(t1.includes('19.11.2026;Do;;;;;;;krank;;'));
    assert.ok(t1.includes('26.11.2026;Do;08:00;17:00;9:00;0:30;8:30;8,50;Arbeit;Arbeit;Inventur <b>'));
    assert.ok(/Summe;;;;16:0\d;0:30;15:3\d;15,5\d;2 Arbeitstage, 4 Krankheitstage/.test(t1), t1);
    const [d2] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Gesamtübersicht/ }).click()]);
    const t2 = fs.readFileSync(await d2.path(), 'utf8');
    assert.ok(/November 2026;2;4;16:0\d;0:30;15:3\d;15,5\d/.test(t2), t2);
  });

  await step('Eintrag löschen braucht zwei Klicks', async () => {
    await page.locator('.tag-kopf').first().click();
    await page.locator('.tag-detail [data-act=bearbeiten]').first().click();
    await page.getByRole('button', { name: 'Löschen' }).click();
    assert.equal((await state()).entries.length, 4);
    await page.getByRole('button', { name: 'Wirklich löschen?' }).click();
    assert.equal((await state()).entries.length, 3);
  });

  await step('Kurzbefehl-Adressen stempeln', async () => {
    await page.goto(url + '?aktion=kommen&ort=Homeoffice');
    await page.getByText(/Eingestempelt seit .* Homeoffice/).waitFor();
    assert.ok(!page.url().includes('aktion'));
    await page.goto(url + '?aktion=gehen');
    await page.getByText('Nicht eingestempelt').waitFor();
  });

  await step('App war zu und man ist inzwischen weg: Ende wird zum Prüfen markiert', async () => {
    await ctx.setGeolocation(BUERO);
    await page.reload();
    await page.clock.runFor(70000);
    await page.getByText(/Eingestempelt seit/).waitFor();
    await ctx.setGeolocation(WEG);
    await page.clock.setSystemTime(new Date(Date.now() + 0)); // Uhr läuft weiter
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('zeiterfassung.v1')); s.gesehen -= 3600000; localStorage.setItem('zeiterfassung.v1', JSON.stringify(s)); });
    await page.reload();
    await page.clock.runFor(130000);
    await page.getByText('Ende prüfen').first().waitFor();
    assert.equal((await state()).entries.slice(-1)[0].pruefen, true);
  });

  await step('Einstellungen bleiben gespeichert', async () => {
    await page.locator('#tabs button[data-tab=einstellungen]').click();
    await page.locator('#s-start').fill('3');
    await page.locator('#p-min0').fill('45');
    await page.locator('#p-min0').blur();
    await page.reload();
    const s = await state();
    assert.equal(s.settings.startNach, 3);
    assert.equal(s.settings.pausen[0].min, 45);
    await page.locator('#tabs button[data-tab=einstellungen]').click();
    await shot('einstellungen');
  });

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('Browser-Tests bestanden');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
