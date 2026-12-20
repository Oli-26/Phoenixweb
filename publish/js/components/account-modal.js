// "Your data": download a copy, change the analytics decision, delete the
// account. Opened from the account menu in the navbar.

import { escapeHtml } from '../utils/sanitize.js';
import { exportMyData, deleteMyAccount } from '../services/account-service.js';
import { getAnalyticsConsent, setAnalyticsConsent } from '../services/telemetry.js';
import { signOut } from '../services/auth-service.js';
import { optOutOfWixSignIn } from '../services/wix-sign-in.js';

const OVERLAY_ID = 'account-data-overlay';

function overlay() {
    let node = document.getElementById(OVERLAY_ID);
    if (node) return node;

    node = document.createElement('div');
    node.id = OVERLAY_ID;
    node.className = 'modal-overlay';
    node.style.display = 'none';
    node.innerHTML = `
        <div class="modal-content account-modal">
            <button class="modal-close" id="account-data-close" aria-label="Close">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M6 18L18 6M6 6l12 12" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
            </button>
            <h2>Your data</h2>
            <p class="account-intro">What we store and why is set out in the
                <a href="#/privacy" data-account-close>privacy notice</a>.</p>

            <section class="account-section">
                <h3>Download a copy</h3>
                <p>Your profile, designs and their version history, votes, and any reports you filed.</p>
                <button class="review-btn review-approve" id="account-export">Download JSON</button>
            </section>

            <section class="account-section">
                <h3>Anonymous usage counts</h3>
                <p id="account-consent-state"></p>
                <button class="review-btn" id="account-consent-toggle"></button>
            </section>

            <section class="account-section account-danger">
                <h3>Delete your account</h3>
                <p>Removes your account, profile, votes and reports. Designs you published
                   stay in Community with your name removed, so other people's copies and
                   votes are not destroyed. This cannot be undone.</p>
                <button class="review-btn review-reject" id="account-delete">Delete my account</button>
            </section>
        </div>`;
    document.body.appendChild(node);

    node.querySelector('#account-data-close').addEventListener('click', close);
    node.addEventListener('click', (e) => {
        // The notice is a route, so following it has to shut the modal.
        if (e.target === node || e.target.closest('[data-account-close]')) close();
    });

    node.querySelector('#account-export').addEventListener('click', downloadExport);
    node.querySelector('#account-consent-toggle').addEventListener('click', toggleConsent);
    node.querySelector('#account-delete').addEventListener('click', confirmDelete);

    return node;
}

function close() {
    const node = document.getElementById(OVERLAY_ID);
    if (node) node.style.display = 'none';
}

function renderConsent() {
    const state = document.getElementById('account-consent-state');
    const button = document.getElementById('account-consent-toggle');
    if (!state || !button) return;

    const granted = getAnalyticsConsent() === 'granted';
    state.textContent = granted
        ? 'On: page views are counted against a random session id, with no adverts or third parties.'
        : 'Off: no usage events are recorded. Crash reports are unaffected.';
    button.textContent = granted ? 'Turn off' : 'Turn on';
}

function toggleConsent() {
    setAnalyticsConsent(getAnalyticsConsent() !== 'granted');
    renderConsent();
}

async function downloadExport() {
    const button = document.getElementById('account-export');
    button.disabled = true;
    button.textContent = 'Preparing…';

    try {
        const bundle = await exportMyData();
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `phoenix-my-data-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        URL.revokeObjectURL(url);
    } catch (err) {
        alert('Could not prepare your data: ' + escapeHtml(err.message));
    }

    button.disabled = false;
    button.textContent = 'Download JSON';
}

async function confirmDelete() {
    if (!confirm('Delete your account? Your designs stay published without your name, and everything else is removed.')) return;
    // Deliberately awkward: this is the one action in the app with no undo.
    if (prompt('Type DELETE to confirm.') !== 'DELETE') return;

    const button = document.getElementById('account-delete');
    button.disabled = true;
    button.textContent = 'Deleting…';

    try {
        await deleteMyAccount();
        close();
        alert('Your account has been deleted.');
        optOutOfWixSignIn();
        await signOut();
        location.reload();
    } catch (err) {
        button.disabled = false;
        button.textContent = 'Delete my account';
        alert('Could not delete your account: ' + err.message);
    }
}

export function openAccountData() {
    const node = overlay();
    node.style.display = 'flex';
    renderConsent();
}
