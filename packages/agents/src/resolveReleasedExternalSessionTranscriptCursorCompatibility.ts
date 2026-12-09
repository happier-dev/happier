import { isReleasedDaemonIncompatibleCodexTranscriptCursor } from '@happier-dev/protocol/sessions/external/legacyDirectSessionWireSchemasV1';
import { EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1 } from '@happier-dev/protocol/sessions/external/secureRefreshV1';

import { areSameAgentRoutingIdentity } from './agentRoutingIdentity.js';

export function acceptsReleasedExternalSessionTranscriptCursor(input: Readonly<{
  agentId: string;
  cursor?: string | null;
}>): boolean {
  const { agentId, cursor } = input;
  if (!cursor) return true;

  // Released direct-session methods cannot read host-qualified cursors.
  // Codex stream vectors can also persist directly from earlier daemons.
  return !cursor.startsWith(EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1)
    && !(areSameAgentRoutingIdentity(agentId, 'codex') && isReleasedDaemonIncompatibleCodexTranscriptCursor(cursor));
}
