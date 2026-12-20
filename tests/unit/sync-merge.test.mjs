// These branches decide whether a card survives a sync, so each one is pinned
// here: a wrong answer means silently losing someone's work.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashOf, cardKey, planSync, planSnapshotSync } from '../../js/utils/sync-merge.js';

const card = (name, power = 1) => ({ id: 'a1', data: { abilityName: name, power } });
const KEY = cardKey('ability', 'a1');

function plan({ local, remote, synced }) {
    return planSync(
        new Map(local ? [[KEY, local]] : []),
        new Map(remote ? [[KEY, remote]] : []),
        new Map(synced ? [[KEY, synced]] : [])
    );
}

test('a card that has never been synced is pushed', () => {
    const result = plan({ local: card('Fireball') });
    assert.equal(result.push.length, 1);
    assert.deepEqual(result.save, []);
});

test('a card that only exists on the account is written locally', () => {
    const result = plan({ remote: { data: card('Fireball'), deleted: false } });
    assert.equal(result.save.length, 1);
    assert.deepEqual(result.push, []);
});

test('deleting locally tombstones the account copy', () => {
    const mine = card('Fireball');
    const result = plan({ remote: { data: mine, deleted: false }, synced: hashOf(mine) });
    assert.deepEqual(result.tombstone, [{ key: KEY }]);
    assert.deepEqual(result.save, []);
});

test('a delete on another device removes an untouched local card', () => {
    const mine = card('Fireball');
    const result = plan({ local: mine, remote: { data: mine, deleted: true }, synced: hashOf(mine) });
    assert.deepEqual(result.removeLocal, [KEY]);
});

test('a delete elsewhere does not erase an edit made here', () => {
    const original = card('Fireball');
    const edited = card('Fireball', 4);
    const result = plan({ local: edited, remote: { data: original, deleted: true }, synced: hashOf(original) });
    assert.equal(result.push.length, 1);
    assert.deepEqual(result.removeLocal, []);
});

test('identical copies produce no work', () => {
    const mine = card('Fireball');
    const result = plan({ local: mine, remote: { data: mine, deleted: false }, synced: hashOf(mine) });
    assert.deepEqual(result, { save: [], removeLocal: [], push: [], tombstone: [] });
});

test('an edit made on another device is pulled in', () => {
    const original = card('Fireball');
    const theirs = card('Fireball', 5);
    const result = plan({ local: original, remote: { data: theirs, deleted: false }, synced: hashOf(original) });
    assert.equal(result.save.length, 1);
    assert.deepEqual(result.push, []);
});

test('the device you are sitting at wins a genuine conflict', () => {
    const original = card('Fireball');
    const mine = card('Fireball', 3);
    const theirs = card('Fireball', 9);
    const result = plan({ local: mine, remote: { data: theirs, deleted: false }, synced: hashOf(original) });
    assert.equal(result.push.length, 1);
    assert.deepEqual(result.save, []);
});

test('a first sync with cards on both sides keeps both', () => {
    const result = planSync(
        new Map([[cardKey('ability', 'a1'), card('Mine')]]),
        new Map([[cardKey('mob', 'm1'), { data: { id: 'm1', data: { name: 'Theirs' } }, deleted: false }]]),
        new Map()
    );
    assert.equal(result.push.length, 1);
    assert.equal(result.save.length, 1);
    assert.deepEqual(result.removeLocal, []);
});

test('hashing ignores object identity but not content', () => {
    assert.equal(hashOf({ a: 1, b: 2 }), hashOf({ a: 1, b: 2 }));
    assert.notEqual(hashOf({ a: 1 }), hashOf({ a: 2 }));
});

test('snapshot: pushes when the account has none, pulls a remote-only change', () => {
    const local = { abilityFavorites: ['a1'] };
    assert.equal(planSnapshotSync(local, null, null), 'push');
    assert.equal(planSnapshotSync(local, local, hashOf(local)), 'none');
    assert.equal(planSnapshotSync(local, { abilityFavorites: ['a1', 'a2'] }, hashOf(local)), 'pull');
});

test('snapshot: a local change wins over a remote one', () => {
    const before = { abilityFavorites: [] };
    const local = { abilityFavorites: ['a1'] };
    const remote = { abilityFavorites: ['a9'] };
    assert.equal(planSnapshotSync(local, remote, hashOf(before)), 'push');
});
