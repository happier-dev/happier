/** @vitest-environment jsdom */
import { it } from 'vitest';

import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';

import { expectColdHomeLaunch } from './coldHomeLaunchTestHarness';

it.each([
    // A saved Account key keeps this sign-in after a 401: the person is asked to sign in again, not signed out.
    { title: 'unauthorized', respond: () => Response.json({ error: 'invalid_token' }, { status: 401 }),
        code: 'unauthorized', action: 'restore', keepsSignIn: true },
    { title: 'access-gateway', respond: () => new Response('<html>Sign in</html>', { status: 401, headers: { 'Content-Type': 'text/html' } }),
        code: 'server_unreachable', action: 'retry' },
    { title: 'forbidden', respond: () => Response.json({ error: 'forbidden' }, { status: 403 }),
        code: 'forbidden', action: 'restore' },
    { title: 'account-readiness', respond: () => Response.json({ error: 'migration-required',
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }, { status: 400 }),
        code: 'encryption_setup_required', action: 'none' },
    { title: 'redirect-refused', respond: () => Object.defineProperty(
        Response.redirect('https://other-home.example.test/', 302), 'type', { value: 'opaqueredirect' }),
        code: 'credential_request_redirect_refused', action: 'none' },
    { title: 'client-upgrade-required', respond: () => Response.json({ error: 'client-upgrade-required',
        requirement: { v: 1, kind: 'account-stored-content', minimumProtocolVersion: 1 } }, { status: 426 }),
        code: 'client-upgrade-required', action: 'update' },
    { title: 'operation-update-required', respond: () => Response.json({ kind: 'update_required',
        operation: 'account-encryption-currentness', component: 'server', reason: 'unsupported-version' }, { status: 409 }),
        code: 'update_required', action: 'update',
        guidanceUrl: 'https://docs.happier.dev/releases/updates#server--self-host-updates' },
    { title: 'credential-retired', respond: () => Response.json({ error: 'credential_scope_retired' }, { status: 401 }),
        code: 'credential_scope_retired', action: 'restore', keepsSignIn: true },
    { title: 'cleared-credential', retire: 'clear', code: 'credential_scope_retired', action: 'restore', signsOut: true },
    { title: 'replaced-credential', retire: 'replace', respond: () => Response.json({ error: 'forbidden' }, { status: 403 }),
        code: 'forbidden', action: 'restore' },
    { title: 'known-outage', retryPending: true, code: 'server_unreachable', action: 'retry' },
    { title: 'rate-limited-currentness', respond: () => Response.json({ error: 'retry_later' }, { status: 429, headers: { 'Retry-After': '30' } }),
        code: 'account-encryption-currentness-unavailable', status: 429, action: 'retry' },
    { title: 'encrypted-on-another-device', tokenOnly: true, respond: () => Response.json(createAccountEncryptionCurrentnessFixtureForCredentials({
        token: createAccountTokenForTests('cold-encrypted-on-another-device-home'), secret: Buffer.alloc(32, 8).toString('base64url') })),
        code: 'account_recovery_sign_in_required', action: 'restore', keepsSignIn: true },
    // The key was replaced on another device: the Home answers, and this device cannot open the Account.
    { title: 'replaced-account-key', respond: () => Response.json(createAccountEncryptionCurrentnessFixtureForCredentials({
        token: createAccountTokenForTests('cold-replaced-account-key-home'), secret: Buffer.alloc(32, 8).toString('base64url') })),
        code: 'encryption-material-unavailable', action: 'none' },
    // 0.2 left keys beside every Account, also one that was never encrypted: the person answers once.
    { title: 'account-not-encrypted', activeKey: true, respond: () => Response.json(createPlainAccountEncryptionCurrentnessFixture()),
        code: 'account_mode_downgrade_unverified', action: 'keep-keys' },
] as const)('shows the owner’s $title verdict and permitted action', async fixture => {
    await expectColdHomeLaunch('home', fixture);
});

it('applies sign-out during a failed cold restore and stops requests with the previous bearer', async () => {
    await expectColdHomeLaunch('home', {
        title: 'sign-out-after-rate-limit', respond: () => Response.json({ error: 'retry_later' },
            { status: 429, headers: { 'Retry-After': '30' } }),
        code: 'account-encryption-currentness-unavailable', status: 429, action: 'retry', signOutDuringRecovery: true,
    });
});

it('replaces an already-open token-only workspace with the Home sign-in action after opt-in', async () => {
    await expectColdHomeLaunch('home', 'token-only-live-opt-in');
});

it('finishes an interrupted first-key setup when the page is reloaded', async () => {
    await expectColdHomeLaunch('home', 'interrupted-first-key');
});
