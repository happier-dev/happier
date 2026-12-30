import type { VoiceCarrierPreparation } from '@/voice/persistence/voiceConversationSession';
import type { VoiceSessionBinding } from './voiceConversationBindingTypes';
import { voiceSessionBindingStore } from './voiceConversationBindingStore';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';

import { appendVoiceTargetSessionSwitchNote } from './appendVoiceTargetSessionSwitchNote';
import { createVoiceSessionBindingManager } from './voiceConversationBindingManager';
import { ensureVoiceConversationBindingResolution } from './resolveVoiceConversationBindingResolution';
import { voiceConversationBindingResolver } from './VoiceConversationBindingResolver';
import { writeVoiceConversationBindingMetadata } from './voiceConversationBindingMetadata';
import { readVoiceReplayStretch, writeVoiceReplayStretch } from '@/voice/persistence/voiceProviderConversationMetadata';

export const voiceSessionBindingManager = createVoiceSessionBindingManager({
    resolveBinding: ({ adapterId, controlSessionId, requestedTargetSessionId, requestedTargetServerId, continueAtRequestedRoot, signal, conversationSelection, onConversationSelection, onAgentSelection }) =>
        ensureVoiceConversationBindingResolution({
            providerId: adapterId,
            controlSessionId,
            requestedTargetSessionId,
            requestedTargetServerId,
            continueAtRequestedRoot,
            settings: storage.getState().settings,
            signal,
            conversationSelection,
            onConversationSelection,
            onAgentSelection,
        }),
    resolveExistingBindingByConversationSessionId: (conversationSessionId) =>
        voiceConversationBindingResolver.resolveByConversationSessionId({ conversationSessionId }),
    resolveConversationTargeting: (adapterId) =>
        getVoiceAdapterRegistry().get(adapterId)?.conversationTargeting ?? 'route_target',
    persistBinding: async (binding) => {
        await sync.patchSessionMetadataWithRetry(binding.conversationSessionId, metadata => {
            const updated = writeVoiceConversationBindingMetadata(metadata, binding);
            const replay = readVoiceReplayStretch(metadata);
            return replay && replay.providerId !== binding.adapterId ? writeVoiceReplayStretch(updated, null) : updated;
        }, { serverId: binding.conversationSessionAddress.serverId });
    },
    appendTargetSwitchNote: appendVoiceTargetSessionSwitchNote,
});

/** Attempt facts are consumed once; a later Start must reconcile the retained carrier. */
export function takeVoiceCarrierPreparation(controlSessionId: string): VoiceCarrierPreparation | undefined {
    const binding = voiceSessionBindingStore.getState().getByControlSessionId(controlSessionId) as
        (VoiceSessionBinding & { carrierPreparation?: VoiceCarrierPreparation }) | null;
    const preparation = binding?.carrierPreparation;
    if (binding) delete binding.carrierPreparation;
    return preparation;
}
