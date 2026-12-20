-- Version history for published designs.
--
-- Before this migration a design was a single mutable row: editing an approved
-- design re-queued it, which pulled the live card out of Community until a
-- moderator looked at it again. Now every publish writes a design_versions row
-- and designs.data holds whatever is *live*, so an edit is reviewed alongside
-- the version it would replace and the public card never disappears.
--
-- All of the publish/review logic lives in the security-definer functions at
-- the bottom. The 0001-0005 triggers stay exactly as they are: they still guard
-- anyone writing public.designs directly with the anon key.

-- ---------------------------------------------------------------- versions

create table if not exists public.design_versions (
    id         uuid primary key default gen_random_uuid(),
    design_id  uuid not null references public.designs on delete cascade,
    -- Per-design counter, so the UI can say "v3" without ordering by timestamp.
    version    integer not null,
    name       text not null check (length(name) between 1 and 200),
    data       jsonb not null check (pg_column_size(data) < 64000),
    author     uuid not null references auth.users on delete cascade,
    -- superseded: a newer edit arrived while this one was still queued.
    status     text not null default 'pending'
               check (status in ('pending', 'approved', 'rejected', 'superseded')),
    reason     text,
    reviewed_by uuid references auth.users,
    reviewed_at timestamptz,
    created_at timestamptz not null default now(),

    unique (design_id, version)
);

create index if not exists design_versions_design_idx
    on public.design_versions (design_id, version desc);
create index if not exists design_versions_queue_idx
    on public.design_versions (status, created_at) where status = 'pending';

-- The live version is the one whose content sits in designs.data.
alter table public.designs
    add column if not exists live_version_id uuid references public.design_versions on delete set null;

alter table public.design_versions enable row level security;

-- Authors see their own history; moderators see everything. Nobody writes
-- directly: every insert goes through publish_design_version() below.
drop policy if exists design_versions_select on public.design_versions;
create policy design_versions_select on public.design_versions
    for select using (
        author = auth.uid()
        or public.is_admin()
        or exists (select 1 from public.designs d where d.id = design_id and d.owner = auth.uid())
    );

-- ---------------------------------------------------------------- publish

-- Everything the BEFORE trigger enforces for direct writes, restated for the
-- definer path (which runs with the trigger bypassed).
create or replace function public.assert_can_publish(p_owner uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_trust  text := coalesce((select trust from public.profiles where id = p_owner), 'new');
    v_admin  boolean := public.is_admin();
    v_recent integer;
begin
    if v_admin then
        return;
    end if;

    if v_trust = 'blocked' then
        raise exception 'This account cannot publish designs.';
    end if;

    -- Rolling-day cap counts submitted versions, not rows: before this it
    -- counted inserts only, so editing an existing design was unlimited.
    select count(*) into v_recent
    from public.design_versions
    where author = p_owner and created_at > now() - interval '1 day';

    if v_recent >= public.daily_publish_limit() then
        raise exception 'Publish limit reached (% per day). Try again tomorrow.',
            public.daily_publish_limit();
    end if;
end;
$$;

-- Overridden by 0007 to read app_settings; defined here so this migration
-- stands on its own.
create or replace function public.daily_publish_limit()
returns integer language sql stable as $$ select 10 $$;

-- Publish or re-publish a design. Returns the designs row.
--
-- The rule that matters: an approved design keeps serving its approved content
-- while an untrusted author's edit waits in the queue.
create or replace function public.publish_design_version(
    p_kind     text,
    p_local_id text,
    p_name     text,
    p_data     jsonb,
    p_world    text default null
)
returns public.designs
language plpgsql
security definer
set search_path = public
as $$
declare
    v_owner   uuid := auth.uid();
    v_trust   text;
    v_auto    boolean;
    v_design  public.designs;
    v_version public.design_versions;
    v_next    integer;
begin
    if v_owner is null then
        raise exception 'Sign in to publish designs.';
    end if;
    if p_kind not in ('ability', 'mob') then
        raise exception 'Unknown design kind: %', p_kind;
    end if;
    if not public.publishing_enabled() then
        raise exception 'Publishing is paused. Try again later.';
    end if;

    perform public.assert_can_publish(v_owner);

    v_trust := coalesce((select trust from public.profiles where id = v_owner), 'new');
    v_auto  := v_trust = 'trusted' or public.is_admin();

    perform set_config('phoenix.system_write', 'on', true);

    select * into v_design from public.designs
     where owner = v_owner and kind = p_kind and local_id = p_local_id;

    if v_design.id is null then
        insert into public.designs (owner, kind, local_id, name, world, data,
                                    visibility, moderation_status)
        values (v_owner, p_kind, p_local_id, p_name, p_world, p_data,
                'public', case when v_auto then 'approved' else 'pending' end)
        returning * into v_design;
    end if;

    select coalesce(max(version), 0) + 1 into v_next
      from public.design_versions where design_id = v_design.id;

    -- An older queued edit from the same author is no longer the proposal.
    update public.design_versions
       set status = 'superseded'
     where design_id = v_design.id and status = 'pending';

    insert into public.design_versions (design_id, version, name, data, author,
                                        status, reviewed_by, reviewed_at)
    values (v_design.id, v_next, p_name, p_data, v_owner,
            case when v_auto then 'approved' else 'pending' end,
            case when v_auto then v_owner end,
            case when v_auto then now() end)
    returning * into v_version;

    if v_auto then
        update public.designs
           set name = p_name, data = p_data, world = coalesce(p_world, world),
               visibility = 'public', moderation_status = 'approved',
               moderation_reason = null, moderated_by = v_owner, moderated_at = now(),
               live_version_id = v_version.id, updated_at = now()
         where id = v_design.id
        returning * into v_design;
    elsif v_design.live_version_id is null then
        -- Nothing approved to protect: the queued content is the row's content.
        update public.designs
           set name = p_name, data = p_data, world = coalesce(p_world, world),
               visibility = 'public', moderation_status = 'pending',
               moderation_reason = null, updated_at = now()
         where id = v_design.id
        returning * into v_design;
    else
        -- Live content stays exactly as it is; only visibility is reasserted.
        update public.designs
           set visibility = 'public'
         where id = v_design.id
        returning * into v_design;
    end if;

    return v_design;
end;
$$;

-- ---------------------------------------------------------------- review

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
    if not public.is_admin() then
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
        -- No approved content behind it, so the rejection is the design's state.
        update public.designs
           set moderation_status = 'rejected', moderation_reason = p_reason,
               moderated_by = auth.uid(), moderated_at = now()
         where id = v_design.id
        returning * into v_design;
    end if;
    -- Otherwise the design keeps serving its live version and only the rejected
    -- edit carries the reason.

    return v_design;
end;
$$;

-- Re-submit an old version's content as a new proposal. Owners can roll their
-- own design back; moderators can roll back someone else's.
create or replace function public.restore_design_version(p_version_id uuid)
returns public.designs
language plpgsql
security definer
set search_path = public
as $$
declare
    v_version public.design_versions;
    v_design  public.designs;
begin
    select * into v_version from public.design_versions where id = p_version_id;
    if v_version.id is null then
        raise exception 'No such design version.';
    end if;

    select * into v_design from public.designs where id = v_version.design_id;
    if v_design.owner <> auth.uid() and not public.is_admin() then
        raise exception 'You can only restore your own designs.';
    end if;

    return public.publish_design_version(
        v_design.kind, v_design.local_id, v_version.name, v_version.data, v_design.world);
end;
$$;

-- ---------------------------------------------------------------- queue view

-- What a moderator works through: one row per queued edit, with the live
-- version beside it so the review UI can diff them.
create or replace view public.review_queue
with (security_invoker = true) as
select v.id            as version_id,
       v.design_id,
       v.version,
       v.name,
       v.data,
       v.author,
       v.created_at,
       d.kind,
       d.local_id,
       d.world,
       d.owner,
       d.hidden,
       d.moderation_status as design_status,
       live.id           as live_version_id,
       live.version      as live_version,
       live.name         as live_name,
       live.data         as live_data
  from public.design_versions v
  join public.designs d on d.id = v.design_id
  left join public.design_versions live on live.id = d.live_version_id
 where v.status = 'pending'
   and d.visibility = 'public';

-- ---------------------------------------------------------------- backfill

-- Existing designs become version 1 of themselves, so history is never empty
-- and approved rows get a live_version_id to protect.
do $$
declare d record; v_id uuid;
begin
    perform set_config('phoenix.system_write', 'on', true);

    for d in select * from public.designs
              where not exists (select 1 from public.design_versions x where x.design_id = designs.id)
    loop
        insert into public.design_versions (design_id, version, name, data, author,
                                            status, reason, reviewed_by, reviewed_at, created_at)
        values (d.id, 1, d.name, d.data, d.owner,
                case d.moderation_status when 'approved' then 'approved'
                                         when 'rejected' then 'rejected'
                                         else 'pending' end,
                d.moderation_reason, d.moderated_by, d.moderated_at, d.created_at)
        returning id into v_id;

        if d.moderation_status = 'approved' then
            update public.designs set live_version_id = v_id where id = d.id;
        end if;
    end loop;
end;
$$;

-- Stub replaced by 0007; publishing is only pausable once app_settings exists.
create or replace function public.publishing_enabled()
returns boolean language sql stable as $$ select true $$;
