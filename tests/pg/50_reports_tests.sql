-- 50_reports_tests.sql
-- Tests for design reports: report_count sync and the auto-hide threshold.

set role authenticated;

-- (1) As alice: create a public design owned by alice; carol (admin) approves it.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_design uuid;
begin
    perform set_config('test.uid', v_alice::text, false);

    select d.id into v_design from public.designs d
     where d.owner = v_alice and d.local_id = 't-reports';

    if v_design is null then
        insert into public.designs (owner, kind, local_id, name, data, visibility)
        values (v_alice, 'ability', 't-reports', 'Reports test design', '{}'::jsonb, 'public')
        returning id into v_design;
    end if;

    if v_design is null then
        raise exception 'failed to create test design';
    end if;

    -- An admin approving is what makes the design reportable.
    perform set_config('test.uid', v_carol::text, false);
    update public.designs
       set visibility = 'public', moderation_status = 'approved', hidden = false
     where id = v_design;

    if not found then
        raise exception 'test design not found after update';
    end if;
end
$$;

-- (2) One report from bob -> report_count 1, hidden stays false.
do $$
declare
    v_bob uuid := '22222222-2222-2222-2222-222222222222';
    v_design uuid;
    v_count int;
    v_hidden boolean;
begin
    select id into v_design
    from public.designs
    where local_id = 't-reports'
    order by created_at desc
    limit 1;

    if v_design is null then
        raise exception 'test design not found';
    end if;

    -- design_reports_insert requires reporter = auth.uid(), so act as bob.
    perform set_config('test.uid', v_bob::text, false);

    insert into public.design_reports (design_id, reporter, reason)
    values (v_design, v_bob, 'offensive content')
    on conflict do nothing;

    select report_count, hidden into v_count, v_hidden
    from public.designs
    where id = v_design;

    if v_count is distinct from 1 then
        raise exception 'expected report_count = 1 after bob reported, got %', v_count;
    end if;

    if v_hidden is not false then
        raise exception 'expected hidden = false after one report, got %', v_hidden;
    end if;
end
$$;

-- (3) Reports from alice and dave as well -> report_count 3, hidden flips true.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_dave  uuid := '44444444-4444-4444-4444-444444444444';
    v_design uuid;
    v_count int;
    v_hidden boolean;
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
begin
    select id into v_design
    from public.designs
    where local_id = 't-reports'
    order by created_at desc
    limit 1;

    if v_design is null then
        raise exception 'test design not found';
    end if;

    perform set_config('test.uid', v_alice::text, false);
    insert into public.design_reports (design_id, reporter, reason)
    values (v_design, v_alice, 'offensive content')
    on conflict do nothing;

    perform set_config('test.uid', v_dave::text, false);
    insert into public.design_reports (design_id, reporter, reason)
    values (v_design, v_dave, 'offensive content')
    on conflict do nothing;

    -- Once hidden, designs_select stops non-owners seeing the row, so read it
    -- back as an admin or the select returns no row at all.
    perform set_config('test.uid', v_carol::text, false);
    select report_count, hidden into v_count, v_hidden
    from public.designs
    where id = v_design;

    if v_count is distinct from 3 then
        raise exception 'expected report_count = 3 after three reports, got %', v_count;
    end if;

    if v_hidden is not true then
        raise exception 'expected hidden = true at the report threshold, got %', v_hidden;
    end if;
end
$$;

-- (4) An admin deleting all three reports -> report_count 0, but hidden STAYS true.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_design uuid;
    v_count int;
    v_hidden boolean;
begin
    select id into v_design
    from public.designs
    where local_id = 't-reports'
    order by created_at desc
    limit 1;

    if v_design is null then
        raise exception 'test design not found';
    end if;

    -- design_reports_delete is admin-only, so act as carol.
    perform set_config('test.uid', v_carol::text, false);

    delete from public.design_reports
    where design_id = v_design;

    select report_count, hidden into v_count, v_hidden
    from public.designs
    where id = v_design;

    if v_count is distinct from 0 then
        raise exception 'expected report_count = 0 after reports cleared, got %', v_count;
    end if;

    if v_hidden is not true then
        raise exception 'expected hidden to stay true after reports cleared, got %', v_hidden;
    end if;
end
$$;

reset role;
