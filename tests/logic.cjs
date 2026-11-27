/* Prüft den Rechenkern: node tests/logic.cjs */
const assert = require('node:assert/strict');
const ZE = require('../js/logic.js');

const t = (key, time) => ZE.toMs(key, time);
const entry = (key, a, b, extra) => Object.assign({ id: a + key, start: t(key, a), end: b ? t(key, b) : null, ort: 'Arbeit', pause: 0, notiz: '' }, extra);
const S = ZE.defaults().settings;
let n = 0;
const test = (name, fn) => {
  fn();
  n++;
  console.log('  ok  ' + name);
};

test('Format', () => {
  assert.equal(ZE.fmtDur(455), '7:35');
  assert.equal(ZE.fmtDur(5), '0:05');
  assert.equal(ZE.fmtDec(455), '7,58');
  assert.equal(ZE.fmtDateLong('2026-11-27'), '27.11.2026');
});

test('Woche und Monat', () => {
  assert.deepEqual(ZE.weekRange('2026-11-27'), { from: '2026-11-23', to: '2026-11-29' });
  assert.deepEqual(ZE.weekRange('2026-11-29'), { from: '2026-11-23', to: '2026-11-29' });
  assert.deepEqual(ZE.monthRange('2026-11-27', 0), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(ZE.monthRange('2026-01-15', -1), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(ZE.monthRange('2028-01-31', 1), { from: '2028-02-01', to: '2028-02-29' });
});

test('Pausenabzug nach Schwellen', () => {
  assert.equal(ZE.autoPause(5 * 60, 0, S), 0);
  assert.equal(ZE.autoPause(6 * 60, 0, S), 0);
  assert.equal(ZE.autoPause(6 * 60 + 10, 0, S), 10); // nie unter die Schwelle
  assert.equal(ZE.autoPause(8 * 60, 0, S), 30);
  assert.equal(ZE.autoPause(9 * 60 + 30, 0, S), 30); // 9:00 Arbeit, 45 Min. erst darüber
  assert.equal(ZE.autoPause(10 * 60, 0, S), 45);
  assert.equal(ZE.autoPause(8 * 60, 20, S), 10); // 20 Min. schon genommen
  assert.equal(ZE.autoPause(8 * 60, 40, S), 0);
  assert.equal(ZE.autoPause(10 * 60, 0, Object.assign({}, S, { pauseAuto: false })), 0);
});

test('Tag: durchgehend 8:30 Std. -> 30 Min. Abzug', () => {
  const d = ZE.daySummary([entry('2026-11-02', '08:00', '16:30')], S, 0);
  assert.equal(d.brutto, 510);
  assert.equal(d.pause, 30);
  assert.equal(d.netto, 480);
});

test('Tag: ausgestempelte Mittagspause zählt als Pause', () => {
  const d = ZE.daySummary([entry('2026-11-02', '13:00', '17:00'), entry('2026-11-02', '08:00', '12:15')], S, 0);
  assert.equal(d.brutto, 495);
  assert.equal(d.pauseAuto, 0);
  assert.equal(d.netto, 495);
  assert.equal(ZE.timeOf(d.von), '08:00');
  assert.equal(ZE.timeOf(d.bis), '17:00');
});

test('Tag: eingetragene Pause wird abgezogen und angerechnet', () => {
  const d = ZE.daySummary([entry('2026-11-02', '08:00', '17:00', { pause: 20 })], S, 0);
  assert.equal(d.brutto, 540);
  assert.equal(d.pause, 30); // 20 eingetragen + 10 automatisch
  assert.equal(d.netto, 510);
});

test('Tag: laufender Eintrag rechnet bis jetzt', () => {
  const d = ZE.daySummary([entry('2026-11-02', '08:00', null)], S, t('2026-11-02', '10:00'));
  assert.equal(d.netto, 120);
  assert.equal(d.laeuft, true);
});

const state = ZE.normalize({
  entries: [
    entry('2026-10-30', '08:00', '16:30'),
    entry('2026-11-02', '08:00', '16:30'),
    entry('2026-11-03', '09:00', '12:00', { ort: 'Homeoffice', notiz: '=SUMME(A1)' }),
    entry('2026-11-03', '22:00', null, { end: t('2026-11-04', '01:00') })
  ],
  krank: { '2026-11-04': true, '2026-11-05': true, unsinn: true }
});

test('Zeitraum: Summen, Arbeitstage, Krankheitstage', () => {
  const s = ZE.rangeSummary(state, '2026-11-01', '2026-11-30', 0);
  assert.equal(s.days.length, 4);
  assert.equal(s.arbeitstage, 2);
  assert.equal(s.kranktage, 2);
  assert.equal(s.netto, 480 + 180 + 180); // Nachtschicht zählt zum Starttag
  assert.equal(ZE.rangeSummary(state, '2026-11-02', '2026-11-02', 0).netto, 480);
});

test('Monate über alle Daten', () => {
  const m = ZE.monthSummaries(state, 0);
  assert.deepEqual(
    m.map((x) => [x.label, x.netto]),
    [
      ['Oktober 2026', 480],
      ['November 2026', 840]
    ]
  );
});

test('CSV: Trennzeichen, Summe, Formelschutz', () => {
  const lines = ZE.csvTage(ZE.rangeSummary(state, '2026-11-01', '2026-11-30', 0)).trim().split('\r\n');
  assert.equal(lines.length, 6);
  assert.equal(lines[1], '02.11.2026;Mo;08:00;16:30;8:30;0:30;8:00;8,00;Arbeit;Arbeit;');
  assert.ok(lines[2].endsWith("Homeoffice, Arbeit;'=SUMME(A1)"), lines[2]);
  assert.equal(lines[3], '04.11.2026;Mi;;;;;;;krank;;');
  assert.ok(lines[5].startsWith('Summe;;;;14:30;0:30;14:00;14,00;2 Arbeitstage, 2 Krankheitstage'));
  const g = ZE.csvMonate(state, 0).trim().split('\r\n');
  assert.equal(g[1], 'Oktober 2026;1;0;8:30;0:30;8:00;8,00');
  assert.equal(g[3], 'Gesamt;3;2;23:00;1:00;22:00;22,00');
});

test('Entfernung', () => {
  const d = ZE.distance(52.52, 13.405, 52.521, 13.405);
  assert.ok(d > 105 && d < 117, String(d));
});

test('Standort: Wechsel, Randzone, ungenaue Messung', () => {
  let g = { inside: null, since: 0 };
  g = ZE.geoFix(g, 500, 20, 100, 1000);
  assert.deepEqual(g, { inside: false, since: 1000 });
  assert.equal(ZE.geoFix(g, 50, 400, 100, 2000), g); // zu ungenau
  g = ZE.geoFix(g, 50, 20, 100, 3000);
  assert.deepEqual(g, { inside: true, since: 3000 });
  assert.equal(ZE.geoFix(g, 120, 20, 100, 4000), g); // Randzone: bleibt drin
  assert.equal(ZE.geoFix(g, 136, 20, 100, 5000).inside, false);
});

test('Automatik: Start nach Wartezeit, rückwirkend ab Ankunft', () => {
  const s = ZE.defaults();
  s.settings.ort = { name: 'Büro', lat: 0, lon: 0, radius: 100 };
  const g = { inside: true, since: 100000 };
  assert.equal(ZE.geoDecide(g, s, 100000 + 30000).action, null);
  assert.deepEqual(ZE.geoDecide(g, s, 100000 + 60000), { action: 'start', at: 100000, entsperren: false });
  s.sperre = true; // manuell ausgestempelt, noch am Ort
  assert.equal(ZE.geoDecide(g, s, 100000 + 600000).action, null);
  assert.equal(ZE.geoDecide({ inside: false, since: 1 }, s, 2).entsperren, true);
  s.sperre = false;
  s.settings.auto = false;
  assert.equal(ZE.geoDecide(g, s, 100000 + 600000).action, null);
});

test('Automatik: Stopp nur für Einträge am Arbeitsort', () => {
  const s = ZE.defaults();
  s.settings.ort = { name: 'Büro', lat: 0, lon: 0, radius: 100 };
  s.entries.push({ id: 'a', start: 1000, end: null, ort: 'Homeoffice', amOrt: false });
  const g = { inside: false, since: 500000 };
  assert.equal(ZE.geoDecide(g, s, 500000 + 10 * 60000).action, null); // Homeoffice läuft weiter
  s.entries[0].amOrt = true;
  assert.equal(ZE.geoDecide(g, s, 500000 + 60000).action, null);
  assert.deepEqual(ZE.geoDecide(g, s, 500000 + 120000), { action: 'stop', at: 500000, entsperren: false });
});

test('normalize wirft Unbrauchbares weg', () => {
  const s = ZE.normalize({ entries: [{ start: 'x' }, { start: 5, end: 2 }, { start: 5, end: 9 }], settings: { startNach: 999, pausen: [{ ab: 6, min: 0 }] } });
  assert.equal(s.entries.length, 1);
  assert.equal(s.settings.startNach, 60);
  assert.equal(s.settings.pausen.length, 0);
  assert.equal(ZE.normalize(null).entries.length, 0);
});

console.log(n + ' Tests bestanden');
