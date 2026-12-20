-- Tests for supabase/migrations/0008_metrics.sql: the two write-only inboxes
-- and the staff-only read functions.

set role authenticated;

-- (1) Repeated client errors collapse into one row with a count.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_seen integer;
    v_rows integer;
begin
    perform set_config('test.uid', v_alice::text, false);

    perform public.report_client_error('boom', 'at render()', '#/library', 'test-build');
    perform public.report_client_error('boom', 'at render()', '#/library', 'test-build');

    perform set_config('test.uid', v_carol::text, false);
    select count(*), max(seen) into v_rows, v_seen
      from public.client_errors where message = 'boom';

    if v_rows <> 1 or v_seen <> 2 then
        raise exception 'expected one deduped error row with seen=2, got % rows / seen %',
            v_rows, v_seen;
    end if;
end
$$;

-- (2) Reporting an error does not let you read anyone else's.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_visible integer;
begin
    perform set_config('test.uid', v_alice::text, false);
    select count(*) into v_visible from public.client_errors;

    if v_visible <> 0 then
        raise exception 'a normal account can read client errors (% rows)', v_visible;
    end if;
end
$$;

-- (3) Events may only be filed under your own account.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_bob   uuid := '22222222-2222-2222-2222-222222222222';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);

    insert into public.analytics_events (name, user_id, session_id, build)
    values ('app.open', v_alice, gen_random_uuid(), 'test-build');

    begin
        insert into public.analytics_events (name, user_id) values ('app.open', v_bob);
        v_allowed := true;
    exception when insufficient_privilege then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'an event was filed under someone else''s account';
    end if;
end
$$;

-- (4) An unknown event name is rejected, so the table cannot become a text sink.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);

    begin
        insert into public.analytics_events (name, user_id) values ('whatever', v_alice);
        v_allowed := true;
    exception when check_violation then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'an unlisted event name was accepted';
    end if;
end
$$;

-- (5) The read side is staff-only and reports the numbers the panel shows.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_allowed boolean := false;
    v_overview jsonb;
    v_days integer;
begin
    perform set_config('test.uid', v_alice::text, false);
    begin
        perform public.metrics_overview();
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'a normal account read the metrics';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    v_overview := public.metrics_overview();

    if (v_overview ->> 'users')::integer < 5 then
        raise exception 'metrics_overview undercounts users: %', v_overview ->> 'users';
    end if;
    if v_overview ->> 'errors_24h' is null then
        raise exception 'metrics_overview is missing errors_24h';
    end if;

    select count(*) into v_days from public.metrics_daily_rows(30);
    if v_days < 1 then
        raise exception 'metrics_daily_rows returned nothing';
    end if;
end
$$;

reset role;
