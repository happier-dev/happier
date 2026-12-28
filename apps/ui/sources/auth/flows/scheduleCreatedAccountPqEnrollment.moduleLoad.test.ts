import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { AccountRecipientKeyUnavailableResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountPqEnrollmentMutationResponseV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { en } from '@/text/translations/en';

import { readAccountPqSelfEnrollment } from './accountPqSelfEnrollment';
import { scheduleCreatedAccountPqEnrollment } from './scheduleCreatedAccountPqEnrollment';

const moduleLoad = vi.hoisted(() => ({ reached: false }));

// Keep the rejected import isolated from the successful enrollment suites.
vi.mock('@noble/post-quantum/ml-dsa.js', () => {
    moduleLoad.reached = true;
    throw new Error('Test ML-DSA module unavailable');
});

it.each([
    { title: 'shows a typed warning when the PQ module rejects after prepare', replaceSignIn: false, refusePrepare: false },
    { title: 'skips the PQ module warning when the sign-in changes after prepare has started', replaceSignIn: true, refusePrepare: false },
    { title: 'shows the typed recipient refusal through the Account encryption notice', replaceSignIn: false, refusePrepare: true },
])('$title', async ({ replaceSignIn, refusePrepare }) => {
    const accountId = 'module-load-account';
    const replacementAccountId = 'replacement-account';
    const homeId = 'srv_module_load_home';
    const recoverySecret = new Uint8Array(32).fill(5);
    const signingKey = deriveEd25519KeyPair(recoverySecret);
    const ed25519Pk = encodeBase64(signingKey.publicKey, 'base64url');
    signingKey.secretKey.fill(0);
    const secret = encodeBase64(recoverySecret, 'base64url');
    recoverySecret.fill(0);
    const bearer = (sid: string, subject = accountId) => `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({
        sub: subject, sid, exp: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, tokenEpoch: 0,
        provenance: { v: 2, kind: 'account', authority: 'present_user', evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] },
    })), 'base64url')}.signature`;
    const original = { token: bearer('original-sign-in'), secret };
    const replacement = { ...original, token: bearer('replacement-sign-in', replacementAccountId) };
    // The real route's “prepares enrollment for the authenticated E2EE Account without changing its keys”
    // case in accountRoutes.encryption.integration.spec.ts asserts these fields on a newly created Account.
    const prepared = AccountPqEnrollmentMutationResponseV1Schema.parse({
        status: 'ready', homeId, accountId, ed25519Pk, predecessorInstallations: [],
    });
    const operations: unknown[] = [];
    let replaceStoredCredential: (() => Promise<boolean>) | undefined;
    let replacementStored = false;
    const server = createServer(async (request, response) => {
        if (request.method !== 'PATCH' || request.url !== '/v1/account/encryption') {
            response.writeHead(404).end();
            return;
        }
        let body = '';
        for await (const chunk of request) body += String(chunk);
        const { operation } = JSON.parse(body);
        operations.push(operation);
        if (operation !== 'prepare_pq_enrollment' || request.headers.authorization !== `Bearer ${original.token}`) {
            response.writeHead(400).end();
            return;
        }
        if (replaceStoredCredential) replacementStored = await replaceStoredCredential();
        const reply = refusePrepare ? AccountRecipientKeyUnavailableResponseSchema.parse({
            error: 'recipient_key_unavailable', reason: 'encryption_inconsistent',
        }) : prepared;
        response.writeHead(refusePrepare ? 409 : 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const closed = createDeferred<void>();
    const close = async () => {
        server.close();
        server.closeAllConnections();
        closed.resolve();
    };
    const info = vi.spyOn(console, 'info');
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected a loopback HTTP address');
        const homeUrl = `http://127.0.0.1:${address.port}`;
        const { id: serverId } = await upsertAndActivateServer({ serverUrl: homeUrl });
        expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId }, original)).toBe(true);
        if (replaceSignIn) {
            expect(resolveAuthCredentialsScopeKey(replacement)).not.toBe(resolveAuthCredentialsScopeKey(original));
            replaceStoredCredential = () => TokenStorage.setCredentialsForServerUrl(
                homeUrl, { serverId, expectedCredentials: original }, replacement,
            );
        }

        scheduleCreatedAccountPqEnrollment(
            { canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId, serverIdentityId: homeId },
            original.token,
            async () => ({ transport: { runtimeOrigin: homeUrl }, close }),
        );
        // A Session waiting on this Account's setup reads that this device is finishing it.
        expect(readAccountPqSelfEnrollment({ serverId, accountId })).toEqual({ status: 'enrolling' });
        expect(readAccountPqSelfEnrollment({ serverId, accountId: replacementAccountId })).toBeNull();

        await closed.promise;
        if (refusePrepare) {
            const tag = '[fireAndForget] auth.createdAccountPqEnrollment';
            await vi.waitFor(() => expect(info.mock.calls.some(([label]) => label === tag)).toBe(true));
            expect(info.mock.calls.filter(([label]) => label === tag)).toEqual([[tag, 'recipient_key_unavailable']]);
        } else {
            expect(moduleLoad.reached).toBe(true);
        }
        expect(operations).toEqual(['prepare_pq_enrollment']);
        await vi.waitFor(() => expect(readAccountPqSelfEnrollment({ serverId, accountId })).toEqual(replaceSignIn ? null : { status: 'failed' }));
        expect(readAccountPqSelfEnrollment({ serverId, accountId: replacementAccountId })).toBeNull();
        expect(replacementStored).toBe(replaceSignIn);
        expect(readPresentationNotices()).toEqual(replaceSignIn ? [] : [
            expect.objectContaining({
                severity: 'warning',
                code: refusePrepare ? 'recipient_key_unavailable' : 'account_pq_module_load_failed',
                message: en.settingsAccount.accountEncryptionSetupModuleLoadFailed,
            }),
        ]);
    } finally {
        info.mockRestore();
        retirePresentationNotice();
        if (server.listening) await close();
    }
});
