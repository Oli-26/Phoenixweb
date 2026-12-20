// Keeps the local library and the account copy in step.
//
// Local storage stays the thing the UI reads — the app is fully usable signed
// out, and nothing here is allowed to block a render. This runs after sign-in,
// after every library change (debounced), and when the tab is hidden.
//
// The merge rules live in utils/sync-merge.js; this file is the plumbing.

import { getClient, isConfigured } from './supabase-client.js';
import { getUser } from './auth-service.js';
import {
    getCustomAbilities, saveCustomAbility, deleteCustomAbility,
    getCustomMobs, saveCustomMob, deleteCustomMob,
    getSavedAbilityIds, getSavedMobEntries,
    getFavoriteAbilityIds, getFavoriteMobIds,
    getAbilityFolders, getMobFolders,
    getAbilityFolderMap, getMobFolderMap,
    replaceLibrarySnapshot, onLibraryChange
} from './storage-service.js';
import { hashOf, cardKey, planSync, planSnapshotSync } from '../utils/sync-merge.js';
import { sanitizeAbility, sanitizeMob } from '../utils/sanitize.js';

const STATE_KEY = 'phoenixSyncState';
const DEBOUNCE_MS = 2000;

let timer = null;
let running = false;
let queued = false;
let listening = false;

function readState() {
    try {
        return JSON.parse(localStorage.getItem(STATE_KEY)) || { cards: {}, snapshot: null };
    } catch {
        return { cards: {}, snapshot: null };
    }
}

function writeState(state) {
    try {
        localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch {
        // Without the state file the next sync treats everything as unsynced,
        // which is slower but still correct.
    }
}

// Both sides have to be compared in the same shape. Local cards are stored
// sanitised, so a raw remote row (missing keys, absent `world`) never hashes
// equal to its own local copy — without this the merge would rewrite the card
// locally on every pass and never converge.
function canonical(kind, card) {
    return kind === 'ability' ? sanitizeAbility(card) : sanitizeMob(card);
}

function localCards() {
    const map = new Map();
    for (const ability of getCustomAbilities()) {
        map.set(cardKey('ability', ability.id), { kind: 'ability', ...ability });
    }
    for (const mob of getCustomMobs()) {
        map.set(cardKey('mob', mob.id), { kind: 'mob', ...mob });
    }
    return map;
}

function localSnapshot() {
    return {
        savedAbilities: getSavedAbilityIds(),
        savedMobs: getSavedMobEntries(),
        abilityFavorites: getFavoriteAbilityIds(),
        mobFavorites: getFavoriteMobIds(),
        abilityFolders: getAbilityFolders(),
        mobFolders: getMobFolders(),
        abilityFolderMap: getAbilityFolderMap(),
        mobFolderMap: getMobFolderMap()
    };
}

function nameOf(card) {
    return (card.kind === 'ability' ? card.data?.abilityName : card.data?.name) || 'Untitled';
}

function toRow(key, card, owner) {
    return {
        owner,
        kind: card.kind,
        local_id: card.id,
        world: card.world || null,
        name: String(nameOf(card)).slice(0, 200),
        data: card.data,
        deleted_at: null
    };
}

export function scheduleSync() {
    clearTimeout(timer);
    timer = setTimeout(() => { syncNow().catch(() => {}); }, DEBOUNCE_MS);
}

export async function syncNow() {
    if (!isConfigured() || !getUser()) return;

    // One at a time: a second pass while the first is mid-flight would compare
    // against state the first has not written yet.
    if (running) {
        queued = true;
        return;
    }
    running = true;

    try {
        await runSync();
    } finally {
        running = false;
        if (queued) {
            queued = false;
            scheduleSync();
        }
    }
}

async function runSync() {
    const client = await getClient();
    const owner = getUser().id;
    const state = readState();

    const { data: rows, error } = await client
        .from('user_cards')
        .select('kind, local_id, world, data, deleted_at')
        .eq('owner', owner);

    if (error) throw error;

    const remote = new Map();
    for (const row of rows || []) {
        const card = canonical(row.kind, { id: row.local_id, world: row.world, data: row.data });
        if (!card) continue;
        remote.set(cardKey(row.kind, row.local_id), {
            data: card,
            deleted: !!row.deleted_at
        });
    }

    const mine = localCards();
    const synced = new Map(Object.entries(state.cards || {}));
    const plan = planSync(
        new Map([...mine].map(([key, card]) => [key, canonical(card.kind, card)]).filter(([, card]) => card)),
        remote,
        synced
    );

    // Remote wins: write it locally through the normal sanitising save.
    for (const { key, card } of plan.save) {
        const [kind] = key.split(':');
        if (kind === 'ability') saveCustomAbility(card);
        else saveCustomMob(card);
    }

    for (const key of plan.removeLocal) {
        const [kind, ...rest] = key.split(':');
        const id = rest.join(':');
        if (kind === 'ability') deleteCustomAbility(id);
        else deleteCustomMob(id);
    }

    // Local wins: upsert, or tombstone if it is gone here.
    const upserts = plan.push
        .map(({ key, card }) => {
            const [kind] = key.split(':');
            return toRow(key, { ...card, kind }, owner);
        });

    if (upserts.length > 0) {
        const { error: pushError } = await client
            .from('user_cards')
            .upsert(upserts, { onConflict: 'owner,kind,local_id' });
        if (pushError) throw pushError;
    }

    for (const { key } of plan.tombstone) {
        const [kind, ...rest] = key.split(':');
        const { error: tombError } = await client
            .from('user_cards')
            .update({ deleted_at: new Date().toISOString() })
            .eq('owner', owner)
            .eq('kind', kind)
            .eq('local_id', rest.join(':'));
        if (tombError) throw tombError;
    }

    await syncSnapshot(client, owner, state);

    // Anything the sync changed locally has to reach whatever is on screen.
    if (plan.save.length > 0 || plan.removeLocal.length > 0) {
        window.dispatchEvent(new CustomEvent('phoenix-library-synced'));
    }

    // Record what the two sides now agree on.
    const after = localCards();
    const cards = {};
    for (const [key, card] of after) {
        const clean = canonical(card.kind, card);
        if (clean) cards[key] = hashOf(clean);
    }
    for (const { key } of plan.tombstone) {
        delete cards[key];
    }
    state.cards = cards;
    writeState(state);
}

async function syncSnapshot(client, owner, state) {
    const { data, error } = await client
        .from('user_library')
        .select('data')
        .eq('owner', owner)
        .maybeSingle();

    if (error) throw error;

    const snapshot = localSnapshot();
    const action = planSnapshotSync(snapshot, data?.data || null, state.snapshot);

    if (action === 'push') {
        const { error: pushError } = await client
            .from('user_library')
            .upsert({ owner, data: snapshot }, { onConflict: 'owner' });
        if (pushError) throw pushError;
        state.snapshot = hashOf(snapshot);
    } else if (action === 'pull') {
        replaceLibrarySnapshot(data.data);
        state.snapshot = hashOf(data.data);
    } else {
        state.snapshot = hashOf(snapshot);
    }
}

// Signing out leaves the local copy alone but forgets the sync bookkeeping, so
// the next account starts from a clean comparison rather than inheriting one.
export function resetSyncState() {
    try {
        localStorage.removeItem(STATE_KEY);
    } catch {
        // Nothing to do.
    }
}

export function initLibrarySync() {
    if (listening || !isConfigured()) return;
    listening = true;

    onLibraryChange(() => scheduleSync());

    // A tab closing mid-debounce would otherwise drop the last edit.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') syncNow().catch(() => {});
    });
}
