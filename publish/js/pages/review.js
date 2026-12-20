// The staff panel: review queue, reports, catalogue, users, audit, metrics and
// settings. Reachable at #/review or #/admin.
//
// Which tabs appear depends on the signed-in role (moderator < admin < owner),
// but that is presentation only; every read and write behind these tabs is
// gated again by RLS or by a check inside the database function it calls.

import { renderNavbar } from '../components/navbar.js';
import { renderAbilityCard } from '../components/ability-card.js';
import { renderMobCard } from '../components/mob-card.js';
import { escapeHtml } from '../utils/sanitize.js';
import { changedFields } from '../utils/diff.js';
import {
    isAdmin, isModerator, isOwner, listPending, moderate, loadMyDesigns,
    listReported, setHidden, clearReports
} from '../services/design-service.js';
import * as admin from '../services/admin-service.js';
import { onAuthChange } from '../services/auth-service.js';
import { renderCataloguePanel, initCataloguePanel } from './catalogue.js';
import { renderTagGroupsPanel, initTagGroupsPanel } from './tag-groups-panel.js';

let pending = [];
let reported = [];
let unsubscribeAuth = null;
let activeTab = 'queue';
let userSearch = '';

const TABS = [
    { id: 'queue',     label: 'Review queue', level: 'moderator' },
    { id: 'reported',  label: 'Reported',     level: 'moderator' },
    { id: 'catalogue', label: 'Core content', level: 'admin' },
    { id: 'tags',      label: 'Tags',         level: 'admin' },
    { id: 'users',     label: 'Users',        level: 'admin' },
    { id: 'metrics',   label: 'Metrics',      level: 'moderator' },
    { id: 'audit',     label: 'Audit log',    level: 'moderator' },
    { id: 'settings',  label: 'Settings',     level: 'owner' }
];

function allowed(level) {
    if (level === 'owner') return isOwner();
    if (level === 'admin') return isAdmin();
    return isModerator();
}

function visibleTabs() {
    return TABS.filter(tab => allowed(tab.level));
}

export function render() {
    return `
    ${renderNavbar()}
    <div class="container review-page">
        <div class="review-header">
            <h1>Admin</h1>
        </div>
        <div class="review-tabs" role="tablist" aria-label="Admin sections" id="review-tabs"></div>
        <div id="review-panel"><p class="review-empty">Loading…</p></div>
    </div>`;
}

export function init() {
    document.getElementById('review-tabs')?.addEventListener('click', (e) => {
        const button = e.target.closest('[data-review-tab]');
        if (!button) return;
        activeTab = button.dataset.reviewTab;
        renderTabs();
        renderPanel();
    });

    if (unsubscribeAuth) unsubscribeAuth();
    // Auth resolves asynchronously at startup, so re-check whenever it settles.
    unsubscribeAuth = onAuthChange(() => refresh());
    refresh();
}

async function refresh() {
    const panel = document.getElementById('review-panel');
    if (!panel) return;

    try {
        await loadMyDesigns();
    } catch (err) {
        panel.innerHTML = `<p class="review-empty">Could not load: ${escapeHtml(err.message)}</p>`;
        return;
    }

    if (!isModerator()) {
        document.getElementById('review-tabs').innerHTML = '';
        panel.innerHTML = '<p class="review-empty">Sign in with a staff account to review submissions.</p>';
        return;
    }

    if (!visibleTabs().some(tab => tab.id === activeTab)) {
        activeTab = visibleTabs()[0]?.id || 'queue';
    }

    renderTabs();
    renderPanel();
}

function renderTabs() {
    const tabs = document.getElementById('review-tabs');
    if (!tabs) return;

    tabs.innerHTML = visibleTabs().map(tab => `
        <button role="tab" data-review-tab="${tab.id}"
            class="${tab.id === activeTab ? 'active' : ''}"
            aria-selected="${tab.id === activeTab}">${escapeHtml(tab.label)}</button>`).join('');
}

// Each render swaps in a fresh element: the panels bind delegated listeners to
// their own container, and replacing it is what stops them stacking up.
function renderPanel({ focusSearch = false } = {}) {
    const previous = document.getElementById('review-panel');
    if (!previous) return;

    const panel = document.createElement('div');
    panel.id = 'review-panel';
    panel.innerHTML = '<p class="review-empty">Loading…</p>';
    previous.replaceWith(panel);

    if (focusSearch) {
        // Re-rendering on every keystroke would otherwise drop the caret.
        queueMicrotask(() => {
            const search = panel.querySelector('#admin-user-search');
            if (search) {
                search.focus();
                search.setSelectionRange(search.value.length, search.value.length);
            }
        });
    }

    switch (activeTab) {
        case 'queue':     return showQueue(panel);
        case 'reported':  return showReported(panel);
        case 'catalogue': return showCatalogue(panel);
        case 'tags':      return showTagGroups(panel);
        case 'users':     return showUsers(panel);
        case 'metrics':   return showMetrics(panel);
        case 'audit':     return showAudit(panel);
        case 'settings':  return showSettings(panel);
        default:          return showQueue(panel);
    }
}

function failed(panel, what, err) {
    panel.innerHTML = `<p class="review-empty">Could not load ${escapeHtml(what)}: ${escapeHtml(err.message)}</p>`;
}

// ---------------------------------------------------------------- queue

async function showQueue(panel) {
    try {
        pending = await listPending();
    } catch (err) {
        return failed(panel, 'the queue', err);
    }

    if (pending.length === 0) {
        panel.innerHTML = '<p class="review-empty">Nothing waiting. Queue is clear.</p>';
        return;
    }

    panel.innerHTML = `
        <p class="review-subtitle">Submissions and edits waiting to go public.</p>
        ${pending.map(renderQueueEntry).join('')}`;
    attachQueueEvents(panel);
}

function renderQueueEntry(entry) {
    const { row, kind, item, versionId, version, isEdit, live } = entry;
    const submitted = new Date(row.created_at).toLocaleString();
    const changes = isEdit && live ? changedFields(live.item.data, item.data) : [];

    const changeList = changes.length > 0
        ? `<div class="review-diff">
            <h3>Changed in v${version}</h3>
            <ul>${changes.map(change => `
                <li><span class="review-diff-key">${escapeHtml(change.key)}</span>
                    <span class="review-diff-from">${escapeHtml(change.from)}</span>
                    <span class="review-diff-arrow">→</span>
                    <span class="review-diff-to">${escapeHtml(change.to)}</span></li>`).join('')}
            </ul>
           </div>`
        : '';

    return `
    <section class="review-entry" data-version-id="${escapeHtml(versionId)}">
        <div class="review-entry-head">
            <div>
                <h2>${escapeHtml(row.name)}</h2>
                <span class="review-meta">
                    ${kind === 'ability' ? 'Ability' : 'Mob'} ·
                    ${isEdit ? `edit to a live design (v${version})` : 'new submission'} ·
                    submitted ${escapeHtml(submitted)}
                </span>
            </div>
            <div class="review-actions">
                <button class="review-btn review-approve" data-review-action="approved">Approve</button>
                <button class="review-btn review-reject" data-review-action="rejected">Reject</button>
            </div>
        </div>
        ${isEdit ? '<p class="review-note">The approved version stays public until this edit is approved.</p>' : ''}
        ${changeList}
        <label class="review-reason">
            <span>Reason (shown to the author on rejection)</span>
            <input type="text" class="review-reason-input" placeholder="Optional for approvals" />
        </label>
        <div class="review-preview ${isEdit && live ? 'review-preview-split' : ''}">
            ${isEdit && live ? `<div class="review-preview-side">
                <span class="review-preview-label">Live now</span>
                ${live.kind === 'ability' ? renderAbilityCard(live.item) : renderMobCard(live.item, live.item.world)}
            </div>` : ''}
            <div class="review-preview-side">
                ${isEdit ? '<span class="review-preview-label">Proposed</span>' : ''}
                ${kind === 'ability' ? renderAbilityCard(item) : renderMobCard(item, item.world)}
            </div>
        </div>
    </section>`;
}

function attachQueueEvents(panel) {
    panel.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-review-action]');
        if (!btn) return;

        const entry = btn.closest('.review-entry');
        const versionId = entry.dataset.versionId;
        const status = btn.dataset.reviewAction;
        const reason = entry.querySelector('.review-reason-input').value.trim();

        if (status === 'rejected' && !reason) {
            alert('Give a reason so the author knows what to change.');
            return;
        }

        entry.querySelectorAll('.review-btn').forEach(b => { b.disabled = true; });
        try {
            await moderate(versionId, status, reason);
            entry.remove();
            if (!panel.querySelector('.review-entry')) {
                panel.innerHTML = '<p class="review-empty">Nothing waiting. Queue is clear.</p>';
            }
        } catch (err) {
            entry.querySelectorAll('.review-btn').forEach(b => { b.disabled = false; });
            alert('Could not save: ' + err.message);
        }
    });
}

// ---------------------------------------------------------------- reported

async function showReported(panel) {
    try {
        reported = await listReported();
    } catch (err) {
        return failed(panel, 'reports', err);
    }

    if (reported.length === 0) {
        panel.innerHTML = '<p class="review-empty">No reports outstanding.</p>';
        return;
    }

    panel.innerHTML = reported.map(renderReportedEntry).join('');
    attachReportedEvents(panel);
}

function renderReportedEntry({ row, kind, item, reports }) {
    const reasons = (reports || [])
        .map(r => `<li>${escapeHtml(r.reason)}</li>`)
        .join('');

    return `
    <section class="review-entry" data-design-id="${escapeHtml(row.id)}">
        <div class="review-entry-head">
            <div>
                <h2>${escapeHtml(row.name)}</h2>
                <span class="review-meta">
                    ${kind === 'ability' ? 'Ability' : 'Mob'} ·
                    ${row.report_count} report${row.report_count === 1 ? '' : 's'} ·
                    ${row.hidden ? 'hidden from Community' : 'visible in Community'}
                </span>
            </div>
            <div class="review-actions">
                <button class="review-btn review-reject" data-report-action="${row.hidden ? 'unhide' : 'hide'}">
                    ${row.hidden ? 'Unhide' : 'Hide'}
                </button>
                <button class="review-btn review-approve" data-report-action="dismiss">Dismiss reports</button>
            </div>
        </div>
        <ul class="review-report-reasons">${reasons}</ul>
        <div class="review-preview">
            ${kind === 'ability' ? renderAbilityCard(item) : renderMobCard(item, item.world)}
        </div>
    </section>`;
}

function attachReportedEvents(panel) {
    panel.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-report-action]');
        if (!btn) return;

        const entry = btn.closest('.review-entry');
        const id = entry.dataset.designId;
        const action = btn.dataset.reportAction;

        entry.querySelectorAll('.review-btn').forEach(b => { b.disabled = true; });
        try {
            if (action === 'dismiss') {
                // Clearing reports leaves `hidden` alone — un-hiding stays deliberate.
                await clearReports(id);
            } else {
                await setHidden(id, action === 'hide');
            }
            renderPanel();
        } catch (err) {
            entry.querySelectorAll('.review-btn').forEach(b => { b.disabled = false; });
            alert('Could not save: ' + err.message);
        }
    });
}

// ---------------------------------------------------------------- catalogue

function showCatalogue(panel) {
    panel.innerHTML = renderCataloguePanel();
    // initCataloguePanel() binds to the freshly rendered ids and loads the rows.
    initCataloguePanel();
}

function showTagGroups(panel) {
    panel.innerHTML = renderTagGroupsPanel();
    initTagGroupsPanel();
}

// ---------------------------------------------------------------- users

const ROLES = ['user', 'moderator', 'admin', 'owner'];
const TRUST = ['new', 'trusted', 'blocked'];

async function showUsers(panel) {
    let users;
    let grants = [];
    try {
        users = await admin.listUsers({ search: userSearch });
        if (isAdmin()) grants = await admin.listGrants();
    } catch (err) {
        return failed(panel, 'users', err);
    }

    panel.innerHTML = `
        <div class="admin-toolbar">
            <input type="text" id="admin-user-search" class="search-input"
                placeholder="Search by email or name…" value="${escapeHtml(userSearch)}" />
        </div>
        <table class="admin-table">
            <thead>
                <tr><th>Account</th><th>Role</th><th>Trust</th><th>Designs</th><th>Public</th><th>Reports</th></tr>
            </thead>
            <tbody>
                ${users.map(user => `
                <tr data-user-id="${escapeHtml(user.id)}">
                    <td>
                        <span class="admin-user-name">${escapeHtml(user.display_name || '(no name)')}</span>
                        <span class="admin-user-email">${escapeHtml(user.email || '')}</span>
                    </td>
                    <td>
                        <select data-user-role ${isOwner() ? '' : 'disabled title="Owners assign roles"'}>
                            ${ROLES.map(role => `<option value="${role}" ${role === user.role ? 'selected' : ''}>${role}</option>`).join('')}
                        </select>
                    </td>
                    <td>
                        <select data-user-trust>
                            ${TRUST.map(trust => `<option value="${trust}" ${trust === user.trust ? 'selected' : ''}>${trust}</option>`).join('')}
                        </select>
                    </td>
                    <td>${user.design_count}</td>
                    <td>${user.public_count}</td>
                    <td>${user.report_count}</td>
                </tr>`).join('')}
            </tbody>
        </table>
        ${users.length === 0 ? '<p class="review-empty">No accounts match that search.</p>' : ''}

        <h2 class="review-section-title">Pre-granted access</h2>
        <p class="review-subtitle">Applies the moment that email signs in, which is useful before the account exists.</p>
        <form class="admin-grant-form" id="admin-grant-form">
            <input type="email" name="email" placeholder="email@example.com" required />
            <select name="role">${ROLES.map(role => `<option value="${role}">${role}</option>`).join('')}</select>
            <select name="trust">${TRUST.map(trust => `<option value="${trust}">${trust}</option>`).join('')}</select>
            <input type="text" name="note" placeholder="Note (optional)" />
            <button type="submit" class="review-btn review-approve">Add grant</button>
        </form>
        <table class="admin-table">
            <tbody>
                ${grants.map(grant => `
                <tr data-grant-email="${escapeHtml(grant.email)}">
                    <td>${escapeHtml(grant.email)}</td>
                    <td>${escapeHtml(grant.role)}</td>
                    <td>${escapeHtml(grant.trust)}</td>
                    <td>${escapeHtml(grant.note || '')}</td>
                    <td><button class="review-btn review-reject" data-grant-delete>Remove</button></td>
                </tr>`).join('')}
            </tbody>
        </table>`;

    attachUserEvents(panel);
}

function attachUserEvents(panel) {
    const search = panel.querySelector('#admin-user-search');
    let timer = null;
    search?.addEventListener('input', (e) => {
        userSearch = e.target.value;
        clearTimeout(timer);
        timer = setTimeout(() => renderPanel({ focusSearch: true }), 250);
    });

    panel.addEventListener('change', async (e) => {
        const row = e.target.closest('[data-user-id]');
        if (!row) return;

        const userId = row.dataset.userId;
        e.target.disabled = true;
        try {
            if (e.target.matches('[data-user-role]')) {
                await admin.setUserRole(userId, e.target.value);
            } else if (e.target.matches('[data-user-trust]')) {
                await admin.setUserTrust(userId, e.target.value);
            }
        } catch (err) {
            alert('Could not save: ' + err.message);
            renderPanel();
            return;
        }
        e.target.disabled = false;
    });

    panel.querySelector('#admin-grant-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = new FormData(e.target);
        try {
            await admin.upsertGrant({
                email: form.get('email').trim(),
                role: form.get('role'),
                trust: form.get('trust'),
                note: form.get('note')?.trim() || null
            });
            renderPanel();
        } catch (err) {
            alert('Could not add the grant: ' + err.message);
        }
    });

    panel.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-grant-delete]');
        if (!btn) return;

        const email = btn.closest('[data-grant-email]').dataset.grantEmail;
        if (!confirm(`Remove the pre-granted access for ${email}?`)) return;

        try {
            await admin.deleteGrant(email);
            renderPanel();
        } catch (err) {
            alert('Could not remove the grant: ' + err.message);
        }
    });
}

// ---------------------------------------------------------------- metrics

async function showMetrics(panel) {
    let overview;
    let daily = [];
    let top = [];
    let errors = [];
    try {
        [overview, daily, top, errors] = await Promise.all([
            admin.getOverview(),
            admin.getDaily(30),
            admin.getTopDesigns(10),
            admin.listClientErrors(25)
        ]);
    } catch (err) {
        return failed(panel, 'metrics', err);
    }

    const tiles = [
        ['Accounts', overview.users, `${overview.users_7d || 0} in the last 7 days`],
        ['Live designs', overview.designs_live, `${overview.designs || 0} total`],
        ['Queue', overview.queue_depth, overview.queue_oldest_at
            ? `oldest ${new Date(overview.queue_oldest_at).toLocaleDateString()}`
            : 'clear'],
        ['Median review', overview.median_review_mins != null
            ? `${overview.median_review_mins}m` : 'N/A', 'last 30 days'],
        ['Approval rate', overview.approval_rate_30d != null
            ? `${overview.approval_rate_30d}%` : 'N/A', 'last 30 days'],
        ['Votes', overview.votes, `${overview.reports_open || 0} designs reported`],
        ['Errors', overview.errors_24h, 'last 24 hours'],
        ['Catalogue', overview.catalog_rows, `revision ${overview.catalog_revision ?? 'N/A'}`]
    ];

    const busiest = Math.max(1, ...daily.map(day => Number(day.submissions)));

    panel.innerHTML = `
        <div class="admin-tiles">
            ${tiles.map(([label, value, hint]) => `
            <div class="admin-tile">
                <span class="admin-tile-value">${escapeHtml(String(value ?? 'N/A'))}</span>
                <span class="admin-tile-label">${escapeHtml(label)}</span>
                <span class="admin-tile-hint">${escapeHtml(hint)}</span>
            </div>`).join('')}
        </div>

        <h2 class="review-section-title">Last 30 days</h2>
        <table class="admin-table">
            <thead>
                <tr><th>Day</th><th>Submitted</th><th>Approved</th><th>Rejected</th>
                    <th>Votes</th><th>Reports</th><th>Signups</th><th>Errors</th><th></th></tr>
            </thead>
            <tbody>
                ${daily.slice().reverse().map(day => `
                <tr>
                    <td>${escapeHtml(day.day)}</td>
                    <td>${day.submissions}</td>
                    <td>${day.approvals}</td>
                    <td>${day.rejections}</td>
                    <td>${day.votes}</td>
                    <td>${day.reports}</td>
                    <td>${day.signups}</td>
                    <td>${day.errors}</td>
                    <td class="admin-bar-cell">
                        <span class="admin-bar" style="width:${Math.round(100 * Number(day.submissions) / busiest)}%"></span>
                    </td>
                </tr>`).join('')}
            </tbody>
        </table>

        <h2 class="review-section-title">Most liked</h2>
        <table class="admin-table">
            <tbody>
                ${top.map(design => `
                <tr>
                    <td>${escapeHtml(design.name)}</td>
                    <td>${escapeHtml(design.kind)}</td>
                    <td>👍 ${design.vote_count}</td>
                    <td>${design.report_count > 0 ? `⚠ ${design.report_count}` : ''}</td>
                    <td>${escapeHtml(design.owner_name || '')}</td>
                </tr>`).join('')}
            </tbody>
        </table>
        ${top.length === 0 ? '<p class="review-empty">Nothing published yet.</p>' : ''}

        <h2 class="review-section-title">Recent client errors</h2>
        <table class="admin-table">
            <tbody>
                ${errors.map(error => `
                <tr>
                    <td>${escapeHtml(new Date(error.at).toLocaleString())}</td>
                    <td>${escapeHtml(error.route || '')}</td>
                    <td class="admin-error-message" title="${escapeHtml(error.stack || '')}">${escapeHtml(error.message)}</td>
                    <td>×${error.seen}</td>
                    <td>${escapeHtml(error.build || '')}</td>
                </tr>`).join('')}
            </tbody>
        </table>
        ${errors.length === 0 ? '<p class="review-empty">No errors reported. </p>' : ''}`;
}

// ---------------------------------------------------------------- audit

const AUDIT_FILTERS = [
    ['', 'Everything'],
    ['design', 'Designs'],
    ['version', 'Reviews'],
    ['profile', 'Accounts'],
    ['catalog', 'Catalogue'],
    ['grant', 'Grants'],
    ['settings', 'Settings']
];

let auditFilter = '';

async function showAudit(panel) {
    let rows;
    try {
        rows = await admin.listAudit({ action: auditFilter, limit: 200 });
    } catch (err) {
        return failed(panel, 'the audit log', err);
    }

    panel.innerHTML = `
        <div class="admin-toolbar">
            <select id="admin-audit-filter">
                ${AUDIT_FILTERS.map(([value, label]) =>
                    `<option value="${value}" ${value === auditFilter ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
            </select>
        </div>
        <table class="admin-table">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead>
            <tbody>
                ${rows.map(row => `
                <tr>
                    <td>${escapeHtml(new Date(row.at).toLocaleString())}</td>
                    <td>${escapeHtml(row.actor_role || '')}</td>
                    <td>${escapeHtml(row.action)}</td>
                    <td>${escapeHtml(row.summary || row.target_id || '')}</td>
                    <td class="admin-audit-details">${escapeHtml(row.details ? JSON.stringify(row.details) : '')}</td>
                </tr>`).join('')}
            </tbody>
        </table>
        ${rows.length === 0 ? '<p class="review-empty">Nothing logged yet.</p>' : ''}`;

    panel.querySelector('#admin-audit-filter')?.addEventListener('change', (e) => {
        auditFilter = e.target.value;
        renderPanel();
    });
}

// ---------------------------------------------------------------- settings

async function showSettings(panel) {
    let settings;
    try {
        settings = await admin.getSettings();
    } catch (err) {
        return failed(panel, 'settings', err);
    }

    panel.innerHTML = `
        <p class="review-subtitle">Live switches. Changes take effect on the next request, with no deploy needed.</p>
        <form class="admin-settings-form" id="admin-settings-form">
            <label class="admin-setting">
                <input type="checkbox" name="publishing_enabled" ${settings.publishing_enabled ? 'checked' : ''} />
                <span>Publishing enabled <em>Turn off to stop new submissions during an incident.</em></span>
            </label>
            <label class="admin-setting">
                <input type="checkbox" name="signups_enabled" ${settings.signups_enabled ? 'checked' : ''} />
                <span>Signups enabled <em>Shown in the sign-in prompt.</em></span>
            </label>
            <label class="admin-setting">
                <span>Reports before a design auto-hides</span>
                <input type="number" name="report_hide_threshold" min="1" max="100"
                    value="${settings.report_hide_threshold}" />
            </label>
            <label class="admin-setting">
                <span>Publishes allowed per account per day</span>
                <input type="number" name="daily_publish_limit" min="1" max="1000"
                    value="${settings.daily_publish_limit}" />
            </label>
            <label class="admin-setting">
                <span>Community designs loaded per page</span>
                <input type="number" name="community_page_size" min="20" max="1000"
                    value="${settings.community_page_size}" />
            </label>
            <label class="admin-setting">
                <span>Notice shown to everyone (blank for none)</span>
                <input type="text" name="notice" maxlength="200" value="${escapeHtml(settings.notice || '')}" />
            </label>
            <label class="admin-setting">
                <span>Privacy notice: who is responsible</span>
                <input type="text" name="privacy_controller" maxlength="200"
                    value="${escapeHtml(settings.privacy_controller || '')}" />
            </label>
            <label class="admin-setting">
                <span>Privacy notice: contact email</span>
                <input type="email" name="privacy_contact" maxlength="200"
                    value="${escapeHtml(settings.privacy_contact || '')}" />
            </label>
            <label class="admin-setting">
                <input type="checkbox" name="analytics_enabled" ${settings.analytics_enabled ? 'checked' : ''} />
                <span>Usage analytics <em>Off here means nothing is recorded, whatever a visitor consented to.</em></span>
            </label>
            <label class="admin-setting">
                <span>Keep usage events for (days)</span>
                <input type="number" name="analytics_retention_days" min="1" max="3650"
                    value="${settings.analytics_retention_days}" />
            </label>
            <label class="admin-setting">
                <span>Keep client errors for (days)</span>
                <input type="number" name="errors_retention_days" min="1" max="3650"
                    value="${settings.errors_retention_days}" />
            </label>
            <label class="admin-setting">
                <span>Keep the audit log for (days)</span>
                <input type="number" name="audit_retention_days" min="30" max="3650"
                    value="${settings.audit_retention_days}" />
            </label>
            <button type="submit" class="review-btn review-approve">Save settings</button>
            <span class="admin-settings-saved" id="admin-settings-saved"></span>
        </form>

        <h2 class="review-section-title">Retention</h2>
        <p class="review-subtitle">Rows past their window are deleted nightly if pg_cron is
            enabled on the project. Run it by hand here to check it does what you expect.</p>
        <button class="review-btn" id="admin-purge">Purge expired data now</button>
        <span class="admin-settings-saved" id="admin-purge-result"></span>`;

    panel.querySelector('#admin-settings-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = new FormData(e.target);
        const button = e.target.querySelector('button[type="submit"]');
        button.disabled = true;

        try {
            await admin.saveSettings({
                publishing_enabled: form.get('publishing_enabled') === 'on',
                signups_enabled: form.get('signups_enabled') === 'on',
                report_hide_threshold: Number(form.get('report_hide_threshold')),
                daily_publish_limit: Number(form.get('daily_publish_limit')),
                community_page_size: Number(form.get('community_page_size')),
                notice: form.get('notice')?.trim() || null,
                privacy_controller: form.get('privacy_controller')?.trim() || null,
                privacy_contact: form.get('privacy_contact')?.trim() || null,
                analytics_enabled: form.get('analytics_enabled') === 'on',
                analytics_retention_days: Number(form.get('analytics_retention_days')),
                errors_retention_days: Number(form.get('errors_retention_days')),
                audit_retention_days: Number(form.get('audit_retention_days'))
            });
            document.getElementById('admin-settings-saved').textContent = 'Saved.';
        } catch (err) {
            alert('Could not save: ' + err.message);
        }
        button.disabled = false;
    });

    panel.querySelector('#admin-purge')?.addEventListener('click', async (e) => {
        const button = e.currentTarget;
        const result = document.getElementById('admin-purge-result');
        button.disabled = true;
        try {
            const counts = await admin.purgeExpired();
            result.textContent = `Deleted ${counts.events} events, ${counts.errors} errors, ${counts.audit} audit rows.`;
        } catch (err) {
            alert('Could not run the purge: ' + err.message);
        }
        button.disabled = false;
    });
}
