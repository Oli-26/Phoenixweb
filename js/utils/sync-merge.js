// Merge rules for syncing the local library against the account copy.
//
// Kept pure and separate from the network code because this is where the data
// loss would happen: every branch below decides whether a card survives.
//
// The model is deliberately simple. Each card carries a hash recorded at the
// last successful sync; comparing the current hash against it says whether this
// device changed the card since. Two devices editing the same card between syncs
// is the only conflict, and there the device you are sitting at wins — the
// alternative is silently replacing what someone just typed with something older.

// FNV-1a: short, dependency-free, and only ever compared for equality.
export function hashOf(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16);
}

export function cardKey(kind, localId) {
    return `${kind}:${localId}`;
}

// `local`  : Map key -> card object currently in this browser
// `remote` : Map key -> { data, deleted, updatedAt }
// `synced` : Map key -> hash recorded at the last sync (absent = never synced)
//
// Returns the actions to apply: what to write locally, what to delete locally,
// what to push, and what to tombstone.
export function planSync(local, remote, synced) {
    const plan = { save: [], removeLocal: [], push: [], tombstone: [] };
    const keys = new Set([...local.keys(), ...remote.keys(), ...synced.keys()]);

    for (const key of keys) {
        const mine = local.get(key) || null;
        const theirs = remote.get(key) || null;
        const lastHash = synced.get(key) || null;
        const changedHere = mine ? hashOf(mine) !== lastHash : lastHash !== null;

        if (!theirs) {
            // Never uploaded, or uploaded and then deleted server-side long ago.
            if (mine) plan.push.push({ key, card: mine });
            continue;
        }

        if (theirs.deleted) {
            if (!mine) continue;
            // Deleted elsewhere, edited here: the edit is the newer intent, so
            // the card comes back rather than vanishing under someone's hands.
            if (changedHere) plan.push.push({ key, card: mine });
            else plan.removeLocal.push(key);
            continue;
        }

        if (!mine) {
            // Deleted here (we synced it once), or new on another device.
            if (lastHash) plan.tombstone.push({ key });
            else plan.save.push({ key, card: theirs.data });
            continue;
        }

        const sameContent = hashOf(mine) === hashOf(theirs.data);
        if (sameContent) continue;

        if (changedHere) plan.push.push({ key, card: mine });
        else plan.save.push({ key, card: theirs.data });
    }

    return plan;
}

// The organisation snapshot (favourites, folders, saved ids) is one value, so it
// gets the same rule without the per-card bookkeeping.
export function planSnapshotSync(localSnapshot, remote, lastHash) {
    const localHash = hashOf(localSnapshot);
    const changedHere = localHash !== lastHash;

    if (!remote) return changedHere || !lastHash ? 'push' : 'none';
    if (hashOf(remote) === localHash) return 'none';
    return changedHere ? 'push' : 'pull';
}
