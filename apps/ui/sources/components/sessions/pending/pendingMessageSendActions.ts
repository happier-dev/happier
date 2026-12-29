import { router } from 'expo-router';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { canSteerUserMessageNow } from '@/sync/domains/session/control/submitMode';
import { isSessionRuntimeRunning, projectUiSessionRuntimeAwareness } from '@/sync/domains/session/attention/runtimePresentation';
import { readLatestLocalOutboundPendingUserMessageAt } from '@/sync/domains/messages/outgoingUserMessageActivity';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { emitSessionResumeRequest } from '@/components/sessions/model/sessionResumeRequests';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { presentMachineAgentStartRefusal } from '@/components/machines/agents/presentMachineAgentStartRefusal';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { resolveSessionActionDefaultBackendTitle } from '@/sync/domains/session/resolveSessionActionDefaultBackendTitle';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { storage } from '@/sync/domains/state/storage';
import { waitForPendingPermissionModeSelection } from '@/sync/domains/permissions/permissionModeApply';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { Modal } from '@/modal';
import { t } from '@/text';
import { canUseDirectPendingDeliveryActions, type PendingMessagesPresentation } from './pendingMessageVisualState';
import { readReplacedMachinePendingActivation } from './resolvePendingActivationBanner';

export function getPendingMaterializingKey(message: Pick<PendingMessage, 'id' | 'localId'>): string {
    return typeof message.localId === 'string' && message.localId.length > 0 ? message.localId : message.id;
}

export function getPendingMessageSendPresentation(session: Session | null, runTurn?: Readonly<{ inFlight: boolean | undefined }>) {
    // The button is the whole warning, so it names an ended turn whether or not the Agent could take the message mid-turn.
    let endsRunningTurn: boolean;
    let backgroundActive = false;
    if (runTurn) {
        endsRunningTurn = runTurn.inFlight === true;
    } else {
        const runtime = derivePendingMessagesRuntimePresentation(session);
        backgroundActive = runtime.backgroundActive;
        endsRunningTurn = canSteerUserMessageNow({ session }) || (runtime.working && session !== null && isSessionRuntimeRunning(session));
    }
    return {
        endsRunningTurn,
        sendNowActionLabel: endsRunningTurn ? t('session.pendingMessages.actions.sendNowInterrupt')
            : backgroundActive ? t('session.pendingMessages.actions.sendToAgentNow') : t('session.pendingMessages.actions.sendNow'),
    };
}

/** A refused Send now says what a refused Resume says: both ask the same Machine to start the same Agent. */
function presentSendNowFailure(
    session: Session | null,
    serverId: string | undefined,
    failure: Extract<Awaited<ReturnType<ReturnType<typeof createDefaultActionExecutor>['execute']>>, { ok: false }>,
): void {
    // Home still holds the message; why the owner's side refused it isn't the visitor's to read.
    if (isEmbedWindowContext()) return Modal.alert(t('session.embedded.nobodyCanAnswer'));
    const presentation = resolveResumeFailurePresentation({ errorCode: failure.errorCode, errorMessage: failure.error,
        details: failure.details, failureCause: failure.failureCause }, t('session.pendingMessages.errors.sendFailed'), null, session);
    if (presentation.kind !== 'agent_setup') {
        Modal.alert(t('common.error'), presentation.kind === 'directory_missing' ? failure.error : presentation.message);
        return;
    }
    const machineId = session ? readSessionOwnerMetadataView(session)?.machineId : null;
    const machineServerId = serverId ?? session?.serverId;
    const machine = machineId ? resolveServerScopedMachine(storage.getState(), machineServerId, machineId) : null;
    const agentId = resolveSessionActionDefaultBackend({ session })?.displayAgentType;
    presentMachineAgentStartRefusal({
        code: presentation.errorCode,
        failureCause: presentation.failureCause,
        agentId,
        agentTitle: resolveSessionActionDefaultBackendTitle({ session, fallbackTitle: agentId ? formatAgentLikeIdForDisplay(agentId) : null }),
        machineName: getMachineSentenceName(machine),
        // A Machine this person cannot open has nowhere to lead.
        setupTarget: machine && machineServerId ? { machineId: machine.id, serverId: machineServerId } : null,
        openSetup: (href) => router.push(admitInternalRouteHref(href)),
    });
}

/** UI presentation for the canonical retained-input Action. */
export async function sendPendingMessageWithIntent(opts: {
    sessionId: string;
    serverId?: string;
    expectedAccountId: string;
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    isCurrent?: () => boolean;
    session: Session | null;
    message: PendingMessage;
    deliveryIntent: 'steer_now' | 'interrupt_and_send' | 'deliver_and_resume';
}): Promise<void> {
    const { message } = opts;
    if (opts.isCurrent?.() === false) return;
    if (!canUseDirectPendingDeliveryActions(message, undefined, opts.session)) return;
    const pendingModeWrite = waitForPendingPermissionModeSelection(opts.sessionId, opts.serverId ?? opts.session?.serverId);
    if (pendingModeWrite && (!(await pendingModeWrite) || opts.isCurrent?.() === false)) return;
    const interrupts = opts.deliveryIntent === 'interrupt_and_send' && getPendingMessageSendPresentation(opts.session).endsRunningTurn;
    const context = { surface: 'ui', authority: 'present_user', defaultSessionId: opts.sessionId,
        serverId: opts.serverId, expectedAccountId: opts.expectedAccountId } as const;
    try {
        const localId = getPendingMaterializingKey(message);
        const homeId = opts.serverId ?? opts.session?.serverId;
        if (opts.deliveryIntent === 'interrupt_and_send' && homeId && !isEmbedWindowContext()
            && message.pendingDeliveryStatus === 'server_queued' && !message.recipient
            && readReplacedMachinePendingActivation(opts.session)?.requestId === localId) {
            await emitSessionResumeRequest(opts.sessionId, homeId, undefined, { heldOriginalLocalId: localId });
            return;
        }
        const result = await opts.executor.execute('session.pending.sendNow', {
            sessionId: opts.sessionId, localId, serverId: opts.serverId,
            ...(message.recipient ? { targetExecutionRunId: message.recipient.runId } : {}),
            deliveryIntent: opts.deliveryIntent,
        }, context);
        if (opts.isCurrent?.() === false || result.ok || isActionApprovalDeclinedErrorCode(result.errorCode)) return;
        if (isEmbedWindowContext() || readRecord(result.details).pendingDeliveryAlreadyUnderway !== true) {
            presentSendNowFailure(opts.session, opts.serverId, result);
            return;
        }
        if (!interrupts) return;
        const stop = await Modal.confirm(
            t('session.pendingMessages.deliveryAlreadyUnderway.title'),
            t('session.pendingMessages.deliveryAlreadyUnderway.body'),
            { cancelText: t('common.ok'), confirmText: t('common.stop'), destructive: true },
        );
        if (stop && opts.isCurrent?.() !== false) {
            requireActionSuccess(await opts.executor.execute('session.turn.cancel', { sessionId: opts.sessionId }, context));
        }
    } catch (error) {
        if (opts.isCurrent?.() === false) return;
        Modal.alert(t('common.error'), error instanceof Error ? error.message : t('session.pendingMessages.errors.sendFailed'));
    }
}

export function derivePendingMessagesRuntimePresentation(
    session: Session | null,
    pendingMessages: ReadonlyArray<PendingMessage> = [],
    queueContext?: Pick<PendingMessagesPresentation, 'latestLocalOutboundPendingUserMessageAt'>,
) {
    return projectUiSessionRuntimeAwareness({
        id: session?.id,
        serverId: session?.serverId,
        active: session?.active,
        activeAt: session?.activeAt,
        presence: session?.presence,
        thinking: session?.thinking,
        thinkingAt: session?.thinkingAt,
        optimisticThinkingAt: session?.optimisticThinkingAt ?? (queueContext
            ? queueContext.latestLocalOutboundPendingUserMessageAt : readLatestLocalOutboundPendingUserMessageAt(pendingMessages)),
        hasPendingUserMessages: (session?.pendingCount ?? pendingMessages.length) > 0,
        latestTurnStatus: session?.latestTurnStatus ?? null,
        latestTurnStatusObservedAt: session?.latestTurnStatusObservedAt ?? null,
        runtimeActivityState: session?.runtimeActivityState ?? null,
        runtimeActivityActiveCount: session?.runtimeActivityActiveCount ?? null,
        runtimeActivityObservedAt: session?.runtimeActivityObservedAt ?? null,
        runtimeActivityRevision: session?.runtimeActivityRevision ?? null,
        meaningfulActivityAt: session?.meaningfulActivityAt ?? null,
        lastRuntimeIssue: session?.lastRuntimeIssue ?? null,
    });
}

