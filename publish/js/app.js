import { loadAbilities } from './services/ability-service.js';
import { loadMobs } from './services/mob-service.js';
import * as browser from './pages/browser.js';
import * as library from './pages/library.js';
import * as mobBrowser from './pages/mob-browser.js';
import * as community from './pages/community.js';
import * as review from './pages/review.js';
import * as privacy from './pages/privacy.js';
import { initNavbar } from './components/navbar.js';
import { initAuth } from './services/auth-service.js';
import { initWixSignIn } from './services/wix-sign-in.js';
import { initTelemetry } from './services/telemetry.js';
import { loadSettings } from './services/settings-service.js';
import { initLibrarySync, syncNow, resetSyncState } from './services/library-sync.js';
import { onAuthChange } from './services/auth-service.js';
import { escapeHtml } from './utils/sanitize.js';

const routes = {
    '/': browser,
    '/library': library,
    '/community': community,
    '/review': review,
    // The review page grew into the whole staff panel; both paths still work.
    '/admin': review,
    '/privacy': privacy,
    '/barbarus': {
        render: () => mobBrowser.render('barbarus'),
        init: () => mobBrowser.init('barbarus')
    },
    '/rifts': {
        render: () => mobBrowser.render('rifts'),
        init: () => mobBrowser.init('rifts')
    },
    '/city': {
        render: () => mobBrowser.render('city'),
        init: () => mobBrowser.init('city')
    }
};

// A full or disabled local store used to fail silently and lose the card. It
// still cannot be saved here, but with the account copy it is not lost.
function warnOnStorageError() {
    window.addEventListener('phoenix-storage-error', (event) => {
        if (document.querySelector('.app-notice.storage-warning')) return;

        const banner = document.createElement('div');
        banner.className = 'app-notice storage-warning';
        banner.innerHTML = `<span>${event.detail?.full
            ? 'This browser\'s storage is full, so changes may not be kept on this device.'
            : 'This browser is blocking local storage, so changes may not be kept on this device.'}
            Signed in, your cards are still saved to your account.</span>
            <button class="app-notice-close" aria-label="Dismiss">&times;</button>`;
        banner.querySelector('.app-notice-close').addEventListener('click', () => banner.remove());
        document.body.prepend(banner);
    }, { once: true });
}

// A short message an owner can put up from the admin panel (an outage, a
// content freeze) without a deploy.
async function showNotice() {
    const { notice } = await loadSettings();
    if (!notice) return;

    const banner = document.createElement('div');
    banner.className = 'app-notice';
    banner.innerHTML = `<span>${escapeHtml(notice)}</span>
        <button class="app-notice-close" aria-label="Dismiss">&times;</button>`;
    banner.querySelector('.app-notice-close').addEventListener('click', () => banner.remove());
    document.body.prepend(banner);
}

function getRoute() {
    const hash = location.hash.replace('#', '') || '/';
    return hash;
}

function navigate() {
    const path = getRoute();
    const page = routes[path] || routes['/'];
    const app = document.getElementById('app');
    app.innerHTML = page.render();
    page.init();
    initNavbar();
}

async function start() {
    await Promise.all([
        loadAbilities(),
        loadMobs('barbarus'),
        loadMobs('rifts'),
        loadMobs('city')
    ]);
    navigate();
    window.addEventListener('hashchange', navigate);

    // Non-blocking: the app is fully usable signed-out, so auth must never gate startup.
    initAuth()
        .catch(err => console.warn('Auth init failed:', err.message))
        .then(initWixSignIn);

    // Also non-blocking, and silent on failure: see js/services/telemetry.js.
    initTelemetry();

    // The library keeps working from local storage whatever the network does;
    // this only mirrors it to the account behind the scenes.
    initLibrarySync();
    onAuthChange(user => {
        if (user) syncNow().catch(err => console.warn('Library sync failed:', err.message));
        else resetSyncState();
    });

    warnOnStorageError();

    showNotice();

    // Global Escape key to close modals. Overlays share a z-index, so the last
    // visible one in DOM order is the one painted on top — close that, not the
    // card sitting underneath it.
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;

        const overlays = [...document.querySelectorAll('.modal-overlay')].filter(
            o => o.style.display !== 'none' && o.style.display !== ''
        );
        const top = overlays[overlays.length - 1];
        if (top) top.style.display = 'none';
    });
}

start();
