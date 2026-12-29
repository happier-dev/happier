import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
  isPendingUsageLimitRecoveryStatus,
  isSessionUsageLimitRecoveryForIssue,
  type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { createContinuationLocalId, usageLimitContinuationAttemptId } from '../continuation/continuationLocalId';
import type { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { waitForChange } from '@/utils/async/waitForChange';

import { cancelStoredSessionUsageLimitWait, readStoredSessionUsageLimitWait } from './explicitStop';

export type SessionInputRecoveryFailure = Readonly<{
  sessionId: string;
  inputLocalId: string;
  issue: SessionRuntimeIssueV1;
}>;

type PoolQuery = Parameters<RuntimeAuthRecoveryScheduler['readInputContinuation']>[0];
export type ReadSessionInputRecoveryContinuation = (
  query: PoolQuery & Pick<SessionInputRecoveryFailure, 'issue'>,
) => ReturnType<RuntimeAuthRecoveryScheduler['readInputContinuation']>;

type StopWaitParams = Parameters<typeof cancelStoredSessionUsageLimitWait>[0];
type NativeWaitScope = Pick<StopWaitParams, 'credentials' | 'mutationCustody' | 'stopRunningWait'>;
type SessionEnd = 'session_archived' | 'session_deleted';

async function readEnqueuedNativeContinuation(input: Readonly<{
  token: string;
  sessionId: string;
  inputLocalId: string;
  issue: SessionRuntimeIssueV1;
  recovery: SessionUsageLimitRecoveryV1;
  signal: AbortSignal;
}>): Promise<string | undefined> {
  const { token, sessionId, inputLocalId, issue, recovery, signal } = input;
  const address = { token, sessionId, serverUrl: resolveServerHttpBaseUrl(), signal };
  const lookup = async (localId: string) => {
    const outcome = await findTranscriptEncryptedMessageByLocalIdV2({ ...address, localId, includeRetainedInput: true });
    if (outcome.type === 'found') return outcome.message;
    if (outcome.type !== 'not_found') throw outcome.error;
    return undefined;
  };

  let interruptedOriginId = issue.agentTurnId;
  if (!interruptedOriginId) {
    // When the issue had no turn ID, the reset dispatcher used the Home’s turn ID.
    // The latest turn may already be the continuation by the time we read it.
    const original = await lookup(inputLocalId);
    interruptedOriginId = original?.turn?.turnId ?? original?.turnStartWitnessId ?? original?.acceptedTurnId;
    if (!interruptedOriginId && original && original.seq > 0) {
      const projection = await fetchSessionTurnsProjection(address);
      interruptedOriginId = projection?.turns.find(({ transcriptAnchors }) =>
        transcriptAnchors?.startUserMessageSeq === original.seq || transcriptAnchors?.userMessageSeqs?.includes(original.seq))?.turnId;
    }
  }
  const localId = createContinuationLocalId(sessionId, usageLimitContinuationAttemptId(recovery),
    interruptedOriginId ?? recovery.issueFingerprint);
  // A finished wait also represents Stop and suppression. Only an input that
  // Home actually admitted proves the reset sent a continuation.
  return await lookup(localId) ? localId : undefined;
}

export function createSessionInputUsageLimitRecovery(deps: Readonly<{
  pool: Pick<RuntimeAuthRecoveryScheduler, 'readInputContinuation' | 'cancelExact'>;
  withSession: <T>(sessionId: string, operation: (scope: NativeWaitScope) => Promise<T>) => Promise<T>;
  subscribe: (sessionId: string, listener: (end?: SessionEnd) => void) => () => void;
  cancelInactive?: (sessionId: string, recovery: SessionUsageLimitRecoveryV1) => Promise<unknown>;
  signal?: AbortSignal;
}>) {
  const matches = (issue: SessionRuntimeIssueV1, recovery: SessionUsageLimitRecoveryV1) =>
    !recovery.runtimeAuthRecoveryAttemptId && isSessionUsageLimitRecoveryForIssue(issue, recovery);

  const readInputContinuation: ReadSessionInputRecoveryContinuation = async ({ issue, ...query }) => {
    const pool = await deps.pool.readInputContinuation(query);
    if (pool.kind !== 'none' || issue.usageLimit?.recoverability !== 'wait') return pool;

    const signal = deps.signal ? AbortSignal.any([query.signal, deps.signal]) : query.signal;
    let version = 0;
    let wake: (() => void) | undefined;
    let sessionEnd: SessionEnd | undefined;
    const unsubscribe = deps.subscribe(query.sessionId, end => {
      sessionEnd ??= end;
      version++;
      wake?.();
    });
    try {
      while (true) {
        const observedVersion = version;
        const decision = await deps.withSession(query.sessionId, async ({ credentials }) => {
          const snapshot = await readStoredSessionUsageLimitWait({ credentials, sessionId: query.sessionId, signal });
          if (!snapshot) return { kind: 'ended' as const, reason: 'session_deleted' };
          const recovery = snapshot.recovery;
          const sameWait = recovery && matches(issue, recovery) ? recovery : undefined;
          if (sameWait && isPendingUsageLimitRecoveryStatus(sameWait.status)) return { kind: 'waiting' as const };
          if (sameWait?.status === 'cancelled') {
            const localId = await readEnqueuedNativeContinuation({ token: credentials.token, sessionId: query.sessionId,
              inputLocalId: query.inputLocalId, issue, recovery: sameWait, signal });
            if (localId !== undefined) return { kind: 'continued' as const, localId };
          }
          return query.waitingKnown
            ? { kind: 'ended' as const, reason: sameWait?.status === 'cancelled'
                ? 'usage_limit_recovery_cancelled' : 'continuation_not_enqueued' }
            : { kind: 'none' as const };
        });
        if (sessionEnd) return { kind: 'ended', reason: sessionEnd };
        if (decision.kind !== 'waiting' || !query.waitingKnown) return decision;
        await waitForChange({
          signal,
          hasChanged: () => version !== observedVersion,
          subscribe: callback => {
            wake = callback;
            return () => { wake = undefined; };
          },
        });
      }
    } catch (error) {
      if (deps.signal?.aborted && !query.signal.aborted) {
        throw new DOMException('Session recovery reader shut down', 'AbortError');
      }
      throw error;
    } finally {
      unsubscribe();
    }
  };

  return {
    readInputContinuation,
    cancel: async ({ sessionId, inputLocalId, issue }: SessionInputRecoveryFailure): Promise<boolean> => {
      const pool = await deps.pool.cancelExact({ sessionId, inputLocalId, failureOccurredAt: issue.occurredAt });
      if (pool.some(intent => intent.status === 'cancelled')) return true;

      return await deps.withSession(sessionId, async scope => {
        const recovery = await cancelStoredSessionUsageLimitWait({
          ...scope, sessionId, shouldCancel: async ({ recovery }) => matches(issue, recovery),
        });
        if (!recovery) return false;
        await deps.cancelInactive?.(sessionId, recovery);
        return true;
      });
    },
  };
}
