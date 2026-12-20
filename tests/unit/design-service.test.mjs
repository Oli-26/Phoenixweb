// NOTE: design-service.js cannot take an injected supabase client — it imports
// getClient() from supabase-client.js and calls it directly inside every
// network function. The client is a module-level singleton that is only ever
// built from the real (configured) credentials, so no fake client can be
// substituted without editing the module.
//
// What IS reachable without a client: the pure state logic around the UPDATE
// paths — getPublishState()/isPublishingAvailable() gating, and the
// unpublish() early-return when no publish state exists for the design.
// The actual upsert/update payloads (owner, visibility, moderation fields)
// are only observable through the real client, so they are not covered here.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    isPublishingAvailable,
    isAdmin,
    getPublishState,
    loadMyDesigns,
    unpublish
} from '../../js/services/design-service.js';

// The repo ships a real anon key, so isConfigured() is true; with no signed-in
// user (auth-service module state starts null) publishing must be unavailable.
test('isPublishingAvailable is false when signed out', () => {
    assert.equal(isPublishingAvailable(), false);
});

test('loadMyDesigns returns an empty map without touching the network when signed out', async () => {
    const result = await loadMyDesigns();
    assert.ok(result instanceof Map);
    assert.equal(result.size, 0);
    assert.equal(isAdmin(), false);
});

test('getPublishState returns null for unknown designs', () => {
    assert.equal(getPublishState('ability', 'nope'), null);
    assert.equal(getPublishState('mob', 'nope'), null);
});

test('unpublish is a no-op (no client call, no throw) when the design was never published', async () => {
    // No publish state exists, so unpublish must bail before awaiting getClient().
    const result = await unpublish('ability', 'never-published');
    assert.equal(result, undefined);
    assert.equal(getPublishState('ability', 'never-published'), null);
});
