// The filter rows are built from whatever ratings the catalogue actually uses,
// so this is what decides which buttons exist.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numericValues } from '../../js/utils/numeric-values.js';

const items = [
    { data: { power: 3, complexity: 1 } },
    { data: { power: 1, complexity: 4 } },
    { data: { power: 3, complexity: 1 } },
    { data: { power: 7, complexity: 2 } }
];
const power = item => item.data.power;

test('returns each used value once, in order', () => {
    assert.deepEqual(numericValues(items, power), [1, 3, 7]);
});

test('unrated entries do not become a filter button', () => {
    const mixed = [{ data: { power: 0 } }, { data: {} }, { data: { power: 2 } }];
    assert.deepEqual(numericValues(mixed, item => item.data.power), [2]);
});

test('values arriving as strings or floats still line up', () => {
    const raw = [{ p: '3' }, { p: 3.0 }, { p: '1' }];
    assert.deepEqual(numericValues(raw, item => item.p), [1, 3]);
});

test('junk is dropped rather than rendered as a button', () => {
    const raw = [{ p: 'high' }, { p: null }, { p: NaN }, { p: 2 }];
    assert.deepEqual(numericValues(raw, item => item.p), [2]);
});

test('an empty catalogue yields no filter at all', () => {
    assert.deepEqual(numericValues([], power), []);
});
