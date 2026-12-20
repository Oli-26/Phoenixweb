-- Staff roles, an audit trail, and runtime settings.
--
-- profiles.is_admin was a single flat tier: whoever could clear the review queue
-- could also rewrite the catalogue and hand out admin. This splits that into a
-- ladder, records who did what, and moves the hard-coded limits into a table an
-- owner can change without a migration.
--
--   user      - nothing extra
--   moderator - review queue, hide/unhide, reports
--   admin     - + catalogue, trust, grants
--   owner     - + role assignment, settings, audit retention
--
-- is_admin stays as a column and keeps meaning "admin or owner", so every policy
-- written against public.is_admin() in 0001-0006 keeps its old meaning.

-- ---------------------------------------------------------------- roles

alter table public.profiles
    add column if not exists role text not null default 'user'
        check (role in ('user', 'moderator', 'admin', 'owner'));

update public.profiles set role = 'admin' where is_admin and role = 'user';

alter table public.user_grants
    add column if not exists role text not null default 'user'
        check (role in ('user', 'moderator', 'admin', 'owner'));

update public.user_grants set role = 'admin' where is_admin and role = 'user';

create or replace function public.role_rank(p_role text)
returns integer language sql immutable as $$
    select case p_role
        when 'owner'     then 3
        when 'admin'     then 2
        when 'moderator' then 1
        else 0
    end;
$$;

-- role and is_admin are two views of one fact; keep them from drifting whichever
-- one a caller writes (user_grants still writes is_admin).
create or replace function public.sync_profile_role()
returns trigger
language plpgsql
as $$
begin
    if tg_op = 'INSERT' then
        if new.is_admin and public.role_rank(new.role) < 2 then
            new.role := 'admin';
        end if;
    elsif new.role is distinct from old.role then
        new.is_admin := public.role_rank(new.role) >= 2;
    elsif new.is_admin is distinct from old.is_admin then
        new.role := case when new.is_admin then 'admin' else 'user' end;
    end if;

    new.is_admin := public.role_rank(new.role) >= 2;
    return new;
end;
$$;

drop trigger if exists profiles_sync_role on public.profiles;
create trigger profiles_sync_role
    before insert or update on public.profiles
    for each row execute function public.sync_profile_role();

-- Same two-views-of-one-fact problem as profiles: a grant written with the old
-- is_admin column has to land on a role, and vice versa.
create or replace function public.sync_grant_role()
returns trigger
language plpgsql
as $$
begin
    if tg_op = 'INSERT' then
        if new.is_admin and public.role_rank(new.role) < 2 then
            new.role := 'admin';
        end if;
    elsif new.role is distinct from old.role then
        new.is_admin := public.role_rank(new.role) >= 2;
    elsif new.is_admin is distinct from old.is_admin then
        new.role := case when new.is_admin then 'admin' else 'user' end;
    end if;

    new.is_admin := public.role_rank(new.role) >= 2;
    return new;
end;
$$;

drop trigger if exists user_grants_sync_role on public.user_grants;
create trigger user_grants_sync_role
    before insert or update on public.user_grants
    for each row execute function public.sync_grant_role();

create or replace function public.current_role_name()
returns text
language sql
stable
security definer
set search_path = public
as $$
    select coalesce((select role from public.profiles where id = auth.uid()), 'user');
$$;

create or replace function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select public.role_rank(public.current_role_name()) >= 1;
$$;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select public.current_role_name() = 'owner';
$$;

-- Self-service escalation is still impossible, and now an admin cannot mint
-- another admin either — only an owner moves anyone into admin or owner.
create or replace function public.protect_profile_columns()
returns trigger
language plpgsql
as $$
declare
    v_role  text := public.current_role_name();
    v_rank  integer := public.role_rank(v_role);
    v_bypass boolean := current_setting('phoenix.applying_grant', true) = 'on';
begin
    if v_bypass then
        return new;
    end if;

    if new.role is distinct from old.role then
        -- Owners assign anything; admins may only appoint or remove moderators.
        if v_role <> 'owner' and not (
            v_rank >= 2
            and public.role_rank(new.role) <= 1
            and public.role_rank(old.role) <= 1
        ) then
            new.role := old.role;
        end if;
    end if;

    if new.trust is distinct from old.trust and v_rank < 2 then
        new.trust := old.trust;
    end if;

    if new.is_admin is distinct from old.is_admin and v_role <> 'owner' then
        new.is_admin := old.is_admin;
    end if;

    return new;
end;
$$;

-- Locking yourself out is a support ticket nobody can answer: the last owner
-- cannot be demoted or deleted.
create or replace function public.protect_last_owner()
returns trigger
language plpgsql
as $$
declare v_owners integer;
begin
    if tg_op = 'UPDATE' and old.role = 'owner' and new.role <> 'owner' then
        select count(*) into v_owners from public.profiles where role = 'owner';
        if v_owners <= 1 then
            raise exception 'This is the only owner account; appoint another owner first.';
        end if;
    elsif tg_op = 'DELETE' and old.role = 'owner' then
        select count(*) into v_owners from public.profiles where role = 'owner';
        if v_owners <= 1 then
            raise exception 'This is the only owner account; appoint another owner first.';
        end if;
    end if;

    -- NEW is null in a BEFORE DELETE trigger, and returning null there cancels
    -- the delete — which would block every account deletion, not just an owner's.
    return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists profiles_protect_last_owner on public.profiles;
create trigger profiles_protect_last_owner
    before update or delete on public.profiles
    for each row execute function public.protect_last_owner();

-- Moderators need to read the profiles of people they are moderating.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
    for select using (id = auth.uid() or public.is_moderator());

-- Grants carry a role now, not just a boolean.
create or replace function public.apply_user_grant(target_email citext)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    perform set_config('phoenix.applying_grant', 'on', true);

    update public.profiles p
    set role     = g.role,
        is_admin = public.role_rank(g.role) >= 2,
        trust    = g.trust
    from public.user_grants g, auth.users u
    where g.email = target_email
      and u.email = g.email
      and p.id = u.id;
end;
$$;

revoke all on function public.apply_user_grant(citext) from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.profiles (id, display_name)
    values (new.id, new.raw_user_meta_data ->> 'full_name')
    on conflict (id) do nothing;

    perform set_config('phoenix.applying_grant', 'on', true);

    update public.profiles p
    set role     = g.role,
        is_admin = public.role_rank(g.role) >= 2,
        trust    = g.trust
    from public.user_grants g
    where p.id = new.id and g.email = new.email;

    return new;
end;
$$;

-- Only an owner hands out staff access.
drop policy if exists user_grants_all on public.user_grants;
drop policy if exists user_grants_select on public.user_grants;
drop policy if exists user_grants_write on public.user_grants;
create policy user_grants_select on public.user_grants
    for select using (public.is_admin());
-- Admins can pre-grant trust and moderator; only an owner can pre-grant admin
-- or owner, so staff access still comes from exactly one place.
create policy user_grants_write on public.user_grants
    for all using (
        public.is_admin() and (public.is_owner() or public.role_rank(user_grants.role) <= 1)
    ) with check (
        public.is_admin() and (public.is_owner() or public.role_rank(user_grants.role) <= 1)
    );

-- ---------------------------------------------------------------- settings

create table if not exists public.app_settings (
    id                    boolean primary key default true check (id),
    publishing_enabled    boolean not null default true,
    signups_enabled       boolean not null default true,
    report_hide_threshold integer not null default 3 check (report_hide_threshold between 1 and 100),
    daily_publish_limit   integer not null default 10 check (daily_publish_limit between 1 and 1000),
    community_page_size   integer not null default 200 check (community_page_size between 20 and 1000),
    notice                text,
    updated_at            timestamptz not null default now(),
    updated_by            uuid references auth.users
);

insert into public.app_settings (id) values (true) on conflict (id) do nothing;

alter table public.app_settings enable row level security;

-- Readable by everyone: the client needs to know publishing is paused before it
-- offers the button.
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings for select using (true);

drop policy if exists app_settings_update on public.app_settings;
create policy app_settings_update on public.app_settings
    for update using (public.is_owner()) with check (public.is_owner());

create or replace function public.report_hide_threshold()
returns integer language sql stable as $$
    select coalesce((select report_hide_threshold from public.app_settings where id), 3);
$$;

create or replace function public.daily_publish_limit()
returns integer language sql stable as $$
    select coalesce((select daily_publish_limit from public.app_settings where id), 10);
$$;

create or replace function public.publishing_enabled()
returns boolean language sql stable as $$
    select coalesce((select publishing_enabled from public.app_settings where id), true);
$$;

-- ---------------------------------------------------------------- audit log

create table if not exists public.audit_log (
    id           bigint generated always as identity primary key,
    at           timestamptz not null default now(),
    actor        uuid references auth.users on delete set null,
    actor_role   text,
    action       text not null,
    target_table text,
    target_id    text,
    summary      text,
    details      jsonb
);

create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_action_idx on public.audit_log (action, at desc);

alter table public.audit_log enable row level security;

-- Staff read it; nobody writes it from the client — every insert comes from
-- log_audit(), which triggers call.
drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log
    for select using (public.is_moderator());

drop policy if exists audit_log_delete on public.audit_log;
create policy audit_log_delete on public.audit_log
    for delete using (public.is_owner());

create or replace function public.log_audit(
    p_action text, p_table text, p_target text, p_summary text, p_details jsonb default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.audit_log (actor, actor_role, action, target_table, target_id, summary, details)
    values (auth.uid(), public.current_role_name(), p_action, p_table, p_target, p_summary, p_details);
end;
$$;

revoke all on function public.log_audit(text, text, text, text, jsonb) from public, anon, authenticated;

create or replace function public.audit_designs()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.moderation_status is distinct from old.moderation_status then
        perform public.log_audit('design.' || new.moderation_status, 'designs', new.id::text,
            new.name, jsonb_build_object('from', old.moderation_status, 'to', new.moderation_status,
                                         'reason', new.moderation_reason));
    end if;
    if new.hidden is distinct from old.hidden then
        perform public.log_audit(case when new.hidden then 'design.hidden' else 'design.unhidden' end,
            'designs', new.id::text, new.name, null);
    end if;
    return null;
end;
$$;

drop trigger if exists designs_audit on public.designs;
create trigger designs_audit
    after update on public.designs
    for each row execute function public.audit_designs();

create or replace function public.audit_profiles()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.role is distinct from old.role then
        perform public.log_audit('profile.role', 'profiles', new.id::text, new.role,
            jsonb_build_object('from', old.role, 'to', new.role));
    end if;
    if new.trust is distinct from old.trust then
        perform public.log_audit('profile.trust', 'profiles', new.id::text, new.trust,
            jsonb_build_object('from', old.trust, 'to', new.trust));
    end if;
    return null;
end;
$$;

drop trigger if exists profiles_audit on public.profiles;
create trigger profiles_audit
    after update on public.profiles
    for each row execute function public.audit_profiles();

create or replace function public.audit_catalog()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if tg_op = 'DELETE' then
        perform public.log_audit('catalog.delete', 'catalog', old.id, old.name, null);
        return null;
    end if;
    perform public.log_audit(
        case when tg_op = 'INSERT' then 'catalog.insert' else 'catalog.update' end,
        'catalog', new.id, new.name,
        jsonb_build_object('published', new.published, 'kind', new.kind, 'world', new.world));
    return null;
end;
$$;

drop trigger if exists catalog_audit on public.catalog;
create trigger catalog_audit
    after insert or update or delete on public.catalog
    for each row execute function public.audit_catalog();

create or replace function public.audit_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    perform public.log_audit('settings.update', 'app_settings', 'app', null,
        jsonb_build_object('before', to_jsonb(old) - 'updated_at', 'after', to_jsonb(new) - 'updated_at'));
    return null;
end;
$$;

drop trigger if exists app_settings_audit on public.app_settings;
create trigger app_settings_audit
    after update on public.app_settings
    for each row execute function public.audit_settings();

create or replace function public.audit_grants()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if tg_op = 'DELETE' then
        perform public.log_audit('grant.delete', 'user_grants', old.email::text, old.role, null);
        return null;
    end if;
    perform public.log_audit('grant.' || lower(tg_op), 'user_grants', new.email::text, new.role,
        jsonb_build_object('role', new.role, 'trust', new.trust, 'note', new.note));
    return null;
end;
$$;

drop trigger if exists user_grants_audit on public.user_grants;
create trigger user_grants_audit
    after insert or update or delete on public.user_grants
    for each row execute function public.audit_grants();

-- Stamp who changed the settings, so the audit row is not the only record.
create or replace function public.touch_app_settings()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    new.updated_by := auth.uid();
    return new;
end;
$$;

drop trigger if exists app_settings_touch on public.app_settings;
create trigger app_settings_touch
    before update on public.app_settings
    for each row execute function public.touch_app_settings();

-- ---------------------------------------------------------------- moderator reach

-- 0001-0006 gated these on is_admin(); moderators need them too.
drop policy if exists designs_select on public.designs;
create policy designs_select on public.designs
    for select using (
        owner = auth.uid()
        or public.is_moderator()
        or (visibility = 'public' and moderation_status = 'approved' and not hidden)
    );

drop policy if exists designs_update on public.designs;
create policy designs_update on public.designs
    for update using (owner = auth.uid() or public.is_moderator());

drop policy if exists designs_delete on public.designs;
create policy designs_delete on public.designs
    for delete using (owner = auth.uid() or public.is_moderator());

drop policy if exists design_versions_select on public.design_versions;
create policy design_versions_select on public.design_versions
    for select using (
        author = auth.uid()
        or public.is_moderator()
        or exists (select 1 from public.designs d where d.id = design_id and d.owner = auth.uid())
    );

drop policy if exists design_reports_select on public.design_reports;
create policy design_reports_select on public.design_reports
    for select using (public.is_moderator());

drop policy if exists design_reports_delete on public.design_reports;
create policy design_reports_delete on public.design_reports
    for delete using (public.is_moderator());

drop policy if exists design_votes_select on public.design_votes;
create policy design_votes_select on public.design_votes
    for select using (voter = auth.uid() or public.is_moderator());

drop policy if exists design_votes_delete on public.design_votes;
create policy design_votes_delete on public.design_votes
    for delete using (voter = auth.uid() or public.is_moderator());

create or replace function public.review_design_version(
    p_version_id uuid,
    p_status     text,
    p_reason     text default null
)
returns public.designs
language plpgsql
security definer
set search_path = public
as $$
declare
    v_version public.design_versions;
    v_design  public.designs;
begin
    if not public.is_moderator() then
        raise exception 'Only moderators can review designs.';
    end if;
    if p_status not in ('approved', 'rejected') then
        raise exception 'A review is either approved or rejected, not %', p_status;
    end if;

    select * into v_version from public.design_versions where id = p_version_id;
    if v_version.id is null then
        raise exception 'No such design version.';
    end if;
    if v_version.status <> 'pending' then
        raise exception 'That version was already reviewed (%).', v_version.status;
    end if;

    perform set_config('phoenix.system_write', 'on', true);

    update public.design_versions
       set status = p_status, reason = p_reason,
           reviewed_by = auth.uid(), reviewed_at = now()
     where id = p_version_id
    returning * into v_version;

    select * into v_design from public.designs where id = v_version.design_id;

    if p_status = 'approved' then
        update public.designs
           set name = v_version.name, data = v_version.data,
               moderation_status = 'approved', moderation_reason = p_reason,
               moderated_by = auth.uid(), moderated_at = now(),
               live_version_id = v_version.id, updated_at = now()
         where id = v_design.id
        returning * into v_design;
    elsif v_design.live_version_id is null then
        update public.designs
           set moderation_status = 'rejected', moderation_reason = p_reason,
               moderated_by = auth.uid(), moderated_at = now()
         where id = v_design.id
        returning * into v_design;
    end if;

    perform public.log_audit('version.' || p_status, 'design_versions', v_version.id::text,
        v_version.name, jsonb_build_object('design_id', v_design.id, 'version', v_version.version,
                                           'reason', p_reason));

    return v_design;
end;
$$;

-- ---------------------------------------------------------------- staff reads

-- profiles cannot expose auth.users.email through RLS, and the panel needs it to
-- tell two "Alex" accounts apart.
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
begin
    if not public.is_admin() then
        raise exception 'Admins only.';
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
     where p_search is null or p_search = ''
        or u.email ilike '%' || p_search || '%'
        or coalesce(p.display_name, '') ilike '%' || p_search || '%'
     group by p.id, u.email, p.display_name, p.handle, p.role, p.trust, p.created_at
     order by p.created_at desc
     limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
end;
$$;

create or replace function public.admin_set_role(p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_owner() then
        raise exception 'Only an owner can change roles.';
    end if;
    if p_role not in ('user', 'moderator', 'admin', 'owner') then
        raise exception 'Unknown role: %', p_role;
    end if;

    -- Definer runs with auth.uid() intact, so protect_profile_columns() would
    -- see an owner anyway; the grant bypass keeps that independent of policy.
    perform set_config('phoenix.applying_grant', 'on', true);
    update public.profiles set role = p_role where id = p_user;
end;
$$;

create or replace function public.admin_set_trust(p_user uuid, p_trust text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_admin() then
        raise exception 'Admins only.';
    end if;
    if p_trust not in ('new', 'trusted', 'blocked') then
        raise exception 'Unknown trust level: %', p_trust;
    end if;

    perform set_config('phoenix.applying_grant', 'on', true);
    update public.profiles set trust = p_trust where id = p_user;
end;
$$;

-- Appoint the first owner (run once, with your own account's email):
--   update public.profiles set role = 'owner'
--   where id = (select id from auth.users where email = 'you@example.com');
