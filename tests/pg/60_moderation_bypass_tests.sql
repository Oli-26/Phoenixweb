-- Regression test for the moderation bypass closed by
-- supabase/migrations/0005_moderation_bypass_fix.sql.
--
-- An untrusted author gets a design approved, then swaps the content while the
-- row is private and republishes it. Before the fix the approval survived both
-- steps and the swapped content went straight back into the community feed.

set role authenticated;

do $$
declare
    v_alice  uuid := '11111111-1111-1111-1111-111111111111';
    v_carol  uuid := '33333333-3333-3333-3333-333333333333';
    v_bob    uuid := '22222222-2222-2222-2222-222222222222';
    v_design uuid;
    v_status text;
    v_name   text;
begin
    -- An untrusted author publishes something innocuous; it lands in the queue.
    perform set_config('test.uid', v_alice::text, false);

    select d.id into v_design from public.designs d
     where d.owner = v_alice and d.local_id = 't-bypass';

    if v_design is null then
        insert into public.designs (owner, kind, local_id, name, data, visibility)
        values (v_alice, 'ability', 't-bypass', 'innocent', '{"v": 1}'::jsonb, 'public')
        returning id into v_design;
    end if;

    -- An admin approves it.
    perform set_config('test.uid', v_carol::text, false);
    update public.designs set moderation_status = 'approved' where id = v_design;

    select d.moderation_status into v_status from public.designs d where d.id = v_design;
    if v_status <> 'approved' then
        raise exception 'fixture: expected the design to be approved, got %', v_status;
    end if;

    -- Step 1: swap the content while making the row private.
    perform set_config('test.uid', v_alice::text, false);
    update public.designs
       set data = '{"v": "swapped"}'::jsonb, name = 'swapped', visibility = 'private'
     where id = v_design;

    -- Step 2: republish, changing nothing else.
    update public.designs set visibility = 'public' where id = v_design;

    -- Read back as the admin: the row may now be invisible to others, and that
    -- must not be mistaken for a pass.
    perform set_config('test.uid', v_carol::text, false);
    select d.moderation_status, d.name into v_status, v_name
      from public.designs d where d.id = v_design;

    if v_status is null then
        raise exception 'moderation bypass test: could not read the design back as an admin';
    end if;

    if v_status = 'approved' then
        raise exception
            'MODERATION BYPASS: content was swapped to "%" and is still approved', v_name;
    end if;

    if v_status <> 'pending' then
        raise exception 'expected the swapped design to be re-queued as pending, got %', v_status;
    end if;
end
$$;

-- Publishing without editing must still keep an existing decision, otherwise the
-- fix would send every unpublish/republish round trip back through the queue.
do $$
declare
    v_alice  uuid := '11111111-1111-1111-1111-111111111111';
    v_carol  uuid := '33333333-3333-3333-3333-333333333333';
    v_design uuid;
    v_status text;
begin
    perform set_config('test.uid', v_alice::text, false);

    select d.id into v_design from public.designs d
     where d.owner = v_alice and d.local_id = 't-bypass-noedit';

    if v_design is null then
        insert into public.designs (owner, kind, local_id, name, data, visibility)
        values (v_alice, 'ability', 't-bypass-noedit', 'no edit', '{"v": 1}'::jsonb, 'private')
        returning id into v_design;
    end if;

    perform set_config('test.uid', v_carol::text, false);
    update public.designs set moderation_status = 'approved' where id = v_design;

    perform set_config('test.uid', v_alice::text, false);
    update public.designs set visibility = 'public' where id = v_design;

    perform set_config('test.uid', v_carol::text, false);
    select d.moderation_status into v_status from public.designs d where d.id = v_design;

    if v_status <> 'approved' then
        raise exception 'republishing unchanged content should keep its decision, got %', v_status;
    end if;
end
$$;

reset role;
