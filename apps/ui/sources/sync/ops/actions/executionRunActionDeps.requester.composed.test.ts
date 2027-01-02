import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionCurrentProjectionRecordFixture, createPlainV2SessionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome, createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { flushHookEffects, renderHook } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const machineMethods: string[] = [];
const sessionRunActions: unknown[] = [];
const guestStartSessionId = 'guest-start-session';
let guestStartCipher: NonNullable<ReturnType<import('@/sync/encryption/encryption').Encryption['getSessionEncryption']>> | undefined;
const attachedReadBoundary: { code: string; result?: unknown; beforeReply?: () => Promise<void> } = { code: 'target_unavailable' };
// Only the external Socket.IO SDK transport is synthetic. Scoped Account,
// Machine setup/reachability, RPC envelopes and response correlation stay real.
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    socket.emitWithAck = vi.fn(async (event: string, payload: unknown) => {
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        if (!payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string'
            || !('params' in payload)) throw new Error('Missing Machine RPC wire request');
        machineMethods.push(payload.method);
        // The detached native host cannot prepare a launch from a plain RPC
        // without admitted requester custody (the READY55 failure boundary).
        if (payload.method === 'machine:execution.run.send' || payload.method === 'machine:execution.run.ensure'
            || payload.method === 'machine:execution.run.action') {
            const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
            return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, {
                ok: false, errorCode: 'plugin_exec_native_launch_unavailable', error: 'Native launch preparation unavailable',
            }, request.callId) };
        }
        if (payload.method === `${guestStartSessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1}`) {
            if (!guestStartCipher) throw new Error('Missing guest Session cipher');
            const content = { mode: 'e2ee' as const, cipher: guestStartCipher };
            const request = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
            return { ok: true, result: await socketRpcCodec.encodeResponse(
                content, refuseActionOnSessionWithoutRequesterSignInV1(), request.callId,
            ) };
        }
        if (payload.method === `${guestStartSessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`) {
            if (!guestStartCipher) throw new Error('Missing guest Session cipher');
            const content = { mode: 'e2ee' as const, cipher: guestStartCipher };
            const request = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
            expect(request.params).toMatchObject({ runId: 'finished-review' });
            const run = ExecutionRunGetResponseSchema.parse({ run: {
                runId: 'finished-review', callId: 'review-call', sidechainId: 'review-sidechain',
                intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
                ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
            } });
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, run, request.callId) };
        }
        if (payload.method === `${guestStartSessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ACTION}`) {
            if (!guestStartCipher) throw new Error('Missing guest Session cipher');
            const content = { mode: 'e2ee' as const, cipher: guestStartCipher };
            const request = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
            sessionRunActions.push(request.params);
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, { ok: true, result: { runId: 'next-run' } }, request.callId) };
        }
        if (payload.method.startsWith('retained-session:execution.run.')) {
            await attachedReadBoundary.beforeReply?.();
            if (attachedReadBoundary.result) {
                const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
                return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, attachedReadBoundary.result, request.callId) };
            }
            return { ok: false, errorCode: attachedReadBoundary.code, error: 'Session Run read refused' };
        }
        const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
        // A start also reads which plugins this Machine has.
        if (payload.method === `machine:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
            return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { protocolVersion: 1,
                projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, actionsById: {} }) }, request.callId) };
        }
        expect(payload.method).toBe('machine:capabilities.describe');
        expect(request.params).toEqual({});
        return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, {
            protocolVersion: 1, capabilities: [{ id: 'tool.executionRuns', kind: 'tool', protocol: {
                version: 2, available: true, features: { detachedScope: true, startAndWait: true, runScopedAgentBindings: true, exactInputResults: true },
            } }], checklists: {},
        }, request.callId) };
    });
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { socketRpcCodec } = await import('@happier-dev/sync-client');
const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { createUiExecutionRunActionDeps } = await import('./executionRunActionDeps');
const { sessionExecutionRunGet, sessionExecutionRunList, sessionExecutionRunWait } = await import('../sessionExecutionRuns');

beforeEach(async () => { await homes.reset(); machineMethods.length = 0; sessionRunActions.length = 0;
    attachedReadBoundary.code = 'target_unavailable'; attachedReadBoundary.result = undefined; attachedReadBoundary.beforeReply = undefined; });
afterEach(() => { guestStartCipher = undefined; return standardCleanup(); });

it.each([true, false])('admits attached Voice once through the signed Account front door: approval=%s', async canApproveRequests => {
    await loadSyncSingletonForTests();
    const serverId = await homes.addHome({ name: 'Voice admission', serverUrl: 'https://voice-admission.test',
        serverIdentityId: 'srv_voice_admission', accountId: 'requester', currentAccount: true });
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain',
        v: { voice: { ...settingsDefaults.voice, canApproveRequests } } } } });
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'voice-session', active: true,
        metadata: { machineId: 'machine', path: '/repo', host: 'voice.test', homeDir: '/home/test' } });
    homes.answer(serverId, '/v2/sessions/voice-session', { body: { session } });
    const invocation = { caller: { kind: 'host' as const }, surface: 'voice' as const,
        authority: canApproveRequests ? 'present_user' as const : 'account_automation' as const };
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', actionId: 'execution.run.start', tokenEpoch: 0,
        execute(input, context) {
            expect(input).toMatchObject({ sessionId: 'voice-session', intent: 'voice_agent' });
            expect(context.invocation).toMatchObject(invocation);
            return { runId: 'voice-run', callId: 'voice-call', sidechainId: 'voice-sidechain', actionInvocation: invocation };
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { DaemonVoiceAgentClient } = await import('@/voice/agent/daemonVoiceAgentClient');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const started = await new DaemonVoiceAgentClient({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'requester' }).start({
        sessionId: 'voice-session', agentId: 'codex', permissionIntent: 'read-only', idleTtlSeconds: 300, initialContext: 'Hello',
    });
    expect(started).toMatchObject({ voiceAgentId: 'voice-run', actionInvocation: invocation });
    expect(machineMethods).not.toContain('voice-session:execution.run.ensureOrStart');
});

it.each(['attached', 'detached'] as const)('cancels the exact %s Side Question response through the signed Account front door', async scope => {
    await loadSyncSingletonForTests();
    const serverId = await homes.addHome({ name: 'Side Question Cancel', serverUrl: 'https://side-question-cancel.test',
        serverIdentityId: 'srv_side_question_cancel', accountId: 'requester', currentAccount: true });
    const sessionId = scope === 'attached' ? 'side-question-session' : null;
    const input = { sessionId, runId: 'question-run', occurrenceId: 'current-occurrence',
        turnId: 'current-turn', sideQuestion: true };
    if (sessionId) {
        const metadata = { machineId: 'machine', path: '/repo', host: 'question.test', homeDir: '/home/test' };
        const session = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session } });
        const { storage } = await import('@/sync/domains/state/storage');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, metadata, active: true })]);
    }
    const response = { ok: true, status: 'requested', runId: input.runId, occurrenceId: input.occurrenceId, turnId: input.turnId };
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', ...(sessionId ? { sessionId } : {}), actionId: 'execution.run.cancel_turn', tokenEpoch: 0,
        execute(request, context) {
            expect(request).toEqual(input);
            expect(context.authorization.binding).toMatchObject({ accountId: 'requester', actionId: 'execution.run.cancel_turn' });
            return response;
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const result = await createFrontDoorActionExecute(createDefaultActionExecutor())('execution.run.cancel_turn', input,
        { serverId, surface: 'ui', actionCaller: { kind: 'host' }, executionRunTargetMachineId: 'machine' });
    expect(result).toMatchObject({ ok: true, result: response });
    expect(machineMethods).not.toContain(`${sessionId ?? 'machine'}:${SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1}`);
});

it.each(['accepted', 'refused'] as const)('presents %s Side Question promotion through the signed Account front door', async outcome => {
    await loadSyncSingletonForTests();
    const serverId = await homes.addHome({ name: 'Side Question promotion', serverUrl: 'https://side-question-promotion.test',
        serverIdentityId: 'srv_side_question_promotion', accountId: 'requester', currentAccount: true });
    const sessionId = 'side-question-session';
    const runId = 'answered-run';
    const { SIDE_QUESTION_PROMOTE_ACTION_ID } = await import('@happier-dev/protocol/actions/actionIds');
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const metadata = { machineId: 'machine', path: '/repo', host: 'question.test', homeDir: '/home/test' };
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session } });
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', sessionId, actionId: 'execution.run.action', tokenEpoch: 0,
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
        execute(input, context) {
            expect(input).toMatchObject({ sessionId, runId, actionId: SIDE_QUESTION_PROMOTE_ACTION_ID });
            expect(context.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
            return outcome === 'accepted'
                ? { ok: true, result: { runId, promoted: true } }
                : { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { storage } = await import('@/sync/domains/state/storage');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, metadata, active: true })]);
    const { promoteSessionSideQuestion } = await import('@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions');
    const { openSessionSideQuestion, readSessionSideQuestionState } = await import('@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState');
    const target = { scope: { serverId, accountId: 'requester' }, sessionId };
    openSessionSideQuestion(target, { runId, sidechainId: 'private-answer', question: 'Why?' });
    const openDetails = vi.fn();
    const result = await promoteSessionSideQuestion(target, runId, {
        execute: createFrontDoorActionExecute(createDefaultActionExecutor()),
    }, openDetails, () => true);
    if (outcome === 'accepted') {
        expect(result).toMatchObject({ ok: true, result: { ok: true, result: { runId, promoted: true } } });
        expect(openDetails).toHaveBeenCalledWith(runId);
        expect(readSessionSideQuestionState(target).presentation).toBe('dismissed');
    } else {
        expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_not_found', error: 'Not found' });
        expect(openDetails).not.toHaveBeenCalled();
        expect(readSessionSideQuestionState(target)).toMatchObject({ presentation: 'open', run: { runId } });
        const { resolveActionExecutionErrorMessage } = await import('./resolveActionExecutionFailureMessage');
        expect(resolveActionExecutionErrorMessage(result, 'Generic promotion failure')).toBe('Not found');
    }
});

it.each([
    { kind: 'session' as const, sessionId: 'guest-session', draftCorrelationId: 'my-conversation' },
    { kind: 'discussion' as const, serverId: 'srv_conversation_admission', discussionId: 'discussion', messageIds: ['message'], draftCorrelationId: 'my-conversation' },
])('carries the mounted $kind conversation draft through the signed Account front door', async launchOrigin => {
    const serverId = await homes.addHome({ name: 'Conversation admission', serverUrl: 'https://conversation-admission.test',
        serverIdentityId: 'srv_conversation_admission', accountId: 'requester', currentAccount: true });
    const sessionId = 'guest-session';
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', actionId: 'execution.run.start', tokenEpoch: 0,
        execute(input) {
            expect(input).toMatchObject({ sessionId, launchOrigin });
            return { runId: 'conversation', callId: 'conversation-call', sidechainId: 'conversation-sidechain' };
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const account = await captureLazyActionAccountContext(serverId);
    if (!account) throw new Error('Missing requester Account');
    const deps = createUiExecutionRunActionDeps(account.accountLifetime.scope, account);
    await expect(deps.executionRunStart(sessionId, {
        intent: 'side_question', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'A question for my Session.', launchOrigin, permissionMode: 'read_only',
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, exactMachineId: 'machine' }))
        .resolves.toMatchObject({ runId: 'conversation' });
});

it.each(['accept', 'decline'] as const)('uses the child Run review for a Side Question: %s', async decision => {
    await loadSyncSingletonForTests();
    const homeId = 'srv_side_question_review';
    const serverId = await homes.addHome({ name: 'Side Question Review', serverUrl: 'https://side-question-review.test',
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true });
    const sessionId = 'side-question-session';
    const machineId = 'machine';
    const actionId = 'execution.run.start';
    const metadata = { machineId, path: '/repo', host: 'question.test', homeDir: '/home/test', flavor: 'codex' };
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session } });

    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const launch = vi.fn(async () => ({ runId: 'mine', callId: 'call', sidechainId: 'side' }));
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
    const receiver = createActionExecutor({ readActionsSettings: () => settings, executionRunStart: launch });
    const requests: string[] = [];
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId, sessionId, actionId, tokenEpoch: 0,
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
        async execute(input, { invocation, envelope }) {
            requests.push(envelope.requestId!);
            expect(input).toMatchObject({ sessionId, intent: 'side_question', instructions: 'Why?' });
            const answer = await receiver.execute(actionId, input, {
                runtimeAccountId: 'requester', serverId: homeId, serverIdentityId: homeId,
                surface: invocation.surface, authority: invocation.authority, actionCaller: invocation.caller,
                actionRequestId: envelope.requestId, externalActionTarget: envelope.target,
                ...(invocation.presentUserConfirmation ? { presentUserConfirmation: invocation.presentUserConfirmation } : {}),
            });
            return answer.ok ? answer.result : answer;
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { storage } = await import('@/sync/domains/state/storage');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, metadata, active: true })]);
    const present = vi.fn(async () => decision === 'accept');
    const executor = createDefaultActionExecutor({ presentUserActionConfirmation: present });
    const answer = await createFrontDoorActionExecute(executor)('subagents.side_question.start',
        { sessionId, question: 'Why?' },
        { serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(present).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId,
        preview: expect.objectContaining({ actionId, actionArgs: expect.objectContaining({ intent: 'side_question' }) }) }));
    if (decision === 'accept') {
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, result: { runId: 'mine', callId: 'call', sidechainId: 'side' } });
        expect(launch).toHaveBeenCalledTimes(1);
        expect(new Set(requests).size).toBe(2);
    } else {
        expect(answer).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(launch).not.toHaveBeenCalled();
        expect(requests).toHaveLength(1);
    }
});

it("asks about another person's stopped Session on the reader's own computer, with their ready Agent", async () => {
    await loadSyncSingletonForTests();
    const serverId = await homes.addHome({ name: 'Shared question', serverUrl: 'https://shared-question.test',
        serverIdentityId: 'srv_shared_question', accountId: 'requester', currentAccount: true });
    const { ownerMetadata: _private, ...shared } = createPlainSessionCurrentProjectionRecordFixture({ id: 'their-session', active: false,
        responsibleAccountId: 'owner',
        responsibleAccount: { kind: 'account', accountId: 'owner', name: 'Owner', firstName: 'Owner', lastName: null, username: null, avatarUrl: null },
        metadata: { machineId: 'their-computer', path: '/repo', host: 'their.test', homeDir: '/home/their' } });
    homes.answer(serverId, '/v2/sessions/their-session', { body: { session: { ...shared,
        share: { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'share' }],
            capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'view' }) } } } });
    const runner = { v: 1 as const, permissionMode: 'read_only' as const,
        modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'small' } };
    const starts: unknown[] = [];
    const reads: unknown[] = [];
    const listing = await answerExternalActionAccountForHome(homes, serverId, { machineId: 'my-computer', actionId: 'agents.models.list', tokenEpoch: 0,
        execute(input) { reads.push(input);
            return { items: [], source: 'dynamic', llmTaskRunner: { ok: true, source: 'auto', runner, title: 'Small' } }; } });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'my-computer', actionId: 'execution.run.start', tokenEpoch: 0,
        execute(input, context) {
            expect(context.authorization.binding).toMatchObject({ accountId: 'requester', machineId: 'my-computer' });
            starts.push(input);
            return { runId: 'mine', callId: 'call', sidechainId: 'side' };
        } });
    const { storage } = await import('@/sync/domains/state/storage');
    const online = { active: true, activeAt: Date.now(), activity: { value: { active: true, activeAt: Date.now() }, answered: true } };
    const mine = createMachineFixture({ ...online, id: 'my-computer' });
    const theirs = createMachineFixture({ ...online, id: 'their-computer', createdAt: mine.createdAt + 1, isShared: true, access: {
        custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } });
    storage.setState({ machines: { [mine.id]: mine, [theirs.id]: theirs }, machineListByServerId: { [serverId]: [theirs, mine] } });
    homes.answer(serverId, 'GET /v1/machines', { body: [listing.machine] });

    const result = await createFrontDoorActionExecute()('subagents.side_question.start',
        { sessionId: 'their-session', question: 'What changed?' }, { serverId, surface: 'ui', actionCaller: { kind: 'host' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runId: 'mine', machineId: 'my-computer' } });
    // The Session's owner chose nothing here: the reader's computer picks among its own ready Agents.
    expect(reads).toEqual([expect.objectContaining({ purpose: 'llm_task_runner', task: 'side_question', choice: { v: 1, mode: 'auto' } })]);
    expect(starts).toEqual([expect.objectContaining({ sessionId: null, intent: 'side_question', instructions: 'What changed?',
        modelSelection: runner.modelSelection,
        replay: expect.objectContaining({ kind: 'side_question.v1', sessionId: 'their-session' }) })]);
    expect(machineMethods.filter(method => method.startsWith('their-computer:') || method.startsWith('their-session:'))).toEqual([]);
    expect(homes.requests.filter(request => request.method !== 'GET' && /^\/v[12]\/sessions\/their-session(?:[/?]|$)/.test(request.path)))
        .toEqual([]);

    homes.answer(serverId, 'POST /v1/actions/agents.models.list', { select: input => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
        const refusal = projectExternalActionHttpError('requester_account_context_unavailable', request.envelope.requestId);
        return { status: refusal.statusCode, body: refusal.payload };
    } });
    await expect(createFrontDoorActionExecute()('subagents.side_question.start',
        { sessionId: 'their-session', question: 'What changed?' }, { serverId, surface: 'ui', actionCaller: { kind: 'host' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'requester_account_context_unavailable' });
    expect(starts).toHaveLength(1);

    // Another person's computer never holds the reader's keys: it can answer about a plain Session only.
    const { chooseSharedSessionQuestionMachine } = await import('./sharedSessionSideQuestion');
    const choose = (encryptionMode: 'plain' | 'e2ee', machines: readonly (typeof mine)[]) => chooseSharedSessionQuestionMachine({
        session: { encryptionMode }, scope: { serverId, accountId: 'requester' }, machines, recentMachinePaths: [] });
    expect([choose('plain', [theirs]), choose('e2ee', [theirs]), choose('e2ee', [theirs, mine])]).toEqual(['their-computer', null, 'my-computer']);

    storage.setState({ machines: {}, machineListByServerId: { [serverId]: [] } });
    await expect(createFrontDoorActionExecute()('subagents.side_question.start', { sessionId: 'their-session', question: 'What changed?' },
        { serverId, surface: 'ui', actionCaller: { kind: 'host' } })).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_target_not_selected' });
    expect(starts).toHaveLength(1);
});

it('settles a retained roster HTTP 409 without retrying until a real refresh trigger', async () => {
    await loadSyncSingletonForTests();
    const serverUrl = 'https://runlist-refusal.test';
    const homeId = 'srv_runlist_refusal';
    const serverId = await homes.addHome({ name: 'Run list refusal', serverUrl,
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true });
    const sessionId = 'retained-session';
    const session = createPlainV2SessionRecordFixture({ id: sessionId, active: false,
        metadata: { machineId: 'machine', path: '/repo', host: 'retained.test', homeDir: '/home/test' } });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session } });
    const actionId = 'execution.run.list';
    const actionPath = `/v1/actions/${actionId}`;
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: homeId,
        accountId: 'requester', machineId: 'machine', actionId, tokenEpoch: 0,
        execute: () => { throw new Error('A pre-dispatch HTTP refusal must not execute the list'); } });
    for (const path of ['/v1/machines', '/v1/machines/read-batch', '/v1/machines/machine',
        `${actionPath}/execution-authorization`]) {
        homes.answer(serverId, path, { select: async input => {
            const response = await boundary.handle(new URL(path, serverUrl), input === undefined ? undefined
                : { method: 'POST', body: JSON.stringify(input) });
            if (!response) throw new Error('Unexpected Run list fixture path');
            return { status: response.status, body: await response.json() };
        } });
    }
    homes.answer(serverId, actionPath, { select: input => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
        const refusal = projectExternalActionHttpError('target_unavailable', request.envelope.requestId);
        return { status: refusal.statusCode, body: refusal.payload };
    } });
    const { useSessionRunningExecutionRuns } = await import('@/hooks/session/useSessionRunningExecutionRuns');
    const { readRunningExecutionRunRosterSnapshot, refreshRunningExecutionRunRoster } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const address = { serverId, sessionId };
    // A Machine that is away has no Run to show; that is an answer, not a failed read (bb231654859).
    const settled = { loading: false, failed: false, hasRuns: false };
    const hook = await renderHook(() => useSessionRunningExecutionRuns({ ...address, enabled: true }));
    try {
        await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address)).toMatchObject(settled));
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
        expect(homes.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(1);
        expect(hook.getCurrent()).toEqual([]);
        const encryptionReads = () => ({
            mode: homes.requestsFor('/v1/account/encryption').length,
            currentness: homes.requestsFor('/v1/account/encryption/currentness').length,
        });
        const baselineEncryptionReads = encryptionReads();
        vi.useFakeTimers();
        await hook.rerender();
        for (let index = 0; index < 1_000; index++) {
            publishHomeAccountChange(serverId, [`unrelated-${index}`], { changeKinds: ['session'] });
        }
        await flushHookEffects({ advanceTimersMs: 60_000, cycles: 1 });
        expect(homes.requestsFor(actionPath)).toHaveLength(1);
        expect(homes.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(1);
        expect(encryptionReads()).toEqual(baselineEncryptionReads);
        vi.useRealTimers();
        refreshRunningExecutionRunRoster(address);
        await vi.waitFor(() => expect(homes.requestsFor(actionPath)).toHaveLength(2));
        await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address)).toMatchObject(settled));
        expect(homes.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(2);
        console.info('RUNLIST-409 request counts', { baseline: baselineEncryptionReads, afterExplicitRefresh: encryptionReads() });
    } finally {
        vi.useRealTimers();
        await hook.unmount();
    }
});

it.each([
    { operation: 'get', scenario: 'recovered' }, { operation: 'list', scenario: 'recovered' },
    { operation: 'wait', scenario: 'recovered' }, { operation: 'get', scenario: 'voice' }, { operation: 'get', scenario: 'live' },
    { operation: 'get', scenario: 'denied' }, { operation: 'get', scenario: 'unknown' },
    { operation: 'get', scenario: 'retired' }, { operation: 'get', scenario: 'source-denied' },
] as const)('reads a retained Session Run through exact Account custody after Session RPC disappears: $operation/$scenario', async ({ operation, scenario }) => {
    const homeId = 'srv_retained_run_reader';
    const serverUrl = 'https://retained-run-reader.test';
    const serverId = await homes.addHome({ name: 'Retained Run reader', serverUrl,
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true });
    const sessionId = 'retained-session';
    const run = ExecutionRunGetResponseSchema.parse({ run: {
        runId: 'retained-run', callId: 'retained-call', sidechainId: 'retained-sidechain',
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
        ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    } });
    const session = createPlainV2SessionRecordFixture({ id: sessionId, active: false,
        metadata: { machineId: 'machine', path: '/repo', host: 'retained.test', homeDir: '/home/test' } });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { select: () => scenario === 'source-denied'
        ? { status: 403, body: { error: 'forbidden' } } : { body: { session } } });
    if (scenario === 'denied') attachedReadBoundary.code = 'run_access_denied';
    if (scenario === 'unknown') attachedReadBoundary.code = 'unknown_read_failure';
    if (scenario === 'retired') attachedReadBoundary.beforeReply = async () => { await homes.switchAccount(serverId, 'replacement'); };
    const actionId = `execution.run.${operation}` as const;
    const body = operation === 'get' ? run : operation === 'list' ? { runs: [run.run] }
        : { ok: true, status: 'succeeded', result: run };
    if (scenario === 'live') attachedReadBoundary.result = body;
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: homeId,
        accountId: 'requester', machineId: 'machine', actionId, tokenEpoch: 0,
        execute(input, context) {
            expect(input).toMatchObject({ sessionId });
            expect(context.target).toEqual({ kind: 'machine', machineId: 'machine' });
            expect(context.invocation).toMatchObject({ surface: scenario === 'voice' ? 'voice' : 'ui',
                authority: scenario === 'voice' ? 'account_automation' : 'present_user', caller: { kind: 'host' } });
            return body;
        } });
    for (const path of ['/v1/machines', '/v1/machines/read-batch', '/v1/machines/machine',
        `/v1/actions/${actionId}`, `/v1/actions/${actionId}/execution-authorization`]) {
        homes.answer(serverId, path, { select: async input => {
            const response = await boundary.handle(new URL(path, serverUrl), input === undefined ? undefined
                : { method: 'POST', body: JSON.stringify(input) });
            if (!response) throw new Error('Unexpected retained Run HTTP fixture path');
            return { body: await response.json() };
        } });
    }
    const options = { serverId };
    const result = scenario === 'voice'
        ? await createFrontDoorActionExecute(createDefaultActionExecutor())(actionId, { sessionId, runId: run.run.runId },
            { surface: 'voice', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId })
        : operation === 'get'
        ? await sessionExecutionRunGet(sessionId, { runId: run.run.runId, includeStructured: false }, options)
        : operation === 'list' ? await sessionExecutionRunList(sessionId, {}, options)
            : await sessionExecutionRunWait(sessionId, { runId: run.run.runId }, options);
    const recovered = scenario === 'recovered' || scenario === 'voice';
    if (recovered || scenario === 'live') expect(result).toEqual(scenario === 'voice' ? { ok: true, result: body } : body);
    else if (scenario === 'source-denied') expect(result).toMatchObject({ ok: false });
    else expect(result).toMatchObject({ ok: false, errorCode: scenario === 'retired' ? 'action_account_scope_changed' : attachedReadBoundary.code });
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(recovered ? 1 : 0);
    expect(machineMethods.filter(method => method === `${sessionId}:${actionId}`)).toHaveLength(scenario === 'source-denied' ? 0 : 1);
});

it.each(['accepted', 'refused', 'foreign-root', 'uncertain'] as const)('FIX81 carries direct detached start through original requester Action admission: %s', async scenario => {
    const homeId = 'srv_detached_requester';
    const serverId = await homes.addHome({ name: 'Detached requester', serverUrl: 'https://detached-requester.test',
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true });
    const machineId = 'machine';
    const onTransportIssued = vi.fn();
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(12));
    const machine = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'requester' }),
        installationId: 'installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), revokedAt: null, replacedByMachineId: null,
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null,
        access: { custodian: { accountId: 'requester', displayName: 'Requester' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
    homes.answer(serverId, '/v1/actions/execution.run.start', { select: body => {
        if (scenario === 'uncertain') return { status: 502 };
        const envelope = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
        const request = envelope.success ? envelope.data.envelope : body;
        if (!request || typeof request !== 'object' || !('input' in request) || !('requestId' in request)) throw new Error('Missing original Action envelope');
        expect(getActionSpec('execution.run.start').inputSchema.parse(request.input)).toMatchObject({ sessionId: null, cwd: '/repo' });
        expect(request).toMatchObject({ target: { kind: 'machine', machineId } });
        if (!envelope.success) throw new Error('The direct start must use the admitted requester carrier');
        expect(openExternalActionRequesterAccountContextV1({ authorization: envelope.data.executionAuthorization,
            purpose: { kind: 'external_action' }, machineId, installationId: 'installation', serverIdentityId: homeId,
            installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true })).toMatchObject({
                invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
            });
        return { body: { v: 1, actionId: 'execution.run.start', requestId: request.requestId,
            execution: scenario === 'accepted' ? { ok: true, result: { runId: 'detached-run', callId: 'call', sidechainId: 'sidechain',
                preparedInstructionsFor: { serverId, sessionId: 'session', displayHint: 'background' } } }
                : { ok: false, errorCode: 'project_requester_credentials_unavailable', error: 'Retired requester',
                    details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } } } };
    } });
    homes.answer(serverId, '/v1/actions/execution.run.start/execution-authorization', { select: body => {
        const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', installationRecipient: installationRecipientAnswerFixture(installation, 'installation'), binding: {
            accountId: scenario === 'foreign-root' ? 'another-account' : 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain', serverIdentityId: homeId, machineId, installationId: 'installation',
            actionId: 'execution.run.start', requestId: mint.envelope.requestId, target: mint.envelope.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
        } }) };
    } });
    const result = await createFrontDoorActionExecute(createDefaultActionExecutor())('execution.run.start', {
        sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'kilo' },
        cwd: '/repo', instructions: 'Inspect the Project.', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
        connectedServices: { v: 2, bindingsByServiceId: {} },
    }, { surface: 'ui', serverId, expectedAccountId: 'requester', executionRunTargetMachineId: machineId, onTransportIssued });
    expect(homes.requestsFor('/v1/actions/execution.run.start'), JSON.stringify(result)).toHaveLength(scenario === 'foreign-root' ? 0 : 1);
    if (scenario === 'accepted') expect(result).toEqual({ ok: true, result: { runId: 'detached-run', callId: 'call',
        sidechainId: 'sidechain', preparedInstructionsFor: { serverId, sessionId: 'session' } } });
    else if (scenario === 'foreign-root') expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable',
        details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    else if (scenario === 'uncertain') expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
        details: { executionRunStart: { runCreation: 'outcomeUnknown' } } });
    else expect(result).toMatchObject({ ok: false, errorCode: 'project_requester_credentials_unavailable',
        details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    // The start itself goes only through the Home, never to the Machine directly.
    expect(machineMethods).toContain('machine:capabilities.describe');
    expect(machineMethods.filter(method => method.includes('execution.run'))).toEqual([]);
    expect(onTransportIssued).toHaveBeenCalledTimes(scenario === 'foreign-root' ? 0 : 1);
});

it.each((['send', 'ensure'] as const).flatMap(operation =>
    (['accepted', 'active', 'foreign-root', 'refused', 'uncertain'] as const).map(scenario => ({ operation, scenario }))))
('resumes a detached Run through admitted requester custody: $operation/$scenario', async ({ operation, scenario }) => {
    const homeId = 'srv_detached_resume';
    const serverUrl = 'https://detached-resume.test';
    const serverId = await homes.addHome({ name: 'Detached resume', serverUrl,
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true });
    const actionId = `execution.run.${operation}` as const;
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: homeId,
        accountId: 'requester', machineId: 'machine', actionId, tokenEpoch: 0,
        failure: () => scenario === 'refused' ? {
            errorCode: 'project_requester_credentials_unavailable', error: 'Requester custody unavailable',
        } : null,
        execute(input, context) {
            expect(getActionSpec(actionId).inputSchema.parse(input)).toMatchObject({ sessionId: null, runId: 'retained-native-run' });
            if (scenario === 'active') expect(input).not.toHaveProperty('resume');
            else expect(input).toMatchObject({ resume: true });
            if (operation === 'send') expect(input).toMatchObject({ message: 'Continue the native Run.',
                localInputId: 'next-turn', delivery: 'prompt' });
            expect(context.target).toEqual({ kind: 'machine', machineId: 'machine' });
            expect(context.invocation).toMatchObject({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' });
            return { ok: true };
        } });
    for (const path of ['/v1/machines', '/v1/machines/read-batch', '/v1/machines/machine',
        `/v1/actions/${actionId}`, `/v1/actions/${actionId}/execution-authorization`]) {
        homes.answer(serverId, path, { select: async input => {
            if (scenario === 'uncertain' && path === `/v1/actions/${actionId}`) return { status: 502 };
            const response = await boundary.handle(new URL(path, serverUrl), input === undefined ? undefined
                : { method: 'POST', body: JSON.stringify(input) });
            if (!response) throw new Error('Unexpected detached resume HTTP path');
            const body = await response.json();
            if (scenario === 'foreign-root' && path.endsWith('/execution-authorization')) {
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(body);
                return { body: { ...authorization, binding: { ...authorization.binding, accountId: 'another-account' } } };
            }
            return { body };
        } });
    }
    const result = await createFrontDoorActionExecute(createDefaultActionExecutor())(actionId, {
        sessionId: null, runId: 'retained-native-run', resume: scenario !== 'active',
        ...(operation === 'send' ? { message: 'Continue the native Run.', localInputId: 'next-turn', delivery: 'prompt' } : {}),
    }, { surface: 'ui', serverId, expectedAccountId: 'requester', executionRunTargetMachineId: 'machine' });
    if (scenario === 'accepted' || scenario === 'active') expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true } });
    else expect(result).toMatchObject({ ok: false, errorCode: scenario === 'foreign-root' ? 'admission_unavailable'
        : scenario === 'uncertain' ? 'outcome_unknown' : 'project_requester_credentials_unavailable' });
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(scenario === 'foreign-root' ? 0 : 1);
    expect(machineMethods).toEqual(['machine:capabilities.describe']);
});

it.each(['named Provider', 'Session selection', 'Crew row', 'Crew launcher delegate', 'Crew launcher background', 'Session-only Crew row', 'Missing Crew row'] as const)('starts an attached Run as a Full encrypted guest using %s', async selection => {
    await loadSyncSingletonForTests();
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: createAccountTokenForTests('requester', { currentAccount: true }),
        secret: encodeBase64(secret).replace(/=+$/, '') };
    const serverId = await homes.addHome({
        name: 'Guest Run start', serverUrl: 'https://guest-run-start.test',
        serverIdentityId: 'srv_guest_run_start', accountId: 'requester', currentAccount: true,
        accountEncryptionMode: 'e2ee', credentials,
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: { ...await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret, homeId: 'srv_guest_run_start', accountId: 'requester',
        }), pqEnrollmentAvailable: true },
    });
    const { Encryption } = await import('@/sync/encryption/encryption');
    const encryption = await Encryption.create(secret);
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
        ProviderConnectionsCatalogV1Schema, sealProviderConnectionsContentV1 } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
    const sealing = { material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: nacl.randomBytes };
    const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [] } });
    const providerId = 'pc_guest';
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [{ v: 1, id: providerId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
            role: 'named', displayName: 'Guest Provider', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        machineGrants: [{ v: 1, connectionId: providerId, machineId: 'machine', connectionSecurityFingerprint: 'fixture',
            endpointSetFingerprint: 'fixture', confirmedAt: 1 }],
    });
    homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
        content: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog, ...sealing }) } });
    const sessionId = guestStartSessionId;
    const dataKey = new Uint8Array(32).fill(23);
    await encryption.initializeSessions(new Map([[sessionId, dataKey]]));
    guestStartCipher = encryption.getSessionEncryption(sessionId)!;
    const background = selection === 'Crew launcher background';
    const crewLauncher = selection === 'Crew launcher delegate' || background;
    const crewStart = crewLauncher || selection === 'Crew row' || selection === 'Session-only Crew row' || selection === 'Missing Crew row';
    const targetKey = crewLauncher ? 'agent:happier.agent.opencode/opencode' : 'agent:happier.agent.codex/codex';
    const crewModel = crewLauncher ? 'guestbed/fixture' : 'crew-model';
    const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
    const context = { surface: 'ui' as const, serverId, expectedAccountId: 'requester', actionCaller: { kind: 'host' as const } };
    const documentText = 'Check the release notes using your Account’s instructions.';
    let roleId = background ? 'scout' : 'builder';
    if (crewLauncher) {
        const { BUILT_IN_ROLES_V1 } = await import('@happier-dev/protocol/prompts/roles/builtInRolesV1');
        const { RoleActionOutputSchemasV1 } = await import('@happier-dev/protocol/prompts/roles/roleActionsV1');
        const document = await execute('prompt_doc.create', { title: 'Release notes', markdown: documentText }, context);
        if (!document.ok || !document.result || typeof document.result !== 'object'
            || !('artifactId' in document.result) || typeof document.result.artifactId !== 'string') {
            throw new Error(`Fixture prompt document could not be created: ${JSON.stringify(document)}`);
        }
        const baseline = background ? BUILT_IN_ROLES_V1.scout : BUILT_IN_ROLES_V1.builder;
        const role = await execute('roles.create', {
            role: { ...baseline, name: 'Release notes reader', instructions: [
                ...baseline.instructions,
                { kind: 'reference', scope: 'user_prompt', id: 'release-notes', enabled: true, required: true,
                    ref: { kind: 'doc', artifactId: document.result.artifactId } },
            ] },
        }, context);
        if (!role.ok) throw new Error(`Fixture Role could not be created: ${JSON.stringify(role)}`);
        roleId = RoleActionOutputSchemasV1['roles.create'].parse(role.result).roleId;
    }
    const { snapshotSessionRolesAtSpawnV1 } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
    const { SessionSetupBodyV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSetupBodyV1');
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    const { computeSessionKeyDigestV1, createSessionOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 }
        = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    homes.answer(serverId, `GET ${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`, { body: { status: 'absent' } });
    const metadata = { machineId: 'machine', path: '/repo', host: 'guest-run.test', homeDir: '/home/test', flavor: 'claude',
        ...(crewStart ? { work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
            source: { kind: 'account' },
            rows: [{
                rowId: 'builder', roleId, as: selection === 'Session-only Crew row' ? 'session' : 'subagent',
                label: 'Guest release builder', job: 'Read the release diff', instructions: 'Verify the changelog.',
                setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({
                    preferredAgentTargetKey: targetKey,
                    preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: crewModel } },
                    defaultPermissionModeByTargetKey: { [targetKey]: 'safe-yolo' },
                }) },
            }],
        } }) } } : {}) };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected owner metadata for the guest Session');
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session: {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata }),
        encryptionMode: 'e2ee',
        metadata: await guestStartCipher.encryptRaw({ v: 1 }),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
            contentRoot: sealing.material.contentRoot, dataKey, randomBytes: nacl.randomBytes })),
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            material: { type: 'legacy', secret },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            randomBytes: nacl.randomBytes,
            ownerMetadata: { ...owner.ownerMetadata, sessionId, sessionKeyDigest: computeSessionKeyDigestV1(sessionId, dataKey) },
        }),
    } } });
    const execution: { received?: { input: unknown; binding: unknown; invocation: unknown; providerIds?: string[] } } = {};
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', sessionId, actionId: 'execution.run.start', tokenEpoch: 0,
        custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
        sharedMachineRole: 'use', accessClass: 'full', sessionStart: 'scoped',
        execute(input, context) {
            execution.received = { input, binding: context.authorization.binding, invocation: context.invocation,
                providerIds: context.runSignIns?.providers?.map(({ connectionId }) => connectionId) };
            return { runId: 'guest-attached-run', callId: 'guest-call', sidechainId: 'guest-chain', status: 'running', startedAtMs: 1 };
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { storage } = await import('@/sync/domains/state/storage');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const previousStorage = storage.getState();
    onTestFinished(() => storage.setState(previousStorage, true));
    storage.getState().applyMachines([createMachineFixture({
        id: 'machine', access: boundary.machine.access, accessClass: 'full',
    })], true, { sourceServerId: serverId });
    storage.getState().applySessions([createSessionFixture({
        id: sessionId, serverId, metadata, active: true, encryptionMode: 'e2ee',
    })]);

    const result = crewLauncher ? await execute('subagents.delegate.start', {
        sessionId, crewRowId: 'builder', instructions: 'Read the last change.',
        ...(background ? { intent: 'task' } : {}),
    }, context) : await execute('execution.run.start', {
        sessionId, intent: 'delegate', instructions: 'Read the last change.',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        ...(crewStart ? { crewRowId: selection === 'Missing Crew row' ? 'unknown' : 'builder' } : {
            permissionMode: 'read_only', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            ...(selection === 'named Provider'
                ? { modelSelection: { agentTargetKey: targetKey, providerConnectionId: providerId, modelId: 'fixture-model' } }
                : {}),
        }),
    }, context);

    const observedPaths = [`/v2/sessions/${sessionId}`, '/v1/machines/machine', '/v1/account/encryption/currentness',
        '/v2/account/settings', PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, '/v1/actions/execution.run.start/execution-authorization',
        '/v1/actions/execution.run.start'].filter(path => homes.requestsFor(path).length);
    const diagnostic = JSON.stringify({ result, machineMethods, observedPaths, requests: homes.requests.map(request => request.path) });
    if (selection === 'Session-only Crew row' || selection === 'Missing Crew row') {
        expect(result, diagnostic).toMatchObject({ ok: false, effectAttempted: false,
            errorCode: selection === 'Session-only Crew row' ? 'crew_row_wrong_run_kind' : 'crew_row_unavailable' });
        expect(homes.requestsFor('/v1/actions/execution.run.start/execution-authorization')).toHaveLength(0);
        return;
    }
    expect(result, diagnostic).toMatchObject({ ok: true, result: crewLauncher
        ? { results: [{ ok: true, result: { runId: 'guest-attached-run' } }] }
        : { runId: 'guest-attached-run' } });
    expect(execution.received).toMatchObject({
        input: { sessionId, intent: background ? 'task' : 'delegate' },
        binding: { accountId: 'requester', custodianAccountId: 'machine-owner', fullRequesterStart: true },
        invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
    });
    const sent = execution.received?.input as Record<string, unknown> | undefined;
    if (selection === 'Crew row' || crewLauncher) {
        expect(sent).toMatchObject({
            backendTarget: { kind: 'agent', identity: crewLauncher
                ? { pluginId: 'happier.agent.opencode', localId: 'opencode' }
                : { pluginId: 'happier.agent.codex', localId: 'codex' } },
            modelSelection: { agentTargetKey: targetKey, modelId: crewModel },
            permissionMode: background ? 'read_only' : 'workspace_write',
            display: { title: 'Guest release builder' },
        });
        expect(sent?.instructions).toEqual(expect.stringContaining('Verify the changelog.'));
        expect(sent?.instructions).toEqual(expect.stringContaining(background ? 'Read and search only.' : 'Implement the brief'));
        expect(sent?.instructions).toEqual(expect.stringContaining('Read the last change.'));
        if (crewLauncher) expect(sent?.instructions).toEqual(expect.stringContaining(documentText));
        expect(sent).not.toHaveProperty('roleId');
        expect(sent).not.toHaveProperty('crewRowId');
    } else {
        expect(sent?.modelSelection).toEqual(selection === 'named Provider'
            ? { agentTargetKey: targetKey, providerConnectionId: providerId, modelId: 'fixture-model' }
            : undefined);
    }
    expect(execution.received?.providerIds).toEqual(selection === 'named Provider' ? [providerId] : undefined);
    expect(machineMethods).not.toContain(`${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1}`);
    expect(homes.requestsFor('/v1/actions/execution.run.start/execution-authorization')).toHaveLength(1);
});

it.each(['get', 'list', 'wait'] as const)('reopens a plain Restricted guest Run through the signed %s Action', async operation => {
    const serverId = await homes.addHome({ name: 'Restricted Run', serverUrl: 'https://restricted-run.test',
        serverIdentityId: 'srv_restricted_run', accountId: 'requester', currentAccount: true });
    const actionId = `execution.run.${operation}` as const;
    const refusal = { errorCode: 'execution_run_not_found', error: 'Run not found' };
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', actionId, tokenEpoch: 0, requesterInvocation: 'optional',
        custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
        sharedMachineRole: 'use', accessClass: 'restricted', sessionStart: 'scoped',
        execute(input, context) {
            expect(input).toMatchObject({ sessionId: null, ...(operation === 'list' ? {} : { runId: 'guest-run' }) });
            expect(context.authorization?.binding).toMatchObject({
                accountId: 'requester', custodianAccountId: 'machine-owner', restrictedTarget: true,
            });
            expect(context.authorization?.requesterAccountContext).toBeUndefined();
            return {};
        },
        failure: () => refusal,
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([createMachineFixture({
        id: 'machine', access: boundary.machine.access, accessClass: 'restricted',
    })], true, { sourceServerId: serverId });

    const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
    const input = { sessionId: null, ...(operation === 'list' ? {} : { runId: 'guest-run' }) };
    const result = await execute(actionId, input, {
        surface: 'ui', serverId, expectedAccountId: 'requester', executionRunTargetMachineId: 'machine',
    });
    const sent = homes.requestsFor(`/v1/actions/${actionId}/execution-authorization`).map(request =>
        ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.input).envelope.v);
    expect(result, `Run request envelope version ${sent.join(', ')}`).toMatchObject({ ok: false, ...refusal });
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
});

it.each([
    { person: 'an encrypted Full guest', accountEncryptionMode: 'e2ee', accessClass: 'full', custodian: 'machine-owner' },
    { person: 'a plain Restricted guest', accountEncryptionMode: 'plain', accessClass: 'restricted', custodian: 'machine-owner' },
    { person: "the computer's owner", accountEncryptionMode: 'e2ee', accessClass: 'full', custodian: 'requester' },
] as const)('opens the own Run of $person from a page that loads before the computer list', async ({ accountEncryptionMode, accessClass, custodian }) => {
    await loadSyncSingletonForTests();
    const secret = new Uint8Array(32).fill(23);
    const token = createAccountTokenForTests('requester', { currentAccount: true });
    const credentials = { token, secret: encodeBase64(secret).replace(/=+$/, '') };
    const serverId = await homes.addHome({ name: 'Cold Run page', serverUrl: 'https://cold-run.test',
        serverIdentityId: 'srv_cold_run', accountId: 'requester', currentAccount: true,
        ...(accountEncryptionMode === 'e2ee' ? { accountEncryptionMode, credentials } : {}) });
    if (accountEncryptionMode === 'e2ee') homes.answer(serverId, '/v1/account/encryption/currentness', { body: {
        ...await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: 'srv_cold_run', accountId: 'requester' }),
        pqEnrollmentAvailable: true } });
    const refusal = { errorCode: 'execution_run_not_found', error: 'Run not found' };
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', actionId: 'execution.run.get', tokenEpoch: 0, requesterInvocation: 'optional',
        custodian: { accountId: custodian, displayName: 'Machine owner' },
        sharedMachineRole: custodian === 'requester' ? 'manage' : 'use', accessClass, ...(accessClass === 'restricted' ? { sessionStart: 'scoped' as const } : {}),
        execute(input, context) {
            expect(input).toMatchObject({ sessionId: null, runId: 'guest-run' });
            expect(context.authorization?.binding).toMatchObject({ accountId: 'requester', custodianAccountId: 'machine-owner' });
            return {};
        },
        failure: () => refusal,
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { storage } = await import('@/sync/domains/state/storage');
    const previousStorage = storage.getState();
    onTestFinished(() => storage.setState(previousStorage, true));
    storage.setState({ machines: {}, machineListByServerId: {} });

    const result = await createFrontDoorActionExecute(createDefaultActionExecutor())('execution.run.get',
        { sessionId: null, runId: 'guest-run' },
        { surface: 'ui', serverId, expectedAccountId: 'requester', executionRunTargetMachineId: 'machine' });

    if (custodian === 'requester') {
        expect(machineMethods).toEqual(['machine:execution.run.get']);
        expect(homes.requestsFor('/v1/actions/execution.run.get')).toEqual([]);
        return;
    }
    expect(result).toMatchObject({ ok: false, ...refusal });
    expect(homes.requestsFor('/v1/actions/execution.run.get')).toHaveLength(1);
    expect(machineMethods).toEqual([]);
});

it.each(['review.new_round', 'review.follow_up'] as const)('starts %s with the signed requester Account instead of bare Machine custody', async childActionId => {
    const serverUrl = 'https://detached-review-child.test';
    const serverId = await homes.addHome({ name: 'Detached Review child', serverUrl,
        serverIdentityId: 'srv_review_child', accountId: 'requester', currentAccount: true });
    const next = { runId: 'next-review-run', callId: 'next-call', sidechainId: 'next-sidechain',
        reviewRound: { reviewId: 'retained-review', roundOrdinal: 2 } };
    const rootActionId = childActionId === 'review.new_round' ? childActionId : 'execution.run.action';
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', actionId: rootActionId, tokenEpoch: 0,
        execute(input, context) {
            expect(getActionSpec(rootActionId).inputSchema.parse(input)).toMatchObject(childActionId === 'review.new_round'
                ? { runId: 'retained-review-run', target: { kind: 'detached' } }
                : { sessionId: null, runId: 'retained-review-run', actionId: childActionId });
            expect(context.requesterAccountContext.token).toBeTruthy();
            expect(context.invocation).toMatchObject({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' });
            expect(context.authorization.binding).toMatchObject({ accountId: 'requester',
                machineId: 'machine', actionId: rootActionId });
            return { ok: true, result: next };
        },
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
    const context = { surface: 'ui' as const, serverId, expectedAccountId: 'requester', executionRunTargetMachineId: 'machine' };
    const result = childActionId === 'review.new_round'
        ? await execute('review.new_round', { runId: 'retained-review-run', target: { kind: 'detached' } }, context)
        : await execute('execution.run.action', { sessionId: null, runId: 'retained-review-run',
            actionId: childActionId, input: { instructions: 'Inspect the follow-up.' } }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: childActionId === 'review.new_round' ? next : { ok: true, result: next } });
    expect(homes.requestsFor(`/v1/actions/${rootActionId}`)).toHaveLength(1);
    expect(machineMethods).not.toContain('machine:execution.run.action');
});

it.each(['review.new_round', 'review.follow_up'] as const)('refuses %s of an encrypted guest Review on a Restricted computer without the guest’s receipt', async reviewActionId => {
    await loadSyncSingletonForTests();
    const secret = new Uint8Array(32).fill(19);
    const serverId = await homes.addHome({
        name: 'Restricted Review', serverUrl: 'https://restricted-review.test',
        serverIdentityId: 'srv_restricted_review', accountId: 'requester', currentAccount: true, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests('requester', { currentAccount: true }), secret: encodeBase64(secret).replace(/=+$/, '') },
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...await createSealingLegacyAccountEncryptionCurrentnessFixture({
        secret, homeId: 'srv_restricted_review', accountId: 'requester' }), pqEnrollmentAvailable: true } });
    const { Encryption } = await import('@/sync/encryption/encryption');
    const encryption = await Encryption.create(secret);
    const sessionId = guestStartSessionId;
    const dataKey = new Uint8Array(32).fill(29);
    await encryption.initializeSessions(new Map([[sessionId, dataKey]]));
    guestStartCipher = encryption.getSessionEncryption(sessionId)!;
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const metadata = { machineId: 'machine', path: '/repo', host: 'restricted-review.test', homeDir: '/home/test', flavor: 'codex' };
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session: {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata }), encryptionMode: 'e2ee',
        metadata: await guestStartCipher.encryptRaw(metadata),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
            contentRoot: deriveAccountContentRootV2(secret), dataKey, randomBytes: nacl.randomBytes })),
    } } });
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine', sessionId, actionId: 'execution.run.action', tokenEpoch: 0,
        custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
        sharedMachineRole: 'use', accessClass: 'restricted', sessionStart: 'scoped', execute: () => ({}),
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [boundary.machine] });
    const { storage } = await import('@/sync/domains/state/storage');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const previousStorage = storage.getState();
    onTestFinished(() => storage.setState(previousStorage, true));
    storage.getState().applyMachines([createMachineFixture({ id: 'machine', access: boundary.machine.access, accessClass: 'restricted' })],
        true, { sourceServerId: serverId });
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, metadata, active: true, encryptionMode: 'e2ee' })]);

    const input = reviewActionId === 'review.new_round' ? { fresh: true } : { messageMarkdown: 'Where is it checked?', findingIds: ['finding'] };
    const result = await createFrontDoorActionExecute(createDefaultActionExecutor())('execution.run.action', {
        sessionId, runId: 'finished-review', actionId: reviewActionId, input: { ...input, continuedReviewId: 'review' },
    }, { surface: 'ui', serverId, expectedAccountId: 'requester', actionCaller: { kind: 'host' } });

    expect(result, JSON.stringify(machineMethods)).toMatchObject({ ok: false, errorCode: 'review_record_unavailable' });
    expect(sessionRunActions).toEqual([]);
    expect(homes.requestsFor('/v1/actions/execution.run.action/execution-authorization')).toHaveLength(0);
});

it('refuses non-JSON detached input before issuing an Action and reports no Run created', async () => {
    const serverId = await homes.addHome({ name: 'Invalid detached input', serverUrl: 'https://invalid-detached.test',
        serverIdentityId: 'srv_invalid_detached', accountId: 'requester', currentAccount: true });
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(12));
    const machine = { ...createPlainMachineRowFixture({ id: 'machine', accountId: 'requester' }), installationId: 'installation',
        installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), revokedAt: null, replacedByMachineId: null,
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null,
        access: { custodian: { accountId: 'requester', displayName: 'Requester' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    homes.answer(serverId, '/v1/machines/machine', { body: { machine } });
    const account = await captureLazyActionAccountContext(serverId);
    const onTransportIssued = vi.fn();
    try {
        const result = await createUiExecutionRunActionDeps(account.accountLifetime.scope, account).executionRunStart(null, {
            intent: 'agent', instructions: 'Inspect.', connectedServices: new Map(),
        }, { serverId: account.serverId, runtimeAccountId: account.accountId, exactMachineId: 'machine',
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, onTransportIssued });
        expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
            details: { executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(homes.requestsFor('/v1/actions/execution.run.start')).toEqual([]);
        expect(homes.requestsFor('/v1/actions/execution.run.start/execution-authorization')).toEqual([]);
        expect(onTransportIssued).not.toHaveBeenCalled();
    } finally { account.dispose(); }
});

it.each((['start', 'send', 'ensure'] as const).flatMap(operation =>
    (['mismatched', 'retired'] as const).map(scenario => ({ operation, scenario }))))
('refuses $scenario requester custody before detached $operation dispatch', async ({ operation, scenario }) => {
    const serverId = await homes.addHome({ name: 'Retained requester', serverUrl: 'https://retained-requester.test',
        serverIdentityId: 'srv_retained_requester', accountId: 'requester', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        if (scenario === 'retired') await homes.switchAccount(serverId, 'replacement');
        const deps = createUiExecutionRunActionDeps(account.accountLifetime.scope, account);
        const opts = { serverId: account.serverId, runtimeAccountId: scenario === 'mismatched' ? 'another-account' : account.accountId,
            exactMachineId: 'machine', surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const result = operation === 'start' ? await deps.executionRunStart(null, {
            intent: 'agent', instructions: 'Inspect the Project.',
        }, opts) : operation === 'send' ? await deps.detachedExecutionRunSend!(null, {
            runId: 'retained-native-run', message: 'Continue.', resume: true,
        }, opts) : await deps.executionRunEnsure!(null, { runId: 'retained-native-run', resume: true }, opts);
        expect(result).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
        if (operation === 'start') expect(result).toMatchObject({ details: { executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(homes.requestsFor(`/v1/actions/execution.run.${operation}`)).toHaveLength(0);
        expect(machineMethods).toEqual([]);
    } finally { account.dispose(); }
});

it.each(['send', 'ensure'] as const)('refuses detached %s without an admitted requester', async operation => {
    const deps = createUiExecutionRunActionDeps();
    const opts = { exactMachineId: 'machine', surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const result = operation === 'send' ? await deps.detachedExecutionRunSend!(null, {
        runId: 'retained-native-run', message: 'Continue.', resume: true,
    }, opts) : await deps.executionRunEnsure!(null, { runId: 'retained-native-run', resume: true }, opts);
    expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(machineMethods).toEqual([]);
});
