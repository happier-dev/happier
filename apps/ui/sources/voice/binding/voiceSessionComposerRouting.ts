import type { VoiceSessionBinding } from './voiceConversationBindingTypes';
import {
    createVoiceConversationBindingResolver,
    voiceConversationBindingResolver,
} from './VoiceConversationBindingResolver';
import { voiceSessionBindingStore } from './voiceConversationBindingStore';

export type VoiceSessionComposerRouting = { kind: 'adapter_text'; binding: VoiceSessionBinding } | null;

export function resolveVoiceSessionComposerRouting(params: Readonly<{
    conversationSessionId: string;
    store?: typeof voiceSessionBindingStore;
    sessionMetadata?: unknown;
}>): VoiceSessionComposerRouting {
    if (params.store && params.store !== voiceSessionBindingStore) {
        return createVoiceConversationBindingResolver({ store: params.store }).resolveComposerRouting(params);
    }

    return voiceConversationBindingResolver.resolveComposerRouting(params);
}
