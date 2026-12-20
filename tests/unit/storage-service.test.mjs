// Fake localStorage must exist before the module is imported.
const store = new Map();
globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); }
};

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const svc = await import('../../js/services/storage-service.js');

beforeEach(() => {
    store.clear();
});

test('addAbility / getSavedAbilityIds / isAbilitySaved / removeAbility', () => {
    assert.deepEqual(svc.getSavedAbilityIds(), []);
    svc.addAbility('fireball');
    svc.addAbility('fireball'); // duplicate ignored
    svc.addAbility('heal');
    assert.deepEqual(svc.getSavedAbilityIds(), ['fireball', 'heal']);
    assert.equal(svc.isAbilitySaved('fireball'), true);
    assert.equal(svc.isAbilitySaved('ice'), false);
    svc.removeAbility('fireball');
    assert.deepEqual(svc.getSavedAbilityIds(), ['heal']);
    assert.equal(svc.isAbilitySaved('fireball'), false);
});

test('clearAllAbilities wipes saved abilities', () => {
    svc.addAbility('fireball');
    svc.toggleAbilityFavorite('fireball');
    svc.clearAllAbilities();
    assert.deepEqual(svc.getSavedAbilityIds(), []);
    assert.deepEqual(svc.getFavoriteAbilityIds(), []);
});

test('mob equivalents: addMob / isMobSaved / removeMob / clearAllMobs', () => {
    assert.deepEqual(svc.getSavedMobEntries(), []);
    svc.addMob('wolf', 'overworld');
    svc.addMob('wolf', 'overworld'); // duplicate ignored
    svc.addMob('slime', 'nether');
    assert.equal(svc.isMobSaved('wolf'), true);
    assert.equal(svc.isMobSaved('slime'), true);
    assert.equal(svc.isMobSaved('bee'), false);
    svc.removeMob('wolf');
    assert.equal(svc.isMobSaved('wolf'), false);
    assert.deepEqual(svc.getSavedMobEntries(), [{ id: 'slime', world: 'nether' }]);
    svc.clearAllMobs();
    assert.deepEqual(svc.getSavedMobEntries(), []);
});

test('toggleAbilityFavorite flips both ways', () => {
    assert.equal(svc.isAbilityFavorited('fireball'), false);
    svc.toggleAbilityFavorite('fireball');
    assert.equal(svc.isAbilityFavorited('fireball'), true);
    svc.toggleAbilityFavorite('fireball');
    assert.equal(svc.isAbilityFavorited('fireball'), false);
});

test('toggleMobFavorite flips both ways', () => {
    assert.equal(svc.isMobFavorited('wolf'), false);
    svc.toggleMobFavorite('wolf');
    assert.equal(svc.isMobFavorited('wolf'), true);
    svc.toggleMobFavorite('wolf');
    assert.equal(svc.isMobFavorited('wolf'), false);
});

test('exportLibrary -> importLibrary round trip', () => {
    svc.addAbility('fireball');
    svc.addAbility('heal');
    svc.addMob('wolf', 'overworld');
    svc.toggleAbilityFavorite('fireball');
    svc.toggleMobFavorite('wolf');

    const exported = svc.exportLibrary();
    const parsed = JSON.parse(exported);
    assert.deepEqual(parsed.abilities, ['fireball', 'heal']);
    assert.deepEqual(parsed.mobs, [{ id: 'wolf', world: 'overworld' }]);
    assert.deepEqual(parsed.abilityFavorites, ['fireball']);
    assert.deepEqual(parsed.mobFavorites, ['wolf']);

    store.clear(); // simulate a fresh profile
    assert.deepEqual(svc.getSavedAbilityIds(), []);
    assert.deepEqual(svc.getSavedMobEntries(), []);

    svc.importLibrary(exported);
    assert.deepEqual(svc.getSavedAbilityIds(), ['fireball', 'heal']);
    assert.deepEqual(svc.getSavedMobEntries(), [{ id: 'wolf', world: 'overworld' }]);
    assert.equal(svc.isAbilityFavorited('fireball'), true);
    assert.equal(svc.isMobFavorited('wolf'), true);
});
