// Staff-only reads and writes for the admin panel.
//
// Every function here is gated twice: the panel hides what your role cannot do,
// and the database refuses it anyway (RLS, or an explicit check inside the
// security-definer functions). Treat the UI gate as a convenience only.

import { getClient } from './supabase-client.js';

// --- Users ---

export async function listUsers({ search = '', limit = 50, offset = 0 } = {}) {
    const client = await getClient();
    const { data, error } = await client.rpc('admin_list_users', {
        p_search: search || null,
        p_limit: limit,
        p_offset: offset
    });

    if (error) throw error;
    return data || [];
}

export async function setUserRole(userId, role) {
    const client = await getClient();
    const { error } = await client.rpc('admin_set_role', { p_user: userId, p_role: role });
    if (error) throw error;
}

export async function setUserTrust(userId, trust) {
    const client = await getClient();
    const { error } = await client.rpc('admin_set_trust', { p_user: userId, p_trust: trust });
    if (error) throw error;
}

// --- Grants (staff access for accounts that have not signed in yet) ---

export async function listGrants() {
    const client = await getClient();
    const { data, error } = await client
        .from('user_grants')
        .select('email, role, trust, note, created_at')
        .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
}

export async function upsertGrant({ email, role = 'user', trust = 'new', note = null }) {
    const client = await getClient();
    const { error } = await client
        .from('user_grants')
        .upsert({ email, role, trust, note }, { onConflict: 'email' });

    if (error) throw error;
}

export async function deleteGrant(email) {
    const client = await getClient();
    const { error } = await client.from('user_grants').delete().eq('email', email);
    if (error) throw error;
}

// --- Settings ---

export async function getSettings() {
    const client = await getClient();
    const { data, error } = await client.from('app_settings').select('*').maybeSingle();
    if (error) throw error;
    return data;
}

export async function saveSettings(patch) {
    const client = await getClient();
    const { data, error } = await client
        .from('app_settings')
        .update(patch)
        .eq('id', true)
        .select()
        .maybeSingle();

    if (error) throw error;
    // An owner-only policy fails closed by matching no rows rather than erroring,
    // so a null row here means the write was refused, not that it succeeded.
    if (!data) throw new Error('Settings were not saved: owner access is required.');
    return data;
}

// --- Audit log ---

// Retention runs nightly under pg_cron; this is the owner-only manual trigger.
export async function purgeExpired() {
    const client = await getClient();
    const { data, error } = await client.rpc('admin_purge_expired');
    if (error) throw error;
    return data || {};
}

export async function listAudit({ action = '', limit = 100 } = {}) {
    const client = await getClient();
    let query = client
        .from('audit_log')
        .select('id, at, actor, actor_role, action, target_table, target_id, summary, details')
        .order('at', { ascending: false })
        .limit(limit);

    if (action) query = query.like('action', `${action}%`);

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
}

// --- Metrics ---

export async function getOverview() {
    const client = await getClient();
    const { data, error } = await client.rpc('metrics_overview');
    if (error) throw error;
    return data || {};
}

export async function getDaily(days = 30) {
    const client = await getClient();
    const { data, error } = await client.rpc('metrics_daily_rows', { p_days: days });
    if (error) throw error;
    return data || [];
}

export async function getTopDesigns(limit = 10) {
    const client = await getClient();
    const { data, error } = await client.rpc('metrics_top_designs', { p_limit: limit });
    if (error) throw error;
    return data || [];
}

export async function getEventStats(days = 30) {
    const client = await getClient();
    const { data, error } = await client.rpc('metrics_events', { p_days: days });
    if (error) throw error;
    return data || [];
}

export async function listClientErrors(limit = 50) {
    const client = await getClient();
    const { data, error } = await client
        .from('client_errors')
        .select('id, at, build, route, message, stack, seen, user_agent')
        .order('at', { ascending: false })
        .limit(limit);

    if (error) throw error;
    return data || [];
}

export async function deleteClientError(id) {
    const client = await getClient();
    const { error } = await client.from('client_errors').delete().eq('id', id);
    if (error) throw error;
}
