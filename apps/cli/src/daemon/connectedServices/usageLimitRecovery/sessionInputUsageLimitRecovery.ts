import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { deriveRestrictedSessionContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import {
  isPendingUsageLimitRecoveryStatus,
  isSessionUsageLimitRecoveryForIssue,
  readSessionUsageLimitRecoveryFromMetadata,
  type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { readSessionPresentationContentFromMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import { createContinuationLocalId, resolveUsageLimitContinuationOriginId, usageLimitContinuationAttemptId } from '../continuation/continuationLocalId';
import { openRestrictedQuotaContinuationSession } from '../continuation/sendSessionContinuationMessage';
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
type RestrictedRead = Pick<Awaited<ReturnType<typeof openRestrictedQuotaContinuationSession>>, 'signed'>;

async function readEnqueuedNativeContinuation(input: Readonly<{
  token: string;
  sessionId: string;
  inputLocalId: string;
  issue: SessionRuntimeIssueV1;
  recovery: SessionUsageLimitRecoveryV1;
  signal: AbortSignal;
  restricted?: RestrictedRead;
}>): Promise<string | undefined> {
  const { token, sessionId, inputLocalId, issue, recovery, signal, restricted } = input;
  const authority = restricted?.signed.authority;
  const proof = authority && await authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) }, signal);
  const address = { token, sessionId, serverUrl: authority?.projection.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), signal,
    ...(authority ? { resolveAuthorizationHeaders: () => proof ? { ...proof, Authorization: `Bearer ${token}` } : null } : {}),
  };
  const lookup = async (localId: string) => {
    const outcome = await findTranscriptEncryptedMessageByLocalIdV2({ ...address, localId, includeRetainedInput: true });
    if (outcome.type === 'found') return outcome.message;
    if (outcome.type !== 'not_found') throw outcome.error;
    return undefined;
  };

  // The latest turn may already be the continuation by the time we read it.
  const original = await lookup(inputLocalId);
  let homeTurnId = original?.acceptedTurnId ?? original?.turn?.turnId ?? original?.turnStartWitnessId;
  if (!homeTurnId && original && original.seq > 0) {
    const projection = await fetchSessionTurnsProjection(address);
    homeTurnId = projection?.turns.find(({ transcriptAnchors }) =>
      transcriptAnchors?.startUserMessageSeq === original.seq || transcriptAnchors?.userMessageSeqs?.includes(original.seq))?.turnId;
  }
  const interruptedOriginId = resolveUsageLimitContinuationOriginId(
    homeTurnId, restricted ? undefined : issue.agentTurnId, restricted ? null : recovery.issueFingerprint,
  );
  if (!interruptedOriginId) return undefined;
  const localId = restricted
    ? deriveRestrictedSessionContinuationLocalId(sessionId, inputLocalId, interruptedOriginId)
    : createContinuationLocalId(sessionId, usageLimitContinuationAttemptId(recovery), interruptedOriginId);
  // A finished wait also represents Stop and suppression. Only an input that
  // Home actually admitted proves the reset sent a continuation.
  return await lookup(localId) ? localId : undefined;
}

export function createSessionInputUsageLimitRecovery(deps: Readonly<{
  pool: Pick<RuntimeAuthRecoveryScheduler, 'readInputContinuation' | 'cancelExact'>;
  restrictedCredentials?: NativeWaitScope['credentials'];
  withSession: <T>(sessionId: string, operation: (scope: NativeWaitScope) => Promise<T>) => Promise<T>;
  subscribe: (sessionId: string, listener: (end?: SessionEnd) => void) => () => void;
  cancelInactive?: (sessionId: string, recovery: SessionUsageLimitRecoveryV1) => Promise<unknown>;
  signal?: AbortSignal;
}>) {
  const matches = (issue: SessionRuntimeIssueV1, recovery: SessionUsageLimitRecoveryV1) =>
    !recovery.runtimeAuthRecoveryAttemptId && isSessionUsageLimitRecoveryForIssue(issue, recovery);

  const readInputContinuation: ReadSessionInputRecoveryContinuation = async ({ issue, ...query }) => {
    const pool = await deps.pool.readInputContinuation({ ...query, issue });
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
        const decide = async (recovery: SessionUsageLimitRecoveryV1 | null | undefined, token: string, restricted?: RestrictedRead) => {
          const sameWait = recovery && matches(issue, recovery) ? recovery : undefined;
          if (sameWait && isPendingUsageLimitRecoveryStatus(sameWait.status)) return { kind: 'waiting' as const };
          // A later wait can replace the signed Session's metadata after Home admitted this continuation.
          if (recovery && (sameWait?.status === 'cancelled' || restricted && !sameWait)) {
            const localId = await readEnqueuedNativeContinuation({ token, sessionId: query.sessionId,
              inputLocalId: query.inputLocalId, issue, recovery, signal, restricted });
            if (localId !== undefined) return { kind: 'continued' as const, localId };
          }
          return query.waitingKnown
            ? { kind: 'ended' as const, reason: sameWait?.status === 'cancelled'
                ? 'usage_limit_recovery_cancelled' : 'continuation_not_enqueued' }
            : { kind: 'none' as const };
        };
        const read = async () => {
          const sessionId = query.sessionId;
          if (deps.restrictedCredentials) {
            const { token } = deps.restrictedCredentials;
            const { session, signed } = await openRestrictedQuotaContinuationSession({ token, sessionId, signal });
            try {
              const { metadata } = readSessionPresentationContentFromMaterial(session);
              return await decide(readSessionUsageLimitRecoveryFromMetadata(metadata), token, { signed });
            } finally {
              if (session.material.mode === 'e2ee') session.material.dataEncryptionKey.fill(0);
            }
          }
          return await deps.withSession(sessionId, async ({ credentials }) => {
            const snapshot = await readStoredSessionUsageLimitWait({ credentials, sessionId, signal });
            if (!snapshot) return { kind: 'ended' as const, reason: 'session_deleted' as const };
            return await decide(snapshot.recovery, credentials.token);
          });
        };
        const decision = await read();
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
