-- The personal library, stored per account.
--
-- Until now a custom card existed in exactly one browser's localStorage.
-- Publishing copied it into `designs`, but nothing ever read that back, so a new
-- browser (or Safari evicting storage after a week away) meant an empty library
-- with no way to recover it.
--
-- user_cards is the master copy of every custom card, published or not.
-- user_library holds the organisation around them — favourites, folders, which
-- catalogue entries are saved — as one snapshot, because it is only ever read
-- and written whole.
--
-- Both are strictly private: no staff policy, no moderator override. Nobody but
-- the owner reads them, which is also why the review queue works off `designs`
-- and not from here.

-- ---------------------------------------------------------------- cards

create table if not exists public.user_cards (
    id         uuid primary key default gen_random_uuid(),
    owner      uuid not null default auth.uid() references auth.users on delete cascade,
    kind       text not null check (kind in ('ability', 'mob')),
    -- The client-side id, so a card keeps its identity across devices.
    local_id   text not null,
    world      text,
    name       text not null default '' check (length(name) <= 200),
    data       jsonb not null check (pg_column_size(data) < 64000),
    -- Tombstone: a delete has to reach the other devices, so the row stays until
    -- retention clears it.
    deleted_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    unique (owner, kind, local_id)
);

create index if not exists user_cards_sync_idx on public.user_cards (owner, updated_at desc);

create or replace function public.touch_user_card()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    new.owner := coalesce(old.owner, new.owner);
    return new;
end;
$$;

drop trigger if exists user_cards_touch on public.user_cards;
create trigger user_cards_touch
    before update on public.user_cards
    for each row execute function public.touch_user_card();

alter table public.app_settings
    add column if not exists user_card_limit integer not null default 5000
        check (user_card_limit between 10 and 100000);

-- A library is a few hundred cards; five thousand is somebody scripting.
create or replace function public.enforce_user_card_quota()
returns trigger
language plpgsql
as $$
declare v_count integer;
begin
    select count(*) into v_count
      from public.user_cards
     where owner = new.owner and deleted_at is null;

    if v_count >= public.user_card_limit() then
        raise exception 'Library limit reached (% cards).', public.user_card_limit();
    end if;
    return new;
end;
$$;

create or replace function public.user_card_limit()
returns integer language sql stable as $$
    select coalesce((select user_card_limit from public.app_settings where id), 5000);
$$;

drop trigger if exists user_cards_quota on public.user_cards;
create trigger user_cards_quota
    before insert on public.user_cards
    for each row execute function public.enforce_user_card_quota();

alter table public.user_cards enable row level security;

drop policy if exists user_cards_all on public.user_cards;
create policy user_cards_all on public.user_cards
    for all using (owner = auth.uid()) with check (owner = auth.uid());

-- ---------------------------------------------------------------- library snapshot

create table if not exists public.user_library (
    owner      uuid primary key default auth.uid() references auth.users on delete cascade,
    -- Favourites, folders, folder assignments and saved catalogue ids. Read and
    -- written whole, so there is nothing to gain from splitting it into tables.
    data       jsonb not null default '{}'::jsonb check (pg_column_size(data) < 200000),
    updated_at timestamptz not null default now()
);

create or replace function public.touch_user_library()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists user_library_touch on public.user_library;
create trigger user_library_touch
    before update on public.user_library
    for each row execute function public.touch_user_library();

alter table public.user_library enable row level security;

drop policy if exists user_library_all on public.user_library;
create policy user_library_all on public.user_library
    for all using (owner = auth.uid()) with check (owner = auth.uid());

-- ---------------------------------------------------------------- housekeeping

-- Tombstones exist to tell other devices about a delete; once every device has
-- had months to notice, they are just rows.
create or replace function public.purge_expired_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_settings public.app_settings;
    v_events   integer;
    v_errors   integer;
    v_audit    integer;
    v_cards    integer;
begin
    select * into v_settings from public.app_settings where id;

    delete from public.analytics_events
     where at < now() - make_interval(days => coalesce(v_settings.analytics_retention_days, 180));
    get diagnostics v_events = row_count;

    delete from public.client_errors
     where at < now() - make_interval(days => coalesce(v_settings.errors_retention_days, 90));
    get diagnostics v_errors = row_count;

    delete from public.audit_log
     where at < now() - make_interval(days => coalesce(v_settings.audit_retention_days, 730));
    get diagnostics v_audit = row_count;

    delete from public.user_cards
     where deleted_at is not null and deleted_at < now() - interval '180 days';
    get diagnostics v_cards = row_count;

    return jsonb_build_object('events', v_events, 'errors', v_errors,
                              'audit', v_audit, 'card_tombstones', v_cards);
end;
$$;

revoke all on function public.purge_expired_data() from public, anon, authenticated;

-- The data export predates this table; a copy of "everything we hold" has to
-- include the library or it is not a copy of everything.
create or replace function public.export_my_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
    v_out jsonb;
begin
    if v_uid is null then
        raise exception 'Sign in to export your data.';
    end if;

    select jsonb_build_object(
        'exported_at', now(),
        'account', (select jsonb_build_object(
                        'id', u.id, 'email', u.email, 'created_at', u.created_at)
                      from auth.users u where u.id = v_uid),
        'profile', (select to_jsonb(p) from public.profiles p where p.id = v_uid),
        'library', (select data from public.user_library l where l.owner = v_uid),
        'cards', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb)
                      from public.user_cards c where c.owner = v_uid and c.deleted_at is null),
        'designs', (select coalesce(jsonb_agg(to_jsonb(d)), '[]'::jsonb)
                      from public.designs d where d.owner = v_uid),
        'design_versions', (select coalesce(jsonb_agg(to_jsonb(v)), '[]'::jsonb)
                      from public.design_versions v where v.author = v_uid),
        'votes', (select coalesce(jsonb_agg(jsonb_build_object(
                        'design_id', t.design_id, 'created_at', t.created_at)), '[]'::jsonb)
                      from public.design_votes t where t.voter = v_uid),
        'reports_filed', (select coalesce(jsonb_agg(jsonb_build_object(
                        'design_id', r.design_id, 'reason', r.reason, 'created_at', r.created_at)), '[]'::jsonb)
                      from public.design_reports r where r.reporter = v_uid),
        'analytics_events', (select coalesce(jsonb_agg(jsonb_build_object(
                        'name', e.name, 'at', e.at, 'props', e.props)), '[]'::jsonb)
                      from public.analytics_events e where e.user_id = v_uid)
    ) into v_out;

    return v_out;
end;
$$;

-- Erasure has to reach the new tables too. Cards and library are the person's
-- own working data, so they go rather than being detached like published designs.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_owners integer;
begin
    if v_uid is null then
        raise exception 'Sign in to delete your account.';
    end if;

    if (select role from public.profiles where id = v_uid) = 'owner' then
        select count(*) into v_owners from public.profiles where role = 'owner';
        if v_owners <= 1 then
            raise exception 'You are the only owner; appoint another owner before deleting your account.';
        end if;
    end if;

    perform set_config('phoenix.system_write', 'on', true);
    perform set_config('phoenix.applying_grant', 'on', true);

    update public.designs         set owner  = null where owner  = v_uid;
    update public.design_versions set author = null where author = v_uid;

    delete from public.user_cards     where owner    = v_uid;
    delete from public.user_library   where owner    = v_uid;
    delete from public.design_votes   where voter    = v_uid;
    delete from public.design_reports where reporter = v_uid;

    update public.analytics_events set user_id = null where user_id = v_uid;
    update public.client_errors    set user_id = null where user_id = v_uid;

    perform public.log_audit('account.deleted', 'profiles', v_uid::text, null, null);

    delete from public.profiles where id = v_uid;
    delete from auth.users where id = v_uid;
end;
$$;
