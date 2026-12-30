import { storage } from '@/sync/domains/state/storageStore';
import { act } from 'react-test-renderer';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { collectUnexpectedRawTextNodes, flushHookEffects, renderScreen } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const profileState = vi.hoisted(() => ({
    resolveProfile: null as null | ((profile: unknown) => void),
    // A real auth context keeps one credentials object for the session.
    auth: { credentials: { token: 'token' } },
    router: null as null | { spies: { push: { mock: { calls: unknown[][] } } } },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const router = createExpoRouterMock({ params: { id: 'user-1' } });
    profileState.router = router;
    return router.module;
});
vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => profileState.auth,
}));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => vi.fn() }));
vi.mock('@/track', () => ({ trackFriendsConnect: vi.fn() }));
// The social API is the network boundary.
vi.mock('@/sync/api/social/apiFriends', () => ({
    getUserProfile: vi.fn(() => new Promise((resolve) => {
        profileState.resolveProfile = resolve;
    })),
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { default: UserProfileScreen } = await import('@/app/(app)/user/[id]');
beforeEach(async () => { await homes.reset(); });
afterEach(async () => {
    profileState.resolveProfile = null;
    storage.setState({ friends: {}, friendsLoaded: false });
    setScreenSharingPrivacyActive(false);
    await standardCleanup();
    await homes.reset();
});

describe('UserProfileScreen states', () => {
    it('removes private shared Sessions from the friend list and restores them when sharing ends', async ({ onTestFinished }) => {
        const serverId = await homes.addHome({ name: 'Friends', serverUrl: 'https://friend-privacy.test', accountId: 'viewer' });
        const other = await homes.addHome({ name: 'Other Home', serverUrl: 'https://friend-no-sharing.test',
            accountId: 'other-viewer', active: false });
        const { selectAllHomes } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        await selectAllHomes({ scope: 'device' });
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.session', true)).toBe(true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const disabled = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(disabled, 'sharing.session', false)).toBe(true);
        homes.answer(other, '/v1/features', { body: disabled });
        homes.answer(other, '/v1/features/authenticated', { body: disabled });
        primeServerFeaturesSnapshot({ serverId: other, snapshot: { status: 'ready', features: disabled } });
        storage.getState().applyFriends([{ id: 'user-1', name: 'Ada', firstName: 'Ada', lastName: null, username: 'ada',
            bio: null, avatar: null, badges: [], status: 'friend', publicKey: null }]);
        const profile = storage.getState().profile;
        onTestFinished(() => { storage.setState({ profile }); });
        storage.setState({ isDataReady: true, profile: { ...profile, id: 'viewer' } });
        storage.getState().applyServerScopedSessionListRows(serverId, [
            createSessionListRenderableSessionFixture({ id: 'private', serverId, ownerAccountId: 'user-1', accessLevel: 'edit',
                metadata: { summaryText: 'Secret launch', path: '/secret', host: 'tester.local' } }),
            createSessionListRenderableSessionFixture({ id: 'public', serverId, ownerAccountId: 'user-1', accessLevel: 'edit',
                metadata: { summaryText: 'Public plan', path: '/public', host: 'tester.local' } }),
        ], { source: 'ordinary', mode: 'replace' });
        const screen = await renderScreen(<UserProfileScreen />);
        await flushHookEffects();
        await act(async () => {
            profileState.resolveProfile?.({ id: 'user-1', firstName: 'Ada', lastName: null, username: 'ada', bio: null,
                avatar: null, status: 'friend', publicKey: null });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Secret launch'));
        expect(screen.getTextContent()).toContain('Public plan');
        expect(screen.getTextContent()).toContain('@ada');
        // A friend can be allowed to steer: the row says which access this Session gives.
        expect(screen.getTextContent()).toContain('session.access.edit');
        expect(screen.getTextContent()).not.toContain('session.sharing.viewOnly');
        await act(async () => {
            storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
            storage.getState().setSessionTagAssignmentsOptimistic(serverId, 'private', ['private']);
            setScreenSharingPrivacyActive(true);
        });
        expect(screen.getTextContent()).not.toContain('Secret launch');
        expect(screen.getTextContent()).toContain('Public plan');
        await act(async () => setScreenSharingPrivacyActive(false));
        expect(screen.getTextContent()).toContain('Secret launch');
        await act(async () => { await setActiveServerId(other, { scope: 'device' }); });
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Public plan'));
    });

    it('renders an unnamed Account without an empty username line', async () => {
        const screen = await renderScreen(<UserProfileScreen />);
        try {
            await flushHookEffects();
            await act(async () => {
                profileState.resolveProfile?.({ id: 'user-1', firstName: null, lastName: null, username: '', bio: null,
                    avatar: null, status: 'none', publicKey: null });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('accountDisplay.unnamed'));
            expect(screen.getTextContent()).not.toContain('@');
        } finally { await screen.unmount(); }
    });

    it('keeps the page header while the person loads and when they are not found', async () => {
        const screen = await renderScreen(React.createElement(UserProfileScreen));
        await flushHookEffects({ cycles: 2, turns: 1 });

        // Loading: the page keeps its identity instead of a bare spinner.
        expect(screen.findAllByProps({ testID: 'user-profile.header' }).length).toBeGreaterThan(0);

        await React.act(async () => {
            profileState.resolveProfile?.(null);
            await flushHookEffects({ cycles: 2, turns: 1 });
        });

        expect(screen.getTextContent()).toContain('errors.userNotFound');
        expect(screen.findAllByProps({ testID: 'user-profile.header' }).length).toBeGreaterThan(0);
    });

    it('settles on the not-found state when there are no credentials to read the person with', async () => {
        const credentials = profileState.auth.credentials;
        // A credential-free runtime (the Demo) never reads a profile: the wait must still end.
        (profileState.auth as { credentials: unknown }).credentials = null;
        try {
            const screen = await renderScreen(React.createElement(UserProfileScreen));
            await flushHookEffects({ cycles: 2, turns: 1 });
            expect(screen.getTextContent()).toContain('errors.userNotFound');
            expect(screen.findAllByProps({ testID: 'user-profile.loading' })).toHaveLength(0);
        } finally {
            profileState.auth.credentials = credentials;
        }
    });

    it('offers friendship to another person but no friendship action on the viewer\'s own profile', async () => {
        const profile = storage.getState().profile;
        const resolveAs = async (screen: Awaited<ReturnType<typeof renderScreen>>, status: string) => {
            await flushHookEffects({ cycles: 2, turns: 1 });
            await React.act(async () => {
                profileState.resolveProfile?.({ id: 'user-1', firstName: 'Ada', lastName: null, username: 'ada', bio: null,
                    avatar: null, status, publicKey: null });
                await flushHookEffects({ cycles: 2, turns: 1 });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('@ada'));
        };
        const friendshipActions = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen
            .findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('user-profile.friendship.'))
            .map(node => node.props.testID as string);
        try {
            // Someone else with no relationship yet: the one forward action is offered.
            storage.setState({ profile: { ...profile, id: 'viewer' } });
            const other = await renderScreen(React.createElement(UserProfileScreen));
            await resolveAs(other, 'none');
            expect(friendshipActions(other)).toContain('user-profile.friendship.request');
            await other.unmount();

            // The Home reports `none` for the viewer's own id too; the page must not offer friendship to yourself.
            storage.setState({ profile: { ...profile, id: 'user-1' } });
            const own = await renderScreen(React.createElement(UserProfileScreen));
            await resolveAs(own, 'none');
            expect(friendshipActions(own)).toEqual([]);
        } finally {
            storage.setState({ profile });
        }
    });

    it('leads the viewer to edit their own profile and says whose page it is only when nothing follows the header', async () => {
        const profile = storage.getState().profile;
        const open = async (badges: ReadonlyArray<{ id: string; label: string; url: string }>) => {
            const screen = await renderScreen(React.createElement(UserProfileScreen));
            await flushHookEffects({ cycles: 2, turns: 1 });
            await React.act(async () => {
                profileState.resolveProfile?.({ id: 'user-1', firstName: 'Ada', lastName: null, username: 'ada', bio: null,
                    avatar: null, status: 'none', badges, publicKey: null });
                await flushHookEffects({ cycles: 2, turns: 1 });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('@ada'));
            return screen;
        };
        try {
            // Another person: their page keeps its friendship action and has no own-profile parts.
            storage.setState({ profile: { ...profile, id: 'viewer' } });
            const other = await open([]);
            expect(other.findHostByTestId('user-profile.edit-profile')).toBeNull();
            expect(other.findHostByTestId('user-profile.own-profile')).toBeNull();
            await other.unmount();

            // Your own profile with nothing below the header: it says whose page this is, and its action edits it.
            storage.setState({ profile: { ...profile, id: 'user-1' } });
            const own = await open([]);
            expect(own.findHostByTestId('user-profile.own-profile')).not.toBeNull();
            expect(own.getTextContent()).toContain('detailPages.person.ownProfileTitle');
            expect(own.getTextContent()).toContain('detailPages.person.ownProfileBody');
            expect(collectUnexpectedRawTextNodes(own.tree.toJSON())).toEqual([]);
            const pushes = profileState.router!.spies.push.mock.calls.length;
            await own.pressByTestIdAsync('user-profile.edit-profile');
            expect(profileState.router!.spies.push.mock.calls.slice(pushes)).toEqual([['/settings/account']]);
            await own.unmount();

            // With linked accounts listed under the header, the page is not empty: no card, the action stays.
            const linked = await open([{ id: 'github', label: 'ada', url: 'https://github.com/ada' }]);
            expect(linked.getTextContent()).toContain('detailPages.person.linkedAccountsTitle');
            expect(linked.findHostByTestId('user-profile.own-profile')).toBeNull();
            expect(linked.findHostByTestId('user-profile.edit-profile')).not.toBeNull();
        } finally {
            storage.setState({ profile });
        }
    });
});
