import * as React from 'react';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createReviewTryItAddedExpectationV1, readReviewTryItAddedExpectationV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { randomUUID } from '@/platform/randomUUID';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** A tester at work in its own Session. */
export type RunningTester = Readonly<{ reviewerId: string; sessionId: string }>;

type AddedRow = Readonly<{ scenarioId: string; title: string; mine: boolean; /** No tester was there to take it. */ unsent?: true }>;
export type AddedTryItExpectation = Omit<AddedRow, 'unsent'> & Readonly<{ /** The round ended without it. */ missed: boolean }>;

const NO_ROWS: readonly AddedRow[] = [];
const NO_TESTERS: readonly RunningTester[] = [];

/** What this tester's Session was already given for the round, and whether this person may send to it. */
async function readTesterSession(lifetime: ServerAccountScopeLifetime, round: Readonly<{ reviewId: string; roundOrdinal: number }>, sessionId: string, signal: AbortSignal) {
  const rows: AddedRow[] = [];
  let mayAdd = true;
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof readSessionTranscriptForAction>> = await readSessionTranscriptForAction(
      { sessionId, direction: 'after', includeRaw: true, signal, ...(cursor === null ? {} : { cursor }) }, lifetime.scope,
      { includeLocalIds: true, includeAccountActor: true, passive: true, storedRole: 'user', onSession: session => { mayAdd = hasSessionAgentInputAccess(session); } });
    if (!page.ok) return { rows, mayAdd: mayAdd && page.errorCode !== 'session_access_denied' && page.errorCode !== 'session_not_found' };
    for (const { accountActor, localId, raw } of page.items) {
      const expectation = readReviewTryItAddedExpectationV1(round, { localId, displayText: readRecord(readRecord(raw).meta).displayText });
      if (expectation) rows.push({ ...expectation, mine: !accountActor || accountActor.accountId === lifetime.scope.accountId });
    }
    cursor = page.hasMore ? page.nextCursor : null;
  } while (cursor !== null);
  return { rows, mayAdd };
}

/**
 * Expectations people add while a round's testers work. Each is an ordinary message to every tester's Session, which
 * keeps it; the round's report says how it ended. Nothing else records it.
 */
export function useAddedTryItExpectations(input: Readonly<{
  lifetime: ServerAccountScopeLifetime | null;
  reviewId: string;
  roundOrdinal: number;
  /** The round no longer runs. */
  ended: boolean;
  /** This person may change the Review. */
  enabled: boolean;
  testers: readonly RunningTester[] | undefined;
  /** The expectations the round's reports hold. */
  reportedIds: ReadonlySet<string>;
}>) {
  const { enabled, ended, lifetime, reportedIds, reviewId, roundOrdinal } = input;
  const testers = enabled && !ended && lifetime && input.testers || NO_TESTERS;
  const key = JSON.stringify([lifetime?.scope.serverId, lifetime?.scope.accountId, reviewId, roundOrdinal]);
  const [rowsByRound, setRowsByRound] = React.useState<ReadonlyMap<string, readonly AddedRow[]>>(new Map());
  const [readable, setReadable] = React.useState<ReadonlyMap<string, boolean>>(new Map());
  const rows = rowsByRound.get(key) ?? NO_ROWS;
  const keep = React.useCallback((added: readonly AddedRow[]) => setRowsByRound(previous => {
    const known = previous.get(key) ?? NO_ROWS;
    const fresh = added.filter((row, index) => [...known, ...added.slice(0, index)].every(item => item.scenarioId !== row.scenarioId));
    return fresh.length === 0 ? previous : new Map(previous).set(key, [...known, ...fresh]);
  }), [key]);

  const sessionIds = JSON.stringify(testers.map(tester => tester.sessionId));
  React.useEffect(() => {
    if (!lifetime) return;
    const reading = new AbortController();
    const retirement = lifetime.onRetire(() => reading.abort());
    for (const sessionId of JSON.parse(sessionIds) as string[]) {
      void readTesterSession(lifetime, { reviewId, roundOrdinal }, sessionId, reading.signal).then(read => {
        if (reading.signal.aborted) return;
        keep(read.rows);
        setReadable(previous => new Map(previous).set(sessionId, read.mayAdd));
      });
    }
    return () => { reading.abort(); retirement.dispose(); };
  }, [keep, lifetime, reviewId, roundOrdinal, sessionIds]);

  const targets = React.useMemo(() => testers.filter(tester => readable.get(tester.sessionId)), [readable, testers]);
  /** What is typed but not added, so leaving the tab or the end of the round doesn't lose it. */
  const draft = React.useRef({ key, text: '' });
  if (draft.current.key !== key) draft.current = { key, text: '' };
  /** One sentence keeps its id until it is taken, so a second try doesn't add it twice. */
  const attempt = React.useRef<Readonly<{ title: string; id: string }> | null>(null);

  const add = React.useCallback(async (title: string): Promise<string | null> => {
    if (attempt.current?.title !== title) attempt.current = { title, id: randomUUID() };
    const { expectation, ...message } = createReviewTryItAddedExpectationV1({ reviewId, roundOrdinal }, attempt.current.id, title);
    if (!lifetime || targets.length === 0) {
      keep([{ ...expectation, mine: true, unsent: true }]);
      return null;
    }
    const execute = createFrontDoorActionExecute();
    const refusals = await Promise.all(targets.map(async ({ sessionId }): Promise<string | null> => {
      const sent = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, ...message }, { surface: 'ui', authority: 'present_user',
        serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId, defaultSessionId: sessionId });
      const admission = sent.ok ? readSessionComposerMessageAdmission(sent.result) : null;
      return admission?.kind === 'accepted' ? null
        : resolveActionExecutionErrorMessage(sent.ok ? { code: admission?.code } : sent, t('common.requestFailed'));
    }));
    const refusal = refusals.find(item => item !== null);
    if (refusal !== undefined) return refusal;
    keep([{ ...expectation, mine: true }]);
    return null;
  }, [keep, lifetime, reviewId, roundOrdinal, targets]);

  React.useLayoutEffect(() => {
    const title = draft.current.text.trim();
    if (!ended || !title) return;
    draft.current.text = '';
    void add(title);
  }, [add, ended]);

  const expectations = React.useMemo(() => rows.flatMap(({ unsent, ...row }): AddedTryItExpectation[] =>
    ended && reportedIds.has(row.scenarioId) ? [] : [{ ...row, missed: ended || unsent === true }]), [ended, reportedIds, rows]);
  return React.useMemo(() => ({ expectations, canAdd: targets.length > 0, add, draft }), [add, expectations, targets.length]);
}
export type AddedTryItExpectations = ReturnType<typeof useAddedTryItExpectations>;
