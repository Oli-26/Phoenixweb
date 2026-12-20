-- Behavioural tests for the catalogue in supabase/migrations/0004_catalog.sql:
-- the catalog_bump_revision trigger and the admin-only write policies.
--
-- Every check is a DO block that RAISE EXCEPTION on failure, so the whole
-- script aborts (run.sh pipes it with ON_ERROR_STOP=1) the moment one fails.
-- Users are impersonated with set_config('test.uid', '<uuid>', false), which
-- the auth.uid() stub in 00_auth_stub.sql reads.

-- ---------------------------------------------------------------- fixtures

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    carol uuid := '33333333-3333-3333-3333-333333333333';
begin
    -- Reuses the users created by 10_update_tests.sql; idempotent in case this
    -- file is ever run on its own.
    insert into auth.users (id, email) values
        (alice, 'alice@example.com'),
        (carol, 'carol@example.com')
    on conflict (id) do nothing;

    -- carol is the admin (10_update_tests.sql already set this; repeat so this
    -- file is self-contained).
    update public.profiles set is_admin = true where id = carol;
end
$$;

-- ---------------------------------------------------------------- 1. revision bumps

-- Runs as superuser: the bump trigger is security definer and the revision
-- column is not policy-relevant, so RLS is not in play here.
do $$
declare
    v_before bigint;
    v_after bigint;
begin
    -- 1a. Insert bumps the revision.
    select revision into v_before from public.catalog_meta where id = true;
    insert into public.catalog (id, kind, name, data)
    values ('t-catalog-bump', 'ability', 'catalog bump test', '{}'::jsonb)
    on conflict (id) do nothing;
    select revision into v_after from public.catalog_meta where id = true;
    if v_after <> v_before + 1 then
        raise exception 'catalog_bump_revision: insert did not bump revision (before %, after %)', v_before, v_after;
    end if;

    -- 1b. Update bumps it again.
    select revision into v_before from public.catalog_meta where id = true;
    update public.catalog set name = 'catalog bump test 2' where id = 't-catalog-bump';
    select revision into v_after from public.catalog_meta where id = true;
    if v_after <> v_before + 1 then
        raise exception 'catalog_bump_revision: update did not bump revision (before %, after %)', v_before, v_after;
    end if;

    -- 1c. Delete bumps it again.
    select revision into v_before from public.catalog_meta where id = true;
    delete from public.catalog where id = 't-catalog-bump';
    select revision into v_after from public.catalog_meta where id = true;
    if v_after <> v_before + 1 then
        raise exception 'catalog_bump_revision: delete did not bump revision (before %, after %)', v_before, v_after;
    end if;
end
$$;

-- RLS is bypassed by superusers, so the policy-sensitive block below must run
-- as the 'authenticated' role. Table privileges come from the migrations; the
-- stub only creates the role, so grant DML here.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
set role authenticated;

-- ---------------------------------------------------------------- 2. admin-only writes

do $$
declare
    alice uuid := '11111111-1111-1111-1111-111111111111';
    carol uuid := '33333333-3333-3333-3333-333333333333';
    v_name text;
begin
    -- 2a. A non-admin cannot insert. An RLS WITH CHECK failure RAISES
    -- (42501), it does not quietly affect zero rows, so catch it.
    perform set_config('test.uid', alice::text, false);
    begin
        insert into public.catalog (id, kind, name, data)
        values ('t-catalog-nonadmin', 'ability', 'non-admin insert', '{}'::jsonb);
        raise exception 'catalog_insert: a non-admin was allowed to insert a catalog row';
    exception
        when insufficient_privilege then null;
    end;
    if exists (select 1 from public.catalog where id = 't-catalog-nonadmin') then
        raise exception 'catalog_insert: a non-admin row appeared in the catalogue';
    end if;

    -- 2b. A non-admin cannot update. The fixture has to be created by an admin,
    -- otherwise 2a's rule would reject it too.
    perform set_config('test.uid', carol::text, false);
    insert into public.catalog (id, kind, name, data)
    values ('t-catalog-admin', 'ability', 'admin row', '{}'::jsonb)
    on conflict (id) do nothing;

    perform set_config('test.uid', alice::text, false);
    -- Here the row simply is not visible to the update, so it affects zero rows.
    update public.catalog set name = 'hacked by alice' where id = 't-catalog-admin';
    if found then
        raise exception 'catalog_update: a non-admin was allowed to update a catalog row';
    end if;
    select c.name into v_name from public.catalog c where c.id = 't-catalog-admin';
    if v_name <> 'admin row' then
        raise exception 'catalog_update: a non-admin modified a catalog row (got %)', v_name;
    end if;

    -- 2c. An admin can insert and update.
    perform set_config('test.uid', carol::text, false);
    insert into public.catalog (id, kind, name, data)
    values ('t-catalog-admin', 'ability', 'admin row', '{}'::jsonb)
    on conflict (id) do nothing;
    update public.catalog set name = 'admin row 2' where id = 't-catalog-admin';
    if not found then
        raise exception 'catalog_update: an admin was not allowed to update a catalog row';
    end if;
    select c.name into v_name from public.catalog c where c.id = 't-catalog-admin';
    if v_name <> 'admin row 2' then
        raise exception 'catalog_update: admin update did not stick (got %)', v_name;
    end if;

    -- 2d. An admin can delete.
    delete from public.catalog where id = 't-catalog-admin';
    if not found then
        raise exception 'catalog_delete: an admin was not allowed to delete a catalog row';
    end if;
    if exists (select 1 from public.catalog where id = 't-catalog-admin') then
        raise exception 'catalog_delete: an admin row was not deleted';
    end if;
end
$$;

reset role;
