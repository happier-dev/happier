import type { DiscardedPendingMessage, PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { resolveSessionImmediateSendActions } from '@/sync/domains/session/control/submitMode';
import { sync } from '@/sync/sync';
import { Modal } from '@/modal';
import { getSessionSendModeTitle } from '@/components/sessions/agentInput/agentInputSendOptions';
import { confirmPrimaryModifierConfirmationBypass } from '@/components/ui/interaction/primaryModifierConfirmationBypass';
import { t } from '@/text';
import { canUseDirectPendingDeliveryActions } from './pendingMessageVisualState';

export function getPendingMaterializingKey(message: Pick<PendingMessage, 'id' | 'localId'>): string {
    return typeof message.localId === 'string' && message.localId.length > 0 ? message.localId : message.id;
}

/** Resubmit the existing durable identity, then remove only a directly committed legacy row. */
export async function sendPendingMessageWithIntent(opts: {
    sessionId: string;
    session: Session | null;
    message: PendingMessage | DiscardedPendingMessage;
    action: 'steer_now' | 'send_now';
    primaryModifier?: boolean;
}): Promise<void> {
    const { message } = opts;
    const discarded = 'discardedAt' in message;
    if (!discarded && !canUseDirectPendingDeliveryActions(message)) return;
    const { sendNowMode, needsResume } = resolveSessionImmediateSendActions(opts);
    const interrupts = opts.action === 'send_now' && sendNowMode === 'interrupt';
    const resumes = opts.action === 'send_now' && needsResume;
    if (interrupts || resumes) {
        if (opts.primaryModifier === true) {
            if (!await confirmPrimaryModifierConfirmationBypass()) return;
        } else {
            if (!await Modal.confirm(
                t(interrupts ? 'session.pendingMessages.sendConfirm.interruptTitle' : 'session.pendingMessages.sendConfirm.title'),
                t(interrupts ? 'session.pendingMessages.sendConfirm.body' : 'session.pendingMessages.sendConfirm.resumeBody'),
                { confirmText: getSessionSendModeTitle(sendNowMode) },
            )) return;
        }
    }
    try {
        const result = await sync.sendPendingMessageNow(opts.sessionId, {
            localId: getPendingMaterializingKey(message), createdAt: message.createdAt, rawRecord: message.rawRecord,
            text: message.text, displayText: message.displayText, deliveryIntent: interrupts ? 'interrupt_and_send' : 'steer_now',
        });
        if (result.type === 'committed' && result.persistence === 'provider_direct' && result.providerAcceptancePending !== true) {
            if (discarded) await sync.deleteDiscardedPendingMessage(opts.sessionId, message.id);
            else await sync.deletePendingMessage(opts.sessionId, message.id);
        }
    } catch (error) {
        Modal.alert(t('common.error'), error instanceof Error ? error.message : t('session.pendingMessages.errors.sendFailed'));
    }
}
