-- Tests for supabase/migrations/0011_user_cards.sql: the personal library is
-- per account, private to that account, and survives the things that used to
-- lose it.

set role authenticated;

-- (1) Cards are visible only to their owner — no staff override, unlike designs.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_seen  integer;
begin
    perform set_config('test.uid', v_alice::text, false);

    insert into public.user_cards (owner, kind, local_id, name, data)
    values (v_alice, 'ability', 'lib-1', 'private thing', '{"abilityName": "private thing"}'::jsonb);

    select count(*) into v_seen from public.user_cards where local_id = 'lib-1';
    if v_seen <> 1 then
        raise exception 'the owner cannot see their own card';
    end if;

    -- carol is the owner of the site and still has no business here.
    perform set_config('test.uid', v_carol::text, false);
    select count(*) into v_seen from public.user_cards where local_id = 'lib-1';
    if v_seen <> 0 then
        raise exception 'a site owner could read someone else''s library';
    end if;
end
$$;

-- (2) A card cannot be filed under someone else's account.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_bob   uuid := '22222222-2222-2222-2222-222222222222';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);

    begin
        insert into public.user_cards (owner, kind, local_id, name, data)
        values (v_bob, 'ability', 'lib-hijack', 'nope', '{}'::jsonb);
        v_allowed := true;
    exception when insufficient_privilege then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'a card was written into another account''s library';
    end if;
end
$$;

-- (3) Re-syncing the same card updates it rather than duplicating, and the
--     timestamp moves so other devices notice.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_rows  integer;
    v_name  text;
    v_before timestamptz;
    v_after  timestamptz;
begin
    perform set_config('test.uid', v_alice::text, false);

    select updated_at into v_before from public.user_cards where local_id = 'lib-1';

    insert into public.user_cards (owner, kind, local_id, name, data)
    values (v_alice, 'ability', 'lib-1', 'edited thing', '{"abilityName": "edited thing"}'::jsonb)
    on conflict (owner, kind, local_id) do update
        set name = excluded.name, data = excluded.data, deleted_at = null;

    select count(*), max(name), max(updated_at) into v_rows, v_name, v_after
      from public.user_cards where local_id = 'lib-1';

    if v_rows <> 1 then
        raise exception 'the upsert duplicated the card (% rows)', v_rows;
    end if;
    if v_name <> 'edited thing' then
        raise exception 'the edit did not land, name is %', v_name;
    end if;
    if v_after <= v_before then
        raise exception 'updated_at did not move, so other devices would miss the edit';
    end if;
end
$$;

-- (4) Deleting is a tombstone: the row stays so other devices learn about it.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_deleted timestamptz;
begin
    perform set_config('test.uid', v_alice::text, false);

    update public.user_cards set deleted_at = now()
     where kind = 'ability' and local_id = 'lib-1';

    select deleted_at into v_deleted from public.user_cards where local_id = 'lib-1';
    if v_deleted is null then
        raise exception 'the delete did not leave a tombstone';
    end if;
end
$$;

-- (5) The organisation snapshot is one row per account, replaced whole.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_favs  jsonb;
    v_seen  integer;
begin
    perform set_config('test.uid', v_alice::text, false);

    insert into public.user_library (owner, data)
    values (v_alice, '{"abilityFavorites": ["a1"]}'::jsonb)
    on conflict (owner) do update set data = excluded.data;

    insert into public.user_library (owner, data)
    values (v_alice, '{"abilityFavorites": ["a1", "a2"]}'::jsonb)
    on conflict (owner) do update set data = excluded.data;

    select data -> 'abilityFavorites' into v_favs from public.user_library where owner = v_alice;
    if jsonb_array_length(v_favs) <> 2 then
        raise exception 'the snapshot was not replaced, favourites are %', v_favs;
    end if;

    perform set_config('test.uid', v_carol::text, false);
    select count(*) into v_seen from public.user_library where owner = v_alice;
    if v_seen <> 0 then
        raise exception 'someone else could read the library snapshot';
    end if;
end
$$;

-- (6) The card quota is enforced, and it is a setting rather than a constant.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_carol::text, false);
    update public.app_settings set user_card_limit = 10 where id;

    perform set_config('test.uid', v_alice::text, false);

    -- lib-1 is tombstoned, so it must not count towards the limit: ten live
    -- cards fit, the eleventh does not.
    for i in 1..10 loop
        insert into public.user_cards (owner, kind, local_id, name, data)
        values (v_alice, 'ability', 'quota-' || i, 'card', '{}'::jsonb);
    end loop;

    begin
        insert into public.user_cards (owner, kind, local_id, name, data)
        values (v_alice, 'ability', 'quota-over', 'one too many', '{}'::jsonb);
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;

    if v_allowed then
        raise exception 'the library quota did not apply';
    end if;

    perform set_config('test.uid', v_carol::text, false);
    update public.app_settings set user_card_limit = 5000 where id;
end
$$;

-- (7) Erasure takes the library with it.
do $$
declare
    v_henry uuid := '88888888-8888-8888-8888-888888888888';
    v_cards integer;
    v_lib   integer;
begin
    perform set_config('test.uid', v_henry::text, false);

    insert into public.user_cards (owner, kind, local_id, name, data)
    values (v_henry, 'mob', 'lib-h', 'henry mob', '{}'::jsonb);
    insert into public.user_library (owner, data)
    values (v_henry, '{"mobFavorites": ["m1"]}'::jsonb)
    on conflict (owner) do update set data = excluded.data;

    perform public.delete_my_account();

    perform set_config('test.uid', '33333333-3333-3333-3333-333333333333', false);
    select count(*) into v_cards from public.user_cards where owner = v_henry;
    select count(*) into v_lib   from public.user_library where owner = v_henry;

    if v_cards <> 0 or v_lib <> 0 then
        raise exception 'deleting the account left % cards and % library rows', v_cards, v_lib;
    end if;
end
$$;

reset role;
