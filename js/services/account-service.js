// A person's own data: a copy of it, and a way out.
//
// Both calls are database functions scoped to auth.uid(), so there is no way to
// ask for someone else's — the id is never a parameter.

import { getClient } from './supabase-client.js';

export async function exportMyData() {
    const client = await getClient();
    const { data, error } = await client.rpc('export_my_data');
    if (error) throw error;
    return data;
}

// Erasure, not a cascade delete: published designs stay up with no owner, so
// other people's votes and copies survive. Everything personal goes.
export async function deleteMyAccount() {
    const client = await getClient();
    const { error } = await client.rpc('delete_my_account');
    if (error) throw error;
}
