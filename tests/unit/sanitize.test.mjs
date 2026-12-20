import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    escapeHtml,
    safeId,
    sanitizeAbility,
    sanitizeMob,
    sanitizeFolder,
    sanitizeFolderMap
} from '../../js/utils/sanitize.js';

test('escapeHtml escapes all five HTML-significant characters', () => {
    assert.equal(escapeHtml('<a href="x" onmouseover=\'y\'>&'), '&lt;a href=&quot;x&quot; onmouseover=&#39;y&#39;&gt;&amp;');
});

test('escapeHtml handles null/undefined and non-strings', () => {
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
    assert.equal(escapeHtml(42), '42');
    assert.equal(escapeHtml(true), 'true');
});

test('escapeHtml leaves ordinary text untouched', () => {
    assert.equal(escapeHtml('hello world'), 'hello world');
});

test('safeId strips unsafe characters and trims', () => {
    assert.equal(safeId('  mob-123.A_b:c.d  '), 'mob-123.A_b:c.d');
    assert.equal(safeId('a<b>"c'), 'abc');
    assert.equal(safeId('x<script>'), 'xscript');
});

test('safeId rejects non-strings, empty and all-unsafe input', () => {
    assert.equal(safeId(123), null);
    assert.equal(safeId(null), null);
    assert.equal(safeId(undefined), null);
    assert.equal(safeId(''), null);
    assert.equal(safeId('   '), null);
    assert.equal(safeId('!!!'), null);
});

test('safeId truncates to 128 characters', () => {
    const id = safeId('a'.repeat(200));
    assert.equal(id.length, 128);
});

test('sanitizeAbility returns null for non-object or missing/invalid id', () => {
    assert.equal(sanitizeAbility(null), null);
    assert.equal(sanitizeAbility('x'), null);
    assert.equal(sanitizeAbility(42), null);
    assert.equal(sanitizeAbility({}), null);
    assert.equal(sanitizeAbility({ id: 123 }), null);
    assert.equal(sanitizeAbility({ id: '   ' }), null);
});

test('sanitizeAbility whitelists fields and drops extras', () => {
    const out = sanitizeAbility({
        id: 'fireball',
        evil: true,
        data: {
            abilityName: 'Fireball',
            abilityDescription: 'A big fireball.',
            power: 5,
            complexity: 3,
            tags: ['fire', 'ranged', ''],
            extraInfo: 'More info',
            level1Cost: '1 focus',
            level1Description: 'Small fireball.',
            injected: '<script>alert(1)</script>'
        }
    });
    assert.equal(out.id, 'fireball');
    assert.deepEqual(Object.keys(out), ['id', 'data']);
    assert.equal(out.data.abilityName, 'Fireball');
    assert.equal(out.data.power, 5);
    assert.equal(out.data.complexity, 3);
    assert.deepEqual(out.data.tags, ['fire', 'ranged']);
    assert.equal(out.data.level1Cost, '1 focus');
    assert.equal(out.data.level1Description, 'Small fireball.');
    assert.equal(out.data.injected, undefined);
});

test('sanitizeAbility clamps ints, applies fallbacks and strips control chars', () => {
    const out = sanitizeAbility({
        id: 'x',
        data: {
            power: 500,
            complexity: -5,
            tags: 'not-an-array',
            abilityName: 'a\x00b\x07c\nd\te'
        }
    });
    assert.equal(out.data.power, 99);
    assert.equal(out.data.complexity, 0);
    assert.deepEqual(out.data.tags, []);
    assert.equal(out.data.abilityName, 'abc\nd\te');
    // Missing ints fall back to 1.
    assert.equal(out.data.level1Cost, '');
});

test('sanitizeAbility truncates long text and limits tag count', () => {
    const out = sanitizeAbility({
        id: 'x',
        data: {
            abilityName: 'n'.repeat(300),
            abilityDescription: 'd'.repeat(6000),
            tags: Array.from({ length: 60 }, (_, i) => `t${i}`)
        }
    });
    assert.equal(out.data.abilityName.length, 200);
    assert.equal(out.data.abilityDescription.length, 5000);
    assert.equal(out.data.tags.length, 50);
});

test('sanitizeMob returns null for bad input and whitelists fields', () => {
    assert.equal(sanitizeMob(null), null);
    assert.equal(sanitizeMob('nope'), null);
    assert.equal(sanitizeMob({ id: '!!' }), null);

    const out = sanitizeMob({
        id: 'goblin',
        world: 'Ossuary',
        evil: true,
        data: {
            name: 'Goblin',
            subtitle: 'Quick',
            description: 'A goblin.',
            health: '10',
            focus: '2',
            power: 4,
            complexity: 2,
            tags: ['melee'],
            stats: { str: '3', end: '2', dex: '4', int: '1', wil: '1', per: '3', cha: '0', def: '1', bogus: 'x' },
            weapons: [{ name: 'Dagger', damage: '1d4' }, 'junk', null],
            abilities: [{ name: 'Bite', cost: '1', description: 'Bites.' }],
            loot: ['coin', ''],
            specialties: [{ name: 'Stealth', value: '+1', stat: 'dex' }],
            extraInfo: 'Notes',
            injected: '<img src=x onerror=alert(1)>'
        }
    });
    assert.equal(out.id, 'goblin');
    assert.equal(out.world, 'Ossuary');
    assert.equal(out.data.name, 'Goblin');
    assert.equal(out.data.power, 4);
    assert.deepEqual(out.data.stats, { str: '3', end: '2', dex: '4', int: '1', wil: '1', per: '3', cha: '0', def: '1' });
    assert.deepEqual(out.data.weapons, [{ name: 'Dagger', damage: '1d4' }]);
    assert.deepEqual(out.data.abilities, [{ name: 'Bite', cost: '1', description: 'Bites.' }]);
    assert.deepEqual(out.data.loot, ['coin']);
    assert.deepEqual(out.data.specialties, [{ name: 'Stealth', value: '+1', stat: 'dex' }]);
    assert.equal(out.data.injected, undefined);
});

test('sanitizeMob clamps ints and filters non-object list entries', () => {
    const out = sanitizeMob({
        id: 'm',
        data: {
            power: 999,
            complexity: -1,
            weapons: ['a', 5, { name: 'Sword' }],
            abilities: [null, { name: 'A', cost: '1' }],
            specialties: [42, { name: 'S', value: '1', stat: 'str' }]
        }
    });
    assert.equal(out.data.power, 99);
    assert.equal(out.data.complexity, 0);
    assert.deepEqual(out.data.weapons, [{ name: 'Sword', damage: '' }]);
    assert.deepEqual(out.data.abilities, [{ name: 'A', cost: '1', description: '' }]);
    assert.deepEqual(out.data.specialties, [{ name: 'S', value: '1', stat: 'str' }]);
});

test('sanitizeFolder validates id, name and tint', () => {
    assert.equal(sanitizeFolder(null), null);
    assert.equal(sanitizeFolder({ id: 'a' }), null);
    assert.equal(sanitizeFolder({ id: 'a', name: '   ' }), null);
    assert.equal(sanitizeFolder({ id: '!!', name: 'F' }), null);

    const ok = sanitizeFolder({ id: 'f-1', name: '  My Folder  ', tint: 'rose' });
    assert.deepEqual(ok, { id: 'f-1', name: 'My Folder', tint: 'rose' });

    // Unknown tint falls back to slate.
    assert.equal(sanitizeFolder({ id: 'f-2', name: 'F', tint: 'javascript:alert(1)' }).tint, 'slate');
    assert.equal(sanitizeFolder({ id: 'f-3', name: 'F' }).tint, 'slate');
});

test('sanitizeFolderMap keeps only safe keys/values and allows null values', () => {
    const out = sanitizeFolderMap({
        'item-1': 'folder-1',
        'bad<key>': 'folder-2',
        'item-2': null,
        'item-3': '!!!',
        'item-4': 42
    });
    // Unsafe chars in keys are stripped (safeId), not rejected; null values are kept,
    // and non-string/unsafe values fall back to null rather than being dropped.
    assert.deepEqual(out, { 'item-1': 'folder-1', 'badkey': 'folder-2', 'item-2': null, 'item-3': null, 'item-4': null });
});

test('sanitizeFolderMap returns {} for non-object input', () => {
    assert.deepEqual(sanitizeFolderMap(null), {});
    assert.deepEqual(sanitizeFolderMap('x'), {});
    assert.deepEqual(sanitizeFolderMap(7), {});
});
