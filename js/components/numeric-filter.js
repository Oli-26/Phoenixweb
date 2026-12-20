// The 1-5 style filter row used for power and complexity.
//
// `selected` is the caller's own array, mutated in place, so pages keep
// filtering off their own state (same contract as the tag filter).

// `name` scopes the instance. Two pages each have a "power" filter and both
// delegate from the same persistent #app element, so without a distinct id a
// click on one would drive both.
export function createNumericFilter({ name, label, type, values, selected, onChange }) {
    const id = `${name}-${type}-filters`;
    let bound = false;

    function allValues() {
        return typeof values === 'function' ? values() : values;
    }

    function stateClass(value) {
        if (!selected.includes(value)) return '';
        return type === 'power' ? 'power-active' : type === 'complexity' ? 'complexity-active' : 'active';
    }

    function toggle(value) {
        const index = selected.indexOf(value);
        if (index !== -1) selected.splice(index, 1);
        else selected.push(value);
        onChange();
        refresh();
    }

    function clear() {
        selected.length = 0;
    }

    // Nothing to offer means no control: an empty row of buttons reads as broken.
    function renderGroup() {
        const list = allValues();
        if (list.length === 0) return '';

        return `
        <div class="filter-group">
            <div class="filter-label">${label}</div>
            <div class="numeric-filters" id="${id}">
                ${list.map(value =>
                    `<button class="${stateClass(value)}" data-numeric-value="${value}">${value}</button>`).join('')}
            </div>
        </div>`;
    }

    function refresh() {
        const container = document.getElementById(id);
        if (!container) return;

        container.querySelectorAll('button[data-numeric-value]').forEach(button => {
            button.className = stateClass(Number(button.dataset.numericValue));
        });
    }

    function init(root = document) {
        if (bound) return;
        bound = true;

        root.addEventListener('click', (e) => {
            const button = e.target.closest(`#${id} button[data-numeric-value]`);
            if (button) toggle(Number(button.dataset.numericValue));
        });
    }

    return { renderGroup, init, refresh, toggle, clear };
}
