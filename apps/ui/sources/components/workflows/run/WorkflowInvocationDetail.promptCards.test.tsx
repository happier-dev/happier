import { WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { buildClaudePermissionChoices } from '../../../../../../packages/plugins/claude/src/agent/permissions/permissionChoices';

import type { WorkflowInvocationDetailProps } from './WorkflowInvocationDetail';
import type { WorkflowInvocationRecoveryPresentation } from './workflowRunDetailPresentation';

/**
 * A detached Workflow invocation's requests are answered through the SAME
 * canonical permission and question cards a Session uses. These cases render
 * the real cards, footer and question view. Action and Session owners remain
 * real through the HTTP, Socket.IO, credential and platform boundaries. The
 * real Modal provider observes failed answers. A reachable
 * Session with the same id surrounds each detached card, so borrowing that authority is visible
 * at the Socket boundary rather than hidden behind an internal operation spy.
 */
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => {
        if (key === 'usage.board.plans.capacityResets') return `${key}(${String(params?.time)})`;
        if (key === 'usage.board.plans.resetMoment') return String(params?.date ?? params?.time);
        return params?.size === undefined ? key : `${key}(${String(params.size)})`;
    } });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
// Only Radix's DOM primitives are replaced; alerts go through the real modal owner.
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const catalogTransport = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...original, createFrontDoorActionExecute: (...args: Parameters<typeof original.createFrontDoorActionExecute>) => {
        const execute = original.createFrontDoorActionExecute(...args);
        const dispatch = (...[actionId, input, context]: Parameters<typeof execute>): ReturnType<typeof execute> => {
            if (catalogTransport.getMockImplementation() && actionId === 'action.invoke') return catalogTransport(input, context);
            return execute(actionId, input, context);
        };
        return Object.assign(dispatch, execute);
    } };
});

const sessionRequests = installSessionActionRpcBoundary(() => undefined);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
afterAll(restoreExecutorModuleLoader);
const { storage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { PermissionPromptCard } = await import('@/components/tools/shell/permissions/PermissionPromptCard');
const { WorkflowInvocationDetail } = await import('./WorkflowInvocationDetail');
const { projectWorkflowInvocationRecovery } = await import('./workflowRunDetailPresentation');
const { AgentActionButton } = await import('@happier-dev/plugin-ui/components');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { MarkdownView } = await import('@/components/markdown/MarkdownView');
const { ModalProvider, useModal } = await import('@/modal');
const originalState = storage.getState();
const originalAppliedSnapshot = getAppliedActiveServerSnapshot();
const originalRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
let serverId = '';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

const recovery: WorkflowInvocationRecoveryPresentation = {
    canInspectExecution: false,
    canReattach: false,
    canRetrySameConversation: false,
    canRetryFreshAgent: false,
    canRetry: false,
    retryCausalInvocationIds: [],
    unavailableReasons: { reattach: null, retry: null, continueSameConversation: null, continueFreshAgent: null },
    canContinuePrepared: false,
    canRestoreWorkspace: false,
    canStartReviewedNewRun: false,
    canRunWithAnotherAgent: false,
    preparedRecovery: null,
    requiresUncertaintyAcknowledgement: false,
    waitingForStop: false,
    remainingNotStartedSiblingCount: null,
    workspaceUnavailable: false,
    workspace: null,
};

function progressWith(requests: Record<string, unknown>): WorkflowProgressEnvelopeV1 {
    return {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: { kind: 'detached_run', runId: 'exec-1', localInputId: 'input-1' },
        interaction: { requests },
    } as unknown as WorkflowProgressEnvelopeV1;
}

const permissionProgress = progressWith({
    'permission-1': { tool: 'Read', arguments: { file_path: '/repo/file.txt' }, createdAt: 1 },
});

const questionProgress = progressWith({
    'question-1': {
        tool: 'AskUserQuestion',
        kind: 'user_action',
        createdAt: 1,
        arguments: {
            questions: [{
                question: 'Which branch should the fix land on?',
                header: 'Branch',
                options: [{ label: 'main', description: 'Stable' }, { label: 'dev', description: '' }],
                multiSelect: true,
                freeform: { placeholder: 'Another branch' },
            }],
        },
    },
});

/** The question as its Markdown reading receives it; words drawn any other way would show a link's source. */
function readQuestion(screen: Awaited<ReturnType<typeof renderDetail>>): string | undefined {
    return screen.findAllByType(MarkdownView).find(node => node.props.testID === 'workflow-run-invocation-question')?.props.markdown;
}

async function renderDetail(overrides: Partial<WorkflowInvocationDetailProps>) {
    let modals: ReturnType<typeof useModal>['state']['modals'] = [];
    function ObserveModals() {
        modals = useModal().state.modals;
        return null;
    }
    const props: WorkflowInvocationDetailProps = {
        progress: permissionProgress,
        recovery,
        workspaceSourceLabel: null,
        continuationText: undefined,
        onChangeContinuationText: () => {},
        replacementText: undefined,
        onChangeReplacementText: () => {},
        testIDPrefix: 'workflow-run',
        ...overrides,
    };
    const screen = await renderScreen(<WorkflowInvocationDetail {...props} />, {
        wrapper: ({ children }) => <ModalProvider><ObserveModals /><AppPaneProvider><AccountNoticeInvestigationBoundary>
            <AppSessionTranscriptSourceProvider sessionId="exec-1" serverId={serverId}>
                {children}
            </AppSessionTranscriptSourceProvider>
        </AccountNoticeInvestigationBoundary></AppPaneProvider></ModalProvider>,
    });
    /** A control the case requires; its absence fails the case rather than typing as nullable. */
    const get = (testID: string) => {
        const node = screen.findByTestId(testID);
        if (node === null) throw new Error(`missing ${testID}`);
        return node;
    };
    return { ...screen, get, readModals: () => modals };
}

function deferred() {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function expectNoSessionTransport() {
    expect(sessionRequests).toEqual([]);
}

describe('WorkflowInvocationDetail canonical request cards', () => {
    it('shows the declined tool beside the answer of a completed step', async () => {
        const message = 'Bash was refused. Nobody could be asked to approve this Run’s tool request.';
        const screen = await renderDetail({ lifecycle: 'completed', progress: {
            ...progressWith({}),
            result: 'I checked the file without changing it.',
            reason: { code: 'execution_run_interaction_unavailable', message },
        } });
        expect(screen.getTextContent()).toContain(message);
    });
    it('says beside an answer that the change sent with it was refused, and why', async () => {
        const screen = await renderDetail({ lifecycle: 'completed', progress: { ...progressWith({}), result: true, reason: { code: 'stale_revision', reviewUpdateRefused: true } } });
        expect(screen.get('workflow-run-answer-change-refused').props.children).toBe('workflows.run.stepsEdit.answeredWithout workflows.run.stepsEdit.changedMeanwhile');
        await screen.update(<WorkflowInvocationDetail progress={{ ...progressWith({}), result: true }} lifecycle="completed" recovery={recovery} workspaceSourceLabel={null} continuationText={undefined}
            onChangeContinuationText={() => {}} replacementText={undefined} onChangeReplacementText={() => {}} testIDPrefix="workflow-run" />);
        expect(screen.findByTestId('workflow-run-answer-change-refused')).toBeNull();
    });
    it('shows the investigation catalog refusal on a failed Run without offering a launch', async () => {
        const screen = await renderDetail({ progress: null, lifecycle: 'failed',
            investigationSubject: { kind: 'workflowRun', serverId, runId: 'failed-run' } });
        try {
            await vi.waitFor(() => expect(screen.findByTestId('investigation.agentActions.unavailable')).not.toBeNull());
            expect(screen.findAllByType(AgentActionButton)).toHaveLength(0);
            expectNoSessionTransport();
        } finally { await screen.unmount(); }
    });
    beforeEach(async () => {
        await homes.reset();
        // The connection fixture restores its credential spy on disposal;
        // reinstall the canonical Home boundary for each new Account lifetime.
        installHomeGovernanceBoundaries(homes);
        serverId = await homes.addHome({ name: 'Prompt cards', serverUrl: 'https://workflow-prompt-cards.test',
            accountId: 'account-a', currentAccount: true });
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://workflow-prompt-cards.test');
        if (!credentials) throw new Error('Prompt-card Home must be signed in');
        connection = await restoreServerAccountForTest({ serverUrl: 'https://workflow-prompt-cards.test',
            accountId: 'account-a', credentials, request: homes.request });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId, accountId: 'account-a' } });
        homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: createPlainAccountEncryptionCurrentnessFixture(),
        });
        const session = installSessionActionFixture({ homes, storage, serverId, session: { id: 'exec-1' } });
        sessionRequests.length = 0;
        // Positive control: the exact Session authority a misrouted card could
        // borrow must reach the Socket boundary through the real card and Action.
        const positive = await renderScreen(<PermissionPromptCard sessionId={session.id} serverId={serverId}
            request={{ id: 'permission-1', kind: 'permission', tool: 'Read', arguments: { file_path: '/repo/file.txt' }, createdAt: 1 }}
            location={null} metadata={session.metadata} canApprovePermissions />, {
            wrapper: ({ children }) => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                {children}
            </AppSessionTranscriptSourceProvider>,
        });
        // It takes an answer once the Session's queue was read.
        await waitForHomeGovernance(() => {
            const allow = positive.findHostByTestId('permission-footer.allow');
            expect(allow).not.toBeNull();
            expect(allow?.props.disabled).not.toBe(true);
        });
        await positive.pressByTestIdAsync('permission-footer.allow');
        expect(sessionRequests).toEqual([expect.objectContaining({
            method: expect.stringContaining('exec-1'),
            params: expect.objectContaining({ id: 'permission-1', approved: true }),
        })]);
        await positive.unmount();
        sessionRequests.length = 0;
    });
    it('shows both ends and the size of a large permission input and opens the complete input', async () => {
        const command = "cat > sample.txt <<'END'\n" + 'sample line\n'.repeat(25_000) + 'END';
        const rawInput = JSON.stringify({ command });
        const screen = await renderDetail({ progress: progressWith({
            'permission-1': { tool: 'Bash', arguments: { command }, createdAt: 1 },
        }) });
        const preview = screen.getTextContent();
        expect(preview.includes(`capabilities.session.toolAsk.shortenedInput(${rawInput.length})`)).toBe(true);
        expect(preview).toContain('capabilities.session.toolAsk.omittedInput');
        expect(preview).toContain("cat > sample.txt <<'END'");
        expect(preview).toContain('sample line\\nEND');
        expect(preview.includes(command)).toBe(false);
        await screen.pressByTestIdAsync('permission-prompt-open-full-input');
        const code = screen.findAllByType((await import('@/components/ui/code/blocks/CodeBlockView')).CodeBlockView)
            .map(node => node.props.code);
        expect(code.includes(rawInput)).toBe(true);
    });

    it.each([1_900_000_000_000, null])('shows the failed leaf issue and only a reported usage reset (%s)', async resetAtMs => {
        const runtimeIssueV1 = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
            code: 'usage_limit', source: 'usage_limit', occurredAt: 100, sanitizedPreview: 'Usage limit reached',
            usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } });
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: 'leaf',
            reason: { code: 'session_input_failed', message: 'Current turn failed', runtimeIssueV1 } };
        const screen = await renderDetail({ progress, lifecycle: 'failed', recovery: projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
            progress, machineHomeDirectory: null, nowMs: 1_899_999_999_999,
            recoveryAvailability: {
                reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
                restoreWorkspace: { kind: 'unavailable', reason: 'workspace_unavailable' },
                retry: { kind: 'available', causalInvocationIds: ['leaf'] },
                continueSameConversation: { kind: 'available' }, continueFreshAgent: { kind: 'available' },
            },
        }), onRetryFreshAgent: vi.fn(), onRetrySameConversation: vi.fn(), onRunAgain: vi.fn(), noChoicesNext: 'run_again' });
        expect(screen.getTextContent()).toContain('session.usageLimitRecovery.banner.title');
        expect(screen.getTextContent()).not.toContain('Current turn failed');
        // Only a reported time holds the choices back; without one the person may try.
        const waits = resetAtMs !== null;
        expect(screen.findByTestId('workflow-run-retry-same') === null).toBe(waits);
        expect(screen.findByTestId('workflow-run-recovery-run-again')).toBeNull();
        expect(screen.getTextContent().includes('workflows.recovery.usageLimitWait')).toBe(waits);
        expect(screen.findByTestId('workflow-run-runtime-issue-reset') !== null).toBe(resetAtMs !== null);
        if (resetAtMs !== null) expect(screen.getTextContent()).toContain('2030');
    });
    it.each([[{}, false], [{ details: { service: 'web' } }, true]] as const)(
        'opens a refused step’s result only when it holds more than its code (%j)', async (more, shown) => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'open', scope: [] }, attempt: '0', logicalInvocationRecordId: 'open',
            execution: { kind: 'action', actionId: 'deployment.version.start', actionRequestId: 'request-1', localInputId: 'input-1', input: {} },
            result: { ok: false, error: 'deployment_conflict', ...more }, reason: { code: 'deployment_conflict' } };
        const screen = await renderDetail({ progress, lifecycle: 'failed', recovery: projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'failed' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }), progress, machineHomeDirectory: null,
        }), onRunAgain: vi.fn(), noChoicesNext: 'run_again' });
        expect(screen.getTextContent()).toContain('workflows.recovery.deploymentVersionsChanged');
        expect(screen.findByTestId('workflow-run-recovery-run-again')).not.toBeNull();
        expect(screen.findByTestId('workflow-run-recovery-what-went-wrong') !== null).toBe(shown);
        expect(screen.findByTestId('workflow-run-invocation-result')).toBeNull();
    });
    it('shows the stored safe storage cause in the interrupted root technical details', async () => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'root',
            invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: 'root',
            reason: { code: 'storage_unavailable', message: 'Workflow storage is temporarily unavailable (database_transaction_timeout).',
                failureCause: { phase: 'workflow.storage.invocations.admit', errorClass: 'Error',
                    errorCode: 'database_transaction_timeout', httpStatus: 503 } } };
        const screen = await renderDetail({ progress, lifecycle: 'needs_attention', recovery: projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'needs_attention' }), progress, machineHomeDirectory: null,
        }) });
        expect(screen.getTextContent()).not.toContain(progress.reason!.message);
        expect(screen.getTextContent()).not.toContain('workflow.storage.invocations.admit');
        await screen.pressByTestIdAsync('workflow-run-invocation-technical.header');
        const text = screen.getTextContent();
        expect(text).toContain('workflow.storage.invocations.admit');
        expect(text).toContain('database_transaction_timeout');
        expect(text).toContain('Error');
        expect(text).toContain('503');
    });
    // DESIGN-ACCEPT-6 NF-10: the step pane leads with one filled action, never Investigate and Run again both filled.
    it('fills one action in a failed step pane that offers Investigate and Run again', async () => {
        const onRunAgain = vi.fn();
        const binding = normalizePluginUiDestinationBindingV1({
            pluginId: 'happier.triage', destinationId: 'triage', rendererId: 'actions-editor',
            container: 'appPage', target: { kind: 'app' },
        });
        if (!binding) throw new Error('Expected the investigation contribution');
        const unpublish = publishCommittedAppShellPluginUiProjection(() => ({
            ...EMPTY_PLUGIN_UI_PROJECTION,
            surfacePlacementsById: { triage: {
                id: 'triage', pluginId: 'happier.triage', contributionKind: 'surfacePlacement', descriptorId: 'triage',
                binding, target: binding.target, renderer: { kind: 'reactNative', contributionId: 'actions-editor' },
                display: { developerFallback: 'Triage' }, availability: { state: 'available', reason: 'available', diagnostics: [] },
                headerActions: [], failureActions: { action: 'native-failure/handle-v1' },
            } },
        }));
        catalogTransport.mockResolvedValue({ ok: true, result: { kind: 'actions', actions: [] } });
        const screen = await renderDetail({ progress: null, lifecycle: 'failed', onRunAgain, noChoicesNext: 'run_again',
            investigationSubject: { kind: 'workflowRun', serverId, runId: 'failed-run' },
            recovery: projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
                invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }), progress: null, machineHomeDirectory: null }) });
        try {
            const runAgain = screen.findByTestId('workflow-run-recovery-run-again');
            expect(runAgain).not.toBeNull();
            const agentActions = await vi.waitFor(() => {
                const actions = screen.findAllByType(AgentActionButton);
                expect(actions).toHaveLength(1);
                return actions;
            });
            const filled = [runAgain!.props.display !== 'secondary', agentActions[0]!.props.emphasis !== 'secondary'];
            expect(filled.filter(Boolean)).toHaveLength(1);
            // One actions row holds both, the filled Run again first (FIN-DESIGN-ACCEPT-9 P4).
            const { SectionContentRow } = await import('@/components/ui/lists/SectionContentRow');
            const rows = screen.findAllByType(SectionContentRow)
                .filter(row => row.findAll(node => node.props.testID === 'workflow-run-recovery-run-again').length > 0);
            expect(rows).toHaveLength(1);
            const order = rows[0]!.findAll(node => node.type === AgentActionButton || node.props.testID === 'workflow-run-recovery-run-again')
                .map(node => node.type === AgentActionButton ? 'investigate' : 'runAgain');
            expect([...new Set(order)]).toEqual(['runAgain', 'investigate']);
        } finally {
            await screen.unmount();
            catalogTransport.mockReset();
            unpublish();
        }
    });
    it('explains the Machine source-runtime repair before offering another launch', async () => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: 'leaf',
            reason: { code: 'SOURCE_RUNTIME_RELOAD_REQUIRED', message: 'SOURCE_RUNTIME_RELOAD_REQUIRED' } };
        const onRunAgain = vi.fn();
        const screen = await renderDetail({ progress, lifecycle: 'failed', onRunAgain, noChoicesNext: 'run_again',
            recovery: projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
                invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }), progress, machineHomeDirectory: null }) });
        expect(screen.getTextContent()).toContain('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED');
        expect(screen.getTextContent()).toContain('workflows.recovery.reloadSourceRuntime');
        // This harness renders translation keys; the raw producer code itself stays folded.
        expect(screen.getTextContent().replace('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED', ''))
            .not.toContain('SOURCE_RUNTIME_RELOAD_REQUIRED');
        expect(screen.findByTestId('workflow-run-recovery-run-again')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-run-invocation-technical.header');
        expect(screen.getTextContent().replace('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED', ''))
            .toContain('SOURCE_RUNTIME_RELOAD_REQUIRED');
        expect(onRunAgain).not.toHaveBeenCalled();
    });
    it.each(['failed', 'outcome_uncertain'] as const)('shows only the unreadable-content notice without a cause or recovery choice for %s (H3)', async lifecycle => {
        const screen = await renderDetail({ progress: null, lifecycle, contentUnavailable: true,
            recovery: { ...recovery, failureCause: null } });
        expect(screen.findByTestId('workflow-run-content-unavailable')).not.toBeNull();
        expect(screen.findByTestId('workflow-run-recovery-card')).toBeNull();
    });

    it.each(['cause', 'choice'] as const)('keeps a known recovery %s visible beside unreadable content (H3)', async known => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: 'leaf',
            reason: { code: 'session_input_failed', message: 'The recorded turn failed' } };
        const onRetry = vi.fn();
        const screen = await renderDetail({ progress: null, lifecycle: 'failed', contentUnavailable: true,
            recovery: known === 'cause' ? projectWorkflowInvocationRecovery({
                run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
                invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
                progress, machineHomeDirectory: null,
            }) : { ...recovery, failureCause: null, canRetry: true }, onRetry });
        expect(screen.findByTestId('workflow-run-content-unavailable')).not.toBeNull();
        expect(screen.findByTestId('workflow-run-recovery-card')).not.toBeNull();
        if (known === 'cause') expect(screen.getTextContent()).toContain('The recorded turn failed');
        else {
            await screen.pressByTestIdAsync('workflow-run-retry');
            expect(onRetry).toHaveBeenCalledOnce();
        }
    });

    it.each(['cancelled', 'cancel_requested'] as const)('keeps a stopped attempt\'s partial result as one card, its status left to the header, for %s (DESIGN-16 D4)', async lifecycle => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'inspect', scope: [] }, attempt: '0', logicalInvocationRecordId: 'stopped',
            timing: { startedAt: '2026-10-12T10:00:00.000Z', finishedAt: '2026-10-12T10:01:00.000Z' }, result: 'Partial findings' };
        const screen = await renderDetail({ progress, lifecycle });
        // The pane's subtitle says the state and the time; the body never repeats them.
        expect(screen.findByTestId('workflow-run-invocation-status')).toBeNull();
        expect(screen.findByTestId('workflow-run-invocation-elapsed')).toBeNull();
        expect(screen.findByTestId('workflow-run-invocation-result-value')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Partial findings');
        // A stopped Wait that was never answered keeps its question, and says it went unanswered.
        const unanswered = await renderDetail({ progress: null, lifecycle, waitPrompt: 'Does #1482 fix the crash?' });
        expect(readQuestion(unanswered)).toBe('Does #1482 fix the crash?');
        expect(unanswered.findByTestId('workflow-run-invocation-unanswered')).not.toBeNull();
    });
    it('says once, in the App’s own words, that an answer came too late', async () => {
        const recorded = 'Session attention request already resolved before automation ran';
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'answer', scope: [] }, attempt: '0', logicalInvocationRecordId: 'answer',
            execution: { kind: 'action', actionId: 'session.user_action.answer', localInputId: 'answer-input', actionRequestId: 'answer-request', input: {} },
            reason: { code: 'stale', message: recorded } };
        const screen = await renderDetail({ progress, lifecycle: 'skipped', cause: 'workflows.recovery.answerCameTooLate' });
        expect(screen.getTextContent()).toContain('workflows.recovery.answerCameTooLate');
        expect(screen.getTextContent()).not.toContain(recorded);
    });
    it.each([
        { outcome: { status: 'kept', fileId: 'report-a0b1c2d3-1234-5123-9123-123456789012', reason: 'report_origin_unavailable' },
            message: 'sessionWork.cameBack.notKept.notListed' },
        { outcome: { status: 'discarded', reason: 'report_account_encryption_changed' },
            message: 'sessionWork.cameBack.notKept.locked' },
    ] as const)('shows the report disposition reopened from Run progress ($outcome.status)', async ({ outcome, message }) => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'report', scope: [] }, attempt: '0', logicalInvocationRecordId: 'report',
            result: 'The report step finished.', reportOutcome: outcome };
        const screen = await renderDetail({ progress, lifecycle: 'completed' });
        const content = screen.getTextContent();
        expect(content).toContain('The report step finished.');
        expect(content).toContain(message);
    });
    it('shows what a Review step used', async () => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'review', scope: [] }, attempt: '0', logicalInvocationRecordId: 'review',
            usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.5 } };
        const screen = await renderDetail({ progress, lifecycle: 'completed' });
        expect(screen.findByTestId('workflow-run-invocation-usage')).not.toBeNull();
        expect(screen.getTextContent()).toContain('0.50');
    });
    it.each([['failed', false], ['completed', true]] as const)('leads a %s check with what was expected and what the page showed', async (lifecycle, met) => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'check', scope: [] }, attempt: '0', logicalInvocationRecordId: 'check',
            execution: { kind: 'action', actionId: 'browser.automation.check', localInputId: 'check-input', actionRequestId: 'request-1', input: { v: 1, automationRequestId: 'request-1',
                browserSessionId: 'browser-1', viewId: 'view-1', navigationGeneration: 0, requestedBy: 'system', actionKind: 'check',
                payload: { locator: '#total', expect: { kind: 'text', match: 'equals', value: 'Paid in full' } } } },
            result: { v: 1, status: 'succeeded', durationMs: 3500, adapterKind: 'chromiumSidecar', fidelity: 'cdp',
                check: { met, expected: 'text equals Paid in full', observed: 'Still open' } } };
        const screen = await renderDetail({ progress, lifecycle });
        expect(screen.getTextContent(screen.findHostByTestId('workflow-run-check-expected')!)).toContain('workflowSuites.check.textIs');
        expect(screen.getTextContent(screen.findHostByTestId('workflow-run-check-shown')!)).toContain('Still open');
        for (const raw of ['invocation-result', 'invocation-input', 'recovery-what-went-wrong']) expect(screen.findByTestId(`workflow-run-${raw}`)).toBeNull();
        expect(screen.getTextContent()).not.toContain('chromiumSidecar');
        expect(screen.findByTestId('workflow-run-invocation-technical')).not.toBeNull();
    });
    it('keeps the words of a failure on an attempt that was tried again', async () => {
        const screen = await renderDetail({ lifecycle: 'superseded', progress: {
            kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'check', scope: [] }, attempt: '0', logicalInvocationRecordId: 'check',
            reason: { code: 'invalid_output', message: 'Agent output did not match the required result contract (not_json).' },
        } });
        expect(screen.getTextContent()).toContain('session.startFailure.cause.invalid_output');
        expect(screen.getTextContent()).not.toMatch(/contract|not_json/);
    });
    it('leads with the number a step reports, and says why there is none', async () => {
        const reported = (reading: NonNullable<WorkflowProgressEnvelopeV1['reading']>['reading']) => renderDetail({ lifecycle: 'completed', progress: {
            kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'measure', scope: [] }, attempt: '0', logicalInvocationRecordId: 'measure',
            timing: { startedAt: '2026-10-12T10:00:00.000Z', finishedAt: '2026-10-12T10:01:00.000Z' }, result: { exitCode: 0, stdout: '', stderr: '' },
            reading: { reading, source: { revision: '2c6a5cb', environment: 'local', runner: 'computer',
                invocation: { runId: 'run', invocationRecordId: 'measure', invocationAttempt: '0' } } },
        } });
        const measured = await reported({ kind: 'value', measure: 'Ready after', subject: 'Sign-up page', unit: 's', value: 3.8, coverage: 'complete', period: { from: 1, to: 2 } });
        expect(measured.findByTestId('workflow-run-invocation-reading')).not.toBeNull();
        expect(measured.getTextContent()).toMatch(/3[.]8 s.*Ready after · Sign-up page/);
        const none = await reported({ kind: 'unavailable', reason: 'missing_report' });
        expect(none.getTextContent()).toContain('experiments.readingProblems.missing');
    });
    it('puts a structured result\'s Copy in the Result region\'s header, never as a row inside the value (FIN-DESIGN-ACCEPT-2 F6)', async () => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'inspect', scope: [] }, attempt: '0', logicalInvocationRecordId: 'structured',
            timing: { startedAt: '2026-10-12T10:00:00.000Z', finishedAt: '2026-10-12T10:01:00.000Z' }, result: { items: [], cursor: null } };
        const screen = await renderDetail({ progress, lifecycle: 'completed' });
        const { Item } = await import('@/components/ui/lists/Item');
        expect(screen.root.findAllByType(Item).some((item) => item.props.testID === 'workflow-run-invocation-result-copy')).toBe(false);
        const { IconButton } = await import('@/components/ui/buttons/IconButton');
        expect(screen.root.findAllByType(IconButton).some((button) => button.props.testID === 'workflow-run-invocation-result-copy')).toBe(true);
    });

    it('shows the returned edition in a settled JSON result as report text', async () => {
        const id = '3031dd55-f18f-50de-a9ba-23c9adc4ffdf';
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'inspect', scope: [] }, attempt: '0', logicalInvocationRecordId: 'reported',
            result: { [WORKFLOW_FINAL_REPORT_RESULT_V1]: { summary: 'The stock list is ready.' } } };
        const finalResult = { value: { [WORKFLOW_FINAL_REPORT_RESULT_V1]: `The stock list is ready.\nStock list, version 2 (Artifact ${id})`,
            continuationRevision: 'b'.repeat(40) } };
        const screen = await renderDetail({ progress, finalResult, lifecycle: 'completed' });
        expect(screen.findByTestId('workflow-run-invocation-result-value')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Stock list, version 2');
        expect(screen.getTextContent()).not.toContain(id);
        expect(screen.getTextContent()).not.toContain(finalResult.value.continuationRevision);
    });

    it('reads a final output\'s fields as rows and keeps its nested records\' ids behind Technical details, one line each (DESIGN-REVIEW-DEPLOY-2 receipt)', async () => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'if',
            invocationPath: { blockId: 'reviewedWriters', scope: [] }, attempt: '0', logicalInvocationRecordId: 'final',
            timing: { startedAt: '2026-10-12T10:00:00.000Z', finishedAt: '2026-10-12T10:01:00.000Z' } };
        const value = { destination: 'Reporting', counts: { restored: 3 }, writers: { web: { serviceId: 'svc-994c7bd6115012b1',
            observed: { readiness: 'not_reported', intervalNs: 2000000000 } } } };
        const screen = await renderDetail({ progress, lifecycle: 'completed', finalResult: { value } });
        // The fields that read as words are the result's rows; the nested record is not one of them.
        const { VirtualizedList } = await import('@/components/ui/lists/virtualized');
        const rows = screen.root.findAllByType(VirtualizedList)[0]?.props.data as readonly { key: string; text: string }[];
        expect(rows.map((row) => row.key)).toEqual(['destination', 'counts']);
        expect(rows.map((row) => row.text)).toEqual(['Reporting', 'Restored: 3']);
        const atRest = screen.getTextContent();
        expect(atRest).not.toContain('svc-994c7bd6115012b1');
        expect(atRest).not.toContain('2000000000');
        await screen.pressByTestIdAsync('workflow-run-invocation-result-technical.header');
        const lines = screen.findByTestId('workflow-run-invocation-result-technical.body');
        // Each exact value is its own line under its path, never joined into one paragraph.
        expect(lines?.findAll((node) => node.props.children === 'svc-994c7bd6115012b1').length).toBeGreaterThan(0);
        expect(lines?.findAll((node) => node.props.children === '2000000000').length).toBeGreaterThan(0);
        const { formatWorkflowFieldLabel } = await import('../presentation/workflowValuePresentation');
        const path = ['writers', 'web', 'serviceId'].map((name) => formatWorkflowFieldLabel(name)).join(' · ');
        expect(lines?.findAll((node) => node.props.children === path).length).toBeGreaterThan(0);
    });

    it('keeps a completed Wait\'s question and says it was continued, never unanswered, when it carries no value', async () => {
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'wait',
            invocationPath: { blockId: 'review', scope: [] }, attempt: '0', logicalInvocationRecordId: 'continued',
            timing: { startedAt: '2026-10-12T10:00:00.000Z', finishedAt: '2026-10-12T11:05:00.000Z' } };
        const screen = await renderDetail({ progress, lifecycle: 'completed', waitPrompt: 'Does #1482 fix the crash?' });
        expect(readQuestion(screen)).toBe('Does #1482 fix the crash?');
        expect(screen.findByTestId('workflow-run-invocation-continued')).not.toBeNull();
        expect(screen.findByTestId('workflow-run-invocation-unanswered')).toBeNull();
    });
    it('keeps the link in a finished Wait\'s question a link, as it was while it waited', async () => {
        const waitPrompt = 'Read the [continuity note](https://home.test/artifacts/one) first.';
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'wait',
            invocationPath: { blockId: 'review', scope: [] }, attempt: '0', logicalInvocationRecordId: 'answered', result: 'Done' };
        const screen = await renderDetail({ progress, lifecycle: 'completed', waitPrompt });
        expect(readQuestion(screen)).toBe(waitPrompt);
        expect(screen.findByTestId('workflow-run-invocation-result-value')).not.toBeNull();
    });
    afterEach(async () => {
        standardCleanup();
        try {
            expectNoSessionTransport();
        } finally {
            await connection?.dispose();
            connection = undefined;
            await homes.reset();
            storage.setState(originalState, true);
            publishAppliedActiveServerSnapshot(originalAppliedSnapshot, originalRuntimeAvailable);
        }
    });

    const planProgress = progressWith({
        'plan-1': {
            tool: 'ExitPlanMode',
            kind: 'user_action',
            arguments: { plan: 'Verify the sale page on a phone.' },
            createdAt: 1,
        },
    });

    it('starts the offered plan from its detached step', async () => {
        const onRespondToRequest = vi.fn(async () => {});
        const screen = await renderDetail({ progress: planProgress, onRespondToRequest });
        expect(screen.getTextContent()).toContain('Verify the sale page on a phone.');
        expect(screen.getTextContent()).not.toContain('session.sharing.permissionApprovalsDisabledPublic');
        await screen.pressByTestIdAsync('plan-card-start');
        expect(onRespondToRequest).toHaveBeenCalledExactlyOnceWith({ requestId: 'plan-1', approved: true });
        expectNoSessionTransport();
    });

    it('sends Claude’s offered plan answer through the detached step responder', async () => {
        const toolName = 'ExitPlanMode';
        const toolInput = { plan: 'Verify the sale page on a phone.' };
        const progress = progressWith({
            'claude-plan': {
                tool: toolName,
                kind: 'permission',
                arguments: toolInput,
                createdAt: 1,
                nativeChoices: buildClaudePermissionChoices({ toolName, toolInput, requestId: 'claude-plan' }),
            },
        });
        const onRespondToRequest = vi.fn(async () => {});
        const screen = await renderDetail({ progress, onRespondToRequest });

        await screen.pressByTestIdAsync('plan-card-start');
        expect(onRespondToRequest).toHaveBeenCalledExactlyOnceWith({
            requestId: 'claude-plan', nativeChoice: { requirementId: 'claude-plan', choiceId: 'allow' },
        });
        expectNoSessionTransport();
    });

    it.each([planProgress, permissionProgress, questionProgress])('names the owner on a view-only step', async (progress) => {
        const screen = await renderDetail({ progress, isRunOwner: false });
        expect(screen.getTextContent()).toContain('status.waitingForOwner');
        expect(screen.getTextContent()).not.toContain('session.sharing.permissionApprovalsDisabledPublic');
        for (const control of ['plan-card-start', 'permission-footer.allow', 'ask-user-question.submit']) {
            expect(screen.findByTestId(control)).toBeNull();
        }
        expectNoSessionTransport();
    });

    it.each([
        { card: 'plan', progress: planProgress, control: 'plan-card-start' },
        { card: 'permission', progress: permissionProgress, control: 'permission-footer.allow' },
        { card: 'question', progress: questionProgress, control: 'ask-user-question.submit' },
    ])('keeps the Run owner’s $card read-only while its content is unconfirmed', async ({ progress, control }) => {
        const screen = await renderDetail({ isRunOwner: true, progress, contentUnavailable: true });
        expect(screen.getTextContent()).not.toContain('status.waitingForOwner');
        expect(screen.getTextContent()).not.toContain('session.sharing.permissionApprovalsDisabledPublic');
        expect(screen.getTextContent()).not.toContain('session.sharing.permissionApprovalsDisabledNotGranted');
        expect(screen.getTextContent()).toContain('workflows.run.evidenceStale');
        expect(screen.findByTestId(control)).toBeNull();
    });

    it('answers a tool permission through the canonical card, addressed to the exact Execution Run', async () => {
        const onRespondToRequest = vi.fn(async () => {});
        const screen = await renderDetail({ onRespondToRequest });

        const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        expect(screen.findAllByType(SessionTranscriptSourceProvider).map((root) => root.props.source)).toEqual([
            expect.objectContaining({ kind: 'app', sessionId: 'exec-1', serverId, actions: expect.any(Object) }),
            expect.objectContaining({ kind: 'readOnly', sessionId: 'exec-1', actions: null }),
        ]);
        expect(screen.findByTestId('permission-prompt-card')).toBeTruthy();
        // Structured canonical card data exists, so no raw argument dump.
        expect(screen.getTextContent()).not.toContain('"file_path"');

        await act(async () => { screen.get('permission-footer.allow').props.onPress(); });
        expect(onRespondToRequest).toHaveBeenLastCalledWith({ requestId: 'permission-1', approved: true });

        await act(async () => { screen.get('permission-footer.deny').props.onPress(); });
        expect(onRespondToRequest).toHaveBeenLastCalledWith({ requestId: 'permission-1', approved: false });
        expectNoSessionTransport();
    });

    it('shows canonical busy feedback while a decision is in flight and its alert when it fails', async () => {
        const inFlight = deferred();
        const onRespondToRequest = vi.fn(() => inFlight.promise);
        const screen = await renderDetail({ onRespondToRequest });

        await act(async () => { screen.get('permission-footer.allow').props.onPress(); });
        expect(screen.get('permission-footer.allow').props.accessibilityState)
            .toMatchObject({ disabled: true, busy: true });
        expect(screen.get('permission-footer.deny').props.accessibilityState)
            .toMatchObject({ disabled: true });
        // The opposite press cannot race the answer already in flight.
        await act(async () => { screen.get('permission-footer.deny').props.onPress(); });
        expect(onRespondToRequest).toHaveBeenCalledTimes(1);

        await act(async () => { inFlight.reject(new Error('machine unreachable')); });
        const announcement = screen.tree.root.findAll(node =>
            node.props.role === 'alert' && node.props['aria-live'] === 'assertive'
                && node.findAllByProps({ testID: 'permission-footer.action-error' }).length > 0,
        );
        expect(announcement).toHaveLength(1);
        expect(screen.get('permission-footer.allow').props.accessibilityState)
            .toMatchObject({ disabled: false });
        expectNoSessionTransport();
    });

    it('keeps both decisions withdrawn while the host still holds an unsettled answer for the request', async () => {
        const onRespondToRequest = vi.fn(async () => {});
        const screen = await renderDetail({ onRespondToRequest, pendingRequestIds: new Set(['permission-1']) });

        for (const testID of ['permission-footer.allow', 'permission-footer.deny']) {
            expect(screen.get(testID).props.accessibilityState).toMatchObject({ disabled: true, busy: true });
            await act(async () => { screen.get(testID).props.onPress?.(); });
        }
        expect(onRespondToRequest).not.toHaveBeenCalled();
    });

    it('answers a structured question with choices and free-form text through the canonical question card', async () => {
        const onRespondToRequest = vi.fn(async () => {});
        const screen = await renderDetail({ progress: questionProgress, onRespondToRequest });

        expect(screen.findByTestId('user-action-prompt-card')).toBeTruthy();
        // A question is never offered as Allow/Deny.
        expect(screen.findByTestId('permission-footer.allow')).toBeNull();
        // The visible question names the controls that answer it.
        const group = screen.get('ask-user-question.question:0');
        expect(group.props.role).toBe('group');
        expect(group.props.accessibilityLabel).toBe('Branch: Which branch should the fix land on?');

        await act(async () => { screen.get('ask-user-question.option:0:1').props.onPress(); });
        expect(screen.get('ask-user-question.freeform:0').props.accessibilityLabel)
            .toContain('Branch: Which branch should the fix land on?');
        await act(async () => { screen.get('ask-user-question.freeform:0').props.onChangeText('release'); });
        await act(async () => { screen.get('ask-user-question.submit').props.onPress(); });

        expect(onRespondToRequest).toHaveBeenCalledWith({
            requestId: 'question-1',
            answers: { 'Which branch should the fix land on?': ['dev', 'release'] },
        });
        // Answered: the canonical submitted summary replaces the form.
        expect(screen.findByTestId('ask-user-question.submit')).toBeNull();
        expect(screen.getTextContent()).toContain('dev, release');
        expectNoSessionTransport();
    });

    it('sends the native structured question IDs from the displayed choice', async () => {
        const onRespondToRequest = vi.fn(async () => {});
        const screen = await renderDetail({ onRespondToRequest, progress: progressWith({
            'question-1': { tool: 'AskUserQuestion', kind: 'user_action', createdAt: 1, arguments: {
                title: 'Claude question',
                questions: [{ id: 'adulthood-age', question: 'Does adulthood begin at 18 or 21 for this review?',
                    selection: 'single', required: true, allowCustom: true,
                    options: [{ id: 'choice-1', label: '18' }, { id: 'choice-2', label: '21' }] }],
            } },
        }) });

        await act(async () => { screen.get('ask-user-question.option:0:0').props.onPress(); });
        await act(async () => { screen.get('ask-user-question.submit').props.onPress(); });

        expect(onRespondToRequest).toHaveBeenCalledWith({
            requestId: 'question-1', answers: { 'adulthood-age': ['choice-1'] },
        });
        expectNoSessionTransport();
    });

    it('reports a failed answer through the canonical question error and keeps the form answerable', async () => {
        const onRespondToRequest = vi.fn(async () => { throw new Error('machine unreachable'); });
        const screen = await renderDetail({ progress: questionProgress, onRespondToRequest });

        await act(async () => { screen.get('ask-user-question.option:0:0').props.onPress(); });
        await act(async () => { screen.get('ask-user-question.submit').props.onPress(); });

        expect(screen.readModals()).toMatchObject([{ type: 'alert', title: 'common.error', message: 'errors.failedToSendMessage' }]);
        // An untyped failure is said in words; its raw text is not shown as the reason.
        expect(screen.getTextContent()).not.toContain('machine unreachable');
        await screen.pressByTestIdAsync('web-modal-button-0');
        await waitForHomeGovernance(() => expect(screen.readModals()).toEqual([]));
        expect(screen.get('ask-user-question.submit').props.accessibilityState)
            .toMatchObject({ disabled: false });
    });

    it('offers no decision while the exact evidence is unconfirmed, and never borrows Session authority', async () => {
        const permission = await renderDetail({ contentUnavailable: true });
        expect(permission.findByTestId('permission-prompt-card')).toBeTruthy();
        expect(permission.findByTestId('permission-footer.allow')).toBeNull();
        expect(permission.findByTestId('permission-footer.deny')).toBeNull();
        standardCleanup();

        const question = await renderDetail({ progress: questionProgress, contentUnavailable: true });
        expect(question.findByTestId('user-action-prompt-card')).toBeTruthy();
        expect(question.findByTestId('ask-user-question.submit')).toBeNull();
        expect(question.get('ask-user-question.option:0:0').props.accessibilityState)
            .toMatchObject({ disabled: true });
        expectNoSessionTransport();
    });
});
