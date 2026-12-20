// Wix site code: goes in the site's Backend as phoenix-sign-in.web.js (see wix/README.md).
//
// Signs a 60-second token naming the logged-in member, which Phoenix trades for a
// session (supabase/functions/wix-login). This runs on Wix's servers, so the member
// comes from Wix's own login session and never from anything the browser sends.

import { Permissions, webMethod } from 'wix-web-module';
import { currentMember } from 'wix-members-backend';
import { getSecret } from 'wix-secrets-backend';
import crypto from 'crypto';

const ISSUER = 'phoenix-wix';
const AUDIENCE = 'phoenix';
const LIFETIME_SECONDS = 60;

function base64url(bytes) {
    return Buffer.from(bytes).toString('base64')
        .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

let signingKey = null;

async function getSigningKey() {
    if (!signingKey) {
        const der = Buffer.from(await getSecret('PHOENIX_SIGN_IN_PRIVATE_KEY'), 'base64');
        signingKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    }
    return signingKey;
}

// `nonce` comes from the Phoenix frame; it is echoed back so Phoenix only accepts
// tokens minted for that page load.
export const getPhoenixSignInToken = webMethod(Permissions.SiteMember, async (nonce) => {
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce)) {
        throw new Error('Invalid sign-in request');
    }

    const member = await currentMember.getMember({ fieldsets: ['FULL'] });
    if (!member || member.status !== 'APPROVED') {
        throw new Error('Only approved members can sign in to Phoenix');
    }

    const now = Math.floor(Date.now() / 1000);
    const claims = {
        iss: ISSUER,
        aud: AUDIENCE,
        sub: member._id,
        email: member.loginEmail || null,
        // Strictly true or false: anything but a confirmed true gets a separate
        // Phoenix account rather than one matched by email.
        email_verified: member.loginEmailVerified === true,
        name: (member.profile && member.profile.nickname) || null,
        nonce,
        iat: now,
        exp: now + LIFETIME_SECONDS,
        jti: crypto.randomBytes(16).toString('hex'),
    };

    const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }));
    const body = base64url(JSON.stringify(claims));
    const signature = crypto.sign(null, Buffer.from(`${header}.${body}`), await getSigningKey());
    return `${header}.${body}.${base64url(signature)}`;
});
