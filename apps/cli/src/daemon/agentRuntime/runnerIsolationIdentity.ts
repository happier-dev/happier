import { isDeepStrictEqual } from 'node:util';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { configuration } from '@/configuration';
import { selectHostRequesterExecutionIdentity, type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { resolveRequesterSessionExecutionIdentityForHost, type RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { captureOrdinaryRequesterSessionAccountCustodyForHost } from '@/daemon/sessionEncryption/ordinaryRequesterSessionAccountCustody';
import type { RequesterAccountActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { TrackedSession } from '@/daemon/types';
import type { StoredCredentials } from '@/persistence';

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
  readOrigin?: (signal?: AbortSignal) => Promise<CurrentMachineExecutionOriginContext | null>;
  isCurrent(): boolean;
  resolveRuntime?: (signal: AbortSignal) => Promise<RequesterSessionRuntimeContext | null>;
  releaseRuntime(context: RequesterSessionRuntimeContext | null): Promise<void>;
}>) {
  type Qualification = Readonly<{
    runtime: RequesterSessionRuntimeContext | null;
    identity: HostRequesterExecutionIdentity;
    ordinaryCustody?: RequesterAccountActionCustody;
  }>;
  let qualification: { runtime: Qualification['runtime']; result: Promise<Qualification> } | undefined;
  const unavailable = (): HostRequesterExecutionIdentity => ({ kind: 'unknown', reason: 'session_requester_unavailable' });
  const readTrackedRuntime = () => input.tracked.requesterSessionRuntimeContext ?? null;
  const stillTracks = (runtime: Qualification['runtime']) =>
    readTrackedRuntime() === runtime && qualification?.runtime === runtime;
  const attribution = input.tracked.requesterWorkAttributionV1 ?? input.tracked.spawnOptions?.requesterWorkAttributionV1;
  const isCurrent = async (signal = input.signal) => {
    signal.throwIfAborted();
    if (input.signal.aborted || !input.isCurrent() || !input.origin || input.origin.machineId !== input.machineId) return false;
    const current = await waitForObservation(input.readOrigin?.(signal) ?? Promise.resolve(null), signal);
    signal.throwIfAborted();
    return !input.signal.aborted && input.isCurrent() && isDeepStrictEqual(input.origin, current);
  };
  const readIdentity = (borrowed = readTrackedRuntime()): Promise<Qualification> => {
    if (qualification?.runtime === borrowed) return qualification.result;
    // Keep the last tracked qualification on withdrawal so a later launch
    // cannot mistake withdrawn requester custody for an ordinary Session.
    if (!borrowed && qualification) return Promise.resolve({ runtime: null, identity: unavailable() });
    const result = (async (): Promise<Qualification> => {
      const context = {
        happyHomeDir: configuration.happyHomeDir, serverId: input.serverId,
        serverHttpBaseUrl: input.serverBaseUrl, machineId: input.machineId, sessionId: input.sessionId,
        credentials: input.credentials, attribution, runtimeContext: borrowed,
        hostHomeServerIdentityId: input.origin?.machineId === input.machineId ? input.origin.serverIdentityId : null,
        sessionCustodianAccountId: input.custodianAccountId,
        isCurrent: () => isCurrent(), signal: input.signal,
      };
      if (borrowed) {
        return { runtime: borrowed, identity: await resolveRequesterSessionExecutionIdentityForHost(context) };
      }

      const acquired = await input.resolveRuntime?.(input.signal);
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

      if (!stillTracks(null)) return { runtime: null, identity: unavailable() };
      const ordinaryCustody = await captureOrdinaryRequesterSessionAccountCustodyForHost(context);
      if (!ordinaryCustody) return { runtime: null, identity: unavailable() };
      return {
        runtime: null,
        ordinaryCustody,
        identity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: context.hostHomeServerIdentityId,
          hostAccountAgent: { ...ordinaryCustody.attribution, custodianAccountId: ordinaryCustody.attribution.accountId } }),
      };
    })();
    qualification = { runtime: borrowed, result };
    return result;
  };
  const resolve = async (launchSignal?: AbortSignal): Promise<HostRequesterExecutionIdentity> => {
    const signal = launchSignal ? AbortSignal.any([input.signal, launchSignal]) : input.signal;
    signal.throwIfAborted();
    const { identity: resolved, runtime, ordinaryCustody } = await waitForObservation(readIdentity(), signal);
    signal.throwIfAborted();
    if (!await isCurrent(signal) || !stillTracks(runtime)) return unavailable();
    if (runtime && (!await waitForObservation(runtime.isCurrent(signal), signal) || !stillTracks(runtime))) return unavailable();
    if (!runtime && resolved.kind === 'isolated') {
      try {
        if (!ordinaryCustody || !await waitForObservation(ordinaryCustody.isCurrent(), signal)
          || readInstallationIdentityIfExistsSync()?.installationId !== resolved.requester.installationId
          || !await isCurrent(signal) || !stillTracks(null)) return unavailable();
      } catch { signal.throwIfAborted(); return unavailable(); }
      signal.throwIfAborted();
    }
    return resolved;
  };
  /** Starts the shared read when the invocation is created, so the first native launch
   * (the Agent itself, started at Session open) does not wait for the Home round trip.
   * Its outcome is observed by every launch through `resolve`, which awaits the same read. */
  const prefetch = () => {
    if (!input.signal.aborted) void readIdentity().catch(() => undefined);
  };
  return { resolve, isCurrent, prefetch };
}
