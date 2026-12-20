-- 30_votes_reports_tests.sql
-- Tests for design voting (presence table) and vote_count sync.

-- The fixture design must be created and approved by an admin, so act as carol.
set role authenticated;
select set_config('test.uid', '33333333-3333-3333-3333-333333333333', false);

-- (1) As carol (admin): create a public design owned by alice and approve it.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_design uuid;
begin
    -- Alice owns it, so alice must be the one to insert it (designs_insert
    -- requires owner = auth.uid()); carol only approves it afterwards.
    perform set_config('test.uid', v_alice::text, false);

    select d.id into v_design from public.designs d
     where d.owner = v_alice and d.local_id = 't-votes';

    if v_design is null then
        insert into public.designs (owner, kind, local_id, name, data, visibility)
        values (v_alice, 'ability', 't-votes', 'Votes test design', '{}'::jsonb, 'public')
        returning id into v_design;
    end if;

    if v_design is null then
        raise exception 'failed to create test design';
    end if;

    -- An admin approving is what makes the design votable.
    perform set_config('test.uid', v_carol::text, false);
    update public.designs
       set visibility = 'public', moderation_status = 'approved', hidden = false
     where id = v_design;

    if not found then
        raise exception 'test design not found after update';
    end if;
end
$$;

-- (2) Bob inserts a vote -> designs.vote_count becomes 1.
do $$
declare
    v_bob uuid := '22222222-2222-2222-2222-222222222222';
    v_design uuid;
    v_count int;
begin
    select id into v_design
    from public.designs
    where local_id = 't-votes'
    order by created_at desc
    limit 1;

    if v_design is null then
        raise exception 'test design not found';
    end if;

    -- design_votes_insert requires voter = auth.uid(), so act as bob.
    perform set_config('test.uid', v_bob::text, false);

    insert into public.design_votes (design_id, voter)
    values (v_design, v_bob)
    on conflict do nothing;

    select vote_count into v_count
    from public.designs
    where id = v_design;

    if v_count is distinct from 1 then
        raise exception 'expected vote_count = 1 after bob voted, got %', v_count;
    end if;
end
$$;

-- (3) Bob deletes his vote -> vote_count back to 0.
do $$
declare
    v_bob uuid := '22222222-2222-2222-2222-222222222222';
    v_design uuid;
    v_count int;
begin
    select id into v_design
    from public.designs
    where local_id = 't-votes'
    order by created_at desc
    limit 1;

    if v_design is null then
        raise exception 'test design not found';
    end if;

    delete from public.design_votes
    where design_id = v_design and voter = v_bob;

    select vote_count into v_count
    from public.designs
    where id = v_design;

    if v_count is distinct from 0 then
        raise exception 'expected vote_count = 0 after bob unvoted, got %', v_count;
    end if;
end
$$;

-- (4) Bob voting on a design that is NOT approved must raise insufficient_privilege.
do $$
declare
    v_bob uuid := '22222222-2222-2222-2222-222222222222';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_design uuid;
    v_allowed boolean := false;
begin
    -- A pending (unapproved) design: alice creates it and nobody approves it.
    perform set_config('test.uid', v_alice::text, false);

    select d.id into v_design from public.designs d
     where d.owner = v_alice and d.local_id = 't-votes-pending';

    if v_design is null then
        insert into public.designs (owner, kind, local_id, name, data, visibility)
        values (v_alice, 'ability', 't-votes-pending', 'Votes pending', '{}'::jsonb, 'public')
        returning id into v_design;
    end if;

    perform set_config('test.uid', v_bob::text, false);

    begin
        insert into public.design_votes (design_id, voter)
        values (v_design, v_bob)
        on conflict do nothing;
        v_allowed := true;
    exception
        when insufficient_privilege then
            v_allowed := false;
    end;

    if v_allowed then
        raise exception 'bob was allowed to vote on a non-approved design';
    end if;
end
$$;

reset role;
