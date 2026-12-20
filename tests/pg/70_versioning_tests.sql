-- Tests for supabase/migrations/0006_design_versions.sql.
--
-- The behaviour that matters: an approved design keeps serving its approved
-- content while a later edit from an untrusted author waits in the queue.

set role authenticated;

-- (1) A new author's first publish lands as version 1, pending, and nothing is
--     public yet.
do $$
declare
    v_alice   uuid := '11111111-1111-1111-1111-111111111111';
    v_design  public.designs;
    v_version public.design_versions;
begin
    perform set_config('test.uid', v_alice::text, false);

    select * into v_design from public.publish_design_version(
        'ability', 'v-hist', 'first cut', '{"v": 1}'::jsonb);

    if v_design.moderation_status <> 'pending' then
        raise exception 'expected a new publish to be pending, got %', v_design.moderation_status;
    end if;
    if v_design.live_version_id is not null then
        raise exception 'a pending design must have no live version';
    end if;

    select * into v_version from public.design_versions
     where design_id = v_design.id order by version desc limit 1;

    if v_version.version <> 1 or v_version.status <> 'pending' then
        raise exception 'expected version 1 pending, got % %', v_version.version, v_version.status;
    end if;
end
$$;

-- (2) Approving the version copies its content onto the design and makes it live.
do $$
declare
    v_alice  uuid := '11111111-1111-1111-1111-111111111111';
    v_carol  uuid := '33333333-3333-3333-3333-333333333333';
    v_design public.designs;
    v_vid    uuid;
begin
    perform set_config('test.uid', v_alice::text, false);
    select d.id into v_design.id from public.designs d
     where d.owner = v_alice and d.local_id = 'v-hist';

    select v.id into v_vid from public.design_versions v
     where v.design_id = v_design.id and v.status = 'pending';

    perform set_config('test.uid', v_carol::text, false);
    select * into v_design from public.review_design_version(v_vid, 'approved');

    if v_design.moderation_status <> 'approved' or v_design.live_version_id <> v_vid then
        raise exception 'approve did not make the version live (status %, live %)',
            v_design.moderation_status, v_design.live_version_id;
    end if;
    if v_design.data <> '{"v": 1}'::jsonb then
        raise exception 'approved design has the wrong content: %', v_design.data;
    end if;
end
$$;

-- (3) The regression this migration exists for: editing an approved design
--     queues the edit and leaves the live card alone.
do $$
declare
    v_alice  uuid := '11111111-1111-1111-1111-111111111111';
    v_design public.designs;
    v_status text;
    v_count  integer;
begin
    perform set_config('test.uid', v_alice::text, false);

    select * into v_design from public.publish_design_version(
        'ability', 'v-hist', 'second cut', '{"v": 2}'::jsonb);

    if v_design.moderation_status <> 'approved' then
        raise exception 'an edit must not pull the live design out of Community (status %)',
            v_design.moderation_status;
    end if;
    if v_design.data <> '{"v": 1}'::jsonb or v_design.name <> 'first cut' then
        raise exception 'the live content changed before review: % / %', v_design.name, v_design.data;
    end if;

    select count(*) into v_count from public.design_versions
     where design_id = v_design.id and status = 'pending';
    if v_count <> 1 then
        raise exception 'expected exactly one queued edit, found %', v_count;
    end if;

    select v.status into v_status from public.design_versions v
     where v.design_id = v_design.id and v.version = 1;
    if v_status <> 'approved' then
        raise exception 'version 1 should still be approved, got %', v_status;
    end if;
end
$$;

-- (4) Rejecting that edit leaves the design approved and live; only the version
--     carries the reason.
do $$
declare
    v_alice  uuid := '11111111-1111-1111-1111-111111111111';
    v_carol  uuid := '33333333-3333-3333-3333-333333333333';
    v_design public.designs;
    v_vid    uuid;
    v_reason text;
begin
    perform set_config('test.uid', v_alice::text, false);
    select v.id into v_vid from public.design_versions v
      join public.designs d on d.id = v.design_id
     where d.owner = v_alice and d.local_id = 'v-hist' and v.status = 'pending';

    perform set_config('test.uid', v_carol::text, false);
    select * into v_design from public.review_design_version(v_vid, 'rejected', 'too strong');

    if v_design.moderation_status <> 'approved' or v_design.data <> '{"v": 1}'::jsonb then
        raise exception 'a rejected edit changed the live design (status %, data %)',
            v_design.moderation_status, v_design.data;
    end if;

    select v.reason into v_reason from public.design_versions v where v.id = v_vid;
    if v_reason <> 'too strong' then
        raise exception 'the rejection reason was not stored, got %', v_reason;
    end if;
end
$$;

-- (5) A second edit supersedes an unreviewed one, so the queue never holds two
--     proposals for the same design.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_design public.designs;
    v_pending integer;
    v_superseded integer;
begin
    perform set_config('test.uid', v_alice::text, false);

    select * into v_design from public.publish_design_version(
        'ability', 'v-hist', 'third cut', '{"v": 3}'::jsonb);
    select * into v_design from public.publish_design_version(
        'ability', 'v-hist', 'fourth cut', '{"v": 4}'::jsonb);

    select count(*) filter (where status = 'pending'),
           count(*) filter (where status = 'superseded')
      into v_pending, v_superseded
      from public.design_versions where design_id = v_design.id;

    if v_pending <> 1 then
        raise exception 'expected one pending version, found %', v_pending;
    end if;
    if v_superseded < 1 then
        raise exception 'the replaced proposal was not marked superseded';
    end if;
end
$$;

-- (6) Restoring an old version re-submits its content as a new proposal.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_design public.designs;
    v_v1 uuid;
    v_data jsonb;
begin
    perform set_config('test.uid', v_alice::text, false);

    select v.id into v_v1 from public.design_versions v
      join public.designs d on d.id = v.design_id
     where d.owner = v_alice and d.local_id = 'v-hist' and v.version = 1;

    select * into v_design from public.restore_design_version(v_v1);

    select v.data into v_data from public.design_versions v
     where v.design_id = v_design.id and v.status = 'pending';

    if v_data <> '{"v": 1}'::jsonb then
        raise exception 'restore queued the wrong content: %', v_data;
    end if;
end
$$;

-- (7) A trusted author skips the queue: the publish is live immediately.
do $$
declare
    v_dave uuid := '44444444-4444-4444-4444-444444444444';
    v_design public.designs;
begin
    perform set_config('test.uid', v_dave::text, false);

    select * into v_design from public.publish_design_version(
        'mob', 'v-trusted', 'trusted mob', '{"v": 1}'::jsonb, 'barbarus');

    if v_design.moderation_status <> 'approved' or v_design.live_version_id is null then
        raise exception 'a trusted publish should be live at once, got % / %',
            v_design.moderation_status, v_design.live_version_id;
    end if;
end
$$;

-- (8) A blocked account cannot publish through the function either.
do $$
declare
    v_eve uuid := '55555555-5555-5555-5555-555555555555';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_eve::text, false);

    begin
        perform public.publish_design_version('ability', 'v-blocked', 'nope', '{"v": 1}'::jsonb);
        v_allowed := true;
    exception
        when others then
            v_allowed := false;
    end;

    if v_allowed then
        raise exception 'a blocked account was allowed to publish';
    end if;
end
$$;

-- (9) Only moderators review, and a version is only reviewed once. (The author
--     is the obvious non-moderator here — bob has been granted admin by 40.)
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_vid   uuid;
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);
    select v.id into v_vid from public.design_versions v
      join public.designs d on d.id = v.design_id
     where d.owner = v_alice and d.local_id = 'v-hist' and v.status = 'pending';

    begin
        perform public.review_design_version(v_vid, 'approved');
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'a non-moderator was allowed to review';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    perform public.review_design_version(v_vid, 'approved');

    begin
        perform public.review_design_version(v_vid, 'rejected', 'changed my mind');
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'the same version was reviewed twice';
    end if;
end
$$;

reset role;
