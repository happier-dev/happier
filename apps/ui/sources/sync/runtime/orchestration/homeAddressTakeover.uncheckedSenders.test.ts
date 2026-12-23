import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANSWERS, createAddressTakeoverHarness, credentials, HOME } from '@/dev/testkit/harness/addressTakeoverHarness';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const takeover = await createAddressTakeoverHarness();
const serverRuntime = await import('@/sync/domains/server/serverRuntime');
const { prepareSessionOrganizationDisplayEnvelope } =
    await import('@/sync/ops/sessionOrganization/sessionOrganizationDisplayEnvelope');
const { createServerFetchAtEndpoint, ServerFetchWriteTimeoutError } = await import('@/sync/http/client');
const { apiSocket } = await import('@/sync/api/session/apiSocket');

describe('senders that used a saved plain-HTTP address without its check', () => {
    beforeEach(takeover.prepare);
    afterEach(async () => { apiSocket.disconnect(); await takeover.dispose(); });

    it.each(ANSWERS)('checks the Home before a label write reads the Account mode (%s answers)', async (answers) => {
        const { address, machine } = await takeover.saveHome(answers);
        const outcome = await prepareSessionOrganizationDisplayEnvelope({
            credentials, serverId: HOME, serverUrl: address, value: { color: 'blue' },
        }).catch((error: unknown) => error);
        if (answers === 'the Home') {
            expect(outcome).toEqual({ t: 'plain', v: { color: 'blue' } });
            return;
        }
        expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
        expect(outcome).toBeInstanceOf(Error);
    });

    it.each(ANSWERS)('checks a Home without an open connection before any signed request (%s answers)', async (answers) => {
        // Right after a page load, or for a Home that is not in focus, nothing watches the address yet.
        const { address, machine } = await takeover.saveHome(answers);
        const outcome = await createServerFetchAtEndpoint({ endpointUrl: address, serverId: HOME, credentials })('/v1/account/profile', undefined, { retry: 'none' })
            .then(({ status }) => status, (error: unknown) => error);
        if (answers === 'the Home') {
            expect(outcome).toBe(200);
            expect(machine.requestedPaths()).toEqual(['/v1/features', '/v1/account/profile']);
            return;
        }
        expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
        expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
    });

    it.each(['POST', 'GET'])('reports a deadline that ends while the App still asks who answers as a timeout (%s)', async (method) => {
        const { address, machine } = await takeover.saveHome('the Home');
        await machine.close();
        const received: string[] = [];
        const silent = createServer((request) => { received.push(request.url ?? ''); });
        await new Promise<void>((resolve) => silent.listen(Number(new URL(address).port), '127.0.0.1', resolve));
        try {
            await expect(createServerFetchAtEndpoint({ endpointUrl: address, serverId: HOME, credentials })(
                '/v1/account/profile', { method }, { retry: 'none', timeoutMs: 400 })).rejects.toBeInstanceOf(ServerFetchWriteTimeoutError);
            expect([...new Set(received)]).toEqual(['/v1/features']);
        } finally {
            silent.closeAllConnections();
            await new Promise<void>((resolve) => silent.close(() => resolve()));
        }
    });

    it('does not resume the focused socket at an address withdrawn while it was disconnected', async () => {
        const { address, machine } = await takeover.saveHome('another machine', { focused: true });
        const target = serverRuntime.captureActiveServerRuntimeTarget();
        const leaseId = 'selected-before-the-takeover';
        expect(serverRuntime.publishActiveServerRuntimeOrigin({ target, leaseId, runtimeOrigin: address, carrier: 'https' })).toBe(true);
        const { generation } = serverRuntime.getActiveServerSnapshot();
        apiSocket.initialize({ endpoint: address, token: credentials.token, credentials, serverId: HOME, generation,
            runtimeOrigin: address, carrier: 'https' }, null);
        apiSocket.disconnect();
        // Traffic of the still-selected address settles before the withdrawal under test.
        await new Promise((resolve) => setTimeout(resolve, 250));
        const before = machine.requestedPaths().length;
        expect(serverRuntime.releaseActiveServerRuntimeOrigin({ target, leaseId })).toBe(true);

        apiSocket.connect();
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(machine.requestedPaths().slice(before)).toEqual([]);
    });
});
