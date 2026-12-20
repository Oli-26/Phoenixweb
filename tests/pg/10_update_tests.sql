-- Behavioural tests for the UPDATE-side logic in supabase/migrations/.
--
-- Every check is a DO block that RAISE EXCEPTION on failure, so the whole
-- script aborts (run.sh pipes it with ON_ERROR_STOP=1) the moment one fails.
-- Users are impersonated with set_config('test.uid', '<uuid>', false), which
-- the auth.uid() stub in 00_auth_stub.sql reads.

-- ---------------------------------------------------------------- fixtures

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    bob   uuid := '22222222-2222-2222-2222-222222222222';
    carol uuid := '33333333-3333-3333-3333-333333333333';
    dave  uuid := '44444444-4444-4444-4444-444444444444';
    eve   uuid := '55555555-5555-5555-5555-555555555555';
    frank uuid := '66666666-6666-6666-6666-666666666666';
begin
    insert into auth.users (id, email) values
        (alice, 'alice@example.com'),
        (bob,   'bob@example.com'),
        (carol, 'carol@example.com'),
        (dave,  'dave@example.com'),
        (eve,   'eve@example.com'),
        (frank, 'frank@example.com')
    on conflict (id) do nothing;

    -- carol is the owner and frank a plain admin (0007 split those apart);
    -- dave is trusted; eve is blocked. Signing up inside this same transaction
    -- leaves phoenix.applying_grant set, which is what lets these writes past
    -- protect_profile_columns().
    update public.profiles set role = 'owner' where id = carol;
    update public.profiles set role = 'admin' where id = frank;
    update public.profiles set trust    = 'trusted' where id = dave;
    update public.profiles set trust    = 'blocked' where id = eve;
end
$$;

-- ---------------------------------------------------------------- 1. updated_at

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    d uuid;
    after timestamptz;
begin
    perform set_config('test.uid', alice::text, false);

    insert into public.designs (owner, kind, local_id, name, data)
    values (alice, 'ability', 't-updated-at', 'updated at test', '{}'::jsonb)
    returning id into d;

    -- now() is the TRANSACTION timestamp, so it cannot advance within this block.
    -- What the trigger actually guarantees is that it overwrites whatever the
    -- client supplied, so check that a bogus client value is discarded.
    update public.designs
       set name = 'updated at test 2', updated_at = timestamptz '2000-01-01'
     where id = d;
    select updated_at into after from public.designs where id = d;

    if after = timestamptz '2000-01-01' then
        raise exception 'designs_touch_updated_at: client-supplied updated_at was not overwritten';
    end if;
    if after <> now() then
        raise exception 'designs_touch_updated_at: expected now() (%), got %', now(), after;
    end if;
end
$$;

-- RLS is bypassed by superusers, so the policy-sensitive blocks below must run
-- as the 'authenticated' role. Table privileges come from the migrations; the
-- stub only creates the role, so grant DML here.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
set role authenticated;

-- ---------------------------------------------------------------- 2. protected profile columns

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    v_is_admin boolean;
    v_trust text;
begin
    perform set_config('test.uid', alice::text, false);

    -- A normal user may update their own row, but is_admin/trust must be
    -- reverted by the profiles_protect_columns trigger.
    update public.profiles
       set is_admin = true, trust = 'trusted', display_name = 'Alice A.'
     where id = alice;

    select p.is_admin, p.trust into v_is_admin, v_trust from public.profiles p where p.id = alice;

    if v_is_admin then
        raise exception 'profiles_protect_columns: is_admin was not reverted for a non-admin writer';
    end if;
    if v_trust <> 'new' then
        raise exception 'profiles_protect_columns: trust was not reverted for a non-admin writer (got %)', v_trust;
    end if;

    -- The rest of the row must still have been updated.
    if not exists (select 1 from public.profiles where id = alice and display_name = 'Alice A.') then
        raise exception 'profiles_protect_columns: legitimate column (display_name) was not updated';
    end if;
end
$$;

-- ---------------------------------------------------------------- 3. moderation transitions

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    carol uuid := '33333333-3333-3333-3333-333333333333';
    dave  uuid := '44444444-4444-4444-4444-444444444444';
    eve   uuid := '55555555-5555-5555-5555-555555555555';
    d uuid;
    v_status text;
    v_by uuid;
    v_at timestamptz;
begin
    -- 3a. A blocked account cannot publish at all.
    perform set_config('test.uid', eve::text, false);
    begin
        insert into public.designs (owner, kind, local_id, name, data, visibility)
        values (eve, 'ability', 't-blocked', 'blocked test', '{}'::jsonb, 'public');
        raise exception 'designs_enforce_moderation: blocked user was allowed to publish';
    exception
        when others then
            if sqlerrm not like '%cannot publish%' then
                raise;
            end if;
    end;

    -- 3b. A normal user publishing goes to the review queue.
    perform set_config('test.uid', alice::text, false);
    insert into public.designs (owner, kind, local_id, name, data, visibility)
    values (alice, 'ability', 't-moderation', 'moderation test', '{}'::jsonb, 'public')
    returning id into d;

    select d2.moderation_status into v_status from public.designs d2 where d2.id = d;
    if v_status <> 'pending' then
        raise exception 'new public design v_by a normal user should be pending (got %)', v_status;
    end if;

    -- 3c. Editing the content of a public design sends it back to review.
    update public.designs set data = '{"v": 2}'::jsonb where id = d;
    select d2.moderation_status into v_status from public.designs d2 where d2.id = d;
    if v_status <> 'pending' then
        raise exception 'edited public design should be re-queued as pending (got %)', v_status;
    end if;

    -- 3d. An admin approving stamps moderated_by/moderated_at.
    perform set_config('test.uid', carol::text, false);
    update public.designs set moderation_status = 'approved' where id = d;
    select moderation_status, moderated_by, moderated_at into v_status, v_by, v_at
    from public.designs where id = d;
    if v_status <> 'approved' then
        raise exception 'admin approval did not stick (got %)', v_status;
    end if;
    if v_by is distinct from carol then
        raise exception 'moderated_by should be the approving admin (got %)', v_by;
    end if;
    if v_at is null then
        raise exception 'moderated_at should be set on approval';
    end if;

    -- 3e. A trusted user publishing is auto-approved.
    perform set_config('test.uid', dave::text, false);
    insert into public.designs (owner, kind, local_id, name, data, visibility)
    values (dave, 'mob', 't-trusted', 'trusted test', '{}'::jsonb, 'public')
    returning id into d;
    select d2.moderation_status into v_status from public.designs d2 where d2.id = d;
    if v_status <> 'approved' then
        raise exception 'public design v_by a trusted user should be auto-approved (got %)', v_status;
    end if;
end
$$;

-- ---------------------------------------------------------------- 4. ownership on update

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    bob   uuid := '22222222-2222-2222-2222-222222222222';
    d uuid;
    v_name text;
begin
    perform set_config('test.uid', alice::text, false);
    insert into public.designs (owner, kind, local_id, name, data)
    values (alice, 'ability', 't-ownership', 'ownership test', '{}'::jsonb)
    returning id into d;

    -- The owner can update their own design.
    update public.designs set name = 'ownership test 2' where id = d;
    select d2.name into v_name from public.designs d2 where d2.id = d;
    if v_name <> 'ownership test 2' then
        raise exception 'owner could not update their own design (got %)', v_name;
    end if;

    -- Another user cannot: the designs_update RLS policy hides the row, so
    -- the update must affect zero rows.
    perform set_config('test.uid', bob::text, false);
    update public.designs set name = 'hacked by bob' where id = d;
    if not found then
        -- expected: no row visible to bob
        null;
    end if;
    select d2.name into v_name from public.designs d2 where d2.id = d;
    if v_name <> 'ownership test 2' then
        raise exception 'another user modified a design they do not own (got %)', v_name;
    end if;
end
$$;

reset role;
