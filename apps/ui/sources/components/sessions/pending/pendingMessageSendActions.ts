import { router } from 'expo-router';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { canSteerUserMessageNow } from '@/sync/domains/session/control/submitMode';
import { isSessionRuntimeRunning, projectUiSessionRuntimeAwareness } from '@/sync/domains/session/attention/runtimePresentation';
import { readLatestLocalOutboundPendingUserMessageAt } from '@/sync/domains/messages/outgoingUserMessageActivity';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { presentMachineAgentStartRefusal } from '@/components/machines/agents/presentMachineAgentStartRefusal';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { resolveSessionActionDefaultBackendTitle } from '@/sync/domains/session/resolveSessionActionDefaultBackendTitle';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { storage } from '@/sync/domains/state/storage';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { Modal } from '@/modal';
import { confirmPrimaryModifierConfirmationBypass } from '@/components/ui/interaction/primaryModifierConfirmationBypass';
import { t } from '@/text';
import { canUseDirectPendingDeliveryActions, type PendingMessagesPresentation } from './pendingMessageVisualState';

export function getPendingMaterializingKey(message: Pick<PendingMessage, 'id' | 'localId'>): string {
    return typeof message.localId === 'string' && message.localId.length > 0 ? message.localId : message.id;
}

export function getPendingMessageSendPresentation(session: Session | null) {
    const canSteerNow = canSteerUserMessageNow({ session });
    const { backgroundActive, working } = derivePendingMessagesRuntimePresentation(session);
    const running = session !== null && isSessionRuntimeRunning(session);
    return {
        sendNowActionLabel: canSteerNow ? t('session.pendingMessages.actions.sendNowInterrupt')
            : backgroundActive ? t('session.pendingMessages.actions.sendToAgentNow') : t('session.pendingMessages.actions.sendNow'),
        sendNowConfirmationTitle: canSteerNow ? t('session.pendingMessages.sendConfirm.interruptTitle')
            : backgroundActive ? t('session.pendingMessages.sendConfirm.backgroundTitle') : t('session.pendingMessages.sendConfirm.title'),
        // A confirmation names what the send changes: a resume, background work, or the running turn. A running
        // Session with no turn and no background work loses nothing, so it sends without asking (`null`).
        sendNowConfirmationBody: !running ? t('session.pendingMessages.sendConfirm.resumeBody')
            : backgroundActive ? t('session.pendingMessages.sendConfirm.backgroundBody')
                : working ? t('session.pendingMessages.sendConfirm.body') : null,
    };
}

/** A refused Send now says what a refused Resume says: both ask the same Machine to start the same Agent. */
function presentSendNowFailure(
    session: Session | null,
    serverId: string | undefined,
    failure: Extract<Awaited<ReturnType<ReturnType<typeof createDefaultActionExecutor>['execute']>>, { ok: false }>,
): void {
    const presentation = resolveResumeFailurePresentation({ errorCode: failure.errorCode, errorMessage: failure.error,
        details: failure.details, failureCause: failure.failureCause }, t('session.pendingMessages.errors.sendFailed'));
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
        // A Machine this person cannot open, or an embedded frame, has nowhere to lead.
        setupTarget: machine && machineServerId && !isEmbedWindowContext() ? { machineId: machine.id, serverId: machineServerId } : null,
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
    deliveryIntent: 'steer_now' | 'interrupt_and_send';
    primaryModifier?: boolean;
}): Promise<void> {
    const { message } = opts;
    if (opts.isCurrent?.() === false) return;
    if (!canUseDirectPendingDeliveryActions(message, undefined, opts.session)) return;
    if (opts.deliveryIntent === 'interrupt_and_send') {
        const presentation = getPendingMessageSendPresentation(opts.session);
        if (presentation.sendNowConfirmationBody !== null) {
            const confirmed = opts.primaryModifier
                ? await confirmPrimaryModifierConfirmationBypass()
                : await Modal.confirm(presentation.sendNowConfirmationTitle, presentation.sendNowConfirmationBody,
                    { confirmText: presentation.sendNowActionLabel });
            if (!confirmed) return;
        }
    }
    if (opts.isCurrent?.() === false) return;
    try {
        const result = await opts.executor.execute('session.pending.sendNow', {
            sessionId: opts.sessionId, localId: getPendingMaterializingKey(message), serverId: opts.serverId,
            ...(message.recipient ? { targetExecutionRunId: message.recipient.runId } : {}),
            deliveryIntent: opts.deliveryIntent,
        }, { surface: 'ui', authority: 'present_user', defaultSessionId: opts.sessionId,
            serverId: opts.serverId, expectedAccountId: opts.expectedAccountId });
        if (!result.ok && !isActionApprovalDeclinedErrorCode(result.errorCode)) presentSendNowFailure(opts.session, opts.serverId, result);
    } catch (error) {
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

