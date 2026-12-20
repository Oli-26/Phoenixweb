-- Only an owner may change the standing of an admin or owner.
--
-- Closes two routes that let an admin act on accounts at or above their level:
--
--   * user_grants: a grant with role 'user' or 'moderator' for an admin's or
--     owner's email passed the policy (it only looked at the role being
--     written), and apply_user_grant() then overwrote that profile.
--   * trust: admin_set_trust(), or a direct profiles update, could block them.

-- True when the account behind an email is an admin or owner. security definer
-- because the caller cannot read auth.users; answers only for admins, so it
-- cannot be used to find out who the staff are.
create or replace function public.email_holds_admin(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select public.is_admin() and exists (
        select 1
          from auth.users u
          join public.profiles p on p.id = u.id
         where lower(u.email) = lower(p_email)
           and public.role_rank(p.role) >= 2
    );
$$;

drop policy if exists user_grants_write on public.user_grants;
create policy user_grants_write on public.user_grants
    for all using (
        public.is_admin() and (public.is_owner() or (
            public.role_rank(user_grants.role) <= 1
            and not public.email_holds_admin(user_grants.email::text)))
    ) with check (
        public.is_admin() and (public.is_owner() or (
            public.role_rank(user_grants.role) <= 1
            and not public.email_holds_admin(user_grants.email::text)))
    );

-- As in 0007, plus: trust on an admin or owner profile is owner-only.
create or replace function public.protect_profile_columns()
returns trigger
language plpgsql
as $$
declare
    v_role  text := public.current_role_name();
    v_rank  integer := public.role_rank(v_role);
    v_bypass boolean := current_setting('phoenix.applying_grant', true) = 'on';
begin
    if v_bypass then
        return new;
    end if;

    if new.role is distinct from old.role then
        -- Owners assign anything; admins may only appoint or remove moderators.
        if v_role <> 'owner' and not (
            v_rank >= 2
            and public.role_rank(new.role) <= 1
            and public.role_rank(old.role) <= 1
        ) then
            new.role := old.role;
        end if;
    end if;

    if new.trust is distinct from old.trust
       and (v_rank < 2 or (v_role <> 'owner' and public.role_rank(old.role) >= 2)) then
        new.trust := old.trust;
    end if;

    if new.is_admin is distinct from old.is_admin and v_role <> 'owner' then
        new.is_admin := old.is_admin;
    end if;

    return new;
end;
$$;

-- admin_set_trust() bypasses the trigger above, so it checks for itself.
create or replace function public.admin_set_trust(p_user uuid, p_trust text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_admin() then
        raise exception 'Admins only.';
    end if;
    if p_trust not in ('new', 'trusted', 'blocked') then
        raise exception 'Unknown trust level: %', p_trust;
    end if;
    if not public.is_owner() and exists (
        select 1 from public.profiles
         where id = p_user and public.role_rank(role) >= 2
    ) then
        raise exception 'Only an owner can change the trust of an admin or owner.';
    end if;

    perform set_config('phoenix.applying_grant', 'on', true);
    update public.profiles set trust = p_trust where id = p_user;
end;
$$;
