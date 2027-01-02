import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { planExistingSessionChanges } from '@happier-dev/protocol/sessions/authoring/existingSessionPlanner';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome, createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { changeUsageLimitAccounts, projectCommonUsageLimitAccountChoices } from '@/components/sessions/usageLimitRecovery/usageLimitAccountWindow';
import { projectWork, type WorkProjection } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { storage } from '@/sync/domains/state/storage';
import type { SessionConnectedServiceAuthSwitchOption } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { registerAccountSettingsDaemonSpawnPreparation } from '@/sync/ops/accountSettingsDaemonSpawnPreparation';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { executeBulkSessionChanges, isBulkSessionRetryable, type BulkSessionChangeRow } from './executeBulkSessionChanges';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const authSwitchCalls = new Map<string, { method: string; params: unknown }>();
const authSwitchCallsBySession = new Map<string, unknown>();
const optionsBySession = new Map<string, readonly SessionConnectedServiceAuthSwitchOption[]>();
installSessionActionRpcBoundary(({ method, params }, { serverUrl }) => {
    if (method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS}`) && typeof params === 'object'
        && params && 'sessionId' in params && typeof params.sessionId === 'string') {
        return { ok: true, options: optionsBySession.get(params.sessionId) ?? [] };
    }
    if (!serverUrl || !method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`)) {
        throw new Error(`Unexpected daemon request: ${method}`);
    }
    authSwitchCalls.set(new URL(serverUrl).origin, { method, params });
    if (typeof params === 'object' && params && 'sessionId' in params && typeof params.sessionId === 'string') {
        authSwitchCallsBySession.set(params.sessionId, params);
        if (params.sessionId === 'withdrawn-worker') {
            return { ok: false, errorCode: 'team_credential_access_removed',
                diagnostics: { application: { status: 'partial_applied_pending_reconciliation' } } };
        }
        if (params.sessionId === 'refused-worker') return { ok: false, errorCode: 'profile_disconnected' };
    }
    return { ok: true, action: 'metadata_updated' };
});

it('keeps each limited worker’s routing and distinguishes a refusal from an account change awaiting reconciliation', async () => {
    const serverUrl = 'https://work-account.test';
    const accountId = 'owner';
    const machineId = 'workers-machine';
    const serverId = await homes.addHome({ name: 'workers', serverUrl, accountId,
        serverIdentityId: 'srv_work_account', currentAccount: true, active: true });
    const selectedServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex')!;
    const otherServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('anthropic')!;
    const workers = ['changed-worker', 'refused-worker', 'withdrawn-worker'].map((sessionId, index) => ({
        key: `session:${sessionId}`, title: sessionId, agentId: 'codex', address: { sessionId, serverId }, machineId,
        routing: { agentId: 'codex', selectedServiceId,
            bindings: { v: 2 as const, bindingsByServiceId: {
                [selectedServiceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'alternate' },
                [otherServiceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: `preserved-${index}` },
            } } },
    }));
    for (const { address: { sessionId } } of workers) {
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId, sessionId, actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, tokenEpoch: 0,
            execute: () => { throw new Error('Expected the Session auth switch RPC'); },
        });
        const session = createSessionFixture({ id: sessionId, active: true,
            metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', machineId, flavor: 'codex' } });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
    }
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request });
    try {
        const context = { surface: 'ui', serverId } as const;
        const executeConfirmed = createFrontDoorActionExecute().confirmed;
        const scope = { serverId, accountId };
        const options = workers.map(({ routing, ...worker }) => ({ ...worker, options: [{ routing, label: 'Alternate' }] }));
        const [account] = projectCommonUsageLimitAccountChoices(scope, options);
        expect(account?.targets).toHaveLength(3);
        expect(projectCommonUsageLimitAccountChoices(scope, [options[0]!, { ...options[1]!, options: [] }])).toEqual([]);
        const results = await changeUsageLimitAccounts({ account: account!, context, executeConfirmed });
        expect(results, JSON.stringify(results)).toMatchObject([
            { outcome: { target: { address: workers[0]!.address }, status: 'done' }, changed: true },
            { outcome: { target: { address: workers[1]!.address }, status: 'refused', code: 'profile_disconnected' }, changed: false },
            { outcome: { target: { address: workers[2]!.address }, status: 'unconfirmed', code: 'team_credential_access_removed' },
                changed: null },
        ]);
        for (const worker of workers) expect(authSwitchCallsBySession.get(worker.address.sessionId)).toMatchObject({
            agentId: worker.routing.agentId, bindings: worker.routing.bindings,
        });
    } finally {
        await connection.dispose();
    }
});

it('keeps an account change separate from going on and retries only the refused helper after the window closes', async () => {
    const { useUsageLimitAccountChange } = await import('@/components/sessions/usageLimitRecovery/useUsageLimitAccountChange');
    const serverUrl = 'https://work-account-window.test';
    const accountId = 'window-owner';
    const machineId = 'window-machine';
    const serverId = await homes.addHome({ name: 'workers', serverUrl, accountId,
        serverIdentityId: 'srv_work_account_window', currentAccount: true, active: true });
    const now = Date.now();
    const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt: now,
        usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'unknown', recoverability: 'unknown' } } as const;
    const selectedServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('openai-codex')!;
    const otherServiceId = readBuiltInLegacyConnectedAccountServiceKeyIngress('anthropic')!;
    const sessions = ['lead-worker', 'refused-worker'].map(id => createSessionFixture({ id, serverId, active: true,
        activeAt: now, latestTurnStatus: 'failed', latestTurnStatusObservedAt: now, lastRuntimeIssue: issue,
        metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', machineId, flavor: 'codex' } }));
    for (const [index, session] of sessions.entries()) {
        await answerExternalActionAccountForHome(homes, serverId, { machineId, sessionId: session.id,
            actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, tokenEpoch: 0,
            execute: () => { throw new Error('Expected the direct auth switch RPC'); } });
        homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        const option = (profileId: string): SessionConnectedServiceAuthSwitchOption => ({ label: profileId,
            routing: { agentId: 'codex', selectedServiceId, bindings: { v: 2, bindingsByServiceId: {
                [selectedServiceId]: { source: 'connected', selection: 'profile', profileId },
                [otherServiceId]: { source: 'connected', selection: 'profile', profileId: `preserved-${index}` },
            } } } });
        optionsBySession.set(session.id, [option('alternate'), option(`private-${index}`)]);
    }
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request });
    const lead = { address: { serverId, sessionId: sessions[0]!.id }, agentId: 'codex' };
    const helper = sessions[1]!;
    storage.getState().applySessions(sessions);
    const projection = projectWork({ sessionId: lead.address.sessionId, serverId, accountId, reportSessions: [{
        sessionId: helper.id, managerSessionId: lead.address.sessionId, title: 'Helper', agentId: 'codex', facts: [],
        statusFacts: readSessionWorkStatusFacts(helper, now), stalled: false, archived: false,
    }], agentEntries: [], managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
    expect(projection.sessions[0]?.usageLimit).toMatchObject({ state: 'stopped' });
    const hook = await renderHook(({ work }: { work: WorkProjection | null }) =>
        useUsageLimitAccountChange({ projection: work, lead }), { initialProps: { work: projection } });
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().accounts).toEqual([
            { key: expect.any(String), label: 'alternate', leftRatio: null, staleSince: null },
        ]));
        await act(async () => { await hook.getCurrent().change(hook.getCurrent().accounts?.[0]?.key ?? 'missing-account'); });
        expect(hook.getCurrent().rows).toMatchObject([
            { key: 'lead', changed: 'done', wentOn: 'pending' },
            { key: projection.sessions[0]!.key, changed: 'refused', wentOn: 'pending' },
        ]);
        expect(hook.getCurrent().rows?.[1]?.line).toContain('profile_disconnected');
        await hook.rerender({ work: null });
        expect(hook.getCurrent().accounts).toBeNull();
        expect(hook.getCurrent().account).toBe('alternate');
        authSwitchCallsBySession.clear();
        await act(async () => { await hook.getCurrent().change(hook.getCurrent().account!, ['lead', projection.sessions[0]!.key]); });
        expect([...authSwitchCallsBySession.keys()]).toEqual([helper.id]);
        await act(async () => { hook.getCurrent().close(); });
        expect(hook.getCurrent().rows).toBeNull();
        const heldRun = { ...projection.sessions[0]!, kind: 'background_run', key: 'agent:held-run',
            open: { kind: 'agent_activity', entryId: 'held-run', runId: 'held-run', subagentId: null } } as const;
        await hook.rerender({ work: { ...projection, backgroundRuns: [heldRun] } });
        expect(hook.getCurrent().accounts).toEqual([]);
    } finally {
        await hook.unmount();
        await connection.dispose();
    }
});

const homes = createHomeGovernanceHarness();
const request = createSessionReadBatchFetchBoundary(homes.request);
installHomeGovernanceBoundaries({ ...homes, request });
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
afterEach(async () => { optionsBySession.clear(); await homes.reset(); });

it.each(['delivered', 'reply lost'] as const)('publishes each mixed-Home draft result once (%s)', async (mode) => {
    const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const path = `/v1/actions/${actionId}`;
    const draft = 'Hello from bulk Compose';
    const targets = [];
    const expectedRequests: { serverUrl: string; usedHomeCredential: boolean; target: { kind: string; machineId: string };
        input: Record<string, unknown> }[] = [];
    const delivered: unknown[] = [];
    const sendRequests: { target: BulkSessionChangeRow['target']; accountId: string; requestId: string | undefined }[] = [];
    for (const [accountId, sessionIds] of [['alice', ['shared-id', 'alice-peer']], ['bob', ['shared-id']]] as const) {
        const serverUrl = `https://bulk-${accountId}.test`;
        const serverIdentityId = `srv_bulk_${accountId}`;
        const serverId = await homes.addHome({ name: accountId, serverUrl, accountId,
            serverIdentityId, currentAccount: true, active: accountId === 'alice' });
        const machineId = `${accountId}-machine`;
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const receiver = await createExternalActionAccountHttpBoundary({
            serverUrl, serverIdentityId, accountId, machineId, actionId, tokenEpoch: 0,
            execute: (input, { target, requestHeaders, requestId }) => {
                delivered.push({ serverUrl, target, input, usedHomeCredential: requestHeaders.get('authorization') === `Bearer ${token}` });
                if (typeof input === 'object' && input && 'sessionId' in input && typeof input.sessionId === 'string') {
                    const recipient = 'recipient' in input ? input.recipient : null;
                    const runId = typeof recipient === 'object' && recipient && 'runId' in recipient && typeof recipient.runId === 'string'
                        ? recipient.runId : undefined;
                    sendRequests.push({ target: { serverId, sessionId: input.sessionId, ...(runId ? { runId } : {}) }, accountId, requestId });
                }
                const localId = typeof input === 'object' && input && 'localId' in input ? input.localId : undefined;
                return { status: 'accepted', localId: typeof localId === 'string' ? localId : 'accepted-draft' };
            },
        });
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: receiver.machine } });
        for (const sessionId of sessionIds) {
            const session = createSessionFixture({ id: sessionId, active: true,
                metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', machineId, flavor: 'codex' } });
            homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
            targets.push({ address: { serverId, sessionId }, machineId, agentId: 'codex' });
            expectedRequests.push({ serverUrl, usedHomeCredential: true, target: { kind: 'machine', machineId },
                input: { sessionId, message: draft } });
        }
        for (const route of [path, bindExternalActionExecutionAuthorizationHttpPathV1(actionId)]) {
            homes.answer(serverId, `POST ${route}`, { select: async (_body, { url, init }) => {
                const response = await receiver.handle(new URL(url), init);
                if (!response) throw new Error(`No fixture response for ${route}`);
                if (mode === 'reply lost' && accountId === 'bob' && route === path) {
                    throw new TypeError('Network connection lost during reply');
                }
                return { status: response.status, body: await response.json() };
            } });
        }
    }
    const executeConfirmed = createFrontDoorActionExecute().confirmed;
    const context = { serverId: targets[0]!.address.serverId, surface: 'ui' } as const;
    const submit = (recipients: typeof targets, callbacks?: Pick<Parameters<typeof executeBulkSessionChanges>[0], 'onResult' | 'onSendStarted'>) =>
        executeBulkSessionChanges({ plan: planExistingSessionChanges({}, recipients, draft), executeConfirmed, context, ...callbacks });
    const expectedRows = targets.map(({ address }, index) => expect.objectContaining({
        target: address, state: mode === 'reply lost' && index === 2 ? 'unconfirmed' : 'sent',
    }));
    const control = await submit(targets.slice(0, 2));
    expect(control, JSON.stringify({ control, paths: homes.requests.map(entry => entry.path) })).toEqual(expectedRows.slice(0, 2));
    delivered.length = 0;
    sendRequests.length = 0;
    const updates: unknown[] = [];
    const pending: BulkSessionChangeRow[] = [];
    const results = await submit(targets, { onResult: row => updates.push(row), onSendStarted: row => pending.push(row) });

    expect(results, JSON.stringify(results)).toHaveLength(expectedRows.length);
    expect(results).toEqual(expect.arrayContaining(expectedRows));
    expect(results.filter(isBulkSessionRetryable)).toEqual([]);
    expect(updates).toHaveLength(expectedRows.length);
    expect(updates).toEqual(expect.arrayContaining(expectedRows));
    expect(pending).toHaveLength(expectedRows.length);
    expect(pending).toEqual(expect.arrayContaining(sendRequests.map(({ target, requestId, accountId }) =>
        expect.objectContaining({ target, state: 'applying', sendRequest: { requestId, accountId } }))));
    expect(delivered).toHaveLength(expectedRequests.length);
    expect(delivered).toEqual(expect.arrayContaining(expectedRequests.map(expected => expect.objectContaining({
        ...expected, input: expect.objectContaining(expected.input),
    }))));
});

it('applies bulk auth changes using each Session’s own Home', async () => {
    const sessionId = 'shared-session';
    const targets = [];
    const aliceHome = 'https://bulk-auth-alice.test';
    const bobHome = 'https://bulk-auth-bob.test';
    for (const [accountId, serverUrl] of [['alice', aliceHome], ['bob', bobHome]] as const) {
        const machineId = `${accountId}-machine`;
        const serverId = await homes.addHome({
            name: accountId, serverUrl, accountId,
            serverIdentityId: `srv_bulk_auth_${accountId}`, currentAccount: true, active: accountId === 'alice',
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId, sessionId, actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, tokenEpoch: 0,
            execute: () => { throw new Error('Expected the Session auth switch RPC'); },
        });
        const session = createSessionFixture({ id: sessionId, active: true,
            metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', machineId, flavor: 'codex' } });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
        targets.push({ address: { serverId, sessionId }, machineId, agentId: 'codex' });
    }
    const connection = await restoreServerAccountForTest({
        serverUrl: aliceHome, accountId: 'alice', additionalRequestOrigins: [bobHome],
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) }, request,
    });
    const stopPreparation = registerAccountSettingsDaemonSpawnPreparation(async () => ({ accountSettingsVersionHint: 42 }));
    try {
        const bindings = { v: 2, bindingsByServiceId: {} } as const;
        const results = await executeBulkSessionChanges({
            plan: planExistingSessionChanges({ connectedServices: bindings }, targets),
            context: { surface: 'ui', serverId: targets[0]!.address.serverId },
            executeConfirmed: createFrontDoorActionExecute().confirmed,
        });
        expect(results, JSON.stringify(results)).toEqual(expect.arrayContaining(targets.map(({ address }) =>
            expect.objectContaining({ target: address, state: 'applied' }))));
        const expectedParams = { sessionId, agentId: 'codex', bindings };
        expect(authSwitchCalls.get(aliceHome)).toMatchObject({
            method: `alice-machine:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`,
            params: { ...expectedParams, accountSettingsVersionHint: 42 },
        });
        expect(authSwitchCalls.get(bobHome)).toMatchObject({
            method: `bob-machine:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`, params: expectedParams,
        });
        expect(authSwitchCalls.get(bobHome)?.params).not.toHaveProperty('accountSettingsVersionHint');
    } finally {
        stopPreparation();
        await connection.dispose();
    }
});
