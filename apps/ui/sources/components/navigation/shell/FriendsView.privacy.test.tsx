import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSessionFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { t } from '@/text';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { useRecoveryKeyReminder } from '@/components/account/useRecoveryKeyReminder';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({ storage: 'real' });
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useDeviceType: () => 'phone',
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storageStore');
const { FriendsView } = await import('./FriendsView');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const previous = storage.getState();
beforeEach(async () => { await homes.reset(); });

it('draws one Back while People is a temporary phone destination', async () => {
    const serverId = await homes.addHome({ name: 'People', serverUrl: 'https://people-back.test', accountId: 'viewer' });
    await homes.selectHomes([serverId]);
    await import('./PhoneMainTabLine');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        <DestinationInstanceContext.Provider value={{ tabId: 'people', ref: { kind: 'home', params: {} }, pathname: '/friends', visible: true, focused: true, isFocused: () => true,
            navigation: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }}><FriendsView /></DestinationInstanceContext.Provider>
    </InjectedAuthProvider>);
    expect(screen.findByTestId('people-page')).not.toBeNull();
    // The head is code-split; it arrives once its chunk resolves.
    await vi.waitFor(async () => {
        await flushHookEffects();
        expect(screen.root.findAll(node => typeof node.type === 'string' && ['people:back', 'main-screen:back', 'main-tab-nav-row'].includes(node.props.testID))
            .map(node => node.props.testID)).toEqual(['main-screen:back', 'main-tab-nav-row']);
    });
});

it('leaves the pending account recovery reminder on Home when visiting People', async () => {
    const serverId = await homes.addHome({ name: 'People', serverUrl: 'https://people-recovery.test', accountId: 'viewer' });
    await homes.selectHomes([serverId]);
    await TokenStorage.setRecoveryKeyReminderDismissed(false);
    const credentials = { token: 'test-token', secret: Buffer.alloc(32, 7).toString('base64') };
    const AccountShell = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    const reminder = await renderHook(() => useRecoveryKeyReminder({ surface: 'banner' }), { wrapper: AccountShell });
    await flushHookEffects({ cycles: 3 });
    expect(reminder.getCurrent().needed).toBe(true);
    const screen = await renderScreen(<AccountShell><FriendsView /></AccountShell>);
    expect(screen.findByTestId('recovery-key-reminder')).toBeNull();
});
afterEach(async () => { setScreenSharingPrivacyActive(false); standardCleanup(); storage.setState(previous, true); await homes.reset(); });

it('mounts and names one page of a long shared list, then the next on request, and still searches all of it', async () => {
    const serverId = await homes.addHome({ name: 'People', serverUrl: 'https://people-many-shares.test', accountId: 'viewer' });
    await homes.selectHomes([serverId]);
    storage.setState({ isDataReady: true, profile: { ...previous.profile, id: 'viewer' }, sessions: {} });
    storage.getState().applyServerScopedSessionListRows(serverId, Array.from({ length: 300 }, (_, index) =>
        createSessionListRenderableSessionFixture({ id: `share-${index}`, serverId, ownerAccountId: 'teammate', accessLevel: 'view',
            updatedAt: 1_000 - index, metadata: index === 299 ? { summaryText: 'Oldest plan', path: '', host: '' } : null })),
    { source: 'ordinary', mode: 'replace' });
    const { sync } = await import('@/sync/syncEngine');
    const demanded = new Set<string>();
    const hydrate = vi.spyOn(sync, 'hydrateSessionListRows').mockImplementation(async (addresses) => {
        for (const { sessionId } of addresses) demanded.add(sessionId);
    });
    try {
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><FriendsView /></InjectedAuthProvider>);
        const untitled = () => screen.getTextContent().split(t('session.untitled')).length - 1;
        expect({ rows: untitled(), titles: demanded.size }).toEqual({ rows: 50, titles: 50 });
        await screen.pressByTestIdAsync('people-shared-load-more');
        expect({ rows: untitled(), titles: demanded.size }).toEqual({ rows: 100, titles: 100 });
        expect(screen.getTextContent()).not.toContain('Oldest plan');
        await act(async () => { screen.root.findAll(node => node.props.search?.testID === 'people-search')[0]!.props.search.onChangeText('oldest'); });
        expect(screen.getTextContent()).toContain('Oldest plan');
        expect(screen.findByTestId('people-shared-load-more')).toBeNull();
    } finally {
        hydrate.mockRestore();
    }
});

it('withdraws private shared Sessions from People and restores them after sharing', async () => {
    const serverId = await homes.addHome({ name: 'People', serverUrl: 'https://people-privacy.test', accountId: 'viewer' });
    await homes.selectHomes([serverId]);
    storage.setState({ isDataReady: true, profile: { ...previous.profile, id: 'viewer' }, sessions: {
        private: createSessionFixture({ id: 'private', serverId, owner: 'friend', metadata: { name: 'Secret launch', path: '/secret', host: 'tester.local' } }),
    } });
    storage.getState().applyServerScopedSessionListRows(serverId, [
        createSessionListRenderableSessionFixture({ id: 'private', serverId, ownerAccountId: 'friend', accessLevel: 'view',
            metadata: { summaryText: 'Secret launch', path: '/secret', host: 'tester.local' } }),
        createSessionListRenderableSessionFixture({ id: 'public', serverId, ownerAccountId: 'friend', accessLevel: 'view',
            metadata: { summaryText: 'Public plan', path: '', host: '' } }),
        createSessionListRenderableSessionFixture({ id: 'owned', serverId, ownerAccountId: 'viewer',
            metadata: { summaryText: 'My own plan', path: '', host: '' } }),
    ], { source: 'ordinary', mode: 'replace' });
    expect(storage.getState().sessions.public).toBeUndefined();
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><FriendsView /></InjectedAuthProvider>);
    expect(screen.getTextContent()).toContain('Secret launch');
    expect(screen.getTextContent()).toContain('Public plan');
    expect(screen.getTextContent()).not.toContain('My own plan');
    await act(async () => {
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
        storage.getState().setSessionTagAssignmentsOptimistic(serverId, 'private', ['private']);
        setScreenSharingPrivacyActive(true);
    });
    expect(screen.getTextContent()).not.toContain('Secret launch');
    expect(screen.getTextContent()).toContain('Public plan');
    await act(async () => setScreenSharingPrivacyActive(false));
    expect(screen.getTextContent()).toContain('Secret launch');
});
