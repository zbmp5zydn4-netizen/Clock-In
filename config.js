/*
 * Verbindung zu Supabase (Konten und gemeinsame Datenbank).
 * Beide Werte sind öffentlich gedacht und dürfen im Code stehen; geschützt sind die Daten
 * durch die Regeln in supabase/schema.sql. Ist supabaseUrl leer, läuft die App ohne Konto
 * und speichert nur im Browser.
 */
window.ZE_CONFIG = {
  supabaseUrl: 'https://eoxzisbwshuaxqvuhljw.supabase.co',
  supabaseKey: 'sb_publishable_2mYWmSxrfBDj2JvCIUT_vA_8CA2Yih3'
};
