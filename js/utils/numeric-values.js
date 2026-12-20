// Which power / complexity values a filter should offer.
//
// Derived from the data rather than hard-coded 1-5: the mob catalogue is edited
// from the admin panel, so a rating nobody has used yet should not appear, and a
// rating outside the old range must not silently become unfilterable.
// Zero means "unrated" in the sanitiser, so it is not a value you can pick.

export function numericValues(items, pick) {
    const seen = new Set();
    for (const item of items) {
        const value = Number(pick(item));
        if (Number.isFinite(value) && value > 0) seen.add(value);
    }
    return [...seen].sort((a, b) => a - b);
}
