-- Moderators can hide and unhide designs.
--
-- 0007 let moderators update designs, but enforce_design_moderation() still
-- treated them as ordinary users and silently restored `hidden`, so the Hide
-- button reported success and changed nothing.
--
-- On someone else's design a moderator may now change `hidden` and nothing
-- else; anything else in the same update is discarded. Approving and rejecting
-- still go through review_design_version().
--
-- The rest of the function is unchanged from 0005, apart from the account
-- removal branch that 0016 relies on.

create or replace function public.enforce_design_moderation()
returns trigger
language plpgsql
as $$
declare
    admin      boolean := public.is_admin();
    trust      text    := public.current_trust();
    recent     integer;
    content_changed boolean;
    system_write boolean := current_setting('phoenix.system_write', true) = 'on';
    kept       public.designs;
begin
    if system_write then
        return new;
    end if;

    -- A foreign key clearing owner / moderated_by when an account is removed
    -- outside the app (no signed-in user). Without this the value is restored
    -- below and left pointing at a user that no longer exists. Signed-out API
    -- callers cannot reach here: designs_update matches no row for them.
    if tg_op = 'UPDATE' and auth.uid() is null
       and (new.owner is null or new.owner is not distinct from old.owner)
       and (new.moderated_by is null or new.moderated_by is not distinct from old.moderated_by)
       and (to_jsonb(new) - 'owner' - 'moderated_by') = (to_jsonb(old) - 'owner' - 'moderated_by')
    then
        return new;
    end if;

    if tg_op = 'UPDATE' and not admin and public.is_moderator() then
        if old.owner is distinct from auth.uid() then
            kept := old;
            kept.hidden := new.hidden;
            return kept;
        elsif new.hidden is distinct from old.hidden
              and (to_jsonb(new) - 'hidden') = (to_jsonb(old) - 'hidden') then
            return new;
        end if;
    end if;

    if not admin then
        if trust = 'blocked' then
            raise exception 'This account cannot publish designs.';
        end if;

        if tg_op = 'INSERT' then
            select count(*) into recent
            from public.designs
            where owner = auth.uid() and created_at > now() - interval '1 day';

            if recent >= 10 then
                raise exception 'Publish limit reached (10 per day). Try again tomorrow.';
            end if;

            new.moderation_status := case
                when new.visibility = 'public' and trust = 'trusted' then 'approved'
                else 'pending'
            end;
            new.moderation_reason := null;
            new.moderated_by      := null;
            new.moderated_at      := null;
            new.hidden            := false;
        else
            content_changed := new.data is distinct from old.data
                            or new.name is distinct from old.name;

            if content_changed and trust <> 'trusted' then
                new.moderation_status := 'pending';
                new.moderation_reason := null;
                new.moderated_by      := null;
                new.moderated_at      := null;
            else
                new.moderation_status := old.moderation_status;
                new.moderation_reason := old.moderation_reason;
                new.moderated_by      := old.moderated_by;
                new.moderated_at      := old.moderated_at;
            end if;

            new.hidden := old.hidden;
            new.owner  := old.owner;
        end if;

        -- Counts are maintained by the vote/report triggers only.
        new.vote_count   := coalesce(old.vote_count, 0);
        new.report_count := coalesce(old.report_count, 0);
    elsif tg_op = 'UPDATE' and new.moderation_status is distinct from old.moderation_status then
        new.moderated_by := auth.uid();
        new.moderated_at := now();
    end if;

    return new;
end;
$$;
