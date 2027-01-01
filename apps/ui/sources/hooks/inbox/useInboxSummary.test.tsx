import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installVitestRnShim } from '@/dev/vitestRnShim';
import { createAutomationRunFixture, createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationDefinitionListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import { createDeferred } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { storage } from '@/sync/domains/state/storageStore';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { workflowRunListWindowStoreKey } from '@/sync/store/domains/workflowRuns';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { deleteServerFeaturesSnapshot, getServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { removeServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';

import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { InboxSummaryProvider, useSharedInboxSummary, type InboxSummary } from './useInboxSummary';
import { useWorkflowAttentionSource } from './useWorkflowAttentionSource';
import { createUsageNoticeArtifactFixture, createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { InboxModelProvider, useInboxModel, type InboxModel } from './useInboxModel';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readAccountNoticeArtifactV1, readUsageNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { withArtifactExcerptV1 } from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { InboxContent, type InboxView } from '@/components/inbox/InboxContent';
import { Text } from '@/components/ui/text/Text';
import { OtherAccountFollowV1Schema, type OtherAccountFollowV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { RunFollowOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { SESSION_READ_STATE_HTTP_PATHS_V1, SessionMarkReadBatchRequestV1Schema, SessionMarkReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/readState/api';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { SetOtherAccountFollowRequestV1Schema, SESSION_FOLLOW_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/api';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture, seedAdmittedArtifactRows } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createWorkflowPublicationApprovalArtifact } from '@/dev/testkit/fixtures/workflowPublicationApprovalFixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The rail badge counts 03's workflow attention window (ORC R-10, FIN 03 §6.4): the server's
 * `attention: 'required'` predicate, held in the canonical `attention` window the Workflows
 * column reads. Only HTTP, Socket.IO and the device credential store are replaced;
 * the Action parser, store, loader, applied Home lifetime and Account wake are real.
 */
const listRuns = vi.fn<(input: { operation: string; request: { attention?: string; projection?: 'membership'; limit?: number; runIds?: readonly string[] } }) => Promise<unknown>>();
const listAutomationRuns = vi.fn<() => Promise<unknown>>();
let workflowsEnabled: boolean | undefined = true;
let otherApprovalHomeId: string | null = null;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
const initialState = storage.getInitialState();
let artifactRead = createUsageNoticeArtifactFixture();
let artifactWrites: Array<Record<string, unknown>> = [];
let refuseArtifactRead = false;
const noticeAlert = vi.hoisted(() => vi.fn());
let disposeActionLoader: (() => void) | undefined;
let runFollows: OtherAccountFollowV1[] = [];
let runFollowWrites: unknown[] = [];
/** The step Session as its Home holds it; "Mark all as read" writes here and a reload reads it. */
let homeSession: ReturnType<typeof createSessionFixture> | null = null;
let homeSessionReads = 0;
let artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
function seedArtifacts(artifacts: Record<string, DecryptedArtifact>) {
    artifactStore.clear();
    for (const artifact of Object.values(artifacts)) {
        if (!artifact.isDecrypted) throw new Error('Seed opaque HTTP bytes explicitly for a locked fixture');
        const stored = createPlainArtifactHttpFixture(artifact, 'account-a');
        artifactStore.replaceStoredRow(stored);
        if (stored.ownerAccountId !== 'account-a' && stored.access !== 'owner') {
            if (stored.access === 'comment') throw new Error('Artifact fixture grants do not support comment access');
            artifactStore.seedAccountGrant(stored.id, 'account-a', stored.access);
        }
    }
    seedAdmittedArtifactRows(Object.values(artifacts), storage);
}
const followCensusPath = new URL(resolveSessionFollowActionRequest('follow.list', {
    receiver: { kind: 'account' }, direction: 'following',
}).path, 'https://inbox-summary.example.test').pathname;

installDisconnectedServerSocketBoundary();
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true, spies: { alert: noticeAlert } }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
vi.mock('@more-tech/react-native-libsodium', () => import('libsodium-wrappers'));
vi.mock('@/platform/cryptoRandom', () => import('@/platform/cryptoRandom.node'));
vi.mock('@/platform/digest', () => import('@/platform/digest.node'));
vi.mock('@/platform/hmacSha512', () => import('@/platform/hmacSha512.node'));
vi.mock('@/platform/randomUUID', () => import('@/platform/randomUUID.node'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-updates', async () => (await import('@/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('react-native-typography', async () => (await import('@/dev/testkit/mocks/reactNativeTypography')).createReactNativeTypographyMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('expo-image', () => ({ Image: 'Image' }));

function features() {
    return createRootLayoutFeaturesResponse({ features: {
        workflows: { enabled: workflowsEnabled }, automations: { enabled: true }, social: { friends: { enabled: false } },
        sessions: { following: { enabled: true } },
    } });
}

function page(runIds: readonly string[]) {
    return {
        runs: runIds.map((id) => createWorkflowRunSummaryFixture({ id, state: 'interrupted' })),
        acceptedEnvelopesByRunId: {},
        keyCensusByRunId: {},
        nextCursor: undefined,
    };
}

let latest: InboxSummary | null = null;
let attention: ReturnType<typeof useWorkflowAttentionSource> | null = null;
function Probe(): null {
    latest = useSharedInboxSummary();
    attention = useWorkflowAttentionSource();
    return null;
}

function DirectInboxRows(props: Readonly<{ view: InboxView; observe: (model: InboxModel) => void }>) {
    const inbox = useInboxModel();
    props.observe(inbox);
    const [route, setRoute] = React.useState('/inbox');
    const navigation = React.useMemo<DestinationNavigation>(() => ({
        push: href => setRoute(String(href)), replace: href => setRoute(String(href)), back: () => setRoute('/inbox'),
    }), []);
    return <DestinationInstanceHost tabId="notice-open" ref={{ kind: 'inbox', params: {} }} pathname={route} focused visible navigation={navigation}>
        {route === '/inbox' ? <InboxContent model={inbox} view={props.view} /> : <Text testID="notice-destination">{route}</Text>}
    </DestinationInstanceHost>;
}

async function renderSummary() {
    const screen = await renderScreen(<InboxSummaryProvider><Probe /></InboxSummaryProvider>);
    await act(async () => {});
    await vi.waitFor(() => expect(latest?.count).not.toBeNull());
    return screen;
}

describe('useInboxSummary workflow source', () => {
    beforeAll(async () => {
        vi.stubGlobal('__DEV__', true);
        vi.stubGlobal('self', globalThis);
        installVitestRnShim();
        await loadSyncSingletonForTests();
        disposeActionLoader = await installRealActionExecutorModuleLoader();
    });
    afterAll(() => disposeActionLoader?.());
    beforeEach(async () => {
        latest = null;
        attention = null;
        listRuns.mockReset();
        listAutomationRuns.mockReset().mockResolvedValue({ runs: [], nextCursor: null });
        workflowsEnabled = true;
        artifactRead = createUsageNoticeArtifactFixture();
        artifactWrites = [];
        artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        refuseArtifactRead = false;
        noticeAlert.mockClear();
        runFollows = [];
        runFollowWrites = [];
        homeSession = null;
        homeSessionReads = 0;
        storage.setState(initialState, true);
        connection = await restoreServerAccountForTest({ serverUrl: 'https://inbox-summary.example.test', accountId: 'account-a', request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features());
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            // The real restoration owner may finish hydration after the probe mounts.
            // Its remote baseline must agree with the feature policy this Home offers.
            if (path === '/v2/account/settings') return Response.json({
                content: { t: 'plain', v: { experiments: true, featureToggles: { automations: true } } }, version: 1,
            });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === followCensusPath) return Response.json({ follows: runFollows });
            if (path === SESSION_FOLLOW_HTTP_PATHS_V1.otherSource) {
                const source: unknown = JSON.parse(new URL(String(url)).searchParams.get('sourceRef') ?? 'null');
                const index = runFollows.findIndex(follow => JSON.stringify(follow.source) === JSON.stringify(source));
                const follow = runFollows[index] ?? null;
                if (init?.method !== 'PUT') return Response.json({ follow });
                if (!follow) return Response.json({ error: 'source_not_found' }, { status: 404 });
                const write = SetOtherAccountFollowRequestV1Schema.parse(JSON.parse(String(init.body)));
                runFollowWrites.push(write);
                const updated = OtherAccountFollowV1Schema.parse({ ...follow, once: write.once ?? follow.once,
                    onceDeliveries: write.clearOnceDeliveries ? [] : follow.onceDeliveries });
                runFollows[index] = updated;
                return Response.json({ changed: true, follow: updated });
            }
            const held = homeSession;
            if (held?.viewer && path === SESSION_READ_STATE_HTTP_PATHS_V1.markReadBatch) {
                const { sessionIds, shownSessionSeqs } = SessionMarkReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                expect(sessionIds).toEqual([held.id]);
                // The Home marks no further than what the App showed; a row beyond that keeps the Session unread.
                const seen = Math.min(shownSessionSeqs?.[held.id] ?? 0, held.seq);
                const read = seen >= held.seq;
                const viewer = { ...held.viewer, readState: { state: 'tracking' as const, lastViewedSessionSeq: seen, unreadSince: read ? null : 1 },
                    ...(read ? { attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' as const } } : {}) };
                homeSession = { ...held, viewer, lastViewedSessionSeq: seen };
                return Response.json(SessionMarkReadBatchResponseV1Schema.parse({ results: [{ sessionId: held.id, success: true, state: read ? 'read' : 'unread',
                    lastViewedSessionSeq: seen, didChange: true, viewer }] }));
            }
            if (held && path === '/v2/sessions/read-batch') {
                return await createSessionReadBatchFetchBoundary(async input => {
                    if (new URL(String(input)).pathname !== `/v2/sessions/${held.id}`) return null;
                    homeSessionReads += 1;
                    const { session } = createPlainSessionByIdResponseFixture(held);
                    return Response.json({ session: { ...session, origin: held.origin, viewer: held.viewer } });
                })(url, init) ?? new Response('{}', { status: 404 });
            }
            if (path === '/health') return Response.json({ status: 'ok' });
            if (path === '/v3/automations/runs') return Response.json(await listAutomationRuns());
            if (path === '/v3/automations/runs/workflow-storage') {
                const input = JSON.parse(String(init?.body));
                const result = await listRuns(input);
                return Response.json(input.request?.projection === 'membership' && result && typeof result === 'object'
                    ? { ...result, projection: 'membership' } : result);
            }
            if (path === `/v1/artifacts/${artifactRead.id}`) {
                if (refuseArtifactRead) return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
                if (init?.method === 'POST') {
                    artifactWrites.push(JSON.parse(String(init.body)));
                }
            }
            const artifactUrl = new URL(String(url));
            const artifactResponse = artifactStore.handle(`${artifactUrl.pathname}${artifactUrl.search}`, init);
            if (artifactResponse) return artifactResponse;
            return new Response('{}', { status: 404 });
        } });
        // Restoration publishes its initial Account wake after capturing the cursor.
        // Measure this window's demand after that producer settles.
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: features() } });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({
            profileScope: { serverId: connection.home.id, accountId: 'account-a' },
            settings: { ...storage.getState().settings, experiments: true,
                featureToggles: { ...storage.getState().settings.featureToggles, automations: true } },
            friends: {},
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            artifacts: {},
            isDataReady: true,
            workflowRunsById: {},
            workflowRunListWindows: {},
        });
    });
    afterEach(async () => {
        standardCleanup();
        (await import('@/components/workflows/library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
        await connection?.dispose();
        deleteServerFeaturesSnapshot();
        if (connection) await removeServerProfile(connection.home.id);
        if (otherApprovalHomeId) await removeServerProfile(otherApprovalHomeId);
        otherApprovalHomeId = null;
        connection = null;
        storage.setState(initialState, true);
    });

    it("counts compact server attention membership in the badge's canonical window", async () => {
        listRuns.mockResolvedValueOnce(page(['run-held', 'run-interrupted']));

        await renderSummary();

        expect(listRuns, JSON.stringify(attention)).toHaveBeenCalledTimes(1);
        expect(listRuns.mock.calls[0]?.[0].request.attention).toBe('required');
        const request = listRuns.mock.calls[0]![0];
        expect(Buffer.byteLength(JSON.stringify(request))).toBe(106);
        expect(request.request.projection).toBe('membership');
        expect(latest).toEqual({ count: 2, needsYouCount: 2, hasContent: true });
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('Expected a bound Home');
        expect(storage.getState().workflowRunListWindows[workflowRunListWindowStoreKey('attention', scope)]?.runIds).toEqual(['run-held', 'run-interrupted']);
    });

    it('keeps an unseen failed Run out of what needs the person, as the Inbox lists it, also when it fails later', async () => {
        const failed = (id: string, revision = 1) => createWorkflowRunSummaryFixture({ id, ownerAccountId: 'account-a', state: 'failed', revision,
            attentionRequired: true, failureUnseen: true, invocationAttentionRequired: false });
        const held = createWorkflowRunSummaryFixture({ id: 'run-held', ownerAccountId: 'account-a', state: 'running', revision: 1,
            attentionRequired: true, failureUnseen: false, invocationAttentionRequired: true });
        let runs = [held, failed('run-failed')];
        listRuns.mockImplementation(async input => ({ runs: input.request.runIds ? runs.filter(run => input.request.runIds?.includes(run.id)) : runs,
            acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} }));

        await renderSummary();
        expect(latest).toEqual({ count: 2, needsYouCount: 1, hasContent: true });

        runs = [failed('run-held', 2), failed('run-failed')];
        await act(async () => publishHomeAccountChange(connection!.home.id, ['workflow-run:run-held']));
        await waitForHomeGovernance(() => expect(latest).toEqual({ count: 2, needsYouCount: 0, hasContent: true }));
    });

    it('counts a failed Run the person follows once, also after its notice was opened, and keeps a start that made no Run', async () => {
        listRuns.mockResolvedValue(page([]));
        const source = { kind: 'execution_run', machineId: 'machine-a', runId: 'failed-run' } as const;
        const failed = (operationId: string, machineId: string) => ({ version: 1, operationId, revision: 1, actionId: 'execution.run.start', state: 'failed',
            scope: { accountId: 'account-a', machineId }, title: 'Start execution run', createdAt: 100, startedAt: 100, settledAt: 200,
            error: { errorCode: 'claude_error_during_execution', error: 'claude_error_during_execution' }, cancellation: 'supported' } as const);
        const follow = { source, following: true, persistent: true, policy: { preset: 'custom', events: {} }, once: null } as const;
        runFollows = [OtherAccountFollowV1Schema.parse({ ...follow, onceDeliveries: [
            RunFollowOccurrenceV1Schema.parse({ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } })] })];
        actionOperationStore.mergeSnapshots({ serverId: connection!.home.id,
            snapshots: [failed(source.runId, 'machine-a'), failed('never-started', 'machine-b')] });
        try {
            await renderSummary();
            // The Run's own notice stands under Updates; only the start that made no Run needs the person.
            await waitForHomeGovernance(() => expect(latest).toEqual({ count: 2, needsYouCount: 1, hasContent: true }));

            runFollows = [OtherAccountFollowV1Schema.parse({ ...follow, onceDeliveries: [] })];
            await act(async () => publishHomeAccountChange(connection!.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
            await waitForHomeGovernance(() => expect(latest).toEqual({ count: 1, needsYouCount: 1, hasContent: true }));

            // Nobody follows the Run: the operation is its only word.
            runFollows = [];
            await act(async () => publishHomeAccountChange(connection!.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
            await waitForHomeGovernance(() => expect(latest).toEqual({ count: 2, needsYouCount: 2, hasContent: true }));
        } finally { actionOperationStore.reset(); }
    });

    it('joins one-shot Workflow receipts to the native attention lifetime and demanded Run row', async () => {
        let run = createWorkflowRunSummaryFixture({ id: 'followed-workflow', ownerAccountId: 'account-a', state: 'running', revision: 1,
            attentionRequired: true, invocationAttentionRequired: true, failureUnseen: false });
        const source = { kind: 'workflow_run', runId: run.id } as const;
        const needs = RunFollowOccurrenceV1Schema.parse({ original: { source, revision: 1 }, event: { kind: 'needs_you', type: 'decision' } });
        runFollows = [OtherAccountFollowV1Schema.parse({ source, following: true, persistent: false,
            policy: { preset: 'quiet' }, once: [{ kind: 'run_settled' }], onceDeliveries: [needs] })];
        listRuns.mockImplementation(async input => ({ runs: input.request.attention && !run.attentionRequired ? [] : [run],
            acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} }));
        let setOpen: (open: boolean) => void = () => {};
        let inbox: InboxModel | null = null;
        function ModelProbe() { inbox = useInboxModel(); return null; }
        function Journey() {
            const [open, update] = React.useState(false); setOpen = update;
            return <InboxSummaryProvider><Probe />{open ? <InboxModelProvider><ModelProbe /></InboxModelProvider> : null}</InboxSummaryProvider>;
        }
        await renderScreen(<Journey />);
        await waitForHomeGovernance(() => expect(latest?.count).toBe(1));
        await act(async () => setOpen(true));
        await waitForHomeGovernance(() => expect(inbox!.items.filter(item => item.source.id === run.id)).toHaveLength(1));
        expect(inbox!.items.find(item => item.source.id === run.id)).toMatchObject({ view: 'needs_you', type: 'decision',
            source: { kind: 'workflow_run', onceDeliveries: [needs] } });
        run = createWorkflowRunSummaryFixture({ ...run, revision: 2, attentionRequired: false, invocationAttentionRequired: false });
        await act(async () => publishHomeAccountChange(connection!.home.id, [`workflow-run:${run.id}`]));
        await waitForHomeGovernance(() => expect(inbox!.items.filter(item => item.source.id === run.id)).toEqual([]));
        await waitForHomeGovernance(() => expect(latest?.count).toBe(0));
        expect(runFollows[0]?.onceDeliveries).toEqual([needs]);
        expect(runFollowWrites).toEqual([]);

        await act(async () => setOpen(false));
        const exactReads = () => listRuns.mock.calls.filter(([input]) => !input.request.attention).length;
        const beforeReceipt = exactReads();
        run = createWorkflowRunSummaryFixture({ ...run, revision: 3, state: 'succeeded', attentionRequired: false, invocationAttentionRequired: false });
        const finished = RunFollowOccurrenceV1Schema.parse({ original: { source, revision: 3 }, event: { kind: 'finished' } });
        const remaining = { kind: 'first_needs_you' } as const;
        runFollows = [OtherAccountFollowV1Schema.parse({ ...runFollows[0], once: [remaining], onceDeliveries: [finished] })];
        await act(async () => publishHomeAccountChange(connection!.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await waitForHomeGovernance(() => expect(latest?.count).toBe(1));
        expect(exactReads()).toBe(beforeReceipt);
        expect(latest?.needsYouCount).toBe(0);
        await act(async () => setOpen(true));
        await waitForHomeGovernance(() => expect(inbox!.items.find(item => item.source.id === run.id)).toMatchObject({ view: 'updates',
            source: { kind: 'workflow_run', onceDeliveries: [finished] } }));
        expect(inbox!.items.filter(item => item.source.id === run.id)).toHaveLength(1);
        listRuns.mockResolvedValue(page([]));
        await act(async () => publishHomeAccountChange(connection!.home.id, [`workflow-run:${run.id}`]));
        await waitForHomeGovernance(() => expect(inbox!.items.filter(item => item.source.id === run.id)).toEqual([]));
        await waitForHomeGovernance(() => expect(latest?.count).toBe(0));
        expect(runFollows[0]?.onceDeliveries).toEqual([finished]);
        expect(runFollowWrites).toEqual([]);
        await act(async () => setOpen(false));
        expect(latest?.count).toBe(0);
        listRuns.mockImplementation(async input => ({ runs: input.request.attention ? [] : [run],
            acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} }));
        await act(async () => setOpen(true));
        await act(async () => publishHomeAccountChange(connection!.home.id, [`workflow-run:${run.id}`]));
        await waitForHomeGovernance(() => expect(latest?.count).toBe(1));
        await waitForHomeGovernance(() => expect(inbox!.items.find(item => item.source.id === run.id)).toMatchObject({ view: 'updates' }));
        const item = inbox!.items.find(item => item.source.id === run.id)!;
        await act(async () => inbox!.markItemOpened(item));
        await waitForHomeGovernance(() => expect(latest?.count).toBe(0));
        expect(inbox!.items.filter(item => item.source.id === run.id)).toEqual([]);
        expect(runFollowWrites).toEqual([{ clearOnceDeliveries: true }]);
        expect(runFollows[0]).toMatchObject({ persistent: false, policy: { preset: 'quiet' }, once: [remaining], onceDeliveries: [] });
    });

    it('promotes the shell window only while Inbox rows are open, then removes cleared membership on the next wake', async () => {
        const run = createWorkflowRunSummaryFixture({ id: 'release-review', ownerAccountId: 'account-a', state: 'interrupted',
            origin: { kind: 'direct' } });
        if (!run.machineId) throw new Error('Expected a Run on a Machine');
        const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }],
        }),
            admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: run.machineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: run.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, metadata: { title: 'Release review' }, authorization: { principal: { kind: 'host' } } } });
        if (!materialized.ok) throw new Error(`fixture_materialization_failed:${materialized.error.code}`);
        const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-a', runId: run.id }, acceptedSnapshot: materialized.snapshot }));
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: run.id, ownerAccountId: 'account-a', access: 'owner',
            encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
        const pending = createDeferred<void>();
        listRuns.mockImplementation(async input => input.request.projection === 'membership'
            ? { runs: [run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} }
            : (await pending.promise, { runs: [run], acceptedEnvelopesByRunId: { [run.id]: envelope }, keyCensusByRunId: { [run.id]: census } }));
        let setOpen: (open: boolean) => void = () => {};
        let inbox: InboxModel | null = null;
        function ModelProbe() { inbox = useInboxModel(); return null; }
        function Journey() {
            const [open, update] = React.useState(false); setOpen = update;
            return <InboxSummaryProvider><Probe />{open ? <InboxModelProvider><ModelProbe /></InboxModelProvider> : null}</InboxSummaryProvider>;
        }
        await renderScreen(<Journey />);
        await waitForHomeGovernance(() => expect(latest?.count).toBe(1));
        expect(listRuns).toHaveBeenCalledTimes(1);
        expect(storage.getState().workflowRunsById).toEqual({});
        await act(async () => setOpen(true));
        await waitForHomeGovernance(() => expect(listRuns).toHaveBeenCalledTimes(2));
        expect(inbox!.workflowAttention.phase).toBe('loading');
        expect(inbox!.workGroups).toEqual([]);
        await act(async () => pending.resolve());
        await waitForHomeGovernance(() => expect(inbox!.workflowAttention.phase).toBe('loaded'));
        expect(JSON.stringify(inbox!.workGroups)).toContain('Release review');
        await act(async () => setOpen(false));
        listRuns.mockResolvedValue(page([]));
        await act(async () => publishHomeAccountChange(connection!.home.id, [`workflow-run:${run.id}`]));
        await waitForHomeGovernance(() => expect(latest?.count).toBe(0));
        expect(listRuns.mock.calls.map(([input]) => input.request)).toEqual([
            { attention: 'required', projection: 'membership' },
            { attention: 'required', limit: expect.any(Number) },
            { attention: 'required', runIds: [run.id], projection: 'membership' },
            { attention: 'required', projection: 'membership' },
        ]);
        expect(listRuns.mock.calls[1]?.[0].request).toMatchObject({ attention: 'required', limit: expect.any(Number) });
    });

    it('shows one Inbox update when both attention windows return the same failed trigger Run', async () => {
        const triggerId = AutomationTriggerIdSchema.parse('73dbecb1-6b80-4a7f-8047-7ee6cb1219aa');
        const occurrence = createAutomationRunFixture({
            id: 'failed-trigger', state: 'failed', workflowRunState: 'failed',
            triggerId,
            cause: {
                kind: 'trigger', triggerKind: 'pluginEvent', triggerId,
                triggerRevision: 0, occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs'), occurredAt: 1,
                evidence: { eventRef: { pluginId: 'happier.database', localId: 'finding-observed' },
                    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('23024dc0-4df5-4618-88ae-83547a17f7ff') },
            },
        });
        const workflowRun = createWorkflowRunSummaryFixture({
            id: occurrence.id, state: 'failed', ownerAccountId: 'account-a', sourceArtifactId: null,
            origin: { kind: 'automation', automationId: occurrence.automationId, cause: occurrence.cause },
        });
        const workflowDefinitionId = '10000000-0000-4000-8000-000000000001';
        const title = 'Review database findings';
        const header = { kind: 'workflow-definition.v1', title: null, metadata: { title } };
        seedArtifacts({
            [workflowDefinitionId]: {
                id: workflowDefinitionId, ownerAccountId: 'account-a', access: 'owner',
                isDecrypted: true, title: null, header, rawHeader: header, body: null,
                headerVersion: 1, bodyVersion: 1, seq: 0, createdAt: 1, updatedAt: 1,
            },
        });
        const automation = createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            id: occurrence.automationId, name: 'Workflow triggers', description: null, enabled: true, targetType: null,
            workflowDefinitionId, existingSessionId: null, templateVersion: 1, lastRunAt: null,
            createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
        }));
        storage.setState({ automations: { [automation.id]: automation } });
        listRuns.mockResolvedValue({ ...page([]), runs: [workflowRun] });
        listAutomationRuns.mockResolvedValue({ runs: [occurrence], nextCursor: null });

        let inbox: InboxModel | null = null;
        const { useInboxWorkMembershipWhen } = await import('./useInboxWorkProjection');
        let membership = null as ReturnType<typeof useInboxWorkMembershipWhen>;
        function MembershipProbe() {
            membership = useInboxWorkMembershipWhen(true);
            return null;
        }
        const screen = await renderScreen(<InboxSummaryProvider><Probe /><InboxModelProvider>
            <MembershipProbe />
            <DirectInboxRows view="updates" observe={model => { inbox = model; }} />
        </InboxModelProvider></InboxSummaryProvider>);
        await waitForHomeGovernance(() => {
            expect(inbox?.workflowAttention.phase).toBe('loaded');
            expect(inbox?.automationAttention.phase).toBe('loaded');
        });
        expect(listRuns).toHaveBeenCalled();
        expect(listAutomationRuns).toHaveBeenCalled();
        expect(latest?.count).toBe(1);
        expect(inbox!.items.filter(item => item.focus?.id === occurrence.id)).toEqual([
            expect.objectContaining({ view: 'updates', title,
                pageRoute: expect.stringContaining('target=occurrence'), context: expect.stringMatching(/finding is observed/i) }),
        ]);
        expect(screen.findByTestId(`inbox.automation_run.${occurrence.id}`)).toBeTruthy();
        expect(membership).toMatchObject({ refs: [{ kind: 'workflow_run', runId: occurrence.id }] });
    });

    it('R21-D2: lists a Run held on an open approval once, as that approval, and counts it once', async () => {
        const home = connection!.home.id;
        // The approval names its Run; an unrelated held Run and a Run on another Home keep their own rows.
        const approval = createWorkflowPublicationApprovalArtifact({ id: 'approval-held', runId: 'run-held',
            scope: { serverId: home, accountId: 'account-a' } });
        const foreignIdentity = 'srv_inbox-summary-other';
        const foreignHome = await setServerProfileIdentityForUrl('https://another-inbox-summary.example.test', foreignIdentity);
        if (!foreignHome) throw new Error('Expected a registered approval Home');
        otherApprovalHomeId = foreignHome.id;
        const foreign = createWorkflowPublicationApprovalArtifact({ id: 'approval-elsewhere', runId: 'run-interrupted',
            scope: { serverId: foreignIdentity, accountId: 'account-a' } });
        seedArtifacts({ [approval.id]: { ...approval, ownerAccountId: 'account-a', access: 'owner' },
            [foreign.id]: { ...foreign, ownerAccountId: 'account-a', access: 'owner' } });
        listRuns.mockResolvedValue(page(['run-held', 'run-interrupted']));

        let inbox: InboxModel | null = null;
        const { useInboxWorkMembershipWhen } = await import('./useInboxWorkProjection');
        let membership = null as ReturnType<typeof useInboxWorkMembershipWhen>;
        function MembershipProbe() {
            membership = useInboxWorkMembershipWhen(true);
            return null;
        }
        await renderScreen(<InboxSummaryProvider><Probe /><InboxModelProvider>
            <MembershipProbe />
            <DirectInboxRows view="needs_you" observe={model => { inbox = model; }} />
        </InboxModelProvider></InboxSummaryProvider>);
        await waitForHomeGovernance(() => {
            expect(inbox?.workflowAttention.phase).toBe('loaded');
            expect(latest?.count).not.toBeNull();
        });
        // Two approvals and one other held Run: the approval's own Run is not a second row or a second count.
        await vi.waitFor(() => expect(latest).toEqual({ count: 3, needsYouCount: 3, hasContent: true }));
        const rows = inbox!.workGroups.flatMap(group => group.items.map(item => item.key));
        expect(rows).not.toContain('run:run-held');
        expect(rows).toEqual(expect.arrayContaining([
            'run:run-interrupted',
            `approval:${JSON.stringify([home, approval.id])}`,
            `approval:${JSON.stringify([home, foreign.id])}`,
        ]));
        expect(inbox!.items.find(item => item.focus?.id === foreign.id)?.focus).toEqual({
            kind: 'approval', id: foreign.id, serverId: foreignHome.id,
        });
        // Boards still know the held Run needs the person.
        expect(membership?.refs).toEqual(expect.arrayContaining([{ kind: 'workflow_run', runId: 'run-held' }]));
    });

    it('counts a Run once when its step Session already asks the question, and Boards keep the Run', async () => {
        const home = connection!.home.id;
        const step = createSessionFixture({ id: 'step-session', serverId: home, active: true, pendingUserActionRequestCount: 1, pendingRequestObservedAt: Date.now(),
            origin: { kind: 'run_step', runId: 'run-asks' } });
        storage.setState({ sessions: { [step.id]: step }, ordinarySessionListMembershipByServerId: { [home]: [step.id] },
            sessionListRowsByServerId: { [home]: { [step.id]: createSessionListRenderableSessionFixture(step) } } });
        const asks = createWorkflowRunSummaryFixture({ id: 'run-asks', ownerAccountId: 'account-a', state: 'running', revision: 1,
            attentionRequired: true, invocationAttentionRequired: true, heldCount: 0, heldStep: null,
            stepProgress: { completed: 0, total: 1, destinations: [{ sourceKey: '$root', blockId: 'review', name: 'Review', sessionIds: [],
                observation: { recordId: 'record-review', sequence: '1', attempt: '0', contentRevision: '2',
                    lifecycle: 'waiting_for_approval', blockKind: 'step' } }] } });
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
                blocks: [{ kind: 'step', id: 'review', name: 'Review', input: [], result: { kind: 'text' },
                document: { text: 'Review', references: [], attachments: [] } }] }),
            admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        });
        if (!materialized.ok) throw new Error(materialized.error.code);
        const root = createWorkflowInvocationIndexFixture({ id: 'record-root', runId: asks.id, sequence: '0', memberOrdinal: '0', parentRecordId: null });
        const binding = { v: 1, accountId: 'account-a', runId: asks.id } as const;
        listRuns.mockResolvedValue({ runs: [asks],
            acceptedEnvelopesByRunId: { [asks.id]: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot' }, acceptedSnapshot: materialized.snapshot })) },
            keyCensusByRunId: { [asks.id]: { runId: asks.id, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
                ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } } },
            rootProgressByRunId: { [asks.id]: { index: root,
                contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                    binding: { ...binding, purpose: 'invocation_progress', recordId: root.id, sequence: root.sequence,
                        parentRecordId: null, memberOrdinal: root.memberOrdinal, attempt: root.attempt },
                    progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'root',
                        invocationPath: { blockId: '$root', scope: [] }, attempt: root.attempt, logicalInvocationRecordId: root.id,
                        stepProgress: asks.stepProgress }) })) } } });

        let inbox: InboxModel | null = null;
        const { useInboxWorkMembershipWhen } = await import('./useInboxWorkProjection');
        let membership = null as ReturnType<typeof useInboxWorkMembershipWhen>;
        function MembershipProbe() {
            membership = useInboxWorkMembershipWhen(true);
            return null;
        }
        await renderScreen(<InboxSummaryProvider><Probe /><InboxModelProvider>
            <MembershipProbe />
            <DirectInboxRows view="needs_you" observe={model => { inbox = model; }} />
        </InboxModelProvider></InboxSummaryProvider>);
        await waitForHomeGovernance(() => expect(inbox?.workflowAttention.runIds).toEqual(['run-asks']));
        await waitForHomeGovernance(() => expect(inbox!.items.map(item => item.source.kind)).toEqual(['session']));
        await waitForHomeGovernance(() => expect(latest).toEqual({ count: 1, needsYouCount: 1, hasContent: true }));
        expect(membership?.refs).toEqual(expect.arrayContaining([{ kind: 'workflow_run', runId: 'run-asks' }]));
    });

    describe('the unread result of a step Session', () => {
        type StepOptions = Readonly<{ runId?: string; follow?: Partial<ReturnType<typeof createSessionViewerFixture>['follow']> }>;
        async function openInbox(options: StepOptions = {}) {
            const home = connection!.home.id;
            const step = createSessionFixture({ id: 'step-session', serverId: home, active: true,
                // As a real ended turn leaves it: its output ends at 5, then come the ready event and the stop notice.
                seq: 7, latestReadyEventSeq: 6, latestTurnId: 'last-turn', encryptionMode: 'plain',
                lastViewedSessionSeq: 3, latestTurnStatus: 'completed', origin: { kind: 'run_step', runId: options.runId ?? 'run-listed' },
                viewer: createSessionViewerFixture({
                    readState: { state: 'tracking', lastViewedSessionSeq: 3, unreadSince: 1 },
                    relevance: { relevant: true, reasons: ['owned_by_me'] },
                    follow: { follows: false, notificationLevel: null, ...options.follow },
                    attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
                }) });
            storage.setState({ sessions: { [step.id]: step }, ordinarySessionListMembershipByServerId: { [home]: [step.id] },
                sessionListRowsByServerId: { [home]: { [step.id]: createSessionListRenderableSessionFixture(step) } } });
            homeSession = step;
            let inbox: InboxModel | null = null;
            const screen = await renderScreen(<InboxSummaryProvider><Probe /><InboxModelProvider>
                <DirectInboxRows view="updates" observe={model => { inbox = model; }} />
            </InboxModelProvider></InboxSummaryProvider>);
            await waitForHomeGovernance(() => {
                expect(inbox?.workflowAttention.phase).toBe('loaded');
                expect(inbox?.automationAttention.phase).toBe('loaded');
                expect(latest?.count).not.toBeNull();
            });
            return Object.assign(() => ({ rows: inbox!.items.map(item => `${item.source.kind}:${item.focus?.id}`).sort(), count: latest!.count,
                markAllRead: inbox!.sessionPresentation.markAllReadTargets.map(target => target.sessionId) }), { screen });
        }
        const reloadSession = async () => {
            const { sync } = await import('@/sync/sync');
            await act(async () => { await sync.ensureSessionVisibleForMessageRoute('step-session', { forceRefresh: true, hydrateMessages: false }); });
        };

        it('is read with the notice of its Run by "Mark all as read", and stays read after both are read again', async () => {
            const run = createWorkflowRunSummaryFixture({ id: 'run-listed', ownerAccountId: 'account-a', state: 'succeeded', revision: 3,
                attentionRequired: false, invocationAttentionRequired: false });
            const source = { kind: 'workflow_run', runId: run.id } as const;
            runFollows = [OtherAccountFollowV1Schema.parse({ source, following: true, persistent: false, policy: { preset: 'quiet' }, once: null,
                onceDeliveries: [RunFollowOccurrenceV1Schema.parse({ original: { source, revision: 3 }, event: { kind: 'finished' } })] })];
            listRuns.mockImplementation(async input => ({ runs: input.request.attention ? [] : [run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} }));
            const read = await openInbox();
            await waitForHomeGovernance(() => expect(read()).toEqual({ rows: ['workflow_run:run-listed'], count: 1, markAllRead: ['step-session'] }));

            await read.screen.pressByTestIdAsync('inbox.ready.mark_all_read');
            await waitForHomeGovernance(() => expect(read()).toEqual({ rows: [], count: 0, markAllRead: [] }));
            expect(homeSession?.viewer?.readState).toMatchObject({ lastViewedSessionSeq: 7, unreadSince: null });
            expect(runFollowWrites).toEqual([{ clearOnceDeliveries: true }]);

            await reloadSession();
            await act(async () => publishHomeAccountChange(connection!.home.id, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
            await waitForHomeGovernance(() => expect(homeSessionReads).toBeGreaterThan(0));
            expect(read()).toEqual({ rows: [], count: 0, markAllRead: [] });
        });

        it('has no row and no count of its own while its Run has a row, and comes back once that row is gone', async () => {
            let listed = true;
            listRuns.mockImplementation(async () => page(listed ? ['run-listed'] : []));
            const read = await openInbox();
            await waitForHomeGovernance(() => expect(read()).toEqual({ rows: ['workflow_run:run-listed'], count: 1, markAllRead: ['step-session'] }));

            listed = false;
            await act(async () => { publishHomeAccountChange(connection!.home.id, ['workflow-run:run-listed']); });
            await waitForHomeGovernance(() => expect(read()).toEqual({ rows: ['session:step-session'], count: 1, markAllRead: ['step-session'] }));
        });

        it('is told by the row of its Automation run too', async () => {
            listRuns.mockResolvedValue(page([]));
            listAutomationRuns.mockResolvedValue({ runs: [createAutomationRunFixture({ id: 'run-listed', state: 'failed' })], nextCursor: null });
            const read = await openInbox();
            await waitForHomeGovernance(() => expect(read()).toEqual({ rows: ['automation_run:run-listed'], count: 1, markAllRead: ['step-session'] }));
        });

        it.each<readonly [string, StepOptions]>([
            ['the Home lists no row for its Run, as for a reader who cannot open it', { runId: 'run-unreadable' }],
            ['the person follows that Session themselves', { follow: { follows: true, notificationLevel: 'important' } }],
            ['the person asked to be told once about it', { follow: { once: { kind: 'first_needs_you' } } }],
        ])('keeps its row and count when %s', async (_case, options) => {
            listRuns.mockResolvedValue(page(['run-listed']));
            const read = await openInbox(options);
            await waitForHomeGovernance(() => expect(read()).toEqual({
                rows: ['session:step-session', 'workflow_run:run-listed'], count: 2, markAllRead: ['step-session'] }));
        });
    });

    it('keeps failure news and Automation occurrences out of the badge when Workflows is off', async () => {
        await getServerFeaturesSnapshot({ serverId: connection!.home.id, force: true });
        workflowsEnabled = false;
        primeServerFeaturesSnapshot({ serverId: connection!.home.id, snapshot: { status: 'ready', features: features() } });
        listRuns.mockResolvedValue({ ...page([]), runs: [createWorkflowRunSummaryFixture({
            id: 'unseen-failure', state: 'failed', attentionRequired: true, failureUnseen: true, invocationAttentionRequired: false,
        })] });
        listAutomationRuns.mockResolvedValue({ runs: [createAutomationRunFixture({ id: 'pre-session', state: 'failed' })], nextCursor: null });
        await renderSummary();
        expect(listRuns).toHaveBeenCalledWith(expect.objectContaining({
            request: expect.objectContaining({ attention: 'required', projection: 'membership' }),
        }));
        expect(listAutomationRuns).not.toHaveBeenCalled();
        expect(latest).toEqual({ count: 0, needsYouCount: 0, hasContent: false });
    });

    it.each([true, false])('lets an answered off-page hold recede with Workflows enabled=%s', async (enabled) => {
        await getServerFeaturesSnapshot({ serverId: connection!.home.id, force: true });
        workflowsEnabled = enabled;
        primeServerFeaturesSnapshot({ serverId: connection!.home.id, snapshot: { status: 'ready', features: features() } });
        let held = true;
        listRuns.mockImplementation(async () => page(held ? ['run-held'] : []));

        await renderSummary();
        expect(latest?.count).toBe(1);

        held = false;
        await act(async () => {
            publishHomeAccountChange(connection!.home.id, ['workflow-run:run-held']);
        });
        await waitForHomeGovernance(() => expect(latest?.count).toBe(0));

        expect(listRuns.mock.calls.every(([input]) => input.request.attention === 'required'
            && input.request.projection === 'membership')).toBe(true);
        expect(latest).toEqual({ count: 0, needsYouCount: 0, hasContent: false });
    });

    it('reads nothing and counts nothing when the Home does not offer Workflows', async () => {
        // Drain restoration's initial public observation before changing the served capability.
        await getServerFeaturesSnapshot({ serverId: connection!.home.id, force: true });
        workflowsEnabled = undefined;
        primeServerFeaturesSnapshot({ serverId: connection!.home.id, snapshot: { status: 'ready', features: features() } });

        await renderSummary();

        expect(listRuns).not.toHaveBeenCalled();
        expect(latest).toEqual({ count: 0, needsYouCount: 0, hasContent: false });
    });

    it('counts unread private plugin notices while leaving read, resolved and foreign notices quiet', async () => {
        listRuns.mockResolvedValue(page([]));
        const notice = createAccountNoticeArtifactFixture();
        seedArtifacts({ [notice.id]: notice,
            read: createAccountNoticeArtifactFixture({ id: 'read', header: { ...notice.header!, readAt: 2_000 } }),
            resolved: createAccountNoticeArtifactFixture({ id: 'resolved', header: { ...notice.header!, resolved: true } }),
            foreign: createAccountNoticeArtifactFixture({ id: 'foreign', ownerAccountId: 'account-b' }),
        });
        await renderSummary();
        expect(latest).toEqual({ count: 1, needsYouCount: 0, hasContent: true });
        await act(async () => { seedArtifacts({}); });
        expect(latest).toEqual({ count: 0, needsYouCount: 0, hasContent: false });
    });

    it('marks an opened informational plugin notice read through Artifact CAS once without dismissing it', async () => {
        listRuns.mockResolvedValue(page([]));
        artifactRead = createAccountNoticeArtifactFixture();
        seedArtifacts({ [artifactRead.id]: artifactRead });
        let inbox: InboxModel | null = null;
        function ModelProbe() { inbox = useInboxModel(); return null; }
        await renderScreen(<InboxModelProvider><ModelProbe /></InboxModelProvider>);
        await act(async () => {});
        const readModel = () => inbox!;
        const item = readModel().items.find(item => item.source.id === artifactRead.id)!;
        expect(item).toMatchObject({ view: 'updates', read: false });
        await act(async () => { await Promise.all([readModel().markItemOpened(item), readModel().markItemOpened(item)]); });
        expect(artifactWrites).toHaveLength(1);
        expect(artifactWrites[0]).toMatchObject({ expectedHeaderVersion: 3, expectedBodyVersion: 2 });
        expect(decodePlainArtifactStoredContent(artifactWrites[0]!.header as string)).toMatchObject({
            status: 'open', resolved: false, readAt: expect.any(Number),
        });
        const writtenBody = decodePlainArtifactStoredContent(artifactWrites[0]!.body as string);
        expect(writtenBody).toEqual({ body: artifactRead.body });
        expect(readAccountNoticeArtifactV1({ header: decodePlainArtifactStoredContent(artifactWrites[0]!.header as string),
            body: artifactRead.body })).toMatchObject({ kind: 'account_notice.v1', readAt: expect.any(Number) });
        expect(readModel().items.find(row => row.key === item.key)).toMatchObject({ read: true });
        expect(readModel().openAccountNotices).toHaveLength(1);
    });

    it('opening a plugin Needs-you item leaves its source request open and unread', async () => {
        listRuns.mockResolvedValue(page([]));
        artifactRead = createAccountNoticeArtifactFixture({ header: { type: 'decision' } });
        seedArtifacts({ [artifactRead.id]: artifactRead });
        let inbox: InboxModel | null = null;
        function ModelProbe() { inbox = useInboxModel(); return null; }
        await renderScreen(<InboxModelProvider><ModelProbe /></InboxModelProvider>);
        await act(async () => {});
        const readModel = () => inbox!;
        const item = readModel().items.find(item => item.source.id === artifactRead.id)!;
        await act(async () => { await readModel().markItemOpened(item); });
        expect(artifactWrites).toHaveLength(0);
        expect(readModel().items).toContain(item);
    });

    it.each(['update', 'mention', 'decision'] as const)('directly opens a generic %s on a phone through its notice read owner', async type => {
        listRuns.mockResolvedValue(page([]));
        artifactRead = createAccountNoticeArtifactFixture({ header: { type } });
        seedArtifacts({ [artifactRead.id]: artifactRead });
        let inbox: InboxModel | null = null;
        const observe = (model: InboxModel) => { inbox = model; };
        const screen = await renderScreen(<InboxModelProvider><DirectInboxRows
            view={type === 'update' ? 'updates' : type === 'mention' ? 'mentions' : 'needs_you'} observe={observe} /></InboxModelProvider>);
        const readModel = () => inbox!;
        const item = readModel().items[0]!;
        await screen.pressByTestIdAsync(`inbox.item.${item.key}`);
        await waitForHomeGovernance(() => expect(screen.findByTestId('notice-destination')?.props.children).toBe(item.pageRoute));
        if (type === 'decision') {
            expect(artifactWrites).toEqual([]);
            expect(readModel().items[0]).toMatchObject({ view: 'needs_you', read: false });
        } else {
            expect(artifactWrites).toHaveLength(1);
            expect(artifactWrites[0]).toMatchObject({ expectedHeaderVersion: 3, expectedBodyVersion: 2 });
            expect(decodePlainArtifactStoredContent(artifactWrites[0]!.header as string)).toMatchObject({
                status: 'open', resolved: false, readAt: expect.any(Number),
            });
            expect(decodePlainArtifactStoredContent(artifactWrites[0]!.body as string)).toEqual({ body: artifactRead.body });
            expect(readModel().items[0]).toMatchObject({ read: true });
        }
        expect(readModel().openAccountNotices).toHaveLength(1);
        expect(noticeAlert).not.toHaveBeenCalled();
    });

    it('keeps a generic notice unread and reports a failed read while still opening its page', async () => {
        listRuns.mockResolvedValue(page([]));
        artifactRead = createAccountNoticeArtifactFixture();
        refuseArtifactRead = true;
        seedArtifacts({ [artifactRead.id]: artifactRead });
        let inbox: InboxModel | null = null;
        const screen = await renderScreen(<InboxModelProvider><DirectInboxRows view="updates"
            observe={value => { inbox = value; }} /></InboxModelProvider>);
        const readModel = () => inbox!;
        const item = readModel().items[0]!;
        await screen.pressByTestIdAsync(`inbox.item.${item.key}`);
        await waitForHomeGovernance(() => {
            expect(noticeAlert).toHaveBeenCalled();
            expect(screen.findByTestId('notice-destination')?.props.children).toBe(item.pageRoute);
        });
        expect(artifactWrites).toEqual([]);
        expect(readModel().items[0]).toMatchObject({ read: false });
        expect(readModel().openAccountNotices).toHaveLength(1);
    });

    it('counts private open usage notices and retires them when the Account changes', async () => {
        listRuns.mockResolvedValue(page([]));
        const notice = createUsageNoticeArtifactFixture();
        seedArtifacts({ [notice.id]: notice,
            shared: { ...notice, id: 'shared', ownerAccountId: 'account-b', access: 'view' },
            closed: createUsageNoticeArtifactFixture({ id: 'closed', header: { ...notice.header!, status: 'dismissed' } }),
        });
        await renderSummary();
        expect(latest).toEqual({ count: 1, needsYouCount: 0, hasContent: true });
        await act(async () => { storage.setState({ profileScope: {
            serverId: connection!.home.id, accountId: 'account-b',
        } }); });
        expect(latest).toEqual({ count: 0, needsYouCount: 0, hasContent: false });
    });

    it('dismisses a usage notice through the Account Artifact CAS preserving its exact body, and refuses changed revisions or privacy', async () => {
        listRuns.mockResolvedValue(page([]));
        seedArtifacts({ [artifactRead.id]: artifactRead });
        let inbox: InboxModel | null = null;
        function ModelProbe() { inbox = useInboxModel(); return null; }
        await renderScreen(<InboxModelProvider><ModelProbe /></InboxModelProvider>);
        await act(async () => {});
        const readModel = () => inbox!;
        const entry = readModel().openUsageNotices[0]!;
        const originalBody = entry.artifact.body;
        if (typeof originalBody !== 'string') throw new Error('Expected a readable usage notice body');
        // A usage notice is one Inbox line, its own card: no generic item repeats it.
        expect(readModel().items.find(item => item.source.id === artifactRead.id)).toBeUndefined();
        expect(artifactWrites).toHaveLength(0);
        await act(async () => { await readModel().dismissUsageNotice(entry); });
        expect(artifactWrites).toHaveLength(1);
        expect(artifactWrites[0]).toMatchObject({ expectedHeaderVersion: 3, expectedBodyVersion: 2 });
        expect(decodePlainArtifactStoredContent(artifactWrites[0]!.header as string)).toMatchObject({ status: 'dismissed', notice: entry.header.notice });
        const writtenHeader = decodePlainArtifactStoredContent(artifactWrites[0]!.header as string);
        const writtenBody = decodePlainArtifactStoredContent(artifactWrites[0]!.body as string);
        if (!writtenBody || typeof writtenBody !== 'object' || !('body' in writtenBody)) throw new Error('Expected paired Artifact body');
        expect(writtenBody.body).toBe(originalBody);
        const expectedHeader = withArtifactExcerptV1({ ...entry.artifact.rawHeader, status: 'dismissed' }, originalBody);
        expect(writtenHeader).toEqual(expectedHeader);
        expect(readUsageNoticeArtifactV1({ header: writtenHeader, body: writtenBody.body }))
            .toEqual(expectedHeader);
        expect(readModel().openUsageNotices).toEqual([]);
        artifactRead = { ...artifactRead, headerVersion: 4 };
        artifactStore.replaceStoredRow(createPlainArtifactHttpFixture(artifactRead, 'account-a'));
        await act(async () => { await expect(readModel().dismissUsageNotice(entry)).rejects.toThrow(); });
        expect(artifactWrites).toHaveLength(1);
        artifactRead = { ...artifactRead, publicAudience: 'retained' };
        artifactStore.replaceStoredRow(createPlainArtifactHttpFixture(artifactRead, 'account-a'));
        await act(async () => { await expect(readModel().dismissUsageNotice(entry)).rejects.toThrow(); });
        expect(artifactWrites).toHaveLength(1);
    });
});
