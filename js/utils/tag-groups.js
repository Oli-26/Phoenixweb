// Tags are free text stored on each item, so the vocabulary grows without
// anyone declaring it. Grouping therefore works in two layers: this classifier
// gives every tag a group immediately, and public.tag_groups overrides it where
// a curator disagrees (see tag-group-service.js).

export const TAG_GROUPS = [
    'Roleplay',
    'Location',
    'Race/Species',
    'Mob Traits',
    'Meta Features',
    'Mechanical Features',
];

// Unknown tags land here rather than in a mechanical group: claiming a tag is a
// combat mechanic when it is really a place name reads as a bug, an over-full
// "Meta Features" reads as work to do.
export const FALLBACK_GROUP = 'Meta Features';

// The vocabulary as it stands. Worlds and adventures count as Location: that is
// how they are used — "which book is this from".
const KNOWN = {
    'Barbarus': 'Location',
    'The City': 'Location',
    'Rifts and Rivets': 'Location',
    'Haunting of Blackmoor': 'Location',
    'Ring of Vitannis': 'Location',
    'Syndicate Sabotage': 'Location',

    'Beast': 'Race/Species',
    'Construct': 'Race/Species',
    'Fey': 'Race/Species',
    'Humanoid': 'Race/Species',
    'Undead': 'Race/Species',

    'Swarm': 'Mob Traits',
    'Incorporeal': 'Mob Traits',
    'Companion': 'Mob Traits',
    'Vehicle': 'Mob Traits',

    'Upgradable': 'Meta Features',
    'Non-Upgradable': 'Meta Features',
    'Passive': 'Meta Features',
    'Active': 'Meta Features',

    'Damage': 'Mechanical Features',
    'Buff': 'Mechanical Features',
    'Debuff': 'Mechanical Features',
    'Healing': 'Mechanical Features',
    'Melee': 'Mechanical Features',
    'Ranged': 'Mechanical Features',
    'Utility': 'Mechanical Features',
    'Focus Restoration': 'Mechanical Features',
    'Setback': 'Mechanical Features',
    'Luck': 'Mechanical Features',
    'Fuel': 'Mechanical Features',
    'Heat': 'Mechanical Features',
    'Souls': 'Mechanical Features',
    'Rune': 'Mechanical Features',
};

// Substring rules for tags added after the list above was written. Order
// matters: the first group whose words appear wins.
const RULES = [
    ['Roleplay', ['roleplay', 'role-play', 'social', 'lore', 'story', 'flavour', 'flavor', 'dialogue', 'personality', 'downtime', 'narrative']],
    ['Race/Species', ['undead', 'beast', 'fey', 'human', 'elf', 'dwarf', 'orc', 'goblin', 'dragon', 'demon', 'construct', 'spirit', 'giant', 'kin']],
    ['Location', ['city', 'town', 'village', 'forest', 'swamp', 'cave', 'ruin', 'mountain', 'dungeon', 'island', 'tavern', 'realm', 'world']],
    ['Mob Traits', ['swarm', 'flying', 'boss', 'minion', 'elite', 'horde', 'pack', 'mount', 'vehicle', 'companion', 'incorporeal', 'armour', 'armor']],
    ['Mechanical Features', ['damage', 'heal', 'buff', 'debuff', 'melee', 'ranged', 'aoe', 'area', 'stun', 'defen', 'focus', 'cost', 'fuel', 'heat', 'soul', 'rune', 'luck', 'utility', 'setback', 'crit', 'poison', 'burn', 'shield', 'summon']],
    ['Meta Features', ['upgrad', 'passive', 'active', 'legacy', 'deprecated', 'homebrew', 'official', 'draft', 'wip']],
];

export function guessGroup(tag) {
    if (KNOWN[tag]) return KNOWN[tag];

    const needle = String(tag).toLowerCase();
    for (const [group, words] of RULES) {
        if (words.some(word => needle.includes(word))) return group;
    }
    return FALLBACK_GROUP;
}

// `overrides` is the curated tag -> group map; anything missing is classified.
export function groupOf(tag, overrides) {
    const override = overrides && overrides[tag];
    return TAG_GROUPS.includes(override) ? override : guessGroup(tag);
}

// Every group in the canonical order, each with its tags. Empty groups come back
// too — a caller filtering by world will want to drop them, one building an
// editor wants the header anyway.
export function groupTags(tags, overrides) {
    const byGroup = new Map(TAG_GROUPS.map(group => [group, []]));
    for (const tag of tags) {
        byGroup.get(groupOf(tag, overrides)).push(tag);
    }
    return TAG_GROUPS.map(group => ({ group, tags: byGroup.get(group) }));
}
