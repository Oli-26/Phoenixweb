// Admin tab for moving tags between groups.
//
// Grouping drives the filter sheet and the edit screens, and every tag has a
// group whether or not anyone chose one — the classifier picks for the ones
// nobody has filed. This panel is where that guess gets corrected, so it shows
// which tags are curated and which are still running on the guess.

import { escapeHtml } from '../utils/sanitize.js';
import { TAG_GROUPS, guessGroup, groupOf } from '../utils/tag-groups.js';
import {
    loadCatalog, getCatalogAbilities, getCatalogMobs,
    getTagGroupOverrides, setTagGroup, clearTagGroup, setTagGroups
} from '../services/catalog-service.js';
import { getAllWorldKeys } from '../services/mob-service.js';

let searchTerm = '';
let tags = [];   // { tag, group, curated, count }

export function renderTagGroupsPanel() {
    return `
    <div id="tag-groups-panel">
        <p class="review-subtitle">Which group each tag appears under in the filter and the edit screens. Unfiled tags are placed automatically until someone decides otherwise.</p>
        <div class="catalogue-bulk-actions">
            <button class="modal-action-btn" id="tag-groups-file-all">File every unfiled tag</button>
            <span id="tag-groups-status" role="status"></span>
        </div>
        <div class="search-section">
            <input type="text" class="search-input" id="tag-groups-search"
                placeholder="Search tags..." value="${escapeHtml(searchTerm)}" />
        </div>
        <div id="tag-groups-body"><p class="review-empty">Loading…</p></div>
    </div>`;
}

export function initTagGroupsPanel() {
    document.getElementById('tag-groups-search')?.addEventListener('input', (e) => {
        searchTerm = e.target.value;
        renderRows();
    });

    document.getElementById('tag-groups-file-all')?.addEventListener('click', fileAll);

    // Delegated: the rows are replaced on every change.
    document.getElementById('tag-groups-body')?.addEventListener('change', (e) => {
        const select = e.target.closest('[data-tag-group-select]');
        if (select) move(select.dataset.tagGroupSelect, select.value);
    });

    document.getElementById('tag-groups-body')?.addEventListener('click', (e) => {
        const button = e.target.closest('[data-tag-group-auto]');
        if (button) unfile(button.dataset.tagGroupAuto);
    });

    load();
}

async function load() {
    const body = document.getElementById('tag-groups-body');
    if (!body) return;

    try {
        await loadCatalog();
    } catch (err) {
        body.innerHTML = `<p class="review-empty">Could not load the catalogue: ${escapeHtml(err.message)}</p>`;
        return;
    }

    tags = collect();
    renderRows();
}

// Every tag in use, plus any that were filed before the item using them was
// deleted — those still want to be visible, or they cannot be tidied away.
function collect() {
    const overrides = getTagGroupOverrides();
    const counts = new Map();

    const countItem = (item) => {
        for (const tag of item.data.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
    };
    getCatalogAbilities().forEach(countItem);
    getAllWorldKeys().forEach(world => getCatalogMobs(world).forEach(countItem));

    const all = new Set([...counts.keys(), ...Object.keys(overrides)]);
    return [...all].map(tag => ({
        tag,
        group: groupOf(tag, overrides),
        curated: TAG_GROUPS.includes(overrides[tag]),
        count: counts.get(tag) || 0,
    }));
}

function renderRows() {
    const body = document.getElementById('tag-groups-body');
    if (!body) return;

    const needle = searchTerm.trim().toLowerCase();
    const visible = needle ? tags.filter(row => row.tag.toLowerCase().includes(needle)) : tags;

    if (visible.length === 0) {
        body.innerHTML = '<p class="review-empty">No tags match that.</p>';
        return;
    }

    // Grouped the way the filter sheet groups them, so this panel reads as a
    // preview of what the change will look like out there.
    body.innerHTML = TAG_GROUPS.map(group => {
        const rows = visible
            .filter(row => row.group === group)
            .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
        if (rows.length === 0) return '';

        return `
        <h3 class="tag-groups-heading">${escapeHtml(group)} <span class="tag-group-count">${rows.length}</span></h3>
        <table class="admin-table">
            <thead>
                <tr><th>Tag</th><th>Used by</th><th>Group</th><th></th></tr>
            </thead>
            <tbody>
                ${rows.map(row => renderRow(row)).join('')}
            </tbody>
        </table>`;
    }).join('');
}

function renderRow(row) {
    const auto = guessGroup(row.tag);
    return `
    <tr>
        <td>
            <span class="admin-user-name">${escapeHtml(row.tag)}</span>
            ${row.curated ? '' : `<span class="admin-user-email">automatic: would be ${escapeHtml(auto)}</span>`}
        </td>
        <td>${row.count}</td>
        <td>
            <select data-tag-group-select="${escapeHtml(row.tag)}">
                ${TAG_GROUPS.map(group => `
                    <option value="${escapeHtml(group)}" ${group === row.group ? 'selected' : ''}>${escapeHtml(group)}</option>`).join('')}
            </select>
        </td>
        <td>
            ${row.curated && row.group !== auto
                ? `<button class="modal-action-btn" data-tag-group-auto="${escapeHtml(row.tag)}">Reset to automatic</button>`
                : ''}
        </td>
    </tr>`;
}

function status(message, isError = false) {
    const node = document.getElementById('tag-groups-status');
    if (!node) return;
    node.textContent = message;
    node.className = isError ? 'tag-groups-status is-error' : 'tag-groups-status';
}

async function move(tag, group) {
    status(`Moving “${tag}” to ${group}…`);
    try {
        await setTagGroup(tag, group);
        const row = tags.find(entry => entry.tag === tag);
        if (row) { row.group = group; row.curated = true; }
        renderRows();
        status(`“${tag}” is now under ${group}.`);
    } catch (err) {
        // The select is showing a change that did not happen; put it back.
        renderRows();
        status(`Could not move “${tag}”: ${err.message}`, true);
    }
}

async function unfile(tag) {
    status(`Resetting “${tag}”…`);
    try {
        await clearTagGroup(tag);
        const row = tags.find(entry => entry.tag === tag);
        if (row) { row.group = guessGroup(tag); row.curated = false; }
        renderRows();
        status(`“${tag}” is automatic again.`);
    } catch (err) {
        renderRows();
        status(`Could not reset “${tag}”: ${err.message}`, true);
    }
}

// Freezes the classifier's current answer for every unfiled tag, so a later
// change to the rules cannot quietly reshuffle tags anyone has looked at.
async function fileAll() {
    const unfiled = tags.filter(row => !row.curated);
    if (unfiled.length === 0) {
        status('Every tag is already filed.');
        return;
    }

    status(`Filing ${unfiled.length} tag${unfiled.length === 1 ? '' : 's'}…`);
    try {
        await setTagGroups(unfiled.map(row => [row.tag, row.group]));
        unfiled.forEach(row => { row.curated = true; });
        renderRows();
        status(`Filed ${unfiled.length} tag${unfiled.length === 1 ? '' : 's'}.`);
    } catch (err) {
        status(`Could not file them: ${err.message}`, true);
    }
}
