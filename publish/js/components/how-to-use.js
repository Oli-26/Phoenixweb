// "How to use" guide for the ability and mob databases: a button under the page
// title that opens the matching text in a popup.

import { renderMarkdown } from '../utils/markdown.js';

const OVERLAY_ID = 'how-to-use-overlay';

const GUIDES = {
    ability: {
        title: 'The Ability Database',
        text: `In order to save your custom ability library, you must be logged in.

The ability database contains all of the abilities we have made and balanced for Phoenix Roleplays and can be used to help you make your characters and to come up with ideas for NPCs and enemies. Abilities can be added to your personal library, allowing you to store and edit them, and some abilities come with additional resources or documentation. Some abilities require other abilities to function, especially abilities that use some kind of unique system or mechanic. If this is the case, this will be mentioned in the ability description, which can be found next to the tags below the ability card.

**Power:** This shows how powerful an ability is on a scale of 1-5. For most roleplays, we recommend abilities with a power of 3 (and that is what most of the abilities here are). However, an ability with a power of 2 or 4 is usually ok, especially if balanced out by another ability. Abilities with a power of 1 or 5 are not suitable for most characters.

**Complexity:** Complexity takes into account how complex an ability is from both a player and a GM perspective, on a scale of 1-5. If you are new to roleplaying or the phoenix system, we recommend starting with abilities with a complexity of 3 or below, although abilities of any complexity can be used in any roleplay.

Our abilities are given tags to help you search and categorise them. Tags can be used to filter abilities by:

- Setting (Barbarus, Rifts and Rivets, and The City)
- Whether they are used by pre-made characters in any Phoenix adventures
- Active and/or Passive
- Upgradable or Non-Upgradable
- What kind of ability they are (e.g. abilities that deal Damage, provide an extra Utility or come with some kind of Setback or downside etc.)
- Whether they involve any kind of unique system/mechanic, such as Vehicle-based abilities, Souls or Runes.`,
    },
    mob: {
        title: 'The Mob Databases',
        text: `In order to save your custom mob libraries, you must be logged in.

The mob databases (of which there is one for each setting) contain all of the NPC and enemy mob sheets created and used in the Phoenix system, and can be used to help you make your own mobs and populate your roleplays with NPCs and enemies. Mobs can be added to your personal library, allowing you to store and edit them, and each mob comes with Supporting Information covering the important aspects of that mob that can be used when editing or balancing that mob (the Supporting Information button can be found below the mob sheet itself).

**Power:** This shows how powerful a mob is on a scale of 1-5, with higher power mobs being much more dangerous and likely to defeat or kill their enemies. This is a broad system, and different mobs can be more or less powerful depending on the capabilities of the players they are facing and how you use them (a group of low-power mobs can be much more dangerous than a single, higher-powered mob).

**Complexity:** Complexity takes into account how complex a mob’s abilities and mechanics are, on a scale of 1-5, as well as how much both the GM and the players need to keep track of when interacting with that mob. If you are new to roleplaying or the phoenix system, we recommend starting with mobs of a lower complexity, although mobs of any complexity can be used in any roleplay.

Our mobs are given tags to help you search and categorise them. Tags can be used to filter mobs by:

- Whether they are present in any pre-made Phoenix adventures.
- What kind of being they are (e.g. Humanoid, Mammal, Construct)
- Where they are found (this can include specific locations or specify if the mob is found over a wide area e.g. Tian, The Pollution Belt, Daeazeme-Wide)
- Whether they belong to any particular groups, species or other common collection that may be relevant (e.g. Gnorge, Aswang, Barbarian, Desert Animal)
- Certain aspects of the mob that may help when searching for suitable mobs (e.g. whether they use Melee or Ranged weapons, whether they have some kind of Instant Kill mechanic etc.).`,
    },
};

export function renderHowToUseButton(kind) {
    return `<button class="how-to-use-btn" data-how-to-use="${kind}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="12" cy="12" r="10"/>
            <path d="M12 16v-4M12 8h.01" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        How to use
    </button>`;
}

function overlay() {
    let node = document.getElementById(OVERLAY_ID);
    if (node) return node;

    node = document.createElement('div');
    node.id = OVERLAY_ID;
    node.className = 'modal-overlay';
    node.style.display = 'none';
    node.innerHTML = `
        <div class="modal-content" style="background: var(--surface, white); padding: 0; max-height: 80vh; max-width: 600px; overflow-y: auto; border-radius: 12px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25); position: relative;">
            <button class="modal-close" aria-label="Close">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M6 18L18 6M6 6l12 12" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
            </button>
            <div class="extra-info-modal">
                <div class="extra-info-header">
                    <h2></h2>
                    <span class="extra-info-subtitle">How to use</span>
                </div>
                <div class="extra-info-body-content"></div>
            </div>
        </div>`;
    const close = () => { node.style.display = 'none'; };
    node.querySelector('.modal-close').addEventListener('click', close);
    node.addEventListener('click', (e) => { if (e.target === node) close(); });
    document.body.appendChild(node);
    return node;
}

function open(kind) {
    const guide = GUIDES[kind];
    if (!guide) return;
    const node = overlay();
    node.querySelector('h2').textContent = guide.title;
    node.querySelector('.extra-info-body-content').innerHTML = renderMarkdown(guide.text);
    node.style.display = 'flex';
    node.querySelector('.modal-content').scrollTop = 0;
}

export function attachHowToUse(root) {
    root.querySelectorAll('[data-how-to-use]').forEach(btn => {
        btn.addEventListener('click', () => open(btn.dataset.howToUse));
    });
}
