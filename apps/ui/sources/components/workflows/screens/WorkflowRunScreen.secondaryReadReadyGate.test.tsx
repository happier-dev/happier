import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { WorkflowRunGetResultV1Schema, type WorkflowInvocationGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import {
    WorkflowFinalResultV1Schema,
    WorkflowInvocationDetailV1Schema,
    WorkflowProgressEnvelopeV1Schema,
    type WorkflowProgressEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowFinalResultStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { WorkflowRunContent } from '../run/WorkflowRunContent';
import { WorkflowRunScreen } from './WorkflowRunScreen';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { ModalProvider } from '@/modal';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import {
    createWorkflowDefinitionFixture,
    createWorkflowInvocationIndexFixture as createInvocationFixture,
    createWorkflowRunSummaryFixture as createRunFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import {
    configureConnectedServerSocketBoundary,
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { renderScreen as renderTestScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in Run screen test'); },
}));

type WorkflowRunContentProps = React.ComponentProps<typeof WorkflowRunContent>;

const RUN_A_ID = '11111111-1111-4111-8111-111111111111';
const RUN_B_ID = '22222222-2222-4222-8222-222222222222';
const ROOT_A_ID = '33333333-3333-4333-8333-333333333333';
const FAILED_A_ID = '44444444-4444-4444-8444-444444444444';
const ROOT_B_ID = '55555555-5555-4555-8555-555555555555';
const FAILED_B_ID = '66666666-6666-4666-8666-666666666666';

const routerSpy = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }));
const routeState = vi.hoisted((): { runId: string; invocationId?: string; serverId?: string } => ({ runId: '11111111-1111-4111-8111-111111111111' }));
const workspaceRoute = vi.hoisted(() => ({ pathname: '/' }));
const platformViewport = vi.hoisted(() => ({ width: 390, height: 900, scale: 1, fontScale: 1 }));
const appliedRuntime = vi.hoisted(() => ({ serverId: 'server-a', serverUrl: 'https://server-a', generation: 0 }));

const detailActions = vi.hoisted(() => ({
    markFailureSeen: vi.fn(),
    getRun: vi.fn(),
    listRuns: vi.fn(),
    listInvocations: vi.fn(),
    getInvocation: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Dimensions: { get: () => platformViewport } });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: routerSpy, pathname: () => workspaceRoute.pathname, params: () => ({ ...routeState }) }).module;
});
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const DEFINITION = createWorkflowDefinitionFixture({
    blocks: [
        {
            kind: 'step',
            id: 'analyze',
            document: { text: 'Analyze the repository', references: [], attachments: [] },
            input: [],
            result: { kind: 'text' },
        },
    ],
});

const ACCEPTED_CONTEXT = {
    startedBy: 'user' as const,
    source: { kind: 'inline' as const },
    inputs: {},
    machineId: 'machine-1',
    executionTarget: { kind: 'detached_run' as const },
    materializedLeaves: [],
    frozenChildren: {},
    workspaceTarget: {
        project: { machineId: 'machine-1', directory: '/Users/me/project', checkoutRootPath: '/Users/me/project' },
    },
    origin: { kind: 'direct' as const },
};

let servedHomeId = 'server-a';
let accountConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let restorePopoverGlobals: (() => void) | undefined;
let observedRunScreen: Awaited<ReturnType<typeof renderTestScreen>> | null = null;
const storedRunDetails = new Map<string, Record<string, unknown>>();

function readContentProps(): WorkflowRunContentProps | null {
    const content = observedRunScreen?.findAllByType(WorkflowRunContent)[0];
    return content ? (content.props as WorkflowRunContentProps) : null;
}

function fixtureRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a fixture object');
    return value as Record<string, unknown>;
}

function runKeyCensus(runId: string, canEdit = true, ownerAccountId = 'account-a') {
    return WorkflowRunRecipientCensusResponseV1Schema.parse({
        runId,
        ownerAccountId,
        access: canEdit ? 'owner' : 'view',
        encryptionMode: 'plain',
        visibleTeamId: null,
        dataEncryptionKey: null,
        callerDataEncryptionKey: null,
        recipients: [],
        ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
}

async function acceptedStorage(value: unknown) {
    const detail = WorkflowRunGetResultV1Schema.parse(value);
    const run = detail.run;
    storedRunDetails.set(run.id, fixtureRecord(detail));
    const context = detail.acceptedContext;
    if (context.machineId === null) throw new Error('Run fixture requires a Machine');
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition: detail.authoredDefinition ?? detail.definition,
        admission: { kind: 'user' },
        roleOverrides: context.roleOverrides,
        ingressContext: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        effects: { resolveTargetAvailability: async () => true },
        context: { ...context, authorization: { principal: { kind: 'host' } } },
    });
    if (!materialized.ok) throw new Error(`Run fixture materialization failed: ${JSON.stringify(materialized.error)}`);
    const snapshot = WorkflowAcceptedSnapshotV1Schema.parse(materialized.snapshot);
    return {
        run,
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: run.ownerAccountId, runId: run.id },
            acceptedSnapshot: snapshot,
        })),
        checkpointEnvelope: null,
        resultEnvelope: detail.result === undefined ? null : serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowFinalResultStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, purpose: 'final_result', accountId: run.ownerAccountId, runId: run.id },
                finalResult: WorkflowFinalResultV1Schema.parse({
                    kind: 'happier.workflow-final-result.v1',
                    result: { kind: typeof detail.result === 'string' ? 'text' : 'json', value: detail.result },
                    producerInvocation: { recordId: detail.finalOutputInvocationId },
                }),
            }),
        ),
        keyCensus: runKeyCensus(run.id, detail.callerAccess.canEdit, run.ownerAccountId),
    };
}

function storedInvocation(value: unknown) {
    const detail = WorkflowInvocationDetailV1Schema.parse(value);
    const index = detail.index;
    const ownerAccountId = String(storedRunDetails.get(index.runId)?.run
        ? fixtureRecord(storedRunDetails.get(index.runId)!.run).ownerAccountId
        : 'account-a');
    return {
        index,
        parentRevision: detail.parentRevision,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain',
            binding: {
                v: 1,
                purpose: 'invocation_progress',
                accountId: ownerAccountId,
                runId: index.runId,
                recordId: index.id,
                sequence: index.sequence,
                parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal,
                attempt: index.attempt,
            },
            progress: WorkflowProgressEnvelopeV1Schema.parse(detail.progress),
        })),
    };
}

async function workflowStorageResponse(operation: Record<string, unknown>, signal?: AbortSignal | null) {
    const { operation: kind, progressEnvelopes, pageByteLimit: _budget, ...fields } = operation;
    const input = { ...fields, ...(progressEnvelopes ? { includeContent: true } : {}) };
    switch (kind) {
        case 'read_state.set':
            return detailActions.markFailureSeen(fields, signal);
        case 'get':
            return acceptedStorage(await detailActions.getRun(fields.runId, signal));
        case 'list': {
            const page = fixtureRecord(await detailActions.listRuns(fixtureRecord(operation.request), signal));
            const rows = await Promise.all((page.runs as unknown[]).map(async run => {
                const detail = await detailActions.getRun.getMockImplementation()?.(fixtureRecord(run).id, signal);
                return detail ? acceptedStorage({ ...fixtureRecord(detail), run }) : null;
            }));
            return {
                runs: page.runs,
                ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
                acceptedEnvelopesByRunId: Object.fromEntries(rows.filter(row => row !== null).map(row => [row.run.id, row.acceptedEnvelope])),
                keyCensusByRunId: Object.fromEntries((page.runs as unknown[]).map(run => [
                    fixtureRecord(run).id,
                    rows.find(row => row?.run.id === fixtureRecord(run).id)?.keyCensus
                        ?? runKeyCensus(String(fixtureRecord(run).id), true, String(fixtureRecord(run).ownerAccountId)),
                ])),
            };
        }
        case 'invocations.list': {
            const page = fixtureRecord(await detailActions.listInvocations(input, signal));
            const details = [...((page.invocationDetails ?? []) as unknown[])];
            const invocations = [...(page.invocations as unknown[])];
            return {
                ...page,
                invocations,
                invocationDetails: undefined,
                ...(progressEnvelopes ? {
                    keyCensus: runKeyCensus(String(fields.runId), true, 'account-a'),
                    progressEnvelopesByInvocationId: Object.fromEntries(invocations.flatMap(raw => {
                        const index = createInvocationFixture({ runId: String(fields.runId), ...fixtureRecord(raw) });
                        const detail = details.find(value => fixtureRecord(fixtureRecord(value).index).id === index.id) ?? {
                            index,
                            parentRevision: page.parentRevision ?? 1,
                            progress: {
                                kind: 'happier.workflow-progress.v1',
                                blockKind: index.parentRecordId === null ? 'root' : 'step',
                                invocationPath: { blockId: index.parentRecordId === null ? '$root' : 'analyze', scope: [] },
                                attempt: index.attempt,
                                logicalInvocationRecordId: index.id,
                            },
                        };
                        const stored = storedInvocation(detail);
                        return [[stored.index.id, stored.contentEnvelope] as const];
                    })),
                } : {}),
            };
        }
        case 'invocations.get': {
            const result = fixtureRecord(await detailActions.getInvocation(fields, signal));
            return { invocation: result.invocation ? storedInvocation(result.invocation) : null };
        }
        case 'run-key.census':
            return runKeyCensus(String(fields.runId), true, 'account-a');
        default:
            throw new Error(`Unexpected Run storage operation: ${String(kind)}`);
    }
}

function makeFailedStepProgress(invocationId: string, message: string): WorkflowProgressEnvelopeV1 {
    return WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: invocationId,
        invocationPath: { blockId: 'analyze', scope: [] },
        reason: { code: 'session_input_failed', message },
    });
}

function makeRunDetail(run: ReturnType<typeof createRunFixture>, title: string) {
    return {
        run,
        callerAccess: { canEdit: true },
        definition: DEFINITION,
        authoredDefinition: DEFINITION,
        acceptedContext: { ...ACCEPTED_CONTEXT, metadata: { title } },
        checkpoint: null,
    };
}

async function mountRunScreen() {
    const credentials = await TokenStorage.getCredentials();
    function Providers({ children }: React.PropsWithChildren) {
        return (
            <InjectedAuthProvider credentials={credentials}>
                <AccountNoticeInvestigationBoundary>
                    <AppPaneProvider>
                        <ModalProvider>{children}</ModalProvider>
                    </AppPaneProvider>
                </AccountNoticeInvestigationBoundary>
            </InjectedAuthProvider>
        );
    }
    const screen = await renderTestScreen(<WorkflowRunScreen />, { wrapper: Providers });
    observedRunScreen = screen;
    return {
        ...screen,
        unmount: async () => {
            if (observedRunScreen === screen) observedRunScreen = null;
            await screen.unmount();
        },
    };
}

beforeEach(async () => {
    installShippedNativeFrameScheduler();
    restorePopoverGlobals = withPopoverWebGlobals();
    observedRunScreen = null;
    routeState.runId = RUN_A_ID;
    routeState.invocationId = undefined;
    routeState.serverId = undefined;
    workspaceRoute.pathname = '/';
    Object.assign(platformViewport, { width: 390, height: 900 });
    retireActiveServerAccountScopeLifetime();
    appliedRuntime.serverId = 'server-a';
    storedRunDetails.clear();
    for (const action of Object.values(detailActions)) action.mockReset();

    const baseMachine = createMachineFixture();
    const machine = createMachineFixture({
        storageMode: 'plain',
        activeAt: Date.now(),
        metadata: { ...baseMachine.metadata!, homeDir: '/Users/me' },
        access: createPlainMachineRowFixture({ id: baseMachine.id, accountId: 'account-a' }).access,
    });
    getStorage().setState({
        isSessionDraftsReady: true,
        machines: {},
        machineListByServerId: {},
        workflowRunsById: {},
        workflowRunInvocationsByRunId: {},
        workflowRunListWindows: {},
        artifacts: {},
    });

    (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool')).resetScopedMachineTransportCacheForTests();
    await loadSyncSingletonForTests();

    const baseline = createWorkflowActionHttpTransport({
        accountId: () => 'account-a',
        fixtureResponse: async () => ({ ok: true, result: { definitions: [], pluginWorkflows: [] } }),
    });
    const serverIdentityId = 'srv_workflow_run_secondary_read';
    const nativeReader = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => 'account-a',
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
        randomBytes: () => { throw new Error('plain_account_needs_no_keys'); },
        definitions: { get: async () => { throw new Error('unexpected definition read'); } },
        storage: { execute: (operation, options) => workflowStorageResponse(operation, options?.signal) },
        observeRecovery: async () => ({ activity: 'unknown', canReattach: false, canContinueConversation: false }),
    });
    const externalInvocationGet = await createExternalActionAccountHttpBoundary({
        serverUrl: 'https://server-a',
        serverIdentityId,
        accountId: 'account-a',
        machineId: 'machine-1',
        actionId: 'workflow.run.invocations.get',
        tokenEpoch: 0,
        failure: value => {
            const parsed = ActionExecuteFailureSchema.safeParse(value);
            return parsed.success ? parsed.data : null;
        },
        execute: async (input, context) => nativeReader.execute({
            actionId: 'workflow.run.invocations.get',
            input: { runId: String(fixtureRecord(input).runId), invocationId: String(fixtureRecord(input).invocationId) },
            context: { surface: 'ui', authority: 'present_user', externalActionTarget: context.target },
        }),
    });

    const credentials = {
        token: `e30.${Buffer.from(JSON.stringify({
            sub: 'account-a',
            tokenEpoch: 0,
            provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'account', authority: 'present_user' }),
        })).toString('base64url')}.signature`,
    };
    accountConnection = await restoreServerAccountForTest({
        serverUrl: 'https://server-a',
        serverIdentityId,
        accountId: 'account-a',
        credentials,
        configureSocket: (socket) => {
            configureConnectedServerSocketBoundary(socket);
            socket.timeout = () => socket;
        },
        request: async (url, init) => {
            const target = new URL(String(url));
            const externalAnswer = await externalInvocationGet.handle(target, init);
            if (externalAnswer) return externalAnswer;
            if (target.pathname === '/v3/automations/runs/workflow-storage') {
                const operation = fixtureRecord(JSON.parse(String(init?.body)));
                try {
                    return Response.json(await workflowStorageResponse(operation, init?.signal));
                } catch (error) {
                    if (error instanceof WorkflowActionError) return Response.json({ error: error.rawCode }, { status: 409 });
                    throw error;
                }
            }
            return baseline.fetch(url, init);
        },
    });
    servedHomeId = accountConnection.home.id;
    Object.assign(appliedRuntime, (await import('@/sync/domains/server/serverRuntime')).getActiveServerSnapshot());
    getStorage().getState().applyMachines([machine], true, { sourceServerId: servedHomeId, sourceAccountId: 'account-a' });
    publishAppliedActiveServerSnapshot(appliedRuntime);
});

afterEach(async () => {
    await standardCleanup();
    restorePopoverGlobals?.();
    restorePopoverGlobals = undefined;
    await accountConnection?.dispose();
    accountConnection = null;
});

describe('WorkflowRunScreen secondary failure-locator read ready gate', () => {
    it('offers Retry without a key warning when an interrupted step read returns outdated details', async () => {
        const run = createRunFixture({
            id: RUN_A_ID,
            ownerAccountId: 'account-a',
            machineId: 'machine-1',
            state: 'interrupted',
            revision: 4,
        });
        const root = createInvocationFixture({ id: ROOT_A_ID, runId: run.id, parentRecordId: null, lifecycle: 'running' });
        const step = createInvocationFixture({
            id: FAILED_A_ID, runId: run.id, parentRecordId: root.id, sequence: '1', lifecycle: 'failed',
        });
        routeState.invocationId = step.id;
        detailActions.getRun.mockResolvedValue(makeRunDetail(run, 'Nightly verification'));
        detailActions.listRuns.mockResolvedValue({ runs: [run] });
        detailActions.listInvocations.mockResolvedValue({ invocations: [root], parentRevision: run.revision, nextCursor: 'more-history' });
        const read = createDeferred<WorkflowInvocationGetResultV1>();
        detailActions.getInvocation.mockReturnValue(read.promise);

        const screen = await mountRunScreen();
        try {
            await vi.waitFor(() => {
                expect(readContentProps()?.run.revision).toBe(run.revision);
                expect(screen.findByTestId('workflow-run-read-pending')).not.toBeNull();
                expect(detailActions.getInvocation.mock.calls.map(([input]) => input))
                    .toContainEqual({ runId: run.id, invocationId: step.id });
            });
            await act(async () => read.resolve({
                invocation: {
                    index: step,
                    parentRevision: run.revision - 1,
                    progress: makeFailedStepProgress(step.id, 'Outdated response'),
                },
            }));
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-read-retry')).not.toBeNull());
            const notice = readContentProps()?.selectedReadState;
            if (!React.isValidElement<{ title: string; reason?: string }>(notice)) throw new Error('Expected the step read notice');
            expect(notice.props.title).toBe('common.unavailable');
            expect(notice.props.reason).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });

    it('becomes ready, renders history, and marks failure seen before failedPromise settles; late resolution activates the failure link', async () => {
        const failedAt = '2026-10-11T10:05:00.000Z';
        const run = createRunFixture({
            id: RUN_A_ID,
            ownerAccountId: 'account-a',
            state: 'failed',
            revision: 4,
            finishedAt: failedAt,
            failureUnseen: true,
            workflowCustodyState: 'settled',
        });
        const root = createInvocationFixture({ id: ROOT_A_ID, runId: run.id, parentRecordId: null, lifecycle: 'failed' });
        const failedStep = createInvocationFixture({
            id: FAILED_A_ID,
            runId: run.id,
            parentRecordId: root.id,
            sequence: '1',
            lifecycle: 'failed',
        });
        const failedListDeferred = createDeferred<{ invocations: readonly unknown[]; parentRevision: number }>();

        detailActions.getRun.mockResolvedValue(makeRunDetail(run, 'Deploy release'));
        let runInStorage = run;
        detailActions.listRuns.mockImplementation(async () => ({ runs: [runInStorage] }));
        detailActions.markFailureSeen.mockImplementation(async () => {
            runInStorage = { ...run, attentionSeenFailureAt: failedAt, failureUnseen: false };
            return { runId: run.id, attentionSeenFailureAt: failedAt };
        });
        detailActions.listInvocations.mockImplementation(async (input: Readonly<{ lifecycles?: readonly string[] }>) => {
            if (input.lifecycles?.length === 1 && input.lifecycles[0] === 'failed') {
                return failedListDeferred.promise;
            }
            return {
                invocations: [root],
                parentRevision: run.revision,
                nextCursor: 'more-history',
            };
        });
        detailActions.getInvocation.mockResolvedValue({
            invocation: {
                index: failedStep,
                parentRevision: run.revision,
                progress: makeFailedStepProgress(failedStep.id, 'Deployment step failed'),
            } satisfies WorkflowInvocationGetResultV1['invocation'],
        });

        const screen = await mountRunScreen();
        await vi.waitFor(() => expect(readContentProps()?.invocationsLoaded).toBe(true));

        // Case 1: Screen is ALREADY ready and acknowledges unseen failure while failedPromise is still held open.
        expect(readContentProps()?.title).toBe('Deploy release');
        expect(readContentProps()?.titlePending).toBe(false);
        expect(readContentProps()?.errorLabel).toBeNull();
        expect(readContentProps()?.onReload).toBeUndefined();
        expect(readContentProps()?.firstFailedInvocationResolution).toBe('loading');
        expect(readContentProps()?.firstFailedInvocationId).toBeNull();
        expect(readContentProps()?.failurePresentation).toBeNull();
        expect(screen.findByTestId('workflow-run-see-failures')).toBeNull();
        await vi.waitFor(() => expect(detailActions.markFailureSeen).toHaveBeenCalledWith(
            { runId: run.id, revision: run.revision, failedAt },
            expect.any(AbortSignal),
        ), { timeout: 1_500 });

        // Case 2: When failedPromise resolves late, the failure link appears and selects the failed step.
        await act(async () => {
            failedListDeferred.resolve({ invocations: [failedStep], parentRevision: run.revision });
        });
        await vi.waitFor(() => expect(readContentProps()?.firstFailedInvocationResolution).toBe('resolved'));
        expect(readContentProps()?.firstFailedInvocationId).toBe(failedStep.id);
        expect(readContentProps()?.failurePresentation?.invocationId).toBe(failedStep.id);
        expect(readContentProps()?.errorLabel).toBeNull();
        expect(screen.findByTestId('workflow-run-see-failures')).not.toBeNull();
        expect(detailActions.listInvocations.mock.calls.filter(([input]) => (
            input.lifecycles?.length === 1 && input.lifecycles[0] === 'failed'
        ))).toHaveLength(1);

        await screen.pressByTestIdAsync('workflow-run-see-failures');
        await vi.waitFor(() => expect(readContentProps()?.selectedInvocationId).toBe(failedStep.id));
        await screen.unmount();
    });

    it('keeps a loaded Run ready with no false error or failure link when failedPromise rejects (cold open and background refresh)', async () => {
        const failedAt = '2026-10-11T10:05:00.000Z';
        const run = createRunFixture({
            id: RUN_A_ID,
            ownerAccountId: 'account-a',
            state: 'failed',
            revision: 4,
            finishedAt: failedAt,
            failureUnseen: true,
            workflowCustodyState: 'settled',
        });
        const root = createInvocationFixture({ id: ROOT_A_ID, runId: run.id, parentRecordId: null, lifecycle: 'failed' });
        const coldFailedDeferred = createDeferred<{ invocations: readonly unknown[]; parentRevision: number }>();

        detailActions.getRun.mockResolvedValue(makeRunDetail(run, 'Nightly verification'));
        detailActions.markFailureSeen.mockResolvedValue({ runId: run.id, attentionSeenFailureAt: failedAt });
        detailActions.listInvocations.mockImplementation(async (input: Readonly<{ lifecycles?: readonly string[] }>) => {
            if (input.lifecycles?.length === 1 && input.lifecycles[0] === 'failed') {
                return coldFailedDeferred.promise;
            }
            return { invocations: [root], parentRevision: run.revision, nextCursor: 'more-history' };
        });

        const screen = await mountRunScreen();
        await vi.waitFor(() => expect(readContentProps()?.invocationsLoaded).toBe(true));
        expect(readContentProps()?.titlePending).toBe(false);
        expect(readContentProps()?.errorLabel).toBeNull();

        // Case 3a (Cold open): Rejecting failedPromise must NEVER downgrade loadState to 'failed'.
        await act(async () => {
            coldFailedDeferred.reject(new Error('secondary lookup storage unavailable'));
        });
        await vi.waitFor(() => expect(readContentProps()?.firstFailedInvocationResolution).toBe('error'));
        expect(readContentProps()?.title).toBe('Nightly verification');
        expect(readContentProps()?.titlePending).toBe(false);
        expect(readContentProps()?.invocationsLoaded).toBe(true);
        expect(readContentProps()?.errorLabel).toBeNull();
        expect(readContentProps()?.onReload).toBeUndefined();
        expect(readContentProps()?.firstFailedInvocationId).toBeNull();
        expect(readContentProps()?.failurePresentation).toBeNull();
        expect(screen.findByTestId('workflow-run-load-failed')).toBeNull();
        expect(screen.findByTestId('workflow-run-see-failures')).toBeNull();

        // Case 3b (Background refresh): A secondary failure rejection during refresh also leaves the loaded Run ready.
        const updatedRun = { ...run, revision: 5 };
        const refreshedStep = createInvocationFixture({
            id: FAILED_A_ID,
            runId: run.id,
            parentRecordId: root.id,
            sequence: '1',
            lifecycle: 'completed',
        });
        detailActions.getRun.mockResolvedValue(makeRunDetail(updatedRun, 'Nightly verification'));
        detailActions.listRuns.mockResolvedValue({ runs: [updatedRun] });
        detailActions.listInvocations.mockImplementation(async (input: Readonly<{ lifecycles?: readonly string[] }>) => {
            if (input.lifecycles?.length === 1 && input.lifecycles[0] === 'failed') {
                throw new Error('secondary lookup still unavailable');
            }
            return { invocations: [root, refreshedStep], parentRevision: updatedRun.revision, nextCursor: 'more-history' };
        });
        getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(updatedRun)], { serverId: servedHomeId, accountId: 'account-a' });
        await act(async () => publishHomeAccountChange(servedHomeId, [`workflow-run:${run.id}`]));
        await vi.waitFor(() => expect(readContentProps()?.invocations.map(row => row.id)).toContain(refreshedStep.id));

        expect(readContentProps()?.titlePending).toBe(false);
        expect(readContentProps()?.errorLabel).toBeNull();
        expect(readContentProps()?.onReload).toBeUndefined();
        expect(readContentProps()?.firstFailedInvocationResolution).toBe('error');
        expect(readContentProps()?.firstFailedInvocationId).toBeNull();
        expect(screen.findByTestId('workflow-run-see-failures')).toBeNull();
        await screen.unmount();
    });

    it('ignores a stale failedPromise settlement after switching Runs or unmounting', async () => {
        const runA = createRunFixture({
            id: RUN_A_ID,
            ownerAccountId: 'account-a',
            state: 'failed',
            revision: 2,
            finishedAt: '2026-10-11T10:05:00.000Z',
            workflowCustodyState: 'settled',
        });
        const runB = createRunFixture({
            id: RUN_B_ID,
            ownerAccountId: 'account-a',
            state: 'failed',
            revision: 3,
            finishedAt: '2026-10-11T10:06:00.000Z',
            workflowCustodyState: 'settled',
        });
        const rootA = createInvocationFixture({ id: ROOT_A_ID, runId: runA.id, parentRecordId: null, lifecycle: 'failed' });
        const failedA = createInvocationFixture({ id: FAILED_A_ID, runId: runA.id, parentRecordId: rootA.id, sequence: '1', lifecycle: 'failed' });
        const rootB = createInvocationFixture({ id: ROOT_B_ID, runId: runB.id, parentRecordId: null, lifecycle: 'failed' });
        const failedB = createInvocationFixture({ id: FAILED_B_ID, runId: runB.id, parentRecordId: rootB.id, sequence: '1', lifecycle: 'failed' });

        const failedADeferred = createDeferred<{ invocations: readonly unknown[]; parentRevision: number }>();
        const failedBDeferred = createDeferred<{ invocations: readonly unknown[]; parentRevision: number }>();

        detailActions.getRun.mockImplementation(async (runId: string) => (
            runId === runA.id ? makeRunDetail(runA, 'Run Alpha') : makeRunDetail(runB, 'Run Beta')
        ));
        detailActions.listInvocations.mockImplementation(async (input: Readonly<{ runId: string; lifecycles?: readonly string[] }>) => {
            if (input.lifecycles?.length === 1 && input.lifecycles[0] === 'failed') {
                return input.runId === runA.id ? failedADeferred.promise : failedBDeferred.promise;
            }
            return input.runId === runA.id
                ? { invocations: [rootA], parentRevision: runA.revision, nextCursor: 'more-a' }
                : { invocations: [rootB], parentRevision: runB.revision, nextCursor: 'more-b' };
        });
        detailActions.getInvocation.mockImplementation(async (input: Readonly<{ runId: string; invocationId: string }>) => {
            const index = input.runId === runA.id ? failedA : failedB;
            const parentRevision = input.runId === runA.id ? runA.revision : runB.revision;
            return {
                invocation: {
                    index,
                    parentRevision,
                    progress: makeFailedStepProgress(index.id, `Failure for ${input.runId}`),
                } satisfies WorkflowInvocationGetResultV1['invocation'],
            };
        });

        const screen = await mountRunScreen();
        await vi.waitFor(() => expect(readContentProps()?.run.id).toBe(runA.id));
        await vi.waitFor(() => expect(readContentProps()?.invocationsLoaded).toBe(true));
        expect(readContentProps()?.firstFailedInvocationResolution).toBe('loading');

        // Case 4a: Switch to Run B before Run A's failedPromise settles.
        routeState.runId = runB.id;
        await screen.update(<WorkflowRunScreen />);
        await vi.waitFor(() => expect(readContentProps()?.run.id).toBe(runB.id));
        await vi.waitFor(() => expect(readContentProps()?.invocationsLoaded).toBe(true));
        expect(readContentProps()?.firstFailedInvocationResolution).toBe('loading');
        expect(readContentProps()?.firstFailedInvocationId).toBeNull();

        // Settle stale Run A failedPromise — Run B must remain untouched.
        await act(async () => {
            failedADeferred.resolve({ invocations: [failedA], parentRevision: runA.revision });
        });
        await act(async () => {});

        expect(readContentProps()?.run.id).toBe(runB.id);
        expect(readContentProps()?.firstFailedInvocationResolution).toBe('loading');
        expect(readContentProps()?.firstFailedInvocationId).toBeNull();
        expect(screen.findByTestId('workflow-run-see-failures')).toBeNull();
        const scope = { serverId: servedHomeId, accountId: 'account-a' };
        expect(getStorage().getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runA.id, scope)]?.firstFailedId ?? null).toBeNull();
        expect(getStorage().getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runB.id, scope)]?.firstFailedId ?? null).toBeNull();

        // Case 4b: Unmount while Run B's failedPromise is still pending, then settle it cleanly.
        await screen.unmount();
        await act(async () => {
            failedBDeferred.resolve({ invocations: [failedB], parentRevision: runB.revision });
        });
        await act(async () => {});
        expect(getStorage().getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runB.id, scope)]?.firstFailedId ?? null).toBeNull();
    });
});
