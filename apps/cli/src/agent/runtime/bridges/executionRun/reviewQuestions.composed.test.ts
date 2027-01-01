import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { ExecutionRunPermissionRespondInputSchema, type ExecutionRunPermissionRespondActionInput } from '@happier-dev/protocol/actions/specs/executionRuns';
import { buildSessionUserActionAnswerMap, buildSessionUserActionAnswerDetails, buildSessionUserActionAnswerItems } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import type { AgentExecutionRunRuntimeContextV1, AgentExecutionRunConversationEventV1, AgentExecutionRunConversationRuntimeV1, AgentRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { registerSessionTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import type { AgentState } from '@/api/types';
import { reloadConfiguration } from '@/configuration';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createPluginInteractionsService } from '@/plugins/runtime/invocation/services/interactions';
import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

// The daemon's control route is another process; it prepares the home of a Run another Account asked for.
vi.mock('@/daemon/controlClient', async importOriginal => ({
    ...await importOriginal<typeof import('@/daemon/controlClient')>(),
    requestExecutionRunConnectedServicesMaterialization: async (input: { activationId?: string; connectedServices: unknown }) => ({ ok: true,
        result: { activationId: input.activationId ?? 'activation', env: {}, connectedServicesBindings: input.connectedServices } }),
    releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

const reviewQuestionSecret = 'detached-review-fixture-secret';
const backendId = 'acme.review/agents/default';
const agent: ResolvedAgentContribution = {
    id: backendId, pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
    identity: { pluginId: 'acme.review', localId: 'default' },
    definition: { kindVersion: 1, id: backendId, ownedBackendIds: [] },
    richDefinition: { provenance: 'external', definition: PluginAgentContributionV2Schema.parse({
        id: 'default', title: { key: 'review.title', fallback: 'Reviewer' },
        description: { key: 'review.description', fallback: 'Review fixture' },
        runtime: { kind: 'custom' }, primary: 'sessions', capabilities: { sessions: {
            open: ['create', 'resume'], delivery: ['newTurn'], cancel: true,
            workspaceWrites: 'deny', executionRunContext: { versions: [1] },
        } },
    }) },
};

describe('native Run clarification through the Run and Action owners', () => {
    let directory: string;
    let pluginRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
    beforeAll(async () => {
        pluginRuntime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
    });
    afterAll(async () => { await pluginRuntime?.dispose(); });
    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), 'happier-review-questions-'));
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        reloadConfiguration();
    });
    afterEach(() => { vi.unstubAllEnvs(); reloadConfiguration(); rmSync(directory, { recursive: true, force: true }); });

    const reviewCases = [
        ...(['detached', 'attached'] as const).flatMap(scope => (['answer', 'freeText', 'reject', 'stop'] as const)
            .map(completion => ({ scope, completion, runClass: 'bounded' as const, standalone: false }))),
        ...(['detached', 'attached'] as const).map(scope => ({ scope, completion: 'answer' as const, runClass: 'long_lived' as const, standalone: false })),
        ...(['answer', 'claudeChoice', 'stop'] as const).map(completion => ({ scope: 'detached' as const, completion, runClass: 'bounded' as const, standalone: true })),
    ];
    it.each([
        ...reviewCases.map(testCase => ({ ...testCase, intent: 'review' as const })),
        { scope: 'attached', completion: 'answer', runClass: 'long_lived', standalone: false, intent: 'delegate' } as const,
    ])('$intent Run publishes an answerable question ($scope $runClass $completion standalone=$standalone)', async ({ scope, completion, runClass, standalone, intent }) => {
        const isReview = intent === 'review';
        const permissionMode = isReview ? 'read_only' : 'workspace_write';
        const instructions = isReview ? 'Review the code' : 'Work on the selected files';
        let state: AgentState = {};
        const publications: string[] = [];
        let attachedStore: AgentStateRequestStore | null = null;
        const session = createMutableApiSessionClientFixture({ sessionId: 'cmwec73r300gamcvijq3b0p9z',
            metadata: createTestMetadata({ path: directory, machineId: 'machine', permissionMode }),
            overrides: { bindAgentStateRequestStore: value => { attachedStore = value; }, getAgentStateRequestStore: () => attachedStore } });
        const readState = () => scope === 'attached' ? session.getAgentStateSnapshot() ?? {} : state;
        const recordPublications = () => {
            for (const id of Object.keys(readState().requests ?? {})) if (!publications.includes(id)) publications.push(id);
        };
        const updateSession = session.updateAgentState.bind(session);
        vi.spyOn(session, 'updateAgentState').mockImplementation(async update => { await updateSession(update); recordPublications(); });
        const parentPermissions = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[review-parent]' });
        const detachedStore = new AgentStateRequestStore({ logPrefix: '[review-question]', target: {
            scopeId: 'review-input', readState: () => state,
            updateState: async update => {
                state = update(state);
                recordPublications();
            },
        } });
        const readStore = () => scope === 'attached' ? attachedStore : detachedStore;
        const decisions: unknown[] = [];
        const openRun = async (_request: unknown, context: Pick<AgentExecutionRunRuntimeContextV1, 'services'>) => {
            let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
            return {
                watch(next: (event: AgentExecutionRunConversationEventV1) => void) { listener = next; return { dispose() { listener = undefined; } }; },
                async send(input: Parameters<AgentExecutionRunConversationRuntimeV1['send']>[0]) {
                    listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                    listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                    void (async () => {
                    if (completion === 'claudeChoice') registerSessionTranscriptSecret(reviewQuestionSecret);
                    decisions.push(await context.services.interactions.askQuestions({ kind: 'questions', title: 'Review scope',
                        questions: completion === 'freeText'
                            ? [{ id: 'scope', prompt: 'Which files should I review?', type: 'singleChoice', required: true,
                                choices: [{ id: 'src', label: 'Source' }], allowCustom: true, allowNote: true }]
                            : completion === 'claudeChoice'
                                ? [{ id: 'adulthood-age', prompt: `Does adulthood begin at 18 or 21 for review ${reviewQuestionSecret}?`,
                                    description: `Use the reviewed policy ${reviewQuestionSecret}.`,
                                    type: 'singleChoice', required: true, allowCustom: true,
                                    choices: [{ id: 'choice-1', label: '18' }, { id: 'choice-2', label: `21 (${reviewQuestionSecret})` }] }]
                                : [{ id: 'scope', prompt: 'Which files should I review?', type: 'text', required: true }] },
                        completion === 'claudeChoice' ? { toolCallId: 'toolu_adulthood' } : undefined));
                    if (isReview) {
                        decisions.push(await context.services.interactions.requestApproval({ kind: 'approval', title: 'Write workspace',
                            subject: { kind: 'tool', name: 'Write', input: { path: join(directory, 'unsafe.ts'), content: 'unsafe' } } }));
                        decisions.push(await context.services.interactions.requestApproval({ kind: 'approval', title: 'Approve a tool',
                            subject: { kind: 'tool', name: 'AskUserQuestion', input: {} } }));
                    }
                    listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant',
                        text: JSON.stringify({ summary: 'Review finished', findings: [],
                            questions: [{ id: 'final-question', text: 'Confirm the review conclusions?', status: 'open' }] }) });
                    listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
                    })().catch(error => listener?.({ kind: 'turn-failed', turnId: input.delivery.turnId,
                        diagnostic: { code: 'review_fixture_failed', message: String(error), severity: 'error' } }));
                    return { status: 'admitted' as const };
                },
                async dispose() {},
            };
        };
        // Only the external Agent SDK is replaced. Registry, profile, native adapter,
        // Run, request-store and Action response dispatch below are production owners.
        const runtime: AgentRuntime = { sessions: {
            open: createFixtureConversationOpener(openRun, async (request, context) => {
                if (scope !== 'attached') throw new Error('Detached review must not open a Session');
                const conversation = await openRun(request, context);
                let next: ((event: AgentSessionRuntimeEvent) => void) | undefined;
                let sequence = 0;
                const base = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: Date.now() });
                return {
                    watch(listener) { next = listener; return conversation.watch(event => {
                        if (event.kind === 'input-accepted' || event.kind === 'turn-start' || event.kind === 'message-delta' || event.kind === 'turn-complete' || event.kind === 'turn-failed') {
                            listener({ ...event, ...base() });
                        }
                    }); },
                    async send(input) {
                        return conversation.send(input);
                    },
                    async cancel(input) { next?.({ ...base(), kind: 'turn-cancelled', turnId: input.turnId, cause: input.reason });
                        return { status: 'requested', turnId: input.turnId }; },
                    dispose: conversation.dispose,
                };
            }),
        } };
        const engineRegistry = await resolveCliEngineRegistry({ backendId, runnerAgentSessionRuntimeSource: {
            agentContribution: agent,
            identity: { pluginId: 'acme.review', pluginVersion: '1.0.0', agentId: backendId, backendId,
                occurrenceId: 'review-sdk', sourceCustody: { kind: 'development', registeredRootId: directory }, isCurrent: () => true },
            createRuntime: async () => runtime,
            createInvocationServices: async context => ({ ...createUnavailablePluginServices(),
                interactions: createPluginInteractionsService({ currentSession: context.session?.current ?? null,
                    signal: context.signal, isOccurrenceCurrent: context.isOccurrenceCurrent,
                    ...(context.readActiveTurnAdmissionWitness ? { readActiveTurnAdmissionWitness: context.readActiveTurnAdmissionWitness } : {}) }),
            }),
            authorizeNewTurn: async () => ({ status: 'admitted' }),
        } });
        const requester = { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' };
        const manager = new ExecutionRunHostBridge({ parentProvider: backendId, cwd: directory, sendAcp: async () => {},
            runtimeAccountId: 'account',
            resolveRunReportPolicy: async () => ({ preset: 'important' }),
            resolveAccountSettings: async () => ({}),
            ...(scope === 'attached' ? { getPermissionRequestStore: readStore,
                sessionInteractionHost: { session, machineId: 'machine', permissionHandler: parentPermissions,
                    readAppliedChildSelection: async () => ({ status: 'applied' as const,
                        backendTarget: { kind: 'builtInAgent' as const, agentId: backendId }, modelId: null, connectedServices: null }) } } : {}),
            resolveExecutionRunProfileCatalog: () => ({ profileCatalog: buildExecutionRunProfileCatalog([]), engineRegistry }) });
        const startRun = () => manager.start({ sessionId: scope === 'attached' ? session.sessionId : null, intent, instructions,
            backendTarget: { kind: 'builtInAgent', agentId: backendId }, modelSelection: null,
            permissionMode, retentionPolicy: standalone || !isReview ? 'resumable' : 'ephemeral', runClass,
            ioMode: runClass === 'bounded' && !standalone ? 'request_response' : 'streaming',
            ...(runClass === 'long_lived' ? { initialInput: { kind: 'deferred_session_pending' as const } } : {}),
            ...(isReview ? { resolvedRole: resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } }) } : {}),
            ...(standalone ? { requesterWorkAttributionV1: requester }
                : { localInputId: 'review-input', getPermissionRequestStore: readStore }) });
        const readPendingIds = (runId: string) => standalone
            ? (manager.getPublic(runId)?.attention?.requestIds ?? [])
            : Object.keys(readState().requests ?? {});
        try {
            const started = await startRun();
            if (!isReview) expect(manager.getPublic(started.runId)).toMatchObject({ intent, permissionMode, runClass });
            if (runClass === 'long_lived') {
                expect(await manager.send(started.runId, { message: instructions, localInputId: 'review-input',
                    permissionRequestStore: readStore()! })).toMatchObject({ ok: true });
            }
            await vi.waitFor(() => expect(readPendingIds(started.runId).length + decisions.length).toBeGreaterThan(0), { timeout: 10_000 });
            expect(readPendingIds(started.runId), JSON.stringify({
                run: manager.getPublic(started.runId), decisions,
            })).toHaveLength(1);
            const requestId = readPendingIds(started.runId)[0]!;
            if (standalone) {
                expect(manager.getPublic(started.runId)?.attention).toMatchObject({ kind: 'user_action_required' });
                await expect(manager.getForRequest(started.runId, null, requester, { scopedWorkProof: undefined })).resolves.toMatchObject({ runId: started.runId });
                await expect(manager.getForRequest(started.runId, null, { ...requester, accountId: 'account' }, { scopedWorkProof: undefined })).resolves.toBeNull();
            }
            const readOfferedAnswer = async (): Promise<ExecutionRunPermissionRespondActionInput> => {
                const { executionRunGet, executionRunList } = createExecutionRunRpcActionDeps({
                    manager,
                    context: { sessionId: null, cwd: directory },
                    policy: resolveExecutionRunPolicy({}),
                    isExecutionRunsEnabled: () => true,
                });
                const readQuestion = (accountId: string, includeStructured: boolean) => executionRunGet!(
                    null,
                    { runId: started.runId, includeStructured },
                    { requesterWorkAttributionV1: { ...requester, accountId } },
                );
                await expect(readQuestion('account', true)).resolves.toMatchObject({
                    ok: false, errorCode: 'execution_run_not_found',
                });
                expect(ExecutionRunGetResponseSchema.parse(await readQuestion(requester.accountId, false))).not.toHaveProperty('questionOffers');
                await expect(executionRunList!(null, {}, { requesterWorkAttributionV1: requester })).resolves.toMatchObject({
                    runs: [expect.not.objectContaining({ questionOffers: expect.anything() })],
                });
                const reopened = ExecutionRunGetResponseSchema.parse(await readQuestion(requester.accountId, true));
                expect(reopened).toMatchObject({
                    run: { runId: started.runId, attention: { requestIds: [requestId] } },
                    questionOffers: [{
                        requestId,
                        questions: [{
                            id: 'adulthood-age',
                            prompt: `Does adulthood begin at 18 or 21 for review ${TRANSCRIPT_SECRET_REDACTED}?`,
                            description: `Use the reviewed policy ${TRANSCRIPT_SECRET_REDACTED}.`,
                            type: 'singleChoice',
                            choices: [
                                { id: 'choice-1', label: '18' },
                                { id: 'choice-2', label: `21 (${TRANSCRIPT_SECRET_REDACTED})` },
                            ],
                        }],
                    }],
                });
                // The App finds the question's transcript row by this id.
                expect(readRunScopedExecutionPermissionRequestIdentity(requestId)?.providerRequestId).toBe('toolu_adulthood');
                const offer = reopened.questionOffers?.[0];
                const question = offer?.questions[0];
                const choice = question?.type === 'singleChoice' ? question.choices[1] : undefined;
                if (!offer || !question || !choice) throw new Error('The pending question did not offer its second choice');
                return { runId: reopened.run.runId, requestId: offer.requestId, answers: { [question.id]: [choice.id] } };
            };
            const executor = createActionExecutor({ executionRunCheckProtocolV2: async () => ({ ok: true }),
                executionRunGet: async (_session, input) => ({ run: manager.getPublic(input.runId) }),
                executionRunPermissionRespond: input => manager.completePermissionRequest(input.runId, ExecutionRunPermissionRespondInputSchema.parse(input)),
                // The authenticated Home RPC transport is the boundary fixture;
                // the registered Session handler still validates and applies the answer.
                sessionUserActionAnswer: async input => {
                    const result = await session.rpcHandlerManager.handleRequest({
                        method: `${session.sessionId}:session.user_action.answer`,
                        callerAuthority: 'present_user',
                        params: { id: input.requestId!, approved: input.decision !== 'reject',
                            ...(input.answers.length ? { answers: buildSessionUserActionAnswerMap(input.answers),
                                answerDetails: buildSessionUserActionAnswerDetails(input.answers) } : {}) },
                        authorization: { kind: 'session.permission.respond', sessionId: session.sessionId,
                            actor: { kind: 'accountUser', accountId: 'account', relationship: 'owner' } },
                    });
                    return result === undefined ? { ok: true } : result;
                } });
            const answerDetachedQuestion = (input: ExecutionRunPermissionRespondActionInput) =>
                executor.execute('execution.run.permission.respond', input, { surface: 'ui', authority: 'present_user',
                    serverId: 'home', runtimeAccountId: standalone ? requester.accountId : 'account', executionRunTargetMachineId: 'machine' });
            const answerQuestion = (runId: string, questionId: string, reject = false) => scope === 'attached'
                ? executor.execute('session.user_action.answer', {
                    sessionId: session.sessionId, requestId: questionId, ...(reject ? { decision: 'reject' as const }
                        : { answers: buildSessionUserActionAnswerItems({ scope: completion === 'freeText' ? [] : ['src'] }, completion === 'freeText'
                            ? { scope: { freeText: 'src and tests', note: 'Include regressions' } } : undefined) }),
                }, { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account' })
                : answerDetachedQuestion({ runId, requestId: questionId,
                    ...(reject ? { approved: false } : { answers: { scope: completion === 'freeText' ? [] : ['src'] }, ...(completion === 'freeText'
                        ? { answerDetails: { scope: { freeText: 'src and tests', note: 'Include regressions' } } } : {}) }) });
            if (completion === 'stop') {
                await manager.stop(started.runId);
                await vi.waitFor(() => expect(decisions[0]).toBeDefined());
                expect(decisions[0]).not.toMatchObject({ status: 'answered' });
                if (!standalone) expect(readState().completedRequests?.[requestId]).toMatchObject({ status: 'canceled', decision: 'abort' });
                expect(manager.getPublic(started.runId)).toMatchObject({ status: 'cancelled' });
                expect(readPendingIds(started.runId)).toEqual([]);
                expect(await answerQuestion(started.runId, requestId)).toMatchObject({ ok: false });
                const retry = await startRun();
                await vi.waitFor(() => expect(readPendingIds(retry.runId)).toHaveLength(1));
                const retryRequestId = readPendingIds(retry.runId)[0]!;
                expect(retryRequestId).not.toBe(requestId);
                expect(await answerQuestion(retry.runId, retryRequestId)).toMatchObject({ ok: true });
                await manager.waitForTerminal(retry.runId);
                expect(manager.getPublic(retry.runId), JSON.stringify(manager.getPublic(retry.runId))).toMatchObject({ status: 'succeeded' });
                expect(decisions).toContainEqual(expect.objectContaining({ status: 'answered', answers: { scope: { kind: 'text', value: 'src' } } }));
                return;
            }
            if (completion === 'answer' && scope === 'detached') {
                expect(await answerQuestion('another-run', requestId)).toMatchObject({ ok: false });
                expect(readPendingIds(started.runId)).toEqual([requestId]);
                expect(decisions).toEqual([]);
            }
            if (completion === 'claudeChoice') {
                const staleAnswer = await answerDetachedQuestion({
                    runId: started.runId, requestId, answers: { adulthood: ['18'] },
                });
                expect(staleAnswer).toMatchObject({ ok: false, errorCode: 'execution_run_invalid_question_answer' });
                expect(readPendingIds(started.runId)).toEqual([requestId]);
                expect(decisions).toEqual([]);
            }
            const answered = completion === 'claudeChoice'
                ? await answerDetachedQuestion(await readOfferedAnswer())
                : await answerQuestion(started.runId, requestId, completion === 'reject');
            expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
            if (runClass === 'bounded') {
                await manager.waitForTerminal(started.runId);
                expect(manager.getPublic(started.runId), JSON.stringify({ run: manager.getPublic(started.runId), decisions })).toMatchObject({ status: 'succeeded' });
            } else if (isReview) {
                await vi.waitFor(() => expect(manager.get(started.runId)?.structuredMeta?.payload).toMatchObject({
                    questions: [{ id: 'final-question', status: 'open' }],
                }));
            }
            await vi.waitFor(() => expect(decisions).toHaveLength(isReview ? 3 : 1));
            expect(decisions[0]).toMatchObject(completion === 'reject' ? { status: 'userCancelled' }
                : completion === 'claudeChoice' ? { status: 'answered', answers: {
                    'adulthood-age': { kind: 'singleChoice', answer: { kind: 'choice', choiceId: 'choice-2' } },
                } }
                : { status: 'answered', answers: { scope: completion === 'freeText'
                    ? { kind: 'singleChoice', answer: { kind: 'custom', value: 'src and tests' }, note: 'Include regressions' }
                    : { kind: 'text', value: 'src' } } });
            if (!standalone) expect(publications).toHaveLength(1);
            if (isReview) {
                expect(decisions[1]).toMatchObject({ status: 'declined' });
                expect(decisions[2]).toMatchObject({ status: 'declined' });
                expect(manager.get(started.runId)?.structuredMeta?.payload).toMatchObject({
                    questions: [{ id: 'final-question', status: 'open' }],
                });
            }
            expect(readPendingIds(started.runId)).toHaveLength(0);
            expect(await answerQuestion(started.runId, requestId)).toMatchObject({ ok: false });
        } finally { await manager.dispose(); }
    });
});
