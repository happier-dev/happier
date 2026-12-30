import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveVoiceAgentSessionFromState } from '@/voice/agent/voiceAgentRunState';

/** Optional coding context can go stale. A required root can outlive its running Agent. */
export function resolveRetainedVoiceTarget(
    target: SessionAddress | null,
    options?: Readonly<{ allowInactive: boolean }>,
): SessionAddress | null {
    if (!target) return null;
    const session = resolveVoiceAgentSessionFromState(target);
    return session?.archivedAt != null || (!options?.allowInactive && session?.active === false) ? null : target;
}
