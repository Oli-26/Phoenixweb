// Counting and ordering for the tag filter sheet.
//
// Alphabetical order is useless past ~20 tags: what a reader wants first is the
// tags that actually cut the current result set down, and the ones already in
// play. Kept separate from the component so the ranking is testable.

export function tagCounts(items, tagsOf) {
    const counts = new Map();
    for (const item of items) {
        for (const tag of tagsOf(item) || []) {
            counts.set(tag, (counts.get(tag) || 0) + 1);
        }
    }
    return counts;
}

// Active tags first so they stay reachable, then by how many of the current
// results carry them, then alphabetically so the order is stable between renders.
export function orderTags(tags, counts, isActive) {
    return tags.slice().sort((a, b) => {
        const activeA = isActive(a) ? 0 : 1;
        const activeB = isActive(b) ? 0 : 1;
        if (activeA !== activeB) return activeA - activeB;

        const countA = counts.get(a) || 0;
        const countB = counts.get(b) || 0;
        if (countA !== countB) return countB - countA;
        return a.localeCompare(b);
    });
}

export function matchTags(tags, term) {
    const needle = term.trim().toLowerCase();
    if (!needle) return tags;
    return tags.filter(tag => tag.toLowerCase().includes(needle));
}
