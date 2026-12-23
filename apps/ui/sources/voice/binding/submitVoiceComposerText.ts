import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { noteVoiceTurnTyped } from '@/components/voice/surface/voiceActivityFeedExpansionStore';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';
import { getVoiceSessionAttemptId } from '@/voice/session/voiceSessionStore';

import { sendVoiceSessionComposerText } from './sendVoiceSessionComposerText';

export type VoiceComposerSubmission =
    | Readonly<{ status: 'accepted' }>
    | Readonly<{ status: 'rejected'; errorCode?: string }>;

/**
 * One typed turn to a Voice conversation, from any composer: the conversation's own page and the
 * Voice card. Anything but `accepted` keeps the words in the field that sent them.
 */
export async function submitVoiceComposerText(input: Readonly<{
    conversationSessionId: string;
    text: string;
    sessionMetadata?: unknown;
    accountScope: ServerAccountScope;
    isCurrent: () => boolean;
}>): Promise<VoiceComposerSubmission> {
    const attemptId = getVoiceSessionAttemptId();
    if (attemptId) noteVoiceTurnTyped(attemptId);
    const sent = await sendVoiceSessionComposerText({
        conversationSessionId: input.conversationSessionId,
        text: input.text,
        sessionMetadata: input.sessionMetadata,
        getAdapter: (adapterId) => getVoiceAdapterRegistry().get(adapterId),
        visualObservation: {
            accountScope: input.accountScope,
            label: t('computerUse.approval.cropA11y', { target: t('computerUse.presentation.tabFallback') }),
            confirm: ({ source, destination }, signal) => Modal.confirm(
                t('common.share'),
                t('computerUse.picker.description', { agent: destination }),
                {
                    signal,
                    confirmText: t('common.share'),
                    facts: [{ label: t('computerUse.presentation.sourceA11y'), value: source }],
                },
            ),
        },
    });
    if (!input.isCurrent()) return { status: 'rejected' };
    if (!sent.ok) {
        if (sent.reason === 'visual_turn_refused') {
            if (sent.errorCode !== 'observation_not_approved' && sent.errorCode !== 'tool_cancelled') {
                Modal.alert(t('voicePresence.title'), t('common.unavailable'));
            }
            return { status: 'rejected', errorCode: sent.errorCode };
        }
        Modal.alert(t('common.error'), sent.reason === 'send_failed' && sent.message
            ? sent.message : t('errors.voiceServiceUnavailable'));
        return { status: 'rejected' };
    }
    if (sent.disposition === 'pending') return { status: 'rejected' };
    if (sent.disposition === 'ambiguous') {
        Modal.alert(t('common.error'), sent.message ?? t('errors.voiceServiceUnavailable'));
        return { status: 'rejected' };
    }
    return { status: 'accepted' };
}
