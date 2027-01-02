import { readExecutionRunInputTranscriptOutcome } from '@happier-dev/session-core/transcript';
import { publishRuntimeSessionEvent } from '@/agent/runtime/session/transcripts/publishRuntimeSessionEvent';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import {
    createActionExecutor, createWorkflowAccountRunActionOwner, deriveWorkflowSessionInputLocalIdV2,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { projectWorkflowRetainedRuntimeSelectionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowDetachedExecutionRunStepExecutor } from '@/daemon/workflows/executionRunStepExecutor';
import { createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { DurableWorkflowCoordinatorStore } from '@/daemon/workflows/production';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/socketRpc';
import { readSessionAgentActivityHeadlineFromMetadata } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import * as z from 'zod/mini';
import type { RpcHandlerMap, RpcHandlerContext } from '@/api/rpc/types';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { ExecutionRunPublicStateSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createDeferred } from '@/testkit/async/deferred';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { getAgentStaticModels } from '@happier-dev/agents';

import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import type { ExecutionRunState } from './executionRunTypes';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { createExecutionRunDiagnosticError, createExecutionRunRefusedToolDiagnostic } from './errors';
import { createRetainedExecutionRunInputDelivery } from './pending/retainedExecutionRunInputDelivery';
import { createExactTurnUsageAccumulator } from '@/usage/exactTurnUsage';
import { ScmComparisonSchema, readActionCompletionRunObservationV1, ExecutionRunGetResponseSchema } from '@happier-dev/protocol';
import { startExecutionRun } from './startExecutionRun';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { resolveCliVoicePromptPreparation } from '@/agent/prompts/library/resolveCliVoicePromptStackBlocks';
import { createTestExecutionRunHostRuntime } from './testkit';
import type { ExecutionRunPublicState } from '@happier-dev/protocol';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { finishExecutionRun } from './finishExecutionRun';
import { publishExecutionRunTurn } from './publishExecutionRunTurn';
import { stopExecutionRun } from './executionRunStop';
import { ScmDiffSummaryProfile } from './kinds/scmDiffSummary/ScmDiffSummaryProfile';
import { readOrCreateSavedScmResult } from './kinds/scmDiffSummary/publishSavedScmDiffSummaryTurn';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import type { RegisterExecutionRunOccurrence } from './runOccurrenceWitness';
import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { createStreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import { SessionMessageReplyMutationV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { waitForSessionInputResult } from '@/session/services/sendSessionMessage';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import axios from 'axios';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { CommittedTranscriptMessageOptions } from '@/api/session/transcriptPort';
import { normalizeRawMessage, normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { resolveToolTranscriptSidechainId } from '../../../../../../ui/sources/components/tools/shell/views/resolveToolTranscriptSidechainId';
import { ScmDiffSummaryPublicationReceiptSchema } from '@happier-dev/protocol/scm/diffSummaryResult';
import { ScmDiffSummaryGenerateOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { HappierMetaEnvelopeSchema } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { AgentSessionRuntimeEvent, AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecutionRunHostRuntime } from './executionRunHostRuntime';
import { createNativeAgentExecutionRunHostRuntime, createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { createNativeSessionBoundary, createVoiceSessionContextLease } from './testkit/nativeSessionContext';
import { createLazyExecutionRunHostRuntime } from './hostRuntime/lazy';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { readScmDiffSummaryPublicationReceipt } from '../../../../../../ui/sources/sync/domains/scm/diffSummary/publicationReceipt';
import { withCodexNativeAttachFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import type { ExecutionRunPendingInputBinding } from '@/api/session/client/transport/sessionClientInteractionApi';
import { createHostSubagentStore } from '@/session/subagents/hostSubagentStore';
import { createPluginSubagentsService } from '@/session/subagents/pluginSubagentsService';
import { createExecutionRunHelperObserver } from '@/agent/runtime/identity/metadata/executionRunHelperObservation';
import { applySessionOwnerRuntimeFacts, type SessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { projectExecutionRunSessionUpdateState } from './publicState';
import { createOpenCodeManagedCustodyFixture } from './testkit/openCodeManagedCustody';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { observeWorkflowDetachedRunRecovery } from '@/daemon/workflows/detachedRunRecovery';
import { createWorkflowInvocationRecoveryFactWriter, createWorkflowRunRecoveryReader } from '@/daemon/workflows/recovery';
import { createWorkflowInvocationRecoveryObserver, observeWorkflowInvocationRecoveryEvidence } from '@/daemon/workflows/invocationRecoveryObserver';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { createOpenCodeAgentRuntime } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly';
import { createContextFixture as createOpenCodeContextFixture } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';
import { resumeBackendControllerForResumableRun } from './resumeBackendController';
import { projectSessionProviderInputRuntimeIssue, resolveSessionProviderInputBlockReason, type SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';

const TEST_BACKEND_ID = `${'test'}.${'agent'}` as never;

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(
    () => import('@/plugins/projection/registry/builtIn/locators.testkit'),
);
vi.mock('node:fs', async (importOriginal) =>
    createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>()));
beforeEach(() => {
    vi.stubEnv('HAPPIER_CLAUDE_PATH', process.execPath);
    vi.stubEnv('HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED', '0');
});
afterEach(() => vi.unstubAllEnvs());

type RuntimeEvent = Parameters<NonNullable<ExecutionRunBackendController['backend']['subscribeRuntimeEvents']>>[0] extends (
    event: infer E,
) => void ? E : never;

/**
 * A Session-owned retained Run composed through the bridge's real retained
 * attachment: the canonical occurrence witness registration, retained input
 * delivery and public-state projection are all production code. Only the
 * provider runtime (its event stream) and the parent Session's Pending transport
 * are boundaries.
 */
function composeRetainedRun(admissionFailure?: 'rejected' | 'outcomeUnknown', onPublicStateUpdated?: (run: ExecutionRunPublicState) => void,
    replyTransportUnavailable = false, committedResultSidechainId = 'sidechain-1', nativeRuntime?: ExecutionRunHostRuntime, detached = false,
    pendingTransport?: Readonly<{
        bindExecutionRunPendingInput?: (binding: ExecutionRunPendingInputBinding) => import('./pending/executionRunPendingInputConsumer').ExecutionRunPendingInputPortLike;
        listExecutionRunPendingDeliveryStatuses?: NonNullable<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sessionInteractionHost']>['session']['listExecutionRunPendingDeliveryStatuses'];
        blockExecutionRunPendingDelivery?: NonNullable<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sessionInteractionHost']>['session']['blockExecutionRunPendingDelivery'];
    }>, sessionMetadata?: Pick<NonNullable<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sessionInteractionHost']>['session'],
        'getMetadataSnapshot' | 'updateMetadata' | 'publishRunHelperActivity'>, canCancel = true) {
    const admittedParts: { text: string; localId: string }[] = [];
    const replyMutations: unknown[] = [];
    let replyRefusal: 'conflict' | undefined;
    let beforeCommittedResultRead: (() => Promise<void>) | undefined;
    const releasedSourceTurns: unknown[] = [];
    const committedResultLookups: string[] = [];
    const transcriptPublications: { body: ACPMessageData; meta?: Record<string, unknown>; localId?: string }[] = [];
    const runtimeLifetime = new AbortController();
    const runtimeEventListeners = new Set<(event: RuntimeEvent) => void>();
    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>(resolve => { resolveTerminal = resolve; });
    const controller = {
        kind: 'backend',
        controllerOccurrenceId: 'retained-occurrence-1',
        backend: nativeRuntime ?? {
            interaction: {
                kind: 'retained_agent_session.v1',
                capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: canCancel },
            },
            deliverInput: async () => ({ status: 'admitted' as const }),
            subscribeRuntimeEvents: (handler: (event: RuntimeEvent) => void) => {
                runtimeEventListeners.add(handler);
                return () => { runtimeEventListeners.delete(handler); };
            },
            getRuntimeLifetimeSignal: () => runtimeLifetime.signal,
            subscribeMessages: () => () => undefined,
            readResumeSupport: async () => true,
            provisionRuntime: async () => ({ runtimeId: 'provider-session-1' }),
            cancel: async () => undefined,
            dispose: async () => undefined,
        },
        backendSupportsResume: true,
        runtimeId: 'provider-session-1',
        buffer: '',
        sidechainStreamBuffer: '',
        sidechainStreamKey: '',
        streamWriter: null,
        cancelled: false,
        turnCount: 0,
        turnEpoch: 0,
        turnInFlight: false,
        turnCancelReason: null,
        turnCancelEpoch: null,
        admittedLiveInterventions: [],
        admittedLiveInterventionsSignal: null,
        lastMarkerWriteAtMs: 0,
        terminalPromise,
        resolveTerminal,
    } as unknown as ExecutionRunBackendController;
    const manager = new ExecutionRunHostBridge({
        parentProvider: TEST_BACKEND_ID,
        cwd: '/repo',
        // The synthetic parent Session supplies its admitted metadata boundary;
        // prompt preparation itself remains the real canonical owner.
        resolveVoicePromptPreparation: async (input) => await resolveCliVoicePromptPreparation({
            ...input,
            sessionMetadata: {},
            // This synthetic parent has no Project attachments; use the
            // producer's explicit-empty contract, not missing host custody.
            projectEntries: [],
        }),
        sendAcp: async (_provider, body, options) => { transcriptPublications.push({ body, meta: options?.meta }); },
        onPublicStateUpdated,
        sessionInteractionHost: {
            session: {
                sessionId: 'session-1',
                enqueueSessionUserMessageWithDisposition: async (input: { text: string; localId: string }) => {
                    admittedParts.push(input);
                    if (admissionFailure && admittedParts.length > 1) return { status: admissionFailure, code: 'admission_boundary_failure' };
                    return { status: 'accepted' as const, localId: input.localId };
                },
                getMetadataSnapshot: sessionMetadata?.getMetadataSnapshot ?? (() => null),
                updateMetadata: sessionMetadata?.updateMetadata ?? vi.fn(),
                publishRunHelperActivity: sessionMetadata?.publishRunHelperActivity,
                updateAgentState: vi.fn(),
                enqueueAgentMessageCommitted: vi.fn(async (_provider: string, body: ACPMessageData, options: CommittedTranscriptMessageOptions) => {
                    transcriptPublications.push({ body, meta: options?.meta, localId: options.localId });
                    return { persisted: true, delivered: true };
                }),
                readCommittedTranscriptMessageByLocalId: async (localId: string) => {
                    committedResultLookups.push(localId);
                    await beforeCommittedResultRead?.();
                    return { type: 'found', message: { id: `committed:${localId}`, localId, sidechainId: committedResultSidechainId,
                        seq: 1, createdAt: 1, updatedAt: 1, content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Committed result' } } } } };
                },
                mutateSessionMessageReply: async (input: unknown) => {
                    SessionMessageReplyMutationV1Schema.parse({ v: 1, sessionId: 'session-1',
                        ...(typeof input === 'object' && input !== null ? input : {}) });
                    replyMutations.push(input);
                    if (replyTransportUnavailable) throw new Error('reply transport unavailable');
                    if (replyRefusal) return { v: 1, ok: false, error: replyRefusal } as const;
                    return { v: 1, ok: true, progress: { v: 1, mode: 'wait', disposition: 'observing' } } as const;
                },
                releaseSessionMessageReplySourceTurn: async (input: unknown) => { releasedSourceTurns.push(input); return { v: 1, ok: true }; },
                bindExecutionRunPendingInput: (_binding: { consume: (input: ExecutionRunAdmittedPendingInputV1) => boolean }) => ({
                    getMetadataSnapshot: () => null,
                    waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
                    shouldAttemptPendingMaterialization: () => false,
                    reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
                    materializeNextPendingMessageSafely: async () => ({ type: 'no_pending' as const }),
                    observeProviderInputSettlement: async () => true,
                    readHomeConnection: () => 1,
                    waitForHomeConnection: async () => {},
                    releaseUndeliveredInput: () => {},
                    readDurableProviderInputAcceptanceV1: async () => 'unknown' as const,
                    dispose: () => undefined,
                }),
                ...pendingTransport,
            },
            machineId: 'machine-1',
            permissionHandler: { handleToolCall: vi.fn() },
        },
    } as ConstructorParameters<typeof ExecutionRunHostBridge>[0]);
    const internals = manager as unknown as {
        runs: Map<string, ExecutionRunState>;
        controllers: Map<string, ExecutionRunBackendController>;
        voiceAgentManager: VoiceAgentManager;
        finishRun: import('./executionRunFinishRun').FinishExecutionRun;
        emitPublicStateUpdated(runId: string): void;
        registerRunOccurrence: RegisterExecutionRunOccurrence;
        createSessionOwnedRunScope(runId: string): import('@/agent/runtime/registry/engineRegistryTypes').ExecutionRunHostRunScopeBinding | null;
        attachRetainedRunSessionInput(input: {
            runId: string; sidechainId: string; controller: ExecutionRunBackendController;
        }): { release(): Promise<void> } | null;
    };
    internals.runs.set('run-1', {
        runId: 'run-1', callId: 'call-1', sidechainId: 'sidechain-1', sessionId: detached ? null : 'session-1', depth: 0,
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        backendId: TEST_BACKEND_ID, instructions: 'Continue.', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
    } as ExecutionRunState);
    internals.controllers.set('run-1', controller);
    const releaseOccurrence = internals.registerRunOccurrence({ runId: 'run-1', sidechainId: 'sidechain-1', controller });
    const retainedAttachment = detached ? { release: async () => undefined }
        : internals.attachRetainedRunSessionInput({ runId: 'run-1', sidechainId: 'sidechain-1', controller });
    if (!retainedAttachment) { releaseOccurrence(); throw new Error('Missing retained Session input attachment'); }
    const attachment = { ...retainedAttachment, release: async () => {
        try { await retainedAttachment.release(); } finally { releaseOccurrence(); }
    } };
    const emitRuntimeEvent = (event: Record<string, unknown>) => {
        if (!runtimeEventListeners.size) throw new Error('retained delivery did not subscribe to runtime events');
        for (const listener of runtimeEventListeners) listener(event as RuntimeEvent);
    };
    const prepareScmInput = async (localId: string) => {
        let run = internals.runs.get('run-1')!;
        const input = run.intentInput && typeof run.intentInput === 'object' ? run.intentInput as Record<string, unknown> : {};
        if (run.intent !== 'scm_diff_summary' || !ScmComparisonSchema.safeParse(input.comparison).success) return;
        // This synthetic runtime event fixture does not run prepareStart or
        // Pending delivery. Exercise their real saved-state admission here.
        if (!input.resultId) {
            const saved = await readOrCreateSavedScmResult(run, run.structuredMeta?.payload);
            run = { ...run, intentInput: { ...input, resultId: saved.result.resultId, resultInitialInputId: localId } };
            const initial = await ScmDiffSummaryProfile.onStarted?.({ start: run, rawText: '', finishedAtMs: 1 });
            run = { ...run, structuredMeta: initial?.structuredMeta, latestToolResult: initial?.toolResultOutput };
            internals.runs.set('run-1', run);
        }
        await ScmDiffSummaryProfile.onBeforeRetainedInput?.({ start: run, localId });
    };
    const acceptInput = async (localId: string, turnId: string) => {
        await prepareScmInput(localId);
        emitRuntimeEvent({ kind: 'input-accepted', sessionId: 'session-1', sequence: 1, emittedAtMs: 1,
            inputIds: [localId], delivery: { kind: 'newTurn', turnId } });
    };
    return { manager, internals, attachment, emitRuntimeEvent, acceptInput, prepareScmInput, runtimeLifetime, admittedParts,
        replyMutations, releasedSourceTurns, committedResultLookups, transcriptPublications,
        refuseReply: () => { replyRefusal = 'conflict'; },
        beforeCommittedResultRead: (hook: () => Promise<void>) => { beforeCommittedResultRead = hook; } };
}

function composeDetachedCustodyRun(params: Readonly<{
    runId: string;
    cwd: string;
    backendId: 'opencode' | 'codex';
    providerSessionId: string;
    requester: NonNullable<ExecutionRunState['requesterWorkAttributionV1']>;
}>) {
    const { runId, cwd, backendId, providerSessionId, requester } = params;
    const manager = new ExecutionRunHostBridge({ cwd, happyHomeDir: cwd, runtimeAccountId: 'installed-custodian',
        parentProvider: backendId, sendAcp: async () => {} });
    const internals = manager as unknown as {
        runs: Map<string, ExecutionRunState>;
        controllers: Parameters<typeof resumeBackendControllerForResumableRun>[0]['controllers'];
        finishRun: import('./executionRunFinishRun').FinishExecutionRun;
        emitPublicStateUpdated(id: string): void;
        registerRunOccurrence: RegisterExecutionRunOccurrence;
    };
    const backendTarget = { kind: 'builtInAgent', agentId: backendId } as const;
    // Load the prior occurrence's retained facts. Real recovery installs the next
    // controller, runtime subscription and exact witness before any new Send.
    internals.runs.set(runId, { runId, callId: 'call-1', sidechainId: 'sidechain-1', sessionId: null,
        backendId, backendTarget, depth: 0, instructions: 'Earlier detached instruction', intent: 'delegate',
        permissionMode: 'read_only', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming',
        status: 'cancelled', startedAtMs: 1, requesterWorkAttributionV1: requester,
        resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId } });
    const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId: null, cwd },
        isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
            reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
    return { manager, rpc,
        read: () => rpc.executionRunGet!(null, { runId, includeStructured: false }, { requesterWorkAttributionV1: requester }),
        resume: (createRuntime: () => ExecutionRunHostRuntime) => resumeBackendControllerForResumableRun({
            runId, run: manager.get(runId)!, runs: internals.runs, controllers: internals.controllers,
            budgetRegistry: null, createRuntime, sendAcp: async () => {}, parentProvider: backendId, streamedTranscriptSession: null,
            writeActivityMarker: async () => {}, getNowMs: Date.now, finishRun: internals.finishRun.bind(manager),
            onPublicStateUpdated: internals.emitPublicStateUpdated.bind(manager), registerRunOccurrence: internals.registerRunOccurrence.bind(manager),
        }),
    };
}

function createRetainedOpenCodeBackend(
    provider: Awaited<ReturnType<typeof createOpenCodeManagedCustodyFixture>>,
    runId: string,
    prepareRuntimeFailureRecovery?: Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['options']['prepareRuntimeFailureRecovery'],
) {
    return createLazyExecutionRunHostRuntime({ resolveRuntime: async () => {
        const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
            agent: { id: 'opencode' }, signal: provider.signal });
        return createNativeAgentExecutionRunHostRuntime({
            runtime, openRun: (runtime.sessions?.open as AgentConversationOpener | undefined),
            lease: { pluginId: 'happier.agent.opencode', pluginVersion: '0.0.0', agentId: 'opencode',
                localAgentId: 'opencode', occurrenceId: 'opencode-custody-exit', isCurrent: () => !provider.signal.aborted },
            generationSignal: provider.signal, supportsResume: true, services: Promise.resolve(provider.services),
            options: { cwd: provider.cwd, runId, scope: 'detached', backendId: 'opencode', permissionMode: 'read_only',
                ...(prepareRuntimeFailureRecovery ? { prepareRuntimeFailureRecovery } : {}),
                isolation: { env: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' } },
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
        });
    } });
}

describe('ExecutionRunHostBridge retained exact input observation', () => {
    it.each(['delegate', 'scm_commit_message'] as const)('keeps a %s Run configuration notice in the steps of the Run', async intent => {
        const { internals, attachment, transcriptPublications } = composeRetainedRun();
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent,
            ...(intent === 'scm_commit_message' ? { runClass: 'bounded', retentionPolicy: 'ephemeral' } : {}),
        });
        try {
            const publish = async () => await publishRuntimeSessionEvent({
                session: internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession(), agentId: 'opencode',
                event: { type: 'runtime-config-outcome', runtime: 'opencode-server', status: 'unsupported',
                    message: 'A native configuration notice.' },
            });
            await expect(publish()).resolves.toEqual({ status: 'custodied' });
            // A resumed Run writes through the controller of its new opening.
            internals.controllers.set('run-1', { ...internals.controllers.get('run-1')!, controllerOccurrenceId: 'resumed-occurrence' });
            await expect(publish()).resolves.toEqual({ status: 'custodied' });
            const ownStep = expect.objectContaining({ sidechainId: 'sidechain-1' });
            expect(transcriptPublications.map(({ body }) => body).filter(body =>
                body.type === 'event' && body.data.type === 'runtime-config-outcome')).toEqual([ownStep, ownStep]);
        } finally { await attachment.release(); }
    });

    it.each([
        { status: 'succeeded', outcome: { finish: 'stop' } },
        { status: 'failed', outcome: { error: { name: 'UnknownError', data: { message: 'Fixture helper failed' } } } },
        { status: 'cancelled', outcome: undefined },
    ] as const)('publishes the OpenCode helper lifecycle under its Session Run in agent activity ($status)', async ({ status, outcome }) => {
        const runId = 'run-1';
        const childId = 'native-spruce';
        const title = 'Spruce Helper';
        const provider = await createOpenCodeManagedCustodyFixture({
            accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1',
        }, { childMessages: { [childId]: [{ info: {
            id: 'native-result', sessionID: childId, role: 'assistant', ...outcome, time: { created: 1, completed: 2 },
        } }] } });
        let metadata = createTestMetadata({ path: provider.cwd });
        const seen = new Map<string, string>();
        const sessionMetadata = {
            getMetadataSnapshot: () => metadata,
            updateMetadata: async (update: (current: typeof metadata) => typeof metadata) => {
                metadata = update(metadata);
                const activity = readSessionAgentActivityHeadlineFromMetadata(metadata);
                for (const entry of [...(activity?.activeEntries ?? []), ...(activity?.recentEntries ?? [])]) {
                    if (entry.runId === runId && entry.title === title) seen.set(entry.status, entry.entryId);
                }
            },
            publishRunHelperActivity: async (fact: NonNullable<SessionOwnerRuntimeFacts['runHelperActivity']>) => {
                await sessionMetadata.updateMetadata(current => applySessionOwnerRuntimeFacts(current, { runHelperActivity: fact }));
            },
        };
        let revision = 0;
        const observer = createPluginSubagentsService({
            store: createHostSubagentStore(),
            identity: {
                pluginId: 'happier.agent.opencode', contributionId: 'opencode', parentSessionId: 'session-1',
                sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-gen', installSource: 'npm' },
            },
            isCurrent: () => !provider.signal.aborted,
            durableCustody: {
                availability: () => ({ status: 'available' }),
                normalizeGroupId: groupId => groupId,
                list: async () => [],
                async mutate(input) {
                    return { id: input.subagentId, parentSessionId: 'session-1', revision: String(++revision),
                        updatedAtMs: Date.now(), status: input.status, nativeChild: input.nativeChild };
                },
                async retire() {},
            },
        });
        const subagents = createExecutionRunHelperObserver({
            runId, backendId: 'opencode', observer, isCurrent: () => !provider.signal.aborted,
            publish: sessionMetadata.publishRunHelperActivity,
        });
        const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
            agent: { id: 'opencode' }, signal: provider.signal });
        const native = createNativeAgentSessionInteractionHostRuntime({
            runtime, services: Promise.resolve(provider.services),
            lease: { pluginId: 'happier.agent.opencode', pluginVersion: '0.0.0', agentId: 'opencode',
                localAgentId: 'opencode', occurrenceId: 'opencode-run-helper', isCurrent: () => !provider.signal.aborted },
            options: { cwd: provider.cwd, runId, scope: 'session_owned', backendId: 'opencode', permissionMode: 'read_only',
                isolation: { env: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' } },
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
            createSessionContext: ({ services, signal }) =>
                createVoiceSessionContextLease({ services, signal, subagents, async dispose() {} }),
        });
        const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
        const fixture = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend, false, undefined, sessionMetadata);
        try {
            await backend.provisionRuntime();
            await provider.emitEvents([
                { type: 'session.created', properties: { info: { id: childId, parentID: provider.nativeSessionId, title } } },
            ]);
            await vi.waitFor(() => expect([...seen.keys()]).toEqual(['running']));
            if (outcome) {
                await provider.emitEvents([{ type: 'session.idle', properties: { sessionID: childId } }]);
                await vi.waitFor(() => expect(provider.childMessagesRead).toContain(childId));
            } else {
                expect(await fixture.manager.stop(runId)).toMatchObject({ ok: true });
            }
            await vi.waitFor(() => expect([...seen.keys()]).toEqual(['running', status]));
            expect(seen.get(status)).toBe(seen.get('running'));
        } finally {
            try {
                await fixture.attachment.release();
                await backend.dispose();
            } finally { await provider.dispose(); }
        }
    });

    it.each([
        { first: 'Session', localInputId: 'named-input' }, { first: 'Session', localInputId: undefined },
        { first: 'direct sender', localInputId: 'named-input' }, { first: 'direct sender', localInputId: undefined },
    ])('writes the answer to a directly sent message once when the $first finishes the turn first (input $localInputId)', async ({ first, localInputId }) => {
        const listeners = new Set<(event: RuntimeEvent) => void>();
        const completion = createDeferred<void>();
        const lifetime = new AbortController();
        let inputId: string | undefined;
        const backend = {
            interaction: { kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
            deliverInput: async (_runtimeId: string, _input: unknown, meta?: { localId?: string }) => { inputId = meta?.localId; return { status: 'admitted' as const }; },
            waitForTurnCompletion: () => completion.promise,
            subscribeRuntimeEvents: (handler: (event: RuntimeEvent) => void) => { listeners.add(handler); return () => { listeners.delete(handler); }; },
            getRuntimeLifetimeSignal: () => lifetime.signal, subscribeMessages: () => () => undefined, readResumeSupport: async () => true,
            provisionRuntime: async () => ({ runtimeId: 'provider-session-1' }), cancel: async () => undefined, dispose: async () => undefined,
        } as unknown as ExecutionRunHostRuntime;
        const { manager, internals, attachment, transcriptPublications } = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend);
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, ioMode: 'request_response' });
        const controller = internals.controllers.get('run-1')!;
        const emit = (event: Record<string, unknown>) => { for (const listener of [...listeners]) listener({ sessionId: 'session-1', sequence: 1, emittedAtMs: 1, ...event } as RuntimeEvent); };
        const answers = () => transcriptPublications.filter(({ body }) => body.type === 'message' && body.message === 'The answer.');
        const finishInSession = async () => { emit({ kind: 'turn-complete', turnId: 'native-turn' }); await controller.pendingHostBarrier; };
        const finishForSender = async () => { const settled = controller.directTurnCompletion!.settled; completion.resolve(); await settled; };
        try {
            await expect(manager.send('run-1', { message: 'A question', ...(localInputId ? { localInputId } : {}) })).resolves.toMatchObject({ ok: true });
            emit({ kind: 'input-accepted', inputIds: [inputId], delivery: { kind: 'newTurn', turnId: 'native-turn' } });
            controller.buffer = 'The answer.';
            for (const finish of first === 'Session' ? [finishInSession, finishForSender] : [finishForSender, finishInSession]) await finish();
            expect(answers()).toHaveLength(1);
        } finally { await attachment.release(); }
    });

    it('reads back the retained Run answer produced without streaming', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput, transcriptPublications } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        try {
            await acceptInput('no-stream-input', 'no-stream-turn');
            controller.buffer = 'The answer.';
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'no-stream-turn' });
            await controller.pendingHostBarrier;
            await expect(readExecutionRunInputTranscriptOutcome({
                sidechainId: 'sidechain-1', localId: 'no-stream-input', acceptedTurnId: 'no-stream-turn', materializedSeq: 1,
                transcript: {
                    openContent: content => content.t === 'plain' ? content.v : null,
                    readPage: async () => transcriptPublications.map(({ body, meta, localId }, index) => ({
                        seq: index + 2, id: localId, content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider: 'test.agent', body, meta }) },
                    })),
                },
            })).resolves.toMatchObject({ kind: 'completed', finalAssistantText: 'The answer.' });
        } finally { await attachment.release(); }
    });

    it.each([
        { selectedAuth: { kind: 'profile', serviceId: 'happier.provider.codex/codex', profileId: 'private-profile' },
            expected: { profileId: 'private-profile' } },
        { selectedAuth: { kind: 'group', serviceId: 'happier.provider.codex/codex', groupId: 'private-pool', profileId: 'private-profile' },
            expected: { groupId: 'private-pool', profileId: null } },
    ])('discloses the waiting $selectedAuth.kind only on its owner’s exact Get', async ({ selectedAuth, expected }) => {
        const broadcasts: ExecutionRunPublicState[] = [];
        const { manager, internals, attachment, emitRuntimeEvent } = composeRetainedRun(undefined, run => broadcasts.push(run));
        const sessionId = 'session-1';
        const runId = 'run-1';
        const accountId = 'run-owner';
        internals.runs.get(runId)!.admittedAccountId = accountId;
        const makeExecutor = (runtimeAccountId: string) => createExecutionRunRpcActionExecutor({
            manager, context: { sessionId, cwd: '/repo', runtimeAccountId, serverId: 'test-home' },
            isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null,
                maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) },
        });
        const handlers: RpcHandlerMap = new Map();
        registerExecutionRunActionRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } },
            { executor: makeExecutor(accountId), defaultSessionId: sessionId, serverId: 'test-home', runtimeAccountId: accountId });
        const owner: RpcHandlerContext = { authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } };
        const guest: RpcHandlerContext = { authorization: { kind: 'session.write', sessionId } };
        const get = (caller: RpcHandlerContext) => handlers.get(SESSION_RPC_METHODS.EXECUTION_RUN_GET)!({ runId }, caller);
        const strictPublic = z.strictObject(ExecutionRunPublicStateSchema.shape);
        try {
            emitRuntimeEvent({ kind: 'recovery-waiting', turnId: 'blocked-turn', reason: 'usage_limit',
                recovery: { status: 'waiting', resetAtMs: 200, nextCheckAtMs: 100, selectedAuth } });
            const ownerGet = await get(owner);
            expect(ownerGet).toMatchObject({
                run: { runId, usageLimitRecovery: { status: 'waiting' } },
                usageLimitRecoveryTarget: { kind: selectedAuth.kind, serviceId: selectedAuth.serviceId, ...expected },
            });
            const guestGet = await get(guest);
            expect(guestGet).toEqual({ run: ownerGet.run });
            const guestList = await handlers.get(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)!({}, guest);
            const strictList = z.strictObject({ runs: z.array(strictPublic) });
            expect(strictList.parse(guestList).runs).toEqual([guestGet.run]);
            expect(broadcasts.length).toBeGreaterThan(0);
            for (const broadcast of broadcasts) strictPublic.parse(broadcast);
            const publicPayloads = JSON.stringify([guestGet, guestList, broadcasts]);
            for (const secret of ['usageLimitRecoveryTarget', selectedAuth.serviceId, 'private-pool', 'private-profile']) {
                expect(publicPayloads).not.toContain(secret);
            }

            const boundAgent = (requesterAccountId: string) => ({
                surface: 'agent', authority: 'account_automation', serverId: 'test-home',
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                rpcSessionAuthorization: owner.authorization,
                actionRequestAttributionV1: { requestRef: 'turn-2',
                    requester: { accountId: requesterAccountId, serverId: 'test-home' },
                    persona: { serverId: 'test-home', sessionId }, origin: null },
            } as const);
            const agentExecutor = makeExecutor('installed-custodian');
            await expect(agentExecutor.execute('execution.run.get', { sessionId, runId }, boundAgent(accountId)))
                .resolves.toMatchObject({ ok: true, result: { usageLimitRecoveryTarget: { ...expected } } });
            await expect(agentExecutor.execute('execution.run.get', { sessionId, runId }, boundAgent('other-account')))
                .resolves.toEqual({ ok: true, result: guestGet });

            emitRuntimeEvent({ kind: 'recovery-wait-ended', turnId: 'blocked-turn' });
            const settled = await get(owner);
            expect(settled.run).not.toHaveProperty('usageLimitRecovery');
            expect(settled).not.toHaveProperty('usageLimitRecoveryTarget');
        } finally { await attachment.release(); }
    });

    it('publishes a detached Run wait after retaining the interrupted input', () =>
        withTempDir('happier-detached-run-wait-', async home => {
            vi.stubEnv('HAPPIER_HOME_DIR', home);
            reloadConfiguration();
            const { manager, attachment, emitRuntimeEvent } = composeRetainedRun(undefined, undefined, false, 'sidechain-1', undefined, true);
            const interruptedInput = { turnId: 'refused-turn', continuationInputId: 'continuation', text: 'Continue.', reachedAgent: true };
            try {
                const updated = manager.waitForRunStateChange('run-1', AbortSignal.timeout(5_000));
                emitRuntimeEvent({ kind: 'recovery-waiting', turnId: interruptedInput.turnId, reason: 'usage_limit',
                    recovery: { status: 'waiting', resetAtMs: 200, nextCheckAtMs: 100, selectedAuth: { kind: 'own' } },
                    providerSessionId: 'provider-session', interruptedInput });
                const beforeCheckpoint = manager.getPublic('run-1');
                await updated;
                expect(beforeCheckpoint?.usageLimitRecovery).toBeUndefined();
                expect(manager.getPublic('run-1')?.usageLimitRecovery).toMatchObject({ status: 'waiting' });
                await expect(readRetainedExecutionRunRecord('run-1')).resolves.toMatchObject({ state: { interruptedInput } });
            } finally {
                await attachment.release();
                vi.unstubAllEnvs();
                reloadConfiguration();
            }
        }));

    it('observes a protected attached Run after its admitted requester settings are unavailable', async () => {
        const { manager, internals, attachment, emitRuntimeEvent } = composeRetainedRun();
        const sessionId = 'session-1';
        const runId = 'run-1';
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const installedAccountId = 'installed-custodian';
        const run = internals.runs.get(runId)!;
        run.requesterWorkAttributionV1 = requester;
        const readProtectedRunSettings = vi.fn(async () => {
            throw new PluginError({ code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Run settings are unavailable' });
        });
        const executor = createExecutionRunRpcActionExecutor({
            manager, context: { sessionId, cwd: '/repo', runtimeAccountId: requester.accountId, readProtectedRunSettings },
            isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) },
        });
        const agent = {
            surface: 'agent', authority: 'account_automation', serverId: requester.serverId,
            actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            machineAdmission: { actorAccountId: requester.accountId, custodianAccountId: installedAccountId,
                machineId: requester.machineId, installationId: requester.installationId, role: 'use', encryptionMode: 'plain' },
        } as const;
        const ownerReceipt = resolveSocketRpcSameAccountSessionAuthorizationV1(SESSION_RPC_METHODS.EXECUTION_RUN_GET, sessionId);
        const accountReader = {
            surface: 'rpc', authority: 'present_user',
            ...(ownerReceipt?.kind === 'session.write' ? { rpcSessionAuthorization: ownerReceipt } : {}),
        } as const;
        const request = { sessionId, runId };
        const outsider = { ...agent, machineAdmission: { ...agent.machineAdmission, actorAccountId: installedAccountId } };
        try {
            const read = await executor.execute('execution.run.get', request, accountReader);
            expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
            if (!read.ok) throw new Error(read.errorCode);
            expect(ExecutionRunGetResponseSchema.parse(read.result).run).toMatchObject({ runId, status: 'running' });

            run.requesterWorkAttributionV1 = { ...requester, accountId: installedAccountId };
            const otherRequestersRun = await executor.execute('execution.run.get', request, accountReader);
            expect(otherRequestersRun).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
            run.requesterWorkAttributionV1 = requester;

            const foreignRead = await executor.execute('execution.run.get', request, outsider);
            expect(foreignRead).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
            const foreignWait = await executor.execute('execution.run.wait', request, outsider);
            expect(foreignWait).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });

            const waiting = createDeferred<void>();
            const waitForTerminal = manager.waitForTerminal.bind(manager);
            vi.spyOn(manager, 'waitForTerminal').mockImplementation((...args) => {
                waiting.resolve();
                return waitForTerminal(...args);
            });
            const wait = executor.execute('execution.run.wait', { ...request, condition: 'terminal' }, agent);
            await Promise.race([waiting.promise, wait.then(result => {
                throw new Error('Wait returned before the Run finished: ' + JSON.stringify(result));
            })]);
            emitRuntimeEvent({ kind: 'runtime-ended', sessionId, sequence: 1, emittedAtMs: 2,
                cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
            const terminal = await wait;
            expect(terminal, JSON.stringify(terminal)).toMatchObject({ ok: true });
            if (!terminal.ok) throw new Error(terminal.errorCode);
            expect(ExecutionRunWaitResultSchema.parse(terminal.result)).toMatchObject({
                ok: true, status: 'failed', result: { run: { runId, status: 'failed', error: { code: 'native_process_exited' } } },
            });
            expect(readProtectedRunSettings).not.toHaveBeenCalled();
        } finally { await attachment?.release(); }
    });

    it('admits a plain detached Run Get once through the RPC executor', async () => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const runId = 'single-admission-run';
        const cwd = process.cwd();
        const { manager } = composeDetachedCustodyRun({ runId, cwd, backendId: 'codex', providerSessionId: 'provider-session-1', requester });
        const executor = createExecutionRunRpcActionExecutor({ manager, context: { sessionId: null, cwd },
            isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
        const getForRequest = vi.spyOn(manager, 'getForRequest');
        const context = { surface: 'rpc', authority: 'present_user', requesterWorkAttributionV1: requester } as const;
        const request = { sessionId: null, runId, includeStructured: false };
        await expect(executor.execute('execution.run.get', request, context)).resolves.toMatchObject({
            ok: true, result: { run: { runId, status: 'cancelled' } },
        });
        const admittedLookups = getForRequest.mock.calls.length;
        const outsider = { ...context, requesterWorkAttributionV1: { ...requester, accountId: 'installed-custodian' } };
        const denied = await executor.execute('execution.run.get', request, outsider);
        expect(denied).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
        expect(denied).toEqual(await executor.execute('execution.run.get', { ...request, runId: 'absent-run' }, outsider));
        expect(admittedLookups).toBe(1);
    });

    it.each([
        { outcome: 'managed process exit', localInputId: 'original-open-code-input' },
        { outcome: 'inventory HTTP 503', localInputId: 'original-open-code-input' },
        { outcome: 'inventory HTTP 503', localInputId: undefined },
    ] as const)('keeps a native OpenCode input uncertain after $outcome (caller input $localInputId)', async ({ outcome, localInputId }) => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const provider = await createOpenCodeManagedCustodyFixture(requester);
        const runId = 'open-code-custody-exit';
        const backend = createRetainedOpenCodeBackend(provider, runId);
        const { manager, rpc, read, resume } = composeDetachedCustodyRun({ runId, cwd: provider.cwd, backendId: 'opencode',
            providerSessionId: provider.nativeSessionId, requester });
        const actionRequestId = 'original-open-code-request';
        const events: RuntimeEvent[] = [];
        const unsubscribe = backend.subscribeRuntimeEvents?.(event => events.push(event));
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            await expect(rpc.executionRunGet!(null, { runId }, {
                requesterWorkAttributionV1: { ...requester, accountId: 'installed-custodian' },
            })).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
            if (outcome === 'managed process exit') {
                await expect(backend.deliverInput(runId, { text: ' ' }, { localId: 'malformed-input' }))
                    .resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'opencode_input_missing_text' } });
                expect(provider.submissions).toEqual([]);
            }
            const sent = rpc.detachedExecutionRunSend!(null, { runId, message: 'Submit once',
                ...(localInputId ? { localInputId } : {}) }, {
                requesterWorkAttributionV1: requester, actionRequestId,
            });
            // The inventory request proves the provider's 204 reached OpenCode's
            // interaction owner. The native inventory has not answered yet.
            await Promise.race([provider.inventoryRequested, sent.then(result => {
                throw new Error(`OpenCode Send settled before inventory (${result.ok ? 'accepted' : result.errorCode})`);
            })]);
            expect(provider.submissions).toEqual([[{ type: 'text', text: 'Submit once' }]]);
            if (outcome === 'managed process exit') {
                const nativeTurnFailure = expect(backend.waitForTurnCompletion!()).rejects.toMatchObject({
                    executionRunErrorCode: 'opencode_input_custody_unknown',
                });
                await provider.exitProcess();
                await nativeTurnFailure;
            } else {
                provider.releaseInventory();
            }
            const result = await sent;
            expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_send_outcome_unknown',
                ...(outcome === 'inventory HTTP 503' ? { failureCause: { requestId: actionRequestId, httpStatus: 503 } } : {}) });
            await manager.waitForTerminal(runId);
            const receipt = ExecutionRunGetResponseSchema.parse(await read());
            const uncertainty = events.filter(event => event.kind === 'input-custody-unknown');
            expect(uncertainty).toEqual([expect.objectContaining({ inputIds: [localInputId ?? expect.any(String)] })]);
            expect(JSON.stringify({ result, receipt })).not.toContain('PRIVATE_NATIVE_INVENTORY_FAILURE');
            if (localInputId) {
                expect(receipt.run.inputTurns?.last).toMatchObject({ state: 'failed', inputIds: [localInputId],
                    error: { code: 'execution_run_send_outcome_unknown' } });
                const observe = () => observeWorkflowDetachedExecutionRunInput({ runId, localInputId, get: read });
                const witness = await observe();
                expect(witness).toMatchObject({ kind: 'outcome_uncertain', code: 'execution_run_send_outcome_unknown',
                    ...(outcome === 'inventory HTTP 503' ? { failureCause: { requestId: actionRequestId, httpStatus: 503 } } : {}) });
                provider.releaseInventory();
                expect(await observe()).toEqual(witness);
            } else {
                expect(receipt.run.inputTurns?.current).toBeUndefined();
                expect(receipt.run.inputTurns?.last).toBeUndefined();
                expect(JSON.stringify({ result, receipt })).not.toContain(uncertainty[0]!.inputIds[0]);
                expect(await read()).toEqual(receipt);
            }
            expect(provider.submissions).toHaveLength(1);
            expect(provider.requestsAfterExit).toEqual([]);
            if (outcome === 'managed process exit') {
                // A separate retained recovery may submit new work. It consumes
                // the admitted requester and provider identity of the failed Run.
                const retained = manager.get(runId)!;
                expect(retained.requesterWorkAttributionV1).toEqual(requester);
                const reopened = await createOpenCodeManagedCustodyFixture(retained.requesterWorkAttributionV1!, {
                    giveNativeInputId: true, cwd: provider.cwd,
                });
                const replacement = createRetainedOpenCodeBackend(reopened, runId);
                try {
                    await expect(resume(() => replacement)).resolves.toMatchObject({ ok: true });
                    await expect(rpc.detachedExecutionRunSend!(null, { runId, message: 'New work', localInputId: 'next-input' }, {
                        requesterWorkAttributionV1: requester,
                    })).resolves.toEqual({ ok: true, runActivity: 'woken' });
                    expect(ExecutionRunGetResponseSchema.parse(await read()).run.inputTurns?.current)
                        .toMatchObject({ state: 'active', inputIds: ['next-input'] });
                    expect(provider.submissions).toHaveLength(1);
                    expect(reopened.submissions).toEqual([[{ type: 'text', text: 'New work' }]]);
                } finally { try { await replacement.dispose(); } finally { await reopened.dispose(); } }
            }
        } finally {
            provider.releaseInventory();
            unsubscribe?.();
            try { await backend.dispose(); } finally { await provider.dispose(); }
        }
    });

    it.each(['confirmed exit', 'failed observation'] as const)(
      'keeps a Run input uncertain after %s before OpenCode answers its prompt', async (processOutcome) => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const provider = await createOpenCodeManagedCustodyFixture(requester, { holdPromptResponse: true });
        const runId = 'open-code-exit-awaiting-response';
        const backend = createRetainedOpenCodeBackend(provider, runId);
        const { manager, rpc, read, resume } = composeDetachedCustodyRun({ runId, cwd: provider.cwd, backendId: 'opencode',
            providerSessionId: provider.nativeSessionId, requester });
        const events: RuntimeEvent[] = [];
        const unsubscribe = backend.subscribeRuntimeEvents?.(event => events.push(event));
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            const sent = rpc.detachedExecutionRunSend!(null, { runId, message: 'Submit once', localInputId: 'held-input' }, {
                requesterWorkAttributionV1: requester, actionRequestId: 'held-request',
            });
            // OpenCode has the prompt; its HTTP response is still outstanding when the process exits.
            await Promise.race([provider.promptReceived, sent.then(result => {
                throw new Error(`OpenCode Send settled before the prompt arrived (${result.ok ? 'accepted' : result.errorCode})`);
            })]);
            if (processOutcome === 'confirmed exit') await provider.exitProcess();
            else await provider.failProcessObservation();
            await expect(sent).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_send_outcome_unknown' });
            expect(events.filter(event => event.kind === 'input-custody-unknown'))
                .toEqual([expect.objectContaining({ inputIds: ['held-input'] })]);
            await manager.waitForTerminal(runId);
            expect(ExecutionRunGetResponseSchema.parse(await read()).run.inputTurns?.last).toMatchObject({
                state: 'failed', inputIds: ['held-input'], error: { code: 'execution_run_send_outcome_unknown',
                    runtimeIssueV1: { source: processOutcome === 'confirmed exit' ? 'agent_process_exit' : 'agent_session_error' } },
            });
            const observation = await observeWorkflowDetachedExecutionRunInput({ runId, localInputId: 'held-input', get: read });
            if (processOutcome === 'confirmed exit') expect(observation?.kind === 'outcome_uncertain'
                && observation.uncertainPriorEffects).toEqual({ activity: 'stopped' });
            else expect(observation).not.toHaveProperty('uncertainPriorEffects');
            expect(provider.submissions).toHaveLength(1);
            expect(provider.requestsAfterExit).toEqual([]);
        } finally {
            unsubscribe?.();
            try { await backend.dispose(); } finally {
                const disposal = provider.dispose();
                // The failed OS observation also prevents the managed owner from proving teardown.
                if (processOutcome === 'failed observation') await expect(disposal).rejects.toMatchObject({
                    errors: [expect.objectContaining({ code: 'plugin_managed_service_establishment_failed',
                        data: expect.objectContaining({ failureCause: expect.objectContaining({ phase: 'managed_service.stop' }) }),
                    })],
                });
                else await disposal;
            }
        }
    });

    it('keeps a Run input uncertain when the prompt connection drops after OpenCode read it', async () => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const provider = await createOpenCodeManagedCustodyFixture(requester, { resetPromptConnection: true });
        const runId = 'open-code-prompt-connection-reset';
        const backend = createRetainedOpenCodeBackend(provider, runId);
        const { manager, rpc, read, resume } = composeDetachedCustodyRun({ runId, cwd: provider.cwd, backendId: 'opencode',
            providerSessionId: provider.nativeSessionId, requester });
        const events: RuntimeEvent[] = [];
        const unsubscribe = backend.subscribeRuntimeEvents?.(event => events.push(event));
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            const sent = rpc.detachedExecutionRunSend!(null, { runId, message: 'Submit once', localInputId: 'reset-input' }, {
                requesterWorkAttributionV1: requester, actionRequestId: 'reset-request',
            });
            // The lost response sends the controller to the native inventory, which cannot answer either.
            await Promise.race([provider.inventoryRequested, sent.then(result => {
                throw new Error(`OpenCode Send settled before its inventory read (${result.ok ? 'accepted' : result.errorCode})`);
            })]);
            provider.releaseInventory();
            await expect(sent).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_send_outcome_unknown' });
            expect(events.filter(event => event.kind === 'input-custody-unknown'))
                .toEqual([expect.objectContaining({ inputIds: ['reset-input'] })]);
            await manager.waitForTerminal(runId);
            expect(ExecutionRunGetResponseSchema.parse(await read()).run.inputTurns?.last).toMatchObject({
                state: 'failed', inputIds: ['reset-input'], error: { code: 'execution_run_send_outcome_unknown' },
            });
            const observed = await observeWorkflowDetachedExecutionRunInput({ runId, localInputId: 'reset-input', get: read });
            expect(observed).toMatchObject({ kind: 'outcome_uncertain', code: 'execution_run_send_outcome_unknown' });
            expect(observed).not.toHaveProperty('uncertainPriorEffects');
            expect(provider.submissions).toHaveLength(1);
        } finally {
            unsubscribe?.();
            try { await backend.dispose(); } finally { await provider.dispose(); }
        }
    });

    it.each(['before', 'after'] as const)(
      'settles the exact Workflow input when its process exits %s Send acknowledgement', async (when) => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const { accountId, machineId } = requester;
        const provider = await createOpenCodeManagedCustodyFixture(requester, { giveNativeInputId: when === 'after' });
        const runId = 'retained-open-code-conversation';
        const workflowRunId = 'workflow-open-code-exit';
        const rootRecordId = 'workflow-open-code-root';
        const backend = createRetainedOpenCodeBackend(provider, runId);
        const { manager, rpc, read, resume } = composeDetachedCustodyRun({ runId, cwd: provider.cwd, backendId: 'opencode',
            providerSessionId: provider.nativeSessionId, requester });
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
        const blockId = 'send';
        const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
        const workspace = { machineId, directory: provider.cwd, checkoutRootPath: provider.cwd };
        const origin = { kind: 'direct' } as const;
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition: { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only',
                conversation: { kind: 'shared_run' } }, blocks: [{ kind: 'step', id: blockId,
                document: { text: 'Send from Workflow', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
            context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'detached_run' },
                workspaceTarget: { project: workspace }, origin,
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
            admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true,
                readActionContract: async () => { throw new Error('there is no Action block'); } },
        });
        if (!accepted.ok) throw new Error(accepted.error.code);
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: workflowRunId },
            acceptedSnapshot: accepted.snapshot,
        }));
        const storage = createWorkflowRunStorageTestkit({ runId: workflowRunId, accountId, machineId, origin, acceptedEnvelope });
        const sealCheckpoint = (checkpoint: Parameters<typeof sealWorkflowCheckpointStoredEnvelopeV1>[0]['checkpoint']) =>
            serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId: workflowRunId }, checkpoint,
            }));
        const inputAcknowledged = createDeferred();
        const start = async () => {
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId, runId: workflowRunId,
                    recordId: rootRecordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                    blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootRecordId },
            }));
            const checkpoint = { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
                frontier: { nextBlockOrdinal: 0, paused: false } } as const;
            await storage.execute({ operation: 'initialize', runId: workflowRunId, expectedRevision: 0,
                checkpointEnvelope: sealCheckpoint(checkpoint), rootInvocation: { id: rootRecordId, contentEnvelope } });
            const store = await DurableWorkflowCoordinatorStore.load({
                accountId, runId: workflowRunId, parentAttempt: 0, rootRecordId, revision: storage.run().revision,
                encryption: { witness, runCrypto: { mode: 'plain' } }, checkpoint, storage,
            });
            const coordinator = createTestWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
                requesterWorkAttributionV1: requester,
                resolveWorkspace: async () => ({ ok: true, workspace }),
                executeStep: createWorkflowDetachedExecutionRunStepExecutor({
                    actionExecutor: createActionExecutor({ ...rpc, detachedExecutionRunSend: async (...args) => {
                        const reply = await rpc.detachedExecutionRunSend!(...args);
                        if (reply.ok) inputAcknowledged.resolve();
                        return reply;
                    } }), workDepth: 0,
                    buildActionContext: () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
                        requesterWorkAttributionV1: requester }),
                    // The preceding occurrence is loaded from its retained facts above.
                    resolveSharedRunConversation: async () => ({ runId, machineId, directory: provider.cwd,
                        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1({ agentTarget, permissionMode: 'read-only' }) }),
                    resolveProducerConversation: async () => null,
                }),
            });
            const result = await coordinator.run({ ...accepted.snapshot, runId: workflowRunId });
            return { result, interruptParent: () => storage.execute({ operation: 'transition', runId: workflowRunId,
                state: result.state, expectedRevision: store.revision, checkpointEnvelope: sealCheckpoint(store.checkpoint) }) };
        };
        const credentials = { token: 'fixture', encryption: null };
        const createRecoveryReader = () => createWorkflowRunRecoveryReader({ accountId, machineId,
            storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
                ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] } : storage.execute(operation, options) },
            resolveAccountEncryption: async () => ({ kind: 'available', witness }),
            reconcileInvocation: createWorkflowInvocationRecoveryObserver({ credentials, machineId,
                actionExecutor: createActionExecutor(rpc),
                nativeActionRuns: { get: read, wait: read,
                    stop: async () => { throw new Error('an exited input must not be stopped again'); } },
            }),
        });
        const history = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId,
            definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
            resolveEncryption: async () => ({ kind: 'available', witness }),
            normalizeAbsolutePath: path => path,
            randomBytes: () => { throw new Error('plain_history_uses_no_keys'); },
            observeRecovery: ({ run, progress }) => observeWorkflowInvocationRecoveryEvidence({
                runId: run.id, credentials, machineId: run.machineId, progress, getRun: read,
            }),
        });
        const readStep = async () => WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(
            await history.execute({ actionId: 'workflow.run.invocations.list', input: { runId: workflowRunId, includeContent: true },
                context: { surface: 'ui', authority: 'present_user' } }),
        ).invocationDetails?.filter(row => row.progress.invocationPath.blockId === blockId);
        let work: ReturnType<typeof start> | undefined;
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            work = start();
            await Promise.race([when === 'before' ? provider.inventoryRequested : inputAcknowledged.promise,
                work.then(({ result }) => {
                    throw new Error(`Workflow settled before the observed boundary: ${JSON.stringify(result)}`);
                })]);
            expect(provider.submissions).toEqual([[{ type: 'text', text: 'Send from Workflow' }]]);
            await provider.exitProcess();
            const { result, interruptParent } = await work;
            const code = when === 'before' ? 'execution_run_send_outcome_unknown' : 'opencode_managed_server_unhealthy';
            expect(result).toMatchObject({ state: 'interrupted', reason: code });
            await manager.waitForTerminal(runId);
            const first = await readStep();
            expect(first).toMatchObject([{ index: { lifecycle: when === 'before' ? 'outcome_uncertain' : 'failed' },
                progress: { reason: { code } } }]);
            const recordId = first![0]!.index.id;
            const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: workflowRunId,
                invocationRecordId: recordId });
            expect(ExecutionRunGetResponseSchema.parse(await read()).run.inputTurns?.last)
                .toMatchObject({ state: 'failed', inputIds: [localInputId],
                    error: { runtimeIssueV1: { source: 'agent_process_exit' } } });
            if (when === 'after') {
                expect(first![0]!.progress).not.toHaveProperty('uncertainPriorEffects');
                return;
            }
            await expect(observeWorkflowDetachedExecutionRunInput({ runId, localInputId: 'unrelated-workflow-input', get: read }))
                .resolves.toEqual({ kind: 'outcome_uncertain', code: 'execution_run_input_not_observed' });
            expect(storage.run().state).toBe('running');
            await createRecoveryReader()('control', undefined, workflowRunId);
            expect(await readStep()).toEqual(first);
            await interruptParent();
            // The new recovery reader uses the durable progress and the surviving Run record after restart.
            const recover = createRecoveryReader();
            await recover('startup', undefined, workflowRunId);
            expect(await readStep()).toMatchObject([{ index: { id: recordId, lifecycle: 'needs_attention' },
                progress: { uncertainPriorEffects: { activity: 'stopped' } } }]);
            const context = { surface: 'ui', authority: 'present_user' } as const;
            await expect(history.execute({ actionId: 'workflow.run.invocations.get',
                input: { runId: workflowRunId, invocationId: recordId }, context }))
                .resolves.toMatchObject({ invocation: { recoveryAvailability: { retry: { kind: 'available' } } } });
            await expect(history.execute({ actionId: 'workflow.run.cancel',
                input: { runId: workflowRunId, expectedRevision: storage.run().revision }, context }))
                .resolves.toMatchObject({ intent: 'cancel_requested' });
            await recover('control', undefined, workflowRunId);
            expect(await readStep()).toMatchObject([{ index: { id: recordId, lifecycle: 'cancelled' },
                progress: { uncertainPriorEffects: { activity: 'stopped' } } }]);
            expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
            expect(provider.submissions).toHaveLength(1);
            expect(provider.requestsAfterExit).toEqual([]);
        } finally {
            provider.releaseInventory();
            try { await backend.dispose(); } finally {
                await provider.dispose();
                await work?.catch(() => undefined);
            }
        }
    });

    it.each(['managed exit', 'refused read'] as const)(
      'preserves the typed receipt from %s during retained Workflow Stop settlement', async (outcome) => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const { accountId, machineId } = requester;
        const runId = 'retained-open-code-stop';
        const workflowRunId = 'workflow-open-code-stop';
        const rootId = 'workflow-stop-root';
        const invocationId = 'workflow-stop-input';
        const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: workflowRunId, invocationRecordId: invocationId });
        const actionRequestId = `${localInputId}:execution-run-send`;
        const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
        const storage = createWorkflowRunStorageTestkit({ runId: workflowRunId, accountId, machineId,
            origin: { kind: 'direct' }, acceptedEnvelope: 'fixture-admitted-workflow' });
        const execution = { kind: 'detached_run', runId, localInputId, runtimeSelection: {} } as const;
        // Supply the previous claimant's admitted Workflow row at the Home storage boundary.
        const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId: workflowRunId,
                recordId: root ? rootId : invocationId, sequence: root ? '0' : '1', parentRecordId: root ? null : rootId,
                memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: root ? '$root' : 'send', scope: [] },
                blockKind: root ? 'root' : 'step', attempt: '0', logicalInvocationRecordId: root ? rootId : invocationId,
                ...(root ? {} : { execution }) },
        }));
        await storage.execute({ operation: 'initialize', runId: workflowRunId, expectedRevision: 0,
            checkpointEnvelope: 'fixture-checkpoint', rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
        await storage.execute({ operation: 'invocations.admit', runId: workflowRunId, expectedRevision: storage.run().revision,
            checkpointEnvelope: 'fixture-checkpoint', invocations: [{ id: invocationId, sequence: '1', parentRecordId: rootId,
                memberOrdinal: '0', lifecycle: 'running', contentEnvelope: seal(false) }] });
        storage.requestControl('cancelled');
        const writer = createWorkflowInvocationRecoveryFactWriter({ accountId, run: storage.run(), parentAttempt: 0,
            encryption: { witness, runCrypto: { mode: 'plain' } }, storage });
        const invocation = await writer.readInvocation(invocationId);
        if (!invocation || invocation.progress.execution?.kind !== 'detached_run') throw new Error('Missing retained Workflow input');
        const provider = await createOpenCodeManagedCustodyFixture(requester);
        const backend = createRetainedOpenCodeBackend(provider, runId);
        const { manager, rpc, read, resume } = composeDetachedCustodyRun({ runId, cwd: provider.cwd, backendId: 'opencode',
            providerSessionId: provider.nativeSessionId, requester });
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            const sent = rpc.detachedExecutionRunSend!(null, { runId, message: 'Send from Workflow', localInputId }, {
                requesterWorkAttributionV1: requester, actionRequestId,
            });
            await Promise.race([provider.inventoryRequested, sent.then(result => {
                throw new Error(`Send settled before OpenCode accepted the HTTP input: ${JSON.stringify(result)}`);
            })]);
            const actions = createActionExecutor(rpc);
            if (outcome === 'refused read') {
                const requestId = 'host-read-after-stop';
                const failureCause = { phase: 'execution.run.get', errorClass: 'Error',
                    errorCode: 'execution_run_target_unavailable', httpStatus: 503 } as const;
                let stopped = false;
                const recovered = await observeWorkflowDetachedRunRecovery({ machineId, actionExecutor: actions, nativeActionRuns: {
                    stop: async () => {
                        stopped = true;
                        return { ok: true };
                    },
                    get: async () => stopped ? { ok: false, errorCode: 'execution_run_target_unavailable',
                        error: 'Run observation refused', requestId, failureCause } : await read(),
                } }, { execution: invocation.progress.execution, terminalParent: true, cancellationRequested: true });
                expect(recovered).toEqual({ kind: 'unresolved', code: 'execution_run_target_unavailable',
                    failureCause: { ...failureCause, requestId } });
                expect(provider.submissions).toEqual([[{ type: 'text', text: 'Send from Workflow' }]]);
                return;
            }
            const stop = vi.fn(async () => {
                // The native process exits after recovery reads the pending input and before Stop reaches the Run.
                await provider.exitProcess();
                await expect(sent).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_send_outcome_unknown' });
                await manager.waitForTerminal(runId);
                return await rpc.executionRunStop!(null, { runId }, { requesterWorkAttributionV1: requester });
            });
            const observed = await observeWorkflowDetachedRunRecovery({ machineId, actionExecutor: actions,
                nativeActionRuns: { get: read, stop } }, { execution: invocation.progress.execution,
                terminalParent: true, cancellationRequested: true });
            expect(stop).toHaveBeenCalledOnce();
            const last = ExecutionRunGetResponseSchema.parse(await read()).run.inputTurns?.last;
            const failureCause = last?.error?.failureCause;
            expect(last).toMatchObject({ state: 'failed', inputIds: [localInputId], error: {
                code: 'execution_run_send_outcome_unknown', failureCause: { requestId: actionRequestId },
            } });
            expect(observed).toEqual({ kind: 'outcome_uncertain', code: 'execution_run_send_outcome_unknown', failureCause,
                uncertainPriorEffects: { activity: 'stopped' } });
            await writer.commitObservation(invocation, observed, { deferRootRefresh: true });
            const history = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId,
                definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
                resolveEncryption: async () => ({ kind: 'available', witness }), normalizeAbsolutePath: path => path,
                randomBytes: () => { throw new Error('plain_history_uses_no_keys'); } });
            const result = await history.execute({ actionId: 'workflow.run.invocations.list',
                input: { runId: workflowRunId, includeContent: true }, context: { surface: 'ui', authority: 'present_user' } });
            const step = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(result).invocationDetails
                ?.filter(row => row.index.id === invocationId);
            expect(step).toMatchObject([{ index: { lifecycle: 'cancelled' },
                progress: { reason: { code: 'execution_run_send_outcome_unknown', failureCause },
                    uncertainPriorEffects: { activity: 'stopped' } } }]);
            expect(provider.submissions).toEqual([[{ type: 'text', text: 'Send from Workflow' }]]);
            expect(provider.requestsAfterExit).toEqual([]);
        } finally {
            provider.releaseInventory();
            try { await backend.dispose(); } finally { await provider.dispose(); }
        }
    });

    it.each(['session', 'execution_run'] as const)('settles the admitted OpenCode %s turn and its occurrence on managed process exit', async (scope) => {
        const provider = await createOpenCodeManagedCustodyFixture({ accountId: 'original-requester', serverId: 'test-home',
            machineId: 'machine-1', installationId: 'installation-1' }, { giveNativeInputId: true });
        const common = { ctx: { ...createOpenCodeContextFixture({ managedServerBaseUrl: 'http://127.0.0.1' }),
            exec: provider.services.exec, managedServices: provider.services.managedServices },
            directory: provider.cwd, endpoint: { mode: 'managed-spawn' as const }, signal: provider.signal };
        const id = 'observed-native-scope';
        try {
            const assembly = scope === 'session'
                ? await createOpenCodeServerRuntimeAssembly({ ...common, happierSessionId: id,
                    request: { kind: 'create', sessionId: id, cwd: provider.cwd } })
                : await createOpenCodeServerRuntimeAssembly({ ...common, executionRunId: id,
                    request: { kind: 'create', runId: id, cwd: provider.cwd,
                        profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, input: { text: 'Start work' } } });
            const events: (AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1)[] = [];
            const watch = assembly.runtime.watch((event: AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1) => events.push(event));
            try {
                await expect(assembly.runtime.send({ inputIds: ['accepted-input'], input: { text: 'Keep working' },
                    delivery: { kind: 'newTurn', turnId: 'active-turn' } })).resolves.toMatchObject({ status: 'admitted' });
                await provider.exitProcess();
                await vi.waitFor(() => expect(events.filter(event => event.kind === 'turn-failed')).toEqual([
                    expect.objectContaining({ kind: 'turn-failed', turnId: 'active-turn', diagnostic: expect.objectContaining({
                        code: 'opencode_managed_server_unhealthy', details: expect.objectContaining({ source: 'agent_process_exit' }),
                    }) }),
                ]));
                await vi.waitFor(() => expect(events.filter(event => event.kind === 'runtime-ended')).toEqual([
                    expect.objectContaining({ cause: 'processExited', diagnostic: expect.objectContaining({
                        code: 'opencode_managed_server_unhealthy', details: expect.objectContaining({ source: 'agent_process_exit' }),
                    }) }),
                ]));
                expect(events.some(event => event.kind === 'input-custody-unknown')).toBe(false);
                expect(provider.submissions).toEqual([[{ type: 'text', text: 'Keep working' }]]);
                expect(provider.requestsAfterExit).toEqual([]);
            } finally { await watch.dispose(); await assembly.dispose(); }
        } finally { await provider.dispose(); }
    });

    it.each(['without recovery', 'after recovery declines'] as const)('ends a detached OpenCode Run that loses its process during launch (%s)', async (mode) => {
        const runId = 'run-1';
        const provider = await createOpenCodeManagedCustodyFixture({
            accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1',
        }, { giveNativeInputId: true });
        const recoveryStarted = createDeferred();
        const recoveryDecision = createDeferred<{ status: 'failed' }>();
        const backend = createRetainedOpenCodeBackend(provider, runId, mode === 'after recovery declines' ? async () => {
            recoveryStarted.resolve();
            return recoveryDecision.promise;
        } : undefined);
        const { manager, attachment } = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend, true);
        try {
            await backend.provisionRuntime({ initialPrompt: 'Keep working from launch' });
            await provider.promptReceived;
            expect(manager.getPublic(runId)?.status).toBe('running');
            await provider.exitProcess();
            if (mode === 'after recovery declines') {
                await recoveryStarted.promise;
                await new Promise<void>(resolve => setImmediate(resolve));
                recoveryDecision.resolve({ status: 'failed' });
            }
            await vi.waitFor(() => expect(manager.getPublic(runId)).toMatchObject({
                status: 'failed', error: { code: 'opencode_managed_server_unhealthy' },
            }));
            expect(provider.submissions).toEqual([[{ type: 'text', text: 'Keep working from launch' }]]);
        } finally {
            recoveryDecision.resolve({ status: 'failed' });
            try { await attachment.release(); await backend.dispose(); } finally { await provider.dispose(); }
        }
    });

    it('ends a Session-owned OpenCode Run when its process exits and recovery declines', async () => {
        const runId = 'run-1';
        const provider = await createOpenCodeManagedCustodyFixture({
            accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1',
        }, { giveNativeInputId: true });
        const recoveryDecision = createDeferred<{ status: 'failed' }>();
        const recoveryStarted = createDeferred();
        const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
            agent: { id: 'opencode' }, signal: provider.signal });
        const native = createNativeAgentSessionInteractionHostRuntime({
            runtime, services: Promise.resolve(provider.services),
            lease: { pluginId: 'happier.agent.opencode', pluginVersion: '0.0.0', agentId: 'opencode',
                localAgentId: 'opencode', occurrenceId: 'opencode-session-run-exit', isCurrent: () => !provider.signal.aborted },
            options: { cwd: provider.cwd, runId, scope: 'session_owned', backendId: 'opencode', permissionMode: 'read_only',
                isolation: { env: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' } },
                prepareRuntimeFailureRecovery: async () => {
                    recoveryStarted.resolve();
                    return recoveryDecision.promise;
                },
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
        const { manager, attachment } = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend);
        try {
            await backend.provisionRuntime();
            await expect(backend.deliverInput(runId, { text: 'Keep working' }, { localId: 'accepted-input', turnId: 'turn-1' }))
                .resolves.toMatchObject({ status: 'admitted' });
            await provider.promptReceived;
            expect(manager.getPublic(runId)?.status).toBe('running');
            await provider.exitProcess();
            await recoveryStarted.promise;
            await new Promise<void>(resolve => setImmediate(resolve));
            recoveryDecision.resolve({ status: 'failed' });
            await vi.waitFor(() => expect(manager.getPublic(runId)).toMatchObject({
                status: 'failed', error: { code: 'opencode_managed_server_unhealthy' },
                inputTurns: { last: { state: 'failed', error: { code: 'opencode_managed_server_unhealthy' } } },
            }));
        } finally {
            recoveryDecision.resolve({ status: 'failed' });
            try { await attachment.release(); await backend.dispose(); } finally { await provider.dispose(); }
        }
    });

    it('ends a retained OpenCode Run when its managed process exits after input admission', async () => {
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const provider = await createOpenCodeManagedCustodyFixture(requester, { giveNativeInputId: true });
        const runId = 'open-code-admitted-process-exit';
        const backend = createRetainedOpenCodeBackend(provider, runId);
        const { rpc, read, resume } = composeDetachedCustodyRun({ runId, cwd: provider.cwd, backendId: 'opencode',
            providerSessionId: provider.nativeSessionId, requester });
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            await expect(rpc.detachedExecutionRunSend!(null, { runId, message: 'Keep working', localInputId: 'accepted-input' }, {
                requesterWorkAttributionV1: requester,
            })).resolves.toEqual({ ok: true, runActivity: 'woken' });
            expect(ExecutionRunGetResponseSchema.parse(await read()).run).toMatchObject({ status: 'running' });
            await provider.exitProcess();
            await vi.waitFor(async () => expect(ExecutionRunGetResponseSchema.parse(await read()).run).toMatchObject({
                status: 'failed', error: { code: 'opencode_managed_server_unhealthy' },
                inputTurns: { last: { state: 'failed', inputIds: ['accepted-input'],
                    error: { code: 'opencode_managed_server_unhealthy' } } },
            }));
            expect(provider.submissions).toEqual([[{ type: 'text', text: 'Keep working' }]]);
            expect(provider.requestsAfterExit).toEqual([]);
        } finally { try { await backend.dispose(); } finally { await provider.dispose(); } }
    });

    it.each(['after admission', 'during an Agent report'] as const)('settles a detached Run refusal %s', async scenario => {
        const runId = 'detached-input-refusal';
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const { manager, rpc, read, resume } = composeDetachedCustodyRun({
            runId, cwd: '/repo', backendId: 'opencode', providerSessionId: 'provider-session', requester,
        });
        const firstTurn = createDeferred<string>();
        const secondInput = createDeferred<string>();
        const releaseRefusal = createDeferred();
        const diagnostic = { code: 'provider_input_refused', severity: 'error' as const, message: 'This image format is not supported.' };
        let emit!: (event: AgentExecutionRunConversationEventV1) => void;
        const openRun = createFixtureConversationOpener(() => ({
            watch(listener) { emit = listener; return { dispose() {} }; },
            async send(input) {
                if (input.input.text === 'Refused input') {
                    secondInput.resolve(input.inputIds[0]!);
                    if (scenario === 'during an Agent report') {
                        await releaseRefusal.promise;
                        emit({ kind: 'input-rejected', inputIds: input.inputIds, diagnostic, retryable: false });
                        return { status: 'rejected', diagnostic };
                    }
                    return { status: 'admitted' };
                } else {
                    firstTurn.resolve(input.delivery.turnId);
                }
                emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                return { status: 'admitted' };
            },
            dispose() {},
        }));
        const backend = createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: openRun } }, openRun,
            lease: { pluginId: 'fixture.native', pluginVersion: '1.0.0', agentId: 'fixture.native/default',
                localAgentId: 'default', occurrenceId: 'refusal-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId, scope: 'detached', backendId: 'opencode', permissionMode: 'read_only',
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
            retainedSessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
            supportsResume: true,
        });
        const send = (localInputId: string, message: string) => rpc.detachedExecutionRunSend!(
            null, { runId, localInputId, message }, { requesterWorkAttributionV1: requester },
        );
        const getRun = async () => ExecutionRunGetResponseSchema.parse(await read()).run;
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            await expect(send('first-input', 'First input')).resolves.toMatchObject({ ok: true });
            emit({ kind: 'turn-complete', turnId: await firstTurn.promise });
            await vi.waitFor(async () => expect(await getRun()).toMatchObject({
                turnInFlight: false, inputTurns: { last: { state: 'completed', inputIds: ['first-input'] } },
            }));

            const sent = send('refused-input', 'Refused input');
            const inputId = await secondInput.promise;
            if (scenario === 'after admission') {
                await expect(sent).resolves.toMatchObject({ ok: true });
                emit({ kind: 'input-rejected', inputIds: [inputId], diagnostic, retryable: false });
                await vi.waitFor(async () => expect(await getRun()).toMatchObject({
                    status: 'failed', error: { code: diagnostic.code },
                    inputTurns: { last: { state: 'failed', inputIds: [inputId] } },
                }));
            } else {
                emit({ kind: 'turn-start', turnId: 'own-report', startedBy: 'provider' });
                emit({ kind: 'turn-complete', turnId: 'own-report' });
                await vi.waitFor(async () => expect(await getRun()).toMatchObject({
                    inputTurns: { last: { turnId: 'own-report', state: 'completed' } },
                }));
                releaseRefusal.resolve();
                await expect(sent).resolves.toMatchObject({ ok: false, errorCode: diagnostic.code });
                const settled = await getRun();
                expect(settled).toMatchObject({ status: 'running', turnInFlight: false,
                    inputTurns: { last: { turnId: 'own-report', state: 'completed', inputIds: [] } } });
                expect(settled.inputTurns?.current).toBeUndefined();
                expect(manager.get(runId)?.inputTurns?.last).toMatchObject({ turnId: 'own-report', state: 'completed' });
            }
        } finally {
            releaseRefusal.resolve();
            await backend.dispose();
        }
    });

    it.each(['person', 'agent'] as const)("keeps who stopped an Agent's own turn of a detached Run (%s)", async caller => {
        const runId = 'detached-own-turn-stop';
        const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        const { rpc, read, resume } = composeDetachedCustodyRun({
            runId, cwd: '/repo', backendId: 'opencode', providerSessionId: 'provider-session', requester,
        });
        const firstTurn = createDeferred<string>();
        let emit!: (event: AgentExecutionRunConversationEventV1) => void;
        const openRun = createFixtureConversationOpener(() => ({
            watch(listener) { emit = listener; return { dispose() {} }; },
            async send(input) {
                emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                firstTurn.resolve(input.delivery.turnId);
                return { status: 'admitted' };
            },
            async cancel(input) {
                emit({ kind: 'turn-cancelled', turnId: input.turnId, cause: input.reason });
                return { status: 'requested', turnId: input.turnId };
            },
            dispose() {},
        }));
        const backend = createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: openRun } }, openRun,
            lease: { pluginId: 'fixture.native', pluginVersion: '1.0.0', agentId: 'fixture.native/default',
                localAgentId: 'default', occurrenceId: 'own-turn-stop-fixture', isCurrent: () => true },
            options: { cwd: '/repo', runId, scope: 'detached', backendId: 'opencode', permissionMode: 'read_only',
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
            retainedSessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
            supportsResume: true,
        });
        const getRun = async () => ExecutionRunGetResponseSchema.parse(await read()).run;
        try {
            await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
            await expect(rpc.detachedExecutionRunSend!(null, { runId, localInputId: 'first-input', message: 'First input' },
                { requesterWorkAttributionV1: requester })).resolves.toMatchObject({ ok: true });
            emit({ kind: 'turn-complete', turnId: await firstTurn.promise });
            await vi.waitFor(async () => expect(await getRun()).toMatchObject({ turnInFlight: false }));
            emit({ kind: 'turn-start', turnId: 'own-report', startedBy: 'provider' });
            const turns = await vi.waitFor(async () => {
                const inputTurns = (await getRun()).inputTurns;
                if (inputTurns?.current?.turnId !== 'own-report') throw new Error('The own turn has not started');
                return inputTurns;
            });
            const stopped = await rpc.executionRunCancelTurn!(null,
                { runId, occurrenceId: turns.occurrenceId, turnId: 'own-report' },
                { requesterWorkAttributionV1: requester, authority: caller === 'person' ? 'present_user' : 'agent' });
            expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
            await vi.waitFor(async () => expect((await getRun()).inputTurns?.last)
                .toMatchObject({ turnId: 'own-report', state: 'cancelled' }));
            expect((await getRun()).inputTurns?.last?.stoppedByPerson).toBe(caller === 'person' ? true : undefined);
        } finally {
            await backend.dispose();
        }
    });

    it('settles OpenCode Session Send without inventory when its managed process exits after HTTP 204', async () => {
        const provider = await createOpenCodeManagedCustodyFixture({ accountId: 'original-requester', serverId: 'test-home',
            machineId: 'machine-1', installationId: 'installation-1' });
        try {
            const sessionId = 'open-code-process-exit-session';
            const assembly = await createOpenCodeServerRuntimeAssembly({
                ctx: { ...createOpenCodeContextFixture({ managedServerBaseUrl: 'http://127.0.0.1' }),
                    exec: provider.services.exec, managedServices: provider.services.managedServices },
                directory: provider.cwd, endpoint: { mode: 'managed-spawn' }, signal: provider.signal,
                happierSessionId: sessionId, request: { kind: 'create', sessionId, cwd: provider.cwd },
            });
            const events: AgentSessionRuntimeEvent[] = [];
            const watch = assembly.runtime.watch(event => events.push(event));
            try {
                const sent = assembly.runtime.send({ inputIds: ['session-input'], input: { text: 'Submit once' },
                    delivery: { kind: 'newTurn', turnId: 'session-turn' } });
                await Promise.race([provider.inventoryRequested, sent.then(result => {
                    throw new Error(`OpenCode Session Send settled before inventory (${result.status})`);
                })]);
                await provider.exitProcess();
                await expect(sent).resolves.toMatchObject({ status: 'unavailable', retryable: false,
                    diagnostic: { code: 'opencode_input_custody_unknown' } });
                expect(events.filter(event => event.kind === 'input-custody-unknown')).toEqual([
                    expect.objectContaining({ inputIds: ['session-input'] }),
                ]);
                expect(events.some(event => event.kind === 'input-accepted')).toBe(false);
                expect(provider.submissions).toEqual([[{ type: 'text', text: 'Submit once' }]]);
                expect(provider.requestsAfterExit).toEqual([]);
            } finally { provider.releaseInventory(); await watch.dispose(); await assembly.dispose(); }
        } finally { await provider.dispose(); }
    });

    it.skipIf(process.platform === 'win32')('accepts ID-less retained Codex Send without publishing its private native input ID', async () => {
        await withCodexNativeAttachFixture(async ({ directory, openConfiguredRun, requests, emitNotification }) => {
            const runId = 'codex-input-without-caller-id';
            const providerSessionId = 'fixture-existing-thread';
            const requester = { accountId: 'original-requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
            const factory: { openRun: NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']> } = {
                openRun: request => openConfiguredRun(request.kind === 'resume' ? request.checkpointId : undefined),
            };
            const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => createNativeAgentExecutionRunHostRuntime({
                runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
                openRun: factory.openRun, supportsResume: true,
                lease: { pluginId: 'happier.agent.codex', pluginVersion: '1.0.0', agentId: 'codex',
                    localAgentId: 'codex', occurrenceId: 'codex-id-less', isCurrent: () => true },
                options: { cwd: directory, runId, scope: 'detached', backendId: 'codex', permissionMode: 'read_only',
                    start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
            }) });
            const { read, rpc, resume } = composeDetachedCustodyRun({ runId, cwd: directory, backendId: 'codex', providerSessionId, requester });
            const events: RuntimeEvent[] = [];
            const unsubscribe = backend.subscribeRuntimeEvents?.(event => events.push(event));
            try {
                await expect(resume(() => backend)).resolves.toMatchObject({ ok: true });
                await expect(rpc.detachedExecutionRunSend!(null, { runId, message: 'Continue once' }, {
                    requesterWorkAttributionV1: requester,
                })).resolves.toEqual({ ok: true, runActivity: 'woken' });
                expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
                const admissions = events.filter(event => event.kind === 'input-accepted');
                expect(admissions).toEqual([expect.objectContaining({ inputIds: [expect.any(String)] })]);
                emitNotification('turn/completed', { threadId: providerSessionId, turn: { id: 'provider-turn-1', status: 'completed' } });
                await backend.waitForTurnCompletion?.();
                const receipt = ExecutionRunGetResponseSchema.parse(await read());
                expect(receipt.run.inputTurns?.current).toBeUndefined();
                expect(receipt.run.inputTurns?.last).toBeUndefined();
                expect(JSON.stringify(receipt)).not.toContain(admissions[0]!.inputIds[0]);
            } finally { unsubscribe?.(); await backend.dispose(); }
        });
    });

    it.skipIf(process.platform === 'win32')('keeps a Codex usage-limit cause on the failed native turn through the structured Run read', async () => {
        await withCodexNativeAttachFixture(async ({ openConfiguredSession, emitNotification }) => {
            const native = createNativeAgentSessionInteractionHostRuntime({
                runtime: { sessions: { open: async () => await openConfiguredSession() } },
                lease: { pluginId: 'happier.agent.codex', pluginVersion: '1.0.0', agentId: 'codex',
                    localAgentId: 'codex', occurrenceId: 'quota-cause', isCurrent: () => true },
                options: { cwd: '/repo', runId: 'run-1', scope: 'session_owned', backendId: 'codex', permissionMode: 'read_only' },
                sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
                createSessionContext: ({ services, signal }) => {
                    const lease = createVoiceSessionContextLease({ services, signal, async dispose() {} });
                    return { ...lease, context: { ...lease.context, session: { ...lease.context.session, id: 'actual-happier-session' } } };
                },
            });
            const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
            await backend.provisionRuntime();
            const fixture = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend);
            try {
                await backend.deliverInput('run-1', { text: 'Hello' }, { localId: 'quota-input', turnId: 'quota-turn' });
                const terminal = backend.waitForTurnCompletion?.().catch(() => undefined);
                emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'failed',
                    error: { message: "You've hit your usage limit. Try again at Nov 7, 2026 1:00 PM.",
                        codexErrorInfo: 'UsageLimitExceeded', resetsAt: '2026-11-07T13:00:00Z', requestId: 'req-quota-fixture' } } });
                await terminal;
                await vi.waitFor(() => expect(fixture.manager.getPublic('run-1')?.inputTurns?.last).toMatchObject({ state: 'failed' }));
                // The Run is busy until its conversation says why it stopped.
                await fixture.internals.controllers.get('run-1')!.pendingHostBarrier;
                const rpc = createExecutionRunRpcActionDeps({ manager: fixture.manager,
                    context: { sessionId: 'session-1', cwd: '/repo' }, isExecutionRunsEnabled: () => true,
                    policy: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null,
                        maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
                const read = ExecutionRunGetResponseSchema.parse(await rpc.executionRunGet!('session-1', { runId: 'run-1', includeStructured: true }));
                expect(read.run).toMatchObject({ status: 'running', turnInFlight: false, inputTurns: { last: {
                    inputIds: ['quota-input'], state: 'failed', error: { code: 'usage_limit', runtimeIssueV1: {
                        source: 'usage_limit', usageLimit: { resetAtMs: Date.parse('2026-11-07T13:00:00Z') },
                        failureCause: { failureReason: 'usage_limit', retryable: false, requestId: 'req-quota-fixture' },
                    } },
                } } });
                expect(projectExecutionRunSessionUpdateState(read.run).inputTurns?.last).not.toHaveProperty('error');
            } finally { await fixture.attachment.release(); await backend.dispose(); }
        });
    });

    it.skipIf(process.platform === 'win32').each([
        { ioMode: 'request_response', retentionPolicy: 'resumable' },
        { ioMode: 'streaming', retentionPolicy: 'resumable' },
        { ioMode: 'request_response', retentionPolicy: 'ephemeral' },
    ] as const)('keeps first and fresh targeted Pending input admissible through real Codex ($ioMode, $retentionPolicy)', async ({ ioMode, retentionPolicy }) => {
        await withCodexNativeAttachFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
            const native = createNativeAgentSessionInteractionHostRuntime({
                runtime: { sessions: { open: async () => await openConfiguredSession() } },
                lease: { pluginId: 'happier.agent.codex', pluginVersion: '1.0.0', agentId: 'codex',
                    localAgentId: 'codex', occurrenceId: 'retained-codex-input', isCurrent: () => true },
                options: { cwd: '/repo', runId: 'run-1', scope: 'session_owned', backendId: 'codex', permissionMode: 'read_only' },
                sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
                createSessionContext: ({ services, signal }) => {
                    const lease = createVoiceSessionContextLease({ services, signal, async dispose() {} });
                    return { ...lease, context: { ...lease.context, session: { ...lease.context.session, id: 'actual-happier-session' } } };
                },
            });
            const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
            await backend.provisionRuntime();
            const accepted = new Set<string>();
            let releaseClaims!: () => void;
            const claims = new Promise<void>(resolve => { releaseClaims = resolve; });
            let pendingBinding: ExecutionRunPendingInputBinding | undefined;
            const rows: ExecutionRunAdmittedPendingInputV1[] = [{ role: 'user', content: { type: 'text', text: 'First targeted input' },
                localId: 'first-targeted', authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' }];
            const block = vi.fn(async (_runId: string, localId: string) => {
                const index = rows.findIndex(row => row.localId === localId);
                if (index >= 0) rows.splice(index, 1);
                return true;
            });
            const fixture = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend, false, {
                listExecutionRunPendingDeliveryStatuses: async () => rows.map(row => ({ localId: row.localId!, status: 'queued' as const,
                    deliveryStatus: { status: 'queued' as const } })),
                blockExecutionRunPendingDelivery: block,
                bindExecutionRunPendingInput: binding => { pendingBinding = binding; return {
                    getMetadataSnapshot: () => createTestMetadata(),
                    waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
                    shouldAttemptPendingMaterialization: () => rows.length > 0,
                    reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
                    materializeNextPendingMessageSafely: async () => {
                        await claims;
                        if (binding.foregroundState() !== 'ready') return { type: 'no_pending' as const };
                        const input = rows.shift();
                        if (!input) return { type: 'no_pending' as const };
                        binding.consume(input);
                        return { type: 'materialized' as const, localId: input.localId!, seq: null, content: null };
                    },
                    observeProviderInputSettlement: async outcome => { if (outcome.kind === 'accepted') accepted.add(outcome.localId); return true; },
                    readHomeConnection: () => 1,
                    waitForHomeConnection: async () => {},
                    releaseUndeliveredInput: () => {},
                    readDurableProviderInputAcceptanceV1: async localId => accepted.has(localId) ? 'accepted' as const : 'unknown' as const,
                    dispose() {},
                }; },
            });
            fixture.internals.runs.set('run-1', { ...fixture.internals.runs.get('run-1')!, ioMode, retentionPolicy });
            fixture.internals.controllers.get('run-1')!.runtimeId = 'run-1';
            try {
                // The real pending-change observer can run before any first input is claimed.
                await fixture.manager.reconcilePendingExecutionRunTarget('run-1');
                expect(block).not.toHaveBeenCalled();
                releaseClaims();
                await vi.waitFor(() => expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1));
                await vi.waitFor(() => expect(fixture.manager.getPublic('run-1')?.inputTurns?.current).toMatchObject({ inputIds: ['first-targeted'], state: 'active' }));
                rows.push({ role: 'user', content: { type: 'text', text: 'Fresh targeted input' }, localId: 'fresh-targeted',
                    authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' });
                await fixture.manager.reconcilePendingExecutionRunTarget('run-1');
                expect(block).not.toHaveBeenCalled();
                emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' } });
                await backend.waitForTurnCompletion?.();
                await vi.waitFor(() => expect(fixture.manager.getPublic('run-1')?.inputTurns?.last).toMatchObject({ inputIds: ['first-targeted'], state: 'completed' }));
                pendingBinding!.wake?.();
                await vi.waitFor(() => expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(2));
                await vi.waitFor(() => expect(fixture.manager.getPublic('run-1')?.inputTurns?.current).toMatchObject({ inputIds: ['fresh-targeted'], state: 'active' }));
                emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-2', status: 'completed' } });
                await backend.waitForTurnCompletion?.();
                await vi.waitFor(() => expect(fixture.manager.getPublic('run-1')?.inputTurns?.last).toMatchObject({ inputIds: ['fresh-targeted'], state: 'completed' }));
                expect(accepted.has('first-targeted')).toBe(true);
                expect(accepted.has('fresh-targeted')).toBe(true);
            } finally { releaseClaims(); await fixture.attachment.release(); await backend.dispose(); }
        });
    });

    it.each([
        { runtimeSteerSupport: false, foreground: 'active_unsteerable' },
        { runtimeSteerSupport: true, foreground: 'active_steerable' },
        { runtimeSteerSupport: undefined, foreground: 'active_steerable' },
    ] as const)('uses the opened retained runtime’s Steer support ($runtimeSteerSupport)', async ({ runtimeSteerSupport, foreground }) => {
        const boundary = createNativeSessionBoundary();
        const native = createNativeAgentSessionInteractionHostRuntime({
            runtime: { sessions: { open: async request => ({
                ...await boundary.open(request),
                ...(runtimeSteerSupport === undefined ? {} : { inFlightSteerSupported: runtimeSteerSupport }),
            }) } },
            lease: { pluginId: 'fixture.native', pluginVersion: '1.0.0', agentId: 'fixture.native/default',
                localAgentId: 'default', occurrenceId: 'retained-native-input', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-1', scope: 'session_owned', backendId: TEST_BACKEND_ID, permissionMode: 'read_only' },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
        await backend.provisionRuntime();
        let binding!: ExecutionRunPendingInputBinding;
        const fixture = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend, false, {
            bindExecutionRunPendingInput: inputBinding => {
                binding = inputBinding;
                return {
                    getMetadataSnapshot: () => createTestMetadata(),
                    waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
                    shouldAttemptPendingMaterialization: () => false,
                    reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
                    materializeNextPendingMessageSafely: async () => ({ type: 'no_pending' }),
                    observeProviderInputSettlement: async () => true,
                    readHomeConnection: () => 1,
                    waitForHomeConnection: async () => {},
                    releaseUndeliveredInput: () => {},
                    readDurableProviderInputAcceptanceV1: async () => 'unknown',
                    dispose() {},
                };
            },
        });
        try {
            await backend.deliverInput('run-1', { text: 'Incumbent' }, { localId: 'incumbent', turnId: 'incumbent-turn' });
            await vi.waitFor(() => expect(fixture.manager.getPublic('run-1')?.inputTurns?.current?.state).toBe('active'));
            expect(binding.foregroundState()).toBe(foreground);
            expect(typeof backend.steerInput === 'function').toBe(foreground === 'active_steerable');

            boundary.complete();
            await vi.waitFor(() => expect(binding.foregroundState()).toBe('ready'));
            expect(boundary.inputs.map(input => input.delivery.kind)).toEqual(['newTurn']);
        } finally { await fixture.attachment.release(); await backend.dispose(); }
    });

    it.each(['Stop while waiting', 'native cancel refusal', 'native cancel with explanation', 'native wait refusal'] as const)(
        'settles a retained replacement before native dispatch on %s',
        async (scenario) => {
            const waiting = Promise.withResolvers<void>();
            const incumbentTerminal = Promise.withResolvers<void>();
            const send = vi.fn();
            const failureCause = {
                phase: 'agent.turn_cancel',
                errorClass: 'Error',
                errorCode: 'not_authenticated',
                httpStatus: 401,
                requestId: 'native-interrupt-request',
            };
            const refusal = createExecutionRunDiagnosticError({
                code: 'provider_request_rejected', severity: 'error', details: { failureCause },
            }, 1);
            const backend = createTestExecutionRunHostRuntime({
                onSendPrompt: send,
                async onCancel() {
                    if (scenario === 'native cancel refusal') throw refusal;
                    if (scenario === 'native cancel with explanation') throw new PluginError({
                        code: 'cancel_refused', message: 'A Workspace administrator locked this turn. Bearer fake-cancel-token',
                    });
                },
                async onWaitForTurnCompletion() {
                    waiting.resolve();
                    if (scenario === 'native wait refusal') throw refusal;
                    await incumbentTerminal.promise;
                },
            });
            const { attachment, internals } = composeRetainedRun(
                undefined, undefined, false, 'sidechain-1', backend,
            );
            const controller = internals.controllers.get('run-1')!;
            const { delivery, dispose } = createRetainedExecutionRunInputDelivery({
                runId: 'run-1', runs: new Map(), controller, authorizeProviderEffect: async () => ({ ok: true }),
            });
            try {
                const replacement = delivery.deliver({
                    role: 'user', localId: 'replacement', authorAccountId: 'account-1',
                    content: { type: 'text', text: 'Replace the incumbent turn' },
                    inputAdmissionReceipt: null, pendingProviderAction: 'interrupt_and_send',
                });
                if (scenario === 'Stop while waiting') {
                    await waiting.promise;
                    controller.cancelled = true;
                    incumbentTerminal.resolve();
                    expect(await replacement).toMatchObject({
                        status: 'rejected_before_effect',
                        diagnostic: { code: 'execution_run_not_provisioned' },
                    });
                } else if (scenario === 'native cancel with explanation') {
                    const outcome = await replacement;
                    expect(outcome).toMatchObject({ status: 'rejected_before_effect', reason: 'provider_rejected_before_acceptance',
                        diagnostic: { code: 'cancel_refused', details: { failureCause: {
                            phase: 'turn', providerErrorMessage: expect.stringContaining('A Workspace administrator locked this turn.'),
                        } } }, retryable: false });
                    expect(JSON.stringify(outcome)).not.toContain('fake-cancel-token');
                } else {
                    expect(await replacement).toMatchObject({
                        status: 'rejected_before_effect',
                        reason: 'provider_rejected_before_acceptance',
                        diagnostic: { code: 'provider_request_rejected', details: { failureCause } },
                        retryable: false,
                    });
                }
                expect(send).not.toHaveBeenCalled();
            } finally {
                incumbentTerminal.resolve();
                dispose();
                await attachment.release();
            }
        },
    );

    it('preserves the typed terminal cause of a Pending refusal without native prose', async () => {
        const marker = 'PRIVATE_NATIVE_PENDING_INPUT_BODY';
        const backend: ExecutionRunHostRuntime = {
            ...createTestExecutionRunHostRuntime(),
            deliverInput: async () => ({ status: 'rejected', retryable: false, diagnostic: {
                code: 'provider_input_too_large', severity: 'error', message: marker,
                details: { failureCause: { code: 'provider_input_too_large', phase: 'turn_start',
                    failureReason: 'unknown', retryable: false, requestId: 'native-input-request' } },
            } }),
        };
        let row: ExecutionRunAdmittedPendingInputV1 | undefined = { role: 'user',
            content: { type: 'text', text: 'Follow-up' }, localId: 'refused-input',
            authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' };
        const { manager, attachment, transcriptPublications } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', backend, false, {
                bindExecutionRunPendingInput: binding => ({
                    getMetadataSnapshot: () => createTestMetadata(),
                    waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
                    shouldAttemptPendingMaterialization: () => row !== undefined,
                    reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
                    materializeNextPendingMessageSafely: async () => {
                        if (!row || binding.foregroundState() !== 'ready') return { type: 'no_pending' };
                        const input = row;
                        row = undefined;
                        binding.consume(input);
                        return { type: 'materialized', localId: input.localId!, seq: null, content: null };
                    },
                    observeProviderInputSettlement: async () => true,
                    readHomeConnection: () => 1,
                    waitForHomeConnection: async () => {},
                    releaseUndeliveredInput: () => {},
                    readDurableProviderInputAcceptanceV1: async () => 'unknown',
                    dispose: () => undefined,
                }),
            },
        );
        try {
            await vi.waitFor(() => expect(manager.get('run-1')?.status).toBe('failed'));
            expect(JSON.stringify({ run: manager.get('run-1'), transcriptPublications })).not.toContain(marker);
            expect(manager.get('run-1')?.error?.runtimeIssueV1?.failureCause).toMatchObject({
                code: 'provider_input_too_large', phase: 'turn_start', retryable: false, requestId: 'native-input-request',
            });
        } finally { await attachment.release(); }
    });

    it.each(['exit before a host-owned input', 'cancel and continue'] as const)('handles detached %s through the Run owner without a Session identity', async (scenario) => {
        let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        const nativeTurnIds: string[] = [];
        const cancel = vi.fn(async (_input: { turnId: string; reason: string }) => ({ status: 'requested' as const }));
        const factory: { openRun: NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']> } = {
            async openRun() { return {
                watch(listener) { publish = listener; listener({ kind: 'provider-session-id', providerSessionId: 'detached-native' }); return { dispose() {} }; },
                async send(input) {
                    nativeTurnIds.push(input.delivery.turnId);
                    publish!({ kind: 'input-accepted', inputIds: input.inputIds,
                        delivery: { kind: 'steer', turnId: input.delivery.turnId }, emittedAtMs: 41 });
                    publish!({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery, emittedAtMs: 42 });
                    publish!({ kind: 'turn-start', turnId: 'unrelated-native-turn', startedBy: 'host',
                        startingInputId: input.inputIds[0] });
                    publish!({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                    if (scenario !== 'cancel and continue' || nativeTurnIds.length !== 2) {
                        publish!({ kind: 'turn-complete', turnId: input.delivery.turnId });
                    }
                    return { status: 'admitted' as const };
                },
                cancel,
                async dispose() {},
            }; },
        };
        const native = createNativeAgentExecutionRunHostRuntime({
            runtime: { sessions: { open: createFixtureConversationOpener(factory.openRun) } },
            openRun: factory.openRun, supportsResume: true,
            lease: { pluginId: 'acme.exit', pluginVersion: '1.0.0', agentId: 'acme.exit/default',
                localAgentId: 'default', occurrenceId: 'detached-exit', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-1', scope: 'detached', backendId: 'acme.exit/default', permissionMode: 'read_only',
                start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
        });
        const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
        // Registration precedes lazy creation, as it does in real Start and Resume.
        const { manager, internals, attachment } = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend, true);
        const requester = { accountId: 'requester', serverId: 'test-home', machineId: 'machine-1', installationId: 'installation-1' };
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, requesterWorkAttributionV1: requester, resumeHandle: { kind: 'provider_session.v1',
            backendTarget: readBackendTargetRefV2({ kind: 'builtInAgent', agentId: TEST_BACKEND_ID }), providerSessionId: 'detached-native' } });
        try {
            const provisioned = await backend.provisionRuntime({ initialPrompt: 'Complete the first detached input.' });
            await backend.waitForTurnCompletion?.();
            if (scenario === 'cancel and continue') {
                internals.controllers.get('run-1')!.runtimeId = provisioned.runtimeId;
                const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId: null, cwd: '/repo' },
                    isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                        reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
                const commit = vi.fn(async () => {});
                await expect(manager.send('run-1', { message: 'Hold this turn', localInputId: 'cancel-me',
                    workflowObservationSink: { commit } })).resolves.toMatchObject({ ok: true });
                await internals.controllers.get('run-1')!.pendingHostBarrier;
                expect(commit.mock.calls).toEqual([
                    [{ kind: 'input_accepted', runId: 'run-1', localInputId: 'cancel-me', acceptedAtMs: 42 }],
                    [{ kind: 'turn_started', runId: 'run-1', localInputId: 'cancel-me', turnId: nativeTurnIds[1] }],
                ]);
                const addressed = manager.getPublic('run-1')!.inputTurns!;
                const input = { runId: 'run-1', occurrenceId: addressed.occurrenceId, turnId: addressed.current!.turnId };
                await expect(rpc.executionRunCancelTurn!(null, input, { requesterWorkAttributionV1: { ...requester, accountId: 'someone-else' } }))
                    .resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
                await expect(rpc.executionRunCancelTurn!(null, input, { requesterWorkAttributionV1: requester }))
                    .resolves.toMatchObject({ ok: true, status: 'requested' });
                expect(cancel).toHaveBeenCalledExactlyOnceWith({ turnId: nativeTurnIds[1], reason: 'user' }, { signal: expect.any(AbortSignal) });
                expect(manager.getPublic('run-1')?.inputTurns?.current?.state).toBe('active');
                publish!({ kind: 'turn-cancelled', turnId: nativeTurnIds[1]!, cause: 'user' });
                await vi.waitFor(() => expect(manager.getPublic('run-1')?.inputTurns?.last)
                    .toMatchObject({ state: 'cancelled', inputIds: ['cancel-me'] }));
                await expect(manager.send('run-1', { message: 'Continue', localInputId: 'next-input' })).resolves.toMatchObject({ ok: true });
                await vi.waitFor(() => expect(manager.getPublic('run-1')?.inputTurns?.last)
                    .toMatchObject({ state: 'completed', inputIds: ['next-input'] }));
                expect(nativeTurnIds).toHaveLength(3);
                expect(new Set(nativeTurnIds).size).toBe(3);
                return;
            }
            publish!({ kind: 'runtime-ended', emittedAtMs: 3, cause: 'processExited', retryable: true,
                diagnostic: { code: 'native_process_exited', severity: 'error' } });
            await manager.waitForTerminal('run-1');
            expect(manager.getPublic('run-1')).toMatchObject({ status: 'failed',
                error: { code: 'native_process_exited' }, lifecycle: { state: 'recoverable' },
                resumeHandle: { providerSessionId: 'detached-native' } });
            expect(internals.controllers.has('run-1')).toBe(false);
        } finally { await attachment.release(); await backend.dispose(); }
    });

    it('fails an interrupted retained input and ignores repeated native termination', async () => {
        const { manager, internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications } = composeRetainedRun();
        try {
            await acceptInput('interrupted-input', 'interrupted-turn');
            emitRuntimeEvent({ kind: 'runtime-ended', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
            emitRuntimeEvent({ kind: 'runtime-ended', sessionId: 'session-1', sequence: 3, emittedAtMs: 3,
                cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
            await manager.waitForTerminal('run-1');
            expect(manager.getPublic('run-1')).toMatchObject({ status: 'failed',
                error: { code: 'native_process_exited' }, inputTurns: { last: { state: 'failed', inputIds: ['interrupted-input'] } } });
            await vi.waitFor(() => expect(internals.controllers.has('run-1')).toBe(false));
            expect(transcriptPublications.filter(item => item.body.type === 'tool-result')).toHaveLength(1);
        } finally { await attachment.release(); }
    });

    it('does not let a departing native runtime settle a replacement while prior publication is pending', async () => {
        const { manager, internals, attachment, emitRuntimeEvent } = composeRetainedRun();
        const departed = internals.controllers.get('run-1')!;
        let acknowledge!: () => void;
        departed.pendingHostBarrier = new Promise<void>(resolve => { acknowledge = resolve; });
        try {
            emitRuntimeEvent({ kind: 'runtime-ended', sessionId: 'session-1', sequence: 1, emittedAtMs: 1,
                cause: 'processExited', retryable: true });
            expect(manager.getPublic('run-1')?.status).toBe('running');
            const replacement = { ...departed, controllerOccurrenceId: 'replacement', executionRunOccurrence: undefined };
            internals.controllers.set('run-1', replacement);
            acknowledge();
            await departed.pendingHostBarrier;
            await Promise.resolve();
            expect(manager.getPublic('run-1')).toMatchObject({ status: 'running', lifecycle: { state: 'current' } });
            expect(internals.controllers.get('run-1')).toBe(replacement);
        } finally { acknowledge(); await attachment.release(); }
    });

    it('settles an idle ephemeral Run once when its native process exits, preserving its completed input', async () => {
        let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        let sequence = 0;
        const disposeNative = vi.fn(async () => undefined);
        // The installed Agent is the system boundary. Lazy resolution, native
        // admission, occurrence registration and Run settlement remain real.
        const native = createNativeAgentSessionInteractionHostRuntime({
            runtime: { sessions: { async open(request) { return {
                async send(input) {
                    publish!({ kind: 'input-accepted', sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: 1,
                        inputIds: input.inputIds, delivery: input.delivery });
                    publish!({ kind: 'turn-start', sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: 1,
                        turnId: input.delivery.turnId, startedBy: 'host' });
                    publish!({ kind: 'turn-complete', sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: 2,
                        turnId: input.delivery.turnId });
                    return { status: 'admitted' as const };
                },
                watch(listener) { publish = listener; return { dispose() {} }; },
                dispose: disposeNative,
            }; } } },
            lease: { pluginId: 'acme.exit', pluginVersion: '1.0.0', agentId: 'acme.exit/default',
                localAgentId: 'default', occurrenceId: 'native-exit', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-1', scope: 'session_owned', backendId: 'acme.exit/default', permissionMode: 'read_only' },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
        await backend.readResumeSupport();
        const fixture = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend);
        const { manager, internals, attachment, transcriptPublications } = fixture;
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, retentionPolicy: 'ephemeral' });
        try {
            await backend.readResumeSupport();
            await backend.provisionRuntime();
            await backend.deliverInput('run-1', { text: 'Complete the first turn.' }, { localId: 'completed-input', turnId: 'completed-turn' });
            await backend.waitForTurnCompletion?.();
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(manager.getPublic('run-1')).toMatchObject({ status: 'running', inputTurns: { last: { state: 'completed', inputIds: ['completed-input'] } } });
            for (let index = 0; index < 2; index++) publish!({ kind: 'runtime-ended', sessionId: 'session-parent',
                sequence: ++sequence, emittedAtMs: 3, cause: 'processExited', retryable: true,
                diagnostic: { code: 'native_process_exited', severity: 'error' } });
            await manager.waitForTerminal('run-1');
            expect(manager.getPublic('run-1')).toMatchObject({ status: 'failed',
                error: { code: 'native_process_exited' }, lifecycle: { state: 'unavailable' },
                inputTurns: { last: { state: 'completed', inputIds: ['completed-input'] } } });
            await vi.waitFor(() => expect(internals.controllers.has('run-1')).toBe(false));
            await vi.waitFor(() => expect(disposeNative).toHaveBeenCalledOnce());
            const terminalResults = transcriptPublications.filter(item => item.body.type === 'tool-result');
            expect(terminalResults).toHaveLength(1);
            await expect(manager.send('run-1', { message: 'Follow up.' })).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
        } finally { await attachment.release(); await backend.dispose(); }
    });

    it('keeps the SCM baseline in public Run state without writing an empty transcript row', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, transcriptPublications } = composeRetainedRun();
        const comparison = ScmComparisonSchema.parse({ id: 'baseline-comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            comparison, outputs: ['walkthrough'], source: comparison.source, sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            const controller = internals.controllers.get('run-1')!;
            expect(await publishExecutionRunTurn({ runId: 'run-1', turnId: 'baseline', rawText: '', finishedAtMs: 2,
                started: true, controller, controllers: internals.controllers, runs: internals.runs, parentProvider: 'test.agent',
                sendAcp: async (_provider, body, options) => { transcriptPublications.push({ body, meta: options?.meta }); },
            })).toBe(true);
            expect(transcriptPublications.filter(item => item.body.type === 'message')).toEqual([]);
            expect(internals.runs.get('run-1')).toMatchObject({ latestToolResult: { success: true, comparison,
                outputs: { walkthrough: { state: 'pending' } } }, structuredMeta: { kind: 'scm_diff_summary.v1' } });
        } finally { await attachment.release(); }
    }));

    it.each([
        { code: 'provider_input_too_large', reasonCode: 'provider_input_too_large', failureReason: 'unknown' },
        { code: 'opencode_provider_session_error', reasonCode: 'FreeUsageLimitError', failureReason: 'rate_limit',
            source: 'usage_limit', providerErrorCode: 'FreeUsageLimitError', httpStatus: 429 },
    ])('carries the native refusal into saved SCM progress without provider prose ($reasonCode)', async ({
        code, reasonCode, failureReason, source, providerErrorCode, httpStatus,
    }) => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, acceptInput, transcriptPublications } = composeRetainedRun();
        const comparison = ScmComparisonSchema.parse({ id: 'refusal-comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            comparison, outputs: ['walkthrough'], source: comparison.source, sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            await acceptInput('write-reading', 'refused-turn');
            const controller = internals.controllers.get('run-1')!;
            const message = 'PRIVATE_SCM_PROVIDER_RESPONSE';
            expect(await publishExecutionRunTurn({ runId: 'run-1', turnId: 'refused-turn', inputIds: ['write-reading'],
                rawText: '', finishedAtMs: 2, diagnostic: { code, severity: 'error', message,
                    details: { ...(source ? { v: 1, source, agentId: 'opencode' } : {}),
                        failureCause: { ...(source ? {} : { code }), phase: 'turn', failureReason, providerErrorMessage: message,
                            ...(providerErrorCode ? { providerErrorCode, httpStatus } : {}) } } },
                controller, controllers: internals.controllers, runs: internals.runs, parentProvider: 'test.agent',
                sendAcp: async (_provider, body, options) => { transcriptPublications.push({ body, meta: options?.meta }); },
            })).toBe(true);
            expect(internals.runs.get('run-1')?.latestToolResult).toMatchObject({
                outputs: { walkthrough: { state: 'failed', reasonCode } },
            });
            expect(JSON.stringify({ run: internals.runs.get('run-1'), transcriptPublications })).not.toContain(message);
        } finally { await attachment.release(); }
    }));

    it('publishes a saved-result receipt instead of native JSON and preserves the next prose discussion', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications, replyMutations } = composeRetainedRun();
        const comparison = ScmComparisonSchema.parse({ id: 'receipt-comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            comparison, outputs: ['walkthrough'], source: comparison.source, sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            await acceptInput('write-reading', 'generation-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            const stream = createKeyedStreamedTranscriptBridge({ provider: 'test.agent', createSessionForStream: () => transcript });
            const text = JSON.stringify({ walkthrough: { title: 'Saved explanation', intro: '', stops: [], otherChangeRefs: [] } });
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'generation-turn', messageId: 'generation-answer', role: 'assistant', text,
            } });
            expect(transcriptPublications.filter(item => item.body.type === 'message' && item.body.message.includes('"walkthrough"'))).toEqual([]);
            const consumed = transcriptPublications.find(item => item.body.type === 'output');
            expect(consumed).toMatchObject({ body: { sidechainId: 'sidechain-1', type: 'output', data: {
                type: 'progress', marker: 'source_fact_consumed', reason: 'host_structured_output',
            } }, meta: { runtimeTurnId: 'generation-turn' } });
            expect(normalizeRawMessage('native-answer', 'generation-answer', 2,
                buildAcpAgentMessageEnvelope({ provider: 'test.agent', body: consumed?.body }))).toBeNull();
            internals.controllers.get('run-1')!.buffer = text;
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'generation-turn' });
            // Native terminal projection can arrive while the saved publication is still queued.
            const terminalProjection = projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', runtimeMessageDeltaBridge: stream, event: {
                kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'generation-turn',
            } });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            const receipts = transcriptPublications.filter(item => item.meta?.scmResultUpdate !== undefined);
            expect(receipts).toHaveLength(1);
            expect(receipts[0]?.meta?.scmResultUpdate).toMatchObject({ status: 'published',
                outputs: [{ kind: 'walkthrough', change: 'created' }] });
            expect(ScmDiffSummaryPublicationReceiptSchema.parse(receipts[0]?.meta?.scmResultUpdate).outputs)
                .toEqual([{ kind: 'walkthrough', change: 'created' }]);
            const normalizedReceipt = normalizeRawMessage('saved-receipt', receipts[0]?.localId ?? null, 3,
                buildAcpAgentMessageEnvelope({ provider: 'test.agent', body: receipts[0]?.body, meta: receipts[0]?.meta }));
            expect(normalizedReceipt?.meta?.scmResultUpdate).toEqual(receipts[0]?.meta?.scmResultUpdate);
            const envelope = createStoredReadSchema(HappierMetaEnvelopeSchema).parse(normalizedReceipt?.meta?.happier);
            expect(envelope.kind).toBe('scm_diff_summary.v1');
            const admittedOutput = createStoredReadSchema(ScmDiffSummaryGenerateOutputSchema).parse(envelope.payload);
            const receipt = readScmDiffSummaryPublicationReceipt(admittedOutput, normalizedReceipt?.meta?.scmResultUpdate);
            expect(receipt?.output).toEqual(internals.runs.get('run-1')?.structuredMeta?.payload);
            expect(receipt?.publication.outputs).toEqual([{ kind: 'walkthrough', change: 'created' }]);
            expect(receipt?.publication.updateNotice).toMatchObject({ kind: 'generation', revision: receipt?.output.revision,
                affectedStopIds: [] });
            await terminalProjection;
            expect(replyMutations).toMatchObject([{ requestLocalId: 'write-reading', operation: {
                kind: 'fulfill', outcome: { kind: 'answer', result: { sessionId: 'session-1' } },
            } }]);
            expect(receipts[0]?.localId).toEqual(expect.any(String));
            expect(replyMutations).toMatchObject([{ operation: {
                nativeResult: { localId: receipts[0]?.localId },
                outcome: { result: { messageId: `committed:${receipts[0]?.localId}` } },
            } }]);
            const saved = internals.runs.get('run-1')?.structuredMeta;
            await acceptInput('ask-question', 'discussion-turn');
            const answer = 'The deleted code remains available on the before side.';
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 4, emittedAtMs: 4,
                turnId: 'discussion-turn', messageId: 'discussion-answer', role: 'assistant', text: answer,
            } });
            internals.controllers.get('run-1')!.buffer = answer;
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 5, emittedAtMs: 5, turnId: 'discussion-turn' });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.filter(item => item.body.type === 'message' && item.body.message === answer)).toHaveLength(1);
            expect(transcriptPublications.filter(item => item.meta?.scmResultUpdate !== undefined)).toHaveLength(1);
            expect(internals.runs.get('run-1')?.structuredMeta).toEqual(saved);
        } finally { await attachment?.release(); }
    }));
    it('fulfills and releases only the exact native input after its committed terminal fact', async () => {
        const { internals, attachment, acceptInput, replyMutations, releasedSourceTurns, committedResultLookups } = composeRetainedRun();
        try {
            await acceptInput('original-ask', 'native-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            const options = { localId: 'native-answer', meta: { runtimeTurnId: 'native-turn', runtimeEventKind: 'transcript-message-committed' },
                provenance: { kind: 'non_dependent' as const, source: 'external' as const } };
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'native-turn', messageId: 'native-answer', role: 'assistant', text: 'Exact answer',
            } });
            expect(replyMutations).toEqual([]);
            expect(releasedSourceTurns).toEqual([]);
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'message', message: 'Unrelated' }, {
                ...options, localId: 'other-answer', meta: { runtimeTurnId: 'unrelated-turn' },
            });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'message', message: 'Other child answer', sidechainId: 'other-child' }, {
                ...options, localId: 'other-child-answer',
            });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'thinking', text: 'Still thinking' }, {
                ...options, localId: 'thinking',
            });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'message', message: 'Draft checkpoint' }, {
                ...options, localId: 'draft-checkpoint', meta: { runtimeTurnId: 'native-turn', happierStreamSegmentV1: {
                    segmentKind: 'assistant', segmentState: 'streaming',
                } },
            });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'message', message: 'Unvalidated metadata' }, {
                ...options, localId: 'unvalidated-result', meta: { runtimeTurnId: 'native-turn',
                    happier: { kind: 'external.unvalidated', payload: null } },
            });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'task_complete', id: 'native-turn' }, {
                ...options, localId: 'native-turn:task_complete',
            });
            expect(committedResultLookups).toEqual(['native-answer']);
            expect(replyMutations).toEqual([{ requestSessionId: 'session-1', requestLocalId: 'original-ask', operation: {
                kind: 'fulfill', turnId: 'native-turn', outcome: { kind: 'answer', result: { sessionId: 'session-1', messageId: 'committed:native-answer' } },
                nativeResult: { runId: 'run-1', sidechainId: 'sidechain-1', localId: 'native-answer' },
            } }]);
            expect(releasedSourceTurns).toEqual([{ sourceTurnId: 'native-turn', sourceInputId: 'original-ask' }]);
            expect(internals.runs.get('run-1')?.status).toBe('running');
        } finally { await attachment.release(); }
    });

    it('settles the accepted reply on native completion before a normal Run Stop', async () => {
        const { manager, internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications, replyMutations } = composeRetainedRun();
        try {
            await acceptInput('original-ask', 'native-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'native-turn', messageId: 'native-answer', role: 'assistant', text: 'Exact answer',
            } });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'native-turn' });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.filter(item => item.body.type === 'task_complete').map(item => item.localId))
                .toEqual(['native-turn:task_complete']);
            const wanted = [{ requestSessionId: 'session-1', requestLocalId: 'original-ask', operation: {
                kind: 'fulfill', turnId: 'native-turn', outcome: { kind: 'answer', result: { sessionId: 'session-1', messageId: 'committed:native-answer' } },
                nativeResult: { runId: 'run-1', sidechainId: 'sidechain-1', localId: 'native-answer' },
            } }];
            expect(replyMutations).toEqual(wanted);
            await manager.stop('run-1');
            expect(manager.getPublic('run-1')?.inputTurns?.last?.state).toBe('completed');
            expect(replyMutations).toEqual(wanted);
        } finally { await attachment.release(); }
    });

    it('does not fulfill another Ask when the completion has no accepted input identity', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, replyMutations } = composeRetainedRun();
        try {
            await acceptInput('original-ask', 'another-turn');
            emitRuntimeEvent({ kind: 'turn-start', turnId: 'unaddressed-turn', emittedAtMs: 2 });
            emitRuntimeEvent({ kind: 'turn-complete', turnId: 'unaddressed-turn', emittedAtMs: 3 });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(replyMutations).toEqual([]);
        } finally { await attachment.release(); }
    });

    it('preserves completed Ask settlement if Stop arrives during its committed result lookup', async () => {
        const { manager, internals, attachment, acceptInput, emitRuntimeEvent, beforeCommittedResultRead, replyMutations } = composeRetainedRun();
        let readStarted!: () => void;
        const reading = new Promise<void>(resolve => { readStarted = resolve; });
        let finishRead!: () => void;
        const readGate = new Promise<void>(resolve => { finishRead = resolve; });
        beforeCommittedResultRead(async () => { readStarted(); await readGate; });
        try {
            await acceptInput('original-ask', 'native-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'native-turn', messageId: 'native-answer', role: 'assistant', text: 'Exact answer',
            } });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'native-turn' });
            await reading;
            const stopping = stopExecutionRun({ runId: 'run-1', runs: internals.runs, controllers: internals.controllers,
                voiceAgentManager: internals.voiceAgentManager, getNowMs: () => 4, finishRun: internals.finishRun.bind(manager) });
            finishRead();
            expect(await stopping).toMatchObject({ ok: true });
            expect(replyMutations).toMatchObject([{ requestLocalId: 'original-ask', operation: { outcome: { kind: 'answer' } } }]);
        } finally { finishRead(); await attachment.release(); }
    });

    it('publishes Home’s typed refusal on the completed exact input', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications, refuseReply } = composeRetainedRun();
        try {
            await acceptInput('original-ask', 'native-turn');
            refuseReply();
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'native-turn' });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.find(item => item.localId === 'native-turn:task_complete')?.meta
                ?.happierExecutionRunReplyRefusalsV1).toEqual({ 'original-ask': { v: 1, ok: false, error: 'conflict' } });
        } finally { await attachment.release(); }
    });

    it.each([false, true])('uses the exact Run stream row as the reply when Home acknowledgment is delayed (%s)', async delayedHomeAck => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications, replyMutations } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const writer = createStreamedTranscriptWriter({ provider: 'test.agent', makeLocalId: () => 'streamed-answer', session: {
            async enqueueAgentMessageCommitted(_provider, body, options) {
                transcriptPublications.push({ body, localId: options.localId, meta: options.meta });
                // The sidechain outbox normally returns after local custody. Required delivery joins the exact Home acknowledgment.
                return { persisted: true, delivered: !delayedHomeAck || options.admission?.requireDelivery === true };
            },
        } });
        controller.streamWriter = writer;
        try {
            await acceptInput('original-ask', 'native-turn');
            writer.appendAssistantDelta('Exact answer', { sidechainId: 'sidechain-1', meta: { runtimeTurnId: 'native-turn' } });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'native-turn' });
            await controller.pendingHostBarrier;
            expect(replyMutations).toEqual([{ requestSessionId: 'session-1', requestLocalId: 'original-ask', operation: {
                kind: 'fulfill', turnId: 'native-turn', outcome: { kind: 'answer', result: { sessionId: 'session-1', messageId: 'committed:streamed-answer' } },
                nativeResult: { runId: 'run-1', sidechainId: 'sidechain-1', localId: 'streamed-answer' },
            } }]);
            const answerWrites = transcriptPublications.filter(item => item.body.type === 'message');
            expect(new Set(answerWrites.map(item => item.localId))).toEqual(new Set(['streamed-answer']));
            expect(answerWrites.at(-1)?.meta).toMatchObject({ happierStreamSegmentV1: { segmentState: 'complete' } });
        } finally { writer.discard(); await attachment.release(); }
    });

    it.each(['completed', 'cancelled'] as const)('reopens the %s native helper from its attached Run without duplicating or losing its rows', async status => {
        const { manager, internals, attachment, acceptInput, transcriptPublications } = composeRetainedRun();
        const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
        const stream = createKeyedStreamedTranscriptBridge({ provider: 'test.agent', createSessionForStream: () => transcript });
        const project = async (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({
            session: transcript, provider: 'test.agent', runtimeMessageDeltaBridge: stream,
            event: { sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'helper-turn', ...event },
        });
        const normalize = (start: number) => normalizeRawMessages(transcriptPublications.slice(start).map(({ body, meta, localId }, offset) => {
            const index = start + offset;
            return {
                id: `committed:${index}`, localId, sidechainId: body.sidechainId,
                createdAt: index + 1, seq: index + 1,
                raw: buildAcpAgentMessageEnvelope({ provider: 'test.agent', body, meta }),
            };
        }));
        const live = createReducer();
        try {
            await acceptInput('ask-for-helper', 'helper-turn');
            await project({ kind: 'tool-call', toolName: 'SubAgent', toolCallId: 'launch', input: { sidechainId: 'helper-chain' } });
            await project({ kind: 'tool-call', toolName: 'Read', toolCallId: 'child-read', input: { path: 'README.md' }, sidechainId: 'helper-chain' });
            await project({ kind: 'tool-result', toolCallId: 'child-read', output: { content: 'Sentinel' }, isError: false, sidechainId: 'helper-chain' });
            await project({ kind: 'message-delta', channel: 'assistant', text: 'Child answer', sidechainId: 'helper-chain' });
            reducer(live, normalize(0), null);
            const firstBatchLength = transcriptPublications.length;
            await project({ kind: 'tool-result', toolCallId: 'launch', output: { sidechainId: 'helper-chain', status }, isError: status === 'cancelled' });
            if (status === 'completed') {
                await project({ kind: 'transcript-message-committed', role: 'assistant', messageId: 'parent-final', text: 'Parent reply' });
                await project({ kind: 'turn-complete' });
            } else {
                await project({ kind: 'turn-cancelled', cause: 'user' });
                expect(await manager.stop('run-1')).toMatchObject({ ok: true, status: 'cancelled' });
            }
            reducer(live, normalize(firstBatchLength), null);
            const reloaded = createReducer();
            reducer(reloaded, normalize(0), null);

            for (const state of [live, reloaded]) {
                const runRows = projectSidechainMessages(state, 'sidechain-1');
                const launch = runRows.find(row => row.kind === 'tool-call' && row.tool.name === 'SubAgent');
                if (launch?.kind !== 'tool-call') throw new Error('The Run lost its helper launch');
                expect(launch.tool).toMatchObject({ state: status === 'completed' ? 'completed' : 'error', result: { status } });
                const helperSidechainId = resolveToolTranscriptSidechainId({ tool: launch.tool, normalizedToolName: launch.tool.name });
                expect(helperSidechainId).toBe('helper-chain');
                const helperRows = projectSidechainMessages(state, helperSidechainId!);
                expect(helperRows).toEqual(launch.children);
                expect(helperRows.filter(row => row.kind === 'agent-text').map(row => row.text)).toEqual(['Child answer']);
                expect(helperRows.filter(row => row.kind === 'tool-call')).toMatchObject([
                    { tool: { name: 'Read', state: 'completed', result: { content: 'Sentinel' } } },
                ]);
                expect(runRows.filter(row => row.kind === 'agent-text').map(row => row.text)).toEqual(status === 'completed' ? ['Parent reply'] : []);
                expect(runRows.filter(row => row.kind === 'tool-call')).toEqual([launch]);
            }
        } finally { stream.clear(); await attachment.release(); }
    });

    it('selects the actual unnamed streamed row after native finalization, preserving its checkpoint identity', async () => {
        const { internals, attachment, acceptInput, replyMutations, committedResultLookups } = composeRetainedRun();
        const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
        const stream = createKeyedStreamedTranscriptBridge({ provider: 'test.agent', createSessionForStream: () => transcript });
        try {
            await acceptInput('streamed-ask', 'streamed-turn');
            const project = async (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({
                session: transcript, provider: 'test.agent', runtimeMessageDeltaBridge: stream,
                event: { sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'streamed-turn', ...event },
            });
            await project({ kind: 'message-delta', channel: 'assistant', text: 'Draft' });
            await project({ kind: 'transcript-message-committed', role: 'assistant', messageId: 'provider-final', text: 'Actual final' });
            await project({ kind: 'turn-complete' });
            expect(committedResultLookups).toEqual([expect.any(String)]);
            expect(committedResultLookups[0]).not.toBe('provider-final');
            expect(replyMutations).toEqual([{ requestSessionId: 'session-1', requestLocalId: 'streamed-ask', operation: {
                kind: 'fulfill', turnId: 'streamed-turn', outcome: { kind: 'answer', result: {
                    sessionId: 'session-1', messageId: `committed:${committedResultLookups[0]}`,
                } }, nativeResult: { runId: 'run-1', sidechainId: 'sidechain-1', localId: committedResultLookups[0] },
            } }]);
        } finally { stream.clear(); await attachment.release(); }
    });

    it.each(['task_complete', 'turn_failed', 'turn_cancelled'] as const)('publishes payload-free %s for an exact native turn with no result', async (type) => {
        const { internals, attachment, acceptInput, replyMutations, releasedSourceTurns, committedResultLookups } = composeRetainedRun();
        try {
            await acceptInput('original-ask', 'native-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'message', message: type === 'turn_cancelled' ? '' : 'Intermediate output' }, {
                localId: 'intermediate-output', meta: { runtimeTurnId: 'native-turn', runtimeEventKind: 'transcript-message-committed' },
                provenance: { kind: 'non_dependent', source: 'external' },
            });
            if (type === 'task_complete') await transcript.enqueueAgentMessageCommitted('test.agent', {
                type: 'tool-call', id: 'last-tool', callId: 'last-tool', name: 'Read', input: {},
            }, { localId: 'last-tool', meta: { runtimeTurnId: 'native-turn' },
                provenance: { kind: 'non_dependent', source: 'external' } });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type, id: 'native-turn' }, {
                localId: `native-turn:${type}`, meta: { runtimeTurnId: 'native-turn' },
                provenance: { kind: 'non_dependent', source: 'external' },
            });
            expect(committedResultLookups).toEqual([]);
            expect(replyMutations).toMatchObject([{ requestLocalId: 'original-ask', operation: { turnId: 'native-turn', outcome: {
                kind: type === 'task_complete' ? 'terminal_no_result' : type === 'turn_failed' ? 'failed' : 'cancelled',
            } } }]);
            expect(releasedSourceTurns).toEqual([{ sourceTurnId: 'native-turn', sourceInputId: 'original-ask' }]);
        } finally { await attachment.release(); }
    });

    it('writes why a background conversation got no answer, and settles the waiting reply as failed', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications, replyMutations } = composeRetainedRun();
        try {
            await acceptInput('refused-input', 'refused-turn');
            emitRuntimeEvent({
                kind: 'turn-failed', sessionId: 'native-session', sequence: 2, emittedAtMs: 2,
                turnId: 'refused-turn', diagnostic: { code: 'provider_error', severity: 'error', message: 'The model is not available.',
                    details: { failureCause: { code: 'provider_error', phase: 'turn', failureReason: 'unknown',
                        providerErrorMessage: 'The model is not available.' } } },
            });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.filter(item => item.meta?.runtimeTurnId === 'refused-turn' || item.localId?.startsWith('refused-turn:')))
                .toMatchObject([
                    { localId: 'refused-turn:runtime_issue', body: { type: 'message', sidechainId: 'sidechain-1',
                        message: expect.stringContaining('The model is not available.') } },
                    { localId: 'refused-turn:turn_failed', body: { type: 'turn_failed', id: 'refused-turn', sidechainId: 'sidechain-1' } },
                ]);
            expect(replyMutations).toMatchObject([{ requestLocalId: 'refused-input', operation: {
                turnId: 'refused-turn', outcome: { kind: 'failed' },
            } }]);
        } finally { await attachment.release(); }
    });

    it('writes why the Agent refused a message sent into its working turn, once, and the Run goes on', async () => {
        let binding!: ExecutionRunPendingInputBinding;
        let row: ExecutionRunAdmittedPendingInputV1 | undefined;
        let wake: (() => void) | undefined;
        // What the Home recorded for each message.
        const settled = new Map<string, 'accepted' | 'not_accepted'>();
        let refusal: Extract<SessionProviderInputOutcome, { kind: 'rejected_before_effect' }> | undefined;
        const readPendingStatuses = vi.fn(async () => {
            if (!refusal) return [];
            const runtimeIssueV1 = projectSessionProviderInputRuntimeIssue(refusal, 1);
            return [{
                localId: refusal.localId, status: 'blocked',
                deliveryStatus: { status: 'blocked', reason: resolveSessionProviderInputBlockReason(refusal),
                    ...(runtimeIssueV1 ? { runtimeIssueV1 } : {}) },
            }] as const;
        }).mockRejectedValueOnce(new Error('Home unavailable'));
        const queue = (localId: string, pendingProviderAction: 'send' | 'steer') => {
            row = { role: 'user', content: { type: 'text', text: 'Look at this' }, localId,
                authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction };
            binding.wake();
            wake?.();
        };
        const { manager, internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', undefined, false, {
                listExecutionRunPendingDeliveryStatuses: async () => [...await readPendingStatuses()],
                bindExecutionRunPendingInput: bound => {
                    binding = bound;
                    return {
                        getMetadataSnapshot: () => createTestMetadata(),
                        waitForMetadataUpdate: async () => await new Promise<boolean>(resolve => { wake = () => resolve(true); }),
                        shouldAttemptPendingMaterialization: () => row !== undefined,
                        reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
                        materializeNextPendingMessageSafely: async () => {
                            if (!row) return { type: 'no_pending' };
                            const input = row;
                            row = undefined;
                            binding.consume(input);
                            return { type: 'materialized', localId: input.localId!, seq: null, content: null };
                        },
                        observeProviderInputSettlement: async outcome => {
                            if (outcome.kind === 'rejected_before_effect') refusal = outcome;
                            settled.set(outcome.localId, outcome.kind === 'rejected_before_effect' ? 'not_accepted' : 'accepted');
                            return true;
                        },
                        readHomeConnection: () => 1,
                        waitForHomeConnection: async () => {},
                        releaseUndeliveredInput: () => {},
                        readDurableProviderInputAcceptanceV1: async localId => settled.get(localId) ?? 'unknown',
                        dispose: () => undefined,
                    };
                },
            },
        );
        const refused = vi.fn(async () => ({ status: 'rejected' as const, retryable: false, diagnostic: {
            code: 'provider_error', severity: 'error' as const, message: 'The message was refused.',
            details: { failureCause: { phase: 'turn', failureReason: 'unknown',
                providerErrorMessage: 'This image format is not supported.' } } } }));
        const taken = vi.fn(async () => ({ status: 'admitted' as const }));
        Object.assign(internals.controllers.get('run-1')!.backend, { deliverInput: taken, steerInput: refused });
        try {
            queue('first-input', 'send');
            await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
            settled.set('first-input', 'accepted');
            await acceptInput('first-input', 'working-turn');
            queue('added-input', 'steer');
            await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
            await vi.waitFor(() => expect(transcriptPublications).toMatchObject([
                { localId: 'added-input:runtime_issue', body: { type: 'message', sidechainId: 'sidechain-1',
                    message: expect.stringContaining('This image format is not supported.') } },
            ]));
            expect(manager.get('run-1')?.status).toBe('running');
            expect(settled.get('added-input')).toBe('not_accepted');
            const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId: 'session-1', cwd: '/repo' },
                isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                    reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
            const request = { runId: 'run-1', waitForInputId: 'added-input' };
            const abort = new AbortController();
            const results: unknown[] = [];
            const waiting = rpc.executionRunGet!('session-1', request, { signal: abort.signal })
                .then(result => { results.push(result); }, error => { results.push(error); });
            try {
                await vi.waitFor(() => expect(results).toMatchObject([
                    { ok: false, errorCode: 'execution_run_input_result_unavailable' },
                ]));
                expect(readPendingStatuses).toHaveBeenCalledOnce();
            } finally {
                abort.abort();
                await waiting;
            }
            await expect(rpc.executionRunGet!('session-1', request)).resolves.toMatchObject({
                ok: false, errorCode: 'provider_error',
            });
            expect(refused).toHaveBeenCalledOnce();
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'native-session', sequence: 2, emittedAtMs: 2, turnId: 'working-turn' });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(JSON.stringify(transcriptPublications).split('This image format is not supported.')).toHaveLength(2);
        } finally { await attachment.release(); }
    });

    it('names a refused tool once in the conversation, in words', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications } = composeRetainedRun();
        try {
            await acceptInput('write-input', 'write-turn');
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'native-session', sequence: 2, emittedAtMs: 2, turnId: 'write-turn',
                diagnostic: createExecutionRunRefusedToolDiagnostic({ name: 'Write', readOnly: true }) });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.filter(item => item.body.type === 'message')).toMatchObject([
                { body: { message: 'This Run is read-only, so Write was refused. The Agent stopped there without an answer.' },
                    meta: { runtimeIssueCode: 'execution_run_tool_refused', runtimeRefusedToolV1: { name: 'Write', readOnly: true } } },
            ]);
        } finally { await attachment.release(); }
    });

    it.each(['the turn', 'the Run'] as const)('writes no failure when somebody stopped %s', async stopped => {
        const { manager, internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications } = composeRetainedRun();
        try {
            await acceptInput('stopped-input', 'stopped-turn');
            const controller = internals.controllers.get('run-1')!;
            if (stopped === 'the Run') expect(await manager.stop('run-1')).toMatchObject({ ok: true });
            else emitRuntimeEvent({ kind: 'turn-cancelled', sessionId: 'native-session', sequence: 2, emittedAtMs: 2,
                turnId: 'stopped-turn', cause: 'user' });
            // An Agent may still report the work it was stopped in as failed.
            if (stopped === 'the turn') emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'native-session', sequence: 3, emittedAtMs: 3,
                turnId: 'stopped-turn', diagnostic: { code: 'aborted', severity: 'error', message: 'Aborted' } });
            await controller.pendingHostBarrier;
            expect(transcriptPublications.filter(item => item.body.type === 'turn_failed' || item.localId?.endsWith(':runtime_issue'))).toEqual([]);
        } finally { await attachment.release(); }
    });

    it('keeps the cause of an Agent that cancelled its turn itself', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications } = composeRetainedRun();
        try {
            await acceptInput('asked-input', 'cancelled-turn');
            emitRuntimeEvent({ kind: 'turn-cancelled', sessionId: 'native-session', sequence: 2, emittedAtMs: 2,
                turnId: 'cancelled-turn', cause: 'providerCancelled' });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.filter(item => item.body.type === 'turn_cancelled'))
                .toMatchObject([{ body: { sidechainId: 'sidechain-1', cause: 'providerCancelled' } }]);
        } finally { await attachment.release(); }
    });

    it.each([
        ['Stop', undefined, true], ['Stop and send', undefined, true],
        ['Stop', 'providerCancelled', true], ['Stop and send', 'providerCancelled', true],
        ['Stop and send', undefined, false],
    ] as const)('settles the stopped input on %s (provider cause: %s, person: %s)', async (choice, reportedCancelCause, byPerson) => {
        const agent = createNativeSessionBoundary(undefined, undefined, reportedCancelCause);
        const native = createNativeAgentSessionInteractionHostRuntime({
            runtime: { sessions: { open: request => agent.open(request) } },
            lease: { pluginId: 'fixture.native', pluginVersion: '1.0.0', agentId: 'fixture.native/default',
                localAgentId: 'default', occurrenceId: 'stopped-turn', isCurrent: () => true },
            options: { cwd: '/repo', runId: 'run-1', scope: 'session_owned', backendId: TEST_BACKEND_ID, permissionMode: 'read_only' },
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        });
        const backend = createLazyExecutionRunHostRuntime({ resolveRuntime: async () => native });
        const rows: ExecutionRunAdmittedPendingInputV1[] = [];
        let pending!: ExecutionRunPendingInputBinding;
        const { manager, internals, attachment, replyMutations, transcriptPublications } = composeRetainedRun(undefined, undefined, false, 'sidechain-1', backend, false, {
            bindExecutionRunPendingInput: binding => { pending = binding; return {
                getMetadataSnapshot: () => createTestMetadata(),
                waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
                shouldAttemptPendingMaterialization: () => rows.length > 0,
                reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
                materializeNextPendingMessageSafely: async () => {
                    if (rows[0]?.pendingProviderAction !== 'interrupt_and_send' && binding.foregroundState() !== 'ready') return { type: 'no_pending' };
                    const input = rows.shift();
                    if (!input) return { type: 'no_pending' };
                    binding.consume(input);
                    return { type: 'materialized', localId: input.localId!, seq: null, content: null };
                },
                observeProviderInputSettlement: async () => true,
                readHomeConnection: () => 1,
                waitForHomeConnection: async () => {},
                releaseUndeliveredInput: () => {},
                readDurableProviderInputAcceptanceV1: async () => 'accepted',
                dispose() {},
            }; },
        });
        const send = (text: string, localId: string, pendingProviderAction: 'send' | 'interrupt_and_send' = 'send') => {
            rows.push({ role: 'user', content: { type: 'text', text }, localId, authorAccountId: 'account-1', pendingProviderAction,
                inputAdmissionReceipt: byPerson ? { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account-1',
                    sessionRelationship: 'owner', verifiedPresentUser: true } : null,
            });
            pending.wake?.();
        };
        // The waiter opens a Session by its full id; the bridge fixture calls the same Session 'session-1'.
        const askedSessionId = `c${'f'.repeat(24)}`;
        // The Home holds a reply read until this message's reply is stored.
        const readStoredOutcome = (localId: string) => (replyMutations as { requestLocalId: string; operation: { outcome: unknown } }[])
            .find(mutation => mutation.requestLocalId === localId)?.operation.outcome;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const notFound = Object.assign(new Error('Message not found'), { isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } } });
            if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
                contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
            const reply = /by-local-id\/([^/]+)\/reply(\?wait=settled)?$/.exec(url);
            if (reply) {
                const localId = reply[1]!;
                if (reply[2]) await vi.waitFor(() => { if (!readStoredOutcome(localId)) throw new Error(`No reply for ${localId}`); });
                const outcome = readStoredOutcome(localId);
                const read = { v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing', ...(outcome ? { outcome } : {}) } };
                return { status: 200, data: reply[2] ? { v: 1, settled: 'reply', reply: read } : read };
            }
            if (url.includes('/pending')) return { status: 200, data: { pending: [] } };
            if (url.includes('/by-local-id/')) throw notFound;
            if (/\/v2\/sessions\/[^/]+$/.test(url)) return { status: 200, data: { session: createSessionRecordFixture({
                id: askedSessionId, encryptionMode: 'plain', metadata: '{}', active: true }) } };
            throw new Error(`Unexpected read: ${url}`);
        });
        const waitForReply = (localId: string) => waitForSessionInputResult({ credentials: { token: 'waiting-session', encryption: null },
            idOrPrefix: askedSessionId, localId, observeReply: true, observeThroughHomeReplyWait: true, observation: { kind: 'no_deadline' } });
        try {
            const provisioned = await backend.provisionRuntime();
            internals.controllers.get('run-1')!.runtimeId = provisioned.runtimeId;
            send('Work', 'asked-input');
            await vi.waitFor(() => expect(manager.getPublic('run-1')?.inputTurns?.current?.inputIds).toEqual(['asked-input']));
            const waiting = waitForReply('asked-input');
            const { occurrenceId, current } = manager.getPublic('run-1')!.inputTurns!;
            if (choice === 'Stop') await expect(manager.cancelCurrentTurn('run-1', {
                occurrenceId, turnId: current!.turnId, stoppedByPerson: byPerson,
            })).resolves.toMatchObject({ ok: true });
            send('Do this instead', 'next-input', choice === 'Stop' ? 'send' : 'interrupt_and_send');
            expect(await waiting).toEqual(expect.objectContaining({ ok: true, result: { kind: 'fulfilled', outcome: { kind: 'cancelled' } } }));
            await vi.waitFor(() => expect(manager.getPublic('run-1')?.inputTurns?.current?.inputIds).toEqual(['next-input']));
            await projectRuntimeTranscriptEvent({ session: internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession(), provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, role: 'assistant', text: 'Done instead.',
                turnId: manager.getPublic('run-1')!.inputTurns!.current!.turnId, messageId: 'next-answer',
            } });
            agent.complete('Done instead.');
            await vi.waitFor(() => expect(manager.getPublic('run-1')?.inputTurns?.last?.inputIds).toEqual(['next-input']));
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(readStoredOutcome('next-input')).toEqual({ kind: 'answer', result: { sessionId: 'session-1', messageId: 'committed:next-answer' } });
            expect(replyMutations).toHaveLength(2);
            expect(transcriptPublications.filter(item => item.meta?.runtimeTurnId === current!.turnId || item.localId?.startsWith(`${current!.turnId}:`)))
                .toMatchObject([{ localId: `${current!.turnId}:turn_cancelled`, body: {
                    type: 'turn_cancelled', sidechainId: 'sidechain-1', cause: byPerson ? 'user' : 'providerCancelled',
                } }]);
        } finally { vi.mocked(axios.get).mockRestore(); await attachment.release(); await backend.dispose(); }
    });

    it('tells a usage limit once when the Agent already said it', async () => {
        const { internals, attachment, acceptInput, emitRuntimeEvent, transcriptPublications, replyMutations } = composeRetainedRun();
        const limit = "You've hit your weekly limit. It resets at 9pm.";
        try {
            await acceptInput('limited-input', 'limited-turn');
            internals.controllers.get('run-1')!.buffer = `Work so far.${limit}`;
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'native-session', sequence: 2, emittedAtMs: 2,
                turnId: 'limited-turn', diagnostic: { code: 'usage_limit', severity: 'error', message: limit } });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            expect(transcriptPublications.map(item => item.localId)).toEqual(['limited-turn:turn_failed']);
            expect(replyMutations).toMatchObject([{ operation: { outcome: { kind: 'failed' } } }]);
        } finally { await attachment.release(); }
    });

    it.each(['native', 'stop'] as const)('retains the exact committed partial across a later tool call on %s cancellation', async cancellation => {
        const { manager, internals, attachment, acceptInput, replyMutations, committedResultLookups } = composeRetainedRun();
        try {
            await acceptInput('stopped-input', 'stopped-native-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'stopped-native-turn', messageId: 'partial-answer', role: 'assistant', text: 'Work so far',
            } });
            await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'tool-call', id: 'tool', callId: 'tool', name: 'Read', input: {} }, {
                localId: 'tool', meta: { runtimeTurnId: 'stopped-native-turn' }, provenance: { kind: 'non_dependent', source: 'external' },
            });
            if (cancellation === 'stop') expect(await manager.stop('run-1')).toMatchObject({ ok: true });
            else await transcript.enqueueAgentMessageCommitted('test.agent', { type: 'turn_cancelled', id: 'stopped-native-turn' }, {
                localId: 'cancelled', meta: { runtimeTurnId: 'stopped-native-turn' }, provenance: { kind: 'non_dependent', source: 'external' },
            });
            expect(committedResultLookups).toEqual(['partial-answer']);
            expect(replyMutations).toEqual([{ requestSessionId: 'session-1', requestLocalId: 'stopped-input', operation: {
                kind: 'fulfill', turnId: 'stopped-native-turn', outcome: { kind: 'cancelled', result: {
                    sessionId: 'session-1', messageId: 'committed:partial-answer',
                } }, nativeResult: { runId: 'run-1', sidechainId: 'sidechain-1', localId: 'partial-answer' },
            } }]);
        } finally { await attachment.release(); }
    });

    it.each([false, true])('releases the original source native turn when Stop retires its transcript writer (transport unavailable: %s)', async unavailable => {
        const { manager, internals, attachment, acceptInput, replyMutations, releasedSourceTurns } = composeRetainedRun(undefined, undefined, unavailable);
        try {
            await acceptInput('stopped-input', 'stopped-native-turn');
            expect(await manager.stop('run-1')).toMatchObject({ ok: true });
            expect(replyMutations).toMatchObject([{ requestLocalId: 'stopped-input', operation: {
                kind: 'fulfill', turnId: 'stopped-native-turn', outcome: { kind: 'cancelled' },
            } }]);
            expect(releasedSourceTurns).toEqual([{ sourceTurnId: 'stopped-native-turn', sourceInputId: 'stopped-input' }]);
            expect(internals.runs.get('run-1')?.status).toBe('cancelled');
        } finally { await attachment.release(); }
    });

    it('leaves a stopped partial pending when its exact committed lookup returns another sidechain', async () => {
        const { manager, internals, attachment, acceptInput, replyMutations, committedResultLookups } = composeRetainedRun(undefined, undefined, false, 'other-sidechain');
        try {
            await acceptInput('stopped-input', 'stopped-native-turn');
            const transcript = internals.createSessionOwnedRunScope('run-1')!.projectRunTranscriptSession();
            await projectRuntimeTranscriptEvent({ session: transcript, provider: 'test.agent', event: {
                kind: 'transcript-message-committed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'stopped-native-turn', messageId: 'partial-answer', role: 'assistant', text: 'Work so far',
            } });
            expect(await manager.stop('run-1')).toMatchObject({ ok: true });
            expect(committedResultLookups).toEqual(['partial-answer']);
            expect(replyMutations).toEqual([]);
        } finally { await attachment.release(); }
    });

    it('publishes active Voice turns independently of the retained handle and unread stream', async () => {
        const publicStates: ExecutionRunPublicState[] = [];
        const { manager, internals, attachment } = composeRetainedRun(undefined, (run) => publicStates.push(run));
        let releaseTurn!: () => void;
        const turnGate = new Promise<void>((resolve) => { releaseTurn = resolve; });
        const runtime = createTestExecutionRunHostRuntime({
            onSendPrompt: async () => { runtime.emitMessage({ type: 'model-output', fullText: 'answer' }); },
            onWaitForTurnCompletion: async () => { await turnGate; },
        });
        try {
            const started = await startExecutionRun({
                params: { sessionId: 'session-1', intent: 'voice_agent',
                    backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, permissionMode: 'read_only',
                    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' },
                parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
                createRuntime: () => runtime, getNowMs: () => 1, budgetRegistry: null, runs: internals.runs,
                controllers: internals.controllers, enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {},
                finishRun: async () => {}, executeBoundedRun: async () => {}, send: async () => ({ ok: true }),
                voiceAgentManager: internals.voiceAgentManager,
                onPublicStateUpdated: (id) => internals.emitPublicStateUpdated(id),
            });
            expect.soft(manager.getPublic(started.runId)).toMatchObject({ status: 'running', turnInFlight: false });
            const stream = await manager.startTurnStream(started.runId, { message: 'hello' });
            expect(stream).toMatchObject({ ok: true });
            expect.soft(manager.getPublic(started.runId)).toMatchObject({ status: 'running', turnInFlight: true });
            expect.soft(publicStates.at(-1)).toMatchObject({ runId: started.runId, status: 'running', turnInFlight: true });
            releaseTurn();
            await vi.waitFor(() => expect(publicStates.at(-1)).toMatchObject({ runId: started.runId, status: 'running', turnInFlight: false }));
            expect(manager.get(started.runId)?.status).toBe('running');
        } finally {
            releaseTurn(); await attachment?.release(); await manager.dispose();
        }
    });

    it('uses the admitted initial basis for optional-ID completion and never lets an old controller resurrect a replacement', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, emitRuntimeEvent, prepareScmInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'optional-id-comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            source: comparison.source, comparison, outputs: ['walkthrough'], sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            await prepareScmInput('initial:run-1');
            const scope = { cwd: '/repo', sessionId: 'session-1',
                resultId: (internals.runs.get('run-1')!.intentInput as { resultId: string }).resultId };
            emitRuntimeEvent({ kind: 'turn-start', turnId: 'initial-native', emittedAtMs: 2 });
            controller.buffer = JSON.stringify({ walkthrough: { title: 'Initial reading', intro: '', stops: [], otherChangeRefs: [] } });
            emitRuntimeEvent({ kind: 'turn-complete', turnId: 'initial-native', emittedAtMs: 3 });
            await controller.pendingHostBarrier;
            const first = await scmDiffSummaryResultStore.read(scope);
            if (!first.success) throw new Error(first.error);
            expect(first.result.output.outputs?.walkthrough?.value?.title).toBe('Initial reading');
            const replacement = await scmDiffSummaryResultStore.bindRun({ ...scope, expectedRevision: first.result.revision, runId: 'new-run' });
            if (!replacement.success) throw new Error(replacement.error);
            const manual = await scmDiffSummaryResultStore.edit({ ...scope, expectedRevision: replacement.result.revision,
                edit: { kind: 'renameWalkthrough', title: 'New manual title' } });
            if (!manual.success) throw new Error(manual.error);
            const published = internals.runs.get('run-1')!.structuredMeta;
            emitRuntimeEvent({ kind: 'turn-start', turnId: 'late-old-native', emittedAtMs: 4 });
            controller.buffer = JSON.stringify({ walkthrough: { title: 'Old controller overwrite', intro: '', stops: [], otherChangeRefs: [] } });
            emitRuntimeEvent({ kind: 'turn-complete', turnId: 'late-old-native', emittedAtMs: 5 });
            await controller.pendingHostBarrier;
            expect(internals.runs.get('run-1')!.structuredMeta).toEqual(published);
            expect(await scmDiffSummaryResultStore.read(scope)).toMatchObject({ success: true, result: {
                revision: manual.result.revision, output: { runId: 'new-run', outputs: { walkthrough: { value: { title: 'New manual title' } } } },
            } });
        } finally { await attachment?.release(); }
    }));
    it('observes a findings-only completed review through the real raw host result and RPC projection', async () => {
        const { manager, internals, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'review',
            intentInput: { reviewedFingerprint: 'actual-review-basis' } });
        try {
            await acceptInput('review-input', 'review-turn');
            controller.buffer = JSON.stringify({ summary: 'No findings', findings: [] });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'review-turn' });
            await controller.pendingHostBarrier;
            const published = internals.runs.get('run-1')!;
            await finishExecutionRun({ runId: 'run-1', next: { status: 'succeeded', finishedAtMs: 3 },
                toolResult: { output: published.latestToolResult }, structuredMeta: published.structuredMeta,
                runs: internals.runs, controllers: internals.controllers, budgetRegistry: null, parentProvider: TEST_BACKEND_ID,
                sendAcp: async () => undefined,
                // Durable filesystem/Session transport are boundaries; terminal materialization remains real.
                enqueueMarkerWrite: async () => undefined, terminalMarkerWritePromises: new Map(),
            });
            const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId: 'session-1', cwd: '/repo' },
                isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                    reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
            const snapshot = ExecutionRunGetResponseSchema.parse(await rpc.executionRunGet!('session-1', { runId: 'run-1', includeStructured: true }));
            expect(snapshot.latestToolResult).toMatchObject({ findings: [], reviewedFingerprint: 'actual-review-basis' });
            expect(readActionCompletionRunObservationV1(snapshot)).toMatchObject({ kind: 'completed',
                reviewedFingerprint: 'actual-review-basis', materialization: { kind: 'complete' }, result: { findings: [] } });
        } finally { await attachment?.release(); }
    });
    it('projects failed comment materialization on retained review findings before any narration', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'review',
            intentInput: { reviewedFingerprint: 'captured-review-basis' } });
        try {
            await acceptInput('review-input', 'review-turn');
            controller.buffer = JSON.stringify({ summary: 'One finding', findings: [
                { id: 'f1', title: 'Issue', severity: 'high', category: 'correctness', summary: 'Issue' },
            ] });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'review-turn' });
            await controller.pendingHostBarrier;
            expect(internals.runs.get('run-1')).toMatchObject({ status: 'running',
                error: { code: 'review_comment_materialization_failed' }, structuredMeta: { kind: 'review_findings.v2', payload: {
                    reviewedFingerprint: 'captured-review-basis', commentIds: [], materialization: { kind: 'failed' },
                    materializationFailures: [{ findingId: 'f1', errorCode: 'review_comment_materialization_unavailable' }],
                    findings: [{ id: 'f1' }],
                } } });
        } finally { await attachment?.release(); }
    });
    it.each([
        { modelId: 'selected-model', effectiveModelId: undefined, expectedModelId: 'selected-model' },
        { modelId: 'selected-model', effectiveModelId: 'native-model', expectedModelId: 'native-model' },
        { modelId: undefined, effectiveModelId: undefined, expectedModelId: undefined },
    ])('observes walkthrough completion through publication with Run model attribution ($expectedModelId)', async ({ modelId, effectiveModelId, expectedModelId }) => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { manager, internals, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        const retained = internals.runs.get('run-1')!;
        internals.runs.set('run-1', { ...retained, intent: 'scm_diff_summary',
            ...(modelId ? { launch: { ...retained.launch, modelId } } : {}),
            ...(effectiveModelId ? { effectiveEngine: { agentId: TEST_BACKEND_ID, modelId: effectiveModelId } } : {}), intentInput: {
            source: comparison.source, comparison, outputs: ['walkthrough'], sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId: 'session-1', cwd: '/repo' },
            isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
        const observed = rpc.executionRunGet!('session-1', { runId: 'run-1', includeStructured: true,
            waitForOutput: { kind: 'review_walkthrough', comparisonId: comparison.id } });
        try {
            await acceptInput('execution-run-initial:run-1', 'walkthrough-turn');
            controller.buffer = JSON.stringify({ walkthrough: { title: 'Explanation', intro: 'Captured comparison', stops: [], otherChangeRefs: [] } });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'walkthrough-turn' });
            expect(await observed).toMatchObject({ structuredMeta: { payload: { outputs: { walkthrough: { state: 'complete' } } } } });
            expect(manager.get('run-1')).toMatchObject({ status: 'running', structuredMeta: { payload: { outputs: { walkthrough: { state: 'complete' } } } } });
            const scope = { cwd: '/repo', sessionId: 'session-1',
                resultId: (internals.runs.get('run-1')!.intentInput as { resultId: string }).resultId };
            const saved = await scmDiffSummaryResultStore.read(scope);
            if (!saved.success) throw new Error(saved.error);
            expect(saved.result.output.outputs?.walkthrough?.state).toBe('complete');
            expect(saved.result.output.producer?.modelId).toBe(expectedModelId);
        } finally { await attachment?.release(); }
    }));
    it.each(['native-failure', 'malformed-model'] as const)('settles prior admission uncertainty after current %s publishes failed walkthrough output', async (failure) => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { manager, internals, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary',
            error: { code: 'execution_run_send_outcome_unknown', message: 'Admission response was lost' },
            intentInput: { source: comparison.source, comparison, outputs: ['walkthrough'], sourceKey: comparison.id,
                metadata: { source: comparison.source, sourceKey: comparison.id } } });
        const rpc = createExecutionRunRpcActionDeps({ manager, context: { sessionId: 'session-1', cwd: '/repo' },
            isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
                reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
        try {
            await acceptInput('execution-run-initial:run-1', 'settled-turn');
            if (failure === 'native-failure') {
                emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                    turnId: 'settled-turn', diagnostic: { code: 'native_generation_failed', message: 'Native generation failed', severity: 'error' } });
            } else {
                controller.buffer = 'This turn did not return structured output.';
                emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'settled-turn' });
            }
            await controller.pendingHostBarrier;
            const snapshot = ExecutionRunGetResponseSchema.parse(await rpc.executionRunGet!('session-1', { runId: 'run-1', includeStructured: true }));
            expect(snapshot).toMatchObject({ run: { status: 'running' }, latestToolResult: { outputs: { walkthrough: { state: 'failed' } } },
                structuredMeta: { payload: { outputs: { walkthrough: { state: 'failed' } } } } });
            expect(snapshot.run.error).toBeUndefined();
            expect(readActionCompletionRunObservationV1(snapshot, { kind: 'review_walkthrough', comparisonId: comparison.id }))
                .toMatchObject({ kind: 'completed', result: { outputs: { walkthrough: { state: 'failed' } } } });
            expect(internals.controllers.get('run-1')).toBe(controller);
        } finally { await attachment?.release(); }
    }));
    it('provisions a deferred SCM narrator without admitting its prepared initial prompt', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { manager, internals, attachment, admittedParts } = composeRetainedRun();
        const runtime = internals.controllers.get('run-1')!.backend;
        const comparison = ScmComparisonSchema.parse({ id: 'deferred-comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [{
                path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-a\n+b\n' },
                occurrences: [{ id: 'change-1', alias: 'c1', path: 'a.ts', position: 0,
                    before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }],
            }] } });
        const started = await startExecutionRun({ params: { sessionId: 'session-1', intent: 'scm_diff_summary',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelId: getAgentStaticModels('claude', { catalogOnly: true })[0]!.id,
            instructions: 'Prepared narration must wait for all review engines.',
            initialInput: { kind: 'deferred_session_pending' },
            intentInput: { comparison, outputs: ['walkthrough'], metadata: { source: comparison.source, sourceKey: comparison.id },
                scmAnalysis: { phase: 'evidence', current: ['change-1'], pending: [], parts: [], supplied: [], analysed: [],
                    failures: [], failedRefs: [], completed: 0, totalParts: 1 } },
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' },
            parentProvider: 'claude', sendAcp: async () => undefined, streamedTranscriptSession: null, createRuntime: () => runtime,
            getNowMs: () => 1, budgetRegistry: null, runs: internals.runs, controllers: internals.controllers,
            enqueueMarkerWrite: async () => undefined, writeActivityMarker: async () => undefined,
            finishRun: async () => undefined, executeBoundedRun: async () => undefined, send: async () => ({ ok: true }),
            voiceAgentManager: new VoiceAgentManager({ createRuntime: () => runtime }),
            enqueueRetainedRunInitialInput: async ({ text, localId }) => { admittedParts.push({ text, localId }); return { status: 'accepted', localId }; },
            attachRetainedRunSessionInput: () => ({ release: async () => undefined, awaitInputAdmission: async () => 'accepted' }),
        });
        const controller = internals.controllers.get(started.runId)!;
        try {
            await controller.provisioningPromise;
            expect(controller.runtimeId).toBe('provider-session-1');
            expect(admittedParts).toEqual([]);
            expect(internals.runs.get(started.runId)?.structuredMeta?.payload).toMatchObject({ analysis: { parts: { completed: 0, total: 1 } } });
            expect(internals.runs.get(started.runId)).toMatchObject({ runClass: 'long_lived', status: 'running' });
        } finally { await manager.dispose(); await attachment?.release(); }
    }));
    it('publishes the terminal marker for the answer that was actually decoded', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput, transcriptPublications } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        try {
            for (const [turnId, output, status] of [
                ['invalid-turn', 'Ordinary prose', 'failed'],
                ['valid-turn', '{"answer":"ready"}', 'completed'],
            ] as const) {
                await acceptInput(turnId + '-input', turnId);
                controller.turnResultContract = { kind: 'json', schema: { type: 'object',
                    properties: { answer: { type: 'string' } }, required: ['answer'] } };
                controller.buffer = output;
                emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId });
                await controller.pendingHostBarrier;
                expect(controller.lastInputTurn).toMatchObject({ turnId, state: status, ...(status === 'failed'
                    ? { error: { code: 'invalid_output' } } : { result: { kind: 'json', value: { answer: 'ready' } } }) });
                expect(transcriptPublications.filter(({ meta, body }) => meta?.runtimeTurnId === turnId
                    && (body.type === 'turn_failed' || body.type === 'task_complete')).map(({ body }) => body.type))
                    .toEqual([status === 'failed' ? 'turn_failed' : 'task_complete']);
            }
        } finally { await attachment?.release(); }
    });

    it('publishes failed requested output when initial generation completes with malformed prose and preserves it through later discussion', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            source: comparison.source, comparison, outputs: ['summary'], metadata: { source: comparison.source, sourceKey: comparison.id },
            sourceKey: comparison.id,
        } });
        try {
            await acceptInput('execution-run-initial:run-1', 'initial-generation');
            controller.buffer = 'I did not provide the requested structured result.';
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'initial-generation' });
            await controller.pendingHostBarrier;
            expect(internals.runs.get('run-1')).toMatchObject({ status: 'running', structuredMeta: { payload: {
                success: false, comparison, outputs: { summary: { state: 'failed' } },
            } } });
            const saved = internals.runs.get('run-1')?.structuredMeta;
            await acceptInput('discussion', 'later-discussion');
            controller.buffer = 'Ordinary later discussion.';
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'later-discussion' });
            await controller.pendingHostBarrier;
            expect(internals.runs.get('run-1')?.structuredMeta).toEqual(saved);
        } finally { await attachment?.release(); }
    }));
    it.each(['complete', 'malformed-fragment'] as const)('partitions a single rejected occurrence at content boundaries with honest %s coverage', async (outcome) => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput, admittedParts } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const diff = '@@ -1,2 +1,2 @@\n-old-a\n+new-a😀\n-old-b\n+new-b😀\n';
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [{
                path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                evidence: { state: 'available', unifiedDiff: diff }, occurrences: [{ id: 'change-0', alias: 'c1', path: 'a.ts', position: 0,
                    before: { startLine: 1, lineCount: 2 }, after: { startLine: 1, lineCount: 2 } }],
            }] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            source: comparison.source, sourceKey: comparison.id, comparison, outputs: ['summary'],
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            await acceptInput('full-evidence', 'full-turn');
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'full-turn', diagnostic: { code: 'agent_context_window_exceeded', severity: 'error' } });
            await controller.pendingHostBarrier;
            expect(admittedParts).toHaveLength(1);
            for (const index of [0, 1, 2]) {
                await acceptInput(admittedParts[index]!.localId, `fragment-${index}`);
                controller.buffer = outcome === 'malformed-fragment' && index === 0
                    ? 'A malformed completed fragment response.' : JSON.stringify({ summaryMarkdown: `Usable fragment ${index}` });
                emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: index + 3, emittedAtMs: index + 3,
                    turnId: `fragment-${index}` });
                await controller.pendingHostBarrier;
                if (index === 0) expect(internals.runs.get('run-1')?.structuredMeta).toMatchObject({ payload: {
                    analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: ['change-0'] } } });
            }
            expect(admittedParts).toHaveLength(3);
            expect(admittedParts.slice(0, 2).map((part) => part.text).join('')).toContain('+new-a😀');
            expect(admittedParts.slice(0, 2).map((part) => part.text).join('')).toContain('+new-b😀');
            expect(internals.runs.get('run-1')?.structuredMeta).toMatchObject({ payload: {
                outputs: { summary: { state: outcome === 'complete' ? 'complete' : 'partial' } }, analysis: {
                    suppliedChangeRefs: ['change-0'], analysedChangeRefs: outcome === 'complete' ? ['change-0'] : [],
                    remainingChangeRefs: outcome === 'complete' ? [] : ['change-0'],
                } } });
        } finally { await attachment?.release(); }
    }));
    it.each(['rejected', 'outcomeUnknown'] as const)('preserves usable parts after %s continuation admission without poisoning lifecycle custody', async (failure) => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { manager, internals, attachment, emitRuntimeEvent, acceptInput, admittedParts } = composeRetainedRun(failure);
        const controller = internals.controllers.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [],
                files: ['a.ts', 'b.ts'].map((path, index) => ({ path, changeKind: 'modified', binary: false,
                    generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: `@@ -1 +1 @@\n-old\n+new-${path}\n` },
                    occurrences: [{ id: `change-${index}`, alias: `c${index + 1}`, path, position: 0,
                        before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }],
                })),
            } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            source: comparison.source, sourceKey: comparison.id, comparison, outputs: ['summary'],
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            await acceptInput('full-evidence', 'full-turn');
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'full-turn', diagnostic: { code: 'agent_context_window_exceeded', severity: 'error' } });
            await controller.pendingHostBarrier;
            await acceptInput(admittedParts[0]!.localId, 'part-a');
            controller.buffer = JSON.stringify({ summaryMarkdown: 'Usable part a' });
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3, turnId: 'part-a' });
            await expect(controller.pendingHostBarrier).resolves.toBeUndefined();
            expect(admittedParts).toHaveLength(2);
            expect(internals.runs.get('run-1')).toMatchObject({ status: 'running',
                error: { code: failure === 'outcomeUnknown' ? 'execution_run_send_outcome_unknown' : 'admission_boundary_failure' },
                structuredMeta: { payload: { summaryMarkdown: 'Usable part a', outputs: { summary: { state: failure === 'outcomeUnknown' ? 'writing' : 'partial' } },
                    analysis: { analysedChangeRefs: ['change-0'], remainingChangeRefs: ['change-1'] } } } });
            expect(internals.controllers.get('run-1')).toBe(controller);
            if (failure === 'outcomeUnknown') await manager.waitForOutput('run-1', { kind: 'review_walkthrough', comparisonId: comparison.id });
        } finally { await attachment?.release(); }
    }));
    it('never invents a capacity retry from an unclassified failure or a cancelled controller', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput, admittedParts } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            source: { kind: 'workingTree' }, metadata: { source: { kind: 'workingTree' }, sourceKey: 'test' },
        } });
        try {
            await acceptInput('unknown-input', 'unknown-turn');
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'unknown-turn', diagnostic: { code: 'unknown', severity: 'error' } });
            await controller.pendingHostBarrier;
            await acceptInput('cancelled-input', 'cancelled-turn');
            controller.cancelled = true;
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'session-1', sequence: 3, emittedAtMs: 3,
                turnId: 'cancelled-turn', diagnostic: { code: 'agent_context_window_exceeded', severity: 'error' } });
            await controller.pendingHostBarrier;
            expect(admittedParts).toEqual([]);
        } finally { await attachment?.release(); }
    });

    it('partitions native-rejected evidence through new admissions on the same retained run and publishes integrated output', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput, admittedParts } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [],
                files: ['a.ts', 'b.ts'].map((path, index) => ({ path, changeKind: 'modified', binary: false,
                    generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: `@@ -1 +1 @@\n-old-${path}\n+new-${path}\n` },
                    occurrences: [{ id: `change-${index}`, alias: `c${index + 1}`, path, position: 0,
                        before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }],
                })),
            } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            source: comparison.source, sourceKey: comparison.id, comparison, outputs: ['summary'],
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            await acceptInput('full-evidence', 'full-turn');
            emitRuntimeEvent({ kind: 'turn-failed', sessionId: 'session-1', sequence: 2, emittedAtMs: 2,
                turnId: 'full-turn', diagnostic: { code: 'agent_context_window_exceeded', message: 'Context window exceeded', severity: 'error' } });
            await vi.waitFor(() => expect(admittedParts).toHaveLength(1));
            expect(controller.lastInputTurn).toMatchObject({ turnId: 'full-turn', state: 'failed' });
            expect(admittedParts[0]?.text).toContain('+new-a.ts');
            expect(admittedParts[0]?.text).not.toContain('+new-b.ts');
            // Discussion may already be queued ahead of the host-authored next part.
            const pendingPartCount = admittedParts.length;
            await acceptInput('human-discussion', 'discussion-between-parts');
            controller.buffer = 'An ordinary explanation while generation continues.';
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 3, emittedAtMs: 3,
                turnId: 'discussion-between-parts' });
            await controller.pendingHostBarrier;
            expect(admittedParts).toHaveLength(pendingPartCount);
            for (const [index, summary] of ['Part a', 'Part b', 'Integrated result'].entries()) {
                await acceptInput(admittedParts[index]!.localId, `part-${index}`);
                controller.buffer = JSON.stringify({ summaryMarkdown: summary });
                emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: index + 3,
                    emittedAtMs: index + 3, turnId: `part-${index}` });
                await controller.pendingHostBarrier;
                if (index === 0) expect(internals.runs.get('run-1')?.intentInput).toMatchObject({
                    scmAnalysis: { current: ['change-1'], analysed: ['change-0'] },
                });
                if (index < 2) expect(admittedParts).toHaveLength(index + 2);
            }
            expect(admittedParts).toHaveLength(3);
            expect(admittedParts[2]?.text).not.toContain('+new-a.ts');
            expect(internals.runs.get('run-1')).toMatchObject({ status: 'running', structuredMeta: {
                payload: { summaryMarkdown: 'Integrated result', outputs: { summary: { state: 'complete' } },
                    analysis: { suppliedChangeRefs: ['change-0', 'change-1'], analysedChangeRefs: ['change-0', 'change-1'], remainingChangeRefs: [] } },
            } });
            expect(internals.controllers.get('run-1')).toBe(controller);
            expect(controller.runtimeId).toBe('provider-session-1');
        } finally { await attachment?.release(); }
    }));

    it('publishes each structured retained turn without finishing the generator or replacing it with ordinary prose', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { internals, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const run = internals.runs.get('run-1')!;
        const comparison = ScmComparisonSchema.parse({ id: 'turn-comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...run, intent: 'scm_diff_summary', intentInput: {
            comparison, outputs: ['summary'], source: comparison.source, sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id },
        } });
        try {
            for (const [index, summary] of ['First part.', 'Integrated explanation.'].entries()) {
                const turnId = `summary-turn-${index}`;
                if (index > 0) {
                    const input = internals.runs.get('run-1')!.intentInput as { resultId: string };
                    const admitted = await scmDiffSummaryResultStore.beginInput({ cwd: '/repo', sessionId: 'session-1',
                        resultId: input.resultId, inputId: `summary-input-${index}`, outputs: ['summary'] });
                    if (!admitted.success) throw new Error(admitted.error);
                }
                await acceptInput(`summary-input-${index}`, turnId);
                controller.buffer = JSON.stringify({ summaryMarkdown: summary });
                emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: index + 2,
                    emittedAtMs: index + 2, turnId });
                await vi.waitFor(() => expect(internals.runs.get('run-1')?.structuredMeta).toMatchObject({
                    kind: 'scm_diff_summary.v1', payload: { summaryMarkdown: summary },
                }));
                expect(internals.runs.get('run-1')?.status).toBe('running');
            }
            const previous = internals.runs.get('run-1')?.structuredMeta;
            await acceptInput('discussion-input', 'discussion-turn');
            controller.buffer = 'This is an ordinary answer about the code.';
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 5,
                emittedAtMs: 5, turnId: 'discussion-turn' });
            await controller.pendingHostBarrier;
            expect(internals.runs.get('run-1')?.structuredMeta).toEqual(previous);
            expect(internals.runs.get('run-1')?.status).toBe('running');
        } finally { await attachment?.release(); }
    }));

    it('projects the exact acceptance and native start for a retained Workflow input', async () => {
        const { internals, attachment, emitRuntimeEvent } = composeRetainedRun();
        const controller = internals.controllers.get('run-1')!;
        const observations: unknown[] = [];
        controller.workflowObservation = {
            localInputId: 'workflow-retained', usage: createExactTurnUsageAccumulator(),
            sink: { commit: async (observation) => { observations.push(observation); } },
        };
        try {
            emitRuntimeEvent({ kind: 'input-accepted', sessionId: 'session-1', sequence: 1, emittedAtMs: 100,
                inputIds: ['unrelated-input'], delivery: { kind: 'newTurn', turnId: 'unrelated-turn' } });
            emitRuntimeEvent({ kind: 'input-accepted', sessionId: 'session-1', sequence: 2, emittedAtMs: 2_000,
                inputIds: ['workflow-retained'], delivery: { kind: 'newTurn', turnId: 'workflow-turn' } });
            emitRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', sequence: 3, emittedAtMs: 2_100,
                turnId: 'unrelated-turn', startedBy: 'host', startingInputId: 'unrelated-input' });
            emitRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', sequence: 4, emittedAtMs: 2_200,
                turnId: 'workflow-turn', startedBy: 'host', startingInputId: 'workflow-retained' });
            await controller.pendingHostBarrier;
            expect(observations).toEqual([
                { kind: 'input_accepted', runId: 'run-1', localInputId: 'workflow-retained', acceptedAtMs: 2_000 },
                { kind: 'turn_started', runId: 'run-1', localInputId: 'workflow-retained', turnId: 'workflow-turn' },
            ]);
        } finally {
            await attachment?.release();
        }
    });

    it('observes an active retained input through a failed Home read', async () => {
        const homeRead = createDeferred<never>();
        const readPendingStatuses = vi.fn(() => homeRead.promise);
        const { manager, attachment, emitRuntimeEvent, acceptInput } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', undefined, false,
            { listExecutionRunPendingDeliveryStatuses: readPendingStatuses });
        try {
            await acceptInput('input-1', 'turn-1');
            let observed: unknown = 'pending';
            const waiting = manager.waitForInputTurn('run-1', 'input-1').then((value) => { observed = value; });
            expect(readPendingStatuses).toHaveBeenCalledOnce();
            homeRead.reject(new Error('Home unavailable'));
            await homeRead.promise.catch(() => undefined);
            expect(observed).toBe('pending');
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'turn-1' });
            await vi.waitFor(() => expect(observed).not.toBe('pending'), { timeout: 1_000 });
            await waiting;
            const publicTurns = manager.getPublic('run-1')?.inputTurns;
            expect(publicTurns).toMatchObject({
                occurrenceId: 'retained-occurrence-1',
                last: { turnId: 'turn-1', inputIds: ['input-1'], state: 'completed' },
            });
            // The blocking exact observation and the public state agree on one occurrence.
            expect(observed).toEqual({ occurrenceId: publicTurns?.occurrenceId, turn: publicTurns?.last });
        } finally {
            await attachment?.release();
        }
    });

    it('returns a settled retained input without reading Home', async () => {
        const readPendingStatuses = vi.fn(async () => []);
        const { manager, attachment, emitRuntimeEvent, acceptInput, internals } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', undefined, false,
            { listExecutionRunPendingDeliveryStatuses: readPendingStatuses });
        try {
            await acceptInput('input-1', 'turn-1');
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'turn-1' });
            await internals.controllers.get('run-1')!.pendingHostBarrier;
            await expect(manager.waitForInputTurn('run-1', 'input-1')).resolves.toMatchObject({
                occurrenceId: 'retained-occurrence-1',
                turn: { inputIds: ['input-1'], state: 'completed' },
            });
            expect(readPendingStatuses).not.toHaveBeenCalled();
        } finally { await attachment.release(); }
    });

    it('stops a reopened Run whose runtime cannot cancel its active turn', async () => {
        const { manager, internals, attachment, acceptInput } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', undefined, false, undefined, undefined, false);
        try {
            const reopened = { ...internals.runs.get('run-1')!, terminalOccurrenceId: 'earlier-occurrence' };
            internals.runs.set('run-1', reopened);
            await acceptInput('current-input', 'current-turn');
            await expect(manager.stop('run-1', reopened, { stoppedByPerson: true })).resolves.toMatchObject({ ok: true });
            expect(manager.getPublic('run-1')?.status).toBe('cancelled');
        } finally {
            await attachment.release();
        }
    });

    it.each(['ready', 'pending'] as const)('reports only a %s Home count when a reopened Run turn completes during Stop', async countState => {
        const pending = createDeferred<Array<{ localId: string; status: 'queued'; deliveryStatus: { status: 'queued' }; personMessageAt: number }>>();
        const reading = createDeferred<void>();
        const { manager, internals, attachment, acceptInput, emitRuntimeEvent } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', undefined, false, {
                listExecutionRunPendingDeliveryStatuses: async () => {
                    reading.resolve();
                    return pending.promise;
                },
            });
        try {
            const reopened = { ...internals.runs.get('run-1')!, terminalOccurrenceId: 'earlier-occurrence' };
            internals.runs.set('run-1', reopened);
            await acceptInput('current-input', 'current-turn');
            expect(manager.getPublic('run-1')?.inputTurns?.current?.state).toBe('active');
            const stopped = manager.stop('run-1', reopened, { stoppedByPerson: true });
            await reading.promise;
            if (countState === 'ready') {
                pending.resolve([
                    { localId: 'waiting-1', status: 'queued', deliveryStatus: { status: 'queued' }, personMessageAt: 3 },
                    { localId: 'waiting-2', status: 'queued', deliveryStatus: { status: 'queued' }, personMessageAt: 4 },
                ]);
                await pending.promise;
            }
            emitRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', sequence: 2, emittedAtMs: 2, turnId: 'current-turn' });
            await internals.controllers.get('run-1')?.pendingHostBarrier;
            await expect(stopped).resolves.toEqual(countState === 'ready' ? { ok: true, queuedPersonMessageCount: 2 } : { ok: true });
            expect(manager.getPublic('run-1')).toMatchObject({
                status: 'running', inputTurns: { last: { turnId: 'current-turn', state: 'completed' } },
            });
        } finally {
            pending.resolve([]);
            await attachment.release();
        }
    });

    it('stops the turn of a reopened Run while the Home cannot list its waiting messages', async () => {
        const homeRead = createDeferred<never>();
        const { manager, internals, attachment, acceptInput } = composeRetainedRun(
            undefined, undefined, false, 'sidechain-1', undefined, false,
            { listExecutionRunPendingDeliveryStatuses: () => homeRead.promise });
        try {
            const reopened = { ...internals.runs.get('run-1')!, terminalOccurrenceId: 'earlier-occurrence' };
            internals.runs.set('run-1', reopened);
            await acceptInput('current-input', 'current-turn');
            const controller = internals.controllers.get('run-1');
            if (controller?.kind !== 'backend') throw new Error('Expected the reopened Run runtime');
            const cancel = vi.spyOn(controller.backend, 'cancel');
            const stopped = manager.stop('run-1', reopened, { stoppedByPerson: true });
            await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce(), { timeout: 1_000 });
            homeRead.reject(new Error('Home unavailable'));
            await expect(stopped).resolves.toEqual({ ok: true });
        } finally {
            homeRead.promise.catch(() => undefined);
            homeRead.reject(new Error('Test ended'));
            await attachment.release();
        }
    });

    it('retains the cancelled retained input under the canonical occurrence when the Run is stopped', async () => runWithScmAccountScope('retained-input-fixture-account', async () => {
        const { manager, internals, attachment, acceptInput } = composeRetainedRun();
        const comparison = ScmComparisonSchema.parse({ id: 'comparison', source: { kind: 'workingTree' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [], files: [] } });
        internals.runs.set('run-1', { ...internals.runs.get('run-1')!, intent: 'scm_diff_summary', intentInput: {
            comparison, sourceKey: comparison.id, metadata: { source: comparison.source, sourceKey: comparison.id }, outputs: ['summary', 'walkthrough'],
        }, structuredMeta: { kind: 'scm_diff_summary.v1', payload: { success: true, comparison, sourceKey: comparison.id,
            metadata: { source: comparison.source, sourceKey: comparison.id }, requestedOutputs: ['summary', 'walkthrough'],
            outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'Retained completed output' } }, walkthrough: { state: 'writing' } },
            analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
        } } });
        try {
            await acceptInput('input-2', 'turn-2');
            expect(manager.getPublic('run-1')?.inputTurns).toMatchObject({
                occurrenceId: 'retained-occurrence-1',
                current: { turnId: 'turn-2', state: 'active' },
            });
            await manager.stop('run-1');
            expect(internals.controllers.has('run-1')).toBe(false);
            expect(internals.runs.get('run-1')?.structuredMeta).toMatchObject({ payload: { outputs: {
                summary: { state: 'complete', value: { summaryMarkdown: 'Retained completed output' } }, walkthrough: { state: 'cancelled' },
            } } });
            expect(internals.runs.get('run-1')?.inputTurns).toEqual({
                occurrenceId: 'retained-occurrence-1',
                last: { turnId: 'turn-2', inputIds: ['input-2'], state: 'cancelled' },
            });
            await expect(manager.waitForInputTurn('run-1', 'input-2')).resolves.toEqual({
                occurrenceId: 'retained-occurrence-1',
                turn: { turnId: 'turn-2', inputIds: ['input-2'], state: 'cancelled' },
            });
        } finally {
            await attachment?.release();
        }
    }));
});
