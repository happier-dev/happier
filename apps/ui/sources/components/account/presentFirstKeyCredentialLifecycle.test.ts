import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { Platform } from 'react-native';
import { AuthProvider } from '@/auth/context/AuthContext';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks, installTokenStorageTestIsolation } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountEncryptionFirstKeyFixture } from '@/dev/testkit/fixtures/accountEncryptionFirstKey';
import { computeAccountEncryptionMigrateKeyFingerprintV1, createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { presentFirstKeyCredentialLifecycle } from './presentFirstKeyCredentialLifecycle';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('present-first-key-lifecycle');
const mocks = vi.hoisted(() => ({ show: vi.fn(), confirm: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { show: mocks.show, confirm: mocks.confirm } }).module);

type ShownConfig = Readonly<{
    props: Readonly<{
        finish: () => Promise<Readonly<{ kind: 'completed' | 'recovery_failed' }>>;
        abandon: () => Promise<Readonly<{ kind: 'completed' | 'recovery_failed' | 'home_unreachable' | 'key_in_use' }>>;
        onSettled: (outcome: 'finish' | 'abandon' | 'keep') => void;
    }>;
    onRequestClose: () => void;
    onHostUnmount: () => void;
}>;
function shownConfig(): ShownConfig {
    const config = mocks.show.mock.calls.map(([shown]) => shown).findLast(shown => shown.props.abandon);
    if (!config) throw new Error('Expected recovery modal');
    return config as ShownConfig;
}

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let storage: LocalStorageMockHandle;
let target: { serverId: string; serverUrl: string };

async function retainRecovery(options: Readonly<{ omitServerId?: boolean }> = {}) {
    const fixture = await createAccountEncryptionFirstKeyFixture();
    expect(await TokenStorage.setPendingExternalAuth({
        provider: 'github', proof: 'pending-proof', secret: fixture.proposedCredentials.secret, ...target,
        returnTo: '/settings/account', accountEncryptionFirstKey: {
            accountId: fixture.accountId,
            requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({ request: fixture.request,
                accountId: fixture.accountId, sourceMode: 'plain' }),
            requestJson: JSON.stringify(fixture.request), createdAt: Date.now() - 60_000,
            expiresAt: Date.now() - 1, pending: 'pending-first-key', migrationSubmissionAttempted: true,
        },
    }, target)).toBe(true);
    const result = await guardAccountEncryptionFirstKeyCredentialMutation(options.omitServerId
        ? { serverUrl: target.serverUrl } : target);
    if (result.kind !== 'finish_encryption_setup') throw new Error('Expected retained first-key custody');
    return { result, fixture };
}

async function pending() {
    return (await TokenStorage.readPendingExternalAuthStateForServerUrl(target.serverUrl, { serverId: target.serverId })).value;
}

describe('presentFirstKeyCredentialLifecycle', () => {
    beforeEach(async () => {
        Platform.OS = 'web';
        storage = installLocalStorageMock();
        vi.clearAllMocks();
        mocks.confirm.mockResolvedValue(false);
        mocks.show.mockImplementation(config => {
            // The key backup is offered on top of the recovery dialog. Answer it like a person who saves later.
            if (config.props?.secret) void Promise.resolve(config.props.onDefer?.());
            return 'modal';
        });
        const profile = await adoptHomeProfile({
            descriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: 'srv_home_b',
                canonicalServerUrl: 'https://server-b.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://server-b.example.test' }] }),
            source: 'account-directory', descriptorAuthority: 'current_connection_observation',
        });
        target = { serverId: profile.id, serverUrl: profile.serverUrl };
        // External network failure is observable through the real retry/recovery owner.
        setRuntimeFetch(async () => { throw new TypeError('Network unavailable'); });
        screen = await renderScreen(React.createElement(AuthProvider, {
            initialCredentials: null,
            children: React.createElement(React.Fragment),
        }));
    });
    afterEach(async () => {
        await screen?.unmount();
        screen = undefined;
        resetRuntimeFetch();
        storage.restore();
    });

    it('settles a safe host unmount while retaining the exact pending custody', async () => {
        const { result } = await retainRecovery();
        const retained = await pending();
        const afterAbandon = vi.fn();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result, afterAbandon });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        shownConfig().onHostUnmount();
        await presented;
        expect(await pending()).toEqual(retained);
        expect(afterAbandon).not.toHaveBeenCalled();
    });

    it.each([
        { answer: 'completed', completions: 1 },
        { answer: 'recovery_failed', completions: 0 },
    ] as const)('lets a running Discard decide when its own sign-out closes the dialog ($answer)', async ({ answer, completions }) => {
        const { result, fixture } = await retainRecovery();
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, fixture.currentCredentials)).toBe(true);
        setRuntimeFetch(async (input: RequestInfo | URL) => {
            const response = createPlainAccountEncryptionCurrentnessHttpResponse(new URL(input instanceof Request ? input.url : String(input)).pathname);
            if (!response) throw new TypeError('Failed to fetch');
            return response;
        });
        let settled = false;
        const onCompleted = vi.fn();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result, onCompleted, afterAbandon: async () => {
            // Signing out closes every open dialog, this one too.
            shownConfig().onHostUnmount();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(settled).toBe(false);
            return { kind: answer };
        } }).finally(() => { settled = true; });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        await expect(shownConfig().props.abandon()).resolves.toEqual({ kind: answer });
        await presented;
        expect(onCompleted).toHaveBeenCalledTimes(completions);
    });

    it('presents completion only after successful finish recovery and modal settlement', async () => {
        const { result } = await retainRecovery();
        const finish = vi.fn(async () => ({ kind: 'completed' as const }));
        const onFinishCompleted = vi.fn();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result, finish, onFinishCompleted });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        const config = shownConfig();
        await expect(config.props.finish()).resolves.toEqual({ kind: 'completed' });
        expect(onFinishCompleted).not.toHaveBeenCalled();
        config.props.onSettled('finish');
        await presented;
        expect(onFinishCompleted).toHaveBeenCalledTimes(1);
    });

    it('keeps modal recovery and custody when the exact Home cannot be reached', async () => {
        const { result, fixture } = await retainRecovery();
        await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, fixture.proposedCredentials);
        const retained = await pending();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        await expect(shownConfig().props.finish()).resolves.toEqual({ kind: 'recovery_failed' });
        expect(await pending()).toEqual(retained);
        shownConfig().onRequestClose();
        await presented;
    });

    it('fails default Finish safely when the recovery owner retained no exact Home id', async () => {
        const { result } = await retainRecovery({ omitServerId: true });
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        await expect(shownConfig().props.finish()).resolves.toEqual({ kind: 'recovery_failed' });
        expect(await pending()).not.toBeNull();
        shownConfig().onRequestClose();
        await presented;
    });

    it('fails default Finish safely when no credential is stored for the retained Home', async () => {
        const { result } = await retainRecovery();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        await expect(shownConfig().props.finish()).resolves.toEqual({ kind: 'recovery_failed' });
        expect(await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId })).toBeNull();
        expect(await pending()).not.toBeNull();
        shownConfig().onRequestClose();
        await presented;
    });

    it('lets a person leave a Home that never answers, after offering the key and a second confirmation', async () => {
        const { result, fixture } = await retainRecovery();
        const afterAbandon = vi.fn(async () => ({ kind: 'completed' as const }));
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result, afterAbandon });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        const config = shownConfig();
        // Declined, first to see the key and then to discard it: no key is shown, and it stays.
        await expect(config.props.abandon()).resolves.toEqual({ kind: 'home_unreachable' });
        expect(mocks.show).toHaveBeenCalledTimes(1);
        expect(mocks.confirm).toHaveBeenCalledTimes(2);
        expect((await pending())?.secret).toBe(fixture.proposedCredentials.secret);
        expect(afterAbandon).not.toHaveBeenCalled();

        mocks.show.mockClear();
        mocks.confirm.mockClear();
        mocks.confirm.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
            // The key was offered before this question, and is still there while it is open.
            expect(mocks.show).toHaveBeenCalledTimes(1);
            expect((await pending())?.secret).toBe(fixture.proposedCredentials.secret);
            return true;
        });
        await expect(config.props.abandon()).resolves.toEqual({ kind: 'completed' });
        expect(mocks.confirm).toHaveBeenCalledTimes(2);
        expect(mocks.confirm.mock.calls[1]?.[2]).toMatchObject({ destructive: true });
        expect(await pending()).toBeNull();
        config.props.onSettled('abandon');
        await presented;
    });

    it('still refuses to discard a key its Home reports in use while the question was open', async () => {
        const { result, fixture } = await retainRecovery();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, fixture.currentCredentials)).toBe(true);
        mocks.confirm.mockImplementation(async () => {
            const currentness = { ...createAccountEncryptionCurrentnessFixtureForCredentials(fixture.proposedCredentials),
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(Buffer.from(fixture.request.keyProof!.publicKey, 'base64url'))) };
            setRuntimeFetch(async (input: RequestInfo | URL) => {
                const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
                if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
                throw new TypeError('Failed to fetch');
            });
            return true;
        });
        await expect(shownConfig().props.abandon()).resolves.toEqual({ kind: 'key_in_use' });
        expect((await pending())?.secret).toBe(fixture.proposedCredentials.secret);
        shownConfig().onRequestClose();
        await presented;
    });

    it('retries abandonment and the requested mutation without removing custody twice', async () => {
        const beforeCustodyKeys = new Set(storage.store.keys());
        const { result, fixture } = await retainRecovery();
        const custodyKeys = new Set([...storage.store.keys()].filter((key) => !beforeCustodyKeys.has(key)));
        expect(custodyKeys.size).toBeGreaterThan(0);
        const afterAbandon = vi.fn().mockResolvedValueOnce({ kind: 'recovery_failed' }).mockResolvedValueOnce({ kind: 'completed' });
        const onCompleted = vi.fn();
        const presented = presentFirstKeyCredentialLifecycle({ run: async () => result, afterAbandon, onCompleted });
        await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
        const config = shownConfig();
        // The Home is out of reach: nothing shows that the key is unused, so it stays.
        await expect(config.props.abandon()).resolves.toEqual({ kind: 'home_unreachable' });
        expect(await pending()).not.toBeNull();
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, fixture.currentCredentials)).toBe(true);
        setRuntimeFetch(async (input: RequestInfo | URL) => {
            const response = createPlainAccountEncryptionCurrentnessHttpResponse(new URL(input instanceof Request ? input.url : String(input)).pathname);
            if (!response) throw new TypeError('Failed to fetch');
            return response;
        });
        storage.removeItemMock.mockImplementation((key) => {
            if (custodyKeys.has(key)) throw new Error('Storage unavailable');
            storage.store.delete(key);
        });
        await expect(config.props.abandon()).resolves.toEqual({ kind: 'recovery_failed' });
        expect(await pending()).not.toBeNull();
        storage.removeItemMock.mockImplementation((key) => { storage.store.delete(key); });
        await expect(config.props.abandon()).resolves.toEqual({ kind: 'recovery_failed' });
        expect(await pending()).toBeNull();
        storage.removeItemMock.mockClear();
        await expect(config.props.abandon()).resolves.toEqual({ kind: 'completed' });
        expect(storage.removeItemMock).not.toHaveBeenCalled();
        expect(afterAbandon).toHaveBeenCalledTimes(2);
        config.props.onSettled('abandon');
        await presented;
        expect(onCompleted).toHaveBeenCalledTimes(1);
    });
});
