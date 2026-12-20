// Sign-in through the Wix site's member accounts, when Phoenix is embedded there.
//
// The page code (wix/page-code.js) answers our hello with a token signed on Wix's
// servers for whoever is logged in to the Wix site; supabase/functions/wix-login
// verifies it and returns a one-time login code. Nothing in a message is trusted
// until that function accepts it. The origin and nonce checks here only stop
// another page pushing its own token into this session.

import { getClient, isConfigured } from './supabase-client.js';
import { getUser, signOut } from './auth-service.js';
import { WIX_SITE_ORIGINS } from '../config.js';

// { member, user, optedOut } for the last Wix sign-in in this browser. Tells a Wix
// session (which follows Wix logouts and account switches) from a Google one
// (which Wix leaves alone), and remembers a deleted account so the next page load
// does not sign straight back in.
const STATE_KEY = 'phoenix.wixSignIn';

const HELLO_RETRY_MS = [2000, 5000, 10000];

let nonce = null;
let bridgeReady = false;
let busy = false;
const listeners = new Set();

function readState() {
    try {
        return JSON.parse(localStorage.getItem(STATE_KEY)) || null;
    } catch {
        return null;
    }
}

function writeState(state) {
    try {
        if (state) localStorage.setItem(STATE_KEY, JSON.stringify(state));
        else localStorage.removeItem(STATE_KEY);
    } catch { /* storage blocked: sign-in still works, it just cannot remember */ }
}

function randomNonce() {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    return btoa(String.fromCharCode(...bytes))
        .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// Unverified on purpose: only to check the nonce and see who the token is for.
function readClaims(token) {
    try {
        const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(atob(body));
    } catch {
        return null;
    }
}

// One message per allowed origin: postMessage drops any whose origin does not
// match the parent's, so the nonce only ever reaches the Wix site.
function toParent(message) {
    for (const origin of WIX_SITE_ORIGINS) window.parent.postMessage(message, origin);
}

// Before the page code answers, the parent's origin settles it where the
// browser exposes it (not Firefox).
export function isEmbeddedInWix() {
    if (bridgeReady) return true;
    if (window.parent === window) return false;
    const parentOrigin = location.ancestorOrigins?.[0];
    return Boolean(parentOrigin) && WIX_SITE_ORIGINS.includes(parentOrigin);
}

// True when the current session came from the Wix login, so Wix's own log out
// ends it too.
export function isWixSession() {
    const user = getUser();
    return Boolean(user) && readState()?.user === user.id;
}

// Fires when the page code first answers and when a Wix sign-in completes,
// the two moments isEmbeddedInWix() and isWixSession() can change.
export function onWixChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

// Deleting the account must not be undone by the next page load signing the
// member straight back in. Logging out of Wix and back in starts afresh.
export function optOutOfWixSignIn() {
    const state = readState();
    if (state && isWixSession()) writeState({ ...state, optedOut: true });
}

async function adoptMember(token) {
    const claims = readClaims(token);
    if (!claims || claims.nonce !== nonce || typeof claims.sub !== 'string') return;

    const user = getUser();
    const state = readState();
    const wixSession = Boolean(user) && state?.user === user.id;
    if (user && !wixSession) return;
    if (wixSession && state.member === claims.sub) return;
    if (!user && state?.member === claims.sub && state.optedOut) return;
    if (busy) return;

    busy = true;
    try {
        const client = await getClient();
        const { data, error } = await client.functions.invoke('wix-login', { body: { token } });
        if (error) throw error;
        const { data: session, error: otpError } = await client.auth.verifyOtp({
            token_hash: data.token_hash,
            type: 'magiclink'
        });
        if (otpError) throw otpError;
        writeState({ member: data.member_id, user: session.user.id, optedOut: false });
        listeners.forEach(fn => fn());
    } catch (err) {
        console.warn('Wix sign-in failed:', err.message);
    } finally {
        busy = false;
    }
}

async function followWixLogout() {
    const user = getUser();
    const state = readState();
    writeState(null);
    if (user && state?.user === user.id) await signOut();
}

async function onMessage(event) {
    if (event.source !== window.parent || !WIX_SITE_ORIGINS.includes(event.origin)) return;
    const data = event.data;
    if (!data || data.type !== 'phoenix-wix-auth') return;

    if (!bridgeReady) {
        bridgeReady = true;
        listeners.forEach(fn => fn());
    }
    if (data.loggedIn && typeof data.token === 'string') await adoptMember(data.token);
    else if (!data.loggedIn) await followWixLogout();
}

// Call once auth has restored any saved session, so an existing sign-in is seen.
export function initWixSignIn() {
    if (window.parent === window || !isConfigured()) return;

    // Otherwise a missing origin fails silently.
    const parentOrigin = location.ancestorOrigins?.[0];
    if (parentOrigin && !WIX_SITE_ORIGINS.includes(parentOrigin)) {
        console.info(`Wix sign-in off: ${parentOrigin} is not in WIX_SITE_ORIGINS (js/config.js).`);
    }
    if (WIX_SITE_ORIGINS.length === 0) return;

    nonce = randomNonce();
    window.addEventListener('message', onMessage);

    // The page code may not be listening yet when we load; a hello sent too early
    // is simply lost.
    const hello = () => { if (!bridgeReady) toParent({ type: 'phoenix-wix-hello', nonce }); };
    hello();
    HELLO_RETRY_MS.forEach(ms => setTimeout(hello, ms));
}
