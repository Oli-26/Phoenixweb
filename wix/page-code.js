// Wix site code: goes in the code panel of the page that embeds Phoenix (see wix/README.md).
//
// Tells the Phoenix frame who is logged in to the Wix site. Phoenix says hello with
// a nonce when it loads; we answer with a signed token for the current member, or
// loggedIn: false, and again whenever the member logs in or out.

import { authentication, currentMember } from 'wix-members-frontend';
import { getPhoenixSignInToken } from 'backend/phoenix-sign-in.web';

// The ID of the HTML iframe element showing Phoenix (Properties panel, without the #).
const PHOENIX_ELEMENT_ID = 'phoenixApp';

$w.onReady(() => {
    const phoenix = $w(`#${PHOENIX_ELEMENT_ID}`);
    let nonce = null;

    async function sendStatus() {
        // Phoenix has not loaded yet; its hello will ask.
        if (!nonce) return;
        const member = await currentMember.getMember();
        if (!member) {
            phoenix.postMessage({ type: 'phoenix-wix-auth', loggedIn: false });
            return;
        }
        try {
            const token = await getPhoenixSignInToken(nonce);
            phoenix.postMessage({ type: 'phoenix-wix-auth', loggedIn: true, token });
        } catch (err) {
            console.error('Phoenix sign-in failed:', err);
            phoenix.postMessage({ type: 'phoenix-wix-auth', loggedIn: false });
        }
    }

    phoenix.onMessage(async (event) => {
        const data = event.data;
        if (!data || typeof data !== 'object') return;

        if (data.type === 'phoenix-wix-hello' && typeof data.nonce === 'string') {
            nonce = data.nonce;
            sendStatus();
        } else if (data.type === 'phoenix-wix-sign-in') {
            // The Sign in button inside Phoenix. A successful login fires onLogin below.
            if (await currentMember.getMember()) sendStatus();
            else authentication.promptLogin().catch(() => sendStatus());
        }
    });

    authentication.onLogin(() => sendStatus());
    authentication.onLogout(() => phoenix.postMessage({ type: 'phoenix-wix-auth', loggedIn: false }));
});
