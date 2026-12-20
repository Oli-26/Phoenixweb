-- 40_user_grants_tests.sql
-- Tests for public.user_grants: the trigger that copies a grant onto the
-- matching profile, and the admin-only RLS policy.

set role authenticated;

-- (1) As carol (admin): inserting a grant for bob with trust='trusted' must
--     make public.profiles.trust for bob become 'trusted'.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_bob   uuid := '22222222-2222-2222-2222-222222222222';
    v_trust text;
begin
    perform set_config('test.uid', v_carol::text, false);

    insert into public.user_grants (email, trust)
    values ('bob@example.com', 'trusted')
    on conflict (email) do update set trust = excluded.trust;

    select p.trust into v_trust
    from public.profiles p
    join auth.users u on u.id = p.id
    where u.email = 'bob@example.com';

    if v_trust is distinct from 'trusted' then
        raise exception 'expected bob profile trust = trusted after grant insert, got %', v_trust;
    end if;
end
$$;

-- (2) An admin is not an owner: frank promoting a grant to admin must be
--     refused, and carol (owner) doing the same must succeed. (0007 moved staff access behind
--     the owner role; is_admin on a grant now just means role = 'admin'.)
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_frank uuid := '66666666-6666-6666-6666-666666666666';
    v_allowed boolean := false;
    v_admin boolean;
    v_role  text;
begin
    perform set_config('test.uid', v_frank::text, false);

    begin
        update public.user_grants set is_admin = true where email = 'bob@example.com';
        v_allowed := true;
    exception
        when insufficient_privilege then
            v_allowed := false;
    end;

    if v_allowed then
        raise exception 'frank (admin, not owner) was allowed to grant admin';
    end if;

    -- Same write, this time as the owner.
    perform set_config('test.uid', v_carol::text, false);

    update public.user_grants set is_admin = true where email = 'bob@example.com';
    if not found then
        raise exception 'grant row for bob@example.com not found';
    end if;

    select p.is_admin, p.role into v_admin, v_role
    from public.profiles p
    join auth.users u on u.id = p.id
    where u.email = 'bob@example.com';

    if v_admin is not true or v_role <> 'admin' then
        raise exception 'expected bob to be admin after the owner grant, got is_admin=% role=%',
            v_admin, v_role;
    end if;
end
$$;

-- (3) A non-admin (alice) inserting into user_grants must be rejected by the
--     admin-only RLS policy (WITH CHECK failure -> insufficient_privilege).
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';
    v_allowed boolean := false;
begin
    perform set_config('test.uid', v_alice::text, false);

    begin
        insert into public.user_grants (email, trust)
        values ('alice@example.com', 'trusted');
        v_allowed := true;
    exception
        when insufficient_privilege then
            v_allowed := false;
    end;

    if v_allowed then
        raise exception 'alice (non-admin) was allowed to insert into user_grants';
    end if;
end
$$;

reset role;
