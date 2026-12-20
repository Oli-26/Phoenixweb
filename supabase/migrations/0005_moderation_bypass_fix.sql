-- Close a moderation bypass in enforce_design_moderation().
--
-- The re-queue check in 0003 only fired when the NEW row was public:
--
--     if content_changed and new.visibility = 'public' and trust <> 'trusted'
--
-- so an untrusted author whose design had been approved could swap the content
-- for anything in two steps, and it stayed approved and publicly visible:
--
--   1. update ... set data = <anything>, visibility = 'private'   -- not public,
--      so the re-queue branch is skipped and the approval is preserved
--   2. update ... set visibility = 'public'                       -- no content
--      change, so the approval is preserved again
--
-- Dropping the visibility condition re-queues any content change by a
-- non-trusted author, whatever the row's visibility is at the time. Publishing
-- without editing still keeps its existing decision, and trusted authors are
-- unaffected.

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
begin
    if system_write then
        return new;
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
