// The privacy notice.
//
// Retention periods, the contact details and whether analytics are running at
// all are read from app_settings rather than typed into the copy, so an owner
// changing a setting cannot leave the notice describing something the site no
// longer does.

import { renderNavbar } from '../components/navbar.js';
import { escapeHtml } from '../utils/sanitize.js';
import { loadSettings, getSettingsSync } from '../services/settings-service.js';
import { getAnalyticsConsent, setAnalyticsConsent } from '../services/telemetry.js';

export function render() {
    return `
    ${renderNavbar()}
    <div class="container privacy-page" id="privacy-page">
        ${renderNotice(getSettingsSync())}
    </div>`;
}

function days(value, fallback) {
    const number = Number(value ?? fallback);
    return `${number} day${number === 1 ? '' : 's'}`;
}

function renderNotice(settings) {
    // Both halves have a real fallback: an unfilled setting must not turn into a
    // sentence that says nothing ("this site is run by the person who runs it").
    const who = settings.privacy_controller
        ? `Phoenix is run by ${escapeHtml(settings.privacy_controller)}, who decides what is
           stored here and is responsible for it.`
        : `Phoenix is run by a private individual, who decides what is stored here and is
           responsible for it. Their name is not published on this page.`;

    const contact = settings.privacy_contact
        ? `<a href="mailto:${escapeHtml(settings.privacy_contact)}">${escapeHtml(settings.privacy_contact)}</a>`
        : 'them directly (no contact address has been published here yet)';

    return `
    <div class="browser-header">
        <h1>Privacy notice</h1>
        <p class="subtitle">What this site stores about you, why, and for how long.</p>
    </div>

    <section class="privacy-section">
        <h2>Who is responsible</h2>
        <p>${who}</p>
        <p>For anything on this page (a copy of your data, a correction, a deletion, or a
           complaint), contact ${contact}.</p>
    </section>

    <section class="privacy-section">
        <h2>What is stored, and why</h2>
        <dl class="privacy-list">
            <dt>Your saved library</dt>
            <dd>Signed out, it stays in your own browser (local storage) and clearing your
                browser data deletes it for good. Signed in, your custom cards and how you have
                organised them are also saved to your account so they follow you between
                devices. It is private to you, not readable by moderators, and deleted with your
                account.</dd>

            <dt>Your account</dt>
            <dd>If you sign in with Google we store your account id, the email address and
                display name Google gives us, and when you joined. If you sign in through the
                Wix site's member login we store your Wix member id, your member name, and your
                email address if Wix has verified it. This is what lets you publish and keeps
                your designs attached to you.</dd>

            <dt>Designs you publish</dt>
            <dd>The design itself, its edit history, and who submitted it, so it can be reviewed,
                shown in Community, and credited. Reviews record which moderator decided and why.</dd>

            <dt>Votes and reports</dt>
            <dd>Your votes are stored against your account but shown to everyone only as a total.
                Reports are visible to moderators, including what you wrote.</dd>

            <dt>Crash reports</dt>
            <dd>When something breaks, the error message, the page it happened on, the build
                version, a random session id and your browser family (for example "Firefox 128",
                not the full identifying string). We keep these because a site nobody can debug
                is a site that stays broken.</dd>

            <dt>Usage counts${settings.analytics_enabled ? '' : ' (currently switched off)'}</dt>
            <dd>Only if you agree: which pages get opened, against a random session id.
                No adverts, no third-party trackers, no profiling.</dd>

            <dt>Staff actions</dt>
            <dd>Moderation decisions, role changes and lookups of the user list are logged with
                the staff member who did them, so those powers can be accounted for.</dd>
        </dl>
    </section>

    <section class="privacy-section">
        <h2>How long it is kept</h2>
        <ul>
            <li>Usage counts: ${days(settings.analytics_retention_days, 180)}.</li>
            <li>Crash reports: ${days(settings.errors_retention_days, 90)}.</li>
            <li>Staff action log: ${days(settings.audit_retention_days, 730)}.</li>
            <li>Your account and designs: until you delete your account.</li>
        </ul>
        <p>Anything past its window is deleted automatically.</p>
    </section>

    <section class="privacy-section">
        <h2>Who can see what</h2>
        <p>Other players see published designs and their vote totals, but never your email, and
           never who voted. Moderators see the review queue and reports. Only admins can see
           email addresses, and every time one of them opens the user list it is logged.</p>
    </section>

    <section class="privacy-section">
        <h2>Who else processes it</h2>
        <ul>
            <li><strong>Supabase</strong>: database, authentication and hosting of everything above.</li>
            <li><strong>Netlify</strong>: serves the site itself.</li>
            <li><strong>Google</strong>: only if you choose to sign in with it; they tell us your
                email and display name.</li>
            <li><strong>Wix</strong>: hosts the site Phoenix is embedded in. Only if you sign in
                through its member login, it tells us your member id, name and email.</li>
            <li><strong>Google Fonts</strong>: the two typefaces are fetched from Google's servers
                when a page loads.</li>
        </ul>
    </section>

    <section class="privacy-section">
        <h2>What is kept on your device</h2>
        <p>Your library, folders and favourites; your sign-in session; a cached copy of the
           creature and ability catalogue so the site still works offline; your answer to the
           usage-counts question; and a random session id if you said yes to that. No advertising
           or cross-site cookies.</p>
    </section>

    <section class="privacy-section">
        <h2>Your choices</h2>
        <p>Signed in, <strong>Your data</strong> in the account menu will download everything we
           hold about you, or delete your account. Deleting removes your account, profile, votes
           and reports; designs you published stay in Community with your name removed, so other
           people's copies and votes are not destroyed.</p>
        <p class="privacy-consent-row">
            Usage counts are currently
            <strong id="privacy-consent-state">${getAnalyticsConsent() === 'granted' ? 'on' : 'off'}</strong>.
            <button class="review-btn" id="privacy-consent-toggle">
                ${getAnalyticsConsent() === 'granted' ? 'Turn off' : 'Turn on'}
            </button>
        </p>
        <p>You can also ask us to correct anything, to stop using your data, or complain to your
           data protection authority.</p>
    </section>`;
}

export function init() {
    // Rendered from the cached settings first so the page never blanks, then
    // refreshed once the live values arrive.
    loadSettings().then(settings => {
        const page = document.getElementById('privacy-page');
        if (page) {
            page.innerHTML = renderNotice(settings);
            bindConsent();
        }
    });

    bindConsent();
}

function bindConsent() {
    document.getElementById('privacy-consent-toggle')?.addEventListener('click', () => {
        const granted = getAnalyticsConsent() !== 'granted';
        setAnalyticsConsent(granted);

        const state = document.getElementById('privacy-consent-state');
        const button = document.getElementById('privacy-consent-toggle');
        if (state) state.textContent = granted ? 'on' : 'off';
        if (button) button.textContent = granted ? 'Turn off' : 'Turn on';
    });
}
