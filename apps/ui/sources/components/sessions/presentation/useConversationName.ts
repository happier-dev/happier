import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionDisplayNameSource } from '@/sync/store/hooks';
import { getSessionName } from '@/utils/sessions/sessionUtils';

/** The name of a conversation a row mentions, or null while this device doesn't know it or may not show it. */
export function useConversationName(serverId: string, sessionId: string | null | undefined): string | null {
    const source = useSessionDisplayNameSource(sessionId ?? '', serverId);
    const isVisible = useSessionRecordingVisibility(Boolean(sessionId));
    return sessionId && source && isVisible({ sessionId, serverId }) ? getSessionName(source) : null;
}
