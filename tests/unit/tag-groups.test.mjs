// Grouping decides what the filter and the edit screens look like, and the rules
// are duplicated in SQL (0012_tag_groups.sql) — so the classification is worth
// pinning down rather than eyeballing in the browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TAG_GROUPS, FALLBACK_GROUP, guessGroup, groupOf, groupTags } from '../../js/utils/tag-groups.js';

test('the vocabulary in use is classified by hand, not by keyword luck', () => {
    assert.equal(guessGroup('Barbarus'), 'Location');
    assert.equal(guessGroup('Undead'), 'Race/Species');
    assert.equal(guessGroup('Swarm'), 'Mob Traits');
    assert.equal(guessGroup('Non-Upgradable'), 'Meta Features');
    assert.equal(guessGroup('Focus Restoration'), 'Mechanical Features');
});

test('a new tag falls to its keyword rule', () => {
    assert.equal(guessGroup('Goblinoid'), 'Race/Species');
    assert.equal(guessGroup('Sunken Ruins'), 'Location');
    assert.equal(guessGroup('Social Encounter'), 'Roleplay');
    assert.equal(guessGroup('Poison Damage'), 'Mechanical Features');
});

test('an unrecognisable tag is filed as meta rather than guessed into a mechanic', () => {
    assert.equal(guessGroup('Zzzz'), FALLBACK_GROUP);
});

test('a curated override wins, an invalid one does not', () => {
    assert.equal(groupOf('Undead', { Undead: 'Roleplay' }), 'Roleplay');
    assert.equal(groupOf('Undead', { Undead: 'Nonsense' }), 'Race/Species');
    assert.equal(groupOf('Undead', {}), 'Race/Species');
});

test('grouping keeps the canonical order and every tag', () => {
    const tags = ['Damage', 'Barbarus', 'Undead', 'Zzzz'];
    const grouped = groupTags(tags, {});

    assert.deepEqual(grouped.map(entry => entry.group), TAG_GROUPS);
    assert.deepEqual(grouped.flatMap(entry => entry.tags).sort(), [...tags].sort());
    assert.deepEqual(grouped.find(entry => entry.group === 'Location').tags, ['Barbarus']);
});
