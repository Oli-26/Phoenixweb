// Collapsed tag filter: a trigger button plus a searchable sheet.
//
// With 50+ tags the old inline wall was four screens tall on a phone and pushed
// every result below the fold. This keeps the same include -> exclude -> off
// cycle, but the tags live in a sheet that is ordered by how many of the current
// results actually carry each tag, so the useful ones are at the top and dead
// ends are visibly dead.

import { escapeHtml } from '../utils/sanitize.js';
import { tagCounts, orderTags, matchTags } from '../utils/tag-stats.js';
import { groupTags } from '../utils/tag-groups.js';
import { getTagGroupOverrides } from '../services/catalog-service.js';



// `selected` and `excluded` are the caller's own arrays: this mutates them in
// place (never reassigns) so the pages can keep filtering off their own state.
// showChips: render the active tags beside the trigger. The ability and mob
// browsers already list them in their own results summary; the community page
// does not, and without them the only sign of a filter is a badge count.
// It looks like a native bottom sheet, so it should behave like one. Dragging
// only starts when the tag list is scrolled to the top, otherwise a flick
// through a long list would throw the sheet away instead of scrolling it.
function attachSwipeToDismiss(sheet, onDismiss) {
    const list = sheet.querySelector('.tag-sheet-list');
    let startY = null;
    let offset = 0;

    sheet.addEventListener('touchstart', (e) => {
        if (list.scrollTop > 0 && !e.target.closest('.tag-sheet-head, .tag-sheet-grabber')) return;
        startY = e.touches[0].clientY;
        offset = 0;
        sheet.classList.add('is-dragging');
    }, { passive: true });

    sheet.addEventListener('touchmove', (e) => {
        if (startY === null) return;
        offset = Math.max(0, e.touches[0].clientY - startY);
        sheet.style.transform = `translateY(${offset}px)`;
    }, { passive: true });

    sheet.addEventListener('touchend', () => {
        if (startY === null) return;
        sheet.classList.remove('is-dragging');
        sheet.style.transform = '';
        // A quarter of the sheet, or 120px, whichever is smaller.
        const threshold = Math.min(120, sheet.getBoundingClientRect().height / 4);
        if (offset > threshold) onDismiss();
        startY = null;
    });
}

// `name` scopes the instance: every browser builds its own tag filter, they all
// delegate from the same persistent #app element, and they must not share a
// sheet or answer each other's clicks.
export function createTagFilter({ name, tags, selected, excluded, results, tagsOf, onChange, showChips = false }) {
    const SHEET_ID = `tag-filter-sheet-${name}`;
    const TRIGGER_CLASS = `tag-filter-${name}`;
    let searchTerm = '';
    let bound = false;
    // group -> open. Absent means "decide from the group's state" (see isOpen).
    const openGroups = new Map();

    function allTags() {
        return typeof tags === 'function' ? tags() : tags;
    }

    function activeCount() {
        return selected.length + excluded.length;
    }

    function counts() {
        return tagCounts(results(), tagsOf);
    }

    function stateOf(tag) {
        if (selected.includes(tag)) return 'active';
        if (excluded.includes(tag)) return 'excluded';
        return '';
    }

    // Off -> include -> exclude -> off, so one control covers both filter senses.
    function toggle(tag) {
        const inc = selected.indexOf(tag);
        const exc = excluded.indexOf(tag);

        if (inc !== -1) {
            selected.splice(inc, 1);
            excluded.push(tag);
        } else if (exc !== -1) {
            excluded.splice(exc, 1);
        } else {
            selected.push(tag);
        }

        onChange();
        refresh();
    }

    function clear() {
        selected.length = 0;
        excluded.length = 0;
    }

    function renderTrigger() {
        const count = activeCount();
        const chips = showChips
            ? selected.map(tag => chip(tag, false)).concat(excluded.map(tag => chip(tag, true))).join('')
            : '';

        return `
        <div class="tag-filter ${TRIGGER_CLASS}">
            <button type="button" class="tag-filter-trigger" data-tag-filter-open="${name}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15">
                    <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                <span>Filter by tags</span>
                ${count > 0 ? `<span class="tag-filter-badge">${count}</span>` : ''}
            </button>
            ${count > 0 ? '<button type="button" class="clear-filters" data-tag-filter-clear>Clear tags</button>' : ''}
            ${chips ? `<div class="active-chips">${chips}</div>` : ''}
        </div>`;
    }

    function chip(tag, isExcluded) {
        return `<span class="filter-chip tag-chip${isExcluded ? ' excluded-chip' : ''}">${isExcluded ? 'not ' : ''}${escapeHtml(tag)}<button class="chip-remove" data-tag-filter-remove="${escapeHtml(tag)}">&times;</button></span>`;
    }

    // The chip's x drops the filter rather than advancing it to the next state.
    function remove(tag) {
        const inc = selected.indexOf(tag);
        if (inc !== -1) selected.splice(inc, 1);
        const exc = excluded.indexOf(tag);
        if (exc !== -1) excluded.splice(exc, 1);
        onChange();
        refresh();
    }

    function sheet() {
        let node = document.getElementById(SHEET_ID);
        if (node) return node;

        node = document.createElement('div');
        node.id = SHEET_ID;
        // modal-overlay so the app's global Escape handler closes this too.
        node.className = 'modal-overlay tag-sheet-overlay';
        node.style.display = 'none';
        node.innerHTML = `
            <div class="tag-sheet">
                <div class="tag-sheet-grabber" aria-hidden="true"></div>
                <div class="tag-sheet-head">
                    <h2>Filter by tags</h2>
                    <button class="modal-close" data-tag-filter-close aria-label="Close">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M6 18L18 6M6 6l12 12" stroke-linecap="round" stroke-linejoin="round"/>
                        </svg>
                    </button>
                </div>
                <input type="text" class="tag-sheet-search" placeholder="Search tags…" />
                <p class="tag-sheet-hint">Tap to include, again to exclude. The number is how many of the current results use that tag.</p>
                <div class="tag-sheet-list"></div>
                <div class="tag-sheet-foot">
                    <button class="clear-filters" data-tag-filter-clear>Clear tags</button>
                    <button class="review-btn review-approve" data-tag-filter-close>Done</button>
                </div>
            </div>`;
        document.body.appendChild(node);

        node.addEventListener('click', (e) => {
            if (e.target === node || e.target.closest('[data-tag-filter-close]')) {
                close();
                return;
            }

            const clearBtn = e.target.closest('[data-tag-filter-clear]');
            if (clearBtn) {
                clear();
                onChange();
                refresh();
                return;
            }

            // Flipped in place rather than re-rendered: rebuilding the list
            // would throw away the reader's scroll position mid-browse.
            const groupBtn = e.target.closest('[data-tag-group-toggle]');
            if (groupBtn) {
                const section = groupBtn.closest('.tag-group');
                const openNow = !section.classList.contains('is-open');
                section.classList.toggle('is-open', openNow);
                groupBtn.setAttribute('aria-expanded', String(openNow));
                openGroups.set(groupBtn.dataset.tagGroupToggle, openNow);
                return;
            }

            const tagBtn = e.target.closest('[data-tag]');
            if (tagBtn) toggle(tagBtn.dataset.tag);
        });

        node.querySelector('.tag-sheet-search').addEventListener('input', (e) => {
            searchTerm = e.target.value;
            renderList();
        });

        attachSwipeToDismiss(node.querySelector('.tag-sheet'), close);

        return node;
    }

    // A group starts open when something in it is already filtering, so the
    // active filters are never hidden behind a collapsed header. Searching opens
    // everything that matched, since a closed header hides the one hit.
    function isOpen(group, tags, searching) {
        if (searching) return true;
        if (openGroups.has(group)) return openGroups.get(group);
        return tags.some(tag => stateOf(tag));
    }

    function renderList() {
        const node = document.getElementById(SHEET_ID);
        if (!node) return;

        const map = counts();
        const searching = searchTerm.trim().length > 0;
        // A tag no result carries is a dead end: picking it can only empty the
        // grid. Active tags stay whatever their count, or the reader loses the
        // control that would undo the filter.
        const visible = matchTags(allTags(), searchTerm)
            .filter(tag => (map.get(tag) || 0) > 0 || stateOf(tag));
        const groups = groupTags(visible, getTagGroupOverrides())
            .filter(entry => entry.tags.length > 0);

        const list = node.querySelector('.tag-sheet-list');
        if (groups.length === 0) {
            list.innerHTML = '<p class="tag-sheet-empty">No tags match that.</p>';
            return;
        }

        list.innerHTML = groups.map(({ group, tags: groupTagList }) => {
            const ordered = orderTags(groupTagList, map, tag => !!stateOf(tag));
            const active = ordered.filter(tag => stateOf(tag)).length;
            const openNow = isOpen(group, ordered, searching);

            return `
            <section class="tag-group${openNow ? ' is-open' : ''}" data-tag-group="${escapeHtml(group)}">
                <button type="button" class="tag-group-head" data-tag-group-toggle="${escapeHtml(group)}"
                    aria-expanded="${openNow}">
                    <svg class="tag-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                        <path d="M9 18l6-6-6-6" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                    <span class="tag-group-name">${escapeHtml(group)}</span>
                    ${active > 0 ? `<span class="tag-group-active">${active}</span>` : ''}
                    <span class="tag-group-count">${ordered.length}</span>
                </button>
                <div class="tag-group-body">${ordered.map(tag => renderTag(tag, map)).join('')}</div>
            </section>`;
        }).join('');
    }

    function renderTag(tag, map) {
        const count = map.get(tag) || 0;
        const state = stateOf(tag);
        return `
        <button type="button" class="filter-tag tag-sheet-tag ${state}"
            data-tag="${escapeHtml(tag)}">
            <span class="tag-sheet-tag-name">${escapeHtml(tag)}</span>
            <span class="tag-sheet-tag-count">${count}</span>
            ${state === 'active' ? '<span class="tag-close">&times;</span>' : ''}
            ${state === 'excluded' ? '<span class="tag-close">&minus;</span>' : ''}
        </button>`;
    }

    function open() {
        // Sheets are appended to <body> and outlive the page that made them, so a
        // sheet left open on another browser would still be on screen under this one.
        closeAllSheets();
        const node = sheet();
        node.style.display = 'flex';
        renderList();
        // Typing is the only workable way through a list this long, so start there
        // — but not on a phone, where the keyboard would cover the list.
        if (window.innerWidth > 768) node.querySelector('.tag-sheet-search').focus();
    }

    function closeAllSheets() {
        document.querySelectorAll('.tag-sheet-overlay').forEach(node => { node.style.display = 'none'; });
    }

    function close() {
        const node = document.getElementById(SHEET_ID);
        if (node) node.style.display = 'none';
    }

    // Re-renders the trigger in place, and the sheet list if it is open.
    function refresh() {
        const trigger = document.querySelector(`.${TRIGGER_CLASS}`);
        if (trigger) trigger.outerHTML = renderTrigger();

        const node = document.getElementById(SHEET_ID);
        if (node && node.style.display !== 'none') renderList();
    }

    function init(root = document) {
        closeAllSheets();
        // Pages re-run init() on every navigation, and the root outlives them, so
        // the delegated listener is bound exactly once per filter.
        if (bound) return;
        bound = true;

        // Delegated rather than bound to the button: the trigger is re-rendered
        // on every filter change, so a direct binding would not survive.
        root.addEventListener('click', (e) => {
            // Every browser's filter listens on the same root, so each one only
            // answers for its own name — otherwise one trigger opens every sheet.
            const openBtn = e.target.closest('[data-tag-filter-open]');
            if (openBtn) {
                if (openBtn.dataset.tagFilterOpen === name) open();
                return;
            }
            const removeBtn = e.target.closest(`.${TRIGGER_CLASS} [data-tag-filter-remove]`);
            if (removeBtn) {
                remove(removeBtn.dataset.tagFilterRemove);
                return;
            }

            const clearBtn = e.target.closest(`.${TRIGGER_CLASS} [data-tag-filter-clear]`);
            if (clearBtn) {
                clear();
                onChange();
                refresh();
            }
        });
    }

    return { renderTrigger, init, refresh, clear, toggle, close };
}
