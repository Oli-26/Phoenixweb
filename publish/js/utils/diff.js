// Field-level diff between two design payloads, for the review queue.
//
// Values are compared structurally (tags are arrays, stats are numbers or
// strings depending on where they came from) and summarised for display, so a
// moderator sees the one line that moved instead of two whole cards.

export function summariseValue(value) {
    if (value === undefined || value === null || value === '') return '(empty)';
    const text = Array.isArray(value) ? value.join(', ') : String(value);
    return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

export function changedFields(before, after) {
    if (!before || !after) return [];

    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return keys
        .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        .map(key => ({
            key,
            from: summariseValue(before[key]),
            to: summariseValue(after[key])
        }));
}
