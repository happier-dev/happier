import { projectKeptRunSignInSelectionV1 } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { EXECUTION_RUN_ACTION_ACTION_ID_V1, EXECUTION_RUN_CANCEL_TURN_ACTION_ID_V1, EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isKeptRunContinuationActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isExecutionRunDraftLaunchOriginV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_LIST_ACTION_ID_V1,
    EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, EXECUTION_RUN_STOP_ACTION_ID_V1, EXECUTION_RUN_WAIT_ACTION_ID_V1,
    isReviewRunStartActionIdV1, REVIEW_FOLLOW_UP_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, SIDE_QUESTION_PROMOTE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { readReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { ReviewNativeNewRoundInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { takeNamedReviewV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { bringsPersonSignInToFullMachineV1, getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { describeExecutionRunTransportNextStep } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunGetRequestSchema, ExecutionRunGetResponseSchema, ExecutionRunStartResponseAnswerSchema, withExecutionRunStartFailureDetails, type ExecutionRunGetResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope, readConfirmedRpcForbiddenFailure } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { completeActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readDetachedExecutionRunResumeIdV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { renderSessionRoleBlockV1 } from '@happier-dev/protocol/prompts/roles/renderSessionRoleBlockV1';
import { projectRoleInstructionStackV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { resolvePromptStackSystemAppendBlocksV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { withUiPromptLibraryArtifactReader } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';

import { machineCapabilitiesDescribe } from '@/sync/ops/capabilities';
import { projectExecutionRunMachineAdmissionFailure, readExecutionRunProtocolV2Support } from '@happier-dev/protocol/execution/runs/protocolSupport';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import {
    isSessionRunHostAbsentFailure,
    sessionExecutionRunAction,
    sessionExecutionRunCancelTurn,
    sessionExecutionRunEnsure,
    sessionExecutionRunGet,
    sessionExecutionRunList,
    sessionExecutionRunSend,
    sessionExecutionRunStart,
    sessionExecutionRunStop,
    sessionExecutionRunWait,
} from '@/sync/ops/sessionExecutionRuns';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { executeOriginalAccountMachineAction, readActionMachineAtHome, type UiActionSentRequest } from '@/sync/api/externalActionAccountTransport';
import type { UiActionExecutorContext } from './defaultActionExecutor';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';
import { createUiAccountActionTransport } from './accountActionTransport';
import { confirmOwnUiRefusal, reissueConfirmedActionRequest } from './executeMachineActionAtDaemon';
import { bindPresentUserActionConfirmation } from './presentUserConfirmation';
import { isUiAccountActionForeignMachine, isUiAccountActionForeignMachineRestricted } from './accountActionDeps';
import { isForeignMachineRestricted, readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { storage } from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

type UiExecutionRunActionDeps = Required<Pick<
    ActionExecutorDeps,
    | 'executionRunCheckProtocolV2'
    | 'executionRunStart'
    | 'executionRunList'
    | 'executionRunGet'
    | 'detachedExecutionRunSend'
    | 'detachedSessionDelete'
    | 'executionRunStop'
    | 'executionRunCancelTurn'
    | 'executionRunEnsure'
    | 'executionRunAction'
    | 'executionRunPermissionRespond'
    | 'executionRunWait'
>>;

type ExecutionRunOptions = Parameters<NonNullable<UiExecutionRunActionDeps['executionRunStart']>>[2];

/** Deleting a Run's Session and answering its permission arrive with the executor's context, not with Run options. */
function readContextRunOptions({ actionRequestId, defaultSessionMachineId, causalPermissionAuthority: _authority, ...context }: ActionExecutorContext): NonNullable<ExecutionRunOptions> {
    return { ...context, ...(actionRequestId ? { actionRequestId } : {}), ...(defaultSessionMachineId ? { defaultSessionMachineId } : {}) };
}

function normalizeId(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function executionRunFailure(code: string, error = code): Readonly<{
    ok: false;
    errorCode: string;
    error: string;
    details?: Readonly<{ nextStep: string }>;
}> {
    // In the details: that is what reaches Voice, and the app never shows them to a person as its own words.
    const nextStep = describeExecutionRunTransportNextStep(code);
    return { ok: false, errorCode: code, error, ...(nextStep ? { details: { nextStep } } : {}) };
}

function resolveExactExecutionRunMachineId(
    sessionId: string | null,
    opts: ExecutionRunOptions,
    state?: ReturnType<typeof storage.getState>,
): string | null {
    const exactMachineId = normalizeId(opts?.exactMachineId);
    if (exactMachineId) return exactMachineId;

    const hostStampedMachineId = normalizeId(opts?.targetMachineId);
    if (hostStampedMachineId) return hostStampedMachineId;

    const contextualSessionId = normalizeId(opts?.originSessionId) ?? sessionId;
    const serverId = normalizeId(opts?.serverId);
    if (!contextualSessionId) return null;
    const target = serverId ? { serverId, sessionId: contextualSessionId } : contextualSessionId;
    return normalizeId((state
        ? resolveMachineControlTargetForSessionFromState(state, target)
        : readMachineControlTargetForSession(target))?.machineId);
}

/** The requester can carry their Review key only across the signed foreign-Machine transport. */
export function targetsForeignReviewMachine(
    account: ServerAccountScope,
    sessionId: string | null,
    opts: Pick<NonNullable<ExecutionRunOptions>, 'serverId' | 'exactMachineId' | 'targetMachineId' | 'originSessionId'>,
    state?: ReturnType<typeof storage.getState>,
): boolean {
    const machineId = resolveExactExecutionRunMachineId(sessionId, opts, state);
    return machineId !== null && (state
        ? readForeignMachineRole(resolveMachineForActiveServerFromState(state, machineId, account), account.accountId) !== undefined
        : isUiAccountActionForeignMachine(account, machineId));
}

async function callDetachedExecutionRunRpc(
    method: string,
    request: unknown,
    opts: ExecutionRunOptions,
): Promise<unknown> {
    const machineId = resolveExactExecutionRunMachineId(null, opts);
    if (!machineId) return executionRunFailure('execution_run_target_not_selected');
    try {
        const getRequest = method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
            ? ExecutionRunGetRequestSchema.safeParse(request)
            : null;
        const result = await machineRpcWithServerScope<unknown, unknown>({
            machineId,
            method,
            payload: request,
            serverId: opts?.serverId,
            ...(getRequest?.success && (getRequest.data.waitForInputId || getRequest.data.waitForOutput)
                ? { operationTimeoutMs: null } : {}),
            ...(opts?.signal ? { signal: opts.signal } : {}),
            ...(opts?.onTransportIssued ? { onIssued: opts.onTransportIssued } : {}),
        });
        const refusal = readActionFailureEnvelope(result) ?? readConfirmedRpcForbiddenFailure(result, 'handlerReply');
        if (refusal) {
            const projected = projectExecutionRunMachineAdmissionFailure(refusal);
            if (projected !== refusal) return projected;
        }
        return result;
    } catch (error) {
        return projectExecutionRunMachineAdmissionFailure({
            ok: false,
            ...normalizeActionExecutorThrownError(error, 'execution.run.rpc', 'execution_run_target_unavailable'),
        });
    }
}

/**
 * A Run start whose request never left this app created nothing. Its refusal
 * keeps its typed code and says so, instead of reading as an unknown outcome.
 */
function markRunStartNotIssued<T>(result: T) {
    const failure = ActionExecuteFailureSchema.safeParse(result);
    return failure.success
        ? { ...failure.data, details: withExecutionRunStartFailureDetails(failure.data.details, 'noRunCreated') }
        : result;
}

/**
 * UI transport adapter for the one shared execution.run Action family. Session
 * reads stay on session RPC. Requester-scoped launches and detached mutations
 * use the signed Account front door and its exact selected Machine.
 */
export function createUiExecutionRunActionDeps(
    scope?: ServerAccountScope,
    account?: LazyActionAccountContext,
    /** Starts a Session whose process is gone. Nothing comes back once it answers. */
    startSession?: (sessionId: string, opts: NonNullable<ExecutionRunOptions>) => Promise<Readonly<{ ok: false; errorCode: string; error: string }> | null>,
    readConfirmationPresenter?: () => ActionExecutorDeps['presentUserActionConfirmation'],
) {
    const withRunRequestSignal = <T>(opts: ExecutionRunOptions, run: (opts: NonNullable<ExecutionRunOptions>) => Promise<T>) =>
        withActionAccountRequestSignal(account, opts?.signal, signal => run({ ...opts, signal }));
    /** Resuming a Run or starting a Review's next one starts the named Session when its process is gone, as a message does. */
    const inStartedSession = async <T extends object>(sessionId: string | null, opts: NonNullable<ExecutionRunOptions>, call: () => Promise<T>) => {
        const result = await call();
        const response = readRecord(result);
        if (!sessionId || !startSession || response.ok !== false
            || !isSessionRunHostAbsentFailure(normalizeId(response.errorCode) ?? undefined)) return result;
        return await startSession(sessionId, opts) ?? await call();
    };
    const readOptions = (opts: NonNullable<ExecutionRunOptions>) => ({ serverId: opts.serverId,
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(account ? { account, scope: account.accountLifetime.scope, context: { ...opts,
            serverId: opts.serverId ?? undefined, callerPermissionMode: opts.effectiveCallerPermissionMode } } : {}),
    });
    type ReadScopedRunContinuationSelection = NonNullable<Parameters<typeof executeOriginalAccountMachineAction>[0]['readScopedRunContinuationSelection']>;
    const createRequesterAction = (
        runResumeReceipt?: ExecutionRunGetResponse['startEnvironmentReceipt'],
        reviewNewRoundChoicesReceipt?: string,
        runResumeModelSelection?: NonNullable<ExecutionRunGetResponse['run']['resolvedSelection']>['modelSelection'],
        sentRequest?: UiActionSentRequest,
        readScopedRunContinuationSelection?: ReadScopedRunContinuationSelection,
        attachedReviewChoicesReceipt?: string,
    ) =>
        account ? createUiAccountActionTransport({ account, resolveFallbackMachineId: () => null,
        transport: async request => await executeOriginalAccountMachineAction({ account, actionId: request.actionId,
            machineId: request.machineId, machineTarget: request.target, input: request.payload,
            requestId: request.requestId, authority: request.invocation.authority, invocation: request.invocation,
            ...(request.reviewDiscussionId ? { reviewDiscussionId: request.reviewDiscussionId } : {}),
            ...(runResumeReceipt ? { runResumeReceipt } : {}),
            ...(runResumeModelSelection ? { runResumeModelSelection } : {}),
            ...(sentRequest ? { sentRequest } : {}),
            ...(readScopedRunContinuationSelection ? { readScopedRunContinuationSelection } : {}),
            ...(attachedReviewChoicesReceipt ? { attachedReviewChoicesReceipt } : {}),
            ...(reviewNewRoundChoicesReceipt ? { reviewNewRoundChoicesReceipt } : {}),
            ...(request.onTransportIssued ? { onTransportIssued: request.onTransportIssued } : {}),
            ...(request.signal ? { signal: request.signal } : {}) }),
    }) : null;
    /** Only this road can carry the Discussion's key to somebody else's computer, whose Session holds no Account key. */
    const bringsReviewKey = async (sessionId: string | null, opts: NonNullable<ExecutionRunOptions>) => {
        return Boolean(account && targetsForeignReviewMachine(account, sessionId, opts)
            && await account.resolveAccountMode(opts.signal) === 'e2ee');
    };
    const usesRestrictedReviewTurn = async (sessionId: string, opts: NonNullable<ExecutionRunOptions>) => {
        if (!account || opts.surface !== 'ui' || opts.workDepth !== undefined || !isPresentUserHostInvocation(opts)) return false;
        const machineId = resolveExactExecutionRunMachineId(sessionId, opts);
        return Boolean(machineId && isUiAccountActionForeignMachineRestricted(account, machineId)
            && await bringsReviewKey(sessionId, opts));
    };
    /** Nor can it open this person's accounts. Where one may not go along, the Session answers what to choose. */
    const bringsAccount = async (sessionId: string, request: object, opts: NonNullable<ExecutionRunOptions>) => {
        const actionId = 'execution.run.start';
        const input = { ...request, sessionId };
        const machineId = account && resolveExactExecutionRunMachineId(sessionId, opts);
        return Boolean(account && machineId && bringsPersonSignInToFullMachineV1({ actionId, input,
            accountEncryptionMode: 'e2ee',
            accessClass: resolveMachineForActiveServerFromState(storage.getState(), machineId, account)?.accessClass,
            credential: account.credentialAuthorityKind, authority: opts.authority, caller: opts.actionCaller, surface: opts.surface }))
            && await bringsReviewKey(sessionId, opts);
    };
    type DetachedRequestAction = typeof EXECUTION_RUN_GET_ACTION_ID_V1 | typeof EXECUTION_RUN_LIST_ACTION_ID_V1
        | typeof EXECUTION_RUN_WAIT_ACTION_ID_V1 | typeof EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1
        | typeof EXECUTION_RUN_STOP_ACTION_ID_V1;
    const requesterRunAction = async (
        actionId: 'execution.run.start' | 'execution.run.send' | 'execution.run.ensure' | 'execution.run.stop' | typeof EXECUTION_RUN_CANCEL_TURN_ACTION_ID_V1 | typeof EXECUTION_RUN_ACTION_ACTION_ID_V1
            | typeof SESSION_DELETE_ACTION_ID_V1 | DetachedRequestAction,
        input: unknown,
        opts: NonNullable<ExecutionRunOptions>,
        runResumeReceipt?: ExecutionRunGetResponse['startEnvironmentReceipt'],
        attachedReviewChoicesReceipt?: string,
    ) => {
        const refuse = (code: string) => actionId === 'execution.run.start'
            ? { ...executionRunFailure(code), details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') }
            : executionRunFailure(code);
        const sessionId = input && typeof input === 'object' && 'sessionId' in input ? normalizeId(input.sessionId) : null;
        const machineId = resolveExactExecutionRunMachineId(sessionId, opts);
        if (!machineId) return refuse('execution_run_target_not_selected');
        if (!account) return refuse('admission_unavailable');
        if (opts.serverId && !areServerProfileIdentifiersEquivalent(opts.serverId, account.serverId)
            || opts.runtimeAccountId && opts.runtimeAccountId !== account.accountId) return refuse('content_unavailable');
        if (opts.externalActionTarget && (opts.externalActionTarget.kind !== 'machine'
            || opts.externalActionTarget.machineId !== machineId)) return refuse('target_not_local');
        const request = readRecord(input);
        const detachedResumeId = readDetachedExecutionRunResumeIdV1(actionId, request);
        let resumeModelSelection: NonNullable<ExecutionRunGetResponse['run']['resolvedSelection']>['modelSelection'];
        if (sessionId === null && !detachedResumeId && isKeptRunContinuationActionIdV1(actionId) && request.resume === true
            && typeof request.runId === 'string' && opts.workDepth === undefined && isPresentUserHostInvocation(opts)
            && !opts.signal?.aborted && account.accountLifetime.isCurrent() && await bringsReviewKey(null, opts)) {
            const result = await openDetachedRun(EXECUTION_RUN_GET_ACTION_ID_V1, SESSION_RPC_METHODS.EXECUTION_RUN_GET,
                { runId: request.runId, includeLatestToolResult: false },
                { ...opts, actionRequestId: undefined, onTransportIssued: undefined });
            const failure = readActionFailureEnvelope(result);
            if (failure) return failure;
            const read = ExecutionRunGetResponseAnswerSchema.safeParse(result).data;
            if (read?.run.runId === request.runId) {
                if (actionId === EXECUTION_RUN_SEND_ACTION_ID_V1) runResumeReceipt = read.startEnvironmentReceipt;
                const model = read.run.resolvedSelection?.modelSelection;
                if (model && readSessionModelRefProviderConnectionId(model)) resumeModelSelection = model;
            }
        }
        const runId = typeof request.runId === 'string' ? request.runId : undefined;
        const detachedReviewAction = sessionId === null && actionId === EXECUTION_RUN_ACTION_ACTION_ID_V1;
        const reviewFollowUp = detachedReviewAction && request.actionId === REVIEW_FOLLOW_UP_ACTION_ID_V1;
        const reviewNewRound = detachedReviewAction && request.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
        const readScopedRunContinuationSelection: ReadScopedRunContinuationSelection | undefined =
            runId && (detachedResumeId || reviewFollowUp || reviewNewRound) && isPresentUserHostInvocation(opts)
                ? async mode => {
                    const reviewer = reviewNewRound
                        ? ReviewNativeNewRoundInputV1Schema.safeParse(request.input).data?.reviewer : undefined;
                    if (reviewer) {
                        return readReviewEngineRunSelectionV1(reviewer.engineId, reviewer)
                            ?? refuse('execution_run_invalid_action_input');
                    }
                    const result = await requesterRunAction(EXECUTION_RUN_GET_ACTION_ID_V1,
                        { sessionId: null, runId, includeLatestToolResult: false },
                        { ...opts, actionRequestId: undefined, onTransportIssued: undefined });
                    const failure = readActionFailureEnvelope(result);
                    if (failure) return failure;
                    const read = ExecutionRunGetResponseAnswerSchema.safeParse(result).data;
                    const run = read?.run;
                    if (!run || run.runId !== runId || (reviewFollowUp || reviewNewRound) && run.intent !== 'review') {
                        return refuse('execution_run_not_found');
                    }
                    if (detachedResumeId && mode === 'e2ee') return { startChoicesReceipt: read?.startEnvironmentReceipt };
                    return reviewFollowUp || reviewNewRound ? run.resolvedSelection ?? {}
                        : projectKeptRunSignInSelectionV1(run);
                } : undefined;
        const runtimeContext: (typeof opts.runtimeAccountContext & Pick<UiActionExecutorContext, 'executionRunSentRequest'>) | undefined = opts.runtimeAccountContext;
        const requesterAction = createRequesterAction(runResumeReceipt, opts.runtimeAccountContext?.reviewNewRoundChoicesReceipt,
            resumeModelSelection, actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? runtimeContext?.executionRunSentRequest : undefined,
            readScopedRunContinuationSelection, attachedReviewChoicesReceipt);
        if (!requesterAction) return refuse('admission_unavailable');
        let issued = false;
        const context: ActionExecutorContext = {
            serverId: account.serverId, runtimeAccountId: account.accountId,
            serverIdentityId: account.serverIdentityId,
            surface: opts.surface, authority: opts.authority, actionCaller: opts.actionCaller,
            actionRequestId: opts.actionRequestId, externalActionTarget: opts.externalActionTarget ?? { kind: 'machine', machineId },
            onTransportIssued: () => { issued = true; opts.onTransportIssued?.(); },
            ...(opts.externalActionCredential ? { externalActionCredential: opts.externalActionCredential } : {}),
            ...(opts.effectiveCallerPermissionMode !== undefined ? { callerPermissionMode: opts.effectiveCallerPermissionMode } : {}),
            ...(opts.callerInputConstraints ? { callerInputConstraints: opts.callerInputConstraints } : {}),
            ...(opts.workspaceWrites ? { workspaceWrites: opts.workspaceWrites } : {}),
            ...(opts.originSessionId ?? sessionId ? { defaultSessionId: opts.originSessionId ?? sessionId ?? undefined } : {}),
            ...(opts.signal ? { signal: opts.signal } : {}),
        };
        const dispatch = async (input: unknown, context: ActionExecutorContext) => {
            const result = await requesterAction({ actionId, input, context });
            return result && typeof result === 'object' && 'ok' in result && result.ok === true && 'result' in result
                ? result.result : result;
        };
        let result = await dispatch(input, context);
        const carried = readActionFailureEnvelope(result);
        if (carried?.errorCode === 'action_interactive_review_required'
            && actionId === 'execution.run.start' && readRecord(input).intent === 'side_question') {
            // The Machine reviewed this Run, which has different operands from the Session's Side Question.
            const answered = await confirmOwnUiRefusal(actionId, input, context, carried, readConfirmationPresenter?.(),
                async (confirmedInput, reviewDigest) => completeActionResult(await dispatch(confirmedInput,
                    bindPresentUserActionConfirmation(actionId, confirmedInput, reissueConfirmedActionRequest(context), reviewDigest))));
            result = answered.ok ? answered.result : answered;
        }
        const refusal = readActionFailureEnvelope(result);
        if (refusal) {
            const projected = projectExecutionRunMachineAdmissionFailure(refusal);
            if (projected !== refusal) return actionId === 'execution.run.start' && !issued ? markRunStartNotIssued(projected) : projected;
        }
        if (actionId === 'execution.run.start' && !issued) return markRunStartNotIssued(result);
        return result;
    };
    /** Whose computer keeps the Run. A page that opens before the computer list reads that one row at its Home. */
    const readDetachedRunMachine = async (opts: NonNullable<ExecutionRunOptions>) => {
        const machineId = account && resolveExactExecutionRunMachineId(null, opts);
        if (!account || !machineId) return null;
        return resolveMachineForActiveServerFromState(storage.getState(), machineId, account)
            ?? (await readActionMachineAtHome(account, machineId, opts.signal)).machine;
    };
    const holdsDetachedWorkKey = async (opts: NonNullable<ExecutionRunOptions>,
        machine?: Awaited<ReturnType<typeof readDetachedRunMachine>>) => {
        if (!account || readForeignMachineRole(machine ?? await readDetachedRunMachine(opts), account.accountId) === undefined) return false;
        const { accountMode, encryption } = await account.resolveAccountEncryption(opts.signal);
        if (accountMode !== 'e2ee') return false;
        const root = await encryption?.copyCurrentAccountContentRoot();
        root?.fill(0);
        return root !== undefined;
    };
    const openDetachedRun = async (actionId: DetachedRequestAction, method: string, request: object,
        opts: NonNullable<ExecutionRunOptions>) => {
        const machine = await readDetachedRunMachine(opts);
        const response = isForeignMachineRestricted(machine, account?.accountId) || machine && await holdsDetachedWorkKey(opts, machine)
            ? await requesterRunAction(actionId, { ...request, sessionId: null }, opts)
            : await callDetachedExecutionRunRpc(method, request, opts);
        const schema = getActionSpec(actionId).outputSchema;
        const parsed = schema && answerReader(schema).safeParse(response);
        return parsed?.success ? parsed.data : response;
    };
    const runActions: UiExecutionRunActionDeps = {
        detachedSessionDelete: ({ input, context }) => withActionAccountRequestSignal(account, context.signal,
            async signal => {
                const opts = { ...readContextRunOptions(context), targetMachineId: input.machineId, signal };
                if (await holdsDetachedWorkKey(opts)) return await requesterRunAction(SESSION_DELETE_ACTION_ID_V1, input, opts);
                return await machineRpcWithServerScope({
                    machineId: input.machineId, method: SESSION_RPC_METHODS.SESSION_DELETE, payload: input,
                    serverId: context.serverId, accountId: context.runtimeAccountId, preferScoped: true,
                    signal, onIssued: context.onTransportIssued,
                });
            }),
        executionRunCheckProtocolV2: (sessionId, requirement, options) => withRunRequestSignal(options, async opts => {
            if (
                !requirement.detachedScope
                && !requirement.startAndWait
                && !requirement.exactInputResults
                && !requirement.runScopedAgentBindings
                && !requirement.secretReferenceOverlay
            ) {
                return { ok: true as const };
            }
            const machineId = resolveExactExecutionRunMachineId(sessionId, opts);
            if (!machineId) return executionRunFailure('execution_run_target_not_selected');
            const capability = await machineCapabilitiesDescribe(
                machineId,
                {
                    serverId: opts?.serverId,
                    ...(scope ? { accountId: scope.accountId } : {}),
                    ...(opts?.signal ? { signal: opts.signal } : {}),
                },
            );
            const support = readExecutionRunProtocolV2Support(capability, requirement, opts?.signal);
            if (!support.ok) {
                if (support.errorCode === 'execution_run_target_unavailable'
                    && !capability.supported && capability.error?.rpcErrorCode === RPC_ERROR_CODES.FORBIDDEN) {
                    return projectExecutionRunMachineAdmissionFailure({
                        ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: RPC_ERROR_CODES.FORBIDDEN,
                        failureCause: capability.error.failureCause,
                    });
                }
                return support;
            }
            return { ok: true as const, exactMachineId: machineId };
        }),
        executionRunStart: (sessionId, request, options) => withRunRequestSignal(options, async opts => {
            const session = sessionId === null ? undefined : storage.getState().sessions[sessionId];
            const usesSessionSelection = session && (request.intent === 'delegate' || request.intent === 'agent')
                && isSessionAccessRecipient(session.access, session.accessLevel);
            const teamRunMachineId = request.teamCredentialBindings?.length && account
                ? resolveExactExecutionRunMachineId(sessionId, opts) : null;
            if (sessionId === null || request.intent === 'side_question' || opts.surface === 'voice' && request.intent === 'voice_agent'
                || !usesSessionSelection && account && teamRunMachineId && isUiAccountActionForeignMachine(account, teamRunMachineId)
                || request.intent === 'review' && await bringsReviewKey(sessionId, opts)
                || !usesSessionSelection && await bringsAccount(sessionId, request, opts)) {
                const { launchOrigin, ...input } = request;
                const response = await requesterRunAction('execution.run.start', { ...input, sessionId,
                    ...(sessionId !== null && isExecutionRunDraftLaunchOriginV1(launchOrigin, sessionId)
                        ? { launchOrigin } : {}),
                }, opts);
                const parsed = ExecutionRunStartResponseAnswerSchema.safeParse(response);
                return parsed.success ? parsed.data : response;
            }
            let issued = false;
            const result = await sessionExecutionRunStart(sessionId, request, {
                usesSessionSelection,
                serverId: opts?.serverId,
                ...(scope ? { scope } : {}),
                ...(opts?.signal ? { signal: opts.signal } : {}),
                onIssued: () => { issued = true; opts?.onTransportIssued?.(); },
                ...(opts?.onStartMachine ? { onStartMachine: opts.onStartMachine } : {}),
                ...(normalizeId(opts?.exactMachineId) ?? normalizeId(opts?.targetMachineId)
                    ? { expectedMachineId: normalizeId(opts?.exactMachineId) ?? normalizeId(opts?.targetMachineId) }
                    : {}),
            });
            return issued ? result : markRunStartNotIssued(result);
        }),
        executionRunList: (sessionId, request, options) => withRunRequestSignal(options, async opts => sessionId === null
            ? await openDetachedRun(EXECUTION_RUN_LIST_ACTION_ID_V1, SESSION_RPC_METHODS.EXECUTION_RUN_LIST, request, opts)
            : await sessionExecutionRunList(sessionId, request, readOptions(opts))),
        executionRunGet: (sessionId, request, options) => withRunRequestSignal(options, async opts => sessionId === null
            ? await openDetachedRun(EXECUTION_RUN_GET_ACTION_ID_V1, SESSION_RPC_METHODS.EXECUTION_RUN_GET, request, opts)
            : await sessionExecutionRunGet(sessionId, request, readOptions(opts))),
        detachedExecutionRunSend: (sessionId, request, options) => withRunRequestSignal(options, async opts => {
            if (sessionId === null) return await requesterRunAction(EXECUTION_RUN_SEND_ACTION_ID_V1, { ...request, sessionId }, opts);
            if (request.resume === true && opts.workDepth === undefined && isPresentUserHostInvocation(opts)
                && await bringsReviewKey(sessionId, opts)) {
                const result = await sessionExecutionRunGet(sessionId,
                    { runId: request.runId, includeLatestToolResult: false }, readOptions(opts));
                const receipt = answerReader(ExecutionRunGetResponseSchema).safeParse(result).data?.startEnvironmentReceipt;
                if (receipt) return await requesterRunAction(EXECUTION_RUN_SEND_ACTION_ID_V1, { ...request, sessionId }, opts, receipt);
            }
            return await sessionExecutionRunSend(sessionId, request, { serverId: opts.serverId, scope, signal: opts.signal });
        }),
        executionRunStop: (sessionId, request, options) => withRunRequestSignal(options, async opts => request.sideQuestion === true
            ? await requesterRunAction('execution.run.stop', { ...request, sessionId }, opts)
            : sessionId === null
                ? await openDetachedRun(EXECUTION_RUN_STOP_ACTION_ID_V1, SESSION_RPC_METHODS.EXECUTION_RUN_STOP, request, opts)
                : await sessionExecutionRunStop(sessionId, request, { serverId: opts?.serverId, ...(scope ? { scope } : {}),
                ...(opts?.onTransportIssued ? { onIssued: opts.onTransportIssued } : {}),
                ...(opts?.signal ? { signal: opts.signal } : {}) })),
        executionRunCancelTurn: (sessionId, request, options) => withRunRequestSignal(options, async opts => {
            const { sideQuestion, ...turn } = request;
            if (sideQuestion === true || sessionId === null && await holdsDetachedWorkKey(opts)) {
                return await requesterRunAction(EXECUTION_RUN_CANCEL_TURN_ACTION_ID_V1, { ...turn, sessionId, sideQuestion }, opts);
            }
            return sessionId === null
                ? await callDetachedExecutionRunRpc(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1, turn, opts)
                : await sessionExecutionRunCancelTurn(sessionId, turn, { serverId: opts?.serverId, ...(scope ? { scope } : {}),
                    ...(opts?.signal ? { signal: opts.signal } : {}) });
        }),
        executionRunEnsure: (sessionId, request, options) => withRunRequestSignal(options, async opts => sessionId === null || opts.surface === 'voice'
            ? await requesterRunAction(EXECUTION_RUN_ENSURE_ACTION_ID_V1, { ...request, sessionId }, opts)
            : await inStartedSession(request.resume === true ? sessionId : null, opts, () => sessionExecutionRunEnsure(sessionId, request, {
                serverId: opts?.serverId, ...(scope ? { scope } : {}), ...(opts?.signal ? { signal: opts.signal } : {}) }))),
        executionRunAction: (sessionId, original, options) => withRunRequestSignal(options, async opts => {
            const newRound = original.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
            const named = takeNamedReviewV1('execution.run.action', original);
            const machineId = sessionId !== null && account && resolveExactExecutionRunMachineId(sessionId, opts);
            const keptByComputer = account && machineId && isUiAccountActionForeignMachineRestricted(account, machineId);
            if (sessionId !== null && isReviewRunStartActionIdV1(original.actionId)
                && await usesRestrictedReviewTurn(sessionId, opts)) {
                if (!named.reviewDiscussionId) return executionRunFailure('review_record_unavailable');
                const result = await sessionExecutionRunGet(sessionId,
                    { runId: original.runId, includeLatestToolResult: false }, readOptions(opts));
                const failure = readActionFailureEnvelope(result);
                if (failure) return failure;
                const run = ExecutionRunGetResponseAnswerSchema.safeParse(result).data?.run;
                if (!run?.reviewChoicesReceipt || run.runId !== original.runId || run.intent !== 'review') {
                    return executionRunFailure('review_record_unavailable');
                }
                return await requesterRunAction(EXECUTION_RUN_ACTION_ACTION_ID_V1,
                    { ...original, sessionId }, opts, undefined, run.reviewChoicesReceipt);
            }
            const guestFollowUp = original.actionId === REVIEW_FOLLOW_UP_ACTION_ID_V1 && named.reviewDiscussionId
                && account && machineId && targetsForeignReviewMachine(account, sessionId, opts)
                && bringsPersonSignInToFullMachineV1({ actionId: 'execution.run.action', input: { ...original, sessionId },
                    accessClass: resolveMachineForActiveServerFromState(storage.getState(), machineId, account)?.accessClass,
                    credential: account.credentialAuthorityKind, authority: opts.authority, caller: opts.actionCaller, surface: opts.surface });
            if (original.actionId === SIDE_QUESTION_PROMOTE_ACTION_ID || (sessionId === null && isReviewRunStartActionIdV1(original.actionId))
                || guestFollowUp || (newRound && sessionId !== null && !keptByComputer && await bringsReviewKey(sessionId, opts))
                || (sessionId === null && await holdsDetachedWorkKey(opts))) {
                return await requesterRunAction(EXECUTION_RUN_ACTION_ACTION_ID_V1, { ...original, sessionId }, opts);
            }
            const request = named.input === original ? original : { ...original, input: readRecord(named.input).input };
            return sessionId === null
                ? await callDetachedExecutionRunRpc(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, request, opts)
                : await inStartedSession(isReviewRunStartActionIdV1(original.actionId) ? sessionId : null, opts,
                    () => sessionExecutionRunAction(sessionId, request, { serverId: opts?.serverId, ...(scope ? { scope } : {}),
                        ...(opts?.signal ? { signal: opts.signal } : {}) }));
        }),
        executionRunPermissionRespond: async (request, context) => {
            const machineId = resolveExactExecutionRunMachineId(null, {
                targetMachineId: context.executionRunTargetMachineId,
                originSessionId: context.defaultSessionId,
                serverId: context.serverId,
            });
            if (!machineId) return executionRunFailure('execution_run_target_not_selected');
            const opts = { ...readContextRunOptions(context), targetMachineId: machineId, originSessionId: context.defaultSessionId };
            if (await holdsDetachedWorkKey(opts)) {
                return await requesterRunAction(EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, request, opts);
            }
            return await withActionAccountRequestSignal(account, context.signal, signal => machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
                payload: request,
                serverId: context.serverId,
                accountId: context.runtimeAccountId,
                preferScoped: true,
                signal,
                onIssued: context.onTransportIssued,
            }));
        },
        executionRunWait: (sessionId, request, options) => withRunRequestSignal(options, async opts => sessionId === null
            ? await openDetachedRun(EXECUTION_RUN_WAIT_ACTION_ID_V1, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, request, opts)
            : await sessionExecutionRunWait(sessionId, request, readOptions(opts))),
    };
    const canOpenCrewRunOnRequesterDevice = (sessionId: string, context: ActionExecutorContext) =>
        bringsAccount(sessionId, {}, {
            ...readContextRunOptions(context),
            targetMachineId: context.executionRunTargetMachineId,
        });
    const projectPersonCrewRunStart: NonNullable<ActionExecutorDeps['projectPersonCrewRunStart']> = async (input, context) => {
        const sessionId = normalizeId(input.sessionId);
        const row = context.startedCrewRunRow;
        if (!account || !row || !sessionId || context.surface !== 'ui' || !isPresentUserHostInvocation(context)
            || !await canOpenCrewRunOnRequesterDevice(sessionId, context)) return input;
        const role = context.startedCrewRunRole;
        const profileEntries = role ? projectRoleInstructionStackV1(role.instructions) : [];
        const blocks = profileEntries.length === 0 ? [] : (await withUiPromptLibraryArtifactReader(
            reader => resolvePromptStackSystemAppendBlocksV1({
                ...reader, surface: 'coding', profileEntries, signal: context.signal,
                scope: { serverId: account.serverId, accountId: account.accountId },
            }),
            { accountContext: account, signal: context.signal },
        )).blocks;
        const { roleId: _roleId, ...resolvedInput } = input;
        return {
            ...resolvedInput,
            instructions: [...blocks, renderSessionRoleBlockV1({
                source: 'execution_run', role, startedCrewRow: row,
            }), typeof input.instructions === 'string' ? input.instructions : undefined].filter(Boolean).join('\n\n'),
            display: { ...readRecord(input.display), title: row.title },
        };
    };
    const usesRestrictedReviewTurnOnRequesterDevice = (sessionId: string, context: ActionExecutorContext) =>
        usesRestrictedReviewTurn(sessionId, { ...readContextRunOptions(context), targetMachineId: context.executionRunTargetMachineId });
    return { ...runActions, canOpenCrewRunOnRequesterDevice, projectPersonCrewRunStart, usesRestrictedReviewTurnOnRequesterDevice };
}
