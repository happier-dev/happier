import { isDeepStrictEqual } from 'node:util';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { configuration } from '@/configuration';
import { selectHostRequesterExecutionIdentity, type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readInstallationIdentityIfExists } from '@/daemon/identity/store';
import { resolveRequesterSessionExecutionIdentityForHost, type RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { captureOrdinaryRequesterSessionAccountCustodyForHost } from '@/daemon/sessionEncryption/ordinaryRequesterSessionAccountCustody';
import type { TrackedSession } from '@/daemon/types';
import type { StoredCredentials } from '@/persistence';
import type { ExecutionRunNativeRequesterIdentity } from '@/agent/runtime/session/process/executionRunSnapshotProtocol';

/** One invocation-owned qualification per tracked runtime. Each native launch
 * owns its wait and fresh authority checks, never a sibling's shared read. */
export function createRunnerIsolationIdentity(input: Readonly<{
  signal: AbortSignal;
  serverId: string;
  serverBaseUrl: string;
  machineId: string;
  sessionId: string;
  credentials: StoredCredentials;
  custodianAccountId?: string | null;
  tracked: TrackedSession;
  origin: CurrentMachineExecutionOriginContext | null;
  nativeRequester?: ExecutionRunNativeRequesterIdentity | null;
  readOrigin?: (signal?: AbortSignal) => Promise<CurrentMachineExecutionOriginContext | null>;
  isCurrent(): boolean;
  resolveRuntime?: (signal: AbortSignal) => Promise<RequesterSessionRuntimeContext | null>;
  releaseRuntime(context: RequesterSessionRuntimeContext | null): Promise<void>;
}>) {
  type PendingAccount = ReturnType<NonNullable<TrackedSession['readPendingForegroundLaunch']>>;
  type Qualification = Readonly<{
    runtime: RequesterSessionRuntimeContext | null;
    pendingAccount?: PendingAccount;
    identity: HostRequesterExecutionIdentity;
    isOrdinaryAccountSignedIn?(): Promise<boolean>;
  }>;
  let qualification: { runtime: Qualification['runtime']; pendingAccount: PendingAccount; result: Promise<Qualification> } | undefined;
  const unavailable = (): HostRequesterExecutionIdentity => ({ kind: 'unknown', reason: 'session_requester_unavailable' });
  const readTrackedRuntime = () => input.tracked.requesterSessionRuntimeContext ?? null;
  const readPendingAccount = (runtime: Qualification['runtime']) =>
    !runtime && !input.tracked.scopedSessionRequester && input.tracked.happySessionId === input.sessionId
      ? input.tracked.readPendingForegroundLaunch?.(input.sessionId) : undefined;
  const stillTracks = (runtime: Qualification['runtime'], pendingAccount?: PendingAccount) => {
    if (readTrackedRuntime() !== runtime) return false;
    if (pendingAccount) return !input.tracked.scopedSessionRequester
      && input.tracked.happySessionId === input.sessionId && pendingAccount.isCurrent();
    return qualification?.runtime === runtime && !qualification.pendingAccount && !readPendingAccount(runtime);
  };
  const attribution = input.tracked.requesterWorkAttributionV1 ?? input.tracked.spawnOptions?.requesterWorkAttributionV1;
  const isCurrent = async (signal = input.signal) => {
    signal.throwIfAborted();
    if (input.signal.aborted || !input.isCurrent() || !input.origin || input.origin.machineId !== input.machineId) return false;
    const current = await waitForObservation(input.readOrigin?.(signal) ?? Promise.resolve(null), signal);
    signal.throwIfAborted();
    return !input.signal.aborted && input.isCurrent() && isDeepStrictEqual(input.origin, current);
  };
  const readIdentity = (borrowed = readTrackedRuntime()): Promise<Qualification> => {
    const pendingAccount = readPendingAccount(borrowed);
    if (qualification?.runtime === borrowed && qualification.pendingAccount === pendingAccount) return qualification.result;
    // Keep the last tracked qualification on withdrawal so a later launch
    // cannot mistake withdrawn requester custody for an ordinary Session.
    if (!borrowed && qualification?.runtime) return Promise.resolve({ runtime: null, identity: unavailable() });
    const result = (async (): Promise<Qualification> => {
      const context = {
        happyHomeDir: configuration.happyHomeDir, serverId: input.serverId,
        serverHttpBaseUrl: input.serverBaseUrl, machineId: input.machineId, sessionId: input.sessionId,
        credentials: input.credentials, attribution, runtimeContext: borrowed,
        admittedSessionOwnerRead: input.tracked.committedLaunchOwnerRead,
        hostHomeServerIdentityId: input.origin?.machineId === input.machineId ? input.origin.serverIdentityId : null,
        sessionCustodianAccountId: input.custodianAccountId,
        ...(pendingAccount ? { pendingForegroundAccountSource: pendingAccount.accountSource } : {}),
        isCurrent: async () => await isCurrent() && (!pendingAccount || stillTracks(null, pendingAccount)),
        signal: input.signal,
      };
      if (borrowed) {
        return { runtime: borrowed, identity: await resolveRequesterSessionExecutionIdentityForHost(context) };
      }

      // Another person's scoped Session has no requester custody here, and never runs as the installed Account.
      const scoped = input.tracked.scopedSessionRequester;
      if (scoped) {
        return { runtime: null, identity: selectHostRequesterExecutionIdentity({ sessionRequester: scoped.attribution,
          sessionRequesterHomeServerIdentityId: scoped.homeServerIdentityId,
          hostHomeServerIdentityId: context.hostHomeServerIdentityId, sessionCustodianAccountId: input.custodianAccountId }) };
      }

      const acquired = await (pendingAccount ? undefined : input.resolveRuntime?.(input.signal));
      if (acquired) {
        try {
          // Recovery can publish the acquired runtime. Share its qualification
          // with launches that already saw it on the tracked Session.
          if (readTrackedRuntime() === acquired) return await readIdentity(acquired);
          return { runtime: null, identity: unavailable() };
        } finally {
          await input.releaseRuntime(acquired);
        }
      }

      if (!stillTracks(null, pendingAccount)) return { runtime: null, identity: unavailable() };
      const ordinaryCustody = await captureOrdinaryRequesterSessionAccountCustodyForHost(context);
      if (!ordinaryCustody) return { runtime: null, pendingAccount, identity: unavailable() };
      return {
        runtime: null,
        pendingAccount,
        identity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: context.hostHomeServerIdentityId,
          hostAccountAgent: { ...ordinaryCustody.attribution, custodianAccountId: ordinaryCustody.attribution.accountId } }),
        isOrdinaryAccountSignedIn: ordinaryCustody.isSignedIn,
      };
    })();
    qualification = { runtime: borrowed, pendingAccount, result };
    return result;
  };
  const resolve = async (launchSignal?: AbortSignal): Promise<HostRequesterExecutionIdentity> => {
    const signal = launchSignal ? AbortSignal.any([input.signal, launchSignal]) : input.signal;
    signal.throwIfAborted();
    if (input.nativeRequester !== undefined) {
      const admitted = input.nativeRequester;
      if (!admitted || admitted.requester.serverId !== input.origin?.serverIdentityId
        || admitted.requester.machineId !== input.machineId || !input.isCurrent()) return unavailable();
      const installation = await waitForObservation(readInstallationIdentityIfExists(), signal).catch(() => null);
      signal.throwIfAborted();
      return input.isCurrent() && installation?.installationId === admitted.requester.installationId
        ? admitted : unavailable();
    }
    const { identity: resolved, runtime, pendingAccount, isOrdinaryAccountSignedIn } = await waitForObservation(readIdentity(), signal);
    signal.throwIfAborted();
    if (!runtime && resolved.kind === 'isolated') {
      // Installation withdrawal can leave the Home/Machine binding unchanged.
      const installation = await waitForObservation(readInstallationIdentityIfExists(), signal).catch(() => null);
      signal.throwIfAborted();
      if (installation?.installationId !== resolved.requester.installationId) return unavailable();
      if (isOrdinaryAccountSignedIn && !await waitForObservation(isOrdinaryAccountSignedIn(), signal)) return unavailable();
    }
    if (!await isCurrent(signal) || !stillTracks(runtime, pendingAccount)) return unavailable();
    if (runtime && (!await waitForObservation(runtime.isCurrent(signal), signal) || !stillTracks(runtime))) return unavailable();
    return resolved;
  };
  /** Starts the shared read when the invocation is created, so the first native launch
   * (the Agent itself, started at Session open) does not wait for the Home round trip.
   * Its outcome is observed by every launch through `resolve`, which awaits the same read. */
  const prefetch = () => {
    if (input.nativeRequester === undefined && !input.signal.aborted) void readIdentity().catch(() => undefined);
  };
  return { resolve, isCurrent, prefetch };
}
