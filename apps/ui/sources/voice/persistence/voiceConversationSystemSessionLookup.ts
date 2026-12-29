import { readSystemSessionMetadataFromMetadata } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';
import {
    isVoiceConversationCustodySessionMetadata as isFullVoiceConversationCustodySessionMetadata,
    isLegacyVoiceConversationCustodySessionMetadata,
} from '@happier-dev/protocol/voice/sessionBinding';

import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';

export {
    isVoiceConversationHistorySessionMetadata,
    isVoiceConversationSystemSessionMetadata,
    VOICE_CONVERSATION_SYSTEM_SESSION_KEY,
    VOICE_CONVERSATION_RETIRED_SYSTEM_SESSION_KEY,
    VOICE_CONVERSATION_LEGACY_SYSTEM_SESSION_KEY,
} from '@happier-dev/protocol/voice/sessionBinding';

/**
 * Activity custody includes retired Voice sessions while they still carry
 * actionable or unread state. Retirement prevents reuse; it must not strand
 * permissions or late results already owned by the session.
 */
export function isVoiceConversationCustodySessionMetadata(metadata: unknown): boolean {
    const systemSession = readSystemSessionMetadataFromMetadata({ metadata });
    if (systemSession) return isFullVoiceConversationCustodySessionMetadata(metadata);
    return isLegacyVoiceConversationCustodySessionMetadata(metadata);
}

export function resolveVoiceConversationSessionMetadataFromState(state: any, sessionId: string): unknown {
    return readVoiceSessionOwnerMetadataFromState(state, sessionId);
}

export function shouldRetireLegacyVoiceConversationSession(session: any): boolean {
    if (!session || typeof session !== 'object') return false;
    const metadata = 'metadata' in session ? session.metadata ?? null : session;
    return readExternalSessionLink(metadata) !== null;
}
