import type { SessionTurnV1, SessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { Session } from '@/sync/domains/state/storageTypes';

function compareMergedTurns(left: SessionTurnV1, right: SessionTurnV1): number {
  if (left.updatedAt !== right.updatedAt) return left.updatedAt - right.updatedAt;
  if (left.startedAt !== right.startedAt) return left.startedAt - right.startedAt;
  return left.turnId < right.turnId ? -1 : left.turnId > right.turnId ? 1 : 0;
}

/**
 * Canonical owner for merging incremental or windowed Session turn reads into
 * an existing store projection. Preserves existing turns when a delta is empty
 * and upserts changed turns by `turnId`.
 */
export function mergeSessionTurnsProjection(
  existing: SessionTurnsProjectionV1 | null | undefined,
  incoming: SessionTurnsProjectionV1,
): SessionTurnsProjectionV1 {
  if (!existing || existing.sessionId !== incoming.sessionId) {
    return incoming;
  }
  const latestTurnId = incoming.latestTurnId ?? existing.latestTurnId;
  const updatedAt = Math.max(existing.updatedAt, incoming.updatedAt);
  const authorityInput = incoming.latestTurnAuthorityInput ?? existing.latestTurnAuthorityInput;

  if (incoming.turns.length === 0) {
    return {
      ...existing,
      ...(latestTurnId !== undefined ? { latestTurnId } : {}),
      ...(authorityInput !== undefined ? { latestTurnAuthorityInput: authorityInput } : {}),
      updatedAt,
    };
  }

  const byId = new Map<string, SessionTurnV1>();
  for (const turn of existing.turns) {
    byId.set(turn.turnId, turn);
  }
  for (const turn of incoming.turns) {
    byId.set(turn.turnId, turn);
  }
  const mergedTurns = [...byId.values()].sort(compareMergedTurns);
  const latestTurn = latestTurnId ? byId.get(latestTurnId) : undefined;
  const resolvedAuthorityInput = incoming.latestTurnAuthorityInput !== undefined
    ? incoming.latestTurnAuthorityInput
    : latestTurn?.status === 'in_progress' && existing.latestTurnAuthorityInput?.turnId === latestTurnId
      ? existing.latestTurnAuthorityInput
      : undefined;
  const { latestTurnAuthorityInput: _droppedExisting, ...existingWithoutAuthority } = existing;
  const { latestTurnAuthorityInput: _droppedIncoming, ...incomingWithoutAuthority } = incoming;
  return {
    ...existingWithoutAuthority,
    ...incomingWithoutAuthority,
    v: 1,
    sessionId: incoming.sessionId,
    ...(latestTurnId !== undefined ? { latestTurnId } : {}),
    ...(resolvedAuthorityInput !== undefined ? { latestTurnAuthorityInput: resolvedAuthorityInput } : {}),
    updatedAt,
    turns: mergedTurns,
  };
}

/**
 * Collects the exact incremental turn demand for a Session that already holds
 * a `sessionTurns` projection: updated turns since the highest known `updatedAt`,
 * plus `latestTurnId`, open request `turnId`s, and any still-unfinished held turns.
 */
export function collectSessionTurnsDeltaQuery(
  session: Pick<Session, 'latestTurnId' | 'agentState' | 'sessionTurns'>,
): Readonly<{ updatedAfter: number; turnIds: readonly string[] }> {
  let updatedAfter = typeof session.sessionTurns?.updatedAt === 'number' && Number.isFinite(session.sessionTurns.updatedAt) && session.sessionTurns.updatedAt > 0
    ? Math.trunc(session.sessionTurns.updatedAt)
    : 0;
  const turnIds = new Set<string>();
  const latestTurnId = typeof session.latestTurnId === 'string' ? session.latestTurnId.trim() : '';
  if (latestTurnId) turnIds.add(latestTurnId);

  const requests = session.agentState?.requests;
  if (requests && typeof requests === 'object') {
    for (const request of Object.values(requests)) {
      const turnId = typeof request?.turnId === 'string' ? request.turnId.trim() : '';
      if (turnId) turnIds.add(turnId);
    }
  }

  const heldTurns = session.sessionTurns?.turns ?? [];
  for (const turn of heldTurns) {
    if (typeof turn.updatedAt === 'number' && Number.isFinite(turn.updatedAt) && turn.updatedAt > updatedAfter) {
      updatedAfter = Math.trunc(turn.updatedAt);
    }
    if (turn.status === 'in_progress' || turn.status === 'waiting') {
      turnIds.add(turn.turnId);
    }
  }

  return { updatedAfter, turnIds: [...turnIds] };
}
