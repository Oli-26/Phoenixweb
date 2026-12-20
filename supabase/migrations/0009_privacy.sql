-- Retention, erasure, export, and access logging.
--
-- 0007 and 0008 started storing personal data that the app never held before:
-- staff can see everyone's email, and two tables collect a user id alongside a
-- session, a route and a user agent. This migration puts limits on all of it —
-- how long it is kept, how someone gets a copy, how someone leaves, and who
-- looked up whom.
--
-- The design decision worth knowing about: deleting an account no longer
-- deletes that person's published designs. Erasure covers the personal data,
-- not other people's votes and copies, so designs are detached from the account
-- (owner becomes null) and keep serving.

-- ---------------------------------------------------------------- retention

alter table public.app_settings
    add column if not exists analytics_enabled        boolean not null default true,
    add column if not exists analytics_retention_days integer not null default 180
        check (analytics_retention_days between 1 and 3650),
    add column if not exists errors_retention_days    integer not null default 90
        check (errors_retention_days between 1 and 3650),
    add column if not exists audit_retention_days     integer not null default 730
        check (audit_retention_days between 30 and 3650);

create or replace function public.analytics_enabled()
returns boolean language sql stable as $$
    select coalesce((select analytics_enabled from public.app_settings where id), true);
$$;

-- Nothing here expired before this: "kept until someone remembers" is not a
-- retention period. Audit rows live longest because accountability is their
-- whole purpose; page views do not need years.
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

    return jsonb_build_object('events', v_events, 'errors', v_errors, 'audit', v_audit);
end;
$$;

revoke all on function public.purge_expired_data() from public, anon, authenticated;

-- The panel needs a way to run it on demand — a retention policy nobody can
-- prove ran is not much of a policy — but only an owner may.
create or replace function public.admin_purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_result jsonb;
begin
    if not public.is_owner() then
        raise exception 'Only an owner can run the retention purge.';
    end if;

    v_result := public.purge_expired_data();
    perform public.log_audit('data.purge', null, null, null, v_result);
    return v_result;
end;
$$;

-- Schedule it if pg_cron is installed. It is not on a plain Postgres (the test
-- container), and enabling it is a project-level decision, so this is advisory:
-- see the note at the end of the file for the manual step.
do $$
begin
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
        perform cron.unschedule('phoenix-purge-expired')
          where exists (select 1 from cron.job where jobname = 'phoenix-purge-expired');
        perform cron.schedule('phoenix-purge-expired', '30 3 * * *',
                              'select public.purge_expired_data()');
    end if;
end;
$$;

-- ---------------------------------------------------------------- minimisation

-- A full user agent plus an account id is far more identifying than debugging
-- needs. Keep the browser family and major version, drop the rest.
create or replace function public.short_user_agent(p_agent text)
returns text
language sql
immutable
as $$
    select case
        when p_agent is null then null
        when p_agent ~* 'Edg/'                        then 'Edge ' || substring(p_agent from 'Edg/([0-9]+)')
        when p_agent ~* 'OPR/'                        then 'Opera ' || substring(p_agent from 'OPR/([0-9]+)')
        when p_agent ~* 'Firefox/'                    then 'Firefox ' || substring(p_agent from 'Firefox/([0-9]+)')
        when p_agent ~* 'Chrome/'                     then 'Chrome ' || substring(p_agent from 'Chrome/([0-9]+)')
        when p_agent ~* 'Safari/' and p_agent ~* 'Version/'
                                                      then 'Safari ' || substring(p_agent from 'Version/([0-9]+)')
        else 'Other'
    end;
$$;

create or replace function public.report_client_error(
    p_message    text,
    p_stack      text default null,
    p_route      text default null,
    p_build      text default null,
    p_session    uuid default null,
    p_user_agent text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.client_errors (user_id, session_id, build, route, message, stack, user_agent)
    values (auth.uid(), p_session, left(p_build, 80), left(p_route, 200),
            left(p_message, 500), left(p_stack, 4000), public.short_user_agent(p_user_agent))
    on conflict (build, message, route) do update
        set seen = public.client_errors.seen + 1,
            at   = now();
end;
$$;

-- Shorten what is already stored, not just what arrives next.
update public.client_errors
   set user_agent = public.short_user_agent(user_agent)
 where user_agent is not null and length(user_agent) > 30;

-- ---------------------------------------------------------------- erasure

-- Detach rather than cascade: a deleted account's designs stay published with
-- no owner, so other people's votes, copies and remixes survive.
alter table public.designs alter column owner drop not null;
alter table public.designs drop constraint if exists designs_owner_fkey;
alter table public.designs
    add constraint designs_owner_fkey foreign key (owner)
    references auth.users on delete set null;

alter table public.design_versions alter column author drop not null;
alter table public.design_versions drop constraint if exists design_versions_author_fkey;
alter table public.design_versions
    add constraint design_versions_author_fkey foreign key (author)
    references auth.users on delete set null;

-- An unowned row must not become writable by everyone: `owner = auth.uid()` is
-- never true for null, but spelling it out keeps that from being an accident.
drop policy if exists designs_insert on public.designs;
create policy designs_insert on public.designs
    for insert with check (owner is not null and owner = auth.uid());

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

-- Erasure. Personal data goes; contributions are detached and stay.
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

    -- The last owner leaving would lock the site's own controls away for good.
    if (select role from public.profiles where id = v_uid) = 'owner' then
        select count(*) into v_owners from public.profiles where role = 'owner';
        if v_owners <= 1 then
            raise exception 'You are the only owner; appoint another owner before deleting your account.';
        end if;
    end if;

    perform set_config('phoenix.system_write', 'on', true);
    perform set_config('phoenix.applying_grant', 'on', true);

    -- Detach first: if deleting the auth row fails, the personal data is still
    -- gone rather than half-scrubbed.
    update public.designs         set owner  = null where owner  = v_uid;
    update public.design_versions set author = null where author = v_uid;

    -- Votes and reports are that person's own actions, so they go with them.
    delete from public.design_votes   where voter    = v_uid;
    delete from public.design_reports where reporter = v_uid;

    update public.analytics_events set user_id = null where user_id = v_uid;
    update public.client_errors    set user_id = null where user_id = v_uid;

    perform public.log_audit('account.deleted', 'profiles', v_uid::text, null, null);

    delete from public.profiles where id = v_uid;
    delete from auth.users where id = v_uid;
end;
$$;

-- ---------------------------------------------------------------- access log

-- The one function that hands out bulk email, and until now it left no trace of
-- who looked. Repeat listings inside five minutes collapse, so a staff member
-- typing in the search box does not write a row per keystroke.
create or replace function public.admin_list_users(
    p_search text default null,
    p_limit  integer default 50,
    p_offset integer default 0
)
returns table (
    id            uuid,
    email         text,
    display_name  text,
    handle        text,
    role          text,
    trust         text,
    created_at    timestamptz,
    design_count  bigint,
    public_count  bigint,
    report_count  bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare v_search text := nullif(trim(coalesce(p_search, '')), '');
begin
    if not public.is_admin() then
        raise exception 'Admins only.';
    end if;

    if not exists (
        select 1 from public.audit_log a
         where a.actor = auth.uid()
           and a.action = 'users.list'
           and a.at > now() - interval '5 minutes'
           and a.details ->> 'search' is not distinct from v_search
    ) then
        perform public.log_audit('users.list', 'profiles', null, v_search,
            jsonb_build_object('search', v_search));
    end if;

    return query
    select p.id,
           u.email::text,
           p.display_name,
           p.handle::text,
           p.role,
           p.trust,
           p.created_at,
           count(d.id),
           count(d.id) filter (where d.visibility = 'public' and d.moderation_status = 'approved'),
           coalesce(sum(d.report_count), 0)
      from public.profiles p
      join auth.users u on u.id = p.id
      left join public.designs d on d.owner = p.id
     where v_search is null
        or u.email ilike '%' || v_search || '%'
        or coalesce(p.display_name, '') ilike '%' || v_search || '%'
     group by p.id, u.email, p.display_name, p.handle, p.role, p.trust, p.created_at
     order by p.created_at desc
     limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
end;
$$;

-- If pg_cron is not enabled on the project, enable it once:
--   create extension if not exists pg_cron;
-- and re-run the scheduling block above, or call public.purge_expired_data()
-- from a scheduled job of your own. Without it nothing expires.
