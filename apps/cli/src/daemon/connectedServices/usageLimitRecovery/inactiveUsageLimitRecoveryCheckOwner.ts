import { setImmediate } from 'node:timers/promises';

import type { AccountEncryptionCurrentnessResponse, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { StoredCredentials } from '@/persistence';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import type { RawSessionListRow } from '@/session/transport/http/sessionsHttp';
import { readSessionOwnerLocality, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { resolveMachineControlLocalityProof } from '@/session/machineControlLocality';
import { hasSameUsageLimitRecoveryIdentity, isPendingUsageLimitRecoveryStatus } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readUsageLimitIssueFingerprintAgentId } from '@/session/usageLimitRecoveryControls/readUsageLimitIssueFingerprintAgentId';

import {
  type UsageLimitRecoveryCancelExactResult,
  UsageLimitRecoveryScheduler,
} from './UsageLimitRecoveryScheduler';
import { resolveInactiveUsageLimitRecoverySchedulerResult } from './resolveInactiveUsageLimitRecoverySchedulerResult';

const WAKE_COALESCE_WINDOW_MS = 1_000;

function resolveWakeKey(recovery: SessionUsageLimitRecoveryV1): string | null {
  const auth = recovery.selectedAuth;
  if (auth.kind === 'native') {
    const nativeId = auth.serviceId ?? readUsageLimitIssueFingerprintAgentId(recovery.issueFingerprint);
    return nativeId ? [nativeId, 'native'].join('\0') : null;
  }
  return [auth.serviceId, auth.kind, auth.kind === 'profile' ? auth.profileId : auth.groupId].join('\0');
}

type RestoreSessionCommonInput = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  currentMachineHost: string;
  currentMachineHomeDir: string;
  scheduler: UsageLimitRecoveryScheduler;
  getServerFeaturesSnapshot: () => CliServerFeaturesSnapshot | undefined;
  isCurrent: () => boolean;
  runCheckNow: (sessionId: string) => Promise<unknown>;
}>;

type RestoreSessionInput = RestoreSessionCommonInput & Readonly<{ sessionId: string }>;
type RestoreSessionsInput = RestoreSessionCommonInput & Readonly<{
  sessions: readonly RawSessionListRow[];
  signal?: AbortSignal;
}>;

async function readRestorableSessionRecord(
  input: RestoreSessionInput,
  rawSession: RawSessionListRow,
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse,
): Promise<
  | Readonly<{ status: 'ready'; recovery: SessionUsageLimitRecoveryV1; active: boolean; interrupted: boolean }>
  | Readonly<{ status: 'stale' | 'unavailable' }>
> {
  if (!input.isCurrent()) return { status: 'stale' };
  if (rawSession.id !== input.sessionId
    || readSessionAccessProjectionRoleV1(rawSession) !== 'owner' || rawSession.archivedAt != null
    || rawSession.latestTurnStatus === 'completed' || rawSession.latestTurnStatus === 'cancelled') return { status: 'stale' };
  const metadata = tryDecryptSessionOwnerMetadataView({ credentials: input.credentials, rawSession,
    accountEncryptionMode: accountEncryptionCurrentness.mode });
  if (!metadata) return { status: 'unavailable' };
  const recovery = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema).safeParse(metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]);
  if (!recovery.success || !isPendingUsageLimitRecoveryStatus(recovery.data.status)
    || recovery.data.runtimeAuthRecoveryAttemptId) return { status: 'stale' };
  const locality = readSessionOwnerLocality({ metadata, rawSession });
  if (!locality || !await resolveMachineControlLocalityProof({ credentials: input.credentials,
    sessionMachineId: locality.machineId, sessionHost: locality.host, sessionHomeDir: locality.homeDir,
    currentMachineId: input.machineId, currentMachineHost: input.currentMachineHost,
    currentMachineHomeDir: input.currentMachineHomeDir,
  })) return { status: 'stale' };
  const linkAuthority = resolveLinkedExternalSessionAuthorityV1(metadata);
  if (!linkAuthority.ok || linkAuthority.transcriptStorage === 'direct') return { status: 'stale' };
  if (!input.isCurrent()) return { status: 'stale' };
  return { status: 'ready', recovery: recovery.data, active: rawSession.active === true,
    interrupted: rawSession.latestTurnStatus == null || rawSession.latestTurnStatus === 'failed' };
}

async function readRestorableSession(input: RestoreSessionInput): Promise<
  | Readonly<{ status: 'ready'; recovery: SessionUsageLimitRecoveryV1; active: boolean; interrupted: boolean }>
  | Readonly<{ status: 'stale' | 'unavailable' }>
> {
  if (!input.isCurrent()) return { status: 'stale' };
  const serverFeaturesSnapshot = input.getServerFeaturesSnapshot();
  const target = await resolveSessionTransportContext({ reason: 'session-control', credentials: input.credentials, idOrPrefix: input.sessionId,
    ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
  });
  if (!input.isCurrent()) return { status: 'stale' };
  if (!target.ok) return { status: target.code === 'session_not_found' ? 'stale' : 'unavailable' };
  if (target.sessionId !== input.sessionId) return { status: 'stale' };
  return await readRestorableSessionRecord(input, target.rawSession, target.accountEncryptionCurrentness);
}

export function createInactiveUsageLimitRecoveryCheckOwner() {
  let nextMutationSequence = 0;
  const runnersBySessionId = new Map<string, Readonly<{
    issueFingerprint: string;
    armedAtMs: number;
    runtimeAuthRecoveryAttemptId?: string;
    runCheckNow: () => Promise<unknown>;
    mutationSequence: number;
  }>>();

  const schedule = async (input: Readonly<{
    sessionId: string;
    recovery: SessionUsageLimitRecoveryV1;
    runCheckNow: () => Promise<unknown>;
    scheduler: UsageLimitRecoveryScheduler;
  }>): Promise<void> => {
    const mutationSequence = ++nextMutationSequence;
    const runner = {
      issueFingerprint: input.recovery.issueFingerprint,
      armedAtMs: input.recovery.armedAtMs,
      ...(input.recovery.runtimeAuthRecoveryAttemptId
        ? { runtimeAuthRecoveryAttemptId: input.recovery.runtimeAuthRecoveryAttemptId }
        : {}),
      runCheckNow: input.runCheckNow,
      mutationSequence,
    };
    const committed = await input.scheduler.upsertScheduled({
      sessionId: input.sessionId,
      intent: input.recovery,
    });
    const fresh = input.scheduler.read(input.sessionId);
    if (
      !hasSameUsageLimitRecoveryIdentity(committed, input.recovery)
      || !fresh
      || !hasSameUsageLimitRecoveryIdentity(fresh, committed)
      || fresh.status !== committed.status
      || fresh.attemptCount !== committed.attemptCount
      || fresh.nextCheckAtMs !== committed.nextCheckAtMs
    ) return;
    const currentRunner = runnersBySessionId.get(input.sessionId);
    if (!currentRunner || currentRunner.mutationSequence <= mutationSequence) {
      runnersBySessionId.set(input.sessionId, runner);
    }
  };

  const restoreReadySession = async (input: RestoreSessionInput, initial: Extract<Awaited<ReturnType<typeof readRestorableSession>>, { status: 'ready' }>): Promise<void> => {
    if (initial.active || !initial.interrupted) return;
    const expected = initial.recovery;
    const existing = runnersBySessionId.get(input.sessionId);
    if (existing && hasSameUsageLimitRecoveryIdentity(existing, expected)) {
      const scheduled = input.scheduler.read(input.sessionId);
      if (scheduled && isPendingUsageLimitRecoveryStatus(scheduled.status)
        && hasSameUsageLimitRecoveryIdentity(scheduled, expected) && scheduled.nextCheckAtMs === null) {
        await input.scheduler.checkNow({ sessionId: input.sessionId });
      }
      return;
    }
    await schedule({ sessionId: input.sessionId, recovery: expected, scheduler: input.scheduler,
      runCheckNow: async () => {
        const current = await readRestorableSession(input);
        if (current.status === 'unavailable') return { ok: false, status: 'unavailable', errorCode: 'usage_limit_recovery_context_unavailable' };
        const scheduled = input.scheduler.read(input.sessionId);
        if (current.status !== 'ready' || !hasSameUsageLimitRecoveryIdentity(current.recovery, expected)
          || !scheduled || !isPendingUsageLimitRecoveryStatus(scheduled.status)
          || !hasSameUsageLimitRecoveryIdentity(scheduled, expected)) {
          return { ok: false, status: 'cancelled', errorCode: 'usage_limit_recovery_attempt_superseded' };
        }
        // Active adoption delegates to the registered live owner after exact
        // identity proof; only initial discovery is restricted to inactive Sessions.
        return await input.runCheckNow(input.sessionId);
      },
    });
  };

  const owner = {
    hasRunner: (sessionId: string): boolean => runnersBySessionId.has(sessionId),
    run: async (sessionId: string): Promise<unknown | null> => {
      const runner = runnersBySessionId.get(sessionId);
      return runner ? await runner.runCheckNow() : null;
    },
    createScheduler: (deps: Omit<ConstructorParameters<typeof UsageLimitRecoveryScheduler>[0], 'gate' | 'recover'>): UsageLimitRecoveryScheduler => {
      const nextOpenAtMsByAuthKey = new Map<string, number>();
      return new UsageLimitRecoveryScheduler({
        ...deps,
        gate: ({ sessionId, intent }) => {
          // Missing runners still park until reconnect rather than scheduling a retry.
          if (!runnersBySessionId.has(sessionId)) return { status: 'open' };
          const key = resolveWakeKey(intent);
          if (key === null) return { status: 'open' };
          const nowMs = deps.nowMs();
          const retryAtMs = nextOpenAtMsByAuthKey.get(key);
          if (retryAtMs !== undefined && nowMs < retryAtMs) {
            return { status: 'delayed', retryAtMs, reason: 'usage_limit_recovery_wake_coalesced' };
          }
          nextOpenAtMsByAuthKey.set(key, nowMs + WAKE_COALESCE_WINDOW_MS);
          return { status: 'open' };
        },
        recover: async (_intent, { sessionId }) => {
          if (!owner.hasRunner(sessionId)) {
            return { status: 'wait', nextCheckAtMs: null, lastProbeError: 'usage_limit_recovery_runner_unavailable' };
          }
          const result = await owner.run(sessionId);
          return resolveInactiveUsageLimitRecoverySchedulerResult({ result });
        },
      });
    },
    schedule,
    /** An availability edge may retry only admitted waits that have no timer. */
    retryParkedWaits: async (scheduler: UsageLimitRecoveryScheduler, signal?: AbortSignal): Promise<void> => {
      for (const [sessionId, runner] of runnersBySessionId) {
        signal?.throwIfAborted();
        const scheduled = scheduler.read(sessionId);
        if (scheduled?.nextCheckAtMs === null && isPendingUsageLimitRecoveryStatus(scheduled.status)
          && hasSameUsageLimitRecoveryIdentity(scheduled, runner)) {
          await scheduler.checkNow({ sessionId });
        }
      }
    },
    /** Predecessor compatibility uses its canonical owner-only inventory and one Account witness per page. */
    restoreSessions: async (input: RestoreSessionsInput): Promise<void> => {
      const { sessions, signal, ...recoveryContext } = input;
      const canDiscover = () => !signal?.aborted && recoveryContext.isCurrent();
      if (!canDiscover() || sessions.length === 0) return;
      const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({
        credentials: input.credentials, token: input.credentials.token, signal,
      });
      for (const rawSession of sessions) {
        if (!canDiscover()) return;
        // A foreground launch may pause discovery. Restored runners retain only
        // the longer-lived Account and Machine currentness witness.
        if (signal) await setImmediate();
        if (!canDiscover()) return;
        const sessionInput = { ...recoveryContext, sessionId: rawSession.id };
        const initial = await readRestorableSessionRecord(
          { ...sessionInput, isCurrent: canDiscover }, rawSession, accountEncryptionCurrentness,
        );
        if (initial.status === 'ready' && canDiscover()) await restoreReadySession(sessionInput, initial);
      }
    },
    cancelSession: async (input: Readonly<{
      sessionId: string;
      scheduler: UsageLimitRecoveryScheduler;
    }>): Promise<SessionUsageLimitRecoveryV1 | null> => {
      const cancelled = await input.scheduler.cancel({ sessionId: input.sessionId });
      runnersBySessionId.delete(input.sessionId);
      return cancelled;
    },
    cancelExact: async (input: Readonly<{
      sessionId: string;
      issueFingerprint: string;
      armedAtMs: number;
      runtimeAuthRecoveryAttemptId?: string;
      scheduler: UsageLimitRecoveryScheduler;
    }>): Promise<UsageLimitRecoveryCancelExactResult> => {
      const result = await input.scheduler.cancelExact(input);
      if (result.status !== 'cancelled') return result;
      const runner = runnersBySessionId.get(input.sessionId);
      if (runner && hasSameUsageLimitRecoveryIdentity(runner, input)) {
        runnersBySessionId.delete(input.sessionId);
      }
      return result;
    },
  };
  return owner;
}
