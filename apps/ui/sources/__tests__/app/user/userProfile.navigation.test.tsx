import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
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
const alice = { id: 'alice', firstName: 'Alice', lastName: null, username: 'alice', bio: null,
    avatar: null, status: 'none', publicKey: null, badges: [] } as const;
const bob = { ...alice, id: 'bob', firstName: 'Bob', username: 'bob' } as const;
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
