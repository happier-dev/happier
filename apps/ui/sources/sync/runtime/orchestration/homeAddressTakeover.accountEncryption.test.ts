import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANSWERS, createAddressTakeoverHarness, credentials, HOME, startMachine, STRANGER } from '@/dev/testkit/harness/addressTakeoverHarness';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const takeover = await createAddressTakeoverHarness();
const { startAccountEncryptionFirstKeyExternalAuth } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
const { createAccountEncryptionFirstKeyFixture } = await import('@/dev/testkit/fixtures/accountEncryptionFirstKey');
const { acquireAccountServiceAuthTransport } = await import('@/auth/accountDirectory/accountDirectoryAuthClient');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');

describe('Account encryption at a saved plain-HTTP Home', () => {
    beforeEach(takeover.prepare);
    afterEach(takeover.dispose);

    it.each(ANSWERS)('checks the Home before Account encryption sends the sign-in and password (%s answers)', async (answers) => {
        const { address, machine } = await takeover.saveHome(answers);
        const outcome = await startAccountEncryptionFirstKeyExternalAuth({
            ...await createAccountEncryptionFirstKeyFixture(), linkedProviderIds: [], nativePassword: 'synthetic-password',
            returnTo: '/settings/account/security', target: { serverId: HOME, serverUrl: address },
        }).catch((error: unknown) => error);
        if (answers === 'the Home') {
            expect(machine.signedPaths()).toContain('/v1/auth/email/step-up');
            return;
        }
        expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
        expect(machine.received.some((request) => request.includes('synthetic-password'))).toBe(false);
        expect(outcome).toMatchObject({ code: 'identity_mismatch' });
    });

    it('hands Account encryption the address that answered, even when the saved one changes during the check', async () => {
        const { address, machine } = await takeover.saveHome('the Home');
        setRuntimeFetch(async (input, init) => {
            const response = await fetch(input, init);
            if (new URL(String(input)).pathname === '/v1/features') {
                await adoptHomeProfile({ source: 'url',
                    descriptor: { serverUrl: address, canonicalServerUrl: address, homeServerIdentityId: HOME },
                    addressSelection: { serverIdentityId: HOME, enteredUrl: 'http://192.0.2.99:3005', canonicalServerUrl: address, useCanonical: false } });
            }
            return response;
        });
        const { transport, close } = await acquireAccountServiceAuthTransport({
            serverIdentityId: HOME, canonicalServerUrl: address, certificateScope: 'home' });
        expect(machine.requestedPaths()).toContain('/v1/features');
        await close();
        expect(transport.runtimeOrigin).toBe(address);
    });

    it('signs in at the canonical address that answered, not at another address saved meanwhile', async () => {
        const { address, machine } = await takeover.saveHome('the Home');
        const other = await startMachine(STRANGER);
        try {
            setRuntimeFetch(async (input, init) => {
                const url = new URL(String(input));
                const response = await fetch(input, init);
                if (url.origin === address && url.pathname === '/v1/features') {
                    await adoptHomeProfile({ source: 'url',
                        descriptor: { serverUrl: address, canonicalServerUrl: address, homeServerIdentityId: HOME },
                        addressSelection: { serverIdentityId: HOME, enteredUrl: `http://127.0.0.1:${other.port}`, canonicalServerUrl: address, useCanonical: false } });
                }
                return response;
            });
            await startAccountEncryptionFirstKeyExternalAuth({
                ...await createAccountEncryptionFirstKeyFixture(), linkedProviderIds: [], nativePassword: 'synthetic-password',
                returnTo: '/settings/account/security', target: { serverId: HOME, serverUrl: address },
            }).catch(() => undefined);
            expect(machine.signedPaths()).toContain('/v1/auth/email/step-up');
            expect(other.signedPaths()).toEqual([]);
            expect(other.received.some((request) => request.includes('synthetic-password'))).toBe(false);
        } finally { await other.close(); }
    });
});
