import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    createWorkflowAccountRunActionOwner} from '@happier-dev/protocol/actions/executor/workflowRunActions';
import {
    ActionExecuteFailureSchema} from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionHttpErrorSchema, bindExternalActionExecutionAuthorizationHttpPathV1, externalActionExecutionAuthorizationRequestSchemaForActionV1, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import {
    WorkflowRunStartRequestV1Schema,
    WorkflowRunStartResultV1Schema,
    WorkflowRunGetResultV1Schema,
    type WorkflowRunStartResultV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import {
    WorkflowRunRecipientCensusResponseV1Schema} from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import {
    prepareWorkflowRunStartV1} from '@happier-dev/protocol/workflows';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createDeferred, renderScreen, teamSummaryFixture } from '@/dev/testkit';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { WorkflowStartSelection } from './WorkflowStartPicker';
import { readPresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { NewSessionSimplePanelProps } from '@/components/sessions/new/components/NewSessionSimplePanel';
import type { ManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin, type ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { createPqAccountForeignMachineFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

installDisconnectedServerSocketBoundary();
const { useNewSessionWorkflowStart } = await import('@/components/sessions/new/hooks/useNewSessionWorkflowStart');
const { createNewSessionPromptStore } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { useWorkflowRunNowController } = await import('./useWorkflowRunNowController');
const { useWorkflowInlineRunControls } = await import('./useWorkflowInlineRunControls');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { WorkflowRunComposer } = await import('./WorkflowRunComposer');
// Admission fixtures never stream Markdown; keep the genuine vendor SDK leaf outside this seam.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in start-reconciliation test'); },
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Native DOM primitives stay at the SDK boundary; Modal custody stays real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
// Adapt Metro's synchronous loader to Vitest while retaining the real executor.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
await vi.hoisted(async () => { vi.stubGlobal('React', await import('react')); });

const runId = '11111111-1111-4111-8111-111111111111';
const accountId = 'start-reconciliation-account';
const sharedWorkflowId = 'shared-workflow';
const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'wait',
    document: { text: 'Continue', references: [], attachments: [] }, result: { kind: 'text' } }] });
const disposals: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const dispose of disposals.splice(0).reverse()) await dispose();
    vi.unstubAllGlobals();
});

function withAdditiveFields(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withAdditiveFields);
    if (!value || typeof value !== 'object') return value;
    return { ...Object.fromEntries(Object.entries(value).map(([field, child]) => [field, withAdditiveFields(child)])),
        futureField: true };
}

async function harness(outcome: 'approval' | 'approval_canceled' | 'approval_rejected' | 'admitted' | 'not-sent' | 'unknown' | 'delayed' | 'refused' | 'admission-unavailable' | 'not-admitted' | 'stop-before-issue' | 'stop-after-issue' | 'stop-unreachable' | 'managed-computer' | 'offline-missing-key' | 'online-missing-key' | 'offline-home-refusal' | 'additive-start' | 'additive-recovery', holdFirstMissingRead = false, anotherRound = false, inlineRound = false, newSession = false, loseFirstAnswer = false) {
    vi.stubGlobal('React', React);
    installShippedNativeFrameScheduler();
    await loadSyncSingletonForTests();
    const additive = outcome === 'additive-start' || outcome === 'additive-recovery';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const entries = new Map<string, { run: ReturnType<typeof createWorkflowRunSummaryFixture>; acceptedEnvelope: string }>();
    let admissions = 0;
    let reads = 0;
    let dispatches = 0;
    let currentOutcome = outcome;
    const firstMissingRead = createDeferred<void>();
    const releaseOriginal = createDeferred<void>();
    const startHeld = createDeferred<string>();
    let refusedPlacement: string | undefined;
    let holdPlacementRefusal = false;
    const stopInputs: string[] = [];
    let cancelledRunId: string | null = null;
    let original: Promise<unknown> | undefined;
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    const storageBoundary = async (operation: Readonly<Record<string, unknown>>) => {
        const id = String(operation.runId);
        if (operation.operation === 'get') {
            const entry = entries.get(id);
            if (!entry) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
            return { ...entry, checkpointEnvelope: null, resultEnvelope: null,
                keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: id, ownerAccountId: accountId,
                    visibleTeamId: null, encryptionMode: 'plain', access: 'owner',
                    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
                    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }) };
        }
        if (operation.operation === 'admit') {
            admissions++;
            const run = createWorkflowRunSummaryFixture({ id, ownerAccountId: accountId, machineId: 'machine-a', state: 'queued', origin: { kind: 'direct' } });
            entries.set(id, { run, acceptedEnvelope: String(operation.acceptedEnvelope) });
            return { kind: 'created', run };
        }
        if (operation.operation === 'cancel') {
            stopInputs.push(id);
            if (currentOutcome === 'stop-unreachable') throw new TypeError('Failed to fetch');
            const entry = entries.get(id);
            if (!entry || entry.run.revision !== operation.expectedRevision) throw new Error('Cancel missed the admitted Run');
            cancelledRunId = id;
            const run = { ...entry.run, state: 'cancelled' as const };
            entries.set(id, { ...entry, run });
            return { run, intent: 'cancelled' };
        }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
    };
    const serverUrl = `https://start-${crypto.randomUUID()}.test`;
    const serverIdentityId = 'srv_workflow_reconciliation';
    const managedHome = outcome === 'managed-computer' ? createManagedComputerHttpBoundary(serverIdentityId) : null;
    let dispatch: (input: unknown) => Promise<unknown> = async () => { throw new Error('start_fixture_not_ready'); };
    const external = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId,
        machineId: 'machine-a', actionId: 'workflow.run.start', tokenEpoch: 0,
        execute: input => dispatch(input), failure: value => {
            const parsed = ActionExecuteFailureSchema.safeParse(value);
            return parsed.success ? parsed.data : null;
        } });
    const account = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if ((currentOutcome === 'offline-missing-key' || currentOutcome === 'online-missing-key')
                && path === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(JSON.parse(String(init?.body)), id => id === external.machine.id ? {
                    ...external.projectMachineRow(init), active: currentOutcome === 'online-missing-key',
                    presenceProtocolVersion: 1, installationMlDsa65PublicKey: undefined,
                } : null);
            }
            if (currentOutcome === 'offline-home-refusal'
                && path === bindExternalActionExecutionAuthorizationHttpPathV1('workflow.run.start')) {
                const { envelope } = externalActionExecutionAuthorizationRequestSchemaForActionV1('workflow.run.start')
                    .parse(JSON.parse(String(init?.body)));
                const { payload, statusCode } = projectExternalActionHttpError('target_unavailable', envelope.requestId,
                    undefined, undefined, undefined, { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' });
                return json(payload, statusCode);
            }
            const managedResponse = managedHome?.handle(path, init);
            if (managedResponse) return managedResponse;
            if (currentOutcome === 'not-admitted' && path === '/v1/actions/workflow.run.start') {
                return json(ExternalActionHttpErrorSchema.parse({ error: 'invalid_request', code: 'action_not_admitted' }), 500);
            }
            if ((currentOutcome === 'stop-before-issue' || currentOutcome === 'admission-unavailable')
                && path === bindExternalActionExecutionAuthorizationHttpPathV1('workflow.run.start')) {
                const request = JSON.parse(String(init?.body));
                startHeld.resolve(request.envelope.requestId);
                await releaseOriginal.promise;
                // An invalid Home authorization reply is rejected before Action dispatch.
                if (currentOutcome === 'admission-unavailable') return json({});
            }
            if (holdPlacementRefusal && path === bindExternalActionExecutionAuthorizationHttpPathV1('workflow.run.start')) {
                const { machineId } = externalActionExecutionAuthorizationRequestSchemaForActionV1('workflow.run.start')
                    .parse(JSON.parse(String(init?.body)));
                refusedPlacement = machineId;
                await releaseOriginal.promise;
                const failure = createPqAccountForeignMachineFailure();
                const { payload, statusCode } = projectExternalActionHttpError(failure.errorCode, undefined, undefined,
                    undefined, undefined, undefined, failure.failureCause);
                return json(payload, statusCode);
            }
            const handled = await external.handle(new URL(String(url)), init);
            if (handled) return handled;
            if (path === '/health') return json({});
            if (path === '/v1/features') return json({ features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {
                accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1' },
            } });
            if (path === `/v1/artifacts/${sharedWorkflowId}/access/grants`) return json(ArtifactAccessGrantsListResponseV1Schema.parse({
                artifactId: sharedWorkflowId, ownerAccountId: accountId, access: 'owner',
                grants: ['team-a', 'team-b'].map(teamId => ({ principal: { kind: 'team', teamId }, accessLevel: 'edit',
                    createdByAccountId: accountId, createdAt: 1, display: { name: teamId } })),
            }));
            if (loseFirstAnswer && path === '/v1/artifacts/repository-start-approval') {
                const request: ApprovalRequestV2 = { v: 2, status: outcome === 'approval_rejected' ? 'rejected' : 'canceled',
                    createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'system' }, requestedSurface: 'ui',
                    executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                        serverId: serverIdentityId, accountId, actionId: 'workflow.run.start', requestId: 'start-approval-request' },
                    actionId: 'workflow.run.start', actionArgs: dispatchedInput, summary: 'Start the Workflow',
                    ...(outcome === 'approval_rejected' ? { decision: { kind: 'reject', decidedAtMs: 2 } } : {}) };
                return json(projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({ id: 'repository-start-approval', title: null, isDecrypted: true,
                    header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 }, accountId)));
            }
            if (path === '/v1/teams/get') {
                const { teamId } = JSON.parse(String(init?.body));
                return json(teamSummaryFixture({ id: teamId, name: teamId, viewerRole: 'member' }));
            }
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return json(managedHome
                ? { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 }
                : { content: null, version: 0 });
            if (path === '/v1/account/encryption/currentness') return json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } });
            if (path !== '/v3/automations/runs/workflow-storage') return json({}, 404);
            const operation = JSON.parse(String(init?.body)) as Readonly<Record<string, unknown>>;
            if (operation.operation === 'get') reads++;
            try {
                const stored = await storageBoundary(operation);
                if (additive && operation.operation === 'get' && 'acceptedEnvelope' in stored) {
                    // The stored payload and recipient census have their own exact contracts.
                    return json({ ...stored, futureField: true, run: withAdditiveFields(stored.run) });
                }
                return json(stored);
            }
            catch (error) {
                if (error instanceof Error && 'code' in error && error.code === 'run_not_found') {
                    if (holdFirstMissingRead && reads === 1) await firstMissingRead.promise;
                    return json({ error: 'run_not_found' }, 404);
                }
                throw error;
            }
        } });
    disposals.push(account.dispose);
    const owner = createWorkflowAccountRunActionOwner({
        storage: { execute: storageBoundary }, resolveAccountId: async () => accountId,
        definitions: { get: async ({ definitionId }) => {
            if (!additive || definitionId !== sharedWorkflowId) throw new Error('unexpected_saved_workflow');
            return { definitionId, revision, definition, metadata: undefined };
        } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: resolveAbsolutePath,
        randomBytes: () => { throw new Error('plain_has_no_keys'); },
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    const priorId = '33333333-3333-4333-8333-333333333333';
    let priorDetail: ReturnType<typeof WorkflowRunGetResultV1Schema.parse> | null = null;
    let admittedRunId = runId;
    let source: Parameters<typeof WorkflowRunStartRequestV1Schema.parse>[0] = {
        runId, source: { kind: 'inline', definition, ...(additive ? { sourceArtifactId: sharedWorkflowId } : {}) },
    };
    if (anotherRound) {
        const priorDefinition = { ...definition, blocks: [...definition.blocks], inputs: [
            { name: 'participants', valueType: 'json' as const, required: true },
            { name: 'previousRoundContext', valueType: 'json' as const, required: false },
        ] };
        await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId: priorId,
            source: { kind: 'inline', definition: priorDefinition }, inputs: { participants: ['retained-participant'] } }), context });
        const prior = entries.get(priorId)!;
        entries.set(priorId, { ...prior, run: { ...prior.run, state: 'succeeded' } });
        const opened = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId: priorId }, context }));
        priorDetail = opened;
        if (!opened.acceptedContext) throw new Error('prior_context_unavailable');
        const prepared = prepareWorkflowRunStartV1({ definition: priorDefinition, acceptedContext: opened.acceptedContext,
            replay: { runId: priorId, intent: 'another_round' } });
        source = { runId, source: prepared.source, inputs: prepared.inputs };
        admissions = 0;
    }
    const input = WorkflowRunStartRequestV1Schema.parse(source);
    let dispatchedInput: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse> | null = null;
    dispatch = async (request) => {
        dispatches++;
        const actual = WorkflowRunStartRequestV1Schema.parse(request);
        dispatchedInput = actual;
        if (loseFirstAnswer && dispatches === 1) throw new Error('Start response lost before approval');
        if (currentOutcome === 'managed-computer') {
            admissions++;
            return WorkflowRunStartResultV1Schema.parse({ admission: 'created', run: createWorkflowRunSummaryFixture({
                id: actual.runId, ownerAccountId: accountId, machineId: 'machine-a', state: 'queued', origin: { kind: 'direct' },
            }) });
        }
        if (inlineRound) admittedRunId = actual.runId;
        if (currentOutcome === 'stop-after-issue' || currentOutcome === 'stop-unreachable') {
            startHeld.resolve(actual.runId);
            await releaseOriginal.promise;
            return owner.execute({ actionId: 'workflow.run.start', input: actual, context });
        }
        if (currentOutcome === 'approval' || (loseFirstAnswer && currentOutcome.startsWith('approval_'))) {
            return { kind: 'approval_request_created', artifactId: 'repository-start-approval', actionId: 'workflow.run.start' };
        }
        if (currentOutcome === 'approval_canceled' || currentOutcome === 'approval_rejected') {
            return { ok: false, errorCode: currentOutcome, error: currentOutcome };
        }
        if (currentOutcome === 'refused') return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable',
            details: { reason: 'account_role_overrides_unavailable' } };
        if (currentOutcome === 'not-sent') return { ok: false, errorCode: 'target_unavailable', error: 'offline before dispatch' };
        if (currentOutcome === 'delayed') {
            if (dispatches === 1) {
                original = releaseOriginal.promise.then(() => owner.execute({ actionId: 'workflow.run.start', input: actual, context }));
                throw new Error('Start response lost before delayed delivery');
            }
            return owner.execute({ actionId: 'workflow.run.start', input: actual, context });
        }
        if (currentOutcome === 'additive-start' || currentOutcome === 'additive-recovery') {
            const result = await owner.execute({ actionId: 'workflow.run.start', input: actual, context });
            expect(result).toMatchObject({ admission: 'created', run: { id: admittedRunId } });
            if (currentOutcome === 'additive-start') return withAdditiveFields(result);
        }
        if (currentOutcome === 'admitted') {
            await expect(owner.execute({ actionId: 'workflow.run.start', input: actual, context })).resolves.toMatchObject({ admission: 'created', run: { id: admittedRunId } });
        }
        throw new Error('Start response lost after dispatch');
    };
    const opened = vi.fn<(result: WorkflowRunStartResultV1) => void>();
    let pending: Promise<unknown> | undefined;
    let state = 'idle';
    let pendingRunId: string | null = null;
    let modals: ReturnType<typeof useModal>['state']['modals'] = [];
    const { runId: _fixtureRunId, ...freshInput } = input;
    const startInput = outcome.startsWith('stop-') ? freshInput : input;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('missing_workflow_account_scope');
    const Host = () => {
        modals = useModal().state.modals;
        const controller = useWorkflowRunNowController();
        const inline = useWorkflowInlineRunControls({ run: priorDetail?.run ?? createWorkflowRunSummaryFixture({ id: runId }),
            definition: null, acceptedContext: null, supportsAnotherRound: inlineRound, accountLifetime: lifetime, canEdit: true,
            onStarted: result => { opened(result); } });
        const start = inlineRound ? inline.start : controller;
        pendingRunId = start.pendingRunId;
        state = start.stateFor(start.pendingRunId ?? admittedRunId);
        return <WorkflowRunComposer inputs={[]} definition={definition} values={{}} onChangeValues={() => {}} onCancel={() => {}}
            pending={state === 'submitting' || state === 'reconciling'}
            reconciling={state === 'reconciling'}
            startProblem={start.refusal}
            pendingApproval={start.pendingApproval}
            pendingStop={start.pendingStop}
            onRun={() => { pending = inlineRound ? inline.anotherRound?.()
                : controller.runNow({ ...startInput, project: context.externalActionTarget.project, refusal: 'inline' }).then(result => { if (result) opened(result); }); }} />;
    };
    const panelProps = {
        popoverBoundaryRef: React.createRef() as NewSessionSimplePanelProps['popoverBoundaryRef'], headerHeight: 0, safeAreaTop: 0, safeAreaBottom: 0,
        newSessionTopPadding: 0, newSessionSidePadding: 0, newSessionBottomPadding: 0, containerStyle: {},
        promptStore: createNewSessionPromptStore('Keep this brief'), setSessionPrompt: () => {},
        handleCreateSession: () => {}, canCreate: true, isCreating: false,
        emptyAutocompleteKinds: [], emptyAutocompleteSuggestions: async () => [],
        agentType: 'codex', handleAgentClick: undefined, permissionMode: 'default',
        handlePermissionModeChange: undefined, modelMode: 'default', setModelMode: undefined,
        modelOptions: [], connectionStatus: undefined, machineName: undefined,
        selectedMachineId: 'machine-a', selectedPath: '/repo', targetServerId: account.serverId,
        selectedProfileId: null, showResumePicker: false, resumeSessionId: null,
        isResumeSupportChecking: false,
    } satisfies NewSessionSimplePanelProps;
    let workflowChip: ReturnType<typeof useNewSessionWorkflowStart>['chip'] | undefined;
    let acquisition: ManagedMachineAcquisitionDraft | null = null;
    let useManagedPlacement = managedHome !== null;
    let selectedMachineId: string | null = null;
    const NewSessionHost = () => {
        const workflow = useNewSessionWorkflowStart({ panelProps: managedHome && useManagedPlacement ? { ...panelProps, selectedMachineId,
            managedMachineDraft: { selection: managedHome.draft, acquisition, onAcquisitionChange: next => { acquisition = next; },
                select: () => {}, retryInstallation: () => {}, progress: { kind: 'idle' } },
        } : panelProps, prompt: 'Keep this brief' });
        workflowChip = workflow.chip;
        return workflow.composer;
    };
    let mount = 0;
    const renderHost = () => <ModalProvider>{newSession ? <NewSessionHost key={mount} /> : <Host key={mount} />}</ModalProvider>;
    const screen = await renderScreen(renderHost());
    disposals.push(screen.unmount);
    return { screen, opened, owner, input, context, account, readState: () => state, readModals: () => modals,
        counts: () => ({ admissions, reads, dispatches }), pending: () => pending, admittedRunId: () => admittedRunId,
        heldStart: startHeld.promise, pendingRunId: () => pendingRunId, stopInputs, cancelledRunId: () => cancelledRunId,
        getNotice: (id: string) => readPresentationNotices().find(notice => notice.key === `workflow-run-cancel:${id}`),
        recoverHomeForNewStart: () => { currentOutcome = 'stop-after-issue'; },
        dispatchedInput: () => dispatchedInput,
        managedHome,
        delayPlacementRefusal: () => { holdPlacementRefusal = true; },
        refusedPlacement: () => refusedPlacement,
        showPlacement: async (managed: boolean, enrolledMachineId: string | null = null) => {
            useManagedPlacement = managed;
            selectedMachineId = enrolledMachineId;
            await screen.update(renderHost());
        },
        acquisition: () => acquisition,
        remount: async () => { mount++; await screen.update(renderHost()); },
        recoverTransport: () => { currentOutcome = 'admitted'; },
        finishOriginal: async () => { releaseOriginal.resolve(); return original; },
        releaseFirstMissingRead: () => firstMissingRead.resolve(),
        selectNewSessionWorkflow: async (selection?: WorkflowStartSelection) => {
            const content = workflowChip?.collapsedContentPopover?.renderContent;
            if (typeof content !== 'function') throw new Error('Workflow picker content is missing');
            const node = content({ requestClose: () => {}, maxHeight: 420 });
            if (!React.isValidElement<{ onSelect: (selection: WorkflowStartSelection) => void }>(node)) throw new Error('Workflow picker is missing');
            if (selection) {
                await act(async () => node.props.onSelect(selection));
                return;
            }
            const picker = await renderScreen(node);
            disposals.push(picker.unmount);
            await picker.pressByTestIdAsync('workflow-choice:builtin:plan-with-a-panel');
        } };
}

function createManagedComputerHttpBoundary(homeId: string) {
    const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Box', choices: {} };
    const preset = { id: 'box', homeId, revision: 1, owner: { kind: 'account' as const, accountId }, contentEncryptionMode: 'plain' as const,
        launch, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } };
    const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Box', launch } };
    const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
        selection: { kind: 'preset', homeId, id: preset.id, revision: preset.revision },
        presetContentOverride: { content }, presetOrigin: { ...managedMachinePresetOrigin(preset), name: 'Box' } });
    const rows = new Map<string, ManagedOpaquePresetMachineV1>();
    const removals: string[] = [];
    const reads: string[] = [];
    return {
        draft, rows, removals, reads,
        change(requestId: string, patch: Partial<ManagedOpaquePresetMachineV1>) {
            const row = rows.get(requestId);
            if (!row) throw new Error('Missing admitted computer');
            rows.set(requestId, { ...row, ...patch });
            return row.id;
        },
        handle(path: string, init?: RequestInit) {
            if (!path.startsWith('/v1/machines/managed/')) return;
            const body = JSON.parse(String(init?.body));
            const byId = (id: string) => [...rows.values()].find(machine => machine.id === id);
            if (path === '/v1/machines/managed/controller/admit') {
                const requestId = body.requestId as string;
                let machine = rows.get(requestId);
                const replayed = Boolean(machine);
                if (!machine) {
                    expect([...rows.values()].map(row => row.allocation)).toEqual(removals.map(() => 'confirmed-absent'));
                    machine = { id: `computer-${rows.size + 1}`, homeId, custodianAccountId: accountId,
                        preset: { id: preset.id, revision: preset.revision, contentEncryptionMode: 'plain' },
                        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
                        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, homeCreation: { pending: true } };
                    rows.set(requestId, machine);
                }
                return Response.json({ machine, presetContent: { content, recipients: [] }, replayed });
            }
            if (path === '/v1/machines/managed/actions/get') {
                const machine = body.managedId ? byId(body.managedId) : rows.get(body.creationRequestId);
                if (!machine) return Response.json({ code: 'managed_not_found' }, { status: 404 });
                reads.push(machine.id);
                return Response.json({ machine, presetContent: { content, recipientEnvelope: null } });
            }
            if (path === '/v1/machines/managed/actions/birth.get') return Response.json({ source: null });
            if (path === '/v1/machines/managed/controller/admit-control') {
                expect(body.action).toBe('machines.managed.delete');
                const entry = [...rows.entries()].find(([, machine]) => machine.id === body.input.managedId);
                if (!entry) throw new Error('Cannot remove a missing computer');
                const [requestId, old] = entry;
                removals.push(old.id);
                const machine = { ...old, allocation: 'confirmed-absent' as const, creationState: 'canceled' as const,
                    desired: 'delete' as const, homeCreation: {} };
                rows.set(requestId, machine);
                return Response.json({ machine, presetContent: { content, recipients: [] }, replayed: false });
            }
            throw new Error(`Unexpected managed computer route: ${path}`);
        },
    };
}

it('resumes a pending New Workflow computer after reload and replaces it on Retry only after removal', async () => {
    const h = await harness('managed-computer', false, false, false, true);
    const home = h.managedHome!;
    const start = () => h.screen.pressByTestIdAsync('workflow-run-inputs-run');
    const select = async () => {
        await h.selectNewSessionWorkflow();
        await vi.waitFor(() => expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
    };
    const change = async (requestId: string, patch: Partial<ManagedOpaquePresetMachineV1>) => {
        const managedId = home.change(requestId, patch);
        await act(async () => publishHomeAccountChange(h.account.serverId, undefined,
            { source: 'socket', managedMachineChangedIds: [managedId] }));
    };
    await select();
    await start();
    await vi.waitFor(() => expect(home.reads).toContain('computer-1'));
    const original = h.acquisition()!;
    expect(original).toMatchObject({ managedId: 'computer-1' });
    await h.remount();
    await select();
    const seenBeforeReload = home.reads.length;
    await start();
    await vi.waitFor(() => expect(home.reads.length).toBeGreaterThan(seenBeforeReload));
    expect([...home.rows.keys()]).toEqual([original.requestId]);
    expect(h.acquisition()).toEqual(original);
    await change(original.requestId, { homeCreation: { errorCode: 'credential_unavailable' } });
    const retry = 'pendingMessages.managedRun.retry';
    await vi.waitFor(() => expect(h.screen.findByTestId(retry)).not.toBeNull());
    await h.screen.pressByTestIdAsync(retry);
    await vi.waitFor(() => expect(home.removals).toEqual(['computer-1']));
    await vi.waitFor(() => expect(home.reads).toContain('computer-2'));
    const replacement = h.acquisition()!;
    expect(replacement).toMatchObject({ managedId: 'computer-2' });
    expect([...home.rows.keys()]).toEqual([original.requestId, replacement.requestId]);
    await change(replacement.requestId, { enrolledMachineId: 'machine-a', homeCreation: {} });
    await vi.waitFor(() => expect(h.counts()).toMatchObject({ dispatches: 1, admissions: 1 }));
    expect(h.dispatchedInput()).toMatchObject({ managedCreation: { managedId: 'computer-2' } });
});

it.each([false, true])('keeps a late placement refusal only for the submitted choice (same managed choice: %s)', async (samePlacement) => {
    const h = await harness('managed-computer', false, false, false, true);
    const start = 'workflow-run-inputs-run';
    if (!samePlacement) await h.showPlacement(false);
    await h.selectNewSessionWorkflow();
    await vi.waitFor(() => expect(h.screen.findByTestId(start)?.props.disabled).toBe(false));
    h.delayPlacementRefusal();
    await h.screen.pressByTestIdAsync(start);
    if (samePlacement) {
        await vi.waitFor(() => expect(h.managedHome!.reads).toContain('computer-1'));
        const managedId = h.managedHome!.change(h.acquisition()!.requestId, { enrolledMachineId: 'machine-a', homeCreation: {} });
        await act(async () => publishHomeAccountChange(h.account.serverId, undefined,
            { source: 'socket', managedMachineChangedIds: [managedId] }));
    }
    await vi.waitFor(() => expect(h.refusedPlacement()).toBe('machine-a'));
    await h.showPlacement(true, samePlacement ? 'machine-a' : null);
    await act(async () => { await h.finishOriginal(); });
    await vi.waitFor(() => expect(h.screen.findByTestId(start)?.props.disabled).toBe(false));
    const details = 'workflow-run-inputs-start-problem-details';
    if (samePlacement) {
        await vi.waitFor(() => expect(h.screen.findByTestId(details)).not.toBeNull());
        await h.screen.pressByTestIdAsync(details);
        expect(h.screen.getTextContent()).toContain('pq_account_foreign_machine');
    } else {
        expect(h.screen.findByTestId(details)).toBeNull();
    }
    expect(h.screen.findByType(WorkflowRunComposer).props.values.request).toBe('Keep this brief');
    expect(h.counts()).toMatchObject({ dispatches: 0, admissions: 0 });
});

it('opens the returned approval without treating it as a Run admission', async () => {
    const h = await harness('approval');
    await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
    await vi.waitFor(() => {
        expect(h.readModals()).toContainEqual(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'approvals.in-place.modal' }),
            props: expect.objectContaining({ artifactId: 'repository-start-approval' }),
        }));
    });
    expect(h.readState()).toBe('submitting');
    expect(h.opened).not.toHaveBeenCalled();
    expect(h.counts()).toMatchObject({ dispatches: 1, admissions: 0 });
});

it('lets the requester reopen the exact pending Start after closing the review', async () => {
    const h = await harness('approval');
    await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
    const review = () => h.readModals().filter(modal => modal.type === 'custom').find(modal =>
        'visible' in modal && modal.visible === true && modal.chrome?.testID === 'approvals.in-place.modal');
    await vi.waitFor(() => expect(review()).toBeDefined());
    const first = review()!;
    await vi.waitFor(() => expect(h.screen.findByTestId('modal-card-close')).not.toBeNull());
    await h.screen.pressByTestIdAsync('modal-card-close');
    await vi.waitFor(() => expect(h.screen.findByTestId('workflow-run-inputs-approval.open')).not.toBeNull());
    expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
    await h.screen.pressByTestIdAsync('workflow-run-inputs-approval.open');
    await vi.waitFor(() => {
        expect(review()).toBeDefined();
        expect(review()?.id).not.toBe(first.id);
        expect(review()?.props).toMatchObject({ artifactId: 'repository-start-approval' });
    });
    expect(h.screen.findByTestId('workflow-run-inputs-approval.open')).toBeNull();
    expect(h.counts()).toMatchObject({ dispatches: 1, admissions: 0 });
});

it.each([
    ['approval_canceled', false], ['approval_rejected', false],
    ['approval_canceled', true], ['approval_rejected', true],
] as const)('settles %s without a technical failure and enables a fresh Start (first answer lost: %s)', async (outcome, firstAnswerLost) => {
    const h = await harness(outcome, false, false, false, false, firstAnswerLost);
    await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
    await act(async () => { await h.pending(); });
    expect(h.screen.findByTestId('workflow-run-inputs-start-problem-details')).toBeNull();
    if (outcome === 'approval_canceled') {
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')).toBeNull();
    } else {
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children)
            .toBe('approvals.status.rejected');
    }
    expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
    await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
    await act(async () => { await h.pending(); });
    expect(h.counts()).toMatchObject({ dispatches: firstAnswerLost ? 3 : 2, admissions: 0 });
});

describe('Stop while Run now waits for admission', () => {
    const stopTestId = (id: string) => `workflow-runs:now:starting-computer:${id}:stop`;
    const pressStart = async (h: Awaited<ReturnType<typeof harness>>) => {
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await h.heldStart;
    };

    it('withdraws a Start held before effect issuance and permits a fresh Run', async () => {
        const h = await harness('stop-before-issue');
        await pressStart(h);
        expect(h.pendingRunId()).toBeTruthy();
        await h.screen.pressByTestIdAsync(stopTestId(h.pendingRunId()!));
        await act(async () => { await h.finishOriginal(); await h.pending(); });
        expect(h.counts()).toMatchObject({ dispatches: 0, admissions: 0 });
        expect(h.stopInputs).toEqual([]);
        expect(h.opened).not.toHaveBeenCalled();
        h.recoverHomeForNewStart();
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.counts()).toMatchObject({ dispatches: 1, admissions: 1 });
        expect(h.opened).toHaveBeenCalledOnce();
    });

    it('cancels the exact Run when admission wins and coalesces repeated Stop presses', async () => {
        const h = await harness('stop-after-issue');
        await pressStart(h);
        const id = await h.heldStart;
        const stop = h.screen.findByTestId(stopTestId(id));
        expect(stop).toBeDefined();
        await act(async () => {
            stop!.props.onPress();
            stop!.props.onPress();
            expect(h.stopInputs).toEqual([]);
            await h.finishOriginal();
            await h.pending();
        });
        expect(h.stopInputs).toEqual([id]);
        expect(h.cancelledRunId()).toBe(id);
        expect(h.opened).not.toHaveBeenCalled();
        expect(h.counts()).toMatchObject({ dispatches: 1, admissions: 1 });
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.opened.mock.calls[0]?.[0].run.id).not.toBe(id);
        expect(h.counts()).toMatchObject({ dispatches: 2, admissions: 2 });
    });

    it('surfaces an unreachable Home during Stop and retries Stop without starting again', async () => {
        const h = await harness('stop-unreachable');
        await pressStart(h);
        const id = await h.heldStart;
        await h.screen.pressByTestIdAsync(stopTestId(id));
        await act(async () => { await h.finishOriginal(); await h.pending(); });
        expect(h.cancelledRunId()).toBeNull();
        expect(h.getNotice(id)).toMatchObject({ severity: 'error' });
        expect(h.opened).not.toHaveBeenCalled();
        h.recoverHomeForNewStart();
        await h.screen.pressByTestIdAsync(stopTestId(id));
        await vi.waitFor(() => expect(h.cancelledRunId()).toBe(id));
        expect(h.counts()).toMatchObject({ dispatches: 1, admissions: 1 });
    });
});

describe('Run start response-loss through the real composer, authenticated HTTP and Account owner', () => {
    it('sends and retries the Team chosen for a saved Workflow in New Session', async () => {
        const h = await harness('unknown', false, false, false, true);
        const source = { kind: 'saved', definitionId: sharedWorkflowId, revision: { headerVersion: 1, bodyVersion: 1 } } as const;
        await h.selectNewSessionWorkflow({ id: sharedWorkflowId, name: 'Shared Workflow', description: '', definition, source });
        const visibility = 'workflow-run-inputs-visibility-chip';
        const start = 'workflow-run-inputs-run';
        await vi.waitFor(() => expect(h.screen.findByTestId(visibility)).not.toBeNull());
        expect(h.screen.findByTestId(start)?.props.disabled).toBe(true);
        await h.screen.pressByTestIdAsync(visibility);
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const menu = h.screen.root.findByType(DropdownMenu);
        expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual(['team-a', 'team-b']);
        await act(async () => menu.props.onSelect('team-b'));
        await vi.waitFor(() => expect(h.screen.findByTestId(start)?.props.disabled).toBe(false));
        await h.screen.pressByTestIdAsync(start);
        await vi.waitFor(() => expect(h.counts().dispatches).toBeGreaterThan(0));
        const submitted = h.dispatchedInput();
        expect(submitted?.source).toEqual({ ...source, visibleTeamId: 'team-b' });
        await vi.waitFor(() => expect(h.screen.root.findByType(WorkflowRunComposer).props.retainedRequest?.unresolved).toBe(true));
        const dispatches = h.counts().dispatches;
        await h.screen.pressByTestIdAsync(start);
        await vi.waitFor(() => expect(h.counts().dispatches).toBeGreaterThan(dispatches));
        expect(h.dispatchedInput()).toEqual(submitted);
    });

    it('offers Stop in New Session only for the Workflow whose start is unconfirmed', async () => {
        const h = await harness('unknown', false, false, false, true);
        const start = 'workflow-run-inputs-run';
        await h.selectNewSessionWorkflow();
        await vi.waitFor(() => expect(h.screen.findByTestId(start)?.props.disabled).toBe(false));
        await h.screen.pressByTestIdAsync(start);
        await vi.waitFor(() => expect(h.screen.root.findByType(WorkflowRunComposer).props.retainedRequest?.unresolved).toBe(true));
        const stop = `workflow-runs:now:starting-computer:${h.dispatchedInput()!.runId}:stop`;
        expect(h.screen.findByTestId(stop)).not.toBeNull();
        await h.selectNewSessionWorkflow({ id: 'another', name: 'Another Workflow', description: '', definition,
            source: { kind: 'saved', definitionId: 'another', revision: { headerVersion: 1, bodyVersion: 1 } } });
        expect(h.screen.findByTestId(stop)).toBeNull();
    });

    it('retains typed Start diagnostics through the New Session workflow entry', async () => {
        const h = await harness('refused', false, false, false, true);
        await h.selectNewSessionWorkflow();
        await vi.waitFor(() => expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(h.counts().dispatches).toBe(1));
        await vi.waitFor(() => expect(h.screen.findByTestId('workflow-run-inputs-start-problem-details')).not.toBeNull());
        await h.screen.pressByTestIdAsync('workflow-run-inputs-start-problem-details');
        expect(h.screen.getTextContent()).toContain('content_unavailable');
        expect(h.screen.getTextContent()).toContain('account_role_overrides_unavailable');
        expect(h.counts()).toMatchObject({ admissions: 0, reads: 0, dispatches: 1 });
    });

    it('keeps the typed refusal from authenticated Start through the controller to Technical details', async () => {
        const h = await harness('refused');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await h.pending();
        await h.screen.pressByTestIdAsync('workflow-run-inputs-start-problem-details');
        expect(h.screen.getTextContent()).toContain('content_unavailable');
        expect(h.screen.getTextContent()).toContain('account_role_overrides_unavailable');
        expect(h.counts()).toMatchObject({ admissions: 0, reads: 0, dispatches: 1 });
        expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
    });

    it('opens inline continuation detail only on press and reconciles one ordinary new Run', async () => {
        const h = await harness('admitted', false, true, true);
        expect(h.counts()).toMatchObject({ reads: 0, dispatches: 0 });
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.opened).toHaveBeenCalledWith(expect.objectContaining({ admission: 'existing' }));
        expect(h.counts()).toMatchObject({ admissions: 1, dispatches: 1 });
        expect(h.dispatchedInput()).toMatchObject({ ...h.input, runId: h.admittedRunId() });
        const opened = await h.owner.execute({ actionId: 'workflow.run.get', input: { runId: h.admittedRunId() }, context: h.context });
        expect(opened).toMatchObject({ acceptedContext: { inputs: { participants: ['retained-participant'],
            previousRoundContext: { runId: '33333333-3333-4333-8333-333333333333', state: 'succeeded', outcomes: [] } } } });
    });
    it('rejoins Another round after commit-before-ACK with accepted participants and prior context', async () => {
        const h = await harness('admitted', false, true);
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        await vi.waitFor(() => expect(h.opened).toHaveBeenCalledWith(expect.objectContaining({ admission: 'existing' })));
        const opened = await h.owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: h.context });
        expect(opened).toMatchObject({ acceptedContext: { inputs: {
            participants: ['retained-participant'],
            previousRoundContext: { runId: '33333333-3333-4333-8333-333333333333', state: 'succeeded', outcomes: [] },
        } } });
        expect(h.counts().admissions).toBe(1);
        expect(h.counts().dispatches).toBe(1);
        expect(h.readModals()).toEqual([]);
    });

    it.each([
        { outcome: 'additive-start', admission: 'created', reads: 0 },
        { outcome: 'additive-recovery', admission: 'existing', reads: 1 },
    ] as const)('opens a saved Workflow Run from the $outcome reply', async ({ outcome, admission, reads }) => {
        const h = await harness(outcome);
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.counts()).toEqual({ admissions: 1, dispatches: 1, reads });
        expect(h.opened).toHaveBeenCalledWith(expect.objectContaining({ admission, run: expect.objectContaining({ id: runId }) }));
    });

    it('opens the admitted Run after the Start response is lost, without a failure or second start', async () => {
        const h = await harness('admitted');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.counts().admissions).toBe(1);
        await vi.waitFor(() => expect(h.opened).toHaveBeenCalledWith(expect.objectContaining({ admission: 'existing', run: expect.objectContaining({ id: runId }) })));
        expect(h.readModals()).toEqual([]);
        expect(h.counts()).toMatchObject({ admissions: 1 });
        expect(h.counts().dispatches).toBe(1);
        // A deliberate retry with the same admission identity rejoins at the real owner.
        await expect(h.owner.execute({ actionId: 'workflow.run.start', input: h.input, context: h.context })).resolves.toMatchObject({ admission: 'existing' });
        expect(h.counts().admissions).toBe(1);
    });
    it.each(['offline-missing-key', 'offline-home-refusal'] as const)(
        'names the offline computer when Start receives %s',
        async outcome => {
            const h = await harness(outcome);
            await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
            await act(async () => { await h.pending(); });
            expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('errors.machineNotAnsweringNamed(machine=tester.local)');
            await h.screen.pressByTestIdAsync('workflow-run-inputs-start-problem-details');
            expect(h.screen.getTextContent()).toContain('target_unavailable');
            expect(h.screen.getTextContent()).toContain('machine_offline');
            expect(h.counts()).toEqual({ admissions: 0, reads: 0, dispatches: 0 });
        },
    );

    it('keeps the private-content reason when the online computer is missing its installation key', async () => {
        const h = await harness('online-missing-key');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('workflows.contentUnavailable');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-start-problem-details');
        expect(h.screen.getTextContent()).toContain('content_unavailable');
        expect(h.counts()).toEqual({ admissions: 0, reads: 0, dispatches: 0 });
    });

    it('keeps a confirmed not-sent refusal in the composer with its reason and retry available', async () => {
        const h = await harness('not-sent');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.opened).not.toHaveBeenCalled();
        // 04 §4.8: a known refusal stays in the review, never a system alert.
        expect(h.readModals()).toEqual([]);
        await vi.waitFor(() => expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children)
            .toBe('tester.local: workflows.problem.targetUnavailable'));
        expect(h.readState()).toBe('idle');
        expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        expect(h.counts()).toEqual({ admissions: 0, reads: 0, dispatches: 1 });
    });
    it('offers to cancel the pending request and keeps a refusal in the sheet without offering to Stop a Run', async () => {
        const h = await harness('admission-unavailable');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await h.heldStart;
        const cancelTestId = `workflow-runs:now:starting-computer:${h.pendingRunId()}:stop`;
        try {
            expect(h.screen.findByTestId(cancelTestId)?.props.accessibilityLabel).toBe('approvals.cancelRequest');
        } finally {
            await act(async () => { await h.finishOriginal(); await h.pending(); });
        }
        expect(h.screen.findByTestId(cancelTestId)).toBeNull();
        expect(h.opened).not.toHaveBeenCalled();
        expect(h.readModals()).toEqual([]);
        expect(h.readState()).toBe('idle');
        expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('session.startFailure.cause.admission_unavailable');
        expect(h.screen.findAll((node) => node.props.children === 'admission_unavailable')).toHaveLength(0);
        await h.screen.pressByTestIdAsync('workflow-run-inputs-start-problem-details');
        expect(h.screen.findAll((node) => node.props.children === 'admission_unavailable').length).toBeGreaterThan(0);
        expect(h.counts()).toEqual({ admissions: 0, reads: 0, dispatches: 0 });
    });

    it('does not reconcile or dispatch after a known not-admitted response', async () => {
        const h = await harness('not-admitted');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.opened).not.toHaveBeenCalled();
        expect(h.readModals()).toEqual([]);
        expect(h.readState()).toBe('idle');
        expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('ui.pluginUi.actionFailed errors.tryAgain');
        expect(h.counts()).toEqual({ admissions: 0, reads: 0, dispatches: 0 });
    });
    it('rejoins an absent Start and a delayed original consumes the same canonical admission', async () => {
        const h = await harness('delayed', true);
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await vi.waitFor(() => expect(h.readState()).toBe('reconciling'));
        await vi.waitFor(() => expect(h.counts().reads).toBe(1));
        await act(async () => {});
        expect(h.readModals()).toEqual([]);
        expect(h.opened).not.toHaveBeenCalled();
        expect(h.screen.findHostByTestId('workflow-run-inputs-run')?.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
        expect(h.screen.findHostByTestId('workflow-run-inputs-reconciling')).not.toBeNull();
        await act(async () => { h.releaseFirstMissingRead(); await h.pending(); });
        await vi.waitFor(() => expect(h.opened).toHaveBeenCalled());
        await expect(h.finishOriginal()).resolves.toMatchObject({ admission: 'existing', run: { id: runId } });
        expect(h.counts()).toEqual({ admissions: 1, reads: 1, dispatches: 2 });
    });
    it('returns an unknown outcome to the composer with recovery enabled when the rejoin is also lost', async () => {
        const h = await harness('unknown');
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.readState()).toBe('idle');
        expect(h.opened).not.toHaveBeenCalled();
        expect(h.screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('workflows.problem.unanswered');
        expect(h.counts()).toEqual({ admissions: 0, reads: 1, dispatches: 2 });
    });
    it('reopens inline Another round with the same reviewed request after unmount and lost rejoin', async () => {
        const h = await harness('unknown', false, true, true);
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        const original = h.dispatchedInput();
        if (original === null) throw new Error('Expected the reviewed Another round request');
        expect(h.counts()).toMatchObject({ admissions: 0, dispatches: 2 });
        await h.remount();
        expect(h.screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('workflows.problem.unanswered');
        h.recoverTransport();
        await h.screen.pressByTestIdAsync('workflow-run-inputs-run');
        await act(async () => { await h.pending(); });
        expect(h.dispatchedInput()).toEqual(original);
        expect(h.counts()).toMatchObject({ admissions: 1, dispatches: 3 });
        expect(h.opened).toHaveBeenCalledWith(expect.objectContaining({ admission: 'existing', run: expect.objectContaining({ id: original.runId }) }));
        const opened = await h.owner.execute({ actionId: 'workflow.run.get', input: { runId: original.runId }, context: h.context });
        expect(opened).toMatchObject({ acceptedContext: { inputs: { participants: ['retained-participant'],
            previousRoundContext: { runId: '33333333-3333-4333-8333-333333333333', state: 'succeeded', outcomes: [] } } } });
    });
});
