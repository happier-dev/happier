import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useAccountContentRelink } from './useAccountContentRelink';

const homes = ['home-a', 'home-b'].map(id => ({ id, name: id, serverUrl: `https://${id}.example.test`,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1 }));
afterEach(async () => {
    await standardCleanup();
    for (const home of homes) await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
    storage.setState(storage.getInitialState(), true);
});
function credentials(accountId: string, linked: boolean): AuthCredentials {
    return { token: createAccountTokenForTests(accountId), encryption: {
        publicKey: Buffer.alloc(32, 4).toString('base64'), machineKey: Buffer.alloc(32, 5).toString('base64'),
        ...(linked ? { contentRoot: Buffer.alloc(32, 7).toString('base64') } : {}),
    } };
}

it('offers device repair for the addressed Home with its own missing content key and refuses another Account', async () => {
    await seedPersistedHomeProfilesForTests({ activeServerId: 'home-a', profiles: homes });
    const activeCredentials = credentials('account-a', true);
    for (const [index, value] of [activeCredentials, credentials('account-b', false)].entries()) {
        const home = homes[index];
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, value)).toBe(true);
    }
    const router = { push: vi.fn() };
    let accountId = 'account-b';
    const hook = await renderHook(() => ({
        state: useServerCredentialAccountScopeBinding('home-b'),
        onRelink: useAccountContentRelink(router, { serverId: 'home-b', accountId }),
    }), { wrapper: ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={activeCredentials}>{children}</InjectedAuthProvider> });
    await vi.waitFor(() => expect(hook.getCurrent().onRelink, 'addressed Home repair callback').toEqual(expect.any(Function)));
    hook.getCurrent().onRelink?.();
    expect(router.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/restore/show-qr', params: {
        serverId: 'home-b', repairAccountId: 'account-b',
    } });
    accountId = 'account-a';
    await hook.rerender();
    expect(hook.getCurrent().state.binding?.accountId).toBe('account-b');
    expect(hook.getCurrent().onRelink, 'another Account must not repair this Home').toBeUndefined();
    expect(router.push).toHaveBeenCalledTimes(1);
    await hook.unmount();
});

it('does not offer addressed Home repair merely because the active Home lacks its content key', async () => {
    await seedPersistedHomeProfilesForTests({ activeServerId: 'home-a', profiles: homes });
    const activeCredentials = credentials('account-a', false);
    for (const [index, value] of [activeCredentials, credentials('account-b', true)].entries()) {
        const home = homes[index];
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, value)).toBe(true);
    }
    const router = { push: vi.fn() };
    const hook = await renderHook(() => ({ state: useServerCredentialAccountScopeBinding('home-b'),
        onRelink: useAccountContentRelink(router, { serverId: 'home-b', accountId: 'account-b' }),
    }), { wrapper: ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={activeCredentials}>{children}</InjectedAuthProvider> });
    await vi.waitFor(() => expect(hook.getCurrent().state.binding?.accountId).toBe('account-b'));
    expect(hook.getCurrent().onRelink).toBeUndefined();
    expect(router.push).not.toHaveBeenCalled();
    await hook.unmount();
});
