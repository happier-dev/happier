import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createMachinePresenceSummarySource } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import {
    resolveDisplayIdentityForSessionFromState,
    resolveMachineTargetForSessionFromState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { getStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { noteVoiceTurnTyped } from '@/components/voice/surface/voiceActivityFeedExpansionStore';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';
import { getVoiceSessionAttemptId } from '@/voice/session/voiceSessionStore';
import { resolveVoiceMachineErrorTranslationKey } from '@/voice/runtime/machine/voiceMachineErrorCopy';
import { translateVoiceReadiness } from '@/voice/settings/panels/voiceProviderReadinessPresentation';

import { sendVoiceSessionComposerText } from './sendVoiceSessionComposerText';

export type VoiceComposerSubmission =
    | Readonly<{ status: 'accepted' }>
    | Readonly<{ status: 'rejected'; errorCode?: string; message?: string }>;

function isDirectVoiceTargetOffline(target: SessionAddress, accountScope: ServerAccountScope): boolean {
    const store = getStorage();
    const state = store.getState();
    const machineId = resolveMachineTargetForSessionFromState(state, target)?.machineId
        ?? resolveDisplayIdentityForSessionFromState({ state, ...target }).machineId;
    return Boolean(machineId && createMachinePresenceSummarySource(store, target.serverId, machineId, accountScope)
        .getSnapshot().reachability === 'unreachable');
}

/**
 * One typed turn to a Voice conversation, from any composer: the conversation's own page and the
 * Voice card. Anything but `accepted` keeps the words in the field that sent them.
 */
export async function submitVoiceComposerText(input: Readonly<{
    conversationSessionId?: string;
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
        },
    });
    if (!input.isCurrent()) return { status: 'rejected' };
    if (!sent.ok) {
        if (sent.reason === 'direct_turn_refused' && sent.errorCode) {
            const targetRefusal = sent.errorCode === 'target_unavailable'
                || sent.errorCode === 'session_input_target_update_required'
                || sent.errorCode === 'session_input_target_unavailable';
            const reason = targetRefusal && isDirectVoiceTargetOffline(sent.target, input.accountScope)
                ? 'machine_offline' : sent.errorCode;
            return { status: 'rejected', errorCode: sent.errorCode,
                message: translateVoiceReadiness(resolveVoiceMachineErrorTranslationKey('provider_error', reason, sent.details)) };
        }
        if (sent.reason === 'visual_turn_refused') {
            return { status: 'rejected', errorCode: sent.errorCode, ...(sent.errorCode === 'tool_cancelled' ? {}
                : { message: translateVoiceReadiness(resolveVoiceMachineErrorTranslationKey('provider_error', sent.errorCode)) }) };
        }
        return { status: 'rejected', message: sent.reason === 'send_failed' && sent.message
            ? sent.message : t('errors.voiceServiceUnavailable') };
    }
    if (sent.disposition === 'pending') return { status: 'rejected', message: t('session.pendingActivation.queued.title') };
    if (sent.disposition === 'ambiguous') {
        return { status: 'rejected', message: sent.message ?? t('errors.voiceServiceUnavailable') };
    }
    return { status: 'accepted' };
}
