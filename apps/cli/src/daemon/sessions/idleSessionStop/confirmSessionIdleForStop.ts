import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY } from '@happier-dev/protocol';

import type { Credentials } from '@/persistence';
import { detectSessionTurnActivityFromProjection } from '@/session/query/detectSessionTurnInFlight';
import {
  decryptStoredSessionPayload,
  resolveSessionEncryptionContextFromCredentials,
  resolveSessionStoredContentEncryptionMode,
  tryDecryptSessionMetadata,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById as fetchSessionByIdDefault } from '@/session/transport/http/sessionsHttp';
import { isIdle, summarizeAgentState } from '@/session/transport/socket/sessionSocketAgentState';

/** Stop cancels automatic recovery, so a session still waiting on one must keep running. */
const RECOVERY_STATUSES_KEPT_RUNNING = new Set(['armed', 'waiting', 'checking', 'paused']);

function hasPendingUsageLimitRecovery(credentials: Credentials, row: Readonly<Record<string, unknown>>): boolean {
  const encrypted = typeof row.metadata === 'string' ? row.metadata.trim() : '';
  if (!encrypted) return false;
  let metadata: Record<string, unknown> | null;
  try {
    metadata = tryDecryptSessionMetadata({ credentials, rawSession: row });
  } catch {
    return true;
  }
  if (!metadata) return true;
  const recovery = metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
  if (recovery == null) return false;
  const status = (recovery as { status?: unknown }).status;
  return typeof status !== 'string' || RECOVERY_STATUSES_KEPT_RUNNING.has(status);
}

/**
 * Reads the canonical Session row once and confirms it may be stopped for idleness: active, not
 * archived, no turn in progress, no queued input, no pending permission or user-action request,
 * no pending automatic recovery (Stop would cancel it), and not controlled by a local user.
 * Anything unknown or unreadable keeps the session running.
 */
export async function confirmSessionIdleForStop(params: Readonly<{
  credentials: Credentials;
  sessionId: string;
  fetchSessionById?: typeof fetchSessionByIdDefault;
  /** Daemon-held recoveries that are not persisted in Session metadata (for example throttle retries). */
  hasPendingDaemonRecovery?: (sessionId: string) => boolean;
}>): Promise<boolean> {
  if (params.hasPendingDaemonRecovery?.(params.sessionId)) return false;
  const fetchSessionById = params.fetchSessionById ?? fetchSessionByIdDefault;
  const raw = await fetchSessionById({ token: params.credentials.token, sessionId: params.sessionId });
  if (!raw) return false;
  const row = raw as Readonly<Record<string, unknown>>;
  if (row.active !== true || row.archivedAt != null) return false;
  const activity = detectSessionTurnActivityFromProjection(row);
  if (!activity || activity.turnInFlight) return false;
  if (hasPendingUsageLimitRecovery(params.credentials, row)) return false;
  // A daemon recovery may have started while the row was being read; Stop would cancel it.
  if (params.hasPendingDaemonRecovery?.(params.sessionId)) return false;

  const agentState = typeof row.agentState === 'string' ? row.agentState.trim() : '';
  if (!agentState) return true;
  try {
    const decrypted = decryptStoredSessionPayload({
      mode: resolveSessionStoredContentEncryptionMode(row),
      ctx: resolveSessionEncryptionContextFromCredentials(params.credentials, row),
      value: agentState,
    });
    // An unreadable payload decrypts to null or a non-object; its control state is unknown.
    if (!decrypted || typeof decrypted !== 'object' || Array.isArray(decrypted)) return false;
    // A malformed `requests` or `controlledByUser` would silently summarize as idle, so the
    // control state is treated as unread rather than empty.
    const state = decrypted as { requests?: unknown; controlledByUser?: unknown };
    if (state.requests != null && (typeof state.requests !== 'object' || Array.isArray(state.requests))) return false;
    if (state.controlledByUser != null && typeof state.controlledByUser !== 'boolean') return false;
    return isIdle(summarizeAgentState(decrypted));
  } catch {
    return false;
  }
}
