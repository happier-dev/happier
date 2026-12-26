declare const require: (id: string) => unknown;
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

// Match the real app entry: force canonical theme bootstrap before lazy consumers.
require('@/unistyles');
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { UnistylesRuntime } from 'react-native-unistyles';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { GetOtherAccountFollowResponseV1Schema, SESSION_FOLLOW_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/api';
import { parseOtherFollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/followSourceRefTransportV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowDefinitionV1Schema, type WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowRunStateV1, type WorkflowRunInvocationIndexV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkspaceProvider } from '@/components/appShell/workspace/WorkspaceProvider';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { MobileBottomChromeHost } from '@/components/navigation/mobile/chrome/MobileBottomChromeHost';
import { AppShellMaterialFrame } from '@/components/navigation/shell/AppShellMaterialFrame';
import { GlassMaterialRuntime } from '@/components/ui/glass/GlassMaterialRuntime';
import { WorkflowRunScreen } from '@/components/workflows/screens/WorkflowRunScreen';
import { WorkflowsRunsRoute } from '@/app/(app)/workflows/runs';
import { InboxPage } from '@/app/(app)/inbox';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { createRootLayoutFeaturesResponse } from '../fixtures/featureFixtures';
import { configureSessionDraftRepository, writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { WorkflowRunListRequestV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ModalProvider } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { upsertServerProfileOnly, setActiveServer, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot, getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { createAccountTokenForTests } from '../fixtures/accountToken';
import { createExternalActionAccountHttpBoundary } from '../harness/externalActionAccountHttpBoundary';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createWorkflowRunSummaryFixture, createWorkflowInvocationIndexFixture } from '../fixtures/workflowRunFixtures';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { AutomationV3RunListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import {
    createHydratedPlainMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture,
} from '../fixtures/machineFixtures';
import { createPlainAccountReadHttpResponse } from '../fixtures/accountEncryptionCurrentness';
import { createAccountKvHttpFixture } from '../fixtures/accountKvHttpFixture';
import { createWorkflowActionHttpTransport } from '../fixtures/workflowActionHttpTransport';
import { applyProjectAccountRowsFixture } from '../fixtures/projectAccountRows';
import { installUrlMirror } from './workspaceHistoryBrowserBoundary';
import { WorkspaceBrowserPresentation } from './WorkspaceBrowserPresentation';
import { createWorkflowRunReleaseScene } from './workflowRunDesignScene';

const accountId = 'run-browser-account';
const runId = '11111111-1111-4111-8111-111111111111';
const rootId = '22222222-2222-4222-8222-222222222222';
const holdId = '33333333-3333-4333-8333-333333333333';
const runHref = `/workflows/runs/${runId}`;
const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, friends: false, inbox: true, externalSessions: false } });
const search = { open: () => {}, buildCommands: () => [] };

/** External opaque storage fixture. Production Action, codec, store, routing and modal owners stay real. */
export async function mount(phone: boolean, theme: 'light' | 'dark', initialState: WorkflowRunStateV1 = 'waiting_for_review', defaultWaitName = false, requiredAnswer = false, seams = false, columnProject = false,
    /** `release`: the design lab's multi-lane Run (DESIGN-13) through the same real owners. */
    scene: 'hold' | 'release' | 'release-failed' | 'release-review' | 'release-usage-limit' = 'hold') {
    // The real app entry registers this runtime before rendering feature routes.
    await import('@/sync/syncEngine');
    const failedScene = scene === 'release-failed' || scene === 'release-usage-limit';
    const design = scene === 'hold' ? null : createWorkflowRunReleaseScene({ runId, rootId, holdId, failed: failedScene,
        ...(scene === 'release-usage-limit' ? { usageLimitResetAtMs: Date.parse('2026-10-20T12:00:00.000Z') } : {}), review: scene === 'release-review' });
    UnistylesRuntime.setAdaptiveThemes(false);
    UnistylesRuntime.setTheme(theme);
    // Plain text permits empty strings. Invalid-after-edit needs an authored required-field contract.
    const resultContract: WorkflowResultContract = requiredAnswer
        ? { kind: 'json', schema: { type: 'object', properties: { summary: { type: 'string', title: 'Summary', minLength: 1 } }, required: ['summary'] } }
        : { kind: 'text' };
    const definition = design?.definition ?? WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
        kind: 'wait', id: 'check', ...(defaultWaitName ? {} : { name: 'Check the release' }),
        document: { text: 'Check **the release notes** before continuing. Are the changes ready to share?', references: [], attachments: [] },
        result: resultContract,
    }] });
    const project = columnProject ? { machineId: 'machine-a', directory: '/home/ubuntu/happier', workspaceRefId: 'release-project' } : undefined;
    let run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId, machineId: 'machine-a',
        state: initialState, origin: { kind: 'direct' }, revision: 7, ...(project ? { where: project } : {}),
        invocationAttentionRequired: initialState === 'waiting_for_review' || (design !== null && !failedScene),
        attentionRequired: initialState === 'waiting_for_review' || (design !== null && !failedScene) });
    // Exact server projection: terminal Run with an existing invocation
    // (workflowRunService.ts#deriveWorkflowRunAvailability), not UI-derived policy.
    const completedAvailability = {
        pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: true,
        disabledReasons: [
            { operation: 'pause', code: 'run_terminal' },
            { operation: 'resume_boundary', code: 'ineligible_state' },
            { operation: 'restore_workspace', code: 'ineligible_state' },
            { operation: 'cancel', code: 'run_terminal' },
        ],
    } satisfies WorkflowRunSummaryV1['availability'];
    // A settled design Run has nothing left to stop: its custody is settled, not pending.
    if (failedScene) run = { ...run, state: 'failed', availability: completedAvailability, workflowCustodyState: 'settled' };
    const acceptedSnapshot = WorkflowAcceptedSnapshotV1Schema.parse({ definition, authoredDefinition: definition,
        workDepth: 0, startedBy: 'user', metadata: { title: design?.title ?? 'Release review' }, frozenChildren: {},
        materializedLeaves: design?.materializedLeaves ?? [{ sourceKey: '$root', blockId: 'check', kind: 'wait', selection: {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' } }],
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: columnProject ? '/home/ubuntu/happier' : seams ? '/home/ubuntu' : '/repo',
            checkoutRootPath: columnProject ? '/home/ubuntu/happier' : seams ? '/home/ubuntu' : '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
    });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot }));
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: accountId, encryptionMode: 'plain', access: 'owner',
        dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null, recipients: [{ recipientAccountId: accountId,
            contentKey: { status: 'unavailable', reason: 'plain_account' }, contentPublicKeyFingerprint: null,
            encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
        ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    const sealProgress = (index: { id: string; sequence: string; parentRecordId: string | null; memberOrdinal: string; attempt: string }, progress: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress']) =>
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
                parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress }));
    type BrowserRow = { index: WorkflowRunInvocationIndexV1; contentEnvelope: string | null; parentRevision: number };
    const rows = new Map<string, BrowserRow>(design !== null ? design.rows.map(row => [row.index.id, { index: row.index,
        contentEnvelope: row.progress === null ? null : sealProgress(row.index, row.progress), parentRevision: run.revision }] satisfies [string, BrowserRow])
        : [true, false].map(isRoot => {
        const index = createWorkflowInvocationIndexFixture({ id: isRoot ? rootId : holdId, runId, sequence: isRoot ? '0' : '1',
            parentRecordId: isRoot ? null : rootId, memberOrdinal: '0', attempt: '0', contentRevision: '7',
            lifecycle: isRoot ? 'running' : 'waiting_for_review' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', invocationPath: { blockId: isRoot ? '$root' : 'check', scope: [] },
            blockKind: isRoot ? 'root' : 'wait', attempt: '0', logicalInvocationRecordId: index.id,
            ...(isRoot && seams ? { stepProgress: { completed: 0, total: 1 } } : {}),
            ...(isRoot ? {} : { resultContract }) });
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
                parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress }));
        return [index.id, { index, contentEnvelope, parentRevision: run.revision }] satisfies [string, BrowserRow];
    }));
    const projectProgress = (row: BrowserRow | undefined) => row ? { index: row.index, contentEnvelope: row.contentEnvelope } : null;
    const heldProgress = () => projectProgress([...rows.values()].find(row => row.index.lifecycle === 'waiting_for_review'));
    const operations: string[] = [];
    let pendingStart: { runId: string; resolve: (reply: unknown) => void } | null = null;
    const admitted = new Map<string, { run: WorkflowRunSummaryV1; acceptedEnvelope: string }>();
    if (columnProject) {
        const triggerRunId = '77777777-7777-4777-8777-777777777777';
        const origin = { kind: 'automation', automationId: 'release-trigger' } as const;
        const summary = createWorkflowRunSummaryFixture({ id: triggerRunId, ownerAccountId: accountId, machineId: 'machine-a',
            origin, state: 'succeeded', startedBy: 'trigger', availability: completedAvailability, workflowCustodyState: 'settled', where: project });
        const snapshot = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshot, source: origin, startedBy: 'trigger', metadata: { title: 'Scheduled release review' } });
        admitted.set(triggerRunId, { run: summary, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: triggerRunId },
                acceptedSnapshot: snapshot })) });
    }
    const transportReads: Array<Readonly<{ operation: string; state: WorkflowRunStateV1; revision: number }>> = [];
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    const accountKv = createAccountKvHttpFixture();
    const machineOverrides = { id: 'machine-a', activeAt: Date.now(), accessClass: 'full' as const,
        ...(seams || design !== null ? { metadata: { ...createMachineFixture().metadata!,
            ...(seams ? { homeDir: '/home/ubuntu' } : {}),
            ...(design !== null ? { displayName: 'MacBook Pro' } : {}) } } : {}) };
    const machineRow = createPlainMachineRowFixture({ id: machineOverrides.id, accountId,
        machine: createMachineFixture({ ...machineOverrides, presenceProtocolVersion: 1 }) });
    const serverIdentityId = 'srv_workflow_run_browser';
    const startBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: location.origin, serverIdentityId, accountId,
        machineId: machineOverrides.id, installationId: 'workflow-run-browser-installation',
        machine: { ...machineOverrides, presenceProtocolVersion: 1 }, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
        tokenEpoch: 0,
        execute: input => {
            const start = WorkflowRunStartRequestV1Schema.parse(input);
            return new Promise<unknown>(resolve => { pendingStart = { runId: start.runId, resolve }; });
        },
        failure: result => {
            const parsed = ActionExecuteFailureSchema.safeParse(result);
            return parsed.success ? parsed.data : null;
        },
    });
    const features = createRootLayoutFeaturesResponse({
        features: { automations: { enabled: true }, workflows: { enabled: true }, sessions: { following: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId } },
    });
    const accountTransport = createWorkflowActionHttpTransport({
        fixtureResponse: async () => { throw new Error('Unexpected non-settings Account action'); },
        accountId: () => accountId,
    });
    setRuntimeFetch(async (url, init) => {
        const requestUrl = new URL(String(url));
        const path = requestUrl.pathname;
        operations.push(`http:${path}`);
        if (path === '/health' || path === '/v1/auth/ping') return json({});
        if (path === '/v1/features' || path === '/v1/features/authenticated') return json(features);
        if (path === SESSION_FOLLOW_HTTP_PATHS_V1.otherSource && (!init?.method || init.method === 'GET')) {
            const source = parseOtherFollowSourceRefV1(requestUrl.searchParams.get('sourceRef') ?? '');
            return source?.kind === 'workflow_run' && source.runId === runId
                ? json(GetOtherAccountFollowResponseV1Schema.parse({ follow: null })) : json({ error: 'run_not_found' }, 404);
        }
        if (path === '/v2/account/settings') return accountTransport.fetch(url, init);
        const started = await startBoundary.handle(requestUrl, init);
        if (started) return started;
        if (path === '/v1/artifacts') return json({ artifacts: [] });
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
            return createMachineReadBatchResponseFixture(init.body, id => id === machineOverrides.id ? machineRow : null);
        }
        if (path === '/v1/machines/machine-a' && (init?.method ?? 'GET') === 'GET') return json({ machine: machineRow });
        const accountResponse = createPlainAccountReadHttpResponse(path, init);
        if (accountResponse) return accountResponse;
        const kvResponse = await accountKv.handleFetch(url, init);
        if (kvResponse) return kvResponse;
        if (path === '/v3/automations' && (!init?.method || init.method === 'GET')) {
            return json(AutomationDefinitionListResponseSchema.parse({ automations: [], nextCursor: null }));
        }
        if (path === '/v3/automations/runs' && (!init?.method || init.method === 'GET')) {
            return json(AutomationV3RunListResponseSchema.parse({ runs: [], nextCursor: null }));
        }
        if (path !== '/v3/automations/runs/workflow-storage') return json({}, 404);
        const operation: Readonly<Record<string, unknown>> = JSON.parse(String(init?.body));
        operations.push(String(operation.operation));
        transportReads.push({ operation: String(operation.operation), state: run.state, revision: run.revision });
        if (operation.operation === 'get') {
            const other = admitted.get(String(operation.runId));
            if (operation.runId !== runId && !other) return json({ error: 'run_not_found' }, 404);
            return json({ run: other?.run ?? run, acceptedEnvelope: other?.acceptedEnvelope ?? acceptedEnvelope,
                checkpointEnvelope: null, resultEnvelope: null, keyCensus: { ...keyCensus, runId: String(operation.runId) },
                rootProgress: other ? null : projectProgress(rows.get(rootId)), heldProgress: other ? null : heldProgress() });
        }
        // Mirror listWorkflowRuns' opaque HTTP projection, including the census
        // for plain Accounts: the public Action opens the private sidecars itself.
        if (operation.operation === 'list') {
            const request = WorkflowRunListRequestV1Schema.parse(operation.request);
            const attention = request.attention === 'required';
            const selected = (request.runId === runId ? [{ run, acceptedEnvelope }]
                : request.runId ? [admitted.get(request.runId)].filter(row => row !== undefined)
                    : [{ run, acceptedEnvelope }, ...admitted.values()]).filter(row =>
                (!request.runIds || request.runIds.includes(row.run.id))
                && (!request.states || request.states.includes(row.run.state))
                && (!attention || row.run.attentionRequired));
            const membership = request.projection === 'membership';
            const includeHeld = request.projection === undefined && (attention || request.runId !== undefined || request.runIds !== undefined);
            const includesMainRun = selected.some(row => row.run.id === runId);
            return json({
                projection: request.projection,
                runs: selected.map(row => row.run),
                acceptedEnvelopesByRunId: membership ? {} : Object.fromEntries(selected.map(row => [row.run.id, row.acceptedEnvelope])),
                keyCensusByRunId: membership ? {} : Object.fromEntries(selected.map(row => [row.run.id, { ...keyCensus, runId: row.run.id }])),
                rootProgressByRunId: request.projection === undefined && includesMainRun
                    ? { [runId]: projectProgress(rows.get(rootId)) } : {},
                ...(includeHeld ? { heldProgressByRunId: !membership && includesMainRun
                    ? { [runId]: heldProgress() } : {} } : {}),
            });
        }
        if (operation.operation === 'run-key.census') return json(keyCensus);
        if (operation.operation === 'invocations.list') {
            if (operation.runId !== runId) return json({ invocations: [], parentRevision: admitted.get(String(operation.runId))?.run.revision ?? 1,
                ...(operation.progressEnvelopes === true ? { keyCensus: { ...keyCensus, runId: String(operation.runId) }, progressEnvelopesByInvocationId: {} } : {}) });
            const listed = [...rows.values()].filter(row => !Array.isArray(operation.lifecycles) || operation.lifecycles.includes(row.index.lifecycle));
            return json({ invocations: listed.map(row => row.index), parentRevision: run.revision,
                ...(operation.progressEnvelopes === true ? { keyCensus,
                    progressEnvelopesByInvocationId: Object.fromEntries(listed.flatMap(row => row.contentEnvelope === null ? [] : [[row.index.id, row.contentEnvelope]])) } : {}) });
        }
        if (operation.operation === 'invocations.get') {
            const row = rows.get(String(operation.invocationId));
            return json({ invocation: row ? { ...row, parentRevision: run.revision } : null });
        }
        if (operation.operation === 'invocations.current') return json({ invocation: { ...rows.get(holdId)!, parentRevision: run.revision }, parentRevision: run.revision });
        if (operation.operation === 'invocations.complete_review') {
            const row = rows.get(String(operation.invocationId));
            if (!row || row.index.contentRevision !== operation.expectedContentRevision) return json({ error: 'currentness_conflict' }, 409);
            run = { ...run, state: 'succeeded', attentionRequired: false, invocationAttentionRequired: false, revision: run.revision + 1, availability: completedAvailability };
            const completed = { ...row, contentEnvelope: String(operation.contentEnvelope),
                index: { ...row.index, contentRevision: String(BigInt(row.index.contentRevision) + 1n), lifecycle: 'completed' as const },
                parentRevision: run.revision };
            rows.set(row.index.id, completed);
            return json({ run, invocation: completed, disposition: 'completed' });
        }
        return json({ error: 'run_not_found' }, 404);
    });
    await upsertServerProfileOnly({ serverUrl: location.origin, name: 'Browser Home' });
    const home = await setServerProfileIdentityForUrl(location.origin, serverIdentityId);
    if (!home) throw new Error('Unable to register the browser fixture Home');
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const stored = await TokenStorage.setCredentialsForServerUrlWithRollback(home.serverUrl, { serverId: serverIdentityId }, credentials);
    if (!stored) throw new Error('Unable to store the browser fixture Account');
    await setActiveServer({ serverId: home.id });
    const selected = getActiveServerSnapshot();
    const { serverId } = selected;
    publishAppliedActiveServerSnapshot(selected);
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    storage.setState({ profileScope: { serverId, accountId }, isDataReady: true, isSessionDraftsReady: true,
        settingsScope: { serverId, accountId }, settingsVersion: 1,
        settings: { ...settingsDefaults, experiments: true, featureToggles: { automations: true } },
        machines: { [machineOverrides.id]: createHydratedPlainMachineFixture({ id: machineOverrides.id, accountId, machine: machineOverrides }) },
        workflowRunListWindows: {}, workflowRunsById: {}, workflowRunInvocationsByRunId: {} });
    if (project) {
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [{
            id: project.workspaceRefId, serverId, machineId: project.machineId,
            rootPath: project.directory, createdAtMs: 1,
        }] });
    }
    if (seams) {
        const approval = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: Date.now(), updatedAtMs: Date.now(),
            createdBy: { surface: 'session_agent', sessionId: 'session-opaque-approval-fixture' },
            actionId: 'session.spawn_new', actionArgs: {}, summary: 'session.spawn_new — session-opaque-approval-fixture' });
        const header = buildApprovalRequestArtifactHeaderV1(approval, { legacyServerId: serverId });
        storage.getState().applyArtifacts([{ id: '44444444-4444-4444-8444-444444444444', header, title: header.title,
            body: JSON.stringify(approval), isDecrypted: true, storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: approval.createdAtMs, updatedAt: approval.updatedAtMs }]);
        await prepareSessionDraftPersistenceStorage();
        configureSessionDraftRepository({ scope: { serverId, accountId }, syncEnabled: false });
        writeNewSessionDraft({ scope: { serverId, accountId }, draftId: '99999999-9999-4999-8999-999999999999',
            patch: { text: 'Unsent Session draft' }, materializationIntent: 'seeded' });
    }
    let navigation: WorkspaceNavigationContextValue;
    const root = createRoot(document.getElementById('root')!);
    function App() {
        return <WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>{current => {
            navigation = current;
            const group = current.state.groups[current.state.focusedGroupId];
            const tab = current.state.tabs[group.activeTabId];
            const pathname = tab.target.kind === 'workflowRun' ? `/workflows/runs/${tab.target.params.runId}`
                : tab.target.params.workspacePathname ?? (tab.target.kind === 'inbox' ? '/inbox' : '/workflows/runs');
            const isRun = tab.target.kind === 'workflowRun';
            const seamBody = tab.target.kind === 'inbox' ? <InboxPage /> : isRun ? <WorkflowRunScreen /> : <WorkflowsRunsRoute />;
            return <AppShellMaterialFrame showChrome={!phone} dragEnabled={false} leftOffsetPx={0} sidebarWidth={0}
                titleStrip={null} rail={null} column={null} peek={null}>
                {seams ? <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={pathname}
                    focused visible phone={phone} navigation={current.navigationForTab(tab.id)}>{seamBody}</DestinationInstanceHost>
                    : tab.target.kind === 'workflowRun' ? <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={runHref}
                    focused visible phone={phone} navigation={current.navigationForTab(tab.id)}>
                        <WorkflowRunScreen />
                        {phone ? <MobileBottomChromeHost /> : null}
                    </DestinationInstanceHost>
                    : <button id="open-run" onClick={() => current.openHref(runHref)}>Open Run</button>}
            </AppShellMaterialFrame>;
        }}</WorkspaceProvider>;
    }
    function RoutedApp() {
        return <ModalProvider><AppPaneProvider><MainAppTabStateProvider><App /></MainAppTabStateProvider></AppPaneProvider></ModalProvider>;
    }
    const routes = new Map<string, () => React.ReactElement>([
        ['./index.tsx', RoutedApp], ['./[...workspace].tsx', RoutedApp],
    ]);
    // Supply Metro's context boundary while the workspace owns its destinations.
    const context = Object.assign((id: string) => {
        const component = routes.get(id);
        if (!component) throw new Error(`Unknown Run browser fixture route: ${id}`);
        return { default: component };
    }, { keys: () => [...routes.keys()], resolve: (id: string) => id, id: 'run-browser-fixture' });
    installUrlMirror();
    root.render(<WorkspaceBrowserPresentation><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
        insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><InjectedAuthProvider credentials={credentials}><UniversalSearchRuntimeProvider value={search}>
        <GlassMaterialRuntime><ExpoRoot context={context} location={new URL(window.location.href)} /></GlassMaterialRuntime></UniversalSearchRuntimeProvider></InjectedAuthProvider></SafeAreaProvider></WorkspaceBrowserPresentation>);
    return { reviewId: '55550004-5555-4555-8555-555555555555', ready: () => Boolean(navigation?.active), themeName: () => UnistylesRuntime.themeName,
        canvasColor: () => UnistylesRuntime.getTheme().colors.background.canvas,
        open: (href: string) => navigation.openHref(href), runHref, holdId,
        operations: () => [...operations],
        startRunId: () => pendingStart?.runId ?? null,
        settleStart: (refused = false, errorCode = 'run_access_denied') => {
            if (!pendingStart) throw new Error('No issued start to settle');
            const pending = pendingStart;
            pendingStart = null;
            if (refused) pending.resolve({ ok: false, errorCode, error: errorCode });
            else {
                const next = createWorkflowRunSummaryFixture({ id: pending.runId, ownerAccountId: accountId,
                    machineId: 'machine-a', state: 'queued', origin: { kind: 'direct' } });
                admitted.set(next.id, { run: next, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: next.id }, acceptedSnapshot })) });
                pending.resolve({ admission: 'created', run: next });
            }
        },
        diagnostics: () => {
            const selected = getActiveServerSnapshot();
            const invocations = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)];
            return { selected: { serverId: selected.serverId, serverUrl: selected.serverUrl, generation: selected.generation },
                applied: getAppliedActiveServerSnapshot(), backend: { state: run.state, revision: run.revision },
                stored: storage.getState().workflowRunsById[workflowRunStoreKey(runId)]?.summary ?? null, reads: [...transportReads],
                invocations: invocations ? { holdLifecycle: invocations.factsById[holdId]?.lifecycle ?? null,
                    historyRevision: invocations.history.parentRevision, attentionRevision: invocations.attention.parentRevision } : null };
        },
        storedRunState: () => storage.getState().workflowRunsById[workflowRunStoreKey(runId)]?.summary?.state ?? null,
        setRunState: (state: WorkflowRunStateV1) => {
            const waiting = state === 'waiting_for_review';
            const failureUnseen = state === 'failed';
            run = { ...run, state, revision: run.revision + 1, failureUnseen,
                ...(failureUnseen ? { availability: completedAvailability, workflowCustodyState: 'settled', finishedAt: run.updatedAt } : {}),
                attentionRequired: waiting || failureUnseen, invocationAttentionRequired: waiting };
            publishHomeAccountChange(serverId, [`workflow-run:${runId}`]); },
        setCompletedLeaves: () => { const row = rows.get(holdId)!;
            run = { ...run, revision: run.revision + 1 };
            rows.set(holdId, { ...row, index: { ...row.index, lifecycle: 'completed',
                contentRevision: String(BigInt(row.index.contentRevision) + 1n) }, parentRevision: run.revision });
            publishHomeAccountChange(serverId, [`workflow-run:${runId}`]); },
        setCompleted: () => {
            run = { ...run, state: 'succeeded', attentionRequired: false, invocationAttentionRequired: false, revision: run.revision + 1, availability: completedAvailability,
                workflowCustodyState: 'settled' };
            // A settled Run has reached its last steps (the design scene stops before them while running).
            for (const row of design?.lateRows ?? []) rows.set(row.index.id, { index: row.index,
                contentEnvelope: row.progress === null ? null : sealProgress(row.index, row.progress), parentRevision: run.revision });
            for (const row of rows.values()) {
                const index = { ...row.index, lifecycle: 'completed' as const,
                    contentRevision: String(BigInt(row.index.contentRevision) + 1n) };
                const contentEnvelope = design === null && seams && index.id === rootId
                    ? sealProgress(index, WorkflowProgressEnvelopeV1Schema.parse({
                        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                        blockKind: 'root', attempt: index.attempt, logicalInvocationRecordId: index.id,
                        stepProgress: { completed: 1, skipped: 0, total: 1 },
                    })) : row.contentEnvelope;
                rows.set(index.id, { ...row, index, contentEnvelope, parentRevision: run.revision });
            }
            publishHomeAccountChange(serverId, [`workflow-run:${runId}`]);
        },
    };
}

Object.assign(globalThis, { runHarness: { mount } });
