import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

export function createTurnInputFixture(overrides: Partial<SessionMessageV1> = {}) {
  const seq = overrides.seq ?? 1;
  return { id: `input-${seq}`, seq, localId: `asked-${seq}`, messageRole: 'user' as const, createdAt: 1, updatedAt: 1,
    content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Work on it.' } } }, ...overrides };
}

export function createLatestTurnProjectionFixture(sessionId: string, turnId: string, inputs: readonly Readonly<{ seq: number }>[] = [{ seq: 1 }]) {
  return { v: 1, sessionId, updatedAt: 1, latestTurnId: turnId, turns: [{ turnId, status: 'failed', startedAt: 1, updatedAt: 1,
    transcriptAnchors: { userMessageSeqs: inputs.map(input => input.seq) } }] };
}

/** The row that closes a failed turn, as the Session's process writes it. */
export function createTurnFailureMarkerFixture(turnId: string, meta: Record<string, unknown> = {}) {
  return createTurnInputFixture({ id: `${turnId}-failed`, seq: 9, localId: `${turnId}:turn_failed`, messageRole: 'event', content: { t: 'plain', v: {
    role: 'agent', content: { type: 'acp', provider: 'codex', data: { type: 'turn_failed', id: turnId } },
    meta: { ...meta, source: 'runtime', runtimeEventKind: 'turn-failed', runtimeTurnId: turnId } } } });
}

/** The Home's answer when the inputs of a Session's latest turn are read; null for any other request. */
export function answerLatestTurnInputsRead(url: string, sessionId: string, turnId: string,
  inputs: readonly ReturnType<typeof createTurnInputFixture>[] = [createTurnInputFixture()]) {
  if (url.endsWith(`/v1/sessions/${sessionId}/turns`)) return { status: 200, data: createLatestTurnProjectionFixture(sessionId, turnId, inputs) };
  if (!url.includes(`/v1/sessions/${sessionId}/messages`)) return null;
  const query = new URL(url).searchParams;
  if (query.get('role') === 'user') return { status: 200, data: { messages: inputs.filter(input => input.messageRole === 'user').reverse(),
    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
  const afterSeq = Number(query.get('afterSeq'));
  return { status: 200, data: { messages: inputs.filter(input => input.seq > afterSeq).slice(0, 1),
    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
}
