/** @moduleRealm daemon */
import { createHash } from 'node:crypto';
import type { AgentExternalSessionTranscriptItem } from '../../externalSessions.js';

/** Preserve the released prefix digest over ordered, newline-delimited transcript items. */
export function hashExternalSessionTranscriptPrefix(
  count: number,
  itemAt: (index: number) => AgentExternalSessionTranscriptItem,
): string {
  const hash = createHash('sha256');
  for (let index = 0; index < count; index++) {
    hash.update(JSON.stringify(itemAt(index))).update('\n');
  }
  return hash.digest('base64url');
}
