import { describe, expect, it, vi } from 'vitest';
import { readClientActionRequesterRefusal } from '@/session/actions/actionPrincipalAccount';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent, AgentSessionRealtimeConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import { createActionExecutor, UsageEventIngestRequestSchema, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { openStoredReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1, type StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { applyReviewCommentPreparedSensitiveMutationV1, deriveReviewCommentStructuralMutationV1, projectReviewCommentStructuralMutationV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import { ReviewCommentSetDispositionRequestV1Schema, ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { HostSessionRuntimeHookRuntime } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import { resolveHostSessionRuntimeFactoryResult } from '@/agent/runtime/session/loop/factoryResult';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createNativeAgentRuntimeSessionPlanFixture as createNativeAgentRuntimeSessionPlan } from './nativeAgentSession.composed.testkit';
import { createNativeSessionClientTestPort, createExternalContributionFixtures, createLease, createSessionHostServiceOwners } from './nativeAgentSession.composed.testkit';
import { buildUsageEventIngestRequest } from '@/usage/buildUsageEventIngestRequest';
import { createAgentSessionRealtimeVoiceAuthority } from '@/agent/runtime/session/realtime/resolveAgentSessionRealtimeVoiceAuthority';
import { registerAgentSessionRealtimeVoiceRpc } from '@/agent/runtime/session/realtime/registerAgentSessionRealtimeVoiceRpc';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { runScmCommand, runWithScmCommandRunner } from '@/scm/runtime';
import type { Metadata, PermissionMode, UserMessage } from '@/api/types';
import { createHappierActionIngressExecutor } from '@/agent/permissions/happierActionPermission';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { SessionInputRequestV2Schema, settleSessionInputRequestV2, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { areSameAgentRoutingIdentity, getAgentCore, type BundledAgentId, type SessionModeKind } from '@happier-dev/agents';
import { SESSION_WAKE_SCHEDULE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';

async function openSession(binding?: SessionTeamCredentialBindingIntentV1, connectedAccounts: NonNullable<AgentSessionOpenRequest['connectedAccounts']> = [], runtimeAuth?: AgentSessionRuntime['runtimeAuth'], attached = false, realtimeConversation?: AgentSessionRealtimeConversation, exec?: ExecService, permissionFixture?: { agentId: BundledAgentId; getPermissionMode: () => PermissionMode }) {
    const agentId = permissionFixture?.agentId ?? 'acme-applied-reader';
    const contributions = createExternalContributionFixtures(agentId);
    const agent = permissionFixture
        ? getResolvedContributionRegistry().agents.find(candidate => areSameAgentRoutingIdentity(candidate.id, agentId))
        : contributions.agent;
    if (!agent?.pluginId) throw new Error(`Missing Agent contribution for ${agentId}`);
    const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
    const nativeSession: AgentSessionRuntime & { realtimeConversation?: AgentSessionRealtimeConversation } = {
        send: async () => ({ status: 'admitted' }),
        ...(permissionFixture ? {
            cancel: async () => ({ status: 'notRunning' as const }),
            updateConfiguration: async () => ({ status: 'applied' as const, changed: [] }),
            compact: async () => ({ status: 'admitted' as const }),
        } : {}),
        watch: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; }, dispose: async () => undefined,
        ...(runtimeAuth ? { runtimeAuth } : {}),
        ...(realtimeConversation ? { realtimeConversation } : {}),
    };
    const plan = await createNativeAgentRuntimeSessionPlan({
        runtime: { sessions: { open: async () => nativeSession } },
        lease: { ...createLease(agentId), pluginId: agent.pluginId },
        backend: { ...contributions.backend, provenance: agent.provenance, source: agent.source, pluginId: agent.pluginId }, agent,
        createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
        ...(exec ? { createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec }) } : {}),
        // Runner materialization is out-of-process custody, not a replacement of host logic.
        prepareTeamCredentialProviderBinding: async () => ({
            providerBinding: {
                source: { kind: 'team_resource', resourceId: 'opened-resource', resourceRevision: 3 },
                model: { id: 'team-model', name: 'Team model' },
                upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.example/v1', credential: 'apiKey' },
                materialization: { v: 1, kind: 'spawnEnv' },
            },
            environmentOverlay: [], additionalRedactionValues: [], cleanup: () => undefined,
        }),
        sessionInput: buildPluginSessionBindingInput({
            credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
            directory: '/tmp/applied-reader', backendTarget: { kind: 'backend', backendId: agentId },
            resolveLateEnvironment: async () => ({
                environmentVariables: {}, unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [],
                sessionConnectedAccounts: connectedAccounts,
            }),
            ...(binding ? {
                modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: `backend:${agentId}`, providerConnectionId: null, modelId: 'team-model' } },
                ...(attached ? { existingSessionId: 'applied-reader', sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
                    metadata: {}, metadataVersion: 1, agentState: null, agentStateVersion: 0, acceptedTeamCredentialBinding: binding,
                } } } : { teamCredentialBindings: [binding] }),
            } : {}),
        }),
    });
    if (!plan.config.createSessionRuntime) throw new Error('expected a session runtime factory');
    const published: Array<Parameters<ApiSessionClient['publishUsageObservation']>[0]> = [];
    const session = createNativeSessionClientTestPort('applied-reader', {
        publishUsageObservation: (input: Parameters<ApiSessionClient['publishUsageObservation']>[0]) => { published.push(input); },
    });
    // The host factory's process/transport fixture is intentionally narrower than a full runner.
    const created = await plan.config.createSessionRuntime({
        directory: '/tmp/applied-reader', metadata: {}, machineId: 'machine-1', session,
        transcriptSession: {}, messageBuffer: {}, mcpServers: {}, permissionHandler: { cancelByPluginTurn: async () => undefined },
        getPermissionMode: permissionFixture?.getPermissionMode ?? (() => 'default'), setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
    } as never);
    const resolved = resolveHostSessionRuntimeFactoryResult(created);
    // Match the host loop's native-runtime-or-operations projection of existing hook controls.
    const hookRuntime = (resolved.nativeRuntime ?? resolved.runtime) as HostSessionRuntimeHookRuntime;
    return { created, hookRuntime, session, agentId, published, emit: (event: AgentSessionRuntimeEvent) => { for (const listener of listeners) listener(event); } };
}

describe('native accepted-open applied selection', () => {
    it.each(['muse', 'opencode'] as const)('uses the active turn mode for %s Actions', async agentId => {
        const capability = getAgentCore(agentId);
        expect(capability.tools.delivery).toBe('native_mcp');
        expect(capability.tools.mcpToolControl).toBeUndefined();
        let sessionMode: PermissionMode = 'yolo';
        let activeMode: PermissionMode = sessionMode;
        let sessionModeKind: SessionModeKind | null = null;
        const { created, session, emit } = await openSession(undefined, [], undefined, false, undefined, undefined, {
            agentId, getPermissionMode: () => activeMode,
        });
        const unsubscribe = created.operations.subscribeRuntimeEvents(() => undefined);
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode, {
            batcher: combinePermissionModeQueuedPrompts,
        });
        const storedMessage = vi.fn<(message: UserMessage) => void>();
        registerPermissionModeMessageQueueBinding({
            session: { sessionId: session.sessionId, onUserMessage: handler => { storedMessage.mockImplementation(handler); },
                updateMetadata: (updater: (value: Metadata) => Metadata) => updater(session.getMetadataSnapshot() as Metadata) },
            queue, getCurrentPermissionMode: () => sessionMode, setCurrentPermissionMode() {},
        });
        const readWitness = () => created.operations.readActiveTurnAdmissionWitness?.() ?? null;
        const ingress = createHappierActionIngressExecutor({
            executor: { execute: async (_id, _input, context) => ({ ok: true, result: context?.callerPermissionMode }) },
            readPermission: () => ({ mode: sessionMode, witness: readWitness(), sessionModeKind }),
        });
        let sequence = 0;
        const runTurn = async (messageMode?: PermissionMode) => {
            const localId = `input-${sequence}`;
            const turnId = `turn-${sequence}`;
            storedMessage({ role: 'user', localId, content: { type: 'text', text: 'Schedule a reminder.' },
                ...(messageMode ? { meta: { permissionMode: messageMode } } : {}) });
            const queued = await queue.waitForMessagesAndGetAsString();
            if (!queued) throw new Error('Stored input did not enter the Session queue');
            activeMode = queued.mode.permissionMode;
            await created.operations.sendTurnPrompt(queued.message.text, { turnId, localId: queued.message.localId,
                ...(queued.message.causalPermissionAuthority ? { causalPermissionAuthority: queued.message.causalPermissionAuthority } : {}) });
            emit({ kind: 'input-accepted', sequence: ++sequence, sessionId: session.sessionId, emittedAtMs: sequence,
                inputIds: [localId], delivery: { kind: 'newTurn', turnId } });
            emit({ kind: 'turn-start', sequence: ++sequence, sessionId: session.sessionId, emittedAtMs: sequence, turnId, startedBy: 'host' });
            expect(readWitness()?.callerPermissionMode).toBe(activeMode);
            expect(readWitness()?.causalPermissionAuthority).toBeUndefined();
            const result = await ingress.execute(SESSION_WAKE_SCHEDULE_ACTION_ID_V1, { sessionId: session.sessionId });
            emit({ kind: 'turn-complete', sequence: ++sequence, sessionId: session.sessionId, emittedAtMs: sequence, turnId });
            expect(readWitness()).toBeNull();
            return result;
        };
        const readOnly = { ok: false, errorCode: 'permission_exceeds_ceiling',
            error: 'permission_exceeds_ceiling: This Action is unavailable in read-only mode.' };
        try {
            await expect(runTurn('read-only')).resolves.toEqual(readOnly);
            await expect(runTurn()).resolves.toEqual({ ok: true, result: 'yolo' });
            await expect(runTurn('yolo')).resolves.toEqual({ ok: true, result: 'yolo' });
            await expect(runTurn('default')).resolves.toEqual({ ok: true, result: 'default' });
            sessionMode = 'safe-yolo';
            await expect(runTurn('yolo')).resolves.toEqual({ ok: true, result: 'safe-yolo' });
            sessionMode = 'read-only';
            await expect(runTurn('yolo')).resolves.toEqual(readOnly);
            sessionMode = 'yolo';
            sessionModeKind = 'ask-first';
            await expect(runTurn('yolo')).resolves.toEqual({ ok: true, result: 'default' });
            sessionModeKind = 'plan';
            await expect(runTurn('yolo')).resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling',
                error: expect.stringContaining('unavailable in plan mode') });
        } finally { unsubscribe(); await created.operations.resetOrDisposeRuntime(); }
    });

    it.each([undefined, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID])(
        'saves advice from a stored Machine-admitted verify turn without approving a decision (profile: %s)',
        async approvalProfileId => {
        const { created, session, emit, agentId } = await openSession();
        const unsubscribe = created.operations.subscribeRuntimeEvents(() => undefined);
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(mode => mode.permissionMode, {
            batcher: combinePermissionModeQueuedPrompts,
        });
        const storedMessage = vi.fn<(message: UserMessage) => void>();
        registerPermissionModeMessageQueueBinding({
            session: { sessionId: session.sessionId, onUserMessage: handler => { storedMessage.mockImplementation(handler); },
                updateMetadata: (updater: (value: Metadata) => Metadata) => updater(session.getMetadataSnapshot() as Metadata) },
            queue, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
        });
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const authority = settleSessionInputRequestV2({ inputAdmissionReceipt, currentSessionPermissionCeiling: 'default',
            request: SessionInputRequestV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' },
                workflow: { purpose: 'invocation', runId: 'workflow', invocationRecordId: 'verify-step' },
                permission: { requestedPermissionCeiling: 'read-only' }, reviewVerification: { reviewId: 'review', verify: true },
            }),
        });
        try {
            storedMessage({ role: 'user', localId: 'verify-input', content: { type: 'text', text: 'Verify the finding.' },
                inputAdmissionReceipt, meta: withSessionInputAuthority({}, authority) });
            const queued = await queue.waitForMessagesAndGetAsString();
            if (!queued) throw new Error('Stored verify input did not enter the Session queue');
            const turnId = 'verify-turn';
            const { message } = queued;
            await created.operations.sendTurnPrompt(message.text, { turnId, localId: message.localId,
                userMessageSeq: message.userMessageSeq, causalPermissionAuthority: message.causalPermissionAuthority });
            // External Agent acknowledgement binds the real queued input to the provider turn.
            emit({ kind: 'input-accepted', sequence: 0, sessionId: session.sessionId, emittedAtMs: 1,
                inputIds: ['verify-input'], delivery: { kind: 'newTurn', turnId } });
            emit({ kind: 'turn-start', sequence: 1, sessionId: session.sessionId, emittedAtMs: 2, turnId, startedBy: 'host' });
            const actor = { kind: 'agent' as const, agentId, sessionId: session.sessionId };
            const commentIds = ['first', 'second', 'third'];
            const stored = new Map<string, StoredReviewCommentV1>();
            for (const id of commentIds) {
                const { structural, sensitive } = splitReviewCommentV1(ReviewCommentV1Schema.parse({
                    v: 1, id, accountId: 'requester', reviewId: 'review', threadId: id,
                    anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
                    body: 'Potential issue', bodyVersion: 1, edits: [], author: { kind: 'user', userId: 'requester' },
                    state: 'open', flags: {}, dispositions: {}, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
                }));
                stored.set(id, { v: 1, structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' }) });
            }
            const approvalsCreate = vi.fn(async () => { throw new Error('Verifier requested approval'); });
            const notificationsNotifyMe = vi.fn(async () => { throw new Error('Verifier notified the requester'); });
            const executor = createActionExecutor({
                approvalsCreate, notificationsNotifyMe,
                readApprovalProfile: id => bindApprovalProfileV1([], id),
                async reviewCommentAction({ actionId, input, reviewCommentPrincipal }) {
                    expect(actionId).toBe('reviews.comments.setDisposition');
                    expect(reviewCommentPrincipal?.actor).toEqual(actor);
                    const parsed = ReviewCommentSetDispositionRequestV1Schema.parse(input);
                    const current = stored.get(parsed.commentId)!;
                    const opened = openStoredReviewCommentV1({ stored: current, mode: 'plain' });
                    if (opened.status !== 'available') throw new Error('Home fixture could not open the finding');
                    const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.setDisposition', parsed);
                    const [prepared] = deriveReviewCommentStructuralMutationV1({
                        mutation, actor, accountId: 'requester', current: [current.structural],
                        runtime: { now: () => 2, createId: prefix => `${prefix}-${parsed.clientMutationId}` },
                    }).records;
                    if (!prepared) throw new Error('Home fixture did not prepare a disposition');
                    const sensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation, input: parsed, prepared, previous: opened.comment });
                    const written = { v: 1 as const, structural: prepared.structural,
                        sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...prepared, sensitive, mode: 'plain' }) };
                    stored.set(parsed.commentId, written);
                    const saved = openStoredReviewCommentV1({ stored: written, mode: 'plain' });
                    if (saved.status !== 'available') throw new Error('Home fixture could not reopen the saved finding');
                    return { comment: saved.comment };
                },
            });
            const readWitness = () => created.operations.readActiveTurnAdmissionWitness?.() ?? null;
            const ingress = createHappierActionIngressExecutor({
                executor,
                readPermission: () => ({ mode: 'default', witness: readWitness() }),
            });
            const context = {
                surface: 'agent' as const, authority: 'account_automation' as const, approvalProfileId,
                causalPermissionAuthority: readWitness()?.causalPermissionAuthority,
                callerPermissionMode: readWitness()?.callerPermissionMode,
                reviewCommentPrincipal: { actor },
            };
            for (const commentId of commentIds) {
                const reason = `The caller checks ${commentId}.`;
                const choice = { reviewId: 'review', commentId, expectedServerRevision: 1,
                    disposition: 'suggest_ignore', reason, clientMutationId: `verify-${commentId}` };
                await expect(ingress.execute('reviews.comments.setDisposition', choice, context))
                    .resolves.toMatchObject({ ok: true, result: { comment: { id: commentId, state: 'open' } } });
                expect(openStoredReviewCommentV1({ stored: stored.get(commentId)!, mode: 'plain' })).toMatchObject({
                    status: 'available', comment: { state: 'open', dispositions: { [`agent:${agentId}:${session.sessionId}`]: 'suggest_ignore' },
                        dispositionNotes: { [`agent:${agentId}:${session.sessionId}`]: { reason, by: actor, at: 2 } } },
                });
            }
            for (const [actionId, input] of [
                ['reviews.comments.edit', { reviewId: 'review' }],
                ['reviews.comments.transition', { reviewId: 'review' }],
                ['reviews.comments.setDisposition', { reviewId: 'review', disposition: 'blocking' }],
                ['reviews.comments.setDisposition', { reviewId: 'another-review', disposition: 'suggest_ignore' }],
            ] as const) {
                await expect(ingress.execute(actionId, input, context)).resolves.toMatchObject({
                    ok: false, errorCode: 'permission_exceeds_ceiling',
                });
            }
            expect(approvalsCreate).not.toHaveBeenCalled();
            expect(notificationsNotifyMe).not.toHaveBeenCalled();
        } finally { unsubscribe(); await created.operations.resetOrDisposeRuntime(); }
    });

    it('never borrows plugin Exec when host SCM authority is absent, including after recreation', async () => {
        // The separate composed suite proves production runner/daemon SCM wiring.
        // A bare native Session must fail closed rather than borrow plugin authority.
        const resolve = vi.fn<ExecService['systemTools']['resolve']>(async () => {
            throw new PluginError({ code: 'workspace_exec_isolation_unavailable', message: 'Workspace execution is unavailable' });
        });
        const { created, hookRuntime } = await openSession(undefined, [], undefined, false, undefined, {
            ...createUnavailablePluginServices().exec, systemTools: { resolve },
        });
        const command = { bin: 'git', cwd: '/tmp/applied-reader', args: ['rev-parse', '--show-toplevel'] };
        const runCheckpointCommand = () => runWithScmCommandRunner(hookRuntime.runScmCommand, () => runScmCommand(command));
        try {
            await expect(runCheckpointCommand()).resolves.toMatchObject({
                success: false, stdout: '', stderr: 'scm_exec_unavailable', exitCode: -1,
            });
            expect(resolve).not.toHaveBeenCalled();
            await created.operations.resetOrDisposeRuntime('runtime_recovery');
            await expect(runCheckpointCommand()).resolves.toMatchObject({
                success: false, stdout: '', stderr: 'scm_exec_unavailable', exitCode: -1,
            });
            expect(resolve).not.toHaveBeenCalled();
            await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            await expect(runCheckpointCommand()).resolves.toMatchObject({
                success: false, stdout: '', stderr: 'scm_exec_unavailable', exitCode: -1,
            });
            expect(resolve).not.toHaveBeenCalled();
        } finally { await created.operations.resetOrDisposeRuntime(); }
    });
    it.each(['end', 'disconnect', 'retirement', 'failed_start'] as const)('withdraws person Start authority at %s before native cleanup can settle', async ending => {
        let releaseStop!: () => void;
        let publishTerminal: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionRealtimeLifecycleEvent) => void) | undefined;
        const stopPending = new Promise<void>(resolve => { releaseStop = resolve; });
        const realtimeConversation: AgentSessionRealtimeConversation = {
            inspect: async () => ({ status: 'available', transport: 'webrtc' }),
            start: async () => ending === 'failed_start'
                ? { status: 'failed', diagnostic: { code: 'native_start_failed', severity: 'error' } }
                : ({ status: 'started', transport: { kind: 'webrtc', answerSdp: 'answer' },
                handle: { stop: async () => { await stopPending; return { status: 'stopped' }; },
                    watch: listener => { publishTerminal = listener; return { dispose() {} }; }, dispose() {} } }),
        };
        const { created, hookRuntime, emit, session } = await openSession(undefined, [], undefined, false, realtimeConversation);
        const unsubscribe = created.operations.subscribeRuntimeEvents(() => undefined);
        const provider = { pluginId: 'acme.agent-plugin', localId: 'realtime' };
        const retirement = new AbortController();
        const handlers = new Map<string, import('@/api/rpc/types').RpcHandler>();
        const registration = registerAgentSessionRealtimeVoiceRpc({
            rpc: { registerHandler: (method, handler) => { handlers.set(method, handler); } }, runtime: hookRuntime,
            getHappierSessionId: () => session.sessionId, ownerId: 'session-occurrence', agentGeneration: 'generation',
            isOccurrenceCurrent: () => true, resolveProviderOccurrenceId: () => 'provider-occurrence',
            resolveRetirementSignal: () => retirement.signal,
            resolveConversation: () => ({ conversation: realtimeConversation, retirementSignal: retirement.signal }),
            admitNativeInput: async ({ admission, conversation, signal }) => {
                const admitted = hookRuntime.admitAgentSessionRealtimeInput?.({ admission, conversation, signal,
                    agentStartCaller: { kind: 'session', sessionId: session.sessionId, starterDepth: 0, turnDepth: 0 } });
                if (!admitted) throw new Error('Native admission unavailable');
                return { dispose: async () => { admitted.dispose(); } };
            },
        });
        const request = { v: 1, provider, applicationAttemptId: 'live-attempt', transport: { kind: 'webrtc', offerSdp: 'offer' } };
        const context = { signal: new AbortController().signal, callerAuthority: 'present_user' as const,
            authorization: { kind: 'session.write' as const, sessionId: session.sessionId, authority: 'sessionOwner' as const } };
        try {
            // A locally supplied turn/attempt name is not authenticated person input.
            await expect(handlers.get(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START)!(request,
                { signal: context.signal, callerAuthority: 'account_automation' })).resolves.toMatchObject({ ok: false });
            // A shared writer/legacy relay has Session write proof, not owner-classified Start proof.
            await expect(handlers.get(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START)!(request, {
                ...context, authorization: { kind: 'session.write', sessionId: session.sessionId },
            })).resolves.toMatchObject({ ok: false, code: 'agent_realtime_owner_required' });
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull();
            await expect(handlers.get(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START)!(request, context)).resolves.toMatchObject({
                status: ending === 'failed_start' ? 'failed' : 'started' });
            emit({ kind: 'turn-start', sequence: 1, sessionId: session.sessionId, emittedAtMs: 1, turnId: 'provider-turn', startedBy: 'provider' });
            if (ending === 'failed_start') {
                expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull();
                return;
            }
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toMatchObject({ turnId: 'provider-turn',
                nativeRealtimeAdmission: { attemptId: request.applicationAttemptId } });
            if (ending === 'disconnect' || ending === 'retirement') {
                if (ending === 'disconnect') publishTerminal?.({ kind: 'terminal', reason: 'upstream_closed' });
                else retirement.abort();
                expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull();
                return;
            }
            await expect(handlers.get(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_STOP)!({ v: 1, provider, applicationAttemptId: 'other-attempt' }, context))
                .resolves.toMatchObject({ status: 'already_stopped' });
            expect(created.operations.readActiveTurnAdmissionWitness?.()).not.toBeNull();
            const stopping = handlers.get(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_STOP)!({ v: 1, provider, applicationAttemptId: request.applicationAttemptId }, context);
            await vi.waitFor(() => expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull());
            releaseStop();
            await expect(stopping).resolves.toMatchObject({ status: 'stopped' });
            publishTerminal?.({ kind: 'terminal', reason: 'upstream_closed' });
        } finally { releaseStop(); registration.dispose(); unsubscribe(); await created.operations.resetOrDisposeRuntime(); }
    });
    it('admits provider-started native input only under the exact live host Realtime fact, without Queue custody', async () => {
        const conversation: AgentSessionRealtimeConversation = { inspect: async () => ({ status: 'available', transport: 'webrtc' }),
            start: async () => ({ status: 'busy' }) };
        const { created, hookRuntime, emit } = await openSession(undefined, [], undefined, false, conversation);
        const unsubscribe = created.operations.subscribeRuntimeEvents(() => undefined);
        const lifetime = new AbortController();
        const admission = { admissionId: 'native-input-1', occurrenceId: 'native-occurrence-1', attemptId: 'voice-attempt-1' };
        const caller = { kind: 'session' as const, sessionId: 'applied-reader', starterDepth: 0, turnDepth: 0 };
        let sequence = 0;
        const start = (turnId: string) => emit({ kind: 'turn-start', sequence: ++sequence, sessionId: 'applied-reader',
            emittedAtMs: sequence, turnId, startedBy: 'provider' });
        const complete = (turnId: string) => emit({ kind: 'turn-complete', sequence: ++sequence, sessionId: 'applied-reader',
            emittedAtMs: sequence, turnId });
        try {
            start('unadmitted');
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull();
            complete('unadmitted');
            expect(hookRuntime.admitAgentSessionRealtimeInput?.({ admission, conversation, agentStartCaller: { ...caller, sessionId: 'another-session' },
                signal: lifetime.signal })).toBeNull();
            const admitted = hookRuntime.admitAgentSessionRealtimeInput?.({ admission, conversation, agentStartCaller: caller, signal: lifetime.signal });
            start('native-voice-turn');
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toMatchObject({
                inputId: admission.admissionId, turnId: 'native-voice-turn', userMessageSeq: null, userMessageSeqs: [],
                nativeRealtimeAdmission: admission, agentStartCaller: caller,
            });
            expect(created.operations.readTurnStartingInputId?.('native-voice-turn')).toBeNull();
            complete('native-voice-turn');
            // One admitted attempt covers successive speech turns, not an invented Queue item per utterance.
            start('next-native-voice-turn');
            expect(created.operations.readActiveTurnAdmissionWitness?.()?.inputId).toBe(admission.admissionId);
            lifetime.abort();
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull();
            admitted?.dispose();
            complete('next-native-voice-turn');
            start('after-end');
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toBeNull();
        } finally { unsubscribe(); await created.operations.resetOrDisposeRuntime(); }
    });
    it('refuses App Actions on turns that voice left unnamed, and tells the owner what works', async () => {
        const conversation: AgentSessionRealtimeConversation = { inspect: async () => ({ status: 'available', transport: 'webrtc' }),
            start: async () => ({ status: 'busy' }) };
        const { created, hookRuntime, emit } = await openSession(undefined, [], undefined, false, conversation);
        const unsubscribe = created.operations.subscribeRuntimeEvents(() => undefined);
        const sessionId = 'applied-reader';
        const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
        const asked = (accountId: string) => ({ requestRef: `asked-by-${accountId}`, requester: { serverId: 'home', accountId },
            persona: { serverId: 'home', sessionId }, origin: null });
        let sequence = 0;
        const base = (turnId: string) => ({ sequence: ++sequence, sessionId, emittedAtMs: sequence, turnId });
        const readRefusal = () => {
            const witness = created.operations.readActiveTurnAdmissionWitness?.();
            if (!witness) throw new Error('Expected an active turn');
            return readClientActionRequesterRefusal({ runtimeAccountId: 'owner', actionCaller: witness.agentStartCaller,
                ...(witness.nativeRealtimeAdmission ? { nativeRealtimeInput: true as const } : {}),
                actionRequestAttributionV1: witness.actionRequestAttributionV1 });
        };
        try {
            const voice = hookRuntime.admitAgentSessionRealtimeInput?.({ conversation, agentStartCaller: caller, signal: new AbortController().signal,
                admission: { admissionId: 'voice', occurrenceId: 'occurrence', attemptId: 'attempt' } });
            if (!voice) throw new Error('Voice was not admitted');
            // The owner's speech or a goal a contributor set: the Agent starts both by itself and doesn't say which it was.
            emit({ kind: 'turn-start', ...base('unnamed-turn'), agentTurnId: 'agent-turn', startedBy: 'provider' });
            // The owner may be the one speaking, so "only the owner may ask" would be a wrong reason; typing it is what works.
            expect(readRefusal()).toMatchObject({ errorCode: 'client_not_available', error: expect.stringMatching(/voice.*type/i) });
            emit({ kind: 'turn-complete', ...base('unnamed-turn') });
            await created.operations.sendTurnPrompt('open the database', { localId: 'contributor-text', turnId: 'contributor-turn',
                agentStartCaller: caller, userMessageSeq: 1, userMessageSeqs: [1], actionRequestAttributionV1: asked('contributor') });
            emit({ kind: 'turn-start', ...base('contributor-turn'), agentTurnId: 'agent-text', startedBy: 'host' });
            expect(created.operations.readActiveTurnAdmissionWitness?.()).toMatchObject({ actionRequestAttributionV1: asked('contributor') });
            expect(readRefusal()).toMatchObject({ errorCode: 'client_not_available', error: expect.not.stringMatching(/voice/i) });
        } finally { unsubscribe(); await created.operations.resetOrDisposeRuntime(); }
    });
    it('keeps native realtime reachable through the real host adapter and retires it with the Session', async () => {
        // The native Agent is the external executable boundary; all host adapters,
        // authority resolution and Session RPC dispatch below remain real.
        const realtimeConversation: AgentSessionRealtimeConversation = {
            inspect: async () => ({ status: 'available', transport: 'webrtc' }),
            start: async () => ({ status: 'busy' }),
        };
        const { created, hookRuntime, session, agentId } = await openSession(undefined, [], undefined, false, realtimeConversation);
        const provider = { pluginId: 'acme.agent-plugin', localId: 'realtime' };
        const policyAgentRef = { pluginId: provider.pluginId, localId: agentId };
        const retirement = new AbortController();
        const authority = createAgentSessionRealtimeVoiceAuthority({
            occurrenceId: 'native-realtime-owner', policyAgentRef, isAgentRuntimeCurrent: () => true,
            providers: [{ provider, occurrenceId: 'native-realtime-provider', isCurrent: () => true, retirementSignal: retirement.signal,
                declaration: { id: provider.localId, title: 'Native realtime', kind: 'conversation', roles: ['realtime_conversation'], platforms: ['web'],
                    capabilities: { turn: { cancelResponse: false, bargeIn: false } },
                    execution: { kind: 'experimental_agent_session_realtime', agent: policyAgentRef },
                    client: { artifactId: 'voice-runtime', exportName: 'activate' } },
            }],
        });
        const registration = registerAgentSessionRealtimeVoiceRpc({
            rpc: session.rpcHandlerManager, runtime: hookRuntime, getHappierSessionId: () => session.sessionId,
            ownerId: 'native-realtime-owner', agentGeneration: authority.occurrenceId,
            isOccurrenceCurrent: authority.isCurrent, resolveProviderOccurrenceId: authority.resolveProviderOccurrenceId,
            resolveRetirementSignal: authority.resolveRetirementSignal, resolveConversation: authority.resolveConversation,
        });
        const inspect = () => session.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_INSPECT, { v: 1, provider });
        try {
            await expect(inspect()).resolves.toMatchObject({ ok: true, status: 'available', transport: 'webrtc' });
            await created.operations.resetOrDisposeRuntime('runtime_recovery');
            await expect(inspect()).resolves.toMatchObject({ ok: false, reason: 'unsupported_runtime' });
            await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            await expect(inspect()).resolves.toMatchObject({ ok: true, status: 'available', transport: 'webrtc' });
            retirement.abort();
            await expect(inspect()).resolves.toMatchObject({ ok: false, reason: 'unsupported_runtime' });
        } finally {
            registration.dispose();
            await created.operations.resetOrDisposeRuntime();
        }
    });

    it.each([
        { scopes: ['workspace'], nativeScope: false, expectedScope: 'workspace' },
        { scopes: ['personal', 'workspace'], nativeScope: false, expectedScope: 'workspace' },
        { scopes: ['unknown', 'workspace'], nativeScope: false, expectedScope: 'workspace' },
        { scopes: ['personal'], nativeScope: false, expectedScope: 'personal' },
        { scopes: ['unknown'], nativeScope: false, expectedScope: undefined },
        { scopes: ['workspace'], nativeScope: true, expectedScope: 'workspace' },
        { scopes: ['workspace'], nativeScope: 'personal', expectedScope: 'personal' },
    ] as const)('captures service scope at dispatch, retaining ambiguous workspace candidates ($scopes, native=$nativeScope)', async ({ scopes, nativeScope, expectedScope }) => {
        const service = { pluginId: 'acme.connected-account', localId: 'credential' };
        const { created, published, emit } = await openSession(undefined, scopes.map((usageAccountScope, index) => ({
            purpose: 'primary', usageAccountScope, account: { service, accountId: `account-${index}` },
        })));
        const unsubscribe = created.operations.subscribeRuntimeEvents(() => undefined);
        try {
            await created.operations.sendTurnPrompt('request', { turnId: 'scope-turn', localId: 'scope-input' });
            // The native boundary proves input custody before its turn starts,
            // as the production Agent adapters do; `send` alone grants no witness.
            emit({ kind: 'input-accepted', sequence: 0, sessionId: 'applied-reader', emittedAtMs: 98,
                inputIds: ['scope-input'], delivery: { kind: 'newTurn', turnId: 'scope-turn' } });
            emit({ kind: 'turn-start', sequence: 1, sessionId: 'applied-reader', emittedAtMs: 99,
                turnId: 'scope-turn', startedBy: 'host' });
            emit({ kind: 'usage-observed', sequence: 2, sessionId: 'applied-reader', emittedAtMs: 100,
                turnId: 'scope-turn', observationId: 'scope-observation', source: 'native', scope: 'turn_delta', modelId: 'model',
                ...(nativeScope ? { attribution: { v: 1, turnId: 'scope-turn', source: { kind: 'native',
                    connectedAccount: { service, accountId: 'account-0' },
                    ...(nativeScope === 'personal' ? { accountScope: 'personal' } : {}) } } } : {}),
                tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 } });
            await vi.waitFor(() => expect(published).toHaveLength(1));
            const ingested = UsageEventIngestRequestSchema.parse(buildUsageEventIngestRequest({
                ...published[0]!, observedAt: published[0]!.observedAt ?? 100, sessionId: 'applied-reader',
            }));
            expect(ingested).toMatchObject({ attribution: { turnId: 'scope-turn', source: {
                kind: 'native', connectedAccount: scopes.length === 1 ? { service, accountId: 'account-0' } : null,
                ...(expectedScope ? { accountScope: expectedScope } : {}),
            } } });
            if (!expectedScope) expect(published[0]).not.toHaveProperty('attribution.source.accountScope');
        } finally { unsubscribe(); await created.operations.resetOrDisposeRuntime(); }
    });

    it('opens the accepted Team binding from a committed attach for an external Agent', async () => {
        const { created, hookRuntime } = await openSession({ v: 1, slot: { kind: 'provider_model' },
            resourceId: 'opened-resource', expectedResourceRevision: 3, deliveryMode: 'brokered', teamId: 'opened-team' }, [], undefined, true);
        try {
            expect(hookRuntime.readAppliedTeamCredentialModel?.()).toMatchObject({ resourceId: 'opened-resource', teamId: 'opened-team' });
        } finally { await created.operations.resetOrDisposeRuntime(); }
    });
    it('consumes response-bound native account proof across same-model switches and refuses start-only proof', async () => {
        const service = { pluginId: 'acme.connected-account', localId: 'credential' };
        let activeAccount: string | null = 'account-a';
        const { created, published, emit } = await openSession(undefined, [{ purpose: 'primary', account: { service, accountId: 'account-a' } }], {
            apply: async () => ({ ok: false, error: 'unused' }),
            // The native authentication reader is a vendor/process boundary. Host request and accounting logic stay real.
            readIdentity: async request => activeAccount ? { ok: true, serviceId: request.serviceId,
                identity: { strategy: 'provider_account_id', proofStrength: 'exact' }, runtime: { profileId: activeAccount } }
                : { ok: false, error: 'proof-unavailable' },
        });
        let sequence = 0;
        created.operations.subscribeRuntimeEvents(() => undefined);
        try {
            for (const [turnId, accountId] of [['turn-a', 'account-a'], ['turn-b', 'account-b'], ['turn-unknown', null]] as const) {
                activeAccount = accountId;
                await created.operations.sendTurnPrompt('request', { turnId, localId: turnId });
                emit({ kind: 'turn-start', sequence: ++sequence, sessionId: 'applied-reader', emittedAtMs: sequence, turnId, startedBy: 'provider' });
                // A response received after runtime selection changes must retain its dispatched account.
                activeAccount = 'later-account';
                emit({ kind: 'usage-observed', sequence: ++sequence, sessionId: 'applied-reader', emittedAtMs: sequence,
                    ...(accountId ? { attribution: { v: 1 as const, turnId, source: { kind: 'native' as const, connectedAccount: { service, accountId } } } } : {}),
                    turnId, observationId: turnId, source: 'native', scope: 'turn_delta', modelId: 'same-model',
                    tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 } });
                emit({ kind: 'turn-complete', sequence: ++sequence, sessionId: 'applied-reader', emittedAtMs: sequence, turnId });
            }
            await vi.waitFor(() => expect(published).toHaveLength(3));
            expect(published[0]).toMatchObject({ attribution: { v: 1, turnId: 'turn-a', source: { kind: 'native', connectedAccount: { service, accountId: 'account-a' } } } });
            expect(published[1]).toMatchObject({ attribution: { v: 1, turnId: 'turn-b', source: { kind: 'native', connectedAccount: { service, accountId: 'account-b' } } } });
            expect(published[2]).not.toHaveProperty('attribution');
        } finally { await created.operations.resetOrDisposeRuntime(); }
    });
    it.each([
        { deliveryMode: 'direct', teamId: 'opened-team' },
        { deliveryMode: 'brokered', teamId: 'opened-team' },
        { deliveryMode: 'brokered', teamId: null },
    ] as const)('reads the opened $deliveryMode loan from $teamId without pending intent or private material', async ({ deliveryMode, teamId }) => {
        const { created, hookRuntime, session, agentId } = await openSession({
            v: 1, slot: { kind: 'provider_model' }, resourceId: 'opened-resource',
            expectedResourceRevision: 3, deliveryMode, teamId,
        });
        try {
            expect.soft(hookRuntime.openedWithoutConnectedServices?.()).toBe(true);
            await session.updateMetadata((metadata) => ({ ...metadata, modelSelectionIntentV2: {
                kind: 'team_credential_provider_model', resourceId: 'pending-resource', teamId: 'pending-team',
                expectedResourceRevision: 4, deliveryMode, agentTargetKey: `backend:${agentId}`, modelId: 'pending-model',
            } }));
            expect(hookRuntime.readAppliedTeamCredentialModel?.()).toEqual({
                kind: 'team_credential_provider_model', resourceId: 'opened-resource', teamId,
                expectedResourceRevision: 3, deliveryMode, agentTargetKey: `backend:${agentId}`, modelId: 'team-model',
            });
        } finally { await created.operations.resetOrDisposeRuntime(); }
        expect(hookRuntime.readAppliedTeamCredentialModel?.()).toBeUndefined();
        expect(hookRuntime.openedWithoutConnectedServices?.()).toBe(false);
    });

    it('distinguishes an opened native Session from an unavailable legacy Team identity', async () => {
        const native = await openSession();
        try {
            expect.soft(native.hookRuntime.openedWithoutConnectedServices?.()).toBe(true);
            expect(native.hookRuntime.readAppliedTeamCredentialModel?.()).toBeNull();
        } finally { await native.created.operations.resetOrDisposeRuntime(); }
        const legacyTeam = await openSession({ v: 1, slot: { kind: 'provider_model' },
            resourceId: 'opened-resource', expectedResourceRevision: 3, deliveryMode: 'brokered' });
        try {
            expect(legacyTeam.hookRuntime.readAppliedTeamCredentialModel?.()).toBeUndefined();
        } finally { await legacyTeam.created.operations.resetOrDisposeRuntime(); }
    });

    it('does not turn an accepted Connected Account into empty-route proof', async () => {
        const { created, hookRuntime } = await openSession(undefined, [{
            purpose: 'primary', account: { service: { pluginId: 'acme.connected-account', localId: 'credential' }, accountId: 'account-a' },
        }]);
        try {
            expect(hookRuntime.openedWithoutConnectedServices?.()).toBe(false);
            expect(hookRuntime.readAppliedTeamCredentialModel?.()).toBeNull();
        } finally { await created.operations.resetOrDisposeRuntime(); }
    });
});
