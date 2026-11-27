-- Zeiterfassung: Tabellen, Zugriffsschutz und die Stempel-Schnittstelle für Kurzbefehle.
-- Einmal im Supabase-Dashboard unter „SQL Editor“ einfügen und ausführen.
-- Das Skript lässt sich gefahrlos wiederholen; vorhandene Daten bleiben erhalten.
-- Alle Namen beginnen mit ze_, damit andere Apps im selben Projekt nicht gestört werden.

-- ---------- Tabellen ----------

create table if not exists public.ze_entries (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  start_at timestamptz not null,
  end_at timestamptz,
  ort text not null default 'Arbeit' check (char_length(ort) <= 40),
  auto boolean not null default false,
  am_ort boolean not null default false,
  pause integer not null default 0 check (pause between 0 and 1440),
  notiz text not null default '' check (char_length(notiz) <= 200),
  pruefen boolean not null default false,
  updated_at timestamptz not null default now(),
  check (end_at is null or end_at >= start_at)
);
create index if not exists ze_entries_user_start on public.ze_entries (user_id, start_at);
-- Höchstens ein laufender Eintrag je Person
create unique index if not exists ze_entries_one_open on public.ze_entries (user_id) where end_at is null;

create table if not exists public.ze_sick (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day date not null,
  primary key (user_id, day)
);

create table if not exists public.ze_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  -- Geheimer Schlüssel für die Kurzbefehle; damit lässt sich nur stempeln, nichts lesen.
  token text not null unique check (char_length(token) >= 32),
  updated_at timestamptz not null default now()
);

-- ---------- Zugriffsschutz: jeder sieht und ändert nur die eigenen Zeilen ----------

alter table public.ze_entries enable row level security;
alter table public.ze_sick enable row level security;
alter table public.ze_settings enable row level security;

drop policy if exists ze_entries_own on public.ze_entries;
create policy ze_entries_own on public.ze_entries for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists ze_sick_own on public.ze_sick;
create policy ze_sick_own on public.ze_sick for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists ze_settings_own on public.ze_settings;
create policy ze_settings_own on public.ze_settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.ze_entries, public.ze_sick, public.ze_settings from anon;
grant select, insert, update, delete on public.ze_entries, public.ze_sick, public.ze_settings to authenticated;

-- ---------- Stempeln per Kurzbefehl ----------
-- Aufruf ohne Anmeldung, nur mit dem persönlichen Schlüssel:
--   POST /rest/v1/rpc/ze_stempeln   { "token": "…", "aktion": "kommen" | "gehen" }
-- Antwort ist ein kurzer Text, den der Kurzbefehl als Mitteilung zeigen kann.

create or replace function public.ze_stempeln(token text, aktion text, ort text default 'Arbeit')
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  offen uuid;
  letzter record;
  ziel text := case when ort in ('Arbeit', 'Homeoffice', 'Unterwegs') then ort else 'Arbeit' end;
begin
  if token is null or char_length(token) < 32 then
    return 'Unbekannter Schlüssel';
  end if;
  select s.user_id into uid from public.ze_settings s where s.token = ze_stempeln.token;
  if uid is null then
    return 'Unbekannter Schlüssel';
  end if;

  select e.id into offen from public.ze_entries e where e.user_id = uid and e.end_at is null;

  if aktion = 'kommen' then
    if offen is not null then
      return 'Schon eingestempelt';
    end if;
    -- Kurz weg und wieder da (das iPhone meldet Ortswechsel manchmal doppelt): alten Eintrag fortsetzen
    select e.id, e.end_at into letzter from public.ze_entries e
      where e.user_id = uid and e.auto and e.end_at is not null
      order by e.end_at desc limit 1;
    if letzter.id is not null and letzter.end_at > now() - interval '5 minutes'
       and not exists (select 1 from public.ze_entries e where e.user_id = uid and e.start_at > letzter.end_at) then
      update public.ze_entries set end_at = null, updated_at = now() where id = letzter.id;
      return 'Eingestempelt (fortgesetzt)';
    end if;
    insert into public.ze_entries (id, user_id, start_at, ort, auto, am_ort)
      values (gen_random_uuid(), uid, now(), ziel, true, true);
    return 'Eingestempelt';
  elsif aktion = 'gehen' then
    if offen is null then
      return 'Nicht eingestempelt';
    end if;
    update public.ze_entries set end_at = greatest(now(), start_at), updated_at = now() where id = offen;
    return 'Ausgestempelt';
  end if;
  return 'Unbekannte Aktion';
end;
$$;

revoke all on function public.ze_stempeln(text, text, text) from public;
grant execute on function public.ze_stempeln(text, text, text) to anon, authenticated;
