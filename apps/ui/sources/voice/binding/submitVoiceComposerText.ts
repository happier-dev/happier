import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { t } from '@/text';
import { noteVoiceTurnTyped } from '@/components/voice/surface/voiceActivityFeedExpansionStore';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';
import { getVoiceSessionAttemptId, getVoiceSessionPresentedAttemptId } from '@/voice/session/voiceSessionStore';
import { getVoiceConversationRuntimeSnapshot } from '@/voice/runtime/machine/voiceConversationRuntimeStore';
import { resolveVoiceMachineErrorTranslationKey, VOICE_MACHINE_ERROR_TRANSLATION_KEYS } from '@/voice/runtime/machine/voiceMachineErrorCopy';
import { translateVoiceReadiness } from '@/voice/settings/panels/voiceProviderReadinessPresentation';

import { sendVoiceSessionComposerText, type DirectVoicePending } from './sendVoiceSessionComposerText';

type VoiceComposerAccepted = Readonly<{ status: 'accepted'; pending?: Readonly<{ target: SessionAddress; localId: string; wakeFailureMessage?: string }> }>;
export type VoiceComposerSubmission =
    | VoiceComposerAccepted
    | Readonly<{ status: 'rejected'; errorCode?: string; message?: string }>;

function presentDirectPending(sent: DirectVoicePending): VoiceComposerAccepted {
    const receipt = sent.wakeFailureReceipt;
    const fallback = t('session.resumeFailed');
    const failure = receipt && resolveResumeFailurePresentation({
        errorCode: receipt.code, errorDetail: receipt.errorDetail,
    }, fallback);
    return { status: 'accepted', pending: {
        target: sent.directPendingTarget, localId: sent.localId,
        ...(failure ? { wakeFailureMessage: 'message' in failure ? failure.message : fallback } : {}),
    } };
}

/**
 * One typed turn to a Voice conversation, from any composer: the conversation's own page and the
 * Voice card. Anything but `accepted` keeps the words in the field that sent them.
 */
export async function submitVoiceComposerText(input: Readonly<{
    conversationSessionId?: string;
    expectedAttemptId?: string;
    text: string;
    sessionMetadata?: unknown;
    accountScope: ServerAccountScope;
    isCurrent: () => boolean;
    onAcceptedLater?: (result: VoiceComposerAccepted) => void;
}>): Promise<VoiceComposerSubmission> {
    const attemptId = getVoiceSessionAttemptId();
    if (input.expectedAttemptId && input.expectedAttemptId !== attemptId) {
        return { status: 'rejected', message: t('voicePresence.typedNotSent') };
    }
    if (attemptId) noteVoiceTurnTyped(attemptId);
    const sent = await sendVoiceSessionComposerText({
        conversationSessionId: input.conversationSessionId,
        text: input.text,
        sessionMetadata: input.sessionMetadata,
        getAdapter: (adapterId) => getVoiceAdapterRegistry().get(adapterId),
        onDirectAcceptedLater: result => {
            if (input.isCurrent()) input.onAcceptedLater?.(
                'directPendingTarget' in result ? presentDirectPending(result) : { status: 'accepted' },
            );
        },
        visualObservation: {
            accountScope: input.accountScope,
            label: t('computerUse.approval.cropA11y', { target: t('computerUse.presentation.tabFallback') }),
        },
    });
    if (!input.isCurrent()) return { status: 'rejected' };
    if (!sent.ok) {
        if (sent.reason === 'direct_turn_refused' && sent.errorCode) {
            const errorCode = !isActionOutcomeUnknownErrorCodeV1(sent.errorCode)
                && attemptId && attemptId === getVoiceSessionPresentedAttemptId()
                && getVoiceConversationRuntimeSnapshot().error?.reason === 'machine_offline'
                ? 'machine_offline' : sent.errorCode;
            return { status: 'rejected', errorCode,
                message: translateVoiceReadiness(resolveVoiceMachineErrorTranslationKey('provider_error', errorCode)) };
        }
        if (sent.reason === 'visual_turn_refused') {
            return { status: 'rejected', errorCode: sent.errorCode, ...(sent.errorCode === 'tool_cancelled' ? {}
                : { message: translateVoiceReadiness(resolveVoiceMachineErrorTranslationKey('provider_error', sent.errorCode)) }) };
        }
        const cause = 'errorCode' in sent && sent.errorCode
            ? resolveVoiceMachineErrorTranslationKey('provider_error', sent.errorCode) : null;
        return { status: 'rejected', message: cause && cause !== VOICE_MACHINE_ERROR_TRANSLATION_KEYS.provider_error
            ? translateVoiceReadiness(cause) : t('voicePresence.typedNotSent') };
    }
    if (sent.disposition === 'pending') return { status: 'rejected', message: t('session.pendingActivation.queued.title') };
    if (sent.disposition === 'ambiguous') {
        return { status: 'rejected', message: sent.message ?? t('errors.voiceServiceUnavailable') };
    }
    if ('directPendingTarget' in sent) return presentDirectPending(sent);
    return { status: 'accepted' };
}
