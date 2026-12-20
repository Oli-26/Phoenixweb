// Host-page embedding (Wix). Three jobs:
//
//   1. Report content height so the host can size the iframe to the whole page.
//      With the frame that tall the app never scrolls itself, so the visitor
//      gets one scrollbar (the host's) instead of two.
//   2. Once the host acknowledges, switch the app into embedded mode (layout
//      that assumes the frame is as tall as the document).
//   3. Whenever the app is framed at all, track the slice of the frame the
//      visitor can actually see and publish it as --embed-view-y / --embed-view-h.
//      A frame taller than the host's window (or sized to the whole document)
//      would otherwise centre modals and pin the consent bar off screen.
//
// The visible slice comes from IntersectionObservers on strips tiling the
// frame: intersection rects are clipped by every ancestor frame's viewport, so
// this reports the host's scroll position without any cross-origin access.

const ACK = 'phoenix-embed-ack';

// A strip only reports while it straddles an edge of the visible slice (its
// ratio is stuck at 0 or 1 otherwise), so strips must be shorter than any
// plausible slice. Resolution is STRIP / STEPS layout px.
const STRIP = 64;
const STEPS = 16;

// The app renders zoomed (see --app-zoom). scrollHeight and friends are in
// unzoomed layout px; the host frame is sized in visual px.
function appZoom() {
    const value = parseFloat(getComputedStyle(document.documentElement).zoom);
    return value > 0 ? value : 1;
}

let embedded = false;
let lastHeight = 0;

function contentHeight() {
    return Math.ceil(document.documentElement.scrollHeight);
}

function postHeight() {
    const height = contentHeight();
    if (height === lastHeight) return;
    lastHeight = height;
    parent.postMessage({ type: 'phoenix-height', height: Math.ceil(height * appZoom()) }, '*');
}

let bandTop = null;
let bandHeight = null;

function setVisibleBand(top, height) {
    top = Math.round(top);
    height = Math.round(height);
    if (top === bandTop && height === bandHeight) return;
    bandTop = top;
    bandHeight = height;
    const style = document.documentElement.style;
    style.setProperty('--embed-view-y', `${top}px`);
    style.setProperty('--embed-view-h', `${height}px`);
}

function trackVisibleBand() {
    const tiles = document.createElement('div');
    tiles.setAttribute('aria-hidden', 'true');
    Object.assign(tiles.style, {
        position: 'fixed',
        inset: '0',
        overflow: 'hidden',
        opacity: '0',
        pointerEvents: 'none',
        zIndex: '-1',
    });
    document.body.appendChild(tiles);

    // Strip index -> its visible part, in the strip's own layout px.
    const visible = new Map();

    const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const index = Number(entry.target.dataset.strip);
            const box = entry.boundingClientRect;
            if (!entry.isIntersecting || !box.height) {
                visible.delete(index);
                continue;
            }
            // Whether rects include the app zoom varies by browser, so scale
            // by the strip's measured height rather than assume.
            const clip = entry.intersectionRect;
            const scale = STRIP / box.height;
            const origin = index * STRIP;
            visible.set(index, [
                origin + (clip.top - box.top) * scale,
                origin + (clip.bottom - box.top) * scale,
            ]);
        }
        if (!visible.size) return;
        let top = Infinity;
        let bottom = -Infinity;
        for (const [stripTop, stripBottom] of visible.values()) {
            top = Math.min(top, stripTop);
            bottom = Math.max(bottom, stripBottom);
        }
        setVisibleBand(top, bottom - top);
    }, { threshold: Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS) });

    // The tiles follow the frame's viewport, which grows when the host resizes
    // the frame to fit the content.
    function syncStrips() {
        const needed = Math.ceil(tiles.clientHeight / STRIP);
        while (tiles.children.length < needed) {
            const index = tiles.children.length;
            const strip = document.createElement('div');
            strip.dataset.strip = index;
            Object.assign(strip.style, {
                position: 'absolute',
                left: '0',
                right: '0',
                top: `${index * STRIP}px`,
                height: `${STRIP}px`,
            });
            tiles.appendChild(strip);
            observer.observe(strip);
        }
        while (tiles.children.length > needed) {
            const strip = tiles.lastElementChild;
            observer.unobserve(strip);
            visible.delete(Number(strip.dataset.strip));
            strip.remove();
        }
    }

    syncStrips();
    window.addEventListener('resize', syncStrips);
}

function enableEmbeddedMode() {
    if (embedded) return;
    embedded = true;
    document.documentElement.classList.add('is-embedded');
    // Dropping the app's own scrolling changes the layout height.
    requestAnimationFrame(postHeight);
}

if (window.top !== window && window.IntersectionObserver) {
    document.documentElement.classList.add('is-framed');
    trackVisibleBand();
}

window.addEventListener('message', (event) => {
    if (event.data && event.data.type === ACK) enableEmbeddedMode();
});

window.addEventListener('load', postHeight);
window.addEventListener('resize', postHeight);
window.addEventListener('hashchange', () => setTimeout(postHeight, 50));
if (window.ResizeObserver) {
    new ResizeObserver(postHeight).observe(document.body);
}
postHeight();
