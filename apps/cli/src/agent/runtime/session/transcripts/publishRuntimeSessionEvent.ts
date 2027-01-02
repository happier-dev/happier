import { commitSessionAllowedActionEvent } from '@happier-dev/agent-session-host/publishRuntimeSessionEvent';
import type { RuntimeTranscriptProjectionSession } from '@happier-dev/agent-session-host/runtimeTranscriptCommit';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { logger } from '@/ui/logger';

export { commitRuntimeSessionEvent, commitSessionAllowedActionEvent, publishRuntimeSessionEvent } from '@happier-dev/agent-session-host/publishRuntimeSessionEvent';

export function createSessionAllowedActionHistory(
  session: RuntimeTranscriptProjectionSession,
  describeToolInput?: true,
): NonNullable<ActionExecutorContext['sessionAllowedActionHistory']> {
  return {
    sessionId: session.sessionId,
    ...(describeToolInput ? { describeToolInput } : {}),
    async commit(invocationId, event) {
      try {
        await commitSessionAllowedActionEvent({ session, agentId: 'happier', invocationId, event });
      } catch {
        logger.warn('[session] A Session history entry could not be retained');
      }
    },
  };
}
