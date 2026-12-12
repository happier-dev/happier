import type { VoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';

import { t } from '@/text';

const modeTitleKeys = {
    hosted: 'settingsVoice.pages.conversations.hostedModeTitle',
    local: 'settingsVoice.pages.conversations.localModeTitle',
    external: 'settingsVoice.pages.conversations.externalModeTitle',
    off: 'settingsVoice.mode.off',
} as const satisfies Record<VoiceConversationsMode | 'off', string>;

export function voiceConversationModeLabel(mode: VoiceConversationsMode | 'off'): string {
    return t(modeTitleKeys[mode]);
}
