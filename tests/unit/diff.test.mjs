// The review queue leans on this to say what an edit actually changes, so the
// interesting cases are the ones where a naive compare would be wrong: values
// that are equal but not identical, and fields that only exist on one side.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields, summariseValue } from '../../js/utils/diff.js';

test('reports nothing for identical payloads', () => {
    const data = { name: 'Fireball', tags: ['fire', 'aoe'], power: 3 };
    assert.deepEqual(changedFields(data, { ...data, tags: ['fire', 'aoe'] }), []);
});

test('reports a changed scalar with both sides', () => {
    const changes = changedFields({ power: 3 }, { power: 5 });
    assert.deepEqual(changes, [{ key: 'power', from: '3', to: '5' }]);
});

test('treats a reordered array as a change', () => {
    const changes = changedFields({ tags: ['a', 'b'] }, { tags: ['b', 'a'] });
    assert.equal(changes.length, 1);
    assert.equal(changes[0].from, 'a, b');
    assert.equal(changes[0].to, 'b, a');
});

test('covers fields that exist on only one side', () => {
    const added = changedFields({}, { extraInfo: 'note' });
    assert.deepEqual(added, [{ key: 'extraInfo', from: '(empty)', to: 'note' }]);

    const removed = changedFields({ extraInfo: 'note' }, {});
    assert.deepEqual(removed, [{ key: 'extraInfo', from: 'note', to: '(empty)' }]);
});

test('returns nothing when either side is missing', () => {
    assert.deepEqual(changedFields(null, { power: 1 }), []);
    assert.deepEqual(changedFields({ power: 1 }, null), []);
});

test('summarises long values without dropping the difference', () => {
    const long = 'x'.repeat(400);
    const summary = summariseValue(long);
    assert.equal(summary.length, 118);
    assert.ok(summary.endsWith('…'));
});

test('empty, null and undefined all read as (empty)', () => {
    for (const value of ['', null, undefined]) {
        assert.equal(summariseValue(value), '(empty)');
    }
});

test('zero and false are values, not blanks', () => {
    assert.equal(summariseValue(0), '0');
    assert.equal(summariseValue(false), 'false');
});
