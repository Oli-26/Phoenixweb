-- Sign-in with the Wix site's member accounts (supabase/functions/wix-login).
--
-- Only that function touches these, with the service role. RLS is on with no
-- policies, so the anon and authenticated keys can neither read nor write them.

-- Which account a Wix member signs in to. Keyed on the Wix member id rather than
-- the email: a member can change their Wix email, and an unverified one proves
-- nothing about who owns it.
create table if not exists public.wix_identities (
    wix_member_id text primary key check (length(wix_member_id) between 1 and 100),
    user_id       uuid not null unique references auth.users (id) on delete cascade,
    created_at    timestamptz not null default now()
);

alter table public.wix_identities enable row level security;

-- Sign-in tokens already redeemed, so a token seen in transit cannot be replayed.
-- Rows are only needed until the token would have expired anyway.
create table if not exists public.wix_sign_in_tokens_used (
    jti        text primary key check (length(jti) between 16 and 100),
    expires_at timestamptz not null
);

alter table public.wix_sign_in_tokens_used enable row level security;

-- The admin API has no lookup by email, and listing every user to find one
-- does not scale. security definer: it reads auth.users, so it must never be
-- callable over the API by anyone but the service role.
create or replace function public.wix_find_user_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
    select id from auth.users where lower(email) = lower(p_email) limit 1;
$$;

revoke all on function public.wix_find_user_by_email(text) from public, anon, authenticated;
grant execute on function public.wix_find_user_by_email(text) to service_role;
