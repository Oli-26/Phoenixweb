-- Tests for supabase/migrations/0012_tag_groups.sql: who may file a tag, who may
-- move one, and that the backfill classified the tags already in the catalogue.

-- The stub only creates the role, so grant DML here.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

set role authenticated;

-- (1) The classifier agrees with js/utils/tag-groups.js on the vocabulary in use.
do $$
begin
    if public.guess_tag_group('Barbarus') <> 'Location' then
        raise exception 'a world should be a Location';
    end if;
    if public.guess_tag_group('Undead') <> 'Race/Species' then
        raise exception 'Undead should be a Race/Species';
    end if;
    if public.guess_tag_group('Goblinoid') <> 'Race/Species' then
        raise exception 'an unlisted species should still match its keyword rule';
    end if;
    if public.guess_tag_group('Social Encounter') <> 'Roleplay' then
        raise exception 'a social tag should be Roleplay';
    end if;
    if public.guess_tag_group('Zzzz') <> 'Meta Features' then
        raise exception 'an unclassifiable tag should fall back to Meta Features';
    end if;
end
$$;

-- (2) Catalogue tags are backfilled, and the backfill leaves curation alone.
do $$
declare
    v_carol uuid := '33333333-3333-3333-3333-333333333333';
    v_group text;
begin
    perform set_config('test.uid', v_carol::text, false);

    insert into public.catalog (id, kind, world, name, data)
    values ('tg-1', 'ability', null, 'tagged thing',
            '{"abilityName": "tagged thing", "tags": ["Barbarus", "Brand New Tag"]}'::jsonb);

    insert into public.tag_groups (tag, tag_group)
    select tag, public.guess_tag_group(tag)
    from (
        select distinct trim(value) as tag
        from public.catalog, jsonb_array_elements_text(coalesce(data -> 'tags', '[]'::jsonb)) as value
        where trim(value) <> ''
    ) t
    on conflict (tag) do nothing;

    select tag_group into v_group from public.tag_groups where tag = 'Barbarus';
    if v_group <> 'Location' then
        raise exception 'the backfill did not classify an existing tag, got %', v_group;
    end if;

    -- An admin's correction must survive the backfill running again.
    update public.tag_groups set tag_group = 'Roleplay' where tag = 'Brand New Tag';
    insert into public.tag_groups (tag, tag_group) values ('Brand New Tag', 'Meta Features')
    on conflict (tag) do nothing;

    select tag_group into v_group from public.tag_groups where tag = 'Brand New Tag';
    if v_group <> 'Roleplay' then
        raise exception 'a re-run of the backfill overwrote a curated group';
    end if;
end
$$;

-- (3) A visitor reads groups but never writes them; a moderator files a tag but
-- cannot move one; only an admin moves it.
do $$
declare
    v_alice uuid := '11111111-1111-1111-1111-111111111111';  -- plain user
    v_dave  uuid := '44444444-4444-4444-4444-444444444444';  -- moderator
    v_frank uuid := '66666666-6666-6666-6666-666666666666';  -- admin
    v_allowed boolean;
    v_seen integer;
    v_group text;
begin
    perform set_config('test.uid', v_alice::text, false);

    select count(*) into v_seen from public.tag_groups where tag = 'Barbarus';
    if v_seen <> 1 then
        raise exception 'a visitor cannot read the tag groups the filter renders';
    end if;

    begin
        insert into public.tag_groups (tag, tag_group) values ('User Tag', 'Roleplay');
        v_allowed := true;
    exception when others then
        v_allowed := false;
    end;
    if v_allowed then
        raise exception 'a plain user was allowed to file a tag';
    end if;

    perform set_config('test.uid', v_dave::text, false);
    insert into public.tag_groups (tag, tag_group) values ('Mod Tag', 'Mob Traits');

    -- RLS makes this a no-op rather than an error: the row is simply not
    -- visible to an update, so check the row, not the exception.
    update public.tag_groups set tag_group = 'Roleplay' where tag = 'Mod Tag';
    select tag_group into v_group from public.tag_groups where tag = 'Mod Tag';
    if v_group <> 'Mob Traits' then
        raise exception 'a moderator was allowed to regroup a tag';
    end if;

    perform set_config('test.uid', v_frank::text, false);
    update public.tag_groups set tag_group = 'Roleplay' where tag = 'Mod Tag';
    select tag_group into v_group from public.tag_groups where tag = 'Mod Tag';
    if v_group <> 'Roleplay' then
        raise exception 'an admin could not regroup a tag, got %', v_group;
    end if;
end
$$;

-- (4) Regrouping bumps the catalogue revision, or every cached client keeps
-- rendering the old headers.
do $$
declare
    v_frank uuid := '66666666-6666-6666-6666-666666666666';
    v_before bigint;
    v_after  bigint;
begin
    perform set_config('test.uid', v_frank::text, false);
    select revision into v_before from public.catalog_meta;
    update public.tag_groups set tag_group = 'Meta Features' where tag = 'Mod Tag';
    select revision into v_after from public.catalog_meta;

    if v_after <= v_before then
        raise exception 'a regrouping did not invalidate the client cache';
    end if;
end
$$;

reset role;
