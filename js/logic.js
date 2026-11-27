/*
 * Zeiterfassung – Rechenkern ohne Oberfläche.
 * Läuft im Browser (window.ZE) und in Node (module.exports), damit er sich testen lässt.
 *
 * Zeiten sind Millisekunden seit 1970, Dauern Minuten, Tage 'JJJJ-MM-TT' in Ortszeit.
 */
(function (root) {
  'use strict';

  var MIN = 60000;

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function dateKey(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function parseKey(key) {
    var p = key.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }

  function addDays(key, n) {
    var d = parseKey(key);
    d.setDate(d.getDate() + n);
    return dateKey(d.getTime());
  }

  function timeOf(ms) {
    var d = new Date(ms);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /** 'JJJJ-MM-TT' + 'HH:MM' -> ms */
  function toMs(key, time) {
    var d = parseKey(key);
    var t = time.split(':');
    d.setHours(+t[0], +t[1], 0, 0);
    return d.getTime();
  }

  /** 455 -> '7:35' */
  function fmtDur(min) {
    min = Math.round(min);
    var sign = min < 0 ? '-' : '';
    min = Math.abs(min);
    return sign + Math.floor(min / 60) + ':' + pad(min % 60);
  }

  /** 455 -> '7,58' (Dezimalstunden mit Komma) */
  function fmtDec(min) {
    return (Math.round((min / 60) * 100) / 100).toFixed(2).replace('.', ',');
  }

  var WOCHENTAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  var MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

  function fmtDate(key) {
    var d = parseKey(key);
    return WOCHENTAGE[d.getDay()] + ' ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.';
  }

  function fmtDateLong(key) {
    var d = parseKey(key);
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
  }

  /** Montag bis Sonntag der Woche, in der der Tag liegt. */
  function weekRange(key) {
    var d = parseKey(key);
    var back = (d.getDay() + 6) % 7;
    var from = addDays(key, -back);
    return { from: from, to: addDays(from, 6) };
  }

  /** Erster bis letzter Tag des Monats, offset -1 = Vormonat. */
  function monthRange(key, offset) {
    var d = parseKey(key);
    var a = new Date(d.getFullYear(), d.getMonth() + (offset || 0), 1);
    var b = new Date(a.getFullYear(), a.getMonth() + 1, 0);
    return { from: dateKey(a.getTime()), to: dateKey(b.getTime()) };
  }

  function defaults() {
    return {
      v: 1,
      updatedAt: 0,
      settings: {
        ort: null, // { name, lat, lon, radius }
        auto: true,
        startNach: 1, // Minuten am Ort, bevor die Zeit läuft
        stoppNach: 2, // Minuten weg vom Ort, bevor die Zeit endet
        pauseAuto: true,
        pausen: [
          { ab: 6, min: 30 },
          { ab: 9, min: 45 }
        ]
      },
      entries: [], // { id, start, end|null, ort, auto, amOrt, pause, notiz, pruefen }
      krank: {}, // { 'JJJJ-MM-TT': true }
      sperre: false, // nach manuellem Ausstempeln am Ort: Automatik wartet, bis man einmal weg war
      gesehen: 0 // wann die Automatik zuletzt die Anwesenheit bestätigt hat
    };
  }

  /** Bringt geladene Daten in Form; Unbrauchbares fällt weg. */
  function normalize(raw) {
    var s = defaults();
    if (!raw || typeof raw !== 'object') return s;
    var rs = raw.settings || {};
    var st = s.settings;
    if (rs.ort && isFinite(rs.ort.lat) && isFinite(rs.ort.lon)) {
      st.ort = { name: String(rs.ort.name || 'Arbeit'), lat: +rs.ort.lat, lon: +rs.ort.lon, radius: clamp(+rs.ort.radius || 100, 30, 2000) };
    }
    if (typeof rs.auto === 'boolean') st.auto = rs.auto;
    if (isFinite(rs.startNach)) st.startNach = clamp(+rs.startNach, 0, 60);
    if (isFinite(rs.stoppNach)) st.stoppNach = clamp(+rs.stoppNach, 0, 60);
    if (typeof rs.pauseAuto === 'boolean') st.pauseAuto = rs.pauseAuto;
    if (Array.isArray(rs.pausen)) {
      st.pausen = rs.pausen
        .filter(function (p) {
          return p && isFinite(p.ab) && isFinite(p.min) && +p.min > 0;
        })
        .map(function (p) {
          return { ab: clamp(+p.ab, 0, 24), min: clamp(Math.round(+p.min), 1, 600) };
        })
        .slice(0, 4);
    }
    if (Array.isArray(raw.entries)) {
      s.entries = raw.entries
        .filter(function (e) {
          return e && isFinite(e.start) && (e.end == null || (isFinite(e.end) && e.end >= e.start));
        })
        .map(function (e) {
          return {
            id: String(e.id || newId()),
            start: +e.start,
            end: e.end == null ? null : +e.end,
            ort: String(e.ort || 'Arbeit'),
            auto: !!e.auto,
            amOrt: !!e.amOrt,
            pause: isFinite(e.pause) && +e.pause > 0 ? Math.round(+e.pause) : 0,
            notiz: String(e.notiz || ''),
            pruefen: !!e.pruefen
          };
        });
    }
    if (raw.krank && typeof raw.krank === 'object') {
      Object.keys(raw.krank).forEach(function (k) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(k) && raw.krank[k]) s.krank[k] = true;
      });
    }
    s.sperre = !!raw.sperre;
    s.gesehen = +raw.gesehen || 0;
    s.updatedAt = +raw.updatedAt || 0;
    return s;
  }

  function clamp(n, a, b) {
    return Math.min(b, Math.max(a, n));
  }

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function active(state) {
    for (var i = 0; i < state.entries.length; i++) if (state.entries[i].end == null) return state.entries[i];
    return null;
  }

  /**
   * Automatischer Pausenabzug für einen Tag.
   * arbeit   = Anwesenheit minus eingetragene Pausen (Minuten)
   * genommen = schon genommene Pause: Lücken zwischen Einträgen + eingetragene Pausen
   * Es wird nie mehr abgezogen, als über der Schwelle liegt: 6:10 Std. mit Regel
   * „ab 6 Std. 30 Min.“ ergibt 6:00, nicht 5:40.
   */
  function autoPause(arbeit, genommen, settings) {
    if (!settings.pauseAuto) return 0;
    var best = 0;
    settings.pausen.forEach(function (r) {
      var ueber = arbeit - r.ab * 60;
      if (ueber <= 0) return;
      best = Math.max(best, Math.min(r.min - genommen, ueber));
    });
    return Math.max(0, Math.round(best));
  }

  /** Fasst die Einträge eines Tages zusammen. Ein Eintrag zählt zu dem Tag, an dem er beginnt. */
  function daySummary(entries, settings, now) {
    var list = entries.slice().sort(function (a, b) {
      return a.start - b.start;
    });
    var brutto = 0;
    var eingetragen = 0;
    var luecken = 0;
    var lastEnd = null;
    list.forEach(function (e) {
      var end = e.end == null ? Math.max(now, e.start) : e.end;
      brutto += (end - e.start) / MIN;
      eingetragen += e.pause || 0;
      if (lastEnd != null && e.start > lastEnd) luecken += (e.start - lastEnd) / MIN;
      lastEnd = lastEnd == null ? end : Math.max(lastEnd, end);
    });
    eingetragen = Math.min(eingetragen, brutto);
    var arbeit = brutto - eingetragen;
    var abzug = autoPause(arbeit, luecken + eingetragen, settings);
    return {
      entries: list,
      brutto: brutto,
      pause: eingetragen + abzug,
      pauseAuto: abzug,
      netto: arbeit - abzug,
      von: list.length ? list[0].start : null,
      bis: list.length ? lastEnd : null,
      laeuft: list.some(function (e) {
        return e.end == null;
      })
    };
  }

  /** Alle Tage mit Einträgen oder Krankmeldung zwischen from und to (einschließlich). */
  function rangeSummary(state, from, to, now) {
    var byDay = {};
    state.entries.forEach(function (e) {
      var k = dateKey(e.start);
      if (k < from || k > to) return;
      (byDay[k] = byDay[k] || []).push(e);
    });
    Object.keys(state.krank).forEach(function (k) {
      if (k >= from && k <= to && !byDay[k]) byDay[k] = [];
    });
    var out = { from: from, to: to, days: [], brutto: 0, pause: 0, netto: 0, arbeitstage: 0, kranktage: 0 };
    Object.keys(byDay)
      .sort()
      .forEach(function (k) {
        var d = daySummary(byDay[k], state.settings, now);
        d.key = k;
        d.krank = !!state.krank[k];
        out.days.push(d);
        out.brutto += d.brutto;
        out.pause += d.pause;
        out.netto += d.netto;
        if (d.entries.length) out.arbeitstage++;
        if (d.krank) out.kranktage++;
      });
    return out;
  }

  /** Erster und letzter Tag, zu dem es Daten gibt (oder null). */
  function dataRange(state) {
    var keys = Object.keys(state.krank);
    state.entries.forEach(function (e) {
      keys.push(dateKey(e.start));
    });
    if (!keys.length) return null;
    keys.sort();
    return { from: keys[0], to: keys[keys.length - 1] };
  }

  /** Je Monat eine Zeile über alle Daten. */
  function monthSummaries(state, now) {
    var r = dataRange(state);
    if (!r) return [];
    var out = [];
    var cursor = monthRange(r.from, 0);
    while (cursor.from <= r.to) {
      var s = rangeSummary(state, cursor.from, cursor.to, now);
      var d = parseKey(cursor.from);
      s.label = MONATE[d.getMonth()] + ' ' + d.getFullYear();
      s.monat = cursor.from.slice(0, 7);
      if (s.days.length) out.push(s);
      cursor = monthRange(cursor.from, 1);
    }
    return out;
  }

  // ---------- CSV ----------

  function cell(v) {
    v = v == null ? '' : String(v);
    // Schutz vor Formeln, die Excel aus Notizen machen würde
    if (/^[=+\-@\t\r]/.test(v) && !/^-?\d+(,\d+)?$/.test(v)) v = "'" + v;
    return /[";\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  function csv(rows) {
    return (
      rows
        .map(function (r) {
          return r.map(cell).join(';');
        })
        .join('\r\n') + '\r\n'
    );
  }

  /** Tagesliste eines Zeitraums, z. B. eines Monats. */
  function csvTage(sum) {
    var rows = [['Datum', 'Wochentag', 'Beginn', 'Ende', 'Anwesenheit (h:mm)', 'Pause (h:mm)', 'Arbeitszeit (h:mm)', 'Arbeitszeit (Std. dezimal)', 'Status', 'Ort', 'Notiz']];
    sum.days.forEach(function (d) {
      var orte = [];
      var notizen = [];
      d.entries.forEach(function (e) {
        if (orte.indexOf(e.ort) < 0) orte.push(e.ort);
        if (e.notiz) notizen.push(e.notiz);
      });
      var has = d.entries.length > 0;
      rows.push([
        fmtDateLong(d.key),
        WOCHENTAGE[parseKey(d.key).getDay()],
        has ? timeOf(d.von) : '',
        has ? (d.laeuft ? 'läuft' : timeOf(d.bis)) : '',
        has ? fmtDur(d.brutto) : '',
        has ? fmtDur(d.pause) : '',
        has ? fmtDur(d.netto) : '',
        has ? fmtDec(d.netto) : '',
        d.krank ? (has ? 'Arbeit + krank' : 'krank') : 'Arbeit',
        orte.join(', '),
        notizen.join(' | ')
      ]);
    });
    rows.push(['Summe', '', '', '', fmtDur(sum.brutto), fmtDur(sum.pause), fmtDur(sum.netto), fmtDec(sum.netto), sum.arbeitstage + ' Arbeitstage, ' + sum.kranktage + ' Krankheitstage', '', '']);
    return csv(rows);
  }

  /** Gesamtübersicht: je Monat eine Zeile, am Ende die Summe. */
  function csvMonate(state, now) {
    var rows = [['Monat', 'Arbeitstage', 'Krankheitstage', 'Anwesenheit (h:mm)', 'Pause (h:mm)', 'Arbeitszeit (h:mm)', 'Arbeitszeit (Std. dezimal)']];
    var t = { a: 0, k: 0, b: 0, p: 0, n: 0 };
    monthSummaries(state, now).forEach(function (m) {
      rows.push([m.label, m.arbeitstage, m.kranktage, fmtDur(m.brutto), fmtDur(m.pause), fmtDur(m.netto), fmtDec(m.netto)]);
      t.a += m.arbeitstage;
      t.k += m.kranktage;
      t.b += m.brutto;
      t.p += m.pause;
      t.n += m.netto;
    });
    rows.push(['Gesamt', t.a, t.k, fmtDur(t.b), fmtDur(t.p), fmtDur(t.n), fmtDec(t.n)]);
    return csv(rows);
  }

  // ---------- Standort ----------

  /** Entfernung zweier Punkte in Metern. */
  function distance(lat1, lon1, lat2, lon2) {
    var R = 6371000;
    var rad = Math.PI / 180;
    var dLat = (lat2 - lat1) * rad;
    var dLon = (lon2 - lon1) * rad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  /**
   * Verarbeitet eine Standortmessung.
   * g = { inside: true|false|null, since: ms } – since ist der Moment des letzten Wechsels.
   * Ungenaue Messungen werden übergangen; am Rand gilt der bisherige Zustand,
   * damit die Zeit nicht flattert.
   */
  function geoFix(g, dist, acc, radius, now) {
    if (!(acc <= Math.max(150, radius))) return g;
    var inside;
    if (dist <= radius) inside = true;
    else if (dist > radius * 1.2 + 15) inside = false;
    else inside = g.inside == null ? true : g.inside;
    if (inside === g.inside) return g;
    return { inside: inside, since: now };
  }

  /**
   * Entscheidet, ob die Automatik jetzt stempeln soll.
   * Rückgabe: { action: 'start'|'stop'|null, at: ms, entsperren: bool }
   * Die Zeit zählt rückwirkend ab dem Moment der Ankunft bzw. des Gehens.
   */
  function geoDecide(g, state, now) {
    var st = state.settings;
    var out = { action: null, at: 0, entsperren: false };
    if (!st.auto || !st.ort || g.inside == null) return out;
    var akt = active(state);
    if (g.inside) {
      if (!akt && !state.sperre && now - g.since >= st.startNach * MIN) {
        out.action = 'start';
        out.at = g.since;
      }
    } else {
      if (state.sperre) out.entsperren = true;
      if (akt && akt.amOrt && now - g.since >= st.stoppNach * MIN) {
        out.action = 'stop';
        out.at = Math.max(g.since, akt.start);
      }
    }
    return out;
  }

  var api = {
    MIN: MIN,
    MONATE: MONATE,
    WOCHENTAGE: WOCHENTAGE,
    pad: pad,
    dateKey: dateKey,
    parseKey: parseKey,
    addDays: addDays,
    timeOf: timeOf,
    toMs: toMs,
    fmtDur: fmtDur,
    fmtDec: fmtDec,
    fmtDate: fmtDate,
    fmtDateLong: fmtDateLong,
    weekRange: weekRange,
    monthRange: monthRange,
    defaults: defaults,
    normalize: normalize,
    newId: newId,
    active: active,
    autoPause: autoPause,
    daySummary: daySummary,
    rangeSummary: rangeSummary,
    dataRange: dataRange,
    monthSummaries: monthSummaries,
    csvTage: csvTage,
    csvMonate: csvMonate,
    distance: distance,
    geoFix: geoFix,
    geoDecide: geoDecide
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZE = api;
})(typeof window !== 'undefined' ? window : this);
