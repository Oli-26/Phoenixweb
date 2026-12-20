# Sign in with the Wix site's member accounts

When Phoenix is embedded in the Wix site, a visitor logged in to the Wix site is
signed in to Phoenix automatically. The site header does the logging in and out, so
inside the site Phoenix shows no sign-in of its own and its other account controls
shrink to small links.

## How it works

1. Phoenix loads in the Wix page's HTML iframe element and says hello to the page
   with a random nonce.
2. The page code (`page-code.js`) asks the site backend (`backend/phoenix-sign-in.web.js`)
   for a token. The backend reads the member from Wix's own login session, on Wix's
   servers, and signs a 60-second token (Ed25519) naming them and echoing the nonce.
3. Phoenix checks the message came from the Wix site's origin and carries its own
   nonce, then sends the token to the `wix-login` Supabase Edge Function.
4. The function verifies the signature with the public key, the issuer, audience and
   age, and refuses a token it has seen before. It finds or creates the Phoenix
   account and returns a one-time login code, which Phoenix redeems for a session.

Accounts are matched on the Wix member id. A member whose Wix email is verified
joins the Phoenix account that already has that email (usually a Google sign-in).
A member whose email is not verified gets a separate account with a placeholder
address, because staff roles are granted by email (`user_grants`) and an
unproven address must never carry them.

If the member logs out of Wix, a Phoenix session that came from Wix ends too; a
Google session is left alone and keeps its own Sign out link. Deleting the Phoenix
account sticks: the member is not signed straight back in until they log out of Wix
and back in.

## Setup

### 1. Keys

```sh
node scripts/wix-sign-in-keygen.mjs
```

Prints a private key (for Wix) and a public key (for Supabase), each one line of
base64. Do not commit or share the private key: whoever holds it can sign in as
any member. To rotate, generate a new pair and replace both secrets.

### 2. Supabase

1. Run `supabase/migrations/0013_wix_sign_in.sql` in the SQL editor, like the
   earlier migrations.
2. Add the function secret `WIX_SIGN_IN_PUBLIC_KEY` with the public key
   (Dashboard: Edge Functions > Secrets, or
   `supabase secrets set WIX_SIGN_IN_PUBLIC_KEY=... --project-ref urfhvwzdvpfjgpmcdwrs`).
3. Deploy `supabase/functions/wix-login`, preferably with JWT verification off. The
   signed Wix token is the credential; the gateway check adds nothing, and with it
   on a call made just as a session expires can be refused.

   ```sh
   supabase functions deploy wix-login --no-verify-jwt --project-ref urfhvwzdvpfjgpmcdwrs
   ```

   Or in the Dashboard: Edge Functions > Deploy a new function, name it
   `wix-login`, paste `index.ts`, and turn off "Verify JWT".

### 3. Wix site

1. Turn on Dev Mode (Velo) in the editor.
2. Developer Tools > Secrets Manager: add `PHOENIX_SIGN_IN_PRIVATE_KEY` with the
   private key.
3. In the Backend section of the code sidebar, add a file named
   `phoenix-sign-in.web.js` and paste `backend/phoenix-sign-in.web.js` into it.
4. Phoenix must be shown by URL in an HTML iframe element (Embed > Embed a Site),
   not inside custom HTML code, so the page code can message it directly. Set the
   element's ID to `phoenixApp` in its Properties panel, or change
   `PHOENIX_ELEMENT_ID` at the top of the page code.
5. Paste `page-code.js` into that page's code panel.
6. Publish. Member APIs only partly work in the editor preview, so test on the
   published site.

### 4. Frame height

Wix's page code cannot resize an embed, so `custom-code.html` does it: Phoenix fills
the window below the site header and scrolls inside it, on desktop and phones. It
also pulls the embed up to meet the header's green, closing the white strip Wix
leaves between them on desktop.

1. Site dashboard > Settings > Custom Code (under Advanced) > Add Custom Code.
2. Paste the whole of `custom-code.html` and name it "Phoenix height".
3. Add Code to Pages: Choose specific pages > New Ability Database.
4. Place Code in: Body - end. Code type: Essential (it only sets a size).
5. Apply. It runs on the published site only.

### 5. Phoenix

1. In `js/config.js`, list the Wix site's origins in `WIX_SITE_ORIGINS`: scheme
   and host only, for example `'https://www.example.com'`. Add the
   `https://<account>.wixsite.com` address too if visitors use it.
2. `./sync-publish.sh`, then deploy as usual.

## Checking it

- Smoke test the function with the same headers the app sends (the publishable key
  from `js/config.js`):

  ```sh
  K=sb_publishable_...
  curl -s -X POST https://urfhvwzdvpfjgpmcdwrs.supabase.co/functions/v1/wix-login \
    -H 'content-type: application/json' -H "apikey: $K" -H "Authorization: Bearer $K" \
    -d '{"token":"x"}'
  ```

  It should print `{"error":"invalid_token"}`. `not_configured` means the public
  key secret is missing or wrong. Without the headers, "Missing authorization
  header" just means gateway JWT verification is on: the app still works, but
  turning it off avoids a rare failure when a member's session expires mid-switch.
- Logged in to the Wix site, open the page with Phoenix: within a second or two the
  navbar's account area reads "Privacy  Your data".
- The browser console inside the Phoenix frame says
  `Wix sign-in off: <origin> is not in WIX_SITE_ORIGINS` if step 5 does not match
  the page Phoenix is actually embedded in.
- Edge function errors appear under Edge Functions > wix-login > Logs.

## Things to confirm on the real site

- **Verified emails.** The backend only marks an email verified when the member
  object has `loginEmailVerified === true`. Wix's Velo docs do not list that field,
  so log one member object from the backend to check. If it is missing, every Wix
  member gets their own Phoenix account. That is safe, but they will not join an
  existing Google account with the same email.
- **Email provider.** Sessions are issued through Supabase's magic-link mechanism
  (no email is ever sent). If sign-in fails at the last step, check that the Email
  provider is enabled under Authentication > Providers.
