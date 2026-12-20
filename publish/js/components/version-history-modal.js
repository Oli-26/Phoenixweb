// Version history for a published design.
//
// The list is whatever the database will show you: authors see their own
// versions, staff see everyone's. Restoring re-submits that version's content as
// a fresh proposal — it never edits history in place.

import { escapeHtml } from '../utils/sanitize.js';
import { listVersions, restoreVersion } from '../services/design-service.js';

const OVERLAY_ID = 'version-history-overlay';

const STATUS_LABEL = {
    pending: 'Awaiting review',
    approved: 'Approved',
    rejected: 'Rejected',
    superseded: 'Replaced by a later edit'
};

function overlay() {
    let node = document.getElementById(OVERLAY_ID);
    if (node) return node;

    node = document.createElement('div');
    node.id = OVERLAY_ID;
    node.className = 'modal-overlay';
    node.style.display = 'none';
    node.innerHTML = `
        <div class="modal-content version-history-modal">
            <button class="modal-close" id="version-history-close">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M6 18L18 6M6 6l12 12" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
            </button>
            <h2>Version history</h2>
            <div id="version-history-body"></div>
        </div>`;
    document.body.appendChild(node);

    node.querySelector('#version-history-close').addEventListener('click', close);
    node.addEventListener('click', (e) => {
        if (e.target.id === OVERLAY_ID) close();
    });
    return node;
}

function close() {
    const node = document.getElementById(OVERLAY_ID);
    if (node) node.style.display = 'none';
}

function renderVersion(version, liveVersionId) {
    const when = new Date(version.created_at).toLocaleString();
    const isLive = version.id === liveVersionId;

    return `
    <li class="version-row${isLive ? ' is-live' : ''}" data-version-id="${escapeHtml(version.id)}">
        <div class="version-row-head">
            <span class="version-number">v${version.version}</span>
            <span class="version-status version-status-${escapeHtml(version.status)}">
                ${escapeHtml(STATUS_LABEL[version.status] || version.status)}
            </span>
            ${isLive ? '<span class="version-live">Live now</span>' : ''}
            <span class="version-date">${escapeHtml(when)}</span>
        </div>
        <div class="version-row-body">
            <span class="version-name">${escapeHtml(version.name)}</span>
            ${version.reason ? `<span class="version-reason">${escapeHtml(version.reason)}</span>` : ''}
        </div>
        ${isLive || version.status === 'pending' ? '' :
            '<button class="review-btn version-restore" data-version-restore>Restore this version</button>'}
    </li>`;
}

export async function openVersionHistory(designId, liveVersionId, onChanged) {
    const node = overlay();
    const body = node.querySelector('#version-history-body');
    node.style.display = 'flex';
    body.innerHTML = '<p class="review-empty">Loading…</p>';

    let versions;
    try {
        versions = await listVersions(designId);
    } catch (err) {
        body.innerHTML = `<p class="review-empty">Could not load history: ${escapeHtml(err.message)}</p>`;
        return;
    }

    if (versions.length === 0) {
        body.innerHTML = '<p class="review-empty">No versions yet.</p>';
        return;
    }

    body.innerHTML = `<ul class="version-list">${versions.map(v => renderVersion(v, liveVersionId)).join('')}</ul>`;

    body.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-version-restore]');
        if (!btn) return;

        const versionId = btn.closest('.version-row').dataset.versionId;
        btn.disabled = true;
        btn.textContent = 'Restoring…';
        try {
            await restoreVersion(versionId);
            close();
            if (onChanged) onChanged();
        } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Restore this version';
            alert('Could not restore that version: ' + err.message);
        }
    });
}
