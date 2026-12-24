import { describe, expect, it } from 'vitest';

import { isSpentTriageLinkedSessionCursorV1, keepLoadedLinkedSessionPagesV1, type TriageEntryDetailStateV1 } from './useTriageEntryDetail.js';

describe('the mounted linked-Session cursor walk', () => {
  it('settles a longer cursor cycle rather than walking A to B to A forever', () => {
    const spent = new Set(['cursor-a', 'cursor-b']);

    expect(isSpentTriageLinkedSessionCursorV1(spent, 'cursor-a')).toBe(true);
    expect(isSpentTriageLinkedSessionCursorV1(spent, 'cursor-c')).toBe(false);
    expect(isSpentTriageLinkedSessionCursorV1(spent, undefined)).toBe(false);
  });

  it('drops a Session unlinked elsewhere when the fresh answer is the whole list', () => {
    const entryRef = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task', collisionScope: 'personal', entryId: 'a' };
    const ready = (sessionIds: readonly string[], nextCursor?: string) => ({
      kind: 'ready',
      input: { observation: { entryRef }, instance: { instance: { sourceInstanceId: 'instance' } } },
      linkedSessions: sessionIds.map(sessionId => ({ sessionId })),
      ...(nextCursor === undefined ? {} : { linkedSessionsNextCursor: nextCursor }),
      linkedSessionsPageState: 'idle',
      loadMoreLinkedSessions: () => {},
    } as unknown as Extract<TriageEntryDetailStateV1, { kind: 'ready' }>);
    const shown = (state: ReturnType<typeof ready>) => state.linkedSessions.map(session => session.sessionId);

    expect(shown(keepLoadedLinkedSessionPagesV1(ready(['one', 'two']), ready(['one'])))).toEqual(['one']);
    // A first page with more behind it still leaves the pages the reader loaded.
    expect(shown(keepLoadedLinkedSessionPagesV1(ready(['one', 'two']), ready(['one'], 'next')))).toEqual(['one', 'two']);
  });
});
