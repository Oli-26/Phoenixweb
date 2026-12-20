-- Tests for supabase/migrations/0007_roles_audit_settings.sql: the role ladder,
-- the audit trail, and the settings that used to be hard-coded.

set role authenticated;

-- (1) Only an owner assigns roles; an admin cannot mint staff.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_frank uuid := '66666666-6666-6666-6666-666666666666';
    v_dave  uuid := '44444444-4444-4444-4444-444444444444';
    v_allowed boolean := false;
    v_role text;
begin
    perform set_config('test.uid', v_frank::text, false);
    begin
        perform public.admin_set_role(v_dave, 'moderator');
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'an admin was allowed to assign roles';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    perform public.admin_set_role(v_dave, 'moderator');

    select role into v_role from public.profiles where id = v_dave;
    if v_role <> 'moderator' then
        raise exception 'expected dave to be a moderator, got %', v_role;
    end if;
end
$$;

-- (2) A moderator reviews designs but does not touch the catalogue.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_dave  uuid := '44444444-4444-4444-4444-444444444444';
    v_vid   uuid;
    v_design public.designs;
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);
    select * into v_design from public.publish_design_version(
        'ability', 'v-mod', 'moderator test', '{"v": 1}'::jsonb);

    select v.id into v_vid from public.design_versions v
     where v.design_id = v_design.id and v.status = 'pending';

    perform set_config('test.uid', v_dave::text, false);
    select * into v_design from public.review_design_version(v_vid, 'approved');

    if v_design.moderation_status <> 'approved' then
        raise exception 'a moderator could not approve a design';
    end if;

    begin
        insert into public.catalog (id, kind, name, data)
        values ('mod-should-fail', 'ability', 'nope', '{}'::jsonb);
        v_allowed := true;
    exception when insufficient_privilege then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'a moderator was allowed to write the catalogue';
    end if;
end
$$;

-- (3) The last owner cannot be demoted, whichever way it is attempted.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_allowed boolean := false;
    v_role text;
begin
    perform set_config('test.uid', v_carol::text, false);

    begin
        perform public.admin_set_role(v_carol, 'admin');
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    select role into v_role from public.profiles where id = v_carol;
    if v_allowed or v_role <> 'owner' then
        raise exception 'the only owner was demoted (allowed=%, role=%)', v_allowed, v_role;
    end if;
end
$$;

-- (4) Staff actions are recorded, and the log is not readable by everyone.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_roles integer;
    v_designs integer;
    v_visible integer;
begin
    perform set_config('test.uid', v_carol::text, false);

    select count(*) into v_roles from public.audit_log where action = 'profile.role';
    if v_roles = 0 then
        raise exception 'the role change was not audited';
    end if;

    select count(*) into v_designs from public.audit_log where action like 'version.%';
    if v_designs = 0 then
        raise exception 'design reviews were not audited';
    end if;

    perform set_config('test.uid', v_alice::text, false);
    select count(*) into v_visible from public.audit_log;
    if v_visible <> 0 then
        raise exception 'a non-staff account can read the audit log (% rows)', v_visible;
    end if;
end
$$;

-- (5) Settings are owner-only, and publishing_enabled actually stops publishing.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_limit integer;
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);
    update public.app_settings set daily_publish_limit = 999 where id;

    select daily_publish_limit into v_limit from public.app_settings where id;
    if v_limit = 999 then
        raise exception 'a normal account changed the app settings';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    update public.app_settings set publishing_enabled = false where id;

    perform set_config('test.uid', v_alice::text, false);
    begin
        perform public.publish_design_version('ability', 'v-paused', 'paused', '{"v": 1}'::jsonb);
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'publishing worked while it was paused';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    update public.app_settings set publishing_enabled = true where id;
end
$$;

-- (6) The publish limit is a setting now, and it counts edits, not just new rows.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_carol::text, false);
    update public.app_settings set daily_publish_limit = 1 where id;

    perform set_config('test.uid', v_alice::text, false);
    begin
        perform public.publish_design_version('ability', 'v-limit', 'over the line', '{"v": 1}'::jsonb);
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'the daily publish limit did not apply to an edit';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    update public.app_settings set daily_publish_limit = 10 where id;
end
$$;

reset role;
