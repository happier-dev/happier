import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { usePinnedServerCredentialAccountScopeDisplayBinding, useServerCredentialAccountScopeDisplayBinding } from './useServerCredentialAccountScopes';

const homes: Array<Readonly<{ id: string; serverUrl: string }>> = [];
const credentials = (accountId: string) => ({
    token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
});

afterEach(async () => {
    vi.restoreAllMocks();
    standardCleanup();
    for (const home of homes.splice(0)) {
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        await removeServerProfile(home.id);
    }
    storage.setState(storage.getInitialState(), true);
});

async function signedInHome(url: string, accountId: string) {
    const home = await upsertServerProfile({ serverUrl: url });
    homes.push(home);
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials(accountId))).toBe(true);
    return home;
}

/** Holds the credential read of one Home open so the recheck stays observable, then lets it settle. */
function holdCredentialRead(serverUrl: string) {
    const release = createDeferred<void>();
    const read = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, options) => {
        if (url === serverUrl) await release.promise;
        return read(url, options);
    });
    return release.resolve;
}

describe('display binding across a credential recheck', () => {
    it('keeps the same Account on a withdrawn lifetime while rechecking, then shows its fresh lifetime', async () => {
        const home = await signedInHome('https://display-binding-same.example.test', 'account-a');
        const hook = await renderHook(() => useServerCredentialAccountScopeDisplayBinding(home.id));
        const first = hook.getCurrent().displayBinding!;
        expect(first.isCurrent()).toBe(true);
        const settle = holdCredentialRead(home.serverUrl);
        await act(async () => {
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-a'))).toBe(true);
        });
        expect(hook.getCurrent().resolution.kind).toBe('resolving');
        expect(hook.getCurrent().binding).toBeNull();
        // Retained for display only: the lifetime holds no authority while the recheck is open.
        expect(hook.getCurrent().displayBinding).toBe(first);
        expect(first.isCurrent()).toBe(false);
        await act(async () => { settle(); });
        await vi.waitFor(() => expect(hook.getCurrent().binding?.isCurrent()).toBe(true));
        expect(hook.getCurrent().displayBinding).toBe(hook.getCurrent().binding);
        expect(hook.getCurrent().displayBinding).not.toBe(first);
        expect(hook.getCurrent().displayBinding?.scope.accountId).toBe('account-a');
    });

    it('never carries the withdrawn lifetime to a different Account', async () => {
        const home = await signedInHome('https://display-binding-different.example.test', 'account-a');
        const hook = await renderHook(() => useServerCredentialAccountScopeDisplayBinding(home.id));
        const first = hook.getCurrent().displayBinding!;
        const settle = holdCredentialRead(home.serverUrl);
        await act(async () => {
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-b'))).toBe(true);
        });
        // While the recheck is open the withdrawn lifetime is still shown, with no authority.
        expect(hook.getCurrent().displayBinding).toBe(first);
        expect(first.isCurrent()).toBe(false);
        await act(async () => { settle(); });
        await vi.waitFor(() => expect(hook.getCurrent().binding?.accountId).toBe('account-b'));
        // From settlement on only Account B's lifetime is shown.
        expect(hook.getCurrent().displayBinding).not.toBe(first);
        expect(hook.getCurrent().displayBinding).toBe(hook.getCurrent().binding);
        expect(hook.getCurrent().displayBinding?.scope.accountId).toBe('account-b');
    });

    it('drops the display lifetime when the recheck settles signed out', async () => {
        const home = await signedInHome('https://display-binding-signed-out.example.test', 'account-a');
        const hook = await renderHook(() => useServerCredentialAccountScopeDisplayBinding(home.id));
        expect(hook.getCurrent().displayBinding).not.toBeNull();
        const settle = holdCredentialRead(home.serverUrl);
        await act(async () => {
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-a'))).toBe(true);
        });
        expect(hook.getCurrent().displayBinding).not.toBeNull();
        await act(async () => {
            await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
            settle();
        });
        await vi.waitFor(() => expect(hook.getCurrent().resolution.kind).toBe('signed_out'));
        expect(hook.getCurrent().displayBinding).toBeNull();
    });

    it('never lends one Home\'s lifetime to another Home that is still resolving', async () => {
        const homeA = await signedInHome('https://display-binding-home-a.example.test', 'account-a');
        const homeB = await signedInHome('https://display-binding-home-b.example.test', 'account-a');
        const hook = await renderHook((serverId: string) => useServerCredentialAccountScopeDisplayBinding(serverId),
            { initialProps: homeA.id });
        expect(hook.getCurrent().displayBinding?.scope.serverId).toBe(homeA.id);
        const settle = holdCredentialRead(homeB.serverUrl);
        await hook.rerender(homeB.id);
        expect(hook.getCurrent().resolution.kind).toBe('resolving');
        expect(hook.getCurrent().displayBinding).toBeNull();
        await act(async () => { settle(); });
        await vi.waitFor(() => expect(hook.getCurrent().displayBinding?.scope.serverId).toBe(homeB.id));
    });

    describe('pinned to the Account a surface first showed', () => {
        it('keeps showing its Account through a same-Account recheck', async () => {
            const home = await signedInHome('https://pinned-binding-same.example.test', 'account-a');
            const hook = await renderHook(() => usePinnedServerCredentialAccountScopeDisplayBinding(home.id));
            const first = hook.getCurrent().displayBinding!;
            const settle = holdCredentialRead(home.serverUrl);
            await act(async () => {
                expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-a'))).toBe(true);
            });
            expect(hook.getCurrent().displayBinding).toBe(first);
            await act(async () => { settle(); });
            await vi.waitFor(() => expect(hook.getCurrent().binding?.isCurrent()).toBe(true));
            expect(hook.getCurrent().displayBinding).toBe(hook.getCurrent().binding);
        });

        it('drops a different Account for good, even if the first Account returns', async () => {
            const home = await signedInHome('https://pinned-binding-different.example.test', 'account-a');
            const hook = await renderHook(() => ({
                pinned: usePinnedServerCredentialAccountScopeDisplayBinding(home.id),
                live: useServerCredentialAccountScopeDisplayBinding(home.id),
            }));
            expect(hook.getCurrent().pinned.displayBinding?.scope.accountId).toBe('account-a');
            await act(async () => {
                expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-b'))).toBe(true);
            });
            await vi.waitFor(() => expect(hook.getCurrent().live.binding?.accountId).toBe('account-b'));
            expect(hook.getCurrent().pinned.displayBinding).toBeNull();
            await act(async () => {
                expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-a'))).toBe(true);
            });
            await vi.waitFor(() => expect(hook.getCurrent().live.binding?.accountId).toBe('account-a'));
            expect(hook.getCurrent().pinned).toMatchObject({ binding: null, displayBinding: null });
        });

        it('drops the Account for good once it signs out', async () => {
            const home = await signedInHome('https://pinned-binding-signed-out.example.test', 'account-a');
            const hook = await renderHook(() => ({
                pinned: usePinnedServerCredentialAccountScopeDisplayBinding(home.id),
                live: useServerCredentialAccountScopeDisplayBinding(home.id),
            }));
            expect(hook.getCurrent().pinned.displayBinding).not.toBeNull();
            await act(async () => {
                await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
            });
            await vi.waitFor(() => expect(hook.getCurrent().live.resolution.kind).toBe('signed_out'));
            expect(hook.getCurrent().pinned.displayBinding).toBeNull();
            await act(async () => {
                expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-a'))).toBe(true);
            });
            await vi.waitFor(() => expect(hook.getCurrent().live.binding?.isCurrent()).toBe(true));
            expect(hook.getCurrent().pinned).toMatchObject({ binding: null, displayBinding: null });
        });
    });
});
