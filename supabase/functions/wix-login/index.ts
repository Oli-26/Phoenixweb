// Sign-in with the Wix site's member accounts.
//
// The Wix page (wix/) signs a short-lived token on Wix's servers for whoever is
// logged in there. This verifies it, finds or creates the matching account and
// returns a one-time login code, which the app redeems with auth.verifyOtp.
//
// The caller is signed out by definition, so the gateway's JWT check must be off;
// the signed Wix token is the credential. See wix/README.md for setup.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { importSPKI, jwtVerify, type KeyLike } from 'npm:jose@5';

const ISSUER = 'phoenix-wix';
const AUDIENCE = 'phoenix';
// The Wix side signs for 60 s; the rest is slack for clock skew between the two.
const MAX_TOKEN_AGE = '120s';

// Members whose Wix email is unverified get this instead. An address nobody has
// proved they own must never reach auth.users.email: staff roles are granted by
// email (user_grants), and other sign-in methods attach to accounts by email.
const PLACEHOLDER_DOMAIN = 'wix-member.invalid';

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
);

// Stored as one line of base64 (SPKI DER) so it survives pasting into secrets UIs.
// Null when missing or malformed, so setup mistakes say so instead of looking like
// a bad token.
const publicKey = importSPKI(
    `-----BEGIN PUBLIC KEY-----\n${Deno.env.get('WIX_SIGN_IN_PUBLIC_KEY') ?? ''}\n-----END PUBLIC KEY-----`,
    'EdDSA',
).catch((err) => {
    console.error('WIX_SIGN_IN_PUBLIC_KEY is missing or invalid:', err.message);
    return null;
});

type Claims = {
    sub: string;
    jti: string;
    exp: number;
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
};

function reply(status: number, body: Record<string, unknown>) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json' },
    });
}

async function verify(token: string, key: KeyLike): Promise<Claims | null> {
    try {
        const { payload } = await jwtVerify(token, key, {
            issuer: ISSUER,
            audience: AUDIENCE,
            algorithms: ['EdDSA'],
            maxTokenAge: MAX_TOKEN_AGE,
            requiredClaims: ['sub', 'jti', 'iat', 'exp', 'nonce'],
        });
        if (typeof payload.sub !== 'string' || typeof payload.jti !== 'string') return null;
        return payload as Claims;
    } catch {
        return null;
    }
}

// False if the token has been redeemed before.
async function spend(claims: Claims): Promise<boolean> {
    const { error } = await admin.from('wix_sign_in_tokens_used').insert({
        jti: claims.jti,
        expires_at: new Date(claims.exp * 1000).toISOString(),
    });
    if (error?.code === '23505') return false;
    if (error) throw error;
    await admin.from('wix_sign_in_tokens_used').delete().lt('expires_at', new Date().toISOString());
    return true;
}

function displayName(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
    return name || undefined;
}

async function linkedUser(memberId: string): Promise<string | null> {
    const { data, error } = await admin
        .from('wix_identities')
        .select('user_id')
        .eq('wix_member_id', memberId)
        .maybeSingle();
    if (error) throw error;
    return data?.user_id ?? null;
}

async function resolveUser(memberId: string, verifiedEmail: string | null, name?: string): Promise<string> {
    const existing = await linkedUser(memberId);
    if (existing) return existing;

    try {
        // A verified address joins the account that already has it (typically a
        // Google sign-in), the same rule Supabase applies between its own providers.
        let userId: string | null = null;
        if (verifiedEmail) {
            const { data, error } = await admin.rpc('wix_find_user_by_email', { p_email: verifiedEmail });
            if (error) throw error;
            userId = data;
        }
        if (!userId) {
            const { data, error } = await admin.auth.admin.createUser({
                email: verifiedEmail ?? `wix-${memberId}@${PLACEHOLDER_DOMAIN}`,
                email_confirm: true,
                user_metadata: name ? { full_name: name } : {},
            });
            if (error) throw error;
            userId = data.user.id;
        }
        // On user_id conflict the account was linked to an older Wix member with the
        // same verified email (a deleted and re-created Wix account): move the link.
        const { error } = await admin
            .from('wix_identities')
            .upsert({ wix_member_id: memberId, user_id: userId }, { onConflict: 'user_id' });
        if (error) throw error;
        return userId;
    } catch (err) {
        // Two first sign-ins racing: the other request created and linked the account.
        const raced = await linkedUser(memberId);
        if (raced) return raced;
        throw err;
    }
}

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });

    let token: unknown;
    try {
        ({ token } = await req.json());
    } catch {
        return reply(400, { error: 'bad_request' });
    }
    if (typeof token !== 'string' || token.length > 4096) return reply(400, { error: 'bad_request' });

    const key = await publicKey;
    if (!key) return reply(500, { error: 'not_configured' });

    const claims = await verify(token, key);
    if (!claims) return reply(401, { error: 'invalid_token' });

    try {
        if (!(await spend(claims))) return reply(401, { error: 'token_used' });

        const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
        const verifiedEmail = claims.email_verified === true && email.includes('@') ? email : null;
        const userId = await resolveUser(claims.sub, verifiedEmail, displayName(claims.name));

        const { data: found, error: userError } = await admin.auth.admin.getUserById(userId);
        if (userError || !found.user.email) throw userError ?? new Error('account has no email');

        // Generates the code without sending any email.
        const { data: link, error: linkError } = await admin.auth.admin.generateLink({
            type: 'magiclink',
            email: found.user.email,
        });
        if (linkError) throw linkError;

        return reply(200, { token_hash: link.properties.hashed_token, member_id: claims.sub });
    } catch (err) {
        console.error('wix-login failed:', err);
        return reply(500, { error: 'sign_in_failed' });
    }
});
