/*
 * Zeiterfassung – Verbindung zu Supabase.
 * Stellt window.ZE_REMOTE bereit: Anmelden, Daten holen, Änderungen schreiben.
 * app.js kennt nur diese wenigen Funktionen, nicht Supabase selbst.
 */
(function () {
  'use strict';
  var cfg = window.ZE_CONFIG || {};
  if (window.ZE_REMOTE || !cfg.supabaseUrl || !cfg.supabaseKey || !window.supabase) return;

  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);

  /** Macht aus einer Supabase-Antwort einen Fehler; offline = Netz weg, sonst hat der Server abgelehnt. */
  function check(res) {
    if (!res.error) return res;
    var e = new Error(res.error.message || 'Fehler');
    var m = String(res.error.message || '');
    e.offline = !res.status || /fetch|network|load failed/i.test(m);
    throw e;
  }

  function toRow(e) {
    return {
      id: e.id,
      user_id: uid,
      start_at: new Date(e.start).toISOString(),
      end_at: e.end == null ? null : new Date(e.end).toISOString(),
      ort: e.ort,
      auto: !!e.auto,
      am_ort: !!e.amOrt,
      pause: e.pause || 0,
      notiz: e.notiz || '',
      pruefen: !!e.pruefen,
      updated_at: new Date().toISOString()
    };
  }

  function fromRow(r) {
    return {
      id: r.id,
      start: Date.parse(r.start_at),
      end: r.end_at == null ? null : Date.parse(r.end_at),
      ort: r.ort,
      auto: r.auto,
      amOrt: r.am_ort,
      pause: r.pause,
      notiz: r.notiz,
      pruefen: r.pruefen
    };
  }

  var uid = null;
  function userOf(session) {
    var u = session && session.user ? { id: session.user.id, email: session.user.email || '' } : null;
    uid = u ? u.id : null;
    return u;
  }

  function authText(error) {
    var m = String((error && error.message) || '');
    if (/invalid login/i.test(m)) return 'E-Mail oder Passwort stimmt nicht.';
    if (/already registered|already exists/i.test(m)) return 'Für diese E-Mail gibt es schon ein Konto. Melde dich an.';
    if (/not confirmed/i.test(m)) return 'Bitte bestätige zuerst den Link in der E-Mail von Supabase.';
    if (/password/i.test(m) && /6|short|weak/i.test(m)) return 'Das Passwort braucht mindestens 6 Zeichen.';
    if (/rate limit|too many/i.test(m)) return 'Zu viele Versuche. Bitte warte ein paar Minuten.';
    if (/fetch|network|load failed/i.test(m)) return 'Keine Verbindung. Bitte prüfe das Internet.';
    return m || 'Das hat nicht geklappt.';
  }

  window.ZE_REMOTE = {
    stampUrl: cfg.supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/ze_stempeln',
    apiKey: cfg.supabaseKey,

    session: function () {
      return sb.auth.getSession().then(function (r) {
        return userOf(r.data && r.data.session);
      });
    },

    /** Meldet an. Ergebnis: { user } oder { error: 'Text' }. */
    signIn: function (email, password) {
      return sb.auth.signInWithPassword({ email: email, password: password }).then(function (r) {
        return r.error ? { error: authText(r.error) } : { user: userOf(r.data.session) };
      });
    },

    /** Legt ein Konto an. Ergebnis: { user }, { confirm: true } (Bestätigungs-Mail unterwegs) oder { error }. */
    signUp: function (email, password) {
      return sb.auth.signUp({ email: email, password: password, options: { emailRedirectTo: location.origin + location.pathname } }).then(function (r) {
        if (r.error) return { error: authText(r.error) };
        if (r.data.session) return { user: userOf(r.data.session) };
        return { confirm: true };
      });
    },

    signOut: function () {
      return sb.auth.signOut({ scope: 'local' });
    },

    /** Holt alles, was zum angemeldeten Konto gehört. */
    pull: function () {
      var out = { entries: [], krank: {}, settings: null, token: '' };
      function page(from) {
        return sb
          .from('ze_entries')
          .select('*')
          .order('start_at')
          .range(from, from + 999)
          .then(check)
          .then(function (r) {
            r.data.forEach(function (row) {
              out.entries.push(fromRow(row));
            });
            return r.data.length === 1000 ? page(from + 1000) : null;
          });
      }
      return page(0)
        .then(function () {
          return sb.from('ze_sick').select('day').limit(5000).then(check);
        })
        .then(function (r) {
          r.data.forEach(function (row) {
            out.krank[row.day] = true;
          });
          return sb.from('ze_settings').select('data, token').maybeSingle().then(check);
        })
        .then(function (r) {
          if (r.data) {
            out.settings = r.data.data;
            out.token = r.data.token;
          }
          return out;
        });
    },

    /** Schreibt Änderungen. d = { upserts, deletes, krankAdd, krankDel, settings?, token? } */
    push: function (d) {
      var p = Promise.resolve();
      // Erst schließen und löschen, dann anlegen – sonst stößt ein neuer laufender Eintrag an den alten.
      if (d.deletes.length)
        p = p.then(function () {
          return sb.from('ze_entries').delete().in('id', d.deletes).then(check);
        });
      if (d.upserts.length)
        p = p.then(function () {
          var rows = d.upserts.map(toRow).sort(function (a, b) {
            return (a.end_at == null) - (b.end_at == null);
          });
          return sb.from('ze_entries').upsert(rows).then(check);
        });
      if (d.krankDel.length)
        p = p.then(function () {
          return sb.from('ze_sick').delete().in('day', d.krankDel).then(check);
        });
      if (d.krankAdd.length)
        p = p.then(function () {
          return sb
            .from('ze_sick')
            .upsert(d.krankAdd.map(function (day) { return { user_id: uid, day: day }; }), { ignoreDuplicates: true })
            .then(check);
        });
      if (d.settings)
        p = p.then(function () {
          return sb.from('ze_settings').upsert({ user_id: uid, data: d.settings, token: d.token, updated_at: new Date().toISOString() }).then(check);
        });
      return p;
    }
  };
})();
