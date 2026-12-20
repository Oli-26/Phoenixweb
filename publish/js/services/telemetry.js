// Client error reporting and product events.
//
// Both are best-effort and must never affect the page: every call swallows its
// own failures, nothing is awaited on a user path, and a browser with no
// Supabase configured simply drops everything. Nothing identifying is sent — no
// email, no IP (the database never sees one), no page content.

import { getClient, isConfigured } from './supabase-client.js';
import { loadSettings } from './settings-service.js';
import { VERSION } from '../version.js';

const SESSION_KEY = 'phoenixSessionId';
const CONSENT_KEY = 'phoenixAnalyticsConsent';
// A render loop can throw thousands of times a second; past this we stop
// reporting for the session rather than hammer the database.
const MAX_ERRORS_PER_SESSION = 10;

let sessionId = null;
let errorsSent = 0;
let sessionStarted = false;
const seenErrors = new Set();
let installed = false;

function getSessionId() {
    if (sessionId) return sessionId;
    try {
        sessionId = sessionStorage.getItem(SESSION_KEY);
        if (!sessionId) {
            sessionId = crypto.randomUUID();
            sessionStorage.setItem(SESSION_KEY, sessionId);
        }
    } catch {
        // Private mode with storage disabled: a per-load id still groups a visit.
        sessionId = crypto.randomUUID();
    }
    return sessionId;
}

// Storing a session id for analytics needs consent; storing one to report a
// crash is a different matter, so error reports are never gated on it.
export function getAnalyticsConsent() {
    try {
        return localStorage.getItem(CONSENT_KEY);   // 'granted' | 'denied' | null
    } catch {
        return 'denied';
    }
}

export function setAnalyticsConsent(granted) {
    try {
        localStorage.setItem(CONSENT_KEY, granted ? 'granted' : 'denied');
    } catch {
        // Storage blocked: the decision cannot be remembered, so treat it as
        // denied on the next load rather than re-asking mid-session.
    }
    dismissConsentBar();
    if (granted) startSessionEvents();
}

function doNotTrack() {
    try {
        return navigator.doNotTrack === '1' || window.doNotTrack === '1';
    } catch {
        return false;
    }
}

function analyticsAllowed() {
    return !doNotTrack() && getAnalyticsConsent() === 'granted';
}

function route() {
    return (location.hash || '#/').slice(0, 200);
}

export async function reportError(message, stack) {
    if (!isConfigured() || !message) return;
    if (errorsSent >= MAX_ERRORS_PER_SESSION) return;

    const fingerprint = `${message}|${route()}`;
    if (seenErrors.has(fingerprint)) return;
    seenErrors.add(fingerprint);
    errorsSent += 1;

    try {
        const client = await getClient();
        await client.rpc('report_client_error', {
            p_message: String(message).slice(0, 500),
            p_stack: stack ? String(stack).slice(0, 4000) : null,
            p_route: route(),
            p_build: VERSION,
            p_session: getSessionId(),
            p_user_agent: navigator.userAgent.slice(0, 300)
        });
    } catch {
        // Telemetry failing is not worth a second error.
    }
}

export async function track(name, props = null) {
    if (!isConfigured() || !analyticsAllowed()) return;

    try {
        const client = await getClient();
        const { data } = await client.auth.getSession();
        await client.from('analytics_events').insert({
            name,
            user_id: data?.session?.user?.id ?? null,
            session_id: getSessionId(),
            build: VERSION,
            props
        });
    } catch {
        // Same: never surface an analytics failure to the page.
    }
}

function startSessionEvents() {
    if (sessionStarted) return;
    sessionStarted = true;

    track('app.open');
    track('page.view', { route: route() });
    window.addEventListener('hashchange', () => track('page.view', { route: route() }));
}

function dismissConsentBar() {
    document.getElementById('analytics-consent')?.remove();
}

function showConsentBar() {
    if (document.getElementById('analytics-consent')) return;

    const bar = document.createElement('div');
    bar.id = 'analytics-consent';
    bar.className = 'consent-bar';
    // Two versions of the same question: three lines of copy is a lot of screen
    // on a phone for a yes/no. CSS picks one.
    bar.innerHTML = `
        <span class="consent-full">Can we count anonymous page views to see which parts of
            the app get used? No adverts, no third parties, and crash reports are unaffected
            either way. <a href="#/privacy" class="consent-link">Privacy notice</a></span>
        <span class="consent-brief">Count anonymous page views?
            <a href="#/privacy" class="consent-link">What we collect</a></span>
        <span class="consent-actions">
            <button class="consent-btn consent-accept">Yes, that's fine</button>
            <button class="consent-btn consent-decline">No thanks</button>
        </span>`;
    bar.querySelector('.consent-accept').addEventListener('click', () => setAnalyticsConsent(true));
    bar.querySelector('.consent-decline').addEventListener('click', () => setAnalyticsConsent(false));
    document.body.appendChild(bar);
}

export async function initTelemetry() {
    if (installed || !isConfigured()) return;
    installed = true;

    // Errors first and unconditionally: a crash during the consent check still
    // has to be reportable.
    window.addEventListener('error', (event) => {
        reportError(event.message || 'Unknown error', event.error?.stack);
    });

    window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        reportError(reason?.message || String(reason || 'Unhandled rejection'), reason?.stack);
    });

    const settings = await loadSettings();
    if (!settings.analytics_enabled || doNotTrack()) return;

    if (getAnalyticsConsent() === 'granted') {
        startSessionEvents();
    } else if (getAnalyticsConsent() === null) {
        showConsentBar();
    }
}
