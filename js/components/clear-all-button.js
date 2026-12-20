// The "Clear All" button that appears in the filter bar once something is
// filtered. Shared because both browsers have the same bar, and because the
// show/hide needed fixing in both: hiding it once left it hidden even after
// filters came back.

const MARKUP = `
<button class="clear-all-filters" id="clear-all-filters">
    <svg class="clear-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M6 18L18 6M6 6l12 12" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    Clear All
</button>`;

export function syncClearAllButton(active, onClear) {
    const container = document.querySelector('.filters-container');
    if (!container) return;

    let button = document.getElementById('clear-all-filters');

    if (!active) {
        if (button) button.style.display = 'none';
        return;
    }

    if (!button) {
        container.insertAdjacentHTML('beforeend', MARKUP);
        button = document.getElementById('clear-all-filters');
        button.addEventListener('click', onClear);
    }
    button.style.display = '';
}
