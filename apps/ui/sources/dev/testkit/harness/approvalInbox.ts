import { act } from 'react-test-renderer';
import { vi } from 'vitest';

/**
 * The two real approval writers a surface test needs around the Home
 * governance harness's stateful Artifact store.
 *
 * Both run the shipped generic executor over the harness's network boundary,
 * so the Artifact codec, the approval subject/transition owner, its CAS writer
 * and the Home family transport all stay real. A test therefore observes only
 * states the product itself can write — never a hand-built terminal record.
 *
 * The executor is imported lazily: the harness installs its boundaries with
 * `vi.doMock`, which only reaches modules imported afterwards.
 */

type Execute = ReturnType<
    typeof import('@/sync/ops/actions/defaultActionExecutor')['createDefaultActionExecutor']
>['execute'];
type ExecuteResult = Awaited<ReturnType<Execute>>;
/** Filesystem execution lives on the remote daemon, outside this UI process. */
type MachineFilesystemEffects = Pick<import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps,
    'languageIntelligenceApply' | 'workspaceFilesReplace' | 'workspaceFilesReplacePreview'>;
type MachineServiceEffects = Pick<import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps,
    'machineServiceScope' | 'machineServiceExec'>;
type SessionSend = import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps['sessionSendMessage'];
type SessionAnswer = import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps['sessionUserActionAnswer'];

/**
 * An explicit UI proposal through the public approval Action. Ordinary UI
 * presses answer Ask in their native confirmation and do not create an Inbox item.
 */
export async function createUiApprovalRequest(input: Readonly<{
    serverId: string;
    actionId: Parameters<Execute>[0];
    actionInput: Parameters<Execute>[1];
    actionRequestId: string;
    externalActionTarget?: NonNullable<Parameters<Execute>[2]>['externalActionTarget'];
}>): Promise<string> {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => null });
    let result: ExecuteResult | undefined;
    await act(async () => {
        result = await executor.execute('approval.request.create', {
            actionId: input.actionId,
            actionArgs: input.actionInput,
            summary: 'Review the UI proposal',
            createdBy: { surface: 'system' },
        }, {
            serverId: input.serverId,
            surface: 'ui',
            actionRequestId: input.actionRequestId,
            ...(input.externalActionTarget ? { externalActionTarget: input.externalActionTarget } : {}),
        });
    });
    const created = result as { ok?: unknown; result?: { artifactId?: unknown } } | undefined;
    if (created?.ok !== true || typeof created.result?.artifactId !== 'string') {
        throw new Error(`approval_request_not_created:${JSON.stringify(result)}`);
    }
    return created.result.artifactId;
}

/**
 * Creates an agent's explicit proposal through the public approval Action.
 * A person's own UI press supplies admission and cannot stand in for the
 * remote request an approval surface needs to display.
 */
export async function createAgentApprovalRequest(input: Readonly<{
    serverId: string;
    actionId: Parameters<Execute>[0];
    actionInput: Parameters<Execute>[1];
    actionRequestId: string;
    externalActionTarget?: NonNullable<Parameters<Execute>[2]>['externalActionTarget'];
    defaultSessionId?: string;
    defaultSessionMachineId?: string;
    actionCaller?: NonNullable<Parameters<Execute>[2]>['actionCaller'];
}>): Promise<string> {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => null });
    let result: ExecuteResult | undefined;
    await act(async () => {
        result = await executor.execute('approval.request.create', {
            actionId: input.actionId,
            actionArgs: input.actionInput,
            summary: 'Review the agent request',
            createdBy: { surface: 'agent' },
        }, {
            serverId: input.serverId,
            surface: 'agent',
            authority: 'account_automation',
            actionRequestId: input.actionRequestId,
            ...(input.externalActionTarget ? { externalActionTarget: input.externalActionTarget } : {}),
            ...(input.defaultSessionId ? { defaultSessionId: input.defaultSessionId } : {}),
            ...(input.defaultSessionMachineId ? { defaultSessionMachineId: input.defaultSessionMachineId } : {}),
            ...(input.actionCaller ? { actionCaller: input.actionCaller } : {}),
        });
    });
    const created = result as { ok?: unknown; result?: { artifactId?: unknown } } | undefined;
    if (created?.ok !== true
        || typeof created.result?.artifactId !== 'string') {
        throw new Error(`approval_request_not_created:${JSON.stringify(result)}`);
    }
    return created.result.artifactId;
}

/**
 * Decides a pending approval the way Approval Detail, the Prompt Card and the
 * Inbox do (`useApprovalDecisionHandler`): a generic executor with no mounted
 * port, addressed to the Artifact's Home. Any effect it runs is a replay
 * through the captured Home scope, so a mounted surface can only learn the
 * outcome through the shared approval lifecycle.
 */
export async function decideApprovalAsInbox(
    serverId: string,
    artifactId: string,
    decision: 'approve' | 'reject' | 'cancel',
): Promise<ExecuteResult> {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => null });
    let result: ExecuteResult | undefined;
    await act(async () => {
        result = await executor.execute('approval.request.decide', { artifactId, decision }, {
            surface: 'ui',
            serverId,
        });
    });
    return result!;
}

/** Whether an Action left a request for the person instead of running. */
export function wasAsked(requested: ExecuteResult): boolean {
    return requested.ok && (requested.result as Readonly<{ kind?: unknown }> | null)?.kind === 'approval_request_created';
}

/**
 * An agent's changing Action leaves a request; the person who approves it receives the fresh result.
 * Approves that request and answers what the person's approval screen receives.
 */
export async function approveAgentRequestAsInbox(serverId: string, requested: ExecuteResult): Promise<ExecuteResult> {
    const asked = requested.ok ? requested.result as Readonly<{ kind?: unknown; artifactId?: unknown }> : null;
    if (asked?.kind !== 'approval_request_created' || typeof asked.artifactId !== 'string') {
        throw new Error(`approval_request_not_created:${JSON.stringify(requested)}`);
    }
    const decided = await decideApprovalAsInbox(serverId, asked.artifactId, 'approve');
    const live = decided.ok ? (decided.result as Readonly<{ liveExecution?: ExecuteResult }>).liveExecution : undefined;
    if (!live) throw new Error(`approval_not_executed:${JSON.stringify(decided)}`);
    return live;
}

/**
 * Runs an Action the way a document an agent wrote does: through the shipped HTML request
 * controller, or through the shipped Board button binding. Both use the app's default Action
 * front door, so the host builds the whole context and a test supplies only the author's choice.
 * Returns the refusal the document or its viewer receives, or null when the Action was accepted.
 */
export async function runActionAsAgentDocument(input: Readonly<{
    document: 'html' | 'board_button';
    serverId: string;
    accountId: string;
    sessionId: string;
    actionId: Parameters<Execute>[0];
    actionInput: unknown;
}>): Promise<string | null> {
    if (input.document === 'html') {
        const { createSessionCallerHostedHtmlRequestController } = await import(
            '@/components/ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController'
        );
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { resolveScopedPluginSettingsServerIdentity } = await import('@/sync/domains/plugins/settings/scopedPluginSettingsRuntime');
        const controller = createSessionCallerHostedHtmlRequestController({
            sessionId: input.sessionId, serverId: input.serverId, accountId: input.accountId,
            serverIdentityId: resolveScopedPluginSettingsServerIdentity(input.serverId) ?? input.serverId,
            executeHostAction: createFrontDoorActionExecute(),
            isAccountCurrent: () => true, isSessionCurrent: () => true, isSessionOwned: () => true,
            pluginTarget: null, publishResourceEvent: () => {}, notify: () => {},
        });
        try {
            const answer = await controller.handleRequest({
                requestId: 'document-request', method: 'executeAction',
                payload: { action: input.actionId, input: input.actionInput } as never,
            });
            return answer && typeof answer === 'object' && 'code' in answer ? JSON.stringify(answer.diagnostics) : null;
        } finally { controller.dispose(); }
    }
    const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useSessionBoardHostActionBindings } = await import('@/components/sessions/board/useSessionBoardHostActionBindings');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const alert = vi.mocked(Modal.alert);
    const alertCount = alert.mock.calls.length;
    const hook = await renderHook(() => useSessionBoardHostActionBindings({
        serverId: input.serverId, sessionId: input.sessionId, enabled: true,
    }));
    try {
        await act(async () => { hook.getCurrent()('item').invoke({ actionId: input.actionId, input: input.actionInput } as never); });
        await vi.waitFor(() => { if (hook.getCurrent()('item').pending) throw new Error('document_action_pending'); });
        const detailsTitle = t('approvals.technicalDetails');
        const details = alert.mock.calls.slice(alertCount).flatMap(([, , buttons]) => buttons ?? [])
            .find(button => button.text === detailsTitle);
        if (!details?.onPress) return null;
        await act(async () => { await details.onPress?.(); });
        const [title, message] = alert.mock.lastCall ?? [];
        return title === detailsTitle ? message ?? null : null;
    } finally {
        await hook.unmount();
    }
}

/**
 * An exact-daemon RPC boundary for an approved host-origin Machine Action.
 * The real Protocol executor claims and settles the real Home Artifact; only
 * the process IO remains in the test's existing daemon RPC boundary.
 */
export async function replayApprovedAsDaemon(input: Readonly<{
    serverId: string;
    machineId: string;
    artifactId: string;
    signal?: AbortSignal;
    /** Runtime-native Actions use their real owner over the caller's daemon IO boundary. */
    runtimeActionExecute?: import('@happier-dev/protocol/actions/executor/types').RuntimeActionExecute;
    artifactAction?: import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps['artifactAction'];
    machineServiceEffects?: MachineServiceEffects;
    machineFilesystemEffects?: MachineFilesystemEffects;
    sessionSendMessage?: SessionSend;
    sessionUserActionAnswer?: SessionAnswer;
    /** The Home external-Action ingress decides before replaying at that daemon. */
    decision?: 'approve' | 'reject';
}>): Promise<ExecuteResult> {
    const [{ createActionExecutor }, { approvalArtifactBodyMatchesHeaderV1 },
        { captureLazyActionAccountContext }, { createMachineConnectionActionDeps },
        { writeApprovalRequestArtifact }, { isApprovalExecutionOriginCurrentForAccountContext },
        { createUiConnectedServiceAction }, { executeActionOperationActionV1 }, { machineRpcWithServerScope },
        { resolveServerProfileScopeIdForIdentifier }, { createUiProviderActionExecuteV1 }, { createUiProjectWorkerActionV1 },
        { createUiFilesystemAction }, { createUiScmAction }, { sessionStopWithServerScope }, { readBoundApprovalProfile }] = await Promise.all([
        import('@happier-dev/protocol/actions/actionExecutor'),
        import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1'),
        import('@/sync/ops/actions/actionAccountContext'),
        import('@/sync/ops/actions/machineConnectionActionDeps'),
        import('@/sync/ops/actions/approvalArtifactWriter'),
        import('@/sync/ops/actions/defaultActionExecutor'),
        import('@/sync/ops/actions/connectedServiceActionDeps'),
        import('@happier-dev/protocol/actions/executor/actionOperationActions'),
        import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc'),
        import('@/sync/domains/server/serverProfiles'),
        import('@/sync/ops/actions/providerActionDeps'),
        import('@/sync/ops/actions/projectWorkerAction'),
        import('@/sync/ops/actions/filesystemActionDeps'),
        import('@/sync/ops/actions/scmActionDeps'),
        import('@/sync/ops/sessions'),
        import('@/sync/engine/settings/approvalProfileCatalog'),
    ]);
    const account = await captureLazyActionAccountContext(input.serverId, input.signal);
    try {
        const read = (artifactId: string) => account.fetchArtifact(artifactId);
        const deps = {
            ...input.machineFilesystemEffects,
            ...input.machineServiceEffects,
            ...createMachineConnectionActionDeps(),
            resolveServerProfileScopeId: resolveServerProfileScopeIdForIdentifier,
            ...(input.runtimeActionExecute ? { runtimeActionExecute: input.runtimeActionExecute } : {}),
            ...(input.artifactAction ? { artifactAction: input.artifactAction } : {}),
            ...(input.sessionSendMessage ? { sessionSendMessage: input.sessionSendMessage } : {}),
            ...(input.sessionUserActionAnswer ? { sessionUserActionAnswer: input.sessionUserActionAnswer } : {}),
            readApprovalProfile: (id, context) => readBoundApprovalProfile(account, id, context.signal),
            connectedServiceAction: createUiConnectedServiceAction(account),
            providerActionExecute: createUiProviderActionExecuteV1(account),
            projectWorkerAction: createUiProjectWorkerActionV1(account),
            filesystemActionExecute: createUiFilesystemAction(),
            scmActionExecute: createUiScmAction(account),
            sessionStop: ({ sessionId, stopIntent, context, signal }) => sessionStopWithServerScope(sessionId, {
                serverId: account.serverId, scope: account.accountLifetime.scope, stopIntent, signal,
                actionContext: context, isCurrent: account.accountLifetime.isCurrent,
            }),
            actionOperationAction: args => executeActionOperationActionV1({ ...args,
                transport: request => machineRpcWithServerScope({ ...request, accountId: account.accountId }),
            }),
            approvalsGet: async ({ artifactId }) => {
                const artifact = await read(artifactId);
                if (!artifact?.header || typeof artifact.body !== 'string') return null;
                const matched = approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body);
                return matched?.family === 'built_in' ? matched.request : null;
            },
            approvalsUpdate: async ({ artifactId, request }) => writeApprovalRequestArtifact({
                artifactId, request, read,
                write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis),
            }),
            isApprovalExecutionOriginCurrent: async ({ origin }) => {
                account.assertCurrent();
                return origin.caller.kind === 'host' && origin.machineId === input.machineId
                    && isApprovalExecutionOriginCurrentForAccountContext({ origin,
                        accountServerId: account.serverId, accountId: account.accountId });
            },
        } satisfies Partial<import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps>;
        // This boundary exposes only Machine and approval effects; unrelated
        // required executor ports cannot be reached by its admitted Action.
        const executor = createActionExecutor(deps as import('@happier-dev/protocol/actions/executor/types').ActionExecutorDeps);
        if (input.decision) return await executor.execute('approval.request.decide', { artifactId: input.artifactId, decision: input.decision }, {
            surface: 'ui', authority: 'present_user', serverId: account.serverId, runtimeAccountId: account.accountId,
            ...(account.serverIdentityId ? { serverIdentityId: account.serverIdentityId } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
        });
        return await executor.replayApprovedApprovalRequest({ artifactId: input.artifactId, callerAuthority: 'present_user',
            ...(input.signal ? { signal: input.signal } : {}) });
    } finally { account.dispose(); }
}

/** The Home's own-Machine HTTP decision endpoint, backed by the real approval replay owner. */
export async function executeOwnMachineApprovalDecisionBoundary(input: Readonly<{
    serverId: string;
    machineId: string;
    body: unknown;
    signal?: AbortSignal | null;
    runtimeActionExecute?: import('@happier-dev/protocol/actions/executor/types').RuntimeActionExecute;
    machineFilesystemEffects?: MachineFilesystemEffects;
    machineServiceEffects?: MachineServiceEffects;
    sessionSendMessage?: SessionSend;
    sessionUserActionAnswer?: SessionAnswer;
}>) {
    const [{ ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema }, { getActionSpec }] = await Promise.all([
        import('@happier-dev/protocol/actions/externalActionApi'),
        import('@happier-dev/protocol/actions/actionSpecs'),
    ]);
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input.body);
    if (envelope.target?.kind !== 'machine' || envelope.target.machineId !== input.machineId) throw new Error('Wrong approval Machine');
    const decision = getActionSpec('approval.request.decide').inputSchema.parse(envelope.input);
    if (typeof decision !== 'object' || decision === null || !('artifactId' in decision)
        || typeof decision.artifactId !== 'string' || !('decision' in decision)
        || (decision.decision !== 'approve' && decision.decision !== 'reject')) throw new Error('Invalid approval decision');
    const result = await replayApprovedAsDaemon({ serverId: input.serverId, machineId: input.machineId,
        artifactId: decision.artifactId, decision: decision.decision, ...(input.signal ? { signal: input.signal } : {}),
        ...(input.runtimeActionExecute ? { runtimeActionExecute: input.runtimeActionExecute } : {}),
        ...(input.machineFilesystemEffects ? { machineFilesystemEffects: input.machineFilesystemEffects } : {}),
        ...(input.machineServiceEffects ? { machineServiceEffects: input.machineServiceEffects } : {}),
        ...(input.sessionSendMessage ? { sessionSendMessage: input.sessionSendMessage } : {}),
        ...(input.sessionUserActionAnswer ? { sessionUserActionAnswer: input.sessionUserActionAnswer } : {}),
    });
    return ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide', requestId: envelope.requestId, execution: result });
}

/** Home HTTP and Machine RPC remain boundaries; approval/Artifact/effect owners are real. */
export async function installOwnMachineApprovalReplayBoundary(input: Readonly<{
    harness: import('./homeGovernanceHarness').HomeGovernanceHarness;
    serverId: string;
    accountId: string;
    machineId: string;
    runtimeActionExecute?: import('@happier-dev/protocol/actions/executor/types').RuntimeActionExecute;
    machineFilesystemEffects?: MachineFilesystemEffects;
    machineServiceEffects?: MachineServiceEffects;
}>) {
    const { createPlainMachineRowFixture } = await import('../fixtures/machineFixtures');
    const machine = {
        ...createPlainMachineRowFixture({ id: input.machineId, accountId: input.accountId }),
        installationId: `${input.machineId}-installation`,
    };
    input.harness.answer(input.serverId, '/v1/machines', { body: [machine] });
    input.harness.answer(input.serverId, `GET /v1/machines/${input.machineId}`, { body: { machine } });
    input.harness.answer(input.serverId, '/v1/actions/approval.request.decide', { select: async (body, request) => {
        return { body: await executeOwnMachineApprovalDecisionBoundary({ ...input, body, signal: request.signal }) };
    } });
}
