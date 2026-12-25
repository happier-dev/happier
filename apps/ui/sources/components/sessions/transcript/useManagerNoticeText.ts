import { readManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { useSessionDisplayNameSource } from '@/sync/store/hooks';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { readManagerNoticeDisplayText } from './userMessageDisplayText';

/**
 * The line that tells a person which Session manages this one now. The name follows the sentence, so Find and
 * copy, which read the sentence from the text owner, keep their positions. Null for every other input.
 */
export function useManagerNoticeText(localId: string | null | undefined, serverId?: string | null): string | null {
    const manager = useSessionDisplayNameSource(readManagerNoticeLocalId(localId)?.managerSessionId ?? '', serverId);
    const sentence = readManagerNoticeDisplayText(localId);
    return sentence !== null && manager ? `${sentence} · ${getSessionName(manager, serverId)}` : sentence;
}
