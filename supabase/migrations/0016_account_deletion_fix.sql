-- Let staff and trusted authors delete their accounts. Apply after 0015.
--
-- Three columns referenced auth.users with no ON DELETE action, and
-- delete_my_account() never cleared them, so the final delete failed for anyone
-- who had reviewed a design, auto-approved their own (trusted authors and
-- admins), or last saved the settings:
--
--   designs.moderated_by, design_versions.reviewed_by, app_settings.updated_by

alter table public.designs drop constraint if exists designs_moderated_by_fkey;
alter table public.designs
    add constraint designs_moderated_by_fkey foreign key (moderated_by)
    references auth.users on delete set null;

alter table public.design_versions drop constraint if exists design_versions_reviewed_by_fkey;
alter table public.design_versions
    add constraint design_versions_reviewed_by_fkey foreign key (reviewed_by)
    references auth.users on delete set null;

alter table public.app_settings drop constraint if exists app_settings_updated_by_fkey;
alter table public.app_settings
    add constraint app_settings_updated_by_fkey foreign key (updated_by)
    references auth.users on delete set null;

-- Clearing updated_by is not a settings change: do not stamp the departing
-- user straight back on, and do not audit it.
create or replace function public.touch_app_settings()
returns trigger
language plpgsql
as $$
begin
    if new.updated_by is null and old.updated_by is not null
       and (to_jsonb(new) - 'updated_by') = (to_jsonb(old) - 'updated_by') then
        return new;
    end if;

    new.updated_at := now();
    new.updated_by := auth.uid();
    return new;
end;
$$;

create or replace function public.audit_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.updated_by is null
       and (to_jsonb(new) - 'updated_by') = (to_jsonb(old) - 'updated_by') then
        return null;
    end if;

    perform public.log_audit('settings.update', 'app_settings', 'app', null,
        jsonb_build_object('before', to_jsonb(old) - 'updated_at', 'after', to_jsonb(new) - 'updated_at'));
    return null;
end;
$$;

-- As in 0011, plus the three columns above.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_owners integer;
begin
    if v_uid is null then
        raise exception 'Sign in to delete your account.';
    end if;

    if (select role from public.profiles where id = v_uid) = 'owner' then
        select count(*) into v_owners from public.profiles where role = 'owner';
        if v_owners <= 1 then
            raise exception 'You are the only owner; appoint another owner before deleting your account.';
        end if;
    end if;

    perform set_config('phoenix.system_write', 'on', true);
    perform set_config('phoenix.applying_grant', 'on', true);

    update public.designs         set owner  = null where owner  = v_uid;
    update public.design_versions set author = null where author = v_uid;

    update public.designs         set moderated_by = null where moderated_by = v_uid;
    update public.design_versions set reviewed_by  = null where reviewed_by  = v_uid;
    update public.app_settings    set updated_by   = null where updated_by   = v_uid;

    delete from public.user_cards     where owner    = v_uid;
    delete from public.user_library   where owner    = v_uid;
    delete from public.design_votes   where voter    = v_uid;
    delete from public.design_reports where reporter = v_uid;

    update public.analytics_events set user_id = null where user_id = v_uid;
    update public.client_errors    set user_id = null where user_id = v_uid;

    perform public.log_audit('account.deleted', 'profiles', v_uid::text, null, null);

    delete from public.profiles where id = v_uid;
    delete from auth.users where id = v_uid;
end;
$$;
