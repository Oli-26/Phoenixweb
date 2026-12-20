// Grouped tag picker for the edit screens.
//
// Replaces a comma-separated text box, where the only way to know the existing
// vocabulary was to remember it — and a typo silently minted a near-duplicate
// tag ("Undead " next to "Undead"). Tags are picked from their group, and a
// genuinely new one has to be filed into a group as it is created.

import { escapeHtml } from '../utils/sanitize.js';
import { TAG_GROUPS, groupOf, groupTags } from '../utils/tag-groups.js';
import { getTagGroupOverrides, setTagGroup } from '../services/catalog-service.js';

// escapeHtml() goes through textContent, which leaves quotes alone; tags reach
// these attributes as data, so they need the quote escaped too.
function escapeAttr(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// id -> { selected: string[], groups: {tag: group}, open: Set }
const editors = new Map();

export function renderTagEditor(id) {
    return `<div class="tag-editor" id="${escapeAttr(id)}" data-tag-editor="${escapeAttr(id)}"></div>`;
}

// `vocabulary` defaults to every tag the catalogue knows about, which after the
// backfill is exactly the tag_groups table plus whatever this item already has.
export function mountTagEditor(id, tags = [], vocabulary = null) {
    const overrides = getTagGroupOverrides();
    const known = vocabulary || Object.keys(overrides);
    const state = {
        selected: [...new Set(tags.map(tag => tag.trim()).filter(Boolean))],
        groups: { ...overrides },
        vocabulary: [...new Set([...known, ...tags])].filter(Boolean),
        // Only groups holding one of this item's tags start open: an editor that
        // opens with six expanded groups is the tag wall this replaced.
        open: new Set(),
    };
    editors.set(id, state);

    for (const tag of state.selected) state.open.add(groupOf(tag, state.groups));

    const node = document.getElementById(id);
    if (!node) return;
    node.innerHTML = renderBody(state);
    bind(id, node);
}

export function readTagEditor(id) {
    const state = editors.get(id);
    return state ? [...state.selected] : [];
}

function renderBody(state) {
    const groups = groupTags(state.vocabulary, state.groups);

    return `
    <label class="tag-editor-label">Tags</label>
    <div class="tag-editor-selected">
        ${state.selected.length === 0
            ? '<span class="tag-editor-none">No tags yet</span>'
            : state.selected.map(tag => `
                <span class="filter-chip tag-chip">${escapeHtml(tag)}
                    <button type="button" class="chip-remove" data-tag-editor-remove="${escapeAttr(tag)}">&times;</button>
                </span>`).join('')}
    </div>
    <div class="tag-editor-groups">
        ${groups.map(({ group, tags }) => renderGroup(state, group, tags)).join('')}
    </div>
    <div class="tag-editor-add">
        <input type="text" class="tag-editor-new" placeholder="New tag" maxlength="60" />
        <select class="tag-editor-new-group">
            ${TAG_GROUPS.map(group => `<option value="${escapeAttr(group)}">${escapeHtml(group)}</option>`).join('')}
        </select>
        <button type="button" class="edit-save-btn tag-editor-add-btn" data-tag-editor-add>Add</button>
    </div>`;
}

function renderGroup(state, group, tags) {
    const chosen = tags.filter(tag => state.selected.includes(tag)).length;
    const isOpen = state.open.has(group);

    return `
    <section class="tag-group${isOpen ? ' is-open' : ''}" data-tag-group="${escapeAttr(group)}">
        <button type="button" class="tag-group-head" data-tag-editor-group="${escapeAttr(group)}" aria-expanded="${isOpen}">
            <svg class="tag-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                <path d="M9 18l6-6-6-6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="tag-group-name">${escapeHtml(group)}</span>
            ${chosen > 0 ? `<span class="tag-group-active">${chosen}</span>` : ''}
            <span class="tag-group-count">${tags.length}</span>
        </button>
        <div class="tag-group-body">
            ${tags.length === 0
                ? '<span class="tag-editor-none">Nothing filed here yet</span>'
                : tags.map(tag => `
                    <button type="button" class="filter-tag tag-sheet-tag${state.selected.includes(tag) ? ' active' : ''}"
                        data-tag-editor-toggle="${escapeAttr(tag)}">${escapeHtml(tag)}</button>`).join('')}
        </div>
    </section>`;
}

function bind(id, node) {
    node.addEventListener('click', (e) => {
        const state = editors.get(id);
        if (!state) return;

        const head = e.target.closest('[data-tag-editor-group]');
        if (head) {
            const group = head.dataset.tagEditorGroup;
            const section = head.closest('.tag-group');
            const openNow = !section.classList.contains('is-open');
            section.classList.toggle('is-open', openNow);
            head.setAttribute('aria-expanded', String(openNow));
            if (openNow) state.open.add(group); else state.open.delete(group);
            return;
        }

        const toggle = e.target.closest('[data-tag-editor-toggle]');
        if (toggle) {
            select(id, toggle.dataset.tagEditorToggle);
            return;
        }

        const remove = e.target.closest('[data-tag-editor-remove]');
        if (remove) {
            select(id, remove.dataset.tagEditorRemove, false);
            return;
        }

        if (e.target.closest('[data-tag-editor-add]')) addNew(id, node);
    });

    // Enter in the new-tag box means "add", not "submit the whole form".
    node.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.classList.contains('tag-editor-new')) {
            e.preventDefault();
            addNew(id, node);
        }
    });
}

function select(id, tag, on = null) {
    const state = editors.get(id);
    const at = state.selected.indexOf(tag);
    const shouldAdd = on === null ? at === -1 : on;

    if (shouldAdd && at === -1) state.selected.push(tag);
    if (!shouldAdd && at !== -1) state.selected.splice(at, 1);

    redraw(id);
}

function addNew(id, node) {
    const state = editors.get(id);
    const input = node.querySelector('.tag-editor-new');
    const tag = input.value.trim();
    if (!tag) return;

    const group = node.querySelector('.tag-editor-new-group').value;

    if (!state.vocabulary.includes(tag)) state.vocabulary.push(tag);
    if (!state.selected.includes(tag)) state.selected.push(tag);
    state.groups[tag] = group;
    state.open.add(group);
    input.value = '';
    redraw(id);

    // Best-effort: RLS lets moderators file tags, and everyone else's new tag is
    // classified client-side instead. Either way the item still saves.
    if (group !== groupOf(tag, {})) {
        setTagGroup(tag, group).catch(() => { /* classified, not filed */ });
    }
}

function redraw(id) {
    const state = editors.get(id);
    const node = document.getElementById(id);
    if (!node || !state) return;
    // Listeners are delegated on the container, so replacing its contents is safe.
    node.innerHTML = renderBody(state);
}
