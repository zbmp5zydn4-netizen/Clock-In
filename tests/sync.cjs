/*
 * Prüft Anmeldung und Abgleich mit einem nachgebauten Server:
 *   node tests/sync.cjs
 * js/remote.js (die echte Supabase-Anbindung) wird dabei ersetzt; die Datenbank-Regeln
 * selbst stehen in supabase/schema.sql.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const web = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'text/plain' }).end(fs.readFileSync(p));
});

// ---------- nachgebauter Server ----------
const srv = { offline: false, users: {}, data: {}, pushes: 0 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/;
const of = (uid) => (srv.data[uid] = srv.data[uid] || { entries: new Map(), krank: new Set(), settings: null, token: '' });
const ops = {
  signUp(email, pw) {
    if (srv.users[email]) return { error: 'Für diese E-Mail gibt es schon ein Konto. Melde dich an.' };
    srv.users[email] = { id: crypto.randomUUID(), pw };
    return { user: { id: srv.users[email].id, email } };
  },
  signIn(email, pw) {
    const u = srv.users[email];
    return u && u.pw === pw ? { user: { id: u.id, email } } : { error: 'E-Mail oder Passwort stimmt nicht.' };
  },
  pull(uid) {
    const d = of(uid);
    return { entries: [...d.entries.values()], krank: Object.fromEntries([...d.krank].map((k) => [k, true])), settings: d.settings, token: d.token };
  },
  push(uid, x) {
    const d = of(uid);
    srv.pushes++;
    x.deletes.forEach((id) => d.entries.delete(id));
    x.upserts.forEach((e) => {
      assert.ok(UUID.test(e.id), 'Eintrag ohne UUID: ' + e.id);
      const offen = [...d.entries.values()].find((o) => o.end == null && o.id !== e.id);
      if (e.end == null && offen) throw new Error('REJECT zweiter laufender Eintrag');
      d.entries.set(e.id, e);
    });
    x.krankDel.forEach((k) => d.krank.delete(k));
    x.krankAdd.forEach((k) => d.krank.add(k));
    if (x.settings) {
      d.settings = x.settings;
      d.token = x.token;
    }
    return true;
  }
};
/** Was der Kurzbefehl auf dem echten Server auslöst. */
function kurzbefehl(token, aktion) {
  const d = Object.values(srv.data).find((x) => x.token === token);
  if (!d) return 'Unbekannter Schlüssel';
  const offen = [...d.entries.values()].find((e) => e.end == null);
  if (aktion === 'kommen') {
    if (offen) return 'Schon eingestempelt';
    const id = crypto.randomUUID();
    d.entries.set(id, { id, start: Date.now(), end: null, ort: 'Arbeit', auto: true, amOrt: true, pause: 0, notiz: '', pruefen: false });
    return 'Eingestempelt';
  }
  if (!offen) return 'Nicht eingestempelt';
  offen.end = Date.now();
  return 'Ausgestempelt';
}

const MOCK = `
window.ZE_REMOTE = (function () {
  function call(op) {
    var args = [].slice.call(arguments, 1);
    return window.__srv(op, args).catch(function (e) { var x = new Error(e.message); x.offline = /OFFLINE/.test(e.message); throw x; });
  }
  function uid() { return localStorage.getItem('mock.uid'); }
  function keep(r) { if (r.user) localStorage.setItem('mock.uid', JSON.stringify(r.user)); return r; }
  return {
    stampUrl: 'https://beispiel.supabase.co/rest/v1/rpc/ze_stempeln', apiKey: 'sb_publishable_test',
    session: function () { return Promise.resolve(JSON.parse(uid() || 'null')); },
    signIn: function (e, p) { return call('signIn', e, p).then(keep); },
    signUp: function (e, p) { return call('signUp', e, p).then(keep); },
    signOut: function () { localStorage.removeItem('mock.uid'); return Promise.resolve(); },
    pull: function () { return call('pull', JSON.parse(uid()).id); },
    push: function (d) { return call('push', JSON.parse(uid()).id, d); }
  };
})();`;

(async () => {
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${web.address().port}/`;
  const browser = await chromium.launch();
  const errors = [];
  async function geraet(vorher) {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block' });
    await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.ZE_CONFIG = {};' }));
    await ctx.route('**/js/remote.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: MOCK }));
    await ctx.exposeBinding('__srv', (_s, op, args) => {
      if (srv.offline) throw new Error('OFFLINE');
      return ops[op](...args);
    });
    if (vorher) await ctx.addInitScript(vorher);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    page.login = async (mail, pw, neu) => {
      await page.locator('#l-mail').fill(mail);
      await page.locator('#l-pw').fill(pw);
      await page.getByRole('button', { name: neu ? 'Neues Konto anlegen' : 'Anmelden', exact: true }).click();
    };
    page.abgleich = async () => {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForTimeout(700);
    };
    page.tab = (t) => page.locator(`#tabs button[data-tab=${t}]`).click();
    return page;
  }
  const step = async (name, fn) => { await fn(); console.log('  ok  ' + name); };
  const daten = (mail) => of(srv.users[mail].id);

  const A = await geraet();
  await step('Ohne Anmeldung: nur das Anmeldeformular', async () => {
    await A.getByRole('heading', { name: 'Anmelden' }).waitFor();
    assert.equal(await A.locator('#tabs').isHidden(), true);
    await A.login('ich@example.com', 'geheim1', false);
    await A.getByText('E-Mail oder Passwort stimmt nicht.').waitFor();
    await A.login('ich', 'geheim1', true);
    await A.getByText('Bitte eine gültige E-Mail-Adresse eingeben.').waitFor();
  });

  await step('Konto anlegen: App erscheint, Schlüssel für Kurzbefehle entsteht', async () => {
    await A.login('ich@example.com', 'geheim1', true);
    await A.getByText('Nicht eingestempelt').waitFor();
    await A.waitForFunction(() => document.getElementById('sync').textContent === 'gesichert');
    assert.equal(daten('ich@example.com').token.length, 48);
    await A.tab('einstellungen');
    assert.equal(await A.locator('#k-tok').inputValue(), daten('ich@example.com').token);
    assert.ok((await A.locator('#k-url').inputValue()).endsWith('/rest/v1/rpc/ze_stempeln?apikey=sb_publishable_test'));
    await A.getByText('Angemeldet als').waitFor();
    if (process.env.SHOTS) await A.screenshot({ path: path.join(process.env.SHOTS, 'kurzbefehle.png'), fullPage: true });
  });

  await step('Arbeitsort per Adresssuche festlegen', async () => {
    await A.route('https://nominatim.openstreetmap.org/**', (r) => {
      assert.ok(decodeURIComponent(r.request().url()).includes('q=Domkloster 4, Köln'));
      r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify([{ lat: '50.9412784', lon: '6.9582814', display_name: 'Kölner Dom, 4, Domkloster, Köln <b>' }]) });
    });
    await A.locator('#o-adresse').fill('Domkloster 4, Köln');
    await A.locator('#o-adresse').press('Enter');
    await A.getByRole('button', { name: /Kölner Dom/ }).click();
    await A.getByText('Gespeichert: Kölner Dom').waitFor();
    assert.equal(await A.locator('#o-lat').inputValue(), '50.941278');
    await A.waitForTimeout(2000);
    assert.deepEqual(daten('ich@example.com').settings.ort, { name: 'Arbeit', lat: 50.941278, lon: 6.958281, radius: 100 });
  });

  await step('Einstempeln landet auf dem Server und auf dem zweiten Gerät', async () => {
    await A.tab('heute');
    await A.getByRole('button', { name: 'Einstempeln' }).click();
    await A.waitForTimeout(2000);
    assert.equal([...daten('ich@example.com').entries.values()].filter((e) => e.end == null).length, 1);
    var B = await geraet();
    await B.login('ich@example.com', 'geheim1', false);
    await B.getByText(/Eingestempelt seit/).waitFor();
    A.B = B;
  });

  await step('Kurzbefehl „gehen“ stempelt aus; beide Geräte zeigen es', async () => {
    assert.equal(kurzbefehl(daten('ich@example.com').token, 'gehen'), 'Ausgestempelt');
    await A.abgleich();
    await A.getByText('Nicht eingestempelt').waitFor();
    await A.B.abgleich();
    await A.B.getByText('Nicht eingestempelt').waitFor();
  });

  await step('Kurzbefehl „kommen“ und gleichzeitig von Hand: es bleibt ein laufender Eintrag', async () => {
    kurzbefehl(daten('ich@example.com').token, 'kommen');
    await A.getByRole('button', { name: 'Einstempeln' }).click(); // Gerät weiß noch nichts vom Kurzbefehl
    await A.waitForTimeout(2200);
    const offen = [...daten('ich@example.com').entries.values()].filter((e) => e.end == null);
    assert.equal(offen.length, 1);
    assert.equal(offen[0].auto, true);
    assert.equal(await A.locator('.eintraege li').count(), 2);
    await A.getByRole('button', { name: 'Ausstempeln' }).click();
    await A.waitForTimeout(2000);
    assert.equal([...daten('ich@example.com').entries.values()].filter((e) => e.end == null).length, 0);
  });

  await step('Funkloch: Änderungen bleiben liegen und werden nachgetragen', async () => {
    srv.offline = true;
    await A.tab('krank');
    await A.locator('#k-von').fill('2026-11-18');
    await A.locator('#k-bis').fill('2026-11-18');
    await A.locator('#k-bis').blur();
    await A.getByRole('button', { name: 'Eintragen' }).click();
    await A.waitForFunction(() => document.getElementById('sync').textContent.startsWith('offline'));
    assert.equal(daten('ich@example.com').krank.size, 0);
    await A.reload(); // auch ein Neustart verliert nichts
    await A.tab('krank');
    await A.getByText('18.11.2026').waitFor();
    srv.offline = false;
    await A.abgleich();
    assert.deepEqual([...daten('ich@example.com').krank], ['2026-11-18']);
    await A.B.abgleich();
    await A.B.tab('krank');
    await A.B.getByText('18.11.2026').waitFor();
  });

  await step('Löschen und Einstellungen wandern mit', async () => {
    await A.B.getByRole('button', { name: 'Entfernen' }).click();
    await A.B.getByRole('button', { name: 'Wirklich?' }).click();
    await A.B.tab('einstellungen');
    await A.B.locator('#s-stopp').fill('7');
    await A.B.locator('#s-stopp').blur();
    await A.B.waitForTimeout(2000);
    assert.equal(daten('ich@example.com').krank.size, 0);
    assert.equal(daten('ich@example.com').settings.stoppNach, 7);
    await A.abgleich();
    await A.tab('einstellungen');
    assert.equal(await A.locator('#s-stopp').inputValue(), '7');
    await A.tab('krank');
    await A.getByText('Keine Krankheitstage erfasst.').waitFor();
  });

  await step('Abmelden räumt das Gerät leer; ein Kollege sieht nichts davon', async () => {
    await A.tab('einstellungen');
    await A.getByRole('button', { name: 'Abmelden' }).click();
    await A.getByRole('heading', { name: 'Anmelden' }).waitFor();
    assert.equal(await A.evaluate(() => JSON.parse(localStorage.getItem('zeiterfassung.v1')).entries.length), 0);
    await A.login('kollege@example.com', 'geheim2', true);
    await A.getByText('Heute noch nichts erfasst').waitFor();
    await A.waitForFunction(() => document.getElementById('sync').textContent === 'gesichert');
    assert.equal(daten('kollege@example.com').entries.size, 0);
    assert.equal(daten('ich@example.com').entries.size, 2);
    assert.notEqual(daten('kollege@example.com').token, daten('ich@example.com').token);
  });

  await step('Zeiten von vor der Anmeldung wandern ins neue Konto', async () => {
    const alt = { v: 1, updatedAt: 5, settings: { startNach: 4 }, entries: [{ id: 'abc123', start: Date.now() - 7200000, end: Date.now() - 3600000, ort: 'Homeoffice' }], krank: { '2026-10-01': true } };
    const C = await geraet(`if (!localStorage.getItem('zeiterfassung.v1')) localStorage.setItem('zeiterfassung.v1', ${JSON.stringify(JSON.stringify(alt))});`);
    await C.login('neu@example.com', 'geheim3', true);
    await C.getByText('Homeoffice').first().waitFor();
    await C.waitForFunction(() => document.getElementById('sync').textContent === 'gesichert');
    const d = daten('neu@example.com');
    assert.equal(d.entries.size, 1);
    assert.equal([...d.entries.values()][0].ort, 'Homeoffice');
    assert.deepEqual([...d.krank], ['2026-10-01']);
    assert.equal(d.settings.startNach, 4);
    const n = srv.pushes;
    await C.abgleich();
    await C.abgleich();
    assert.equal(srv.pushes, n, 'ohne Änderung wird nichts hochgeladen');
  });

  assert.deepEqual(errors, []);
  await browser.close();
  web.close();
  console.log('Abgleich-Tests bestanden');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
