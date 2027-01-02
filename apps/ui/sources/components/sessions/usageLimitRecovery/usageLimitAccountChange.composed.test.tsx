import * as React from 'react';
import { Pressable } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { SessionWorkSourcesProvider } from '@/components/sessions/work/sessionWorkSources';
import { renderScreen } from '@/dev/testkit';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { quotaTestRef, quotaTestResponse, quotaTestSnapshot } from '@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { UsageLimitAccountFlow } from './UsageLimitAccountFlow';
import { useUsageLimitAccountChange } from './useUsageLimitAccountChange';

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

it('says of each chat on its own that it has the new account, while another one still changes', async () => {
    const serverUrl = 'https://work-account-each.test';
    const accountId = 'each-owner';
    const machineId = 'each-machine';
    const serverId = await homes.addHome({ name: 'workers', serverUrl, accountId,
        serverIdentityId: 'srv_work_account_each', currentAccount: true, active: true });
    const selectedServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('anthropic')!;
    const limited = stayInChargeWorkSources({ limited: true });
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
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    installSessionActionRpcBoundary(async ({ method, params }) => {
        if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS}`)) {
            return { ok: true, options: [{ label: 'Alternate', routing: { agentId: 'claude', selectedServiceId,
                bindings: { v: 2, bindingsByServiceId: {
                    [selectedServiceId]: { source: 'connected', selection: 'profile', profileId: 'alternate' },
                } } } }] };
        }
        if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`)) {
            await (JSON.stringify(params).includes(limited.sessionId) ? last : first).promise;
            return { ok: true, action: 'metadata_updated' };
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
        expect(screen.getTextContent()).toContain(t('stayInCharge.changingTitle', { account: 'Alternate' }));
        await act(async () => first.resolve());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('stayInCharge.setTitle', { account: 'Alternate' })));
        await act(async () => last.resolve());
        await screen.pressByTestIdAsync('session-usageLimit-went-on-close');
        expect(screen.findByTestId('use-another-account')).not.toBeNull();
    } finally {
        await connection.dispose();
    }
});

it('takes the age of alternate-account headroom from the real quota store', async () => {
    const serverUrl = 'https://work-account-quota.test';
    const accountId = 'quota-owner';
    const machineId = 'quota-machine';
    const serverId = await homes.addHome({ name: 'workers', serverUrl, accountId,
        serverIdentityId: 'srv_work_account_quota', currentAccount: true, active: true });
    const now = Date.now();
    const oldAt = now - 600_000;
    const readings = [
        { accountId: 'old', label: 'Older account', fetchedAt: oldAt },
        { accountId: 'fresh', label: 'Fresh account', fetchedAt: now },
    ];
    const limited = stayInChargeWorkSources({ limited: true });
    const session = createSessionFixture({ id: limited.sessionId, serverId, active: true, activeAt: now,
        metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', machineId, flavor: 'claude' } });
    homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
    await answerExternalActionAccountForHome(homes, serverId, { machineId, sessionId: session.id,
        actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, tokenEpoch: 0,
        execute: () => { throw new Error('Expected to read alternate accounts without switching'); } });
    const selectedServiceId = buildQualifiedPluginContributionKey(quotaTestRef.service);
    installSessionActionRpcBoundary(async ({ method }) => {
        if (!method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS}`)) {
            throw new Error(`Unexpected daemon request: ${method}`);
        }
        return { ok: true, options: readings.map(reading => ({ label: reading.label, routing: {
            agentId: 'claude', selectedServiceId, bindings: { v: 2, bindingsByServiceId: {
                [selectedServiceId]: { source: 'connected', selection: 'profile', profileId: reading.accountId },
            } },
        } })) };
    });
    homes.answer(serverId, '/v4/connect/qualified/quotas', { select: (_input, { url }) => {
        const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
            QualifiedConnectedAccountRefSchema, new URL(url).searchParams.get('ref')!,
        );
        const reading = readings.find(item => item.accountId === ref.accountId);
        if (!reading) return { status: 404 };
        return { body: quotaTestResponse({ ...quotaTestSnapshot, ref, fetchedAt: reading.fetchedAt, staleAfterMs: 300_000,
            meters: [{ meterId: 'weekly', label: 'Weekly', status: 'ok', unit: 'requests',
                limit: 100, used: 68, utilizationPct: 68, remainingPct: 32, resetsAt: now + 600_000,
                details: { limitCategory: 'usage_limit' } }] }) };
    } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request });
    try {
        storage.getState().applySessions([session]);
        const hook = await renderHook(() => useUsageLimitAccountChange({
            projection: { ...limited.projection, sessions: [] },
            lead: { address: { serverId, sessionId: session.id }, agentId: 'claude' },
        }), { wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().accounts).toEqual([
                expect.objectContaining({ label: 'Older account', leftRatio: 0.32 }),
                expect.objectContaining({ label: 'Fresh account', leftRatio: 0.32 }),
            ]));
            expect(hook.getCurrent().accounts).toEqual([
                expect.objectContaining({ label: 'Older account', leftRatio: 0.32, staleSince: oldAt }),
                expect.objectContaining({ label: 'Fresh account', leftRatio: 0.32, staleSince: null }),
            ]);
        } finally {
            await hook.unmount();
        }
    } finally {
        await connection.dispose();
    }
});
