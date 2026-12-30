import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { InboxAccountCause } from '@/activity/presentation/inboxSharedCauses';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { renderScreen } from '@/dev/testkit';
import { act } from '@/dev/testkit/hooks/renderHook';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { teamCredentialPoolProfileFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { InboxAccountCauseRow } from './InboxAccountCauseRow';
import { InboxCauseDetail } from './InboxCauseDetail';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: () => '/inbox' }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const request = createSessionReadBatchFetchBoundary(homes.request);
installHomeGovernanceBoundaries({ ...homes, request });
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
afterEach(() => homes.reset());

const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
const serviceId = `${service.pluginId}/${service.localId}`;

it('signs one account in once and gives it back to each Session it stopped, keeping what that Session draws it from', async () => {
    const serverUrl = 'https://signed-out-account.test';
    const accountId = 'account-owner';
    const machineId = 'account-machine';
    const serverId = await homes.addHome({ name: 'studio', serverUrl, accountId, serverIdentityId: 'srv_signed_out_account', currentAccount: true, active: true });
    const now = Date.now();
    // One draws the account from a pool and also asks something of its own; the last Session's restart is refused the first time.
    const sessions = Object.entries({ tax: null, emails: 'fallbacks', receipts: null }).map(([id, groupId]) => ({ groupId, session: createSessionFixture({
        id, serverId, active: true, activeAt: now, latestTurnId: `${id}-turn`, latestTurnStatus: 'failed', latestTurnStatusObservedAt: now,
        metadata: { ...createSessionFixture().metadata, name: id, path: '/repo', host: 'test', machineId, flavor: 'claude' } }) }));
    for (const { session } of sessions) {
        await answerExternalActionAccountForHome(homes, serverId, { machineId, sessionId: session.id,
            actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, tokenEpoch: 0,
            execute: () => { throw new Error('Expected the direct auth switch RPC'); } });
        homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
    }
    const profile = (signedIn: boolean) => {
        const parsed = teamCredentialPoolProfileFixture({ id: accountId, service, accounts: [{ accountId: 'work', name: 'Studio work' }] });
        return { ...parsed, connectedAccountsV4: parsed.connectedAccountsV4.map(account => ({ ...account, status: signedIn ? account.status : 'needs_reauth' as const })) };
    };
    homes.answer(serverId, '/v1/account/profile', { body: profile(false) });
    const option = (label: string, binding: Record<string, unknown>) => ({ label, routing: { agentId: 'claude', selectedServiceId: serviceId,
        bindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', ...binding } } } } });
    const switched: unknown[] = [];
    let refusals = 1;
    installSessionActionRpcBoundary(({ method, params }) => {
        if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS}`)) {
            return { ok: true, options: [option('Alternate', { selection: 'profile', profileId: 'alternate' }),
                option('Studio work', { selection: 'profile', profileId: 'work' }), option('Fallbacks', { selection: 'group', groupId: 'fallbacks' })] };
        }
        if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`)) {
            switched.push(params);
            if (params && typeof params === 'object' && 'sessionId' in params && params.sessionId === 'receipts' && refusals-- > 0) return { ok: false, errorCode: 'restart_failed' };
            return { ok: true, action: 'restart_requested', continuationV1: { status: 'admitted', localId: 'continued' } };
        }
        throw new Error(`Unexpected daemon request: ${method}`);
    });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request });
    const cause = (resumed: readonly string[]): InboxAccountCause => ({ kind: 'account', key: 'work-account', serverId, serviceId, profileId: 'work', sinceMs: now,
        affected: sessions.map(({ session, groupId }) => ({ itemKey: session.id, standing: resumed.includes(session.id) ? 'resumed' : session.id === 'emails' ? 'needs_you' : 'waiting', turnId: `${session.id}-turn`, groupId,
            held: !resumed.includes(session.id),
            address: { kind: 'session', serverId, id: session.id }, titleSource: { serverId, sessionId: session.id } })) });
    // The list keeps the row beside its open detail: what is pressed in one shows in the other.
    const row = (resumed: readonly string[] = []) => <><InboxAccountCauseRow cause={cause(resumed)} wide onOpen={() => {}} /><InboxCauseDetail cause={cause(resumed)} /></>;
    try {
        storage.getState().applySessions(sessions.map(({ session }) => session));
        const screen = await renderScreen(row(), { wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider> });
        const says = (id: string) => String(screen.findHostByTestId(`inbox.cause.worker.${id}`)?.props.accessibilityLabel);
        const button = 'inbox.cause.work.repair';
        await waitForHomeGovernance(() => expect(screen.findByTestId(button)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Studio work');
        expect(screen.getTextContent()).toContain(t('inbox.work.sharedCause.waitToGoOn', { count: 3 }));

        // Leaving the sign-in changes nothing.
        await screen.pressByTestIdAsync(button);
        await act(async () => { vi.mocked(Modal.show).mock.calls.at(-1)![0].onRequestClose?.(); });
        expect(switched).toEqual([]);
        // Another account connected in its place is not the one these Sessions run on.
        await screen.pressByTestIdAsync(button);
        await act(async () => { vi.mocked(Modal.show).mock.calls.at(-1)![0].props?.onResult({ kind: 'connected', account: { service, accountId: 'another' } }); });
        expect(switched).toEqual([]);

        await screen.pressByTestIdAsync(button);
        expect(vi.mocked(Modal.show).mock.calls.at(-1)![0].props).toMatchObject({ request: { intent: 'reconnect', account: { service, accountId: 'work' } } });
        await act(async () => {
            storage.setState(state => ({ profile: { ...state.profile, connectedAccountsV4: profile(true).connectedAccountsV4 } }));
            vi.mocked(Modal.show).mock.calls.at(-1)![0].props?.onResult({ kind: 'connected', account: { service, accountId: 'work' } });
        });
        await waitForHomeGovernance(() => expect(says('receipts')).toContain(t('connectedServices.authSwitch.errors.restartFailed')));
        const asked = (id: string, binding: Record<string, unknown>) => expect.objectContaining({ sessionId: id, rematerializeServiceId: serviceId,
            bindings: expect.objectContaining({ bindingsByServiceId: { [serviceId]: expect.objectContaining(binding) } }) });
        expect(switched).toHaveLength(3);
        expect(switched).toEqual(expect.arrayContaining([
            asked('tax', { selection: 'profile', profileId: 'work' }), asked('receipts', { selection: 'profile', profileId: 'work' }),
            asked('emails', { selection: 'group', groupId: 'fallbacks' }),
        ]));
        // Its own request stays said beside it.
        expect(says('emails')).toContain(t('inbox.work.sharedCause.needsYou'));
        // Given back is not going on: that shows only with a Session's own next turn.
        expect(says('tax')).toContain(t('inbox.work.sharedCause.noUpdate'));

        await screen.update(row(['tax', 'emails']));
        expect(screen.getTextContent()).toContain(t('inbox.work.sharedCause.resumedOf', { resumed: 2, count: 3 }));
        const opened = vi.mocked(Modal.show).mock.calls.length;
        await screen.pressByTestIdAsync(button);
        await waitForHomeGovernance(() => expect(switched).toHaveLength(4));
        expect(switched.at(-1)).toMatchObject({ sessionId: 'receipts' });
        expect(vi.mocked(Modal.show).mock.calls).toHaveLength(opened);
        await waitForHomeGovernance(() => expect(screen.findByTestId(button)).toBeNull());
    } finally { await connection.dispose(); }
});
