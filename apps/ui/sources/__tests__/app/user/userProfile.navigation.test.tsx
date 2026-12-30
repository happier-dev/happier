import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
import type { UserProfile } from '@/sync/domains/social/friendTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { handleRelationshipUpdatedSocketUpdate } from '@/sync/engine/social/syncFeed';
import { t } from '@/text';
import { router } from 'expo-router';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { default: UserProfileScreen } = await import('@/app/(app)/user/[id]');

const accountId = 'viewer';
const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
const alice = { id: 'alice', name: 'Alice', firstName: 'Alice', lastName: null, username: 'alice', bio: null,
    avatar: null, status: 'none', publicKey: null, badges: [] } satisfies UserProfile;
const bob = { ...alice, id: 'bob', name: 'Bob', firstName: 'Bob', username: 'bob' } as const;
let serverId: string;

async function openAlice() {
    router.setParams({ id: alice.id });
    return await renderScreen(<InjectedAuthProvider credentials={credentials}><UserProfileScreen /></InjectedAuthProvider>);
}

beforeEach(async () => {
    vi.clearAllMocks();
    await homes.reset();
    serverId = await homes.addHome({ name: 'People', serverUrl: 'https://people-profile.test', accountId, credentials });
    await homes.selectHomes([serverId]);
});

afterEach(async () => { await homes.reset(); });

describe('Person route profile settlement', () => {
    it('shows only this Person’s list-only shared Sessions and honors recording privacy', async () => {
        const profile = storage.getState().profile;
        const friend = { ...alice, status: 'friend' } as const;
        storage.setState({ profile: { ...profile, id: accountId }, isDataReady: true });
        storage.getState().applyFriends([friend]);
        homes.answer(serverId, `/v1/user/${alice.id}`, { body: { user: friend } });
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.session', true)).toBe(true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        storage.getState().applyServerScopedSessionListRows(serverId, [
            createSessionListRenderableSessionFixture({ id: 'from-alice', serverId, ownerAccountId: alice.id, accessLevel: 'view',
                metadata: { summaryText: 'Alice shared a plan', path: '', host: '' } }),
            createSessionListRenderableSessionFixture({ id: 'from-bob', serverId, ownerAccountId: bob.id, accessLevel: 'view',
                metadata: { summaryText: 'Bob shared a plan', path: '', host: '' } }),
        ], { source: 'ordinary', mode: 'replace' });
        expect(storage.getState().sessions['from-alice']).toBeUndefined();
        const screen = await openAlice();
        try {
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(t('friends.sharedSessions'));
                expect(screen.getTextContent()).toContain('Alice shared a plan');
            });
            expect(screen.getTextContent()).not.toContain('Bob shared a plan');
            await act(async () => {
                storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
                storage.getState().setSessionTagAssignmentsOptimistic(serverId, 'from-alice', ['private']);
                setScreenSharingPrivacyActive(true);
            });
            expect(screen.getTextContent()).not.toContain('Alice shared a plan');
        } finally {
            setScreenSharingPrivacyActive(false);
            await screen.unmount();
            storage.getState().applyFriends([]);
            storage.setState({ profile });
        }
    });

    it.each(['relationship event', 'friends snapshot'] as const)('updates the open Person page after remote decline and accept via %s', async (delivery) => {
        const viewer = { ...alice, id: accountId, name: 'Viewer', firstName: 'Viewer', username: accountId };
        const requestedAlice = { ...alice, status: 'requested' } as const;
        const originalProfile = storage.getState().profile;
        storage.setState({ profile: { ...originalProfile, id: accountId } });
        storage.getState().applyFriends([requestedAlice]);
        homes.answer(serverId, `/v1/user/${alice.id}`, { body: { user: requestedAlice } });
        const screen = await openAlice();
        async function deliver(status: 'none' | 'requested' | 'friend', timestamp: number) {
            if (delivery === 'friends snapshot') {
                await act(async () => storage.getState().applyFriends(status === 'none' ? [] : [{ ...alice, status }]));
                return;
            }
            await act(async () => handleRelationshipUpdatedSocketUpdate({
                relationshipUpdate: {
                    fromUserId: alice.id, toUserId: accountId, status, timestamp,
                    fromUser: { ...alice, status }, toUser: viewer,
                },
                applyRelationshipUpdate: storage.getState().applyRelationshipUpdate,
                // Demand refresh is separate from applying a relationship update as it arrives.
                invalidateFriends: () => {},
                invalidateFeed: () => {},
            }));
        }

        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('friends.cancelRequest')));
            await deliver('none', 1);
            expect.soft(screen.getTextContent()).toContain(t('friends.requestFriendship'));
            expect.soft(screen.getTextContent()).not.toContain(t('friends.cancelRequest'));
            await deliver('requested', 2);
            expect(screen.getTextContent()).toContain(t('friends.cancelRequest'));
            await deliver('friend', 3);
            expect.soft(screen.getTextContent()).toContain(t('friends.alreadyFriends'));
            expect.soft(screen.getTextContent()).toContain(t('friends.removeFriend'));
            expect.soft(screen.getTextContent()).not.toContain(t('friends.cancelRequest'));
        } finally {
            await screen.unmount();
            await deliver('none', 4);
            storage.setState({ profile: originalProfile });
        }
    });

    it.each(['success', 'failure'] as const)('leaves Bob open after the previous Alice request returns %s', async (outcome) => {
        const aliceReply = createDeferred<void>();
        const bobReply = createDeferred<void>();
        homes.answer(serverId, `/v1/user/${alice.id}`, { respondAfter: aliceReply.promise,
            ...(outcome === 'success' ? { body: { user: alice } } : { status: 403, body: { error: 'forbidden' } }) });
        homes.answer(serverId, `/v1/user/${bob.id}`, { respondAfter: bobReply.promise, body: { user: bob } });
        const screen = await openAlice();
        try {
            await waitForHomeGovernance(() => expect(homes.requestsFor(`/v1/user/${alice.id}`)).toHaveLength(1));
            await act(async () => { router.setParams({ id: bob.id }); });
            await waitForHomeGovernance(() => expect(homes.requestsFor(`/v1/user/${bob.id}`)).toHaveLength(1));
            await act(async () => { bobReply.resolve(); });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('@bob'));

            await act(async () => {
                aliceReply.resolve();
                await flushHookEffects();
            });
            expect.soft(screen.getTextContent()).toContain('@bob');
            expect.soft(screen.getTextContent()).not.toContain('@alice');
            expect(Modal.alert).not.toHaveBeenCalled();
        } finally {
            aliceReply.resolve();
            bobReply.resolve();
            await screen.unmount();
        }
    });

    it('does not navigate Back when the person dismisses an alert from the previous profile', async () => {
        homes.answer(serverId, `/v1/user/${alice.id}`, { status: 403, body: { error: 'forbidden' } });
        homes.answer(serverId, `/v1/user/${bob.id}`, { body: { user: bob } });
        const screen = await openAlice();
        try {
            await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledWith(t('errors.failedToLoadProfile'), '',
                expect.arrayContaining([expect.objectContaining({ text: t('common.ok'), onPress: expect.any(Function) })])));
            const previousOk = vi.mocked(Modal.alert).mock.lastCall?.[2]?.[0]?.onPress;
            expect(previousOk).toBeTypeOf('function');
            await act(async () => { router.setParams({ id: bob.id }); });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('@bob'));

            await act(async () => { previousOk?.(); });
            expect(router.back).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });
});
