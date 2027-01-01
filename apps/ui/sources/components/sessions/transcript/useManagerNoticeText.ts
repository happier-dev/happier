import type { HostManagerNotice } from '@happier-dev/session-core/messages';
import { useSessionDisplayNameSource } from '@/sync/store/hooks';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { formatManagerNoticeDisplayText } from './userMessageDisplayText';

/**
 * The line that tells a person which Session manages this one now. The name follows the sentence, so Find and
 * copy, which read the sentence from the text owner, keep their positions. Null for every other input.
 */
export function useManagerNoticeText(notice: HostManagerNotice | null, serverId?: string | null): string | null {
    const manager = useSessionDisplayNameSource(notice?.managerSessionId ?? '', serverId);
    if (notice === null) return null;
    const sentence = formatManagerNoticeDisplayText(notice);
    return manager ? `${sentence} · ${getSessionName(manager, serverId)}` : sentence;
}
