-- =====================================================================
-- Plastic-Free Kadalekayi Parishe 2026  |  RNS Institute of Technology
-- Supabase setup: tables, RLS, private storage bucket, secure RPCs
-- Run this whole file once in: Supabase Dashboard -> SQL Editor
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------

-- Single-row settings table. phase: PRE_EVENT | EVENT_DAY | POST_EVENT
create table if not exists public.event_settings (
  id          int primary key default 1 check (id = 1),
  phase       text not null default 'PRE_EVENT'
              check (phase in ('PRE_EVENT', 'EVENT_DAY', 'POST_EVENT')),
  updated_at  timestamptz not null default now()
);
insert into public.event_settings (id, phase) values (1, 'PRE_EVENT')
on conflict (id) do nothing;

-- Single-row volunteer PIN (stored only as a bcrypt hash, never readable by anon)
create table if not exists public.volunteer_config (
  id        int primary key default 1 check (id = 1),
  pin_hash  text not null
);
-- CHANGE THIS PIN BEFORE THE EVENT (re-run this statement with a new PIN any time):
insert into public.volunteer_config (id, pin_hash)
values (1, extensions.crypt('CHANGE-ME-PIN', extensions.gen_salt('bf')))
on conflict (id) do nothing;

create table if not exists public.registrations (
  id          uuid primary key default gen_random_uuid(),
  reg_code    text not null unique,
  full_name   text not null check (char_length(btrim(full_name)) between 2 and 120),
  usn         text not null check (usn ~ '^1RN[0-9]{2}[A-Z]{2}[0-9]{3}$'),
  department  text not null check (department in (
                'Computer Science and Engineering (CSE)',
                'Information Science and Engineering (ISE)',
                'CSE (Artificial Intelligence and Machine Learning)',
                'CSE (Data Science)',
                'CSE (Cyber Security)',
                'Computer Science and Business Systems (CSBS)',
                'Electronics and Communication Engineering (ECE)',
                'Electronics Engineering (VLSI Design and Technology)',
                'Electrical and Electronics Engineering (EEE)',
                'Mechanical Engineering (ME)',
                'Civil Engineering (CV)')),
  email       text not null check (email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  phone       text not null check (phone ~ '^[0-9]{10}$'),
  status      text not null default 'CONFIRMED',
  created_at  timestamptz not null default now(),
  constraint registrations_usn_key unique (usn)
);
create unique index if not exists registrations_email_key on public.registrations (lower(email));

-- Idempotent migration for existing databases: add status & update department constraint
alter table public.registrations add column if not exists status text not null default 'CONFIRMED';
update public.registrations set department = case department
  when 'Computer Science and Engineering' then 'Computer Science and Engineering (CSE)'
  when 'Information Science and Engineering' then 'Information Science and Engineering (ISE)'
  when 'Electronics and Communication Engineering' then 'Electronics and Communication Engineering (ECE)'
  when 'Electrical and Electronics Engineering' then 'Electrical and Electronics Engineering (EEE)'
  when 'Mechanical Engineering' then 'Mechanical Engineering (ME)'
  when 'Civil Engineering' then 'Civil Engineering (CV)'
  else department
end;
alter table public.registrations drop constraint if exists registrations_department_check;
alter table public.registrations add constraint registrations_department_check check (department in (
  'Computer Science and Engineering (CSE)',
  'Information Science and Engineering (ISE)',
  'CSE (Artificial Intelligence and Machine Learning)',
  'CSE (Data Science)',
  'CSE (Cyber Security)',
  'Computer Science and Business Systems (CSBS)',
  'Electronics and Communication Engineering (ECE)',
  'Electronics Engineering (VLSI Design and Technology)',
  'Electrical and Electronics Engineering (EEE)',
  'Mechanical Engineering (ME)',
  'Civil Engineering (CV)'
));

create table if not exists public.submissions (
  id              uuid primary key default gen_random_uuid(),
  registration_id uuid not null unique references public.registrations(id) on delete cascade,
  usn             text not null,
  bag_count       int  not null check (bag_count >= 3),
  photo_path      text not null,
  volunteer_name  text,
  created_at      timestamptz not null default now()
);

create table if not exists public.verified_attendance (
  registration_id uuid primary key references public.registrations(id) on delete cascade,
  usn             text not null unique,
  submission_id   uuid not null references public.submissions(id) on delete cascade,
  bag_count       int  not null check (bag_count >= 3),
  certificate_id  text not null unique,
  verified_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY  (no direct table access for the public key)
--    All reads/writes happen through SECURITY DEFINER functions below.
-- ---------------------------------------------------------------------
alter table public.event_settings      enable row level security;
alter table public.volunteer_config    enable row level security;
alter table public.registrations       enable row level security;
alter table public.submissions         enable row level security;
alter table public.verified_attendance enable row level security;

revoke all on public.event_settings      from anon, authenticated;
revoke all on public.volunteer_config    from anon, authenticated;
revoke all on public.registrations       from anon, authenticated;
revoke all on public.submissions         from anon, authenticated;
revoke all on public.verified_attendance from anon, authenticated;
-- No RLS policies are created for anon/authenticated => default deny.

-- ---------------------------------------------------------------------
-- 3. INTERNAL HELPERS (not callable from the browser)
-- ---------------------------------------------------------------------
create or replace function public._check_pin(p_pin text)
returns boolean
language sql
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.volunteer_config
    where id = 1 and pin_hash = extensions.crypt(coalesce(p_pin, ''), pin_hash)
  );
$$;

create or replace function public._new_reg_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare code text;
begin
  loop
    code := chr(65 + floor(random() * 26)::int)
         || chr(65 + floor(random() * 26)::int)
         || chr(65 + floor(random() * 26)::int);
    exit when not exists (select 1 from public.registrations where reg_code = code);
  end loop;
  return code;
end;
$$;

-- Enforce strict 3-letter [A-Z]{3} reg_code default & migrate any legacy codes
update public.registrations
   set reg_code = public._new_reg_code()
 where reg_code is null or reg_code !~ '^[A-Z]{3}$';
alter table public.registrations alter column reg_code set default public._new_reg_code();
alter table public.registrations drop constraint if exists registrations_reg_code_format;
alter table public.registrations add constraint registrations_reg_code_format check (reg_code ~ '^[A-Z]{3}$');

create or replace function public._new_certificate_id()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare cid text;
begin
  loop
    cid := 'RNS-KP26-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 4));
    exit when not exists (select 1 from public.verified_attendance where certificate_id = cid);
  end loop;
  return cid;
end;
$$;

revoke all on function public._check_pin(text)        from public, anon, authenticated;
revoke all on function public._new_reg_code()          from public, anon, authenticated;
revoke all on function public._new_certificate_id()   from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. PUBLIC RPC FUNCTIONS
-- ---------------------------------------------------------------------

-- 4a. Current phase (drives Register / Certificates UI)
create or replace function public.get_event_phase()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select phase from public.event_settings where id = 1;
$$;

-- 4a-bis. Check 3-letter reg_code uniqueness
create or replace function public.is_reg_code_available(p_code text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select upper(btrim(coalesce(p_code, ''))) ~ '^[A-Z]{3}$'
     and not exists (select 1 from public.registrations where reg_code = upper(btrim(p_code)));
$$;

-- 4b. Lookup existing registration by USN (used to reprint pass without error)
create or replace function public.lookup_registration_by_usn(p_usn text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r public.registrations;
begin
  select * into r from public.registrations where usn = upper(btrim(p_usn));
  if not found then
    return jsonb_build_object('found', false);
  end if;

  if r.reg_code is null or r.reg_code !~ '^[A-Z]{3}$' then
    update public.registrations
       set reg_code = public._new_reg_code()
     where id = r.id
     returning * into r;
  end if;

  return jsonb_build_object(
    'found',      true,
    'id',         r.id,
    'reg_code',   r.reg_code,
    'full_name',  r.full_name,
    'usn',        r.usn,
    'department', r.department,
    'status',     r.status,
    'created_at', r.created_at
  );
end;
$$;

-- 4c. Student registration (reprints pass if USN already exists; duplicate email on new USN raises 23505)
create or replace function public.register_student(
  p_full_name  text,
  p_usn        text,
  p_department text,
  p_email      text,
  p_phone      text,
  p_reg_code   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.registrations;
  v_code text;
begin
  if (select phase from public.event_settings where id = 1) = 'POST_EVENT' then
    raise exception 'REGISTRATION_CLOSED' using errcode = 'P0001';
  end if;

  select * into r from public.registrations where usn = upper(btrim(p_usn));
  if found then
    if r.reg_code is null or r.reg_code !~ '^[A-Z]{3}$' then
      update public.registrations
         set reg_code = public._new_reg_code()
       where id = r.id
       returning * into r;
    end if;
    return jsonb_build_object(
      'id',                 r.id,
      'reg_code',           r.reg_code,
      'full_name',          r.full_name,
      'usn',                r.usn,
      'department',         r.department,
      'status',             r.status,
      'created_at',         r.created_at,
      'already_registered', true
    );
  end if;

  v_code := upper(btrim(coalesce(p_reg_code, '')));
  if v_code !~ '^[A-Z]{3}$' or exists (select 1 from public.registrations where reg_code = v_code) then
    v_code := public._new_reg_code();
  end if;

  insert into public.registrations (reg_code, full_name, usn, department, email, phone, status)
  values (v_code, btrim(p_full_name), upper(btrim(p_usn)), p_department, btrim(p_email), btrim(p_phone), 'CONFIRMED')
  returning * into r;

  return jsonb_build_object(
    'id',                 r.id,
    'reg_code',           r.reg_code,
    'full_name',          r.full_name,
    'usn',                r.usn,
    'department',         r.department,
    'status',             r.status,
    'created_at',         r.created_at,
    'already_registered', false
  );
end;
$$;

-- 4c. Volunteer PIN check
create or replace function public.verify_volunteer_pin(p_pin text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select public._check_pin(p_pin);
$$;

-- 4d. Volunteer: look up a registered USN
create or replace function public.volunteer_lookup_usn(p_pin text, p_usn text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r public.registrations; v boolean;
begin
  if not public._check_pin(p_pin) then
    raise exception 'INVALID_PIN' using errcode = '28000';
  end if;

  select * into r from public.registrations where usn = upper(btrim(p_usn));
  if not found then
    return jsonb_build_object('found', false);
  end if;

  select exists (select 1 from public.verified_attendance where registration_id = r.id) into v;

  return jsonb_build_object(
    'found', true,
    'registration_id', r.id,
    'full_name', r.full_name,
    'usn', r.usn,
    'department', r.department,
    'already_verified', v
  );
end;
$$;

-- 4e. Volunteer: finalize verification (writes submissions + verified_attendance)
create or replace function public.volunteer_finalize(
  p_pin            text,
  p_usn            text,
  p_bag_count      int,
  p_photo_path     text,
  p_volunteer_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r public.registrations; s public.submissions; cid text;
begin
  if not public._check_pin(p_pin) then
    raise exception 'INVALID_PIN' using errcode = '28000';
  end if;
  if p_bag_count is null or p_bag_count < 3 then
    raise exception 'MIN_BAGS' using errcode = 'P0001';
  end if;

  select * into r from public.registrations where usn = upper(btrim(p_usn));
  if not found then
    raise exception 'NOT_REGISTERED' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.verified_attendance where registration_id = r.id) then
    raise exception 'ALREADY_VERIFIED' using errcode = '23505';
  end if;

  if not exists (
    select 1 from storage.objects
    where bucket_id = 'submission-photos' and name = p_photo_path
  ) then
    raise exception 'PHOTO_MISSING' using errcode = 'P0001';
  end if;

  insert into public.submissions (registration_id, usn, bag_count, photo_path, volunteer_name)
  values (r.id, r.usn, p_bag_count, p_photo_path, nullif(btrim(p_volunteer_name), ''))
  returning * into s;

  cid := public._new_certificate_id();

  insert into public.verified_attendance (registration_id, usn, submission_id, bag_count, certificate_id)
  values (r.id, r.usn, s.id, p_bag_count, cid);

  return jsonb_build_object(
    'full_name', r.full_name, 'usn', r.usn, 'bag_count', p_bag_count, 'certificate_id', cid
  );
end;
$$;

-- 4f. Volunteer: list of verified participants
create or replace function public.volunteer_list_verified(p_pin text)
returns table (
  full_name      text,
  usn            text,
  department     text,
  bag_count      int,
  certificate_id text,
  verified_at    timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public._check_pin(p_pin) then
    raise exception 'INVALID_PIN' using errcode = '28000';
  end if;

  return query
    select r.full_name, r.usn, r.department, v.bag_count, v.certificate_id, v.verified_at
    from public.verified_attendance v
    join public.registrations r on r.id = v.registration_id
    order by v.verified_at desc;
end;
$$;

-- 4g. Certificate lookup (cross-checks registrations AND verified_attendance)
create or replace function public.get_verified_certificate(p_usn text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r public.registrations; v public.verified_attendance;
begin
  if (select phase from public.event_settings where id = 1) <> 'POST_EVENT' then
    raise exception 'CERTIFICATES_CLOSED' using errcode = 'P0001';
  end if;

  select * into r from public.registrations where usn = upper(btrim(p_usn));
  if not found then
    raise exception 'NOT_REGISTERED' using errcode = 'P0001';
  end if;

  select * into v from public.verified_attendance where registration_id = r.id;
  if not found then
    raise exception 'NOT_VERIFIED' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'full_name',      r.full_name,
    'usn',            r.usn,
    'department',     r.department,
    'certificate_id', v.certificate_id,
    'verified_at',    v.verified_at
  );
end;
$$;

-- 4h. Public certificate authenticity check (used by the QR code)
create or replace function public.verify_certificate(p_cert_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare r public.registrations; v public.verified_attendance;
begin
  select * into v from public.verified_attendance
  where certificate_id = upper(btrim(p_cert_id));
  if not found then
    return jsonb_build_object('valid', false);
  end if;

  select * into r from public.registrations where id = v.registration_id;

  return jsonb_build_object(
    'valid',          true,
    'certificate_id', v.certificate_id,
    'full_name',      r.full_name,
    'usn',            r.usn,
    'department',     r.department,
    'verified_at',    v.verified_at
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 5. FUNCTION PERMISSIONS (only these are exposed to the anon key)
-- ---------------------------------------------------------------------
revoke all on function public.get_event_phase()                                   from public;
revoke all on function public.is_reg_code_available(text)                         from public;
revoke all on function public.lookup_registration_by_usn(text)                    from public;
revoke all on function public.register_student(text,text,text,text,text,text)     from public;
revoke all on function public.verify_volunteer_pin(text)                          from public;
revoke all on function public.volunteer_lookup_usn(text,text)                     from public;
revoke all on function public.volunteer_finalize(text,text,int,text,text)         from public;
revoke all on function public.volunteer_list_verified(text)                       from public;
revoke all on function public.get_verified_certificate(text)                      from public;
revoke all on function public.verify_certificate(text)                            from public;

grant execute on function public.get_event_phase()                                to anon, authenticated;
grant execute on function public.is_reg_code_available(text)                      to anon, authenticated;
grant execute on function public.lookup_registration_by_usn(text)                 to anon, authenticated;
grant execute on function public.register_student(text,text,text,text,text,text)  to anon, authenticated;
grant execute on function public.verify_volunteer_pin(text)                       to anon, authenticated;
grant execute on function public.volunteer_lookup_usn(text,text)                  to anon, authenticated;
grant execute on function public.volunteer_finalize(text,text,int,text,text)      to anon, authenticated;
grant execute on function public.volunteer_list_verified(text)                    to anon, authenticated;
grant execute on function public.get_verified_certificate(text)                   to anon, authenticated;
grant execute on function public.verify_certificate(text)                         to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. PRIVATE STORAGE BUCKET FOR VOLUNTEER PHOTOS
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('submission-photos', 'submission-photos', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- Upload-only: the browser may add files to this bucket, but there are NO
-- select / update / delete policies, so photos cannot be listed, read or
-- overwritten with the public key. View them from the Supabase Dashboard.
drop policy if exists "submission photos: anon upload only" on storage.objects;
create policy "submission photos: anon upload only"
  on storage.objects
  for insert
  to anon, authenticated
  with check (bucket_id = 'submission-photos');

-- ---------------------------------------------------------------------
-- 7. OPERATIONS CHEAT-SHEET
-- ---------------------------------------------------------------------
-- Change the volunteer PIN:
--   update public.volunteer_config
--      set pin_hash = extensions.crypt('NEW-PIN-HERE', extensions.gen_salt('bf'))
--    where id = 1;
--
-- Move to event day / open certificates + close registration:
--   update public.event_settings set phase = 'EVENT_DAY',  updated_at = now() where id = 1;
--   update public.event_settings set phase = 'POST_EVENT', updated_at = now() where id = 1;
