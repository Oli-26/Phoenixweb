// The tag sheet is only usable if the ranking is right: 50+ tags means whatever
// sorts first is effectively the whole UI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tagCounts, orderTags, matchTags } from '../../js/utils/tag-stats.js';

const items = [
    { tags: ['Mammal', 'Melee', 'Forest Animal'] },
    { tags: ['Mammal', 'Ranged'] },
    { tags: ['Insect', 'Melee'] },
    { tags: [] },
    {}
];
const tagsOf = item => item.tags;

test('counts tags across the current results and tolerates items with none', () => {
    const counts = tagCounts(items, tagsOf);
    assert.equal(counts.get('Mammal'), 2);
    assert.equal(counts.get('Melee'), 2);
    assert.equal(counts.get('Insect'), 1);
    assert.equal(counts.get('Nothing'), undefined);
});

test('orders by count, then alphabetically', () => {
    const counts = tagCounts(items, tagsOf);
    const ordered = orderTags(['Insect', 'Ranged', 'Mammal', 'Melee'], counts, () => false);
    assert.deepEqual(ordered, ['Mammal', 'Melee', 'Insect', 'Ranged']);
});

test('active tags come first however rare they are', () => {
    const counts = tagCounts(items, tagsOf);
    const ordered = orderTags(['Mammal', 'Melee', 'Ranged'], counts, tag => tag === 'Ranged');
    assert.equal(ordered[0], 'Ranged');
});

test('tags no current result carries sort last but are not dropped', () => {
    const counts = tagCounts(items, tagsOf);
    const ordered = orderTags(['Dinosaur', 'Mammal'], counts, () => false);
    assert.deepEqual(ordered, ['Mammal', 'Dinosaur']);
});

test('ordering does not mutate the input', () => {
    const input = ['Ranged', 'Mammal'];
    orderTags(input, tagCounts(items, tagsOf), () => false);
    assert.deepEqual(input, ['Ranged', 'Mammal']);
});

test('search is case-insensitive and matches anywhere in the tag', () => {
    const tags = ['Forest Animal', 'Desert Animal', 'Mammal'];
    assert.deepEqual(matchTags(tags, 'animal'), ['Forest Animal', 'Desert Animal']);
    assert.deepEqual(matchTags(tags, 'DESERT'), ['Desert Animal']);
});

test('an empty or whitespace search returns everything', () => {
    const tags = ['Mammal', 'Insect'];
    assert.deepEqual(matchTags(tags, ''), tags);
    assert.deepEqual(matchTags(tags, '   '), tags);
});
