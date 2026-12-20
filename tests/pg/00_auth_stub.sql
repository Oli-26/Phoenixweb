-- Minimal stand-in for the Supabase auth schema, just enough for the
-- migrations in supabase/migrations/ to run and for tests to impersonate
-- users via set_config('test.uid', '<uuid>', false).

create schema if not exists auth;

create table if not exists auth.users (
    id uuid primary key,
    email text,
    -- Real auth.users has this, and the data export reads it.
    created_at timestamptz not null default now(),
    raw_user_meta_data jsonb not null default '{}'::jsonb
);

-- The real auth.uid() reads request.jwt.claims; the stub reads a GUC that
-- tests set per-statement.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
    select current_setting('test.uid', true)::uuid
$$;

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
        create role service_role nologin bypassrls;
    end if;
end
$$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
grant select on auth.users to anon, authenticated, service_role;
