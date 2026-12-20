#!/usr/bin/env node
// One-off: make the Ed25519 key pair for Wix sign-in (see wix/README.md).
//
//   node scripts/wix-sign-in-keygen.mjs
//
// Private half -> Wix Secrets Manager as PHOENIX_SIGN_IN_PRIVATE_KEY.
// Public half  -> Supabase function secret WIX_SIGN_IN_PUBLIC_KEY.
// Both are single-line base64 so they paste cleanly. Never commit the private one;
// whoever holds it can sign in as any Wix member.
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');

console.log('PHOENIX_SIGN_IN_PRIVATE_KEY (Wix Secrets Manager):');
console.log(privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'));
console.log();
console.log('WIX_SIGN_IN_PUBLIC_KEY (Supabase secret):');
console.log(publicKey.export({ format: 'der', type: 'spki' }).toString('base64'));
