import { statSync } from 'node:fs';

import { logger } from '@/ui/logger';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';
import { resolveAgyLaunchProfileDir } from './agyAcpLaunch';
import { agyConversationDatabasePath } from './agyConversationStore';

/** CORTEX_STEP_TYPE_ERROR_MESSAGE: the step agy appends to a conversation when a turn fails. */
const ERROR_STEP_TYPE = 17;
/** CORTEX_STEP_TYPE_USER_INPUT: every prompt, a mid-turn steer included, starts with one. */
const USER_INPUT_STEP_TYPE = 14;
/** CORTEX_STEP_TYPE_PLANNER_RESPONSE: the model answered (and the turn went on past any earlier error). */
const PLANNER_RESPONSE_STEP_TYPE = 15;

function decodePayload(payload: unknown): string | null {
  if (payload instanceof Uint8Array) return new TextDecoder().decode(payload);
  return typeof payload === 'string' ? payload : null;
}

export type AgyTurnErrorRecord = { kind: 'recorded'; message: string } | { kind: 'unreadable' } | null;

/**
 * The error agy recorded for the conversation's last turn, read-only from its own CLI store
 * (`<profile>/antigravity-cli/conversations/<id>.db`, table `steps`, observed on agy 1.5.x).
 * The recorded error carries what the one-line ACP failure chunk drops: the Google API error
 * body with its ErrorInfo reason, reset fields and verification link. Every prompt starts with the
 * user's input step; the failure is the last error step after it that no model answer followed. Other
 * bookkeeping steps may follow the error (observed: a 404 error step followed by step type 101).
 */
export function readAgyTurnErrorRecord(processEnv: NodeJS.ProcessEnv, conversationId: string | null): AgyTurnErrorRecord {
  if (!conversationId) return null;
  try {
    // The profile the session's agy ran in: a connected account's own profile, else the machine profile.
    const path = agyConversationDatabasePath(resolveAgyLaunchProfileDir(processEnv), conversationId);
    if (!path) return null;
    // A missing file is normal before agy records the conversation. Other stat errors mean the store is unreadable.
    if (!statSync(path, { throwIfNoEntry: false })) return null;
    const database = openSqliteDatabaseSync(path, { readOnly: true });
    try {
      const row = database.prepare(`SELECT step_type AS type, step_payload AS payload FROM steps
        WHERE idx > (SELECT coalesce(max(idx), -1) FROM steps WHERE step_type = ?) AND step_type IN (?, ?)
        ORDER BY idx DESC LIMIT 1`).get(USER_INPUT_STEP_TYPE, ERROR_STEP_TYPE, PLANNER_RESPONSE_STEP_TYPE) as
        { type?: unknown; payload?: unknown } | undefined;
      const message = row?.type === ERROR_STEP_TYPE ? decodePayload(row.payload) : null;
      return message ? { kind: 'recorded', message } : null;
    } finally {
      database.close();
    }
  } catch (error) {
    logger.warn('[agy] Could not read the failed turn from the conversation store', error);
    return { kind: 'unreadable' };
  }
}
