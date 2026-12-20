-- Tests for supabase/migrations/0009_privacy.sql: retention, minimisation,
-- export, erasure, and the access log on the one function that exposes email.

-- grace exists only to be deleted in (4); auth.users is not writable by the
-- authenticated role, so she is created before the role switch.
insert into auth.users (id, email)
values ('77777777-7777-7777-7777-777777777777', 'grace@example.com'),
       -- henry is deleted by 97, which needs him to exist before the role switch.
       ('88888888-8888-8888-8888-888888888888', 'henry@example.com')
on conflict (id) do nothing;

set role authenticated;

-- (1) Retention deletes what is past its window and keeps what is not.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_old   integer;
    v_new   integer;
begin
    perform set_config('test.uid', v_alice::text, false);

    insert into public.analytics_events (name, user_id, at)
    values ('app.open', v_alice, now() - interval '400 days'),
           ('app.open', v_alice, now() - interval '1 day');

    perform set_config('test.uid', v_carol::text, false);
    perform public.admin_purge_expired();

    select count(*) into v_old from public.analytics_events where at < now() - interval '365 days';
    select count(*) into v_new from public.analytics_events where at > now() - interval '7 days';

    if v_old <> 0 then
        raise exception 'retention left % expired event rows behind', v_old;
    end if;
    if v_new = 0 then
        raise exception 'retention deleted events that are still in window';
    end if;
end
$$;

-- (2) A full user agent is reduced to a browser family before it is stored.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_agent text;
begin
    perform set_config('test.uid', v_alice::text, false);

    perform public.report_client_error(
        'ua test', null, '#/library', 'ua-build', null,
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

    perform set_config('test.uid', v_carol::text, false);
    select user_agent into v_agent from public.client_errors where message = 'ua test';

    if v_agent <> 'Chrome 120' then
        raise exception 'expected the user agent to be reduced to "Chrome 120", got %', v_agent;
    end if;
end
$$;

-- (3) Export returns the caller's own data and nobody else's.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_dave  uuid := '44444444-4444-4444-4444-444444444444';
    v_bundle jsonb;
    v_mine   integer;
    v_theirs integer;
begin
    perform set_config('test.uid', v_alice::text, false);
    v_bundle := public.export_my_data();

    if v_bundle -> 'account' ->> 'email' <> 'alice@example.com' then
        raise exception 'export returned the wrong account: %', v_bundle -> 'account';
    end if;

    select count(*) into v_mine
      from jsonb_array_elements(v_bundle -> 'designs') d
     where d ->> 'owner' = v_alice::text;

    select count(*) into v_theirs
      from jsonb_array_elements(v_bundle -> 'designs') d
     where d ->> 'owner' is distinct from v_alice::text;

    if v_mine = 0 then
        raise exception 'export contained none of the caller''s designs';
    end if;
    if v_theirs <> 0 then
        raise exception 'export leaked % designs belonging to someone else', v_theirs;
    end if;
end
$$;

-- (4) Deleting an account erases the person and detaches the contribution: the
--     published design stays live with no owner.
do $$
declare
    v_grace uuid := '77777777-7777-7777-7777-777777777777';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_design uuid;
    v_vid    uuid;
    v_owner  uuid;
    v_status text;
    v_profile integer;
    v_user    integer;
begin
    perform set_config('test.uid', v_grace::text, false);
    select id into v_design from public.publish_design_version(
        'ability', 'p-erase', 'grace ability', '{"v": 1}'::jsonb);

    select v.id into v_vid from public.design_versions v
     where v.design_id = v_design and v.status = 'pending';

    perform set_config('test.uid', v_carol::text, false);
    perform public.review_design_version(v_vid, 'approved');

    perform set_config('test.uid', v_grace::text, false);
    perform public.delete_my_account();

    perform set_config('test.uid', v_carol::text, false);
    select d.owner, d.moderation_status into v_owner, v_status
      from public.designs d where d.id = v_design;

    if v_status is distinct from 'approved' then
        raise exception 'deleting the author took the published design down (status %)', v_status;
    end if;
    if v_owner is not null then
        raise exception 'the design is still attached to the deleted account';
    end if;

    select count(*) into v_profile from public.profiles where id = v_grace;
    select count(*) into v_user from auth.users where id = v_grace;

    if v_profile <> 0 or v_user <> 0 then
        raise exception 'the account survived deletion (profile %, user %)', v_profile, v_user;
    end if;
end
$$;

-- (5) The last owner cannot delete themselves out of the site's own controls.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_carol::text, false);

    begin
        perform public.delete_my_account();
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'the only owner deleted their own account';
    end if;
end
$$;

-- (6) Looking staff up is logged once, and repeat listings inside the window
--     collapse instead of writing a row per keystroke.
do $$
declare
    v_frank uuid := '66666666-6666-6666-6666-666666666666';
    v_before integer;
    v_after  integer;
begin
    perform set_config('test.uid', v_frank::text, false);

    select count(*) into v_before from public.audit_log where action = 'users.list';

    perform public.admin_list_users('alice');
    perform public.admin_list_users('alice');
    perform public.admin_list_users('alice');

    select count(*) into v_after from public.audit_log where action = 'users.list';

    if v_after <> v_before + 1 then
        raise exception 'expected one users.list audit row, got %', v_after - v_before;
    end if;

    -- A different search is a different lookup, so it is logged on its own.
    perform public.admin_list_users('bob');
    select count(*) into v_after from public.audit_log where action = 'users.list';

    if v_after <> v_before + 2 then
        raise exception 'a distinct search was not logged separately (%)', v_after - v_before;
    end if;
end
$$;

reset role;
