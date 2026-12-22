import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANSWERS, createAddressTakeoverHarness, credentials, HOME } from '@/dev/testkit/harness/addressTakeoverHarness';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const takeover = await createAddressTakeoverHarness();
const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
const { createCapturedServerReadTransport } = await import('./serverScopedRpc/capturedServerReadTransport');
const { withAccountInstallationCapability } = await import('@/sync/api/machines/managedInstallationTransport');
const { resolveHomeTarget } = await import('@happier-dev/cli-common/homeTarget');
const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('./concurrentSessionCache');
const { subscribeHomeAccountChange } = await import('./homeAccountChange');

describe('a plain-HTTP Home whose address is also where a second saved Home is reached', () => {
    beforeEach(takeover.prepare);
    afterEach(takeover.dispose);

    it.each(ANSWERS)('checks the Home before a captured read (%s answers)', async (answers) => {
        const { machine } = await takeover.saveHome(answers, { sharedAddress: true });
        const outcome = await createCapturedServerReadTransport({
            serverId: HOME, profile: getServerProfileById(HOME)!, credentials,
        }).read('/v1/account/encryption', undefined, { retry: 'none', recoveryRead: false }, async (response) => response.status)
            .catch((error: unknown) => error);
        if (answers === 'the Home') {
            expect(outcome).toBe(200);
            expect(machine.signedPaths()).toContain('/v1/account/encryption');
            return;
        }
        expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
        expect(outcome).toMatchObject({ code: 'identity_mismatch' });
    });

    it.each(ANSWERS)('checks the Home before background reads and their socket (%s answers)', async (answers) => {
        const { machine } = await takeover.saveHome(answers, { sharedAddress: true });
        const release = subscribeHomeAccountChange(() => {}, { serverIds: [HOME] });
        startConcurrentSessionCacheSync();
        try {
            if (answers === 'the Home') {
                await vi.waitFor(() => expect(machine.signedPaths()).toContain('/v1/auth/ping'), { timeout: 10_000 });
                return;
            }
            await vi.waitFor(() => expect(machine.received.length).toBeGreaterThan(0), { timeout: 10_000 });
            await new Promise((resolve) => setTimeout(resolve, 250));
            expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
        } finally {
            release();
            stopConcurrentSessionCacheSync();
        }
    });

    it('checks the Home before the managed installation socket', async () => {
        const { address, machine } = await takeover.saveHome('another machine', { sharedAddress: true });
        const controller = new AbortController();
        const outcome = withAccountInstallationCapability({
            credentials, homeId: HOME, machineId: 'machine-1', assertCurrent: () => {}, signal: controller.signal,
            resolveHomeTarget: () => resolveHomeTarget({ input: { kind: 'saved_profile', profileRef: HOME },
                readSavedProfile: async () => ({ id: HOME, serverUrl: address, webappUrl: address }) }),
        }, async () => 'connected').catch((error: unknown) => error);
        await vi.waitFor(() => expect(machine.received.length).toBeGreaterThan(0), { timeout: 10_000 });
        await new Promise((resolve) => setTimeout(resolve, 250));
        controller.abort();
        expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
        expect(await outcome).toMatchObject({ code: 'identity_mismatch' });
    });
});
