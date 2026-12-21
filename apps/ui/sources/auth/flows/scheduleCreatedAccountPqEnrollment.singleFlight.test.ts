import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { AccountRecipientKeyUnavailableResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';

import { scheduleCreatedAccountPqEnrollment } from './scheduleCreatedAccountPqEnrollment';

function makeToken(accountId: string, sid: string): string {
    return `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({
        sub: accountId,
        sid,
        exp: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS,
        tokenEpoch: 0,
        provenance: { v: 2, kind: 'account', authority: 'present_user', evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] },
    })), 'base64url')}.signature`;
}

it('deduplicates concurrent scheduleCreatedAccountPqEnrollment calls for the same Home and token, and allows retry after settlement', async () => {
    const accountId = 'single-flight-account';
    const homeId = 'srv_single_flight_home';
    const secret = encodeBase64(new Uint8Array(32).fill(9), 'base64url');
    const credentials = { token: makeToken(accountId, 'sign-in-1'), secret };

    const gate = createDeferred<void>();
    const operations: string[] = [];
    const server = createServer(async (request, response) => {
        if (request.method !== 'PATCH' || request.url !== '/v1/account/encryption') {
            response.writeHead(404).end();
            return;
        }
        let body = '';
        for await (const chunk of request) body += String(chunk);
        const parsed = JSON.parse(body) as { operation?: string };
        operations.push(String(parsed.operation ?? 'unknown'));
        await gate.promise;
        // Settle cleanly with a typed 409 so the test stays fast and exercises retry-after-settlement below.
        const reply = AccountRecipientKeyUnavailableResponseSchema.parse({
            error: 'recipient_key_unavailable',
            reason: 'encryption_inconsistent',
        });
        response.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected a loopback HTTP address');
        const homeUrl = `http://127.0.0.1:${address.port}`;
        const { id: serverId } = await upsertAndActivateServer({ serverUrl: homeUrl });
        expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId }, credentials)).toBe(true);

        const home = { canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId, serverIdentityId: homeId };
        let closeCount = 0;
        const settled = createDeferred<void>();
        const acquireTransport = async () => ({
            transport: { runtimeOrigin: homeUrl },
            close: async () => {
                closeCount += 1;
                if (closeCount === 1) settled.resolve();
            },
        });

        // Two overlapping callers (executeHomeAuthentication + syncEngine.restore) for the same (homeId, token).
        scheduleCreatedAccountPqEnrollment(home, credentials.token, acquireTransport);
        scheduleCreatedAccountPqEnrollment(home, credentials.token, acquireTransport);

        await vi.waitFor(() => expect(operations.length).toBeGreaterThanOrEqual(1));
        // Give any duplicate caller a chance to arrive at the server before releasing the gate.
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(operations, 'in-flight prepare_pq_enrollment PATCH count for two concurrent callers').toEqual(['prepare_pq_enrollment']);

        gate.resolve();
        await settled.promise;
        await new Promise(resolve => setTimeout(resolve, 25));

        // After the failed first attempt settles, a later retry for the same (homeId, token) must still run (no stale cache).
        const retrySettled = createDeferred<void>();
        scheduleCreatedAccountPqEnrollment(home, credentials.token, async () => ({
            transport: { runtimeOrigin: homeUrl },
            close: async () => { retrySettled.resolve(); },
        }));
        await retrySettled.promise;
        expect(operations, 'retry after settlement runs once more').toEqual(['prepare_pq_enrollment', 'prepare_pq_enrollment']);
    } finally {
        gate.resolve();
        server.close();
        server.closeAllConnections();
        info.mockRestore();
        retirePresentationNotice();
    }
});
