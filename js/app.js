/*
 * Zeiterfassung – Oberfläche, Speicher und Standort-Automatik.
 * Der Rechenkern steht in logic.js (window.ZE).
 */
(function () {
  'use strict';

  var KEY = 'zeiterfassung.v1';
  var ORTE = ['Arbeit', 'Homeoffice', 'Unterwegs'];
  var inClaude = !!(window.claude && typeof window.claude.use === 'function');
  var remote = inClaude ? null : window.ZE_REMOTE || null;
  var SNAP = 'zeiterfassung.sync.v1';
  var VERSION = 5;
  var APP_URL = 'https://zbmp5zydn4-netizen.github.io/Clock-In/';

  var state = load();
  var ui = { tab: 'heute', bereich: 'woche', von: '', bis: '', offen: '', ortWahl: 'Arbeit', krankVon: '', krankBis: '', ohneWe: true };
  var geo = { g: { inside: null, since: 0 }, dist: null, acc: null, status: 'aus', watch: null, lastTick: Date.now(), luecke: false };
  var lastGesehen = 0;

  var $view = document.getElementById('view');
  var $dlg = document.getElementById('dlg');
  var $toast = document.getElementById('toast');
  var $sync = document.getElementById('sync');

  // ---------- Speicher ----------

  function load() {
    try {
      return ZE.normalize(JSON.parse(localStorage.getItem(KEY) || 'null'));
    } catch (e) {
      return ZE.defaults();
    }
  }

  function saveLocal() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      /* privater Modus: läuft weiter, bis die Seite geschlossen wird */
    }
  }

  function save() {
    state.updatedAt = Date.now();
    saveLocal();
    cloud.schedule();
    sync.schedule(1200);
  }

  // ---------- Konto und Abgleich mit Supabase ----------

  function isUuid(id) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function newToken() {
    var b = crypto.getRandomValues(new Uint8Array(24));
    return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }

  function core(e) {
    return JSON.stringify([e.start, e.end, e.ort, !!e.auto, !!e.amOrt, e.pause || 0, e.notiz || '', !!e.pruefen]);
  }

  function emptySnap() {
    return { uid: '', email: '', entries: {}, krank: {}, settings: '', token: '' };
  }

  /*
   * snap ist der Stand, den der Server zuletzt bestätigt hat. Was in state anders ist,
   * muss noch hochgeladen werden – das übersteht auch Funklöcher und Neustarts.
   */
  var sync = {
    on: !!remote,
    user: null,
    ready: !remote,
    snap: emptySnap(),
    busy: false,
    again: false,
    timer: null,

    loadSnap: function () {
      try {
        var s = JSON.parse(localStorage.getItem(SNAP) || 'null');
        if (s && s.uid) sync.snap = Object.assign(emptySnap(), s);
      } catch (e) {
        /* dann eben leer */
      }
    },
    saveSnap: function () {
      try {
        localStorage.setItem(SNAP, JSON.stringify(sync.snap));
      } catch (e) {
        /* egal */
      }
    },

    pending: function () {
      var sn = sync.snap;
      var d = { upserts: [], deletes: [], krankAdd: [], krankDel: [], settings: null, token: sn.token };
      var seen = {};
      state.entries.forEach(function (e) {
        seen[e.id] = true;
        if (sn.entries[e.id] !== core(e)) d.upserts.push(e);
      });
      Object.keys(sn.entries).forEach(function (id) {
        if (!seen[id]) d.deletes.push(id);
      });
      Object.keys(state.krank).forEach(function (k) {
        if (!sn.krank[k]) d.krankAdd.push(k);
      });
      Object.keys(sn.krank).forEach(function (k) {
        if (!state.krank[k]) d.krankDel.push(k);
      });
      if (JSON.stringify(state.settings) !== sn.settings) d.settings = state.settings;
      d.count = d.upserts.length + d.deletes.length + d.krankAdd.length + d.krankDel.length + (d.settings ? 1 : 0);
      return d;
    },

    /** Übernimmt den Serverstand und legt die noch nicht hochgeladenen eigenen Änderungen darüber. */
    merge: function (server, keepLocal) {
      var sn = sync.snap;
      var erstesMal = !sn.settings && !Object.keys(sn.entries).length;
      var d = keepLocal ? sync.pending() : { upserts: [], deletes: [], krankAdd: [], krankDel: [], settings: null };
      var byId = {};
      var starts = {};
      var serverOffen = null;
      server.entries.forEach(function (e) {
        byId[e.id] = e;
        starts[e.start] = true;
        if (e.end == null) serverOffen = e.id;
      });
      d.deletes.forEach(function (id) {
        delete byId[id];
      });
      d.upserts.forEach(function (e) {
        // Daten von vor der Anmeldung nicht doppelt anlegen
        if (erstesMal && !byId[e.id] && starts[e.start]) return;
        // Läuft auf dem Server schon ein anderer Eintrag (z. B. per Kurzbefehl), gilt der.
        if (e.end == null && serverOffen && serverOffen !== e.id && byId[serverOffen]) return;
        byId[e.id] = e;
      });
      var krank = Object.assign({}, server.krank);
      d.krankAdd.forEach(function (k) { krank[k] = true; });
      d.krankDel.forEach(function (k) { delete krank[k]; });

      sn.entries = {};
      server.entries.forEach(function (e) { sn.entries[e.id] = core(e); });
      sn.krank = Object.assign({}, server.krank);
      sn.token = server.token || '';
      var lokal = { sperre: state.sperre, gesehen: state.gesehen };
      var settings = state.settings;
      if (server.settings) {
        var norm = ZE.normalize({ settings: server.settings }).settings;
        sn.settings = JSON.stringify(norm);
        // Eigene, noch nicht hochgeladene Einstellungen behalten – außer beim allerersten Abgleich.
        if (!d.settings || erstesMal) settings = norm;
      } else sn.settings = '';
      state = ZE.normalize({ settings: settings, entries: Object.keys(byId).map(function (id) { return byId[id]; }), krank: krank });
      state.sperre = lokal.sperre;
      state.gesehen = lokal.gesehen;
      saveLocal();
      sync.saveSnap();
    },

    schedule: function (ms) {
      if (!sync.on || !sync.user) return;
      clearTimeout(sync.timer);
      sync.timer = setTimeout(sync.run, ms);
    },

    run: function () {
      if (!sync.on || !sync.user) return Promise.resolve();
      if (sync.busy) {
        sync.again = true;
        return Promise.resolve();
      }
      sync.busy = true;
      sync.again = false;
      clearTimeout(sync.timer);
      var vorher = JSON.stringify([state.entries, state.krank, state.settings]);
      return remote
        .pull()
        .then(function (server) {
          sync.merge(server, true);
          var d = sync.pending();
          if (!sync.snap.token) {
            d.token = newToken();
            d.settings = state.settings;
            d.count++;
          }
          if (!d.count) return null;
          return remote.push(d).then(function () {
            d.upserts.forEach(function (e) { sync.snap.entries[e.id] = core(e); });
            d.deletes.forEach(function (id) { delete sync.snap.entries[id]; });
            d.krankAdd.forEach(function (k) { sync.snap.krank[k] = true; });
            d.krankDel.forEach(function (k) { delete sync.snap.krank[k]; });
            if (d.settings) {
              sync.snap.settings = JSON.stringify(d.settings);
              sync.snap.token = d.token;
            }
            sync.saveSnap();
          });
        })
        .then(
          function () {
            sync.label('gesichert');
          },
          function (err) {
            if (err && err.offline) return sync.label('offline – wird nachgetragen');
            // Der Server hat eine Änderung abgelehnt: seinen Stand übernehmen, statt endlos zu wiederholen.
            return remote.pull().then(
              function (server) {
                sync.merge(server, false);
                sync.label('gesichert');
                toast('Eine Änderung ließ sich nicht speichern und wurde zurückgenommen.');
              },
              function () {
                sync.label('offline – wird nachgetragen');
              }
            );
          }
        )
        .then(function () {
          sync.busy = false;
          if (JSON.stringify([state.entries, state.krank, state.settings]) !== vorher) softRender();
          if (sync.again) sync.schedule(300);
        });
    },

    label: function (t) {
      $sync.textContent = t;
    },

    /** Nach dem Anmelden: fremde Reste entfernen, alte lokale Einträge fürs Konto vorbereiten. */
    enter: function (user) {
      if (sync.snap.uid && sync.snap.uid !== user.id) {
        state = ZE.defaults();
        sync.snap = emptySnap();
      }
      sync.user = user;
      sync.snap.uid = user.id;
      sync.snap.email = user.email;
      state.entries.forEach(function (e) {
        if (!isUuid(e.id)) e.id = uuid();
      });
      saveLocal();
      sync.saveSnap();
      sync.label('wird abgeglichen …');
      return sync.run();
    },

    leave: function () {
      var raus = function () {
        clearTimeout(sync.timer);
        sync.user = null;
        ui.tab = 'heute';
        sync.snap = emptySnap();
        state = ZE.defaults();
        saveLocal();
        try {
          localStorage.removeItem(SNAP);
        } catch (e) {
          /* egal */
        }
        geoStart();
        sync.label('');
        render();
      };
      return sync.run().then(function () {
        return remote.signOut();
      }).then(raus, raus);
    },

    init: function () {
      if (!sync.on) return;
      sync.loadSnap();
      // Zuletzt angemeldet? Dann sofort den gespeicherten Stand zeigen, die Prüfung läuft nach.
      if (sync.snap.uid) {
        sync.user = { id: sync.snap.uid, email: sync.snap.email };
        sync.ready = true;
      }
      remote.session().then(
        function (user) {
          sync.ready = true;
          if (user) return sync.enter(user);
          sync.user = null;
          render();
        },
        function () {
          sync.ready = true;
          if (sync.user) sync.label('offline – wird nachgetragen');
          render();
        }
      );
    }
  };

  /** Sicherung im eigenen Konto, wenn die Seite als Claude-Artifact läuft. */
  var cloud = {
    doc: null,
    timer: null,
    writing: false,
    dirty: false,
    label: function (t) {
      $sync.textContent = t;
    },
    init: function () {
      if (!inClaude) return;
      cloud.label('verbinde …');
      Promise.all([window.claude.use('db'), window.claude.use('user')])
        .then(function (caps) {
          if (!caps[0] || !caps[1]) return null;
          return caps[1].id().then(function (id) {
            if (!id) return null;
            cloud.doc = caps[0].doc('data/users/' + id + '/zeiterfassung');
            return cloud.doc.get();
          });
        })
        .then(function (snap) {
          if (!cloud.doc || !snap) {
            cloud.doc = null;
            cloud.label('nur auf diesem Gerät gespeichert');
            return;
          }
          var remote = snap.exists ? snap.data() : null;
          if (remote && remote.v === 1 && (+remote.updatedAt || 0) > state.updatedAt) {
            state = ZE.normalize(remote);
            saveLocal();
            render();
          } else if (state.updatedAt) {
            cloud.push();
          }
          cloud.label('im Konto gesichert');
        })
        .catch(function () {
          cloud.doc = null;
          cloud.label('nur auf diesem Gerät gespeichert');
        });
    },
    schedule: function () {
      if (!cloud.doc) return;
      clearTimeout(cloud.timer);
      cloud.timer = setTimeout(cloud.push, 3000);
    },
    push: function () {
      if (!cloud.doc) return;
      if (cloud.writing) {
        cloud.dirty = true;
        return;
      }
      cloud.writing = true;
      cloud.dirty = false;
      cloud.doc.set(JSON.parse(JSON.stringify(state))).then(
        function () {
          cloud.writing = false;
          cloud.label('im Konto gesichert');
          if (cloud.dirty) cloud.schedule();
        },
        function () {
          cloud.writing = false;
          cloud.label('Sicherung im Konto fehlgeschlagen');
        }
      );
    }
  };

  // ---------- Stempeln ----------

  function lastEnd() {
    var m = 0;
    state.entries.forEach(function (e) {
      if (e.end != null && e.end > m) m = e.end;
    });
    return m;
  }

  function stempelEin(at, opt) {
    if (ZE.active(state)) return;
    at = Math.min(Date.now(), Math.max(at, lastEnd()));
    state.entries.push({
      id: sync.on ? uuid() : ZE.newId(),
      start: at,
      end: null,
      ort: opt.ort,
      auto: !!opt.auto,
      amOrt: geo.g.inside === true,
      pause: 0,
      notiz: '',
      pruefen: false
    });
    state.sperre = false;
    save();
  }

  function stempelAus(at, auto) {
    var akt = ZE.active(state);
    if (!akt) return;
    akt.end = Math.max(akt.start, Math.min(at, Date.now()));
    if (auto && geo.luecke) akt.pruefen = true;
    // Wer am Arbeitsort von Hand ausstempelt, wird nicht gleich wieder eingestempelt.
    if (!auto && geo.g.inside === true) state.sperre = true;
    geo.luecke = false;
    save();
  }

  // ---------- Standort ----------

  function geoStart() {
    geoStop();
    var st = state.settings;
    if (!st.ort || !st.auto || (sync.on && !sync.user)) {
      geo.status = 'aus';
      return;
    }
    if (inClaude || !navigator.geolocation) {
      geo.status = 'ohne';
      return;
    }
    geo.status = 'sucht';
    geo.watch = navigator.geolocation.watchPosition(
      function (pos) {
        var o = state.settings.ort;
        if (!o) return;
        geo.dist = ZE.distance(pos.coords.latitude, pos.coords.longitude, o.lat, o.lon);
        geo.acc = pos.coords.accuracy;
        geo.status = 'ok';
        geo.g = ZE.geoFix(geo.g, geo.dist, geo.acc, o.radius, Date.now());
        automatik();
        ortzeileNeu();
      },
      function (err) {
        geo.status = err && err.code === 1 ? 'verweigert' : 'fehler';
        ortzeileNeu();
      },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 }
    );
  }

  function geoStop() {
    if (geo.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(geo.watch);
    geo.watch = null;
    geo.g = { inside: null, since: 0 };
    geo.dist = null;
  }

  function automatik() {
    var now = Date.now();
    var akt = ZE.active(state);
    if (geo.g.inside === true) {
      geo.luecke = false;
      if (akt && !akt.amOrt && akt.ort === 'Arbeit') {
        akt.amOrt = true;
        save();
      }
      if (akt && now - lastGesehen > 60000) {
        lastGesehen = state.gesehen = now;
        saveLocal();
      }
    }
    var d = ZE.geoDecide(geo.g, state, now);
    if (d.entsperren) {
      state.sperre = false;
      save();
    }
    if (d.action === 'start') {
      stempelEin(d.at, { auto: true, ort: 'Arbeit' });
      toast('Am Arbeitsort erkannt – Zeit läuft seit ' + ZE.timeOf(d.at));
      softRender();
    } else if (d.action === 'stop') {
      var unsicher = geo.luecke;
      stempelAus(unsicher ? now : d.at, true);
      toast(unsicher ? 'Arbeitsort verlassen – bitte das Ende prüfen' : 'Arbeitsort verlassen – ausgestempelt um ' + ZE.timeOf(d.at));
      softRender();
    }
  }

  /** Jede Sekunde: Uhr weiterstellen, Automatik prüfen. */
  function tick() {
    var now = Date.now();
    // War die Seite länger im Hintergrund, ist unklar, was inzwischen war.
    if (now - geo.lastTick > 5 * 60000) {
      geo.g = { inside: null, since: 0 };
      var akt = ZE.active(state);
      if (akt && akt.amOrt) geo.luecke = true;
    }
    geo.lastTick = now;
    automatik();
    var el = document.getElementById('live');
    if (el) el.innerHTML = liveZeit(now);
  }

  // ---------- Hilfen ----------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var toastTimer = null;
  function toast(text) {
    $toast.textContent = text;
    $toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      $toast.hidden = true;
    }, 4000);
  }

  function today() {
    return ZE.dateKey(Date.now());
  }

  function liveZeit(now) {
    var d = ZE.rangeSummary(state, today(), today(), now);
    var sek = Math.max(0, Math.floor(d.netto * 60));
    return Math.floor(sek / 3600) + ':' + ZE.pad(Math.floor((sek % 3600) / 60)) + '<small>:' + ZE.pad(sek % 60) + '</small>';
  }

  function saveFile(name, text, bom) {
    var data = (bom ? '﻿' : '') + text;
    if (inClaude) {
      window.claude.use('downloads').then(function (dl) {
        if (!dl) return textDialog(name, text);
        dl.save({ filename: name, data: data }).then(
          function () {
            toast(name + ' gespeichert');
          },
          function (err) {
            if (!err || err.code !== 'declined') textDialog(name, text);
          }
        );
      });
      return;
    }
    try {
      var url = URL.createObjectURL(new Blob([data], { type: /\.csv$/.test(name) ? 'text/csv;charset=utf-8' : 'application/json' }));
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 5000);
      toast(name + ' wird gespeichert');
    } catch (e) {
      textDialog(name, text);
    }
  }

  /** Ausweg, wenn das Gerät keine Datei speichern lässt: Inhalt zum Kopieren zeigen. */
  function textDialog(name, text) {
    $dlg.innerHTML =
      '<form method="dialog"><h2>' + esc(name) + '</h2>' +
      '<p class="hinweis">Hier lässt sich keine Datei speichern. Kopiere den Inhalt und füge ihn in eine Textdatei oder Tabelle ein.</p>' +
      '<label class="feld"><span>Inhalt</span><textarea id="dlg-text" readonly></textarea></label>' +
      '<div class="fuss"><button type="button" class="btn" data-act="kopieren">Kopieren</button><button class="btn" value="zu">Schließen</button></div></form>';
    document.getElementById('dlg-text').value = text;
    $dlg.showModal();
  }

  // ---------- Ansichten ----------

  function eintragZeile(e, now) {
    var end = e.end == null ? now : e.end;
    var info = [esc(e.ort)];
    if (e.auto) info.push('automatisch');
    if (e.pause) info.push('Pause ' + e.pause + ' Min.');
    if (e.notiz) info.push(esc(e.notiz));
    return (
      '<li><div><div class="e-zeit">' + ZE.timeOf(e.start) + ' – ' + (e.end == null ? 'läuft' : ZE.timeOf(e.end)) +
      (e.pruefen ? ' <span class="marke pruefen">Ende prüfen</span>' : '') +
      '</div><div class="e-info">' + info.join(' · ') + '</div></div>' +
      '<span class="e-dauer">' + ZE.fmtDur((end - e.start) / ZE.MIN) + '</span>' +
      '<button type="button" class="btn btn-klein" data-act="bearbeiten" data-id="' + esc(e.id) + '">Ändern</button></li>'
    );
  }

  function ortzeile() {
    var st = state.settings;
    if (!st.ort) return '<div class="ortzeile" id="ortzeile"><span>Noch kein Arbeitsort eingestellt. <button type="button" class="btn btn-klein" data-tab="einstellungen">Arbeitsort festlegen</button></span></div>';
    if (!st.auto) return '<div class="ortzeile" id="ortzeile"><span>Automatik ist ausgeschaltet. Du stempelst von Hand.</span></div>';
    var name = esc(st.ort.name);
    var t;
    var warn = false;
    if (geo.status === 'ohne') {
      warn = true;
      t = inClaude
        ? 'In der Claude-Ansicht gibt es keinen Standort. Stempeln von Hand geht. Für die Automatik die App über ihre eigene Adresse öffnen.'
        : 'Dieses Gerät liefert keinen Standort. Stempeln von Hand geht.';
    } else if (geo.status === 'verweigert') {
      warn = true;
      t = 'Standort ist für diese Seite gesperrt. Erlaube ihn in den Einstellungen des Browsers, dann stempelt die App von allein.';
    } else if (geo.status === 'fehler') {
      warn = true;
      t = 'Standort gerade nicht zu bekommen. Die App versucht es weiter.';
    } else if (geo.status !== 'ok' || geo.g.inside == null) {
      t = 'Standort wird gesucht …';
    } else if (geo.g.inside) {
      t = '<b>Am Arbeitsort</b> (' + name + ') seit ' + ZE.timeOf(geo.g.since) + (state.sperre ? '. Von Hand ausgestempelt, die Automatik wartet, bis du einmal weg warst.' : '');
    } else {
      t = '<b>Nicht am Arbeitsort.</b> ' + name + ' ist ' + fmtDist(geo.dist) + ' entfernt.';
    }
    return '<div class="ortzeile' + (warn ? ' warn' : '') + '" id="ortzeile"><span>' + t + '</span></div>';
  }

  function ortzeileNeu() {
    var el = document.getElementById('ortzeile');
    if (el) el.outerHTML = ortzeile();
  }

  function fmtDist(m) {
    if (m == null) return '?';
    return m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km';
  }

  function viewHeute() {
    var now = Date.now();
    var akt = ZE.active(state);
    var heute = today();
    var tag = ZE.rangeSummary(state, heute, heute, now);
    var d = tag.days[0];
    var h = '<section class="karte uhr' + (akt ? ' laeuft' : '') + '">';
    h += '<p class="uhr-status"><span class="punkt"></span>' + (akt ? 'Eingestempelt seit ' + ZE.timeOf(akt.start) + (ZE.dateKey(akt.start) !== heute ? ' (' + ZE.fmtDate(ZE.dateKey(akt.start)) + ')' : '') + ' · ' + esc(akt.ort) : 'Nicht eingestempelt') + '</p>';
    h += '<p class="uhr-zeit" id="live">' + liveZeit(now) + '</p>';
    h += '<p class="uhr-sub">Arbeitszeit heute' + (d && d.pause ? ' · ' + ZE.fmtDur(d.pause) + ' Pause abgezogen' : '') + (state.krank[heute] ? ' · <span class="marke krank">krank gemeldet</span>' : '') + '</p>';
    if (!akt) {
      h += '<div class="wahl" role="group" aria-label="Wo arbeitest du?">';
      ORTE.forEach(function (o) {
        h += '<button type="button" data-act="ortwahl" data-ort="' + o + '" aria-pressed="' + (ui.ortWahl === o) + '">' + o + '</button>';
      });
      h += '</div>';
    }
    h += '<button type="button" class="btn-haupt" data-act="stempeln">' + (akt ? 'Ausstempeln' : 'Einstempeln') + '</button>';
    h += '</section>';
    h += ortzeile();

    h += '<section class="karte block"><h2>Heute</h2>';
    if (d && d.entries.length) {
      h += '<ul class="eintraege">' + d.entries.map(function (e) { return eintragZeile(e, now); }).join('') + '</ul>';
      h += '<div class="summe"><span>Anwesenheit <b>' + ZE.fmtDur(d.brutto) + '</b></span><span>Pause <b>' + ZE.fmtDur(d.pause) + '</b></span><span>Arbeitszeit <b>' + ZE.fmtDur(d.netto) + '</b></span></div>';
    } else {
      h += '<p class="leer">Heute noch nichts erfasst. Stempel dich ein oder trag eine Zeit nach.</p>';
    }
    h += '<div class="reihe"><button type="button" class="btn btn-klein" data-act="neu" data-tag="' + heute + '">Zeit nachtragen</button></div></section>';

    // Woche als Balken
    var w = ZE.weekRange(heute);
    var woche = ZE.rangeSummary(state, w.from, w.to, now);
    var byKey = {};
    var max = 8 * 60;
    woche.days.forEach(function (x) {
      byKey[x.key] = x;
      if (x.netto > max) max = x.netto;
    });
    h += '<section class="karte block"><h2>Diese Woche</h2><div class="woche">';
    for (var i = 0; i < 7; i++) {
      var k = ZE.addDays(w.from, i);
      var x = byKey[k];
      var netto = x ? x.netto : 0;
      var cls = 'wtag' + (k === heute ? ' heute' : '') + (netto ? '' : x && x.krank ? ' krank' : ' leer0');
      var hoehe = netto ? Math.max(4, Math.round((netto / max) * 84)) : x && x.krank ? 14 : 2;
      h += '<div class="' + cls + '"><span class="wert">' + (netto ? ZE.fmtDur(netto) : x && x.krank ? 'krank' : '') + '</span><div class="balken" style="height:' + hoehe + 'px"></div><span class="name">' + ZE.WOCHENTAGE[(i + 1) % 7] + '</span></div>';
    }
    h += '</div><div class="summe"><span>Arbeitszeit <b>' + ZE.fmtDur(woche.netto) + ' Std.</b></span><span>Arbeitstage <b>' + woche.arbeitstage + '</b></span></div></section>';
    return h;
  }

  function bereich() {
    var heute = today();
    if (ui.bereich === 'woche') return ZE.weekRange(heute);
    if (ui.bereich === 'monat') return ZE.monthRange(heute, 0);
    if (ui.bereich === 'vormonat') return ZE.monthRange(heute, -1);
    if (!ui.von) ui.von = ZE.monthRange(heute, 0).from;
    if (!ui.bis) ui.bis = heute;
    return ui.von <= ui.bis ? { from: ui.von, to: ui.bis } : { from: ui.bis, to: ui.von };
  }

  function viewUebersicht() {
    var now = Date.now();
    var r = bereich();
    var s = ZE.rangeSummary(state, r.from, r.to, now);
    var namen = { woche: 'Diese Woche', monat: 'Dieser Monat', vormonat: 'Letzter Monat', frei: 'Zeitraum' };
    var h = '<div class="wahl" role="group" aria-label="Zeitraum">';
    Object.keys(namen).forEach(function (k) {
      h += '<button type="button" data-act="bereich" data-b="' + k + '" aria-pressed="' + (ui.bereich === k) + '">' + namen[k] + '</button>';
    });
    h += '</div>';
    if (ui.bereich === 'frei') {
      h += '<div class="zeitraum"><label class="feld"><span>Von</span><input type="date" id="f-von" data-ui="von" value="' + r.from + '"></label><label class="feld"><span>Bis</span><input type="date" id="f-bis" data-ui="bis" value="' + r.to + '"></label></div>';
    }
    h += '<p class="hinweis">' + ZE.fmtDateLong(r.from) + ' bis ' + ZE.fmtDateLong(r.to) + '</p>';
    h += '<div class="kacheln">';
    h += '<div class="kachel gross"><div class="zahl">' + ZE.fmtDur(s.netto) + '</div><div class="lab">Stunden Arbeitszeit (' + ZE.fmtDec(s.netto) + ' dezimal)</div></div>';
    h += '<div class="kachel"><div class="zahl">' + s.arbeitstage + '</div><div class="lab">Arbeitstage</div></div>';
    h += '<div class="kachel"><div class="zahl">' + (s.arbeitstage ? ZE.fmtDur(s.netto / s.arbeitstage) : '0:00') + '</div><div class="lab">Schnitt je Arbeitstag</div></div>';
    h += '<div class="kachel"><div class="zahl">' + ZE.fmtDur(s.pause) + '</div><div class="lab">Pause abgezogen</div></div>';
    h += '<div class="kachel"><div class="zahl">' + s.kranktage + '</div><div class="lab">Krankheitstage</div></div>';
    h += '</div>';

    h += '<section class="karte block"><h2>Tage</h2>';
    if (!s.days.length) h += '<p class="leer">In diesem Zeitraum ist nichts erfasst.</p>';
    else {
      h += '<div class="tage">';
      s.days.slice().reverse().forEach(function (d) {
        var offen = ui.offen === d.key;
        h += '<div class="tag"><button type="button" class="tag-kopf" data-act="tag" data-tag="' + d.key + '" aria-expanded="' + offen + '">';
        h += '<span class="datum">' + ZE.fmtDate(d.key) + '</span>';
        h += '<span class="spanne">' + (d.entries.length ? ZE.timeOf(d.von) + '–' + (d.laeuft ? 'läuft' : ZE.timeOf(d.bis)) : '') + (d.krank ? ' <span class="marke krank">krank</span>' : '') +
          (d.entries.some(function (e) { return e.pruefen; }) ? ' <span class="marke pruefen">prüfen</span>' : '') + '</span>';
        h += '<span class="netto">' + (d.entries.length ? ZE.fmtDur(d.netto) : '–') + '</span></button>';
        if (offen) {
          h += '<div class="tag-detail">';
          if (d.entries.length) {
            h += '<ul class="eintraege">' + d.entries.map(function (e) { return eintragZeile(e, now); }).join('') + '</ul>';
            h += '<div class="summe"><span>Anwesenheit <b>' + ZE.fmtDur(d.brutto) + '</b></span><span>Pause <b>' + ZE.fmtDur(d.pause) + '</b></span></div>';
          }
          h += '<div class="reihe" style="margin-top:8px"><button type="button" class="btn btn-klein" data-act="neu" data-tag="' + d.key + '">Zeit nachtragen</button></div></div>';
        }
        h += '</div>';
      });
      h += '</div>';
    }
    h += '<div class="reihe"><button type="button" class="btn btn-klein" data-act="neu" data-tag="' + (r.to < today() ? r.to : today()) + '">Zeit für anderen Tag nachtragen</button></div></section>';

    h += '<section class="karte block"><h2>Als Tabelle speichern (CSV)</h2>';
    h += '<div class="reihe"><button type="button" class="btn" data-act="csv-tage">Diesen Zeitraum, Tag für Tag</button><button type="button" class="btn" data-act="csv-monate">Gesamtübersicht, Monat für Monat</button></div>';
    h += '<p class="hinweis">Für eine Monatsübersicht oben „Dieser Monat“ oder „Letzter Monat“ wählen. Die Dateien öffnen sich in Excel, Numbers und Google Tabellen.</p></section>';
    return h;
  }

  /** Fasst aufeinanderfolgende Krankheitstage zu Zeiträumen zusammen. */
  function krankBloecke() {
    var keys = Object.keys(state.krank).sort();
    var out = [];
    keys.forEach(function (k) {
      var last = out[out.length - 1];
      if (last && ZE.addDays(last.bis, 1) === k) {
        last.bis = k;
        last.n++;
      } else out.push({ von: k, bis: k, n: 1 });
    });
    return out.reverse();
  }

  function viewKrank() {
    var heute = today();
    if (!ui.krankVon) ui.krankVon = heute;
    if (!ui.krankBis) ui.krankBis = ui.krankVon;
    var jahr = heute.slice(0, 4);
    var imJahr = Object.keys(state.krank).filter(function (k) { return k.slice(0, 4) === jahr; }).length;
    var h = '<div class="kacheln"><div class="kachel gross"><div class="zahl">' + imJahr + '</div><div class="lab">Krankheitstage ' + jahr + '</div></div></div>';
    h += '<section class="karte block"><h2>Krankheit eintragen</h2>';
    h += '<div class="zeitraum"><label class="feld"><span>Erster Tag</span><input type="date" id="k-von" data-ui="krankVon" value="' + ui.krankVon + '"></label><label class="feld"><span>Letzter Tag</span><input type="date" id="k-bis" data-ui="krankBis" value="' + ui.krankBis + '"></label></div>';
    h += '<label class="check"><input type="checkbox" id="k-we" data-ui="ohneWe"' + (ui.ohneWe ? ' checked' : '') + '><span>Samstag und Sonntag auslassen</span></label>';
    h += '<div class="reihe"><button type="button" class="btn" data-act="krank-neu">Eintragen</button></div></section>';
    h += '<section class="karte block"><h2>Erfasste Krankheitstage</h2>';
    var bl = krankBloecke();
    if (!bl.length) h += '<p class="leer">Keine Krankheitstage erfasst.</p>';
    else {
      h += '<ul class="eintraege">';
      bl.forEach(function (b) {
        h += '<li><div><div class="e-zeit">' + ZE.fmtDateLong(b.von) + (b.n > 1 ? ' – ' + ZE.fmtDateLong(b.bis) : '') + '</div><div class="e-info">' + ZE.fmtDate(b.von).slice(0, 2) + (b.n > 1 ? ' bis ' + ZE.fmtDate(b.bis).slice(0, 2) : '') + '</div></div><span class="e-dauer">' + b.n + (b.n === 1 ? ' Tag' : ' Tage') + '</span><button type="button" class="btn btn-klein btn-gefahr" data-act="krank-weg" data-von="' + b.von + '" data-bis="' + b.bis + '">Entfernen</button></li>';
      });
      h += '</ul>';
    }
    h += '</section>';
    return h;
  }

  /** Anleitung für die iPhone-Automation; steht in den Einstellungen ganz oben. */
  function kurzbefehlKarte() {
    if (!sync.on) return '';
    var h = '';
    var tok = sync.snap.token;
    h += '<section class="karte block"><h2>Von allein stempeln mit Kurzbefehlen</h2>';
    h += '<p class="hinweis">Das iPhone merkt selbst, wann du am Arbeitsort ankommst und gehst, und meldet das im Hintergrund. Die App muss dafür nicht offen sein. Einmal einrichten:</p>';
    if (!tok) h += '<p class="hinweis">Dein Schlüssel wird gerade angelegt. Öffne diese Seite gleich noch einmal.</p>';
    else {
      var ziel = remote.stampUrl + '?apikey=' + encodeURIComponent(remote.apiKey);
      h += '<ol class="schritte">';
      h += '<li>App <b>Kurzbefehle</b> öffnen, unten auf <b>Automation</b>, dann oben rechts <b>+</b>. (Nicht „Neuer Kurzbefehl“.)</li>';
      h += '<li><b>Ankunft</b> wählen, bei „Ort“ die Adresse deiner Arbeit suchen, <b>Sofort ausführen</b> anhaken, weiter.</li>';
      h += '<li><b>Neue leere Automation</b> wählen. Erscheint ein Feld „Kurzbefehl beschreiben“, oben rechts auf <b>Bearbeiten</b> tippen.</li>';
      h += '<li>Aktion <b>Inhalte von URL abrufen</b> suchen und hinzufügen. Als URL einfügen:' + kopierfeld('k-url', ziel) + '</li>';
      h += '<li>Die Aktion aufklappen (Pfeil neben der URL). <b>Methode: POST</b>. Header braucht es keine.</li>';
      h += '<li><b>Anfragetext: JSON</b>, dann zwei Felder vom Typ <b>Text</b> anlegen. Alles klein schreiben, das iPhone macht den ersten Buchstaben gern groß.<br>Feld 1: Schlüssel <code>token</code>, Wert:' + kopierfeld('k-tok', tok) + 'Feld 2: Schlüssel <code>aktion</code>, Wert <code>kommen</code></li>';
      h += '<li>Fertig. Dann dasselbe noch einmal mit <b>Verlassen</b> statt Ankunft und <code>gehen</code> statt kommen.</li>';
      h += '</ol>';
      h += '<p class="hinweis">Zum Ausprobieren in der Automation unten rechts auf ▶ tippen: In der Antwort steht „Eingestempelt“, und der Eintrag erscheint hier unter „Heute“. Steht dort „Unbekannter Schlüssel“, stimmt der Wert bei token nicht; bei einer Meldung mit „PGRST“ ist ein Feldname falsch geschrieben. Den Schlüssel gib niemandem; damit lässt sich in deinem Namen stempeln (aber nichts lesen).</p>';
      h += '<div class="reihe"><button type="button" class="btn btn-klein btn-gefahr" data-act="token-neu">Neuen Schlüssel erzeugen</button></div>';
    }
    h += '</section>';
    return h;
  }

  function viewEinstellungen() {
    var st = state.settings;
    var o = st.ort || { name: '', lat: '', lon: '', radius: 100 };
    var p = [st.pausen[0] || { ab: '', min: '' }, st.pausen[1] || { ab: '', min: '' }];
    var h = kurzbefehlKarte();
    h += '<section class="karte block"><h2>Arbeitsort</h2>';
    h += '<label class="feld"><span>Name</span><input type="text" id="o-name" data-ort="name" value="' + esc(o.name) + '" placeholder="z. B. Büro" maxlength="40"></label>';
    h += '<label class="feld"><span>Adresse suchen</span><span class="kopier"><input type="search" id="o-adresse" enterkeyhint="search" autocomplete="off" placeholder="z. B. Musterstraße 12, Köln"><button type="button" class="btn" data-act="ort-suchen">Suchen</button></span></label>';
    h += '<div id="o-treffer" class="treffer" hidden></div>';
    h += '<div class="reihe"><button type="button" class="btn" data-act="ort-hier">Ich bin gerade dort – Standort übernehmen</button></div>';
    h += '<div class="zeitraum"><label class="feld"><span>Breitengrad</span><input type="text" inputmode="decimal" id="o-lat" data-ort="lat" value="' + esc(o.lat) + '" placeholder="52,5200"></label><label class="feld"><span>Längengrad</span><input type="text" inputmode="decimal" id="o-lon" data-ort="lon" value="' + esc(o.lon) + '" placeholder="13,4050"></label></div>';
    h += '<label class="feld"><span>Umkreis in Metern</span><input type="number" id="o-radius" data-ort="radius" min="30" max="2000" step="10" value="' + esc(o.radius) + '"></label>';
    h += '<p class="hinweis" id="ort-status">' + (st.ort ? 'Gespeichert. Im Gebäude ist der Standort oft ungenau, 100 bis 200 Meter Umkreis sind ein guter Wert.' : 'Noch kein Arbeitsort gespeichert. Such die Adresse oder übernimm deinen Standort.') + '</p>';
    if (st.ort) h += '<div class="reihe"><button type="button" class="btn btn-klein btn-gefahr" data-act="ort-weg">Arbeitsort entfernen</button></div>';
    h += '</section>';

    h += '<section class="karte block"><h2>Automatik</h2>';
    h += '<label class="check"><input type="checkbox" id="s-auto" data-set="auto"' + (st.auto ? ' checked' : '') + '><span>Am Arbeitsort von allein ein- und ausstempeln</span></label>';
    h += '<div class="zeitraum"><label class="feld"><span>Einstempeln nach … Minuten am Ort</span><input type="number" id="s-start" data-set="startNach" min="0" max="60" value="' + st.startNach + '"></label><label class="feld"><span>Ausstempeln nach … Minuten weg</span><input type="number" id="s-stopp" data-set="stoppNach" min="0" max="60" value="' + st.stoppNach + '"></label></div>';
    h += '<p class="hinweis">Die Wartezeit verhindert Fehlstarts, wenn du nur vorbeifährst. Gezählt wird trotzdem ab dem Moment der Ankunft und bis zum Moment des Gehens.</p>';
    h += '<p class="hinweis"><b>Wichtig:</b> Diese Automatik arbeitet nur, solange die App geöffnet ist. ' + (sync.on ? 'Damit es auch bei geschlossener App klappt, richte oben die Kurzbefehle ein. Nutzt du die Kurzbefehle, kannst du diese Automatik hier ausschalten.' : 'Lass sie bei der Arbeit offen oder öffne sie beim Kommen und Gehen. Zeiten lassen sich jederzeit nachbessern.') + '</p>';
    h += '</section>';

    h += '<section class="karte block"><h2>Pause</h2>';
    h += '<label class="check"><input type="checkbox" id="s-pause" data-set="pauseAuto"' + (st.pauseAuto ? ' checked' : '') + '><span>Pause automatisch abziehen</span></label>';
    for (var i = 0; i < 2; i++) {
      h += '<div class="zeitraum"><label class="feld"><span>Bei mehr als … Stunden</span><input type="number" id="p-ab' + i + '" data-pause="' + i + '" data-f="ab" min="0" max="24" step="0.5" value="' + p[i].ab + '"></label><label class="feld"><span>… Minuten Pause</span><input type="number" id="p-min' + i + '" data-pause="' + i + '" data-f="min" min="0" max="600" step="5" value="' + p[i].min + '"></label></div>';
    }
    h += '<p class="hinweis">Voreingestellt sind die gesetzlichen Mindestpausen. Stempelst du dich für die Pause aus, zählt diese Lücke mit und wird nicht doppelt abgezogen. Leere Zeile = keine zweite Stufe.</p></section>';

    h += '<section class="karte block"><h2>Datensicherung</h2>';
    h += '<p class="hinweis">' + (sync.on ? 'Eine Sicherungsdatei brauchst du nur, wenn du zusätzlich eine eigene Kopie haben willst.' : inClaude ? 'Deine Zeiten liegen in deinem Claude-Konto und zusätzlich in diesem Browser.' : 'Deine Zeiten liegen nur in diesem Browser auf diesem Gerät. Sichere sie ab und zu als Datei.') + '</p>';
    h += '<div class="reihe"><button type="button" class="btn" data-act="sichern">Sicherung speichern</button><label class="btn" style="display:inline-flex;align-items:center">Sicherung einlesen<input type="file" id="s-datei" accept=".json,application/json" hidden></label></div></section>';

    if (sync.on) {
      h += '<section class="karte block"><h2>Konto</h2><p class="hinweis">Angemeldet als <b>' + esc(sync.user.email) + '</b>. Deine Zeiten liegen in deinem Konto und zusätzlich auf diesem Gerät.</p>';
      h += '<div class="reihe"><button type="button" class="btn" data-act="abmelden">Abmelden</button></div></section>';
    } else if (!inClaude) {
      var base = location.origin + location.pathname;
      h += '<section class="karte block"><h2>Stempeln per Kurzbefehl</h2>';
      h += '<p class="hinweis">Kurzbefehle (iPhone) oder Apps wie MacroDroid (Android) können beim Ankommen und Verlassen eines Ortes eine Adresse öffnen, auch wenn diese App zu ist. Diese beiden Adressen stempeln:</p>';
      h += '<p><code>' + esc(base) + '?aktion=kommen</code></p><p><code>' + esc(base) + '?aktion=gehen</code></p></section>';
    }
    h += '<p class="hinweis" style="text-align:center">Clock-In · Fassung ' + VERSION + '</p>';
    return h;
  }

  function viewLogin() {
    var h = '<section class="karte block"><h2>Anmelden</h2>';
    h += '<p class="hinweis">Mit einem Konto sind deine Zeiten auf jedem Gerät da, und das iPhone kann per Kurzbefehl von allein stempeln. Jeder sieht nur seine eigenen Zeiten.</p>';
    h += '<form id="login-form" class="block" novalidate>';
    h += '<label class="feld"><span>E-Mail</span><input type="email" id="l-mail" autocomplete="username" inputmode="email" required></label>';
    h += '<label class="feld"><span>Passwort (mindestens 6 Zeichen)</span><input type="password" id="l-pw" autocomplete="current-password" required minlength="6"></label>';
    h += '<p class="fehler" id="l-fehler" hidden></p><p class="hinweis" id="l-info" hidden></p>';
    h += '<button type="submit" class="btn-haupt" id="l-an">Anmelden</button>';
    h += '<button type="button" class="btn" data-act="konto-neu">Neues Konto anlegen</button>';
    h += '</form></section>';
    return h;
  }

  function loginSenden(neu) {
    var mail = document.getElementById('l-mail').value.trim();
    var pw = document.getElementById('l-pw').value;
    var fehler = document.getElementById('l-fehler');
    var info = document.getElementById('l-info');
    function zeig(el, text) {
      fehler.hidden = info.hidden = true;
      el.textContent = text;
      el.hidden = false;
    }
    if (!/^\S+@\S+\.\S+$/.test(mail)) return zeig(fehler, 'Bitte eine gültige E-Mail-Adresse eingeben.');
    if (pw.length < 6) return zeig(fehler, 'Das Passwort braucht mindestens 6 Zeichen.');
    zeig(info, neu ? 'Konto wird angelegt …' : 'Anmeldung läuft …');
    (neu ? remote.signUp(mail, pw) : remote.signIn(mail, pw)).then(
      function (r) {
        if (r.error) return zeig(fehler, r.error);
        if (r.confirm) return zeig(info, 'Fast fertig: Wir haben dir eine E-Mail geschickt. Tippe auf den Link darin und melde dich danach hier an.');
        sync.enter(r.user).then(function () {
          geoStart();
        });
        render();
      },
      function () {
        zeig(fehler, 'Keine Verbindung. Bitte prüfe das Internet.');
      }
    );
  }

  function kopierfeld(id, wert) {
    return '<span class="kopier"><input type="text" id="' + id + '" readonly value="' + esc(wert) + '" aria-label="Wert zum Kopieren"><button type="button" class="btn btn-klein" data-act="feld-kopieren" data-feld="' + id + '">Kopieren</button></span>';
  }

  function render() {
    var gesperrt = sync.on && !sync.user;
    document.getElementById('tabs').hidden = gesperrt;
    if (gesperrt) {
      $view.innerHTML = sync.ready ? viewLogin() : '<p class="leer">Lade …</p>';
      return;
    }
    var views = { heute: viewHeute, uebersicht: viewUebersicht, krank: viewKrank, einstellungen: viewEinstellungen };
    var vorab = inClaude ? '<div class="ortzeile warn"><span><b>Das ist die alte Fassung ohne Konto.</b> Die richtige App mit Anmeldung, Adresssuche und Kurzbefehlen läuft hier: <a href="' + APP_URL + '">' + APP_URL + '</a></span></div>' : '';
    $view.innerHTML = vorab + views[ui.tab]();
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
      if (b.dataset.tab === ui.tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  /** Neu zeichnen, ohne jemandem das Formular unter den Fingern wegzuziehen. */
  function softRender() {
    if ($dlg.open) return;
    if (ui.tab === 'heute' || ui.tab === 'uebersicht') render();
  }

  // ---------- Eintrag bearbeiten ----------

  function eintragDialog(entry, tag) {
    var neu = !entry;
    var e = entry || { id: '', start: ZE.toMs(tag, '08:00'), end: ZE.toMs(tag, '16:00'), ort: 'Arbeit', pause: 0, notiz: '' };
    var k = ZE.dateKey(e.start);
    var orte = ORTE.indexOf(e.ort) < 0 ? ORTE.concat([e.ort]) : ORTE;
    $dlg.innerHTML =
      '<form id="e-form" data-id="' + esc(e.id) + '"><h2>' + (neu ? 'Zeit nachtragen' : 'Eintrag ändern') + '</h2>' +
      '<label class="feld"><span>Datum</span><input type="date" id="e-datum" required value="' + k + '"></label>' +
      '<div class="zeitraum"><label class="feld"><span>Beginn</span><input type="time" id="e-von" required value="' + ZE.timeOf(e.start) + '"></label>' +
      '<label class="feld"><span>Ende' + (e.end == null ? ' (leer = läuft noch)' : '') + '</span><input type="time" id="e-bis"' + (e.end == null ? '' : ' required') + ' value="' + (e.end == null ? '' : ZE.timeOf(e.end)) + '"></label></div>' +
      '<div class="zeitraum"><label class="feld"><span>Ort</span><select id="e-ort">' + orte.map(function (o) { return '<option' + (o === e.ort ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select></label>' +
      '<label class="feld"><span>Zusätzliche Pause (Min.)</span><input type="number" id="e-pause" min="0" max="600" step="5" value="' + (e.pause || '') + '" placeholder="0"></label></div>' +
      '<label class="feld"><span>Notiz</span><input type="text" id="e-notiz" maxlength="120" value="' + esc(e.notiz) + '"></label>' +
      '<p class="hinweis">Liegt das Ende vor dem Beginn, zählt es zum Folgetag (Nachtschicht).</p>' +
      '<p class="fehler" id="e-fehler" hidden></p>' +
      '<div class="fuss"><div class="reihe">' + (neu ? '' : '<button type="button" class="btn btn-gefahr" data-act="e-loeschen">Löschen</button>') + '</div>' +
      '<div class="reihe"><button type="button" class="btn" data-act="dlg-zu">Abbrechen</button><button type="submit" class="btn-haupt" style="min-height:42px;padding:0 18px;font-size:1rem">Speichern</button></div></div></form>';
    $dlg.showModal();
  }

  function eintragSpeichern(form) {
    var id = form.dataset.id;
    var alt = id ? state.entries.filter(function (x) { return x.id === id; })[0] : null;
    var datum = document.getElementById('e-datum').value;
    var von = document.getElementById('e-von').value;
    var bis = document.getElementById('e-bis').value;
    var fehler = document.getElementById('e-fehler');
    function stop(msg) {
      fehler.textContent = msg;
      fehler.hidden = false;
    }
    if (!datum || !von) return stop('Datum und Beginn fehlen.');
    var start = ZE.toMs(datum, von);
    var end = null;
    if (bis) {
      end = ZE.toMs(datum, bis);
      if (end < start) end = ZE.toMs(ZE.addDays(datum, 1), bis);
    } else if (!alt || alt.end != null) return stop('Das Ende fehlt.');
    if (start > Date.now()) return stop('Der Beginn liegt in der Zukunft.');
    if (end != null && end > Date.now() + 60000) return stop('Das Ende liegt in der Zukunft.');
    var bisCheck = end == null ? Date.now() : end;
    var kollision = state.entries.filter(function (x) {
      if (x.id === id) return false;
      var xe = x.end == null ? Date.now() : x.end;
      return start < xe && x.start < bisCheck;
    })[0];
    if (kollision) return stop('Überschneidet sich mit dem Eintrag ' + ZE.fmtDate(ZE.dateKey(kollision.start)) + ' ' + ZE.timeOf(kollision.start) + '–' + (kollision.end == null ? 'läuft' : ZE.timeOf(kollision.end)) + '.');
    var pause = Math.max(0, Math.round(+document.getElementById('e-pause').value || 0));
    if (end != null && pause * ZE.MIN >= end - start && pause > 0) return stop('Die Pause ist länger als der Eintrag.');
    var ziel = alt || { id: sync.on ? uuid() : ZE.newId(), auto: false, amOrt: false };
    ziel.start = start;
    ziel.end = end;
    ziel.ort = document.getElementById('e-ort').value;
    ziel.pause = pause;
    ziel.notiz = document.getElementById('e-notiz').value.trim();
    ziel.pruefen = false;
    if (!alt) state.entries.push(ziel);
    save();
    $dlg.close();
    ui.offen = ZE.dateKey(start);
    render();
    toast('Gespeichert');
  }

  // ---------- Einstellungen übernehmen ----------

  function zahl(v) {
    return parseFloat(String(v).replace(',', '.'));
  }

  function ortLesen() {
    var lat = zahl(document.getElementById('o-lat').value);
    var lon = zahl(document.getElementById('o-lon').value);
    var status = document.getElementById('ort-status');
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      if (status) status.textContent = 'Noch nicht gespeichert: Breiten- und Längengrad fehlen oder stimmen nicht.';
      return;
    }
    var war = !!state.settings.ort;
    state.settings.ort = {
      name: document.getElementById('o-name').value.trim() || 'Arbeit',
      lat: lat,
      lon: lon,
      radius: Math.min(2000, Math.max(30, zahl(document.getElementById('o-radius').value) || 100))
    };
    save();
    geoStart();
    if (status) status.textContent = 'Gespeichert.';
    if (!war) render();
  }

  /** Sucht eine Adresse über OpenStreetMap und zeigt die Treffer zur Auswahl. */
  function adresseSuchen() {
    var q = document.getElementById('o-adresse').value.trim();
    var box = document.getElementById('o-treffer');
    function sag(text) {
      box.textContent = text;
      box.hidden = false;
    }
    if (q.length < 3) return sag('Bitte Straße und Ort eingeben.');
    sag('Suche …');
    fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=de&q=' + encodeURIComponent(q))
      .then(function (r) {
        if (!r.ok) throw new Error('status');
        return r.json();
      })
      .then(function (liste) {
        liste = (liste || []).filter(function (t) {
          return isFinite(parseFloat(t.lat)) && isFinite(parseFloat(t.lon));
        });
        if (!liste.length) return sag('Nichts gefunden. Versuch es mit Straße, Hausnummer und Ort.');
        box.innerHTML = liste
          .map(function (t) {
            return '<button type="button" class="btn" data-act="ort-treffer" data-lat="' + parseFloat(t.lat).toFixed(6) + '" data-lon="' + parseFloat(t.lon).toFixed(6) + '">' + esc(t.display_name) + '</button>';
          })
          .join('');
        box.hidden = false;
      })
      .catch(function () {
        sag(inClaude ? 'Die Adresssuche geht in der Claude-Ansicht nicht. Trag die Koordinaten von Hand ein.' : 'Die Adresssuche ist gerade nicht erreichbar. Bitte prüfe das Internet oder versuch es später.');
      });
  }

  function onChange(ev) {
    var t = ev.target;
    if (t.dataset.ui) {
      ui[t.dataset.ui] = t.type === 'checkbox' ? t.checked : t.value;
      if (ui.tab === 'uebersicht' && ui.von && ui.bis) render();
      return;
    }
    if (t.dataset.ort) return ortLesen();
    if (t.dataset.set) {
      var st = state.settings;
      if (t.type === 'checkbox') st[t.dataset.set] = t.checked;
      else st[t.dataset.set] = Math.min(60, Math.max(0, Math.round(zahl(t.value) || 0)));
      save();
      if (t.dataset.set === 'auto') geoStart();
      return;
    }
    if (t.dataset.pause) {
      var rules = [];
      for (var i = 0; i < 2; i++) {
        var ab = zahl(document.getElementById('p-ab' + i).value);
        var min = zahl(document.getElementById('p-min' + i).value);
        if (isFinite(ab) && isFinite(min) && min > 0) rules.push({ ab: Math.min(24, Math.max(0, ab)), min: Math.min(600, Math.round(min)) });
      }
      state.settings.pausen = rules;
      save();
      return;
    }
    if (t.id === 's-datei' && t.files && t.files[0]) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var raw = JSON.parse(String(reader.result));
          if (!raw || raw.v !== 1 || !Array.isArray(raw.entries)) throw new Error('format');
          state = ZE.normalize(raw);
          if (sync.on) state.entries.forEach(function (e) { if (!isUuid(e.id)) e.id = uuid(); });
          save();
          geoStart();
          render();
          toast('Sicherung eingelesen: ' + state.entries.length + ' Einträge');
        } catch (e) {
          toast('Das ist keine Sicherung dieser App.');
        }
      };
      reader.readAsText(t.files[0]);
    }
  }

  // ---------- Klicks ----------

  function onClick(ev) {
    var tab = ev.target.closest('[data-tab]');
    if (tab) {
      ui.tab = tab.dataset.tab;
      render();
      window.scrollTo(0, 0);
      return;
    }
    var b = ev.target.closest('[data-act]');
    if (!b) return;
    var act = b.dataset.act;
    var now = Date.now();

    if (act === 'stempeln') {
      if (ZE.active(state)) {
        stempelAus(now, false);
        toast('Ausgestempelt um ' + ZE.timeOf(now));
      } else {
        stempelEin(now, { ort: ui.ortWahl });
        toast('Eingestempelt um ' + ZE.timeOf(now));
      }
      render();
    } else if (act === 'ortwahl') {
      ui.ortWahl = b.dataset.ort;
      render();
    } else if (act === 'bereich') {
      ui.bereich = b.dataset.b;
      render();
    } else if (act === 'tag') {
      ui.offen = ui.offen === b.dataset.tag ? '' : b.dataset.tag;
      render();
    } else if (act === 'neu') {
      eintragDialog(null, b.dataset.tag);
    } else if (act === 'bearbeiten') {
      var e = state.entries.filter(function (x) { return x.id === b.dataset.id; })[0];
      if (e) eintragDialog(e);
    } else if (act === 'dlg-zu') {
      $dlg.close();
    } else if (act === 'e-loeschen') {
      if (b.dataset.sicher) {
        var id = document.getElementById('e-form').dataset.id;
        state.entries = state.entries.filter(function (x) { return x.id !== id; });
        save();
        $dlg.close();
        render();
        toast('Eintrag gelöscht');
      } else {
        b.dataset.sicher = '1';
        b.textContent = 'Wirklich löschen?';
      }
    } else if (act === 'kopieren') {
      var ta = document.getElementById('dlg-text');
      ta.select();
      if (navigator.clipboard) navigator.clipboard.writeText(ta.value).then(function () { toast('Kopiert'); }, function () { toast('Text ist markiert – jetzt kopieren'); });
    } else if (act === 'csv-tage') {
      var r = bereich();
      saveFile('arbeitszeit_' + r.from + '_bis_' + r.to + '.csv', ZE.csvTage(ZE.rangeSummary(state, r.from, r.to, now)), true);
    } else if (act === 'csv-monate') {
      saveFile('arbeitszeit_gesamt_' + today() + '.csv', ZE.csvMonate(state, now), true);
    } else if (act === 'sichern') {
      saveFile('zeiterfassung_sicherung_' + today() + '.json', JSON.stringify(state, null, 1), false);
    } else if (act === 'krank-neu') {
      var von = ui.krankVon;
      var bis = ui.krankBis || von;
      if (!von) return toast('Bitte den ersten Tag wählen.');
      if (bis < von) { var x = von; von = bis; bis = x; }
      if (ZE.parseKey(bis) - ZE.parseKey(von) > 366 * 86400000) return toast('Der Zeitraum ist länger als ein Jahr.');
      var n = 0;
      for (var k = von; k <= bis; k = ZE.addDays(k, 1)) {
        var wt = ZE.parseKey(k).getDay();
        if (ui.ohneWe && (wt === 0 || wt === 6)) continue;
        if (!state.krank[k]) n++;
        state.krank[k] = true;
      }
      save();
      render();
      toast(n ? n + (n === 1 ? ' Krankheitstag' : ' Krankheitstage') + ' eingetragen' : 'Diese Tage waren schon eingetragen.');
    } else if (act === 'krank-weg') {
      if (!b.dataset.sicher) {
        b.dataset.sicher = '1';
        b.textContent = 'Wirklich?';
        return;
      }
      for (var kk = b.dataset.von; kk <= b.dataset.bis; kk = ZE.addDays(kk, 1)) delete state.krank[kk];
      save();
      render();
    } else if (act === 'ort-hier') {
      var status = document.getElementById('ort-status');
      if (inClaude || !navigator.geolocation) {
        status.textContent = inClaude ? 'In der Claude-Ansicht gibt es keinen Standort. Trag die Koordinaten von Hand ein oder öffne die App über ihre eigene Adresse.' : 'Dieses Gerät liefert keinen Standort.';
        return;
      }
      status.textContent = 'Standort wird bestimmt …';
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          document.getElementById('o-lat').value = pos.coords.latitude.toFixed(6);
          document.getElementById('o-lon').value = pos.coords.longitude.toFixed(6);
          ortLesen();
          var st = document.getElementById('ort-status');
          if (st) st.textContent = 'Standort übernommen (auf etwa ' + Math.round(pos.coords.accuracy) + ' m genau) und gespeichert.';
        },
        function (err) {
          status.textContent = err && err.code === 1 ? 'Standort ist für diese Seite gesperrt. Erlaube ihn in den Einstellungen des Browsers.' : 'Standort war nicht zu bekommen. Versuch es draußen oder am Fenster noch einmal.';
        },
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
      );
    } else if (act === 'konto-neu') {
      loginSenden(true);
    } else if (act === 'abmelden') {
      b.disabled = true;
      b.textContent = 'Wird abgemeldet …';
      sync.leave();
    } else if (act === 'feld-kopieren') {
      var feld = document.getElementById(b.dataset.feld);
      feld.select();
      if (navigator.clipboard) navigator.clipboard.writeText(feld.value).then(function () { toast('Kopiert'); }, function () { toast('Text ist markiert – jetzt kopieren'); });
    } else if (act === 'token-neu') {
      if (!b.dataset.sicher) {
        b.dataset.sicher = '1';
        b.textContent = 'Wirklich? Die Kurzbefehle brauchen dann den neuen Schlüssel.';
        return;
      }
      remote.push({ upserts: [], deletes: [], krankAdd: [], krankDel: [], settings: state.settings, token: newToken() }).then(
        function () {
          return sync.run().then(function () {
            render();
            toast('Neuer Schlüssel erzeugt');
          });
        },
        function () {
          toast('Das ging gerade nicht. Bitte später noch einmal.');
        }
      );
    } else if (act === 'ort-suchen') {
      adresseSuchen();
    } else if (act === 'ort-treffer') {
      document.getElementById('o-lat').value = b.dataset.lat;
      document.getElementById('o-lon').value = b.dataset.lon;
      var nameFeld = document.getElementById('o-name');
      if (!nameFeld.value.trim()) nameFeld.value = 'Arbeit';
      var gewaehlt = b.textContent;
      ortLesen();
      var info = document.getElementById('ort-status');
      if (info) info.textContent = 'Gespeichert: ' + gewaehlt;
      var liste = document.getElementById('o-treffer');
      if (liste) liste.hidden = true;
    } else if (act === 'ort-weg') {
      if (!b.dataset.sicher) {
        b.dataset.sicher = '1';
        b.textContent = 'Wirklich entfernen?';
        return;
      }
      state.settings.ort = null;
      save();
      geoStart();
      render();
    }
  }

  // ---------- Start ----------

  /** ?aktion=kommen|gehen – für Kurzbefehle, die beim Ankommen/Gehen diese Adresse öffnen. */
  function urlAktion() {
    var q;
    try {
      q = new URLSearchParams(location.search);
    } catch (e) {
      return;
    }
    var a = q.get('aktion');
    if (!a) return;
    var now = Date.now();
    if (a === 'kommen' && !ZE.active(state)) {
      var ort = q.get('ort');
      stempelEin(now, { ort: ORTE.indexOf(ort) >= 0 ? ort : 'Arbeit', auto: true });
      toast('Eingestempelt um ' + ZE.timeOf(now));
    } else if (a === 'gehen' && ZE.active(state)) {
      stempelAus(now, false);
      state.sperre = false;
      save();
      toast('Ausgestempelt um ' + ZE.timeOf(now));
    }
    try {
      history.replaceState(null, '', location.pathname);
    } catch (e) {
      /* egal */
    }
  }

  document.addEventListener('click', onClick);
  document.addEventListener('change', onChange);
  $view.addEventListener('submit', function (ev) {
    if (ev.target.id !== 'login-form') return;
    ev.preventDefault();
    loginSenden(false);
  });
  $dlg.addEventListener('submit', function (ev) {
    if (ev.target.id !== 'e-form') return;
    ev.preventDefault();
    eintragSpeichern(ev.target);
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && ev.target.id === 'o-adresse') {
      ev.preventDefault();
      adresseSuchen();
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      tick();
      softRender();
      sync.schedule(200);
    }
  });

  // Lief beim letzten Schließen ein Eintrag am Arbeitsort, ist sein Ende unsicher, falls man inzwischen weg ist.
  (function () {
    var akt = ZE.active(state);
    if (akt && akt.amOrt && Date.now() - state.gesehen > 5 * 60000) geo.luecke = true;
  })();

  sync.init();
  urlAktion();
  render();
  geoStart();
  cloud.init();
  setInterval(tick, 1000);
  // Regelmäßig nachsehen, ob ein Kurzbefehl oder ein anderes Gerät gestempelt hat
  setInterval(function () {
    if (!document.hidden) sync.run();
  }, 45000);

  if (!inClaude && 'serviceWorker' in navigator && /^https:|^http:\/\/(localhost|127\.)/.test(location.href)) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
