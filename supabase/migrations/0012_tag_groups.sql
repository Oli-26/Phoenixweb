-- Tag groups: the six buckets the tag filter and the edit screens organise by.
--
-- Tags themselves stay where they are — free text inside catalog.data->'tags' —
-- because that is what the client filters on. This table is only the curated
-- tag -> group override; the client classifies anything missing here itself
-- (js/utils/tag-groups.js), so a new tag is never left without a home.

create table if not exists public.tag_groups (
    tag        text primary key check (length(tag) between 1 and 60),
    tag_group  text not null check (tag_group in (
        'Roleplay', 'Location', 'Race/Species',
        'Mob Traits', 'Meta Features', 'Mechanical Features'
    )),
    updated_at timestamptz not null default now(),
    updated_by uuid references auth.users (id) on delete set null
);

alter table public.tag_groups enable row level security;

drop policy if exists tag_groups_select on public.tag_groups;
create policy tag_groups_select on public.tag_groups
    for select using (true);

-- Moderators file new tags as they appear; changing where an existing tag lives
-- reorganises the browser for everyone, so that stays with admins.
drop policy if exists tag_groups_insert on public.tag_groups;
create policy tag_groups_insert on public.tag_groups
    for insert with check (public.is_moderator());

drop policy if exists tag_groups_update on public.tag_groups;
create policy tag_groups_update on public.tag_groups
    for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists tag_groups_delete on public.tag_groups;
create policy tag_groups_delete on public.tag_groups
    for delete using (public.is_admin());

-- Clients cache the catalogue against catalog_meta.revision and now pull the
-- group map in the same snapshot, so a regrouping has to invalidate that cache.
drop trigger if exists tag_groups_bump_revision on public.tag_groups;
create trigger tag_groups_bump_revision
    after insert or update or delete on public.tag_groups
    for each statement execute function public.bump_catalog_revision();

-- ---------------------------------------------------------------- backfill

-- Mirror of guessGroup() in js/utils/tag-groups.js. Kept in SQL as well so the
-- backfill below matches what the client would have shown for the same tag.
create or replace function public.guess_tag_group(p_tag text)
returns text
language plpgsql
immutable
as $$
declare
    t text := lower(p_tag);
begin
    case p_tag
        when 'Barbarus', 'The City', 'Rifts and Rivets', 'Haunting of Blackmoor',
             'Ring of Vitannis', 'Syndicate Sabotage' then return 'Location';
        when 'Beast', 'Construct', 'Fey', 'Humanoid', 'Undead' then return 'Race/Species';
        when 'Swarm', 'Incorporeal', 'Companion', 'Vehicle' then return 'Mob Traits';
        when 'Upgradable', 'Non-Upgradable', 'Passive', 'Active' then return 'Meta Features';
        when 'Damage', 'Buff', 'Debuff', 'Healing', 'Melee', 'Ranged', 'Utility',
             'Focus Restoration', 'Setback', 'Luck', 'Fuel', 'Heat', 'Souls', 'Rune'
            then return 'Mechanical Features';
        else null;
    end case;

    if t ~ 'roleplay|role-play|social|lore|story|flavou?r|dialogue|personality|downtime|narrative' then
        return 'Roleplay';
    elsif t ~ 'undead|beast|fey|human|elf|dwarf|orc|goblin|dragon|demon|construct|spirit|giant|kin' then
        return 'Race/Species';
    elsif t ~ 'city|town|village|forest|swamp|cave|ruin|mountain|dungeon|island|tavern|realm|world' then
        return 'Location';
    elsif t ~ 'swarm|flying|boss|minion|elite|horde|pack|mount|vehicle|companion|incorporeal|armou?r' then
        return 'Mob Traits';
    elsif t ~ 'damage|heal|buff|debuff|melee|ranged|aoe|area|stun|defen|focus|cost|fuel|heat|soul|rune|luck|utility|setback|crit|poison|burn|shield|summon' then
        return 'Mechanical Features';
    elsif t ~ 'upgrad|passive|active|legacy|deprecated|homebrew|official|draft|wip' then
        return 'Meta Features';
    end if;

    -- Same fallback as the client: an unclassifiable tag is filed as meta rather
    -- than guessed into a mechanic.
    return 'Meta Features';
end;
$$;

-- Every tag currently in use, classified. on conflict do nothing so re-running
-- the migration never overwrites a curator's decision.
insert into public.tag_groups (tag, tag_group)
select tag, public.guess_tag_group(tag)
from (
    select distinct trim(value) as tag
    from public.catalog, jsonb_array_elements_text(coalesce(data -> 'tags', '[]'::jsonb)) as value
    where trim(value) <> '' and length(trim(value)) <= 60
) t
on conflict (tag) do nothing;

-- What the backfill could not place. Worth an eye after running this: anything
-- here is filed under Meta Features and may want moving.
select tag from public.tag_groups
where tag_group = 'Meta Features'
  and tag not in ('Upgradable', 'Non-Upgradable', 'Passive', 'Active')
order by tag;
