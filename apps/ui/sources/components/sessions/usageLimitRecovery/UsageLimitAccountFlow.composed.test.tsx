import * as React from 'react';
import { Pressable } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { SessionWorkSourcesProvider } from '@/components/sessions/work/sessionWorkSources';
import { renderScreen } from '@/dev/testkit';
import { act } from '@/dev/testkit/hooks/renderHook';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { UsageLimitAccountFlow } from './UsageLimitAccountFlow';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const request = createSessionReadBatchFetchBoundary(homes.request);
installHomeGovernanceBoundaries({ ...homes, request });
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
afterEach(() => homes.reset());

it.each(['ordinary', 'linked'] as const)('shows who went on after the account change (%s)', async mode => {
    const serverUrl = `https://work-account-progress-${mode}.test`;
    const accountId = 'progress-owner';
    const machineId = 'progress-machine';
    const serverId = await homes.addHome({ name: 'workers', serverUrl, accountId,
        serverIdentityId: `srv_work_account_progress_${mode}`, currentAccount: true, active: true });
    const selectedServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('anthropic')!;
    const limited = stayInChargeWorkSources({ limited: true });
    const free = stayInChargeWorkSources({ limited: false });
    const helper = limited.projection.sessions.find(item => item.usageLimit && item.open.kind === 'session');
    if (!helper || helper.open.kind !== 'session') throw new Error('Expected the held helper Session');
    const helperId = helper.open.sessionId;
    const now = helper.usageLimit!.interruptedAtMs;
    const sessions = [limited.sessionId, helperId].map(id => createSessionFixture({ id, serverId, active: true,
        activeAt: now, latestTurnId: `interrupted:${id}`, latestTurnStatus: 'failed', latestTurnStatusObservedAt: now,
        metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', machineId, flavor: 'claude' } }));
    for (const session of sessions) {
        await answerExternalActionAccountForHome(homes, serverId, { machineId, sessionId: session.id,
            actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, tokenEpoch: 0,
            execute: () => { throw new Error('Expected the direct auth switch RPC'); } });
        homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
    }
    const continuationLocalId = 'account-continuation-helper';
    const linkedTurnId = 'linked-after-account-change';
    const lookup = `/v2/sessions/${helperId}/messages/by-local-id/${continuationLocalId}`;
    let linkedTurn: 'in_progress' | 'failed' | null = null;
    homes.answer(serverId, lookup, { select: () => linkedTurn ? { body: { message: {
        id: 'continued-input', seq: 2, localId: continuationLocalId, messageRole: 'user',
        createdAt: now + 2, updatedAt: now + 2, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue.' } } },
        acceptedTurnId: linkedTurnId, turn: { turnId: linkedTurnId, status: linkedTurn, startedAt: now + 2, updatedAt: now + 2 },
    } } } : { status: 404, body: { error: 'not_found' } } });
    installSessionActionRpcBoundary(({ method, params }) => {
        if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS}`)) {
            return { ok: true, options: [{ label: 'Alternate', routing: { agentId: 'claude', selectedServiceId,
                bindings: { v: 2, bindingsByServiceId: {
                    [selectedServiceId]: { source: 'connected', selection: 'profile', profileId: 'alternate' },
                } } } }] };
        }
        if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`)) {
            const linked = mode === 'linked' && params && typeof params === 'object' && 'sessionId' in params && params.sessionId === helperId;
            return { ok: true, action: 'metadata_updated',
                ...(linked ? { continuationV1: { status: 'admitted', localId: continuationLocalId } } : {}) };
        }
        throw new Error(`Unexpected daemon request: ${method}`);
    });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request });
    const lead = { address: { serverId, sessionId: limited.sessionId }, agentId: 'claude' };
    const screenView = (source: typeof limited, isLimited: boolean) => (
        <SessionWorkSourcesProvider value={{ ...source, serverId,
            projection: { ...source.projection, sessions: source.projection.sessions.filter(item => item.key === helper.key) } }}>
            <UsageLimitAccountFlow lead={{ ...lead, limited: isLimited, interruptedAtMs: isLimited ? now : null }}
                nowMs={now} resetAtMs={null} onChooseOther={() => { throw new Error('Expected crew account flow'); }}>
                {open => <Pressable testID="use-another-account" onPress={open} />}
            </UsageLimitAccountFlow>
        </SessionWorkSourcesProvider>
    );
    try {
        storage.getState().applySessions(sessions);
        const screen = await renderScreen(screenView(limited, true), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
        });
        await screen.pressByTestIdAsync('use-another-account');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('stayInCharge.useAccount', { account: 'Alternate' })));
        await screen.pressByTestIdAsync('session-usageLimit-ways:account:choose');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('stayInCharge.setTitle', { account: 'Alternate' })));
        await screen.update(screenView(free, false));
        expect(screen.getTextContent()).toContain(t('stayInCharge.setTitle', { account: 'Alternate' }));
        expect(screen.getTextContent()).not.toContain(t('stayInCharge.allOnTitle'));

        const observeTurn = async (sessionId: string, turnId = `new:${sessionId}`, status: 'in_progress' | 'failed' = 'in_progress') => {
            const session = sessions.find(item => item.id === sessionId);
            if (!session) throw new Error(`Unknown fixture Session ${sessionId}`);
            await act(async () => storage.getState().applySessions([{ ...session,
                latestTurnId: turnId, latestTurnStatus: status, latestTurnStatusObservedAt: now + 1 }]));
        };
        await observeTurn(limited.sessionId);
        expect(screen.getTextContent()).toContain(t('stayInCharge.setTitle', { account: 'Alternate' }));
        expect(screen.getTextContent()).not.toContain(t('stayInCharge.allOnTitle'));

        await observeTurn(helperId);
        if (mode === 'linked') {
            expect(screen.getTextContent()).not.toContain(t('stayInCharge.allOnTitle'));
            linkedTurn = 'in_progress';
            await observeTurn(helperId, linkedTurnId);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('stayInCharge.allOnTitle')));
            linkedTurn = 'failed';
            await observeTurn(helperId, linkedTurnId, 'failed');
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-usageLimit-went-on-again')).not.toBeNull());
            // It ended without a limit, so nothing claims one.
            expect(screen.getTextContent()).toContain(t('stayInCharge.stoppedBody'));
            expect(screen.getTextContent()).not.toContain(t('stayInCharge.stuckBody', { account: 'Alternate' }));
            return;
        }
        expect(screen.getTextContent()).toContain(t('stayInCharge.allOnTitle'));
        await screen.pressByTestIdAsync('session-usageLimit-went-on-close');
        expect(screen.findByTestId('use-another-account')).not.toBeNull();
    } finally {
        await connection.dispose();
    }
});
