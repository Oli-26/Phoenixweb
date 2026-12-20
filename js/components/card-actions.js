import { renderAbilityCard, scaleAbilityPages } from './ability-card.js';
import { renderMobCard } from './mob-card.js';

let htmlToImage = null;

function loadHtmlToImage() {
    htmlToImage ||= import('https://esm.sh/html-to-image@1.11.11').catch(err => {
        htmlToImage = null;
        throw err;
    });
    return htmlToImage;
}

function ensurePrintContainer() {
    let container = document.getElementById('print-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'print-container';
        container.className = 'print-container';
        document.body.appendChild(container);
    }
    return container;
}

// iOS WebKit (every iOS browser) prints the top-level page, which is the Wix host
// when the app is framed, and its print() returns before the page is captured, so
// the in-page swap to the print container is undone too early. iOS prints from a
// window of its own instead. iPadOS reports itself as a Mac.
const PRINTS_FROM_OWN_WINDOW = /iP(hone|ad|od)/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function printBlock(cardHtml) {
    const block = document.createElement('div');
    block.className = 'print-card-block';
    block.innerHTML = cardHtml;
    return block;
}

function printInPage(blocks) {
    const container = ensurePrintContainer();
    container.replaceChildren(...blocks);

    document.body.classList.add('printing-cards');

    requestAnimationFrame(() => {
        scaleAbilityPages();
        requestAnimationFrame(() => {
            window.print();
            document.body.classList.remove('printing-cards');
            container.innerHTML = '';
        });
    });
}

// Must run inside the click handler, or the window counts as an unrequested popup.
function printInWindow(blocks) {
    const win = window.open('', '_blank');
    if (!win) return false;

    const doc = win.document;
    doc.open();
    doc.write(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body class="printing-cards print-window">
<div class="print-window-bar">
<button type="button" class="modal-action-btn print-card-btn" data-action="print">Print</button>
<button type="button" class="modal-action-btn" data-action="close">Close</button>
</div>
<div class="print-container"></div>
</body></html>`);
    doc.close();
    doc.title = document.title;

    const sheetsLoaded = [...document.querySelectorAll('link[rel="stylesheet"]')].map(source => {
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = source.href;
        const loaded = new Promise(resolve => {
            link.addEventListener('load', resolve, { once: true });
            link.addEventListener('error', resolve, { once: true });
        });
        doc.head.appendChild(link);
        return loaded;
    });

    doc.querySelector('.print-container').append(...blocks.map(block => doc.importNode(block, true)));
    doc.querySelector('[data-action="print"]').addEventListener('click', () => win.print());
    doc.querySelector('[data-action="close"]').addEventListener('click', () => win.close());

    Promise.all(sheetsLoaded)
        .then(() => {
            // Font files only start loading once text using them is laid out.
            void doc.body.offsetHeight;
            return doc.fonts.ready;
        })
        .then(() => win.print());
    return true;
}

export function printCards(blocks) {
    if (PRINTS_FROM_OWN_WINDOW && printInWindow(blocks)) return;
    printInPage(blocks);
}

export function printSingleCard(type, itemData, world, widthClass) {
    let block;
    if (type === 'ability') {
        block = printBlock(renderAbilityCard(itemData));
    } else {
        block = printBlock(renderMobCard(itemData, world));
        if (widthClass) {
            const cardWrapper = block.querySelector('.mob-card-wrapper');
            if (cardWrapper) cardWrapper.classList.add(widthClass);
        }
    }
    printCards([block]);
}

export async function saveCardAsImage(mob, btn) {
    const cardEl = document.querySelector('.mob-card');
    if (!cardEl) return;

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Capturing...';
    }

    try {
        const { toPng } = await loadHtmlToImage();
        await document.fonts.ready;
        const dataUrl = await toPng(cardEl, { pixelRatio: 2, cacheBust: true });

        const link = document.createElement('a');
        link.download = `${(mob.data.name || 'mob').replace(/[^a-z0-9]/gi, '_')}.png`;
        link.href = dataUrl;
        link.click();
    } catch (err) {
        alert('Failed to capture image: ' + err.message);
    }

    if (btn) {
        btn.disabled = false;
        btn.innerHTML = saveImageBtnInner();
    }
}

function saveImageBtnInner() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="8.5" cy="8.5" r="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        <polyline points="21 15 16 10 5 21" stroke-linecap="round" stroke-linejoin="round"/>
    </svg> Save as Image`;
}

export function renderCardActionButtons(type) {
    let html = '<div class="modal-action-buttons">';

    if (type === 'mob') {
        html += `<div class="mob-width-toggle" role="group" aria-label="Card width">
            <button data-mob-width="mob-width-narrow" title="Narrow (fits 2 per page)">Narrow</button>
            <button data-mob-width="mob-width-standard" class="active" title="Standard">Standard</button>
            <button data-mob-width="mob-width-wide" title="Wide (full page)">Wide</button>
        </div>`;
    }

    html += `<button class="modal-action-btn print-card-btn" data-print-type="${type}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
            <polyline points="6 9 6 2 18 2 18 9" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2" stroke-linecap="round" stroke-linejoin="round"/>
            <rect x="6" y="14" width="12" height="8" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        Print
    </button>`;

    if (type === 'mob') {
        html += `<button class="modal-action-btn save-image-btn">${saveImageBtnInner()}</button>`;
    }

    html += '</div>';
    return html;
}

const WIDTH_CLASSES = ['mob-width-narrow', 'mob-width-standard', 'mob-width-wide'];

function applyMobWidth(container, widthClass) {
    const cardWrapper = container.querySelector('.mob-card-wrapper');
    if (!cardWrapper) return;
    WIDTH_CLASSES.forEach(c => cardWrapper.classList.remove(c));
    cardWrapper.classList.add(widthClass);
}

function getActiveMobWidth(container) {
    const activeBtn = container.querySelector('.mob-width-toggle button.active');
    return activeBtn?.dataset.mobWidth || 'mob-width-standard';
}

export function attachCardActionEvents(container, type, itemData, world) {
    if (type === 'mob') {
        applyMobWidth(container, 'mob-width-standard');

        container.querySelectorAll('.mob-width-toggle button').forEach(btn => {
            btn.addEventListener('click', () => {
                container.querySelectorAll('.mob-width-toggle button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                applyMobWidth(container, btn.dataset.mobWidth);
            });
        });
    }

    const printBtn = container.querySelector('.print-card-btn');
    if (printBtn) {
        printBtn.addEventListener('click', () => {
            const widthClass = type === 'mob' ? getActiveMobWidth(container) : null;
            printSingleCard(type, itemData, world, widthClass);
        });
    }

    if (type === 'mob') {
        const imgBtn = container.querySelector('.save-image-btn');
        if (imgBtn) {
            imgBtn.addEventListener('click', () => saveCardAsImage(itemData, imgBtn));
        }
    }
}
