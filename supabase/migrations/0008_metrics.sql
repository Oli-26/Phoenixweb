-- Product metrics and client error reporting.
--
-- Two write-only inboxes (analytics_events, client_errors) that anyone may
-- insert into and only staff may read, plus the read functions the admin panel
-- calls. Nothing here stores anything that identifies a visitor beyond the
-- auth.users id they are already signed in as: no IP, no email, no free text
-- from the page.

-- ---------------------------------------------------------------- events

create table if not exists public.analytics_events (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    -- Whitelisted so the table cannot become a free-text sink.
    name       text not null check (name in (
                   'app.open', 'page.view', 'design.publish', 'design.copy',
                   'design.vote', 'design.report', 'library.import', 'library.export',
                   'catalog.fallback', 'search'
               )),
    user_id    uuid references auth.users on delete set null,
    -- Random per browser tab; lets us count sessions without cookies.
    session_id uuid,
    build      text check (build is null or length(build) <= 80),
    props      jsonb check (props is null or pg_column_size(props) < 2000)
);

create index if not exists analytics_events_at_idx on public.analytics_events (at desc);
create index if not exists analytics_events_name_idx on public.analytics_events (name, at desc);

alter table public.analytics_events enable row level security;

drop policy if exists analytics_events_insert on public.analytics_events;
create policy analytics_events_insert on public.analytics_events
    for insert with check (user_id is null or user_id = auth.uid());

drop policy if exists analytics_events_select on public.analytics_events;
create policy analytics_events_select on public.analytics_events
    for select using (public.is_moderator());

-- ---------------------------------------------------------------- errors

create table if not exists public.client_errors (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    user_id    uuid references auth.users on delete set null,
    session_id uuid,
    build      text check (build is null or length(build) <= 80),
    route      text check (route is null or length(route) <= 200),
    message    text not null check (length(message) between 1 and 500),
    stack      text check (stack is null or length(stack) <= 4000),
    user_agent text check (user_agent is null or length(user_agent) <= 300),
    -- Same message from the same build collapses into one row with a count.
    seen       integer not null default 1,
    unique (build, message, route)
);

create index if not exists client_errors_at_idx on public.client_errors (at desc);

alter table public.client_errors enable row level security;

drop policy if exists client_errors_insert on public.client_errors;
create policy client_errors_insert on public.client_errors
    for insert with check (user_id is null or user_id = auth.uid());

drop policy if exists client_errors_select on public.client_errors;
create policy client_errors_select on public.client_errors
    for select using (public.is_moderator());

drop policy if exists client_errors_delete on public.client_errors;
create policy client_errors_delete on public.client_errors
    for delete using (public.is_admin());

-- Dedupe on the client's behalf: an error in a render loop would otherwise
-- write thousands of identical rows.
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
            left(p_message, 500), left(p_stack, 4000), left(p_user_agent, 300))
    on conflict (build, message, route) do update
        set seen = public.client_errors.seen + 1,
            at   = now();
end;
$$;

-- ---------------------------------------------------------------- rollups

-- One row per day, so the panel can draw a trend without scanning raw events.
create or replace view public.metrics_daily
with (security_invoker = true) as
with days as (
    select generate_series(
        (current_date - interval '89 days')::date, current_date, interval '1 day')::date as day
)
select d.day,
       (select count(*) from public.design_versions v
         where v.created_at::date = d.day)                                    as submissions,
       (select count(*) from public.design_versions v
         where v.status = 'approved' and v.reviewed_at::date = d.day)         as approvals,
       (select count(*) from public.design_versions v
         where v.status = 'rejected' and v.reviewed_at::date = d.day)         as rejections,
       (select count(*) from public.design_votes t where t.created_at::date = d.day)  as votes,
       (select count(*) from public.design_reports r where r.created_at::date = d.day) as reports,
       (select count(*) from public.profiles p where p.created_at::date = d.day)       as signups,
       (select count(*) from public.client_errors e where e.at::date = d.day)          as errors
  from days d
 order by d.day;

-- metrics_daily reads design_versions and profiles, which are RLS-gated to the
-- caller — a non-staff caller sees only their own rows, never an error. The
-- panel calls this instead, which refuses outright.
create or replace function public.metrics_overview()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v jsonb;
begin
    if not public.is_moderator() then
        raise exception 'Staff only.';
    end if;

    select jsonb_build_object(
        'users',            (select count(*) from public.profiles),
        'users_7d',         (select count(*) from public.profiles where created_at > now() - interval '7 days'),
        'designs',          (select count(*) from public.designs),
        'designs_live',     (select count(*) from public.designs
                              where visibility = 'public' and moderation_status = 'approved' and not hidden),
        'designs_hidden',   (select count(*) from public.designs where hidden),
        'queue_depth',      (select count(*) from public.design_versions where status = 'pending'),
        'queue_oldest_at',  (select min(created_at) from public.design_versions where status = 'pending'),
        'submissions_7d',   (select count(*) from public.design_versions where created_at > now() - interval '7 days'),
        'approval_rate_30d',(select round(100.0 * count(*) filter (where status = 'approved')
                                    / nullif(count(*) filter (where status in ('approved', 'rejected')), 0), 1)
                               from public.design_versions where reviewed_at > now() - interval '30 days'),
        -- Median beats the mean here: one design left in the queue over a holiday
        -- would otherwise make review look permanently slow.
        'median_review_mins',(select round((extract(epoch from percentile_cont(0.5) within group (
                                   order by reviewed_at - created_at)) / 60)::numeric, 1)
                               from public.design_versions
                              where reviewed_at is not null and reviewed_at > now() - interval '30 days'),
        'votes',            (select count(*) from public.design_votes),
        'reports_open',     (select count(*) from public.designs where report_count > 0),
        'errors_24h',       (select coalesce(sum(seen), 0) from public.client_errors where at > now() - interval '24 hours'),
        'catalog_rows',     (select count(*) from public.catalog),
        'catalog_revision', (select revision from public.catalog_meta where id)
    ) into v;

    return v;
end;
$$;

create or replace function public.metrics_daily_rows(p_days integer default 30)
returns table (day date, submissions bigint, approvals bigint, rejections bigint,
               votes bigint, reports bigint, signups bigint, errors bigint)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_moderator() then
        raise exception 'Staff only.';
    end if;

    return query
    select m.day, m.submissions, m.approvals, m.rejections,
           m.votes, m.reports, m.signups, m.errors
      from public.metrics_daily m
     where m.day > current_date - greatest(1, least(p_days, 90))
     order by m.day;
end;
$$;

create or replace function public.metrics_top_designs(p_limit integer default 10)
returns table (
    id uuid, name text, kind text, vote_count integer, report_count integer, owner_name text
)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_moderator() then
        raise exception 'Staff only.';
    end if;

    return query
    select d.id, d.name, d.kind, d.vote_count, d.report_count, p.display_name
      from public.designs d
      left join public.profiles p on p.id = d.owner
     where d.visibility = 'public' and d.moderation_status = 'approved' and not d.hidden
     order by d.vote_count desc, d.created_at desc
     limit greatest(1, least(p_limit, 100));
end;
$$;

create or replace function public.metrics_events(p_days integer default 30)
returns table (name text, day date, total bigint, sessions bigint)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_moderator() then
        raise exception 'Staff only.';
    end if;

    return query
    select e.name, e.at::date, count(*), count(distinct e.session_id)
      from public.analytics_events e
     where e.at > now() - make_interval(days => greatest(1, least(p_days, 365)))
     group by e.name, e.at::date
     order by e.at::date desc, count(*) desc;
end;
$$;
