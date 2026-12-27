import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSessionFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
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

it('withdraws private shared Sessions from People and restores them after sharing', async () => {
    const serverId = await homes.addHome({ name: 'People', serverUrl: 'https://people-privacy.test', accountId: 'viewer' });
    await homes.selectHomes([serverId]);
    storage.setState({ isDataReady: true, profile: { ...previous.profile, id: 'viewer' }, sessions: {
        private: createSessionFixture({ id: 'private', serverId, owner: 'friend', metadata: { name: 'Secret launch', path: '/secret', host: 'tester.local' } }),
        public: createSessionFixture({ id: 'public', serverId, owner: 'friend', metadata: { name: 'Public plan', path: '/public', host: 'tester.local' } }),
    } });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><FriendsView /></InjectedAuthProvider>);
    expect(screen.getTextContent()).toContain('Secret launch');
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
