// loadCatalog/listCatalog/getCatalogItem need a supabase client the module
// does not accept for injection, so they are skipped here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    getCatalogAbilities,
    getCatalogMobs,
    getCatalogSource
} from '../../js/services/catalog-service.js';

test('getCatalogAbilities returns an array', () => {
    assert.ok(Array.isArray(getCatalogAbilities()));
});

test('getCatalogMobs returns an array, [] for unknown worlds', () => {
    assert.ok(Array.isArray(getCatalogMobs('barbarus')));
    assert.deepEqual(getCatalogMobs('no-such-world'), []);
});

test('getCatalogSource is a known source string', () => {
    assert.ok(['remote', 'cache', 'bundled', 'none'].includes(getCatalogSource()));
});

test('getters are stable across calls before any load', () => {
    assert.equal(getCatalogAbilities(), getCatalogAbilities());
    assert.equal(getCatalogSource(), getCatalogSource());
    assert.deepEqual(getCatalogMobs('barbarus'), getCatalogMobs('barbarus'));
});
