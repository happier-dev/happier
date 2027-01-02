import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup, flushHookEffects, createDeferred } from '@/dev/testkit';
import { t } from '@/text';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { OtherAccountFollowV1Schema, type OtherAccountFollowV1, type PersonalRunFollowOnceV1, type PersonalRunFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { RunFollowOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { OtherFollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/followSourceRefTransportV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// Only credential storage, HTTP, Socket.IO and native rendering are replaced.
const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { RunWorkNotifications, RunWorkNotifyOperation } = await import('./RunWorkNotifications');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } = await import('@happier-dev/protocol/sessions/follow/changes');
const { InboxExecutionRunSourceBoundary, useInboxExecutionRunCount, useInboxExecutionRunNeedsYouCount, useInboxExecutionRunSource } = await import('@/hooks/inbox/useInboxExecutionRunSource');
const { notifyExecutionRunActivityFromUpdate } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');
const original = storage.getState();
const executionRunCapabilities = { protocolVersion: 1, capabilities: [{ id: 'tool.executionRuns', kind: 'tool',
    protocol: { version: 2, available: true, features: { detachedScope: true, startAndWait: true, runScopedAgentBindings: true } },
}], checklists: {} };

beforeEach(() => network.resetRequests());
afterEach(async () => { await standardCleanup(); storage.setState(original, true); });
afterAll(() => network.dispose());

async function setup(source: Extract<OtherFollowSourceRefV1, { kind: 'execution_run' | 'workflow_run' }>) {
    const home = await network.addHome(`https://run-follow-${source.runId}.test`, 'run-account');
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features:
        createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } }) } });
    publishAppliedActiveServerRuntimeAvailability(false);
    setActiveServerId(home.id);
    storage.getState().activateProfileScope({ serverId: home.id, accountId: home.accountId });
    storage.setState(state => ({ settings: { ...state.settings, experiments: true,
        featureToggles: { ...state.settings.featureToggles, 'execution.runs': true } } }));
    publishAppliedActiveServerSnapshot({ serverId: home.id, serverUrl: home.serverUrl, generation: 1 });
    network.respond(RPC_METHODS.CAPABILITIES_DESCRIBE, executionRunCapabilities);
    const path = '/v2/account/follows/sources';
    const writes: unknown[] = [];
    let once: PersonalRunFollowOnceV1[] = [];
    let onceDeliveries: PersonalRunFollowOnceOccurrenceV1[] = [];
    let policy: OtherAccountFollowV1['policy'] = { preset: 'quiet' };
    let persistent = true;
    let additionalFollows: readonly OtherAccountFollowV1[] = [];
    let failWrite = false;
    let writeGate: Promise<void> | undefined;
    const follow = () => OtherAccountFollowV1Schema.parse({ source, following: true, persistent,
        policy, once, onceDeliveries });
    const listPath = new URL(resolveSessionFollowActionRequest('follow.list', { receiver: { kind: 'account' }, direction: 'following' }).path,
        home.serverUrl).pathname;
    network.setHttpResponder(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === listPath) return Response.json({ follows: [follow(), ...additionalFollows] });
        if (url.pathname !== path) return null;
        expect(JSON.parse(url.searchParams.get('sourceRef') ?? 'null')).toEqual(source);
        if (init?.method === 'PUT') {
            const body: unknown = JSON.parse(String(init.body));
            writes.push(body);
            await writeGate;
            if (failWrite) return Response.json({ error: 'source_unavailable' }, { status: 503 });
            const cleared = !!body && typeof body === 'object' && 'clearOnceDeliveries' in body && body.clearOnceDeliveries === true;
            const chosen = !!body && typeof body === 'object' && 'once' in body && Array.isArray(body.once) ? body.once : undefined;
            if (body && typeof body === 'object' && 'policy' in body) {
                policy = OtherAccountFollowV1Schema.parse({ ...follow(), policy: body.policy }).policy;
            }
            if (!chosen && !cleared) throw new Error('Expected a one-shot or receipt mutation');
            if (chosen) once = OtherAccountFollowV1Schema.parse({ source, following: true, persistent: true,
                policy: { preset: 'quiet' }, once: chosen }).once ?? [];
            if (cleared) onceDeliveries = [];
            return Response.json({ changed: true, follow: follow() });
        }
        return Response.json({ follow: follow() });
    });
    return { home, path, writes, follow, setOnce: (value: PersonalRunFollowOnceV1[]) => { once = value; },
        failWrite: () => { failWrite = true; },
        holdWrites: (gate: Promise<void>) => { writeGate = gate; },
        setDeliveries: (value: PersonalRunFollowOnceOccurrenceV1[]) => { onceDeliveries = value; },
        oneShotOnly: () => { persistent = false; },
        setAdditionalFollows: (value: readonly OtherAccountFollowV1[]) => { additionalFollows = value; },
        listReads: () => network.httpRequests.filter(request => new URL(request.url).pathname === listPath).length,
        reads: () => network.httpRequests.filter(request => new URL(request.url).pathname === path).length - writes.length };
}

async function setNotification(screen: Awaited<ReturnType<typeof renderScreen>>, runId: string, armed: boolean, condition = 'terminal') {
    await screen.pressByTestIdAsync(`notify-run-${condition}${armed ? '' : '-cancel'}:${runId}`);
    await vi.waitFor(() => expect(screen.findByTestId(`notify-run-${condition}-switch:${runId}`)?.props.value).toBe(armed));
}

describe('Run Notify me through personal Follow', () => {
    it('reads the exact Workflow Follow rather than an authored Habit inventory', async () => {
        const home = await network.addHome('https://run-follow.test', 'run-account');
        primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features:
            createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } }) } });
        publishAppliedActiveServerRuntimeAvailability(false);
        setActiveServerId(home.id);
        storage.getState().activateProfileScope({ serverId: home.id, accountId: home.accountId });
        publishAppliedActiveServerSnapshot({ serverId: home.id, serverUrl: home.serverUrl, generation: 1 });
        const path = '/v2/account/follows/sources';
        network.setHttpResponder(async input => new URL(String(input)).pathname === path
            ? Response.json({ follow: null }) : null);
        const screen = await renderScreen(<RunWorkNotifications source={{ kind: 'workflow_run', runId: 'workflow-one' }} serverId={home.id} />);
        expect(getActiveServerAccountScope()).toEqual({ serverId: home.id, accountId: home.accountId });
        expect(screen.root.findAllByType(RunWorkNotifyOperation)).toHaveLength(1);
        await vi.waitFor(() => expect(network.httpRequests.map(request => new URL(request.url).pathname)).toContain(path));
        expect(network.httpRequests.filter(request => new URL(request.url).pathname.includes('automation'))).toHaveLength(0);
        await screen.unmount();
    });

    it.each([
        { kind: 'execution_run', sessionId: 'source-session', runId: 'session-run' },
        { kind: 'execution_run', machineId: 'machine-one', runId: 'detached-run' },
        { kind: 'workflow_run', runId: 'workflow-run' },
    ] as const)('arms and cancels $runId without replacing its persistent policy', async source => {
        const owner = await setup(source);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        await vi.waitFor(() => expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.disabled).toBe(false));
        await setNotification(screen, source.runId, true);
        expect(owner.writes).toEqual([{ once: [{ kind: 'run_settled' }] }]);
        expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.value).toBe(true);
        await setNotification(screen, source.runId, false);
        expect(owner.writes).toEqual([{ once: [{ kind: 'run_settled' }] }, { once: [] }]);
        expect(owner.follow()).toMatchObject({ persistent: true, policy: { preset: 'quiet' }, once: [] });
        // The shared Action executor reads its completion-trigger index.
        expect(network.httpRequests
            .map(request => ({ method: request.method, path: new URL(request.url).pathname }))
            .filter(request => request.path.includes('automation')
                && !(request.method === 'GET' && request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1))).toEqual([]);
    });

    it.each([
        { name: 'leaves no trace where the person cannot follow the Run', status: 404, error: 'source_not_found', failed: false },
        { name: 'says what could not be loaded and offers Retry', status: 503, error: 'source_unavailable', failed: true },
    ])('$name', async ({ status, error, failed }) => {
        const source = { kind: 'execution_run', runId: `follow-answer-${status}`, machineId: 'machine-1' } as const;
        const owner = await setup(source);
        let answer = () => Response.json({ error }, { status });
        network.setHttpResponder(async input => new URL(String(input)).pathname === owner.path ? answer() : null);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        await vi.waitFor(() => expect(owner.reads()).toBe(1));
        await flushHookEffects({ cycles: 3 });
        if (!failed) {
            expect(screen.getTextContent()).toBe('');
            return;
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('sessionWork.notify.loadFailed')));
        answer = () => Response.json({ follow: owner.follow() });
        await screen.pressByTestIdAsync('run-notify-load-failed-action');
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('sessionWork.notify.loadFailed')));
        expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)).not.toBeNull();
    });

    it('can cancel a previously armed one-time detached needs-you notice', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'legacy-needs-you' } as const;
        const owner = await setup(source);
        owner.oneShotOnly();
        owner.setOnce([{ kind: 'first_needs_you' }, { kind: 'run_settled' }]);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        const attention = 'notify-run-needs_attention-switch:legacy-needs-you';
        await vi.waitFor(() => expect(screen.findByTestId(attention)?.props.value).toBe(true));
        await setNotification(screen, source.runId, false, 'needs_attention');
        expect(owner.follow().once).toEqual([{ kind: 'run_settled' }]);
        expect(owner.follow().persistent).toBe(false);
        expect(screen.findByTestId('notify-run-terminal-switch:legacy-needs-you')?.props.value).toBe(true);
    });

    it.each([
        { kind: 'workflow_run', runId: 'independent' },
        { kind: 'execution_run', sessionId: 'source-session', runId: 'independent' },
    ] as const)('keeps $kind terminal and needs-you intents independent', async source => {
        const owner = await setup(source);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        await vi.waitFor(() => expect(screen.findByTestId('notify-run-terminal-switch:independent')?.props.disabled).toBe(false));
        await setNotification(screen, 'independent', true);
        await setNotification(screen, 'independent', true, 'needs_attention');
        expect(owner.writes).toEqual([{ once: [{ kind: 'run_settled' }] },
            { once: [{ kind: 'run_settled' }, { kind: 'first_needs_you' }] }]);
        await setNotification(screen, 'independent', false);
        expect(owner.writes.at(-1)).toEqual({ once: [{ kind: 'first_needs_you' }] });
        expect(screen.findByTestId('notify-run-needs_attention-switch:independent')?.props.value).toBe(true);
    });

    it('acknowledges arming only after the Follow owner commits', async () => {
        const source = { kind: 'workflow_run', runId: 'commit-acknowledgement' } as const;
        const owner = await setup(source);
        const gate = createDeferred<void>();
        owner.holdWrites(gate.promise);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        await vi.waitFor(() => expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.disabled).toBe(false));
        await act(async () => { screen.pressByTestId(`notify-run-terminal:${source.runId}`); });
        await vi.waitFor(() => expect(owner.writes).toHaveLength(1));
        expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.value).toBe(false);
        expect(screen.findByTestId(`notify-run-needs_attention-switch:${source.runId}`)?.props.disabled).toBe(true);
        await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        expect(owner.reads()).toBe(2);
        await act(async () => gate.resolve());
        await vi.waitFor(() => expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.value).toBe(true));
        await vi.waitFor(() => expect(owner.reads()).toBe(3));
    });

    it.each(['commitPlan', 'walkthrough'] as const)('arms the exact detached %s output without reading a UI baseline', async output => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: `output-${output}` } as const;
        const owner = await setup(source);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id}
            selectedOutput={{ output, comparisonId: 'comparison-one', resultId: 'saved-one' }} />);
        await vi.waitFor(() => expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.disabled).toBe(false));
        await setNotification(screen, source.runId, true);
        expect(owner.writes).toEqual([{ once: [{ kind: 'output_ready', outputRef: {
            kind: 'scm_diff_summary', output, comparisonId: 'comparison-one', resultId: 'saved-one',
        } }] }]);
        expect(network.requests.filter(request => request.method.includes('execution.run'))).toHaveLength(0);
        // The source-owned captured baseline does not change which output is armed.
        owner.setOnce([{ kind: 'output_ready', outputRef: { kind: 'scm_diff_summary', output,
            comparisonId: 'comparison-one', resultId: 'saved-one' }, afterRevision: 4 }]);
        await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(owner.reads()).toBe(3));
        expect(screen.findByTestId(`notify-run-terminal-switch:${source.runId}`)?.props.value).toBe(true);
    });

    it('keeps another selected output armed when the Commit proposal is cancelled', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'two-outputs' } as const;
        const owner = await setup(source);
        const walkthrough = { kind: 'output_ready', outputRef: { kind: 'scm_diff_summary', output: 'walkthrough',
            comparisonId: 'comparison-one', resultId: 'saved-one' }, afterRevision: 4 } as const;
        owner.setOnce([walkthrough]);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id}
            selectedOutput={{ output: 'commitPlan', comparisonId: 'comparison-one', resultId: 'saved-one' }} />);
        await vi.waitFor(() => expect(screen.findByTestId('notify-run-terminal-switch:two-outputs')?.props.disabled).toBe(false));
        await setNotification(screen, 'two-outputs', true);
        expect(owner.writes[0]).toEqual({ once: [walkthrough, { kind: 'output_ready', outputRef: {
            kind: 'scm_diff_summary', output: 'commitPlan', comparisonId: 'comparison-one', resultId: 'saved-one',
        } }] });
        await setNotification(screen, 'two-outputs', false);
        expect(owner.writes.at(-1)).toEqual({ once: [walkthrough] });
        expect(owner.follow()).toMatchObject({ persistent: true, policy: { preset: 'quiet' }, once: [walkthrough] });
    });

    it('does not clear an unread output receipt when another intent is toggled', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'unread-output' } as const;
        const owner = await setup(source);
        const receipt = RunFollowOccurrenceV1Schema.parse({ original: { source, output: { outputRef: {
            kind: 'scm_diff_summary', output: 'walkthrough', comparisonId: 'comparison-one', resultId: 'saved-one',
        }, revision: 5, state: 'complete' } }, event: { kind: 'update_posted' } });
        owner.setDeliveries([receipt]);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        await vi.waitFor(() => expect(screen.findByTestId('notify-run-terminal-switch:unread-output')?.props.disabled).toBe(false));
        await setNotification(screen, 'unread-output', true);
        await setNotification(screen, 'unread-output', false);
        expect(owner.writes).toEqual([{ once: [{ kind: 'run_settled' }] }, { once: [] }]);
        expect(owner.follow().onceDeliveries).toEqual([receipt]);
    });

    it('re-reads only a failed followed Run when the Inbox asks to retry, and settles the source', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'retry-header' } as const;
        const owner = await setup(source);
        owner.oneShotOnly();
        owner.setDeliveries([RunFollowOccurrenceV1Schema.parse({ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } })]);
        const header = ExecutionRunGetResponseSchema.parse({ run: { runId: source.runId, callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 } });
        let answer: 'fail' | 'ok' = 'fail';
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.CAPABILITIES_DESCRIBE
            ? { ok: true, result: executionRunCapabilities }
            : answer === 'ok' ? { ok: true, result: header } : { ok: false, error: 'execution_run_not_found', errorCode: 'execution_run_not_found' });
        let detail: ReturnType<typeof useInboxExecutionRunSource> | null = null;
        const readDetail = (): ReturnType<typeof useInboxExecutionRunSource> | null => detail;
        function Detail() { detail = useInboxExecutionRunSource(); return null; }
        await renderScreen(<InboxExecutionRunSourceBoundary><Detail /></InboxExecutionRunSourceBoundary>);
        await vi.waitFor(() => expect(readDetail()?.failed).toBe(true));
        const listReads = owner.listReads();
        const runReads = () => network.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        const failedReads = runReads();
        answer = 'ok';
        await act(async () => readDetail()?.retry());
        await vi.waitFor(() => expect(readDetail()?.failed).toBe(false));
        expect(readDetail()?.entries).toHaveLength(1);
        // One more read of the failed Run; the healthy Follow census is not read again.
        expect(runReads()).toBe(failedReads + 1);
        expect(owner.listReads()).toBe(listReads);
    });

    it('retries a followed Workflow Run missing from a successfully read exact window', async () => {
        const source = { kind: 'workflow_run', runId: 'retry-missing-workflow' } as const;
        const owner = await setup(source);
        owner.oneShotOnly();
        owner.setDeliveries([RunFollowOccurrenceV1Schema.parse({ original: { source, revision: 1 }, event: { kind: 'finished' } })]);
        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        await loadSyncSingletonForTests();
        const { createWorkflowActionHttpTransport } = await import('@/dev/testkit/fixtures/workflowActionHttpTransport');
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const run = createWorkflowRunSummaryFixture({ id: source.runId, ownerAccountId: owner.home.accountId, state: 'succeeded' });
        let present = false;
        let exactReads = 0;
        const workflow = createWorkflowActionHttpTransport({ accountId: () => owner.home.accountId, fixtureResponse: async (actionId, input) => {
            if (actionId !== 'workflow.run.list') throw new Error(`Unexpected Workflow action: ${actionId}`);
            const exact = Array.isArray(input.runIds) && input.runIds.includes(source.runId);
            if (exact) exactReads++;
            return { ok: true, result: { runs: exact && present ? [run] : [], metadataByRunId: {},
                ...(input.projection === 'membership' ? { projection: 'membership' } : {}) } };
        } });
        const features = createRootLayoutFeaturesResponse({ ...workflow.features,
            features: { ...workflow.features.features, sessions: { ...workflow.features.features.sessions, following: { enabled: true } } } });
        const listPath = new URL(resolveSessionFollowActionRequest('follow.list', { receiver: { kind: 'account' }, direction: 'following' }).path,
            owner.home.serverUrl).pathname;
        network.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === listPath) return Response.json({ follows: [owner.follow()] });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            return workflow.fetch(input, init);
        });
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await restoreConnectionToActiveServer({ token: owner.home.token });
        primeServerFeaturesSnapshot({ serverId: owner.home.id, snapshot: { status: 'ready', features } });
        const { WorkflowAttentionSourceBoundary } = await import('@/hooks/inbox/useWorkflowAttentionSource');
        let detail: ReturnType<typeof useInboxExecutionRunSource> | null = null;
        const readDetail = () => detail;
        function Detail() { detail = useInboxExecutionRunSource(); return null; }
        try {
            await renderScreen(<WorkflowAttentionSourceBoundary><InboxExecutionRunSourceBoundary><Detail /></InboxExecutionRunSourceBoundary></WorkflowAttentionSourceBoundary>);
            await vi.waitFor(() => expect(exactReads).toBeGreaterThan(0));
            await vi.waitFor(() => expect(readDetail()?.failed).toBe(true));
            const beforeRetry = exactReads;
            const followReads = owner.listReads();
            present = true;
            await act(async () => readDetail()?.retry());
            await vi.waitFor(() => expect(exactReads).toBe(beforeRetry + 1));
            await vi.waitFor(() => expect(readDetail()?.failed).toBe(false));
            expect(readDetail()?.workflowFollows.map(follow => follow.source.runId)).toEqual([source.runId]);
            expect(owner.listReads()).toBe(followReads);
        } finally { await disconnectActiveServerConnection(); }
    });

    it('counts a source receipt without reading a Run body and clears it only on explicit open', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'receipt-demand' } as const;
        const owner = await setup(source);
        owner.oneShotOnly();
        owner.setOnce([{ kind: 'run_settled' }]);
        let count = -1;
        let detail: ReturnType<typeof useInboxExecutionRunSource> | null = null;
        const readDetail = (): ReturnType<typeof useInboxExecutionRunSource> | null => detail;
        function Count() { count = useInboxExecutionRunCount(); return null; }
        function Detail() { detail = useInboxExecutionRunSource(); return null; }
        const tree = (opened: boolean) => <InboxExecutionRunSourceBoundary><Count />{opened ? <Detail /> : null}</InboxExecutionRunSourceBoundary>;
        const screen = await renderScreen(tree(false));
        await vi.waitFor(() => expect(owner.listReads()).toBe(1));
        expect(count).toBe(0);
        expect(network.requests).toHaveLength(0);
        const receipt = RunFollowOccurrenceV1Schema.parse({ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } });
        const remaining = { kind: 'first_needs_you' } as const;
        owner.setOnce([remaining]);
        owner.setDeliveries([receipt]);
        await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(count).toBe(1));
        expect(network.requests).toHaveLength(0);
        const header = ExecutionRunGetResponseSchema.parse({ run: { runId: source.runId, callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 } });
        network.respond(SESSION_RPC_METHODS.EXECUTION_RUN_GET, header);
        await screen.update(tree(true));
        await vi.waitFor(() => expect(readDetail()?.entries).toHaveLength(1));
        expect(network.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toMatchObject([
            { targetId: source.machineId, payload: { runId: source.runId, includeStructured: false, includeLatestToolResult: false } },
        ]);
        const reads = owner.listReads();
        const runReads = network.requests.length;
        await act(async () => {
            for (let index = 0; index < 1_000; index++) publishHomeAccountChange(owner.home.id, [`unrelated-${index}`], { changeKinds: ['session'] });
            notifyExecutionRunActivityFromUpdate(owner.home.id, { type: 'execution-run-updated', machineId: source.machineId, runId: 'another-run' });
        });
        await flushHookEffects();
        expect(owner.listReads()).toBe(reads);
        expect(network.requests).toHaveLength(runReads);
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.CAPABILITIES_DESCRIBE
            ? { ok: true, result: executionRunCapabilities }
            : { ok: false, error: 'execution_run_not_found', errorCode: 'execution_run_not_found' });
        await act(async () => notifyExecutionRunActivityFromUpdate(owner.home.id,
            { type: 'execution-run-updated', machineId: source.machineId, runId: source.runId }));
        await vi.waitFor(() => expect(readDetail()?.failed).toBe(true));
        expect(count).toBe(0);
        expect(readDetail()?.entries).toEqual([]);
        expect(owner.follow().onceDeliveries).toEqual([receipt]);
        const unavailableReads = network.requests.length;
        await screen.update(tree(false));
        expect(count).toBe(0);
        expect(network.requests).toHaveLength(unavailableReads);
        await screen.update(tree(true));
        expect(count).toBe(0);
        expect(readDetail()?.entries).toEqual([]);
        network.setRpcAckResponder(async request => ({ ok: true,
            result: request.method === RPC_METHODS.CAPABILITIES_DESCRIBE ? executionRunCapabilities : header }));
        await act(async () => notifyExecutionRunActivityFromUpdate(owner.home.id,
            { type: 'execution-run-updated', machineId: source.machineId, runId: source.runId }));
        await vi.waitFor(() => expect(count).toBe(1));
        expect(readDetail()?.failed).toBe(false);
        expect(readDetail()?.entries).toHaveLength(1);
        let currentHeader = header;
        network.setRpcAckResponder(async request => ({ ok: true,
            result: request.method === RPC_METHODS.CAPABILITIES_DESCRIBE ? executionRunCapabilities : currentHeader }));
        const followReads = owner.reads();
        await act(async () => readDetail()?.markOpened(source));
        expect(owner.writes).toEqual([{ clearOnceDeliveries: true }]);
        expect(owner.reads()).toBe(followReads);
        expect(owner.follow()).toMatchObject({ policy: { preset: 'quiet' }, persistent: false, once: [remaining], onceDeliveries: [] });
        await vi.waitFor(() => expect(count).toBe(0));
        owner.setOnce([]);
        owner.setDeliveries([RunFollowOccurrenceV1Schema.parse({ original: { source,
            permissionRequests: [{ requestId: 'permission-one', createdAt: 3 }] }, event: { kind: 'needs_you', type: 'approval' } })]);
        currentHeader = ExecutionRunGetResponseSchema.parse({ run: { ...header.run, status: 'running',
            finishedAtMs: undefined, attention: { kind: 'permission_required', requestIds: ['permission-one'] } } });
        await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(readDetail()?.entries[0]?.run.attention?.requestIds).toEqual(['permission-one']));
        expect(count).toBe(1);
        const censusReads = owner.listReads();
        currentHeader = ExecutionRunGetResponseSchema.parse({ run: { ...header.run, status: 'running', finishedAtMs: undefined } });
        await act(async () => notifyExecutionRunActivityFromUpdate(owner.home.id,
            { type: 'execution-run-updated', machineId: source.machineId, runId: source.runId }));
        await vi.waitFor(() => expect(count).toBe(0));
        expect(readDetail()?.entries).toEqual([]);
        expect(owner.listReads()).toBe(censusReads);
    });

    it('does not refetch another demanded Machine header when one Run receipt changes', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-a', runId: 'count-locality-a' } as const;
        const other = { kind: 'execution_run', machineId: 'machine-b', runId: 'count-locality-b' } as const;
        const owner = await setup(source);
        owner.oneShotOnly();
        owner.setOnce([{ kind: 'run_settled' }]);
        owner.setAdditionalFollows([OtherAccountFollowV1Schema.parse({ source: other, following: true, persistent: false,
            policy: { preset: 'quiet' }, once: [], onceDeliveries: [RunFollowOccurrenceV1Schema.parse({ original: { source: other,
                permissionRequests: [{ requestId: 'permission-b', createdAt: 1 }] }, event: { kind: 'needs_you', type: 'approval' } })] })]);
        network.setRpcResponder(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return executionRunCapabilities;
            expect(request.method).toBe(SESSION_RPC_METHODS.EXECUTION_RUN_GET);
            expect(request.targetId).toBe(other.machineId);
            return ExecutionRunGetResponseSchema.parse({ run: { runId: other.runId, callId: 'call', sidechainId: 'sidechain',
                intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
                attention: { kind: 'permission_required', requestIds: ['permission-b'] } } });
        });
        let count = -1;
        function Count() { count = useInboxExecutionRunCount(); return null; }
        const screen = await renderScreen(<InboxExecutionRunSourceBoundary><Count /></InboxExecutionRunSourceBoundary>);
        await vi.waitFor(() => expect(count).toBe(1));
        expect(network.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(1);
        const physicalReads = network.requests.length;
        owner.setOnce([]);
        owner.setDeliveries([RunFollowOccurrenceV1Schema.parse({ original: { source, terminalEventId: 'terminal-a' }, event: { kind: 'finished' } })]);
        await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(count).toBe(2));
        await act(async () => {
            for (let index = 0; index < 1_000; index++) publishHomeAccountChange(owner.home.id, [`unrelated-${index}`], { changeKinds: ['artifact'] });
        });
        await flushHookEffects();
        expect(network.requests).toHaveLength(physicalReads);
        expect(owner.listReads()).toBe(2);
        await screen.unmount();
    });

    it('shares one exact Run header acquisition across independent mounted consumers and drains a push during its read', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'shared-header' } as const;
        const owner = await setup(source);
        owner.oneShotOnly();
        owner.setDeliveries([RunFollowOccurrenceV1Schema.parse({ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } })]);
        const header = ExecutionRunGetResponseSchema.parse({ run: { runId: source.runId, callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 } });
        const held = createDeferred<void>();
        let reads = 0;
        network.setRpcResponder(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return executionRunCapabilities;
            expect(request.method).toBe(SESSION_RPC_METHODS.EXECUTION_RUN_GET);
            reads += 1;
            if (reads === 1) await held.promise;
            return header;
        });
        const projected: Array<ReturnType<typeof useInboxExecutionRunSource> | undefined> = [];
        function Detail({ index }: Readonly<{ index: number }>) { projected[index] = useInboxExecutionRunSource(); return null; }
        const screen = await renderScreen(<><InboxExecutionRunSourceBoundary><Detail index={0} /></InboxExecutionRunSourceBoundary>
            <InboxExecutionRunSourceBoundary><Detail index={1} /></InboxExecutionRunSourceBoundary></>);
        await vi.waitFor(() => expect(projected.every(source => source?.loading)).toBe(true));
        await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
        await flushHookEffects();
        expect(reads).toBe(1);
        await act(async () => notifyExecutionRunActivityFromUpdate(owner.home.id,
            { type: 'execution-run-updated', machineId: source.machineId, runId: source.runId }));
        await act(async () => held.resolve());
        await vi.waitFor(() => expect(projected.map(source => source?.entries.length)).toEqual([1, 1]));
        await vi.waitFor(() => expect(reads).toBe(2));
        await screen.unmount();
        await act(async () => notifyExecutionRunActivityFromUpdate(owner.home.id,
            { type: 'execution-run-updated', machineId: source.machineId, runId: source.runId }));
        expect(reads).toBe(2);
    });

    it('keeps last committed state on refusal and refreshes fulfillment without unrelated reads', async () => {
        const source = { kind: 'execution_run', machineId: 'machine-one', runId: 'read-demand' } as const;
        const owner = await setup(source);
        owner.setOnce([{ kind: 'run_settled' }]);
        const screen = await renderScreen(<RunWorkNotifications source={source} serverId={owner.home.id} />);
        await vi.waitFor(() => expect(screen.findByTestId('notify-run-terminal-switch:read-demand')?.props.value).toBe(true));
        await act(async () => {
            for (let index = 0; index < 1_000; index++) publishHomeAccountChange(owner.home.id, [`unrelated-${index}`],
                { changeKinds: [index % 2 ? 'session' : 'artifact'] });
        });
        await flushHookEffects();
        expect(owner.reads()).toBe(1);
        owner.failWrite();
        await screen.pressByTestIdAsync('notify-run-terminal-cancel:read-demand');
        expect(screen.findByTestId('notify-run-terminal-switch:read-demand')?.props.value).toBe(true);
        await vi.waitFor(() => expect(screen.findByTestId('notify-run-terminal-error:read-demand')).not.toBeNull());
        owner.setOnce([]);
        await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(screen.findByTestId('notify-run-terminal-switch:read-demand')?.props.value).toBe(false));
    });

    it('projects closed-Inbox badges and live updates without JSON.stringify serialization on follows, addresses, deliveries, or entries', async () => {
        const sessionSource = { kind: 'execution_run', sessionId: 'session-cost', runId: 'cost-run' } as const;
        const machineSource = { kind: 'execution_run', machineId: 'machine-cost', runId: 'machine-cost-run' } as const;
        const owner = await setup(sessionSource);
        const delivery = RunFollowOccurrenceV1Schema.parse({
            original: { source: machineSource, permissionRequests: [{ requestId: 'req-1', createdAt: 10 }] },
            event: { kind: 'needs_you', type: 'approval' },
        });
        const machineFollow = () => OtherAccountFollowV1Schema.parse({
            source: machineSource,
            following: false,
            persistent: false,
            policy: { preset: 'quiet' },
            once: [],
            onceDeliveries: [delivery],
        });
        owner.setAdditionalFollows([machineFollow()]);
        const machineRunRunning = ExecutionRunGetResponseSchema.parse({
            run: {
                runId: machineSource.runId, callId: 'call', sidechainId: 'sidechain',
                intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
                status: 'running', startedAtMs: 1,
                attention: { kind: 'permission_required', requestIds: ['req-1'], requests: [{ requestId: 'req-1', createdAt: 10 }] },
            },
        });
        network.respond(SESSION_RPC_METHODS.EXECUTION_RUN_GET, machineRunRunning);

        let count = -1;
        let needsYouCount = -1;
        let detail: ReturnType<typeof useInboxExecutionRunSource> | null = null;
        const readDetail = () => detail;
        function ClosedBadge() {
            count = useInboxExecutionRunCount();
            needsYouCount = useInboxExecutionRunNeedsYouCount();
            return null;
        }
        function Detail() { detail = useInboxExecutionRunSource(); return null; }

        const stringifyCalls: string[] = [];
        const originalStringify = JSON.stringify;
        const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, replacer?: unknown, space?: unknown) => {
            if (Array.isArray(value) && value.length > 0) {
                const first = value[0];
                if (value.every(item => typeof item === 'string' && item.includes('"session-cost"'))) {
                    stringifyCalls.push('sessionAddressKeys');
                } else if (typeof first === 'object' && first !== null && 'source' in first && 'following' in first) {
                    stringifyCalls.push('follows');
                } else if (typeof first === 'object' && first !== null && 'original' in first && 'event' in first) {
                    stringifyCalls.push('onceDeliveries');
                } else if (typeof first === 'object' && first !== null && 'address' in first && 'run' in first) {
                    stringifyCalls.push('entries');
                }
            }
            return originalStringify(value, replacer as never, space as never);
        }) as typeof JSON.stringify);

        try {
            const tree = (opened: boolean) => (
                <InboxExecutionRunSourceBoundary>
                    <ClosedBadge />
                    {opened ? <Detail /> : null}
                </InboxExecutionRunSourceBoundary>
            );
            const screen = await renderScreen(tree(false));
            await vi.waitFor(() => expect(count).toBe(1));
            await vi.waitFor(() => expect(needsYouCount).toBe(1));

            // Re-read unchanged census and verify `follows` & `entries` avoid JSON.stringify.
            await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
            await flushHookEffects();
            expect(count).toBe(1);
            expect(needsYouCount).toBe(1);

            // Open detail and trigger an unchanged header activity update.
            await screen.update(tree(true));
            await vi.waitFor(() => expect(readDetail()?.entries).toHaveLength(1));
            const firstEntriesRef = readDetail()?.entries;
            await act(async () => notifyExecutionRunActivityFromUpdate(owner.home.id,
                { type: 'execution-run-updated', machineId: machineSource.machineId, runId: machineSource.runId }));
            await flushHookEffects();
            expect(readDetail()?.entries).toBe(firstEntriesRef);

            // Closed-Inbox badge reflects new onceDeliveries receipt and drives header refresh.
            const secondDelivery = RunFollowOccurrenceV1Schema.parse({
                original: { source: machineSource, terminalEventId: 'terminal-cost-2' },
                event: { kind: 'finished' },
            });
            owner.setAdditionalFollows([OtherAccountFollowV1Schema.parse({
                source: machineSource,
                following: false,
                persistent: false,
                policy: { preset: 'quiet' },
                once: [],
                onceDeliveries: [secondDelivery],
            })]);
            network.respond(SESSION_RPC_METHODS.EXECUTION_RUN_GET, ExecutionRunGetResponseSchema.parse({
                run: { ...machineRunRunning.run, status: 'succeeded', finishedAtMs: 20, attention: undefined },
            }));
            await screen.update(tree(false));
            await act(async () => publishHomeAccountChange(owner.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
            await vi.waitFor(() => expect(needsYouCount).toBe(0));
            expect(count).toBe(1);

            expect(stringifyCalls).toEqual([]);
            await screen.unmount();
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
