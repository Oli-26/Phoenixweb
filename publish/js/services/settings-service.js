// Runtime settings an owner can change from the admin panel.
//
// Readable by everyone (the row carries no secrets), cached for the session, and
// never fatal: if the read fails the app falls back to the same defaults the
// database uses, so a settings outage cannot take the site down.

import { getClient, isConfigured } from './supabase-client.js';

const DEFAULTS = {
    publishing_enabled: true,
    signups_enabled: true,
    report_hide_threshold: 3,
    daily_publish_limit: 10,
    community_page_size: 200,
    notice: null,
    analytics_enabled: true,
    analytics_retention_days: 180,
    errors_retention_days: 90,
    audit_retention_days: 730,
    privacy_contact: null,
    privacy_controller: null
};

let cached = null;
let loadPromise = null;

export function getSettingsSync() {
    return cached || DEFAULTS;
}

export function loadSettings() {
    if (!loadPromise) loadPromise = doLoad();
    return loadPromise;
}

async function doLoad() {
    if (!isConfigured()) return DEFAULTS;

    try {
        const client = await getClient();
        const { data, error } = await client
            .from('app_settings')
            .select(`publishing_enabled, signups_enabled, report_hide_threshold,
                     daily_publish_limit, community_page_size, notice, analytics_enabled,
                     analytics_retention_days, errors_retention_days, audit_retention_days,
                     privacy_contact, privacy_controller`)
            .maybeSingle();

        if (error || !data) return DEFAULTS;
        cached = { ...DEFAULTS, ...data };
        return cached;
    } catch {
        return DEFAULTS;
    }
}

export function invalidateSettings() {
    cached = null;
    loadPromise = null;
}
