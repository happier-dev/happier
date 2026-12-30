import { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storage';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';

// Real TokenStorage and credential-change fan-out over the device secure-store boundary.
const signedIn: Array<Readonly<{ serverId: string; serverUrl: string }>> = [];
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;

async function seedHomes(browserStorage?: Storage): Promise<void> {
    // Persisted profiles, not an alternate profile resolver: bulk and scalar
    // consumers must see the same local/portable correspondence.
    await seedPersistedHomeProfilesForTests({ activeServerId: 'home-a', browserStorage, profiles: [
        ...['home-a', 'home-b'].map(id => ({ id, name: id, serverUrl: `https://${id}.example.test`,
            createdAt: 1, updatedAt: 1, lastUsedAt: 1 })),
        { id: 'local-home-b', serverIdentityId: 'srv_home_b', name: 'Portable Home B',
            serverUrl: 'https://portable-home-b.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
    ] });
}

beforeEach(async () => seedHomes());
afterEach(async () => {
    standardCleanup();
    try {
        for (const home of signedIn.splice(0)) await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId });
        storage.setState(storage.getInitialState(), true);
    } finally {
        if (browser) {
            browser.restore();
            browser = undefined;
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    }
});

function homeUrl(serverId: string): string {
    return serverId === 'srv_home_b' ? 'https://portable-home-b.example.test' : `https://${serverId}.example.test`;
}

/** Stores (or replaces) that Home's credential; replacement publishes the credential mutation. */
async function signIn(serverId: string, accountId: string): Promise<void> {
    const home = { serverId, serverUrl: homeUrl(serverId) };
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId }, {
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    })).toBe(true);
    signedIn.push(home);
}

describe('useServerCredentialAccountScopes', () => {
    it('keeps credential custody through Home label publications and still retires it when that Home is removed', async () => {
        await signIn('home-a', 'account-a');
        const { useServerCredentialAccountScopes } = await import('./useServerCredentialAccountScopes');
        const hook = await renderHook(() => useServerCredentialAccountScopes(['home-a']));
        await vi.waitFor(() => expect(hook.getCurrent().get('home-a')?.accountId).toBe('account-a'));
        const binding = hook.getCurrent().get('home-a')!;
        const retired = vi.fn();
        binding.onRetire(retired);
        await act(async () => { await serverProfiles.upsertServerProfile({ serverUrl: 'https://home-a.example.test', name: 'Renamed Home' }); });
        expect(binding.isCurrent()).toBe(true);
        expect(hook.getCurrent().get('home-a')).toBe(binding);
        expect(retired).not.toHaveBeenCalled();
        await act(async () => { await serverProfiles.removeServerProfile('home-a'); });
        expect(binding.isCurrent()).toBe(false);
        expect(retired).toHaveBeenCalledOnce();
    });
    it('renders a single-Home consumer twice from mount to bound: the resolving state is not a republish', async () => {
        await signIn('home-a', 'account-a');
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        let renders = 0;
        const hook = await renderHook(() => {
            renders++;
            return useServerCredentialAccountScopeBinding('home-a');
        });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().binding?.accountId).toBe('account-a'));
            // Mount (resolving) and bound. A third render would be the same resolving state republished
            // as a fresh object, multiplied by every row of a picker that reads the scope.
            expect(renders).toBe(2);
        } finally { await hook.unmount(); }
    });
    it('keeps already-known Home authority on the first render while IndexedDB never answers', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        browser = await installBrowserRuntimeForTests({ url: 'https://app.example.test/' });
        await seedHomes(browser.storage);
        await signIn('home-a', 'account-opening-cache');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('./serverCredentialAccountScope');
        const resolved = await resolveServerCredentialAccountScope('home-a');
        if (resolved.kind !== 'bound') throw new Error('Expected the Home credential to be resolved');
        captureServerCredentialAccountScopeLifetime(resolved);
        const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => new EventTarget() as IDBOpenDBRequest);
        const { useServerCredentialAccountScopeBindings } = await import('./useServerCredentialAccountScopes');
        const rendered: (string | undefined)[] = [];
        const hook = await renderHook(() => {
            const bindings = useServerCredentialAccountScopeBindings(['home-a']);
            rendered.push(bindings.get('home-a')?.accountId);
            return bindings;
        });
        try {
            expect(open).toHaveBeenCalled();
            expect(rendered[0]).toBe('account-opening-cache');
        } finally {
            open.mockRestore();
            await hook.unmount();
        }
    });
    it('binds a new reader of an already bound Home in its first render and draws it once', async () => {
        await signIn('home-a', 'account-a');
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const first = await renderHook(() => useServerCredentialAccountScopeBinding('home-a'));
        await vi.waitFor(() => expect(first.getCurrent().binding?.accountId).toBe('account-a'));
        const observed: (string | null)[] = [];
        const second = await renderHook(() => {
            const state = useServerCredentialAccountScopeBinding('home-a');
            observed.push(state.binding?.isCurrent() ? state.binding.accountId : null);
            return state;
        });
        try {
            // Every page mounts such readers; a page that starts without its Account is drawn a second time.
            await flushHookEffects({ cycles: 4 });
            expect(observed).toEqual(['account-a']);

            // Each reader still owns its lifetime, and it follows the Home's credential from the first render on.
            const binding = second.getCurrent().binding!;
            const retired = vi.fn();
            binding.onRetire(retired);
            await act(async () => { await signIn('home-a', 'account-next'); });
            expect(binding.isCurrent()).toBe(false);
            expect(retired).toHaveBeenCalledOnce();
            await vi.waitFor(() => expect(second.getCurrent().binding?.accountId).toBe('account-next'));
            const next = second.getCurrent().binding!;
            await second.unmount();
            expect(next.isCurrent()).toBe(false);
            expect(first.getCurrent().binding?.isCurrent()).toBe(true);
        } finally { await second.unmount(); await first.unmount(); }
    });
    it('never starts a new reader with an Account that left, or with a Home that was removed', async () => {
        await signIn('home-a', 'account-a');
        await signIn('home-b', 'account-b');
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        for (const serverId of ['home-a', 'home-b']) {
            const known = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
            await vi.waitFor(() => expect(known.getCurrent().binding?.isCurrent()).toBe(true));
            await known.unmount();
        }
        await act(async () => {
            await TokenStorage.removeCredentialsForServerUrl(homeUrl('home-a'), { serverId: 'home-a' });
            await serverProfiles.removeServerProfile('home-b');
        });
        for (const [serverId, settled] of [['home-a', 'signed_out'], ['home-b', 'unknown_home']] as const) {
            const bindings: unknown[] = [];
            const reader = await renderHook(() => {
                const state = useServerCredentialAccountScopeBinding(serverId);
                bindings.push(state.binding);
                return state;
            });
            try {
                await vi.waitFor(() => expect(reader.getCurrent().resolution.kind).toBe(settled));
                expect(new Set(bindings)).toEqual(new Set([null]));
            } finally { await reader.unmount(); }
        }
    });
    // A surface that mounts hidden renders first and runs its effects only when it is shown.
    async function renderHiddenReader(initialServerId: string) {
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const known = await renderHook(() => useServerCredentialAccountScopeBinding(initialServerId));
        await vi.waitFor(() => expect(known.getCurrent().binding?.isCurrent()).toBe(true));
        await known.unmount();
        const states: ReturnType<typeof useServerCredentialAccountScopeBinding>[] = [];
        function Reader(props: Readonly<{ serverId: string }>) {
            states.push(useServerCredentialAccountScopeBinding(props.serverId));
            return null;
        }
        const frame = (mode: 'visible' | 'hidden', serverId: string) => <React.Activity mode={mode}><Reader serverId={serverId} /></React.Activity>;
        const screen = await renderScreen(frame('hidden', initialServerId));
        return { states, latest: () => states.at(-1)!, unmount: () => screen.unmount(),
            show: (serverId: string) => screen.update(frame('visible', serverId)),
            hide: (serverId: string) => screen.update(frame('hidden', serverId)) };
    }
    it('names no departed Account when the credential changed between a reader\'s first render and its subscription', async () => {
        await signIn('home-a', 'account-a');
        const reader = await renderHiddenReader('home-a');
        const early = reader.latest().binding;
        expect(early?.accountId).toBe('account-a');
        await act(async () => { await signIn('home-a', 'account-next'); });
        expect(early?.isCurrent()).toBe(false);
        reader.states.length = 0;
        await reader.show('home-a');
        await vi.waitFor(() => expect(reader.latest().binding?.accountId).toBe('account-next'));
        expect(reader.latest().binding?.isCurrent()).toBe(true);
        // The first state after the reveal is the retained render itself; everything the effect publishes is new.
        const named = reader.states.slice(1).map(({ resolution }) => resolution.kind === 'bound' ? resolution.scope.accountId : resolution.kind);
        expect(named).toEqual(['resolving', 'account-next']);
        await reader.unmount();
    });
    it('binds a Home again after a hidden reader left it for another Home', async () => {
        await signIn('home-a', 'account-a');
        await signIn('home-b', 'account-b');
        const reader = await renderHiddenReader('home-a');
        const early = reader.latest().binding!;
        const retired = vi.fn();
        early.onRetire(retired);
        await reader.hide('home-b');
        await reader.show('home-b');
        await vi.waitFor(() => expect(reader.latest().binding?.accountId).toBe('account-b'));
        expect(early.isCurrent()).toBe(false);
        expect(retired).toHaveBeenCalledOnce();
        await reader.show('home-a');
        await vi.waitFor(() => expect(reader.latest().binding?.accountId).toBe('account-a'));
        expect(reader.latest().binding?.isCurrent()).toBe(true);
        await reader.unmount();
    });
    it('keeps a subscribed reader current when a late caller captures another Account for its Home', async () => {
        await signIn('home-a', 'account-a');
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const { captureServerCredentialAccountScopeLifetime } = await import('./serverCredentialAccountScope');
        const { createServerAccountScope } = await import('./serverAccountScope');
        const first = await renderHook(() => useServerCredentialAccountScopeBinding('home-a'));
        await vi.waitFor(() => expect(first.getCurrent().binding?.isCurrent()).toBe(true));
        const second = await renderHook(() => useServerCredentialAccountScopeBinding('home-a'));
        await flushHookEffects({ cycles: 4 });
        captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: createServerAccountScope('home-a', 'account-late')!, credentialKey: 'late' });
        expect(first.getCurrent().binding?.isCurrent()).toBe(true);
        expect(second.getCurrent().binding?.isCurrent()).toBe(true);
        await second.unmount();
        await first.unmount();
    });
    it('does not reacquire the profile resolver per entry on unchanged credential-scope renders', async () => {
        await signIn('home-a', 'account-a');
        await signIn('home-b', 'account-b');
        const { useServerCredentialAccountScopes } = await import('./useServerCredentialAccountScopes');
        const ids = Array.from({ length: 100 }, (_, index) => index % 2 ? 'home-a' : 'home-b');
        const hook = await renderHook(() => useServerCredentialAccountScopes(ids));
        await vi.waitFor(() => expect(hook.getCurrent().size).toBe(2));
        const resolve = vi.spyOn(serverProfiles, 'resolveServerProfileScopeIdForIdentifier');
        try {
            for (let index = 0; index < 3; index++) await hook.rerender();
            expect(resolve).not.toHaveBeenCalled();
        } finally { resolve.mockRestore(); await hook.unmount(); }
    });
    it('keeps a destination Find seed after its Search source closes, then clears it on Home Account retirement', async () => {
        await signIn('home-b', 'account-b');
        const { useServerCredentialAccountScopes } = await import('./useServerCredentialAccountScopes');
        const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
        const destination = { host: 'project' as const, id: 'project-b', accountId: 'account-b', path: 'src/a.ts',
            scope: { serverId: 'home-b', machineId: 'machine-b', rootPath: '/repo' } };
        const seed = { query: 'needle', options: { matchCase: false, regex: false }, target: { kind: 'file' as const, path: destination.path } };
        function Source() {
            const sourceBindings = useServerCredentialAccountScopes(['home-b']);
            const pane = useAppPaneContext();
            const source = sourceBindings.get('home-b');
            const authority = pane.fileFindSeedAccountBindings.get('home-b');
            React.useEffect(() => {
                if (source?.isCurrent() && authority?.isCurrent()) pane.fileFindSeedHandoff.stage(destination, seed, authority);
            }, [source, authority, pane.fileFindSeedHandoff]);
            return null;
        }
        function Probe() { return React.createElement('FindAuthorityProbe', { handoff: useAppPaneContext().fileFindSeedHandoff }); }
        const frame = (sourceVisible: boolean) => React.createElement(AppPaneProvider, null,
            sourceVisible ? React.createElement(Source) : null, React.createElement(Probe));
        const screen = await renderScreen(frame(true));
        const handoff = screen.root.findByType('FindAuthorityProbe').props.handoff as ReturnType<typeof useAppPaneContext>['fileFindSeedHandoff'];
        await vi.waitFor(() => expect(handoff.peek(destination)).toEqual(seed));
        await screen.update(frame(false));
        expect(handoff.peek(destination)).toEqual(seed);
        await act(async () => {
            await TokenStorage.removeCredentialsForServerUrl(homeUrl('home-b'), { serverId: 'home-b' });
            expect(handoff.peek(destination)).toBeNull();
        });
    });
    it('resolves each Home Account from that Home credential and immediately retires it on mutation', async () => {
        await signIn('home-a', 'account-a');
        await signIn('home-b', 'account-b');
        const { useServerCredentialAccountScopes } = await import('./useServerCredentialAccountScopes');
        const hook = await renderHook(() => useServerCredentialAccountScopes(['home-a', 'home-b']));

        await vi.waitFor(() => expect(hook.getCurrent().get('home-b')?.accountId).toBe('account-b'));
        const oldBinding = hook.getCurrent().get('home-b')!;
        let retired = false;
        oldBinding.onRetire(() => { retired = true; });
        storage.setState((state) => ({
            ...state,
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, 'home-b': {} },
            sessionListIndexByServerId: { ...state.sessionListIndexByServerId, 'home-b': [] },
        }));

        await act(async () => {
            await signIn('home-b', 'account-b-next');
            expect(oldBinding.isCurrent()).toBe(false);
            expect(retired).toBe(true);
        });

        await vi.waitFor(() => expect(hook.getCurrent().get('home-b')?.accountId).toBe('account-b-next'));
        expect(storage.getState().sessionListRowsByServerId['home-b']).toBeUndefined();
        expect(storage.getState().sessionListIndexByServerId['home-b']).toBeUndefined();
        expect(hook.getCurrent().get('home-a')?.accountId).toBe('account-a');
    });

    it('does not retire an Account when a never-bound Home is first observed signed out', async () => {
        const { subscribeHomeCredentialChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const home = await serverProfiles.upsertServerProfile({ name: 'Never signed in', serverUrl: 'https://never-bound-home.test' });
        const departure = vi.fn();
        const unsubscribe = subscribeHomeCredentialChange((event, change) => {
            if (event.serverId === home.id && change.accountLeft) departure();
        });
        const reader = await renderHook(() => useServerCredentialAccountScopeBinding(home.id));
        try {
            await vi.waitFor(() => expect(reader.getCurrent().resolution.kind).toBe('signed_out'));
            expect(departure).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
            await reader.unmount();
        }
    });

    const accountTransitions = [
        'a local sign-in',
        'Retry discovers a replacement',
        'Retry discovers sign-out',
        'Retry finds corrupt storage',
        'a replacement admitted during Retry',
    ] as const;
    it.each(accountTransitions)('retires the departing Account’s Team rows only on confirmed departure after %s', async transition => {
        if (transition !== 'a local sign-in') {
            vi.stubGlobal('__TAURI_INTERNALS__', undefined);
            browser = await installBrowserRuntimeForTests({ url: 'https://credential-scope-retry.test' });
            Object.defineProperty(Platform, 'OS', { ...originalPlatform, value: 'web' });
            await seedHomes(browser.storage);
        }
        await signIn('home-b', 'account-b');
        const { useServerCredentialAccountScopes, useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const { retryServerCredentialAccountScope } = await import('./serverCredentialAccountScope');
        const {
            applyTeamGroupsPage,
            getTeamGroupsSnapshot,
            resetTeamsSnapshotsForTests,
        } = await import('@/sync/store/teams/teamsSnapshots');
        const { createServerAccountScope } = await import('./serverAccountScope');
        const { createTeamAddress } = await import('@/sync/domains/teams/teamAddress');
        const { teamGroupsQueryKeyV1, NO_TEAM_GROUP_CAPABILITIES_V1 } = await import('@happier-dev/protocol/teams');
        const { teamGroupFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
        // The engine is the effectful owner that retires these rows, and every
        // Teams surface reaches the store through it; importing it here is the
        // same wiring production has rather than a test-only subscription.
        const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');

        resetTeamsDirectoryEngineForTests();
        resetTeamsSnapshotsForTests();
        const hook = await renderHook(() => useServerCredentialAccountScopes(['home-b']));
        await vi.waitFor(() => expect(hook.getCurrent().get('home-b')?.accountId).toBe('account-b'));

        const scope = createServerAccountScope('home-b', 'account-b')!;
        const address = createTeamAddress('home-b', 'team-1')!;
        const key = teamGroupsQueryKeyV1({ v: 1, teamId: 'team-1', archived: 'active' });
        applyTeamGroupsPage({
            scope,
            address,
            queryKey: key,
            items: [teamGroupFixture({
                v: 1,
                id: 'g1',
                teamId: 'team-1',
                name: 'Developers',
                description: null,
                archivedAt: null,
                memberCount: 1,
                management: { kind: 'native' },
                capabilities: NO_TEAM_GROUP_CAPABILITIES_V1,
            })],
            nextCursor: null,
            observedAt: 1,
        });
        expect(getTeamGroupsSnapshot(scope, address, key)?.data).toHaveLength(1);

        try {
            if (!browser) {
                await act(async () => { await signIn('home-b', 'account-b-next'); });
                expect(getTeamGroupsSnapshot(scope, address, key)).toBeNull();
                return;
            }

            const deviceStorage = browser.storage;
            const previous = await TokenStorage.getCredentialsForServerUrl(homeUrl('home-b'), { serverId: 'home-b' });
            const credentialKey = Array.from({ length: deviceStorage.length }, (_, index) => deviceStorage.key(index))
                .find(key => key !== null && previous && deviceStorage.getItem(key)?.includes(previous.token));
            if (!credentialKey || !previous) throw new Error('The saved Home credential is missing');
            const storedCredential = deviceStorage.getItem(credentialKey)!;
            const storagePrototype: Storage = Object.getPrototypeOf(deviceStorage);
            const getItem = storagePrototype.getItem;
            const blocked = vi.spyOn(storagePrototype, 'getItem').mockImplementation(function (this: Storage, key) {
                if (key === credentialKey) throw new Error('Browser credential storage unavailable');
                return getItem.call(this, key);
            });
            try {
                const retrying = await renderHook(() => useServerCredentialAccountScopeBinding('home-b'));
                await vi.waitFor(() => expect(retrying.getCurrent().resolution.kind).toBe('unavailable'));
                expect(getTeamGroupsSnapshot(scope, address, key)?.data).toHaveLength(1);
                blocked.mockRestore();
                // Another tab writes device storage without notifying this process.
                const replaceCredential = () => deviceStorage.setItem(credentialKey,
                    storedCredential.replace(previous.token, createAccountTokenForTests('account-b-next')));
                const { subscribeHomeCredentialChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const departures = vi.fn();
                const unsub = subscribeHomeCredentialChange((event, change) => {
                    if (event.serverId === 'home-b' && change.accountLeft) departures(event.kind);
                });
                const release = createDeferred<void>();
                const readStarted = createDeferred<void>();
                const originalRead = TokenStorage.getCredentialsForServerUrl;
                const read = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
                try {
                    if (transition === 'a replacement admitted during Retry') {
                        // The vault has fetched the old value but its response arrives after Action admission.
                        read.mockImplementationOnce(async (...args) => {
                            const result = await originalRead(...args);
                            readStarted.resolve();
                            await release.promise;
                            return result;
                        });
                        await act(async () => retryServerCredentialAccountScope('home-b'));
                        await readStarted.promise;
                        replaceCredential();
                        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                        await act(async () => {
                            const account = await captureLazyActionAccountContext('home-b');
                            try { expect(account.accountLifetime.scope.accountId).toBe('account-b-next'); }
                            finally { account.dispose(); }
                            release.resolve();
                        });
                    } else {
                        if (transition === 'Retry discovers sign-out') deviceStorage.removeItem(credentialKey);
                        else if (transition === 'Retry finds corrupt storage') deviceStorage.setItem(credentialKey, '{"token":null}');
                        else replaceCredential();
                        await act(async () => retryServerCredentialAccountScope('home-b'));
                    }
                    if (transition === 'Retry discovers sign-out') {
                        await vi.waitFor(() => {
                            expect(retrying.getCurrent().resolution.kind).toBe('signed_out');
                            expect(hook.getCurrent().get('home-b')).toBeUndefined();
                        });
                        expect(getTeamGroupsSnapshot(scope, address, key)).toBeNull();
                        expect(departures.mock.calls).toEqual([['credentials_removed']]);
                    } else if (transition === 'Retry finds corrupt storage') {
                        await vi.waitFor(() => expect(retrying.getCurrent().resolution.kind).toBe('unavailable'));
                        expect(getTeamGroupsSnapshot(scope, address, key)?.data).toHaveLength(1);
                        expect(hook.getCurrent().get('home-b')?.accountId).toBe('account-b');
                        expect(departures).not.toHaveBeenCalled();
                    } else {
                        await vi.waitFor(() => {
                            expect(retrying.getCurrent().binding?.accountId).toBe('account-b-next');
                            expect(hook.getCurrent().get('home-b')?.accountId).toBe('account-b-next');
                        });
                        expect(getTeamGroupsSnapshot(scope, address, key)).toBeNull();
                        expect(departures.mock.calls).toEqual([['credentials_set']]);
                    }
                    // Every rebinding scope reader consumes the winning observation.
                    expect(read.mock.calls.filter(([url, options]) => url === homeUrl('home-b') && options?.storageReadFailure === 'surface'))
                        .toHaveLength(transition === 'a replacement admitted during Retry' ? 2 : 1);
                } finally {
                    release.resolve();
                    unsub();
                    read.mockRestore();
                    await retrying.unmount();
                }
            } finally { blocked.mockRestore(); }
        } finally { resetTeamsSnapshotsForTests(); await hook.unmount(); }
    });

    it('keys a local profile request and its credential lookup by portable server identity', async () => {
        await signIn('srv_home_b', 'account-b');
        const credentialRead = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
        try {
            const { useServerCredentialAccountScopes } = await import('./useServerCredentialAccountScopes');
            const hook = await renderHook(() => useServerCredentialAccountScopes(['local-home-b']));

            await vi.waitFor(() => expect(hook.getCurrent().get('srv_home_b')?.accountId).toBe('account-b'));
            expect(hook.getCurrent().has('local-home-b')).toBe(false);
            const lookupKeys = credentialRead.mock.calls.map(([, options]) => options?.serverId);
            expect(lookupKeys).toContain('srv_home_b');
            expect(lookupKeys).not.toContain('local-home-b');
        } finally { credentialRead.mockRestore(); }
    });
});
