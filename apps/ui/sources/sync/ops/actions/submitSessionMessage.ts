import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readSessionOwnLeveledSettingV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readWorkStartPreferencesV1, resolveWorkStartPreferencesV1, WORK_START_SETTING_IDS } from '@happier-dev/protocol/sessions/workStartPreferencesV1';
import { projectStoredAccountLeveledSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { randomUUID } from '@/platform/randomUUID';
import { showSentMessage, settleSentMessageRow, type SentMessageAddress } from '@/sync/domains/messages/sentMessageRow';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { canSessionInputShowOptimisticThinking } from '@/sync/domains/session/input/sessionMessageSendEligibility';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readRetainedAccountSettingsRaw } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { markManagedSessionDefaultsUnavailable, readManagedSessionDefaultsContext, readSessionManagedDefaultsTeamSelection } from '@/sync/ops/teams/managedSessionDefaults';
import { readSessionAcceptedWorkspaceRef, readSessionCheckoutLookup } from '@/sync/domains/session/sessionAcceptedWorkspace';
import { withActionAccountRequestSignal } from './actionAccountContext';
import { readProjectSessionDefaultsForSend, selectProjectSessionDefaults } from './projectSessionDefaultsObservation';
import { createFrontDoorActionExecute, requireActionSuccess } from './frontDoorRuntimeActionExecutor';
import { completeActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildExistingSessionMessageActionInput } from '@happier-dev/protocol/sessions/authoring/existingSessionActionInputs';
import { normalizeParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { readSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, hasRawComposerAttachmentSelectionV1, hasRawSessionAttachmentSelectionV1, readSessionAttachmentEnvelopeRecordsV1, readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { getSessionComposerDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { buildOutgoingUserTextRecord, withoutComputerHeldModelNote } from '@/sync/domains/messages/outgoingUserMessage';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { HappyError } from '@/utils/errors/errors';
import { projectServerScopedSessionSendMessageResult, SESSION_INPUT_PENDING_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';
import { projectHomeSessionInputReceipt, submitSessionUserMessage } from '@/sync/domains/session/input/submitSessionUserMessage';
import { SESSION_INPUT_ACCOUNT_SCOPE_RETIRED_ERROR_CODE, type DirectMessageSubmitResult, type HomeResumeIntent, type SessionSubmitPort, type SubmitSessionUserMessageOptions, type SubmitSessionUserMessageResult } from '@/sync/domains/session/input/types';
import { storage } from '@/sync/domains/state/storage';
import { subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { projectSessionMessageTarget, readSessionMessageStartDecision, type SessionMessageDelivery } from './sessionMessageDelivery';
import { recordHelperWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readActionSettingsEnablementV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readHeldAccountSettings, resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import type { PendingActivationHoldReasonV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';

/** Home's answer to an Embed's visitor whose message may not start the owner's stopped computer. */
export function isWaitingForPersonRefusal(result: Readonly<{ failureCause?: unknown }>): boolean {
    const cause = result.failureCause;
    return typeof cause === 'object' && cause !== null && 'nativeErrorReason' in cause
        && cause.nativeErrorReason === ('waits_for_person' satisfies PendingActivationHoldReasonV1);
}

/** The admitted domain submit owner chooses mode/interrupt; Home owns every resulting delivery effect. */
function createHomeDeliverySubmitPort(port: SessionSubmitPort, args: Parameters<SessionMessageDelivery>[0],
    delivery: SessionMessageDelivery, onAdmittedStartRefusal: (refusal: ActionExecuteFailure) => void): SessionSubmitPort {
    const send = async (sessionId: string, text: string, displayText: string | undefined,
        messageMeta: Record<string, unknown> | undefined,
        requestedAction: Parameters<SessionMessageDelivery>[0]['requestedAction'], localId?: string | null,
        homeResume?: HomeResumeIntent) => {
        if (!args.authoredInput || !('message' in args.authoredInput)) throw new HappyError('Invalid message input', false, { code: 'invalid_parameters' });
        const sent = readSendReceipt(completeActionResult(await delivery({ ...args, sessionId, message: text,
            displayText, messageMeta: withoutComputerHeldModelNote({ ...args.messageMeta, ...messageMeta }), requestedAction, localId: localId ?? args.localId,
            authoredInput: { ...args.authoredInput, sessionId, message: text,
                messageMeta: withoutComputerHeldModelNote({ ...args.authoredInput.messageMeta, ...messageMeta }), requestedAction,
                ...(localId ? { localId } : {}) },
        }, homeResume, onAdmittedStartRefusal)));
        if (sent.status === 'outcomeUnknown') {
            // The Home was away, but this device kept the message and sends it again by itself. A failure here
            // would leave the text in the composer beside its waiting row.
            const kept = sent.code === SESSION_INPUT_PENDING_CODE && storage.getState().sessionPending[sessionId]?.messages
                .some(row => row.localId === sent.localId && row.source === 'local_outbound' && row.pendingOutboxScope);
            if (kept) return { localId: sent.localId, accepted: false };
            throw new HappyError(sent.code, false, { code: sent.code });
        }
        return sent;
    };
    return { ...port,
        // The Home receipt owns activation; the local Pending wake phase consumes that receipt below.
        shouldDelegatePendingActivationToDaemon: undefined,
        enqueuePendingMessage: async (sessionId, text, displayText, meta, options) => {
            const sent = await send(sessionId, text, displayText, { ...args.messageMeta, ...meta },
                options?.requestedAction ?? args.requestedAction, options?.localId, options?.homeResume);
            return sent;
        },
        sendMessage: async (sessionId, text, displayText, meta, options) => {
            const sent = await send(sessionId, text, displayText, { ...args.messageMeta, ...meta },
                { v: 1, kind: 'send_now' }, options?.localId);
            return { ...sent, persistence: 'pending' };
        },
    };
}

function readSendReceipt(result: ActionExecuteResult) {
    requireActionSuccess(result);
    if (!result.ok) throw new Error('Unreachable Action refusal');
    const sent = SessionMessageSendResultV1Schema.parse(result.result);
    if (sent.status === 'rejected' || sent.status === 'cancelled'
        || (sent.status === 'failed' && sent.code !== 'resume_failed')) {
        throw new HappyError(sent.code, false, { code: sent.code, details: sent,
            ...(sent.status === 'rejected' ? { failureCause: sent.failureCause } : {}) });
    }
    return sent;
}

/** Every message the person sends from the App. What reached a helper stands as a line in its lead's chat too. */
export async function submitUiSessionMessage(port: SessionSubmitPort, options: SubmitSessionUserMessageOptions): Promise<SubmitSessionUserMessageResult> {
    if (options.accountLifetime?.isCurrent() && options.localId && !options.recipient && !options.hostAdmissionOrigin) {
        const { scope } = options.accountLifetime;
        const marker = getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: options.sessionId })
            ?.localSupplement.undeliveredFirstMessage;
        if (marker?.localId === options.localId && marker.taskFirstTurn) {
            const { take } = marker.taskFirstTurn;
            let { structuredInput } = marker.taskFirstTurn;
            if (take) {
                const { addTaskTakeToFirstTurn, finishRetainedTaskTake } = await import('@/sync/ops/sessionDrafts/retainedTaskFirstTurn');
                const result = await finishRetainedTaskTake({
                    scope, sessionId: options.sessionId, take,
                    executor: { execute: createFrontDoorActionExecute() }, signal: options.actionContext?.signal,
                });
                if (!result.ok) return {
                    type: 'rejected', persistence: 'none', wake: { attempted: false, state: 'not_needed' },
                    errorCode: result.errorCode, errorMessage: result.error,
                    ...('failureCause' in result ? { failureCause: result.failureCause } : {}),
                    ...('requestId' in result ? { requestId: result.requestId } : {}),
                    ...('details' in result ? { details: result.details } : {}),
                };
                structuredInput = addTaskTakeToFirstTurn(structuredInput, options.localId, {
                    action: take.binding.action, result: result.result,
                });
            }
            const { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: _composerInput, ...metaOverrides } = options.metaOverrides ?? {};
            options = { ...options, metaOverrides: structuredInput === undefined ? metaOverrides
                : { ...metaOverrides, [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: structuredInput } };
        }
    }
    const result = await sendUiSessionMessageWithThinking(port, options);
    // A message for one of its Runs, or one the App sends by itself, is none the person wrote to this helper.
    if (result.type !== 'send_failed' && result.type !== 'wake_failed' && result.type !== 'rejected'
        && !options.recipient && !options.hostAdmissionOrigin && !isEmbedWindowContext()) {
        recordHelperWorkEvent({ kind: 'wrote', sessionId: options.sessionId, serverId: options.serverId });
    }
    return result;
}

type WorkStartCheckoutState = ReturnType<typeof storage.getState>;

function waitForWorkStartCheckoutRows(snapshot: (state: WorkStartCheckoutState) => ReturnType<typeof readSessionCheckoutLookup>,
    signal?: AbortSignal): Promise<Readonly<{ state: WorkStartCheckoutState; unavailable: boolean }>> {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const cleanup = () => {
            unsubscribe();
            signal?.removeEventListener('abort', abort);
        };
        const abort = () => {
            cleanup();
            reject(signal?.reason);
        };
        const observe = (state: WorkStartCheckoutState) => {
            const lookup = snapshot(state);
            if (lookup === 'reading') return;
            cleanup();
            resolve({ state, unavailable: lookup === 'failed' });
        };
        const unsubscribe = subscribeRegisteredStorageState(observe, { projectAccountRows: true, profileScope: true });
        signal?.addEventListener('abort', abort, { once: true });
        observe(storage.getState());
    });
}

/** The admission consumes the settings for the captured Session Account and Home. */
async function readAuthoredWorkStartPreferences(
    options: SubmitSessionUserMessageOptions,
    scope: ServerAccountScope,
    { rawSettings, signal, onProjectRead, heldOnly }: Readonly<{
        rawSettings?: Readonly<Record<string, unknown>>;
        signal?: AbortSignal;
        onProjectRead?: () => void;
        heldOnly?: true;
    }>,
) {
    signal?.throwIfAborted();
    const { session } = options;
    const metadata = readSessionOwnerMetadataView(session);
    const publishedProject = metadata && (session.projectKey || metadata.workspaceId || metadata.projectId);
    // The admitted start already names the Project while checkout publication is still pending.
    const birthProject = publishedProject ? undefined : readSessionCreationCorrespondence(metadata)?.recipe.projectContext;
    const projectHomeAtBirth = birthProject?.projectRef?.serverId ?? birthProject?.sourceRef?.serverId;
    const linked = publishedProject || (projectHomeAtBirth && areServerProfileIdentifiersEquivalent(projectHomeAtBirth, scope.serverId));
    const lookup = (state: WorkStartCheckoutState) => {
        if (!linked) return 'read';
        const current = areServerAccountScopesEqual(scope, state.profileScope);
        const status = readSessionCheckoutLookup(session, scope, current ? state : { projectAccountRows: null });
        // An away Home can finish an already-open read, but cannot start its bootstrap for a device-kept Send.
        if (status === 'reading' && (!current || heldOnly && state.projectAccountRows?.status !== 'loading')) return 'failed';
        return status;
    };
    const state = storage.getState();
    const checkout = lookup(state);
    if (checkout === 'reading') onProjectRead?.();
    const checkoutRows = checkout === 'reading'
        ? await waitForWorkStartCheckoutRows(lookup, signal)
        : { state, unavailable: checkout === 'failed' };
    signal?.throwIfAborted();
    const workspace = readSessionAcceptedWorkspaceRef(session, scope, checkoutRows.state);
    const projectRef = workspace ? projectWorkspaceRefV1(workspace) : { serverId: scope.serverId, projectKey: session.projectKey };
    const selection = checkoutRows.unavailable ? undefined
        : selectProjectSessionDefaults(projectRef?.serverId, projectRef?.projectKey, workspace?.source?.sourceId);
    if (selection && checkout !== 'reading') onProjectRead?.();
    const { teamId, primaryTeamId, sharedTeamIds } = readSessionManagedDefaultsTeamSelection(session.access);
    const project = selection && await readProjectSessionDefaultsForSend(scope, { ...selection, primaryTeamId, sharedTeamIds },
        heldOnly ? undefined : signal);
    const projectContext = project?.data?.context;
    const raw = rawSettings ?? readRetainedAccountSettingsRaw(scope);
    const read = readManagedSessionDefaultsContext({
        serverId: scope.serverId, memberAccountId: scope.accountId, teamId,
        memberDefaults: raw === undefined ? undefined : { settings: projectStoredAccountLeveledSettingsV1(raw) },
        ...(projectContext ? { context: projectContext } : {}),
    });
    if (read.status === 'unavailable' && read.reason === 'invalid_scope') return undefined;
    const unavailable = checkoutRows.unavailable || selection?.sourceRef ? 'project' : 'personal-project';
    const context = (checkoutRows.unavailable || selection) && !projectContext
        ? markManagedSessionDefaultsUnavailable(read.context, unavailable)
        : read.context;
    // Start is already the person's go-ahead for Big work.
    const includeBigWork = options.callerSurface !== 'plan_output_start';
    const own = WORK_START_SETTING_IDS.flatMap(id => includeBigWork || id !== 'coordinationBigWork'
        ? [[id, readSessionOwnLeveledSettingV1(metadata, id)] as const] : []);
    return resolveWorkStartPreferencesV1({ context, includeBigWork, nearer: (['request', 'bot', 'preset'] as const).map(source => ({
        source, settings: Object.fromEntries(own.flatMap(([id, choice]) => choice?.source === source ? [[id, choice.value]] : [])),
    })) });
}

/** Keep the same authored input and intent through the saved Pending owner when Home did not take custody. */
async function keepComposerSendOnDevice(
    port: SessionSubmitPort,
    options: SubmitSessionUserMessageOptions,
    metaOverrides: Record<string, unknown> | undefined,
    onProjectRead?: () => void,
): Promise<SubmitSessionUserMessageResult | undefined> {
    const { accountLifetime, session, localId, actionContext } = options;
    if (!accountLifetime?.isCurrent() || !localId || options.callerSurface !== 'session_composer'
        || (options.serverId && !areServerProfileIdentifiersEquivalent(options.serverId, accountLifetime.scope.serverId))
        || (session.serverId && !areServerProfileIdentifiersEquivalent(session.serverId, accountLifetime.scope.serverId))
        || options.recipient || options.hostAdmissionOrigin || options.existingDurablePendingMessage
        || options.requestedAction?.kind === 'reset_start' || options.homePictureSubmission || options.homeKeepsMessage
        || session.runtimePlacement?.kind === 'home' || session.archivedAt != null || session.historicalContentReadOnly
        || !hasSessionAgentInputAccess(session)) return;
    if (hasRawSessionAttachmentSelectionV1(metaOverrides) || hasRawComposerAttachmentSelectionV1(metaOverrides)
        || readSessionAttachmentEnvelopeRecordsV1(metaOverrides).length
        || readHappierStructuredInputV1FromMeta(metaOverrides)?.imageInputs?.length) return;

    const context: ActionExecutorContext = {
        ...actionContext, surface: actionContext?.surface ?? 'ui', authority: actionContext?.authority ?? 'present_user',
        actionCaller: actionContext?.actionCaller ?? { kind: 'host' }, defaultSessionId: options.sessionId,
    };
    if (context.surface !== 'ui' || !isPresentUserHostInvocation(context) || context.approvedActionReplay
        || context.externalActionCredential || context.externalActionExecutionAuthorization || context.agentAuthoredContent
        || context.signal?.aborted) return;
    const { scope } = accountLifetime;
    const held = readHeldAccountSettings(scope, { requireSynchronized: true });
    if (!held) return;
    const settings = resolveExecutorActionsSettingsV1(held);
    const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const { enabled } = readActionSettingsEnablementV1(actionId, settings, context);
    if (!enabled) return;
    const spec = getActionSpec(actionId);
    const input = spec.inputSchema.safeParse({ sessionId: options.sessionId, message: options.text, localId,
        ...(metaOverrides?.happierStructuredInputV1 !== undefined ? { structuredInput: metaOverrides.happierStructuredInputV1 } : {}) });
    if (!input.success) return;
    const approval = resolveActionApprovalRouting({ actionId, spec, input: input.data, settings,
        context: { ...context, bypassApprovals: undefined } });
    if (approval.required || approval.uiConfirmationRequired) return;

    const workStartPreferences = await withActionAccountRequestSignal(options, context.signal, signal =>
        readAuthoredWorkStartPreferences(options, scope, { signal, onProjectRead, heldOnly: true }));
    const pendingStartIntent = (sessionId: string, requestedAction: Parameters<SessionMessageDelivery>[0]['requestedAction'],
        homeResume?: HomeResumeIntent) => {
        const target = projectSessionMessageTarget({ session, target: readMachineControlTargetForSession({ ...scope, sessionId }) });
        const { asksForStart, defaultResumeWhenAvailable } = readSessionMessageStartDecision(scope, target, requestedAction, homeResume);
        return defaultResumeWhenAvailable ?? (asksForStart ? true : undefined);
    };
    const pendingPort: SessionSubmitPort = {
        ...port,
        refreshSessionForSubmit: undefined,
        // The saved input carries a deferred start only when the person's Send allows one.
        shouldDelegatePendingActivationToDaemon: async (): Promise<boolean> => true,
        enqueuePendingMessage: (sessionId, text, displayText, meta, enqueueOptions) => {
            const requestedAction = enqueueOptions?.requestedAction ?? { v: 1, kind: 'enqueue' } as const;
            const resumeWhenAvailable = pendingStartIntent(sessionId, requestedAction, enqueueOptions?.homeResume);
            return port.enqueuePendingMessage(sessionId, text, displayText, meta, { ...enqueueOptions, requestedAction, resumeWhenAvailable });
        },
        sendMessage: async (sessionId, text, displayText, meta, sendOptions): Promise<DirectMessageSubmitResult> => {
            const requestedAction = { v: 1, kind: 'send_now' } as const;
            const sent = await port.enqueuePendingMessage(sessionId, text, displayText, meta, {
                ...sendOptions, requestedAction, resumeWhenAvailable: pendingStartIntent(sessionId, requestedAction),
            });
            if (sent?.cancelled) throw new HappyError('PENDING_MESSAGE_CANCELLED', false, { code: 'PENDING_MESSAGE_CANCELLED' });
            if (!sent) return;
            return { localId: sent.localId, persistence: 'pending', providerAcceptancePending: sent.accepted === false };
        },
    };
    const kept = await submitSessionUserMessage(pendingPort, {
        ...options,
        requestRemoteControlAfterPendingEnqueue: false,
        metaOverrides: workStartPreferences ? { ...metaOverrides, workStartPreferencesV1: workStartPreferences } : metaOverrides,
    });
    return kept.persistence === 'none' ? undefined : kept;
}

async function sendUiSessionMessageWithThinking(
    port: SessionSubmitPort,
    options: SubmitSessionUserMessageOptions,
): Promise<SubmitSessionUserMessageResult> {
    const { accountLifetime, sessionId } = options;
    const canMarkThinking = canSessionInputShowOptimisticThinking(options);
    const ownsProjection = () => accountLifetime?.isCurrent() === true
        && areServerAccountScopesEqual(accountLifetime.scope, getActiveServerAccountScope());
    let marked = false;
    let shown: SentMessageAddress | undefined;
    let result: SubmitSessionUserMessageResult | undefined;
    let errorCode: string | undefined;
    try {
        result = await sendUiSessionMessage(port, options, canMarkThinking ? () => {
            if (marked || !ownsProjection()) return;
            marked = true;
            storage.getState().markSessionOptimisticThinking(sessionId);
        } : undefined, scope => {
            const lifetime = accountLifetime ?? captureActiveServerAccountScopeLifetime();
            if (!lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, scope)
                || !areServerAccountScopesEqual(lifetime.scope, getActiveServerAccountScope())) return undefined;
            const localId = options.localId ?? randomUUID();
            const address = { lifetime, sessionId, localId };
            if (showSentMessage(address, { text: options.text, displayText: options.displayText })) shown = address;
            return localId;
        });
        return result;
    } catch (error) {
        errorCode = readActionErrorCodeV1(error) ?? undefined;
        throw error;
    } finally {
        if (shown?.lifetime.isCurrent() && areServerAccountScopesEqual(shown.lifetime.scope, getActiveServerAccountScope())) {
            settleSentMessageRow(shown, isActionOutcomeUnknownErrorCodeV1(result?.errorCode ?? errorCode)
                ? 'unconfirmed' : result !== undefined && result.persistence !== 'none');
        }
        if (marked && result?.type !== 'success' && ownsProjection()) {
            storage.getState().clearSessionOptimisticThinking(sessionId);
        }
    }
}

/** Composer and option-chip Send share Action admission; the incumbent submit owner keeps delivery and draft custody. */
async function sendUiSessionMessage(
    port: SessionSubmitPort,
    options: SubmitSessionUserMessageOptions,
    onActionTransportIssued?: () => void,
    showProjectSend?: (scope: ServerAccountScope) => string | undefined,
): Promise<SubmitSessionUserMessageResult> {
    const embedded = isEmbedWindowContext();
    // The frame hands the message to Home's queue, which keeps it for the Session and asks the owner.
    const keepAtHome = () => {
        const interruptRequested = options.forceImmediate === true || (options.explicitMode ?? options.configuredMode) === 'interrupt';
        return submitSessionUserMessage(port, { ...options, homeKeepsMessage: true, explicitMode: 'server_pending',
            requestedAction: options.requestedAction ?? (interruptRequested ? { v: 1, kind: 'send_now' } : undefined) });
    };
    if (embedded) {
        const { sync } = await import('@/sync/sync');
        const scope = sync.getEmbedSessionRequestContext();
        if (!scope?.isCurrent() || scope.sessionId !== options.sessionId) {
            return { type: 'rejected', persistence: 'none', errorCode: SESSION_INPUT_ACCOUNT_SCOPE_RETIRED_ERROR_CODE,
                wake: { attempted: false, state: 'not_needed' } };
        }
        if (options.homeKeepsMessage && !options.homePictureSubmission) return await keepAtHome();
        if (scope.accountMode !== 'plain' || options.session.encryptionMode !== 'plain') {
            if (options.homePictureSubmission) throw new HappyError('session_input_picture_target_unavailable', false,
                { code: 'session_input_picture_target_unavailable' });
            // Session input carries the frame's Session cipher and child authority.
            // The public Action carrier has no encrypted Session-input body.
            return await submitSessionUserMessage(port, options);
        }
    }
    const surface = options.actionContext?.surface ?? (options.hostAdmissionOrigin === 'voice' ? 'voice' : 'ui');
    let submitted: SubmitSessionUserMessageResult | undefined;
    let localId = options.localId;
    // Free-form message metadata is separate from the Account's admission-time decision.
    const { workStartPreferencesV1: _callerWorkStartPreferences, ...callerMeta } = options.metaOverrides ?? {};
    const metaOverrides = options.metaOverrides === undefined ? undefined : callerMeta;
    const execute = createFrontDoorActionExecute(undefined, {
        ...(options.homePictureSubmission?.drafts.length ? { sessionMessageComposerSubmission: {
            sourceComposerRef: { kind: 'session' as const, sessionId: options.sessionId },
            isCurrent: () => options.accountLifetime?.isCurrent() === true,
            homePictureSubmission: options.homePictureSubmission,
        } } : {}),
        sessionMessageAuthoringInput: async (settings, admission, signal) => {
            const accountSettings = settings ?? options.resumeCapabilityOptions.accountSettings;
            const workStartPreferences = !embedded && !options.recipient && !options.hostAdmissionOrigin && admission
                ? await withActionAccountRequestSignal(options, signal, readSignal =>
                    readAuthoredWorkStartPreferences(options, admission.scope, {
                        rawSettings: admission.rawSettings, signal: readSignal,
                        onProjectRead: () => { localId = showProjectSend?.(admission.scope) ?? localId; },
                    })) : undefined;
            const record = buildOutgoingUserTextRecord({ text: options.text, displayText: options.displayText,
                session: options.session, permissionMode: options.session.permissionMode ?? 'default',
                modelMode: options.session.modelMode, agentId: readSessionPresentationAgentId(options.session),
                settings: accountSettings ?? {},
                metaOverrides: workStartPreferences ? { ...metaOverrides, workStartPreferencesV1: workStartPreferences } : metaOverrides,
                allowedModels: options.allowedModels, allowedPermissionModes: options.allowedPermissionModes,
                inheritSessionExecutionOptions: options.inheritSessionExecutionOptions,
                ...(options.hostAdmissionOrigin ? { hostAdmissionOrigin: options.hostAdmissionOrigin } : {}) });
            const selection = readSessionMessageModelSelectionV1(record.meta);
            if (selection.status === 'invalid') throw new HappyError('Invalid model selection', false, { code: 'invalid_parameters' });
            const input = buildExistingSessionMessageActionInput({
                sessionId: options.sessionId, message: options.text,
                messageMeta: record.meta,
                ...(selection.status === 'valid' ? { modelSelection: selection.selection }
                    : typeof record.meta?.model === 'string' || record.meta?.model === null ? { modelOverride: record.meta.model } : {}),
                ...(localId ? { localId } : {}),
                ...(options.recipient ? { recipient: normalizeParticipantRecipientRoutingIdentityV1(options.recipient) } : {}),
                ...(options.requestedAction ? { requestedAction: options.requestedAction } : {}),
            });
            const structuredInput = options.metaOverrides?.happierStructuredInputV1;
            return structuredInput === undefined ? input : { ...input, structuredInput };
        },
        sessionSendMessage: async (args, delivery) => {
            const { permissionModeOverride, context } = args;
            let startRefusal: ActionExecuteFailure | undefined;
            // The Action receipt carries custody. The local composer also needs the start refusal for recovery and diagnostics.
            const submitPort = delivery ? createHomeDeliverySubmitPort(port, args, delivery, refusal => {
                startRefusal = refusal;
            }) : port;
            const admittedWorkStartPreferences = readWorkStartPreferencesV1(args.messageMeta);
            submitted = await submitSessionUserMessage(submitPort, { ...options, localId, actionContext: context,
                metaOverrides: {
                    ...metaOverrides,
                    ...(permissionModeOverride ? { permissionMode: permissionModeOverride } : {}),
                    ...(admittedWorkStartPreferences ? { workStartPreferencesV1: admittedWorkStartPreferences } : {}),
                },
            });
            if (submitted.type === 'wake_failed' && startRefusal) {
                submitted = {
                    ...submitted,
                    ...(startRefusal.details !== undefined ? { details: startRefusal.details } : {}),
                    ...(startRefusal.failureCause !== undefined ? { failureCause: startRefusal.failureCause } : {}),
                };
            }
            if (submitted.wakeFailureReceipt) return submitted.wakeFailureReceipt;
            if (submitted.type === 'send_failed' || submitted.type === 'wake_failed' || submitted.type === 'rejected') {
                throw new HappyError(submitted.errorMessage ?? submitted.type, false, {
                    code: submitted.errorCode ?? submitted.type, details: submitted.details,
                    failureCause: submitted.failureCause, requestId: submitted.requestId,
                });
            }
            return projectServerScopedSessionSendMessageResult({ ok: true, ack: {
                localId: submitted.localId,
                accepted: submitted.type === 'success' && submitted.providerAcceptancePending !== true,
            } });
        },
    });
    const structuredInput = options.metaOverrides?.happierStructuredInputV1;
    const serverId = options.serverId ?? options.accountLifetime?.scope.serverId;
    const execution = await execute('session.message.send', {
        sessionId: options.sessionId,
        message: options.text,
        ...(structuredInput !== undefined ? { structuredInput } : {}),
    }, { ...options.actionContext, surface, defaultSessionId: options.sessionId,
        ...(serverId ? { serverId } : {}),
        ...(options.accountLifetime ? { expectedAccountId: options.accountLifetime.scope.accountId } : {}),
        ...(onActionTransportIssued ? { onTransportIssued: () => {
            onActionTransportIssued();
            options.actionContext?.onTransportIssued?.();
        } } : {}),
    });
    const failedBeforeHandoff = submitted
        ? submitted.persistence === 'none' && submitted.errorCode === 'server_unreachable'
        : !execution.ok && execution.errorCode === 'server_unreachable';
    if (!embedded && failedBeforeHandoff) {
        const kept = await keepComposerSendOnDevice(port, { ...options, localId }, metaOverrides, () => {
            if (options.accountLifetime) showProjectSend?.(options.accountLifetime.scope);
        });
        if (kept) return kept;
    }
    // An admitted local effect retains the submit owner's failure/custody result.
    // Admission refusals still throw below because no local effect ran.
    if (submitted && (submitted.type === 'send_failed' || submitted.type === 'wake_failed' || submitted.type === 'rejected')) return submitted;
    if (embedded && !options.homePictureSubmission && !execution.ok && isWaitingForPersonRefusal(execution)) {
        // Nothing is starting, whatever an earlier resume announced.
        storage.getState().clearSessionResuming(options.sessionId);
        return await keepAtHome();
    }
    const sent = readSendReceipt(execution);
    if (submitted) return submitted;
    // API-token clients receive the canonical remote receipt; their callback
    // clears the exact captured draft just as the local submit owner does.
    if (sent.status === 'outcomeUnknown') return { type: 'rejected', persistence: 'none', errorCode: sent.code,
        errorMessage: sent.code, wake: { attempted: false, state: 'not_needed' } };
    options.onOutboundHandoff?.({ persistence: 'pending', localId: sent.localId });
    const projectedReceipt = projectHomeSessionInputReceipt(sent, sent.localId);
    if (projectedReceipt) return projectedReceipt;
    return { type: 'success', persistence: 'pending', localId: sent.localId,
        wake: { attempted: false, state: 'not_needed' } };
}
