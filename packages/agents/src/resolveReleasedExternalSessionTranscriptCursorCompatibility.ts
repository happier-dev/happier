import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1 } from '@happier-dev/protocol/sessions/external/secureRefreshV1';

import { normalizeBundledAgentRoutingId } from './agentRoutingIdentity.js';
import { BUNDLED_AGENT_DEFINITIONS_BY_ID } from './generated/bundledAgentDefinitions.js';

const UTF8_DECODER = new TextDecoder();

export function acceptsReleasedExternalSessionTranscriptCursor(input: Readonly<{
  agentId: string;
  cursor?: string | null;
}>): boolean {
  const { agentId, cursor } = input;
  if (!cursor) return true;
  if (cursor.startsWith(EXTERNAL_SESSION_HOST_CURSOR_PREFIX_V1)) return false;

  const rules = BUNDLED_AGENT_DEFINITIONS_BY_ID[normalizeBundledAgentRoutingId(agentId)]
    ?.releasedExternalTranscriptResetCursors;
  if (!rules?.length) return true;

  // Persisted, unqualified stream cursors predate the host's carrier.
  try {
    const decoded: unknown = JSON.parse(UTF8_DECODER.decode(decodeBase64(cursor, 'base64url')));
    if (!decoded || typeof decoded !== 'object' || !('v' in decoded) || !('kind' in decoded)) return true;
    const { v, kind } = decoded;
    return typeof v !== 'number' || !rules.some(rule => rule.kind === kind && rule.versions.includes(v));
  } catch {
    return true;
  }
}
