# Clock-In

Eine Stempeluhr als Web-App fürs Handy. Sie stempelt am Arbeitsort von allein, zieht Pausen ab, führt Krankheitstage und gibt die Stunden als CSV-Tabelle aus. Ohne Build-Schritt: Die Dateien laufen so, wie sie hier liegen.

## Was sie kann

- **Automatik am Arbeitsort.** Ort einmal festlegen (aktuellen Standort übernehmen oder Koordinaten eintragen, dazu ein Umkreis). Nach einer Minute am Ort läuft die Zeit, rückwirkend ab Ankunft. Zwei Minuten nach dem Verlassen endet sie, rückwirkend ab dem Gehen. Beide Wartezeiten sind einstellbar.
- **Von Hand stempeln.** Für Homeoffice, unterwegs, lange Pausen oder wenn man noch am Ort ist, aber nicht mehr arbeitet. Wer am Arbeitsort von Hand ausstempelt, wird erst wieder automatisch eingestempelt, nachdem er einmal weg war.
- **Pause automatisch abziehen.** Voreingestellt: bei mehr als 6 Stunden 30 Minuten, bei mehr als 9 Stunden 45 Minuten. Ausgestempelte Lücken zählen als Pause und werden nicht doppelt abgezogen.
- **Übersicht.** Diese Woche, dieser Monat, letzter Monat oder ein freier Zeitraum: Arbeitszeit, Arbeitstage, Schnitt je Tag, Pause, Krankheitstage, dazu jeder Tag einzeln.
- **Krankheitstage** als Zeitraum eintragen, Wochenenden auf Wunsch auslassen.
- **CSV-Export.** Ein Zeitraum Tag für Tag (zum Beispiel ein Monat) und die Gesamtübersicht Monat für Monat. Semikolon als Trennzeichen und Dezimalkomma, damit Excel die Datei direkt richtig öffnet.
- **Zeiten nachtragen und ändern**, auch über Mitternacht.

## Die Grenze der Automatik

Eine Web-App bekommt den Standort nur, solange sie geöffnet ist. Liegt das Handy mit ausgeschaltetem Bildschirm in der Tasche, merkt sie weder Ankunft noch Gehen. Was hilft:

- Die App beim Kommen und Gehen kurz öffnen. War sie zwischendurch zu und man ist inzwischen weg, markiert sie das Ende mit „Ende prüfen“.
- Kurzbefehle (iPhone) oder MacroDroid/Tasker (Android) können beim Ankommen und Verlassen eines Ortes eine Adresse öffnen, auch wenn die App zu ist:
  - `…/?aktion=kommen` stempelt ein (`&ort=Homeoffice` möglich)
  - `…/?aktion=gehen` stempelt aus

Zuverlässiger geht es mit Konto und Kurzbefehlen, siehe nächster Abschnitt.

## Mit Konto: Supabase und Kurzbefehle

Steht in `config.js` eine Supabase-Adresse, verlangt die App eine Anmeldung (E-Mail und Passwort). Dann liegen die Zeiten im Konto, sind auf jedem Gerät da, und jeder sieht nur seine eigenen. Mehrere Leute können dieselbe Adresse nutzen.

Vor allem stempelt das iPhone dann auch bei geschlossener App: Die App „Kurzbefehle“ meldet Ankunft und Verlassen des Arbeitsorts im Hintergrund direkt an die Datenbank. Die Anleitung mit allen Werten zum Kopieren steht in der App unter „Einstellungen“. Der Standort selbst verlässt das Handy dabei nicht.

Einrichten:

1. In Supabase unter „SQL Editor“ den Inhalt von `supabase/schema.sql` einfügen und ausführen. Das legt drei Tabellen (`ze_…`), die Zugriffsregeln und die Stempel-Funktion an.
2. `supabaseUrl` und `supabaseKey` (den öffentlichen „publishable key“) in `config.js` eintragen.
3. In Supabase unter Authentication → URL Configuration die Adresse der App als „Site URL“ eintragen, damit der Bestätigungslink aus der Anmelde-Mail zur App führt.

Ohne Netz arbeitet die App weiter und trägt Änderungen nach, sobald wieder Verbindung da ist.

## Starten

Standort gibt der Browser nur über https oder auf localhost frei.

```bash
python3 -m http.server 8765
# im Browser: http://127.0.0.1:8765/
```

Fürs Handy läuft die App über GitHub Pages (Settings → Pages → Branch `main`, Ordner `/`). Im Browser öffnen und zum Home-Bildschirm hinzufügen.

Als eine Datei oder als Claude-Artifact:

```bash
node build.mjs
# dist/zeiterfassung.html           alles in einer Datei
# dist/zeiterfassung-artifact.html  zum Veröffentlichen als Claude-Artifact
```

Im Claude-Artifact gibt es keinen Standort; dort wird von Hand gestempelt. Dafür liegen die Zeiten im eigenen Claude-Konto und sind auf jedem Gerät da.

## Daten

Die Zeiten liegen im Browser des Geräts (`localStorage`). Unter „Einstellungen“ lassen sie sich als Datei sichern und wieder einlesen.

## Aufbau

```
index.html, app.css   Seite und Gestaltung
js/logic.js           Rechenkern: Zeiten, Pausen, Zeiträume, CSV, Standort-Entscheidungen
js/app.js             Oberfläche, Speicher, Standort-Automatik
sw.js                 hält die App offline startbar
config.js             Supabase-Adresse und öffentlicher Schlüssel (leer = ohne Konto)
js/remote.js          Anbindung an Supabase: Anmelden, holen, schreiben
vendor/supabase.js    Supabase-Bibliothek (MIT-Lizenz), unverändert
supabase/schema.sql   Tabellen, Zugriffsregeln, Stempel-Funktion
tests/logic.cjs       Tests für den Rechenkern (ohne Browser)
tests/app.cjs         spielt die App im Browser durch (Playwright, mit gestelltem Standort und gestellter Uhr)
```

```bash
node tests/logic.cjs
node tests/app.cjs
node tests/sync.cjs    # Anmeldung und Abgleich mit nachgebautem Server, mehrere Geräte
```
