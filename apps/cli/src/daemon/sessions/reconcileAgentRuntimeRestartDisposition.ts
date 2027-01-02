import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';

import { resolveEngineRuntimeContribution } from '@/agent/runtime/registry/engineRegistry/contributions';
import {
  acquireAuthoritativePluginRuntimeRegistryLease,
} from '@/plugins/runtime/reload/runtimeLease';

import { readProcessIdentityByPid } from '../processIdentity';
import { readLiveVersionedRunnerExecutableRelease } from '../sessionRunnerRuntime/resolveRunnerEntrypointIdentity';
import { usesConnectedAccountModel } from '../processSupervision/sparedHeldAgents';
import type { TrackedSession } from '../types';
import { resolveTrackedSessionCatalogAgentId } from './resolveTrackedSessionCatalogAgentId';
import { resolveTrackedSessionRunnerIdentity } from './sessionReportCorrelation';
import type { StopSessionResult } from './stopSessionContract';

type AcquireRegistryLease = typeof acquireAuthoritativePluginRuntimeRegistryLease;

function hasAttachedRunnerAuthority(
  tracked: TrackedSession,
): boolean {
  const sessionId = tracked.happySessionId?.trim() ?? '';
  const authorityFilePath =
    tracked.agentRuntimeDaemonServiceAuthorityFilePath?.trim() ?? '';
  const capabilityHash =
    tracked.agentRuntimeDaemonServiceCapabilityHash?.trim() ?? '';
  const sourceCustody = tracked.runnerAgentSourceCustodyV1;
  const runnerIdentity = resolveTrackedSessionRunnerIdentity(tracked);
  if (!runnerIdentity) return false;
  const { pid: runnerPid, processStartTimeMs, processCommandHash } = runnerIdentity;

  return sessionId.length > 0
    && authorityFilePath.length > 0
    && capabilityHash.length > 0
    && sourceCustody !== undefined
    && Number.isInteger(runnerPid)
    && runnerPid > 0
    && typeof processStartTimeMs === 'number'
    && Number.isInteger(processStartTimeMs)
    && processStartTimeMs >= 0
    && /^[a-f0-9]{64}$/u.test(processCommandHash ?? '');
}

/**
 * Resolves restart survivors only after the daemon has published its current
 * authoritative plugin generation. A native Agent session's runtime handle is
 * process-local, so exact process identity can preserve retirement custody but
 * cannot make the session usable in the successor daemon.
 */
export async function reconcileAgentRuntimeRestartDisposition(params: Readonly<{
  trackedSessions: Iterable<TrackedSession>;
  acquireRegistryLease?: AcquireRegistryLease;
  retireSession?: (sessionId: string, legacyTerminal?: TrackedSession) => Promise<StopSessionResult>;
  legacyTerminals?: Readonly<{
    channel: string | null | undefined;
    readProcessIdentity?: typeof readProcessIdentityByPid;
    ownsSession: (tracked: TrackedSession) => Promise<boolean>;
  }>;
  isShuttingDown?: () => boolean;
  /**
   * Startup-only ordering fence. A runner carrying the stable V2 authority
   * path remains attach-pending until the session-control owner has had the
   * opportunity to verify its exact process identity and refresh the document.
   */
  deferRunnerAuthorityReattach?: boolean;
}>): Promise<readonly Readonly<{
  sessionId: string;
  result: StopSessionResult;
}>[]> {
  if (params.isShuttingDown?.() === true) return [];

  const survivors = Array.from(params.trackedSessions)
    .filter((tracked) => tracked.reattachedFromDiskMarker === true);
  if (survivors.length === 0) return [];

  const restartUnavailableSessionIds = new Set<string>();
  const rememberRestartUnavailableSession = (tracked: TrackedSession): void => {
    tracked.agentRuntimeRunnerRestartDisposition =
      'runner_authority_unavailable';
    const sessionId = tracked.happySessionId?.trim() ?? '';
    // Terminal retirement is admitted separately and names the exact old process.
    if (sessionId && tracked.startedBy !== 'terminal') restartUnavailableSessionIds.add(sessionId);
  };
  for (const tracked of survivors) {
    // Older Connected Account launches used a daemon-owned address. An admitted
    // runner-owned gateway reattaches through the same authority as a saved Provider.
    if (
      tracked.agentRuntimeRunnerRestartDisposition
        === 'runner_authority_unavailable'
      || (tracked.startedBy !== 'terminal' && usesConnectedAccountModel(tracked)
        && !tracked.spawnOptions?.connectedAccountProviderAdmissionV1)
    ) {
      rememberRestartUnavailableSession(tracked);
    }
  }
  const unresolved = survivors.filter(
    (tracked) => {
      if (
        tracked.agentRuntimeRunnerRestartDisposition
          === 'runner_authority_unavailable'
      ) return false;
      if (hasAttachedRunnerAuthority(tracked)) return false;
      return !(
        params.deferRunnerAuthorityReattach === true
        && tracked.agentRuntimeDaemonServiceAuthorityFilePath
      );
    },
  );
  if (unresolved.length > 0) {
    const lease = await (
      params.acquireRegistryLease ?? acquireAuthoritativePluginRuntimeRegistryLease
    )();
    try {
      if (params.isShuttingDown?.() === true) return [];
      for (const tracked of unresolved) {
        if (resolveTrackedSessionCatalogAgentId(tracked)) {
          rememberRestartUnavailableSession(tracked);
          continue;
        }
        if (tracked.spawnOptions?.backendTarget?.sourceKind === 'configured') {
          continue;
        }
        const backendId = tracked.spawnOptions?.backendTarget?.backendId?.trim() ?? '';
        if (!backendId) continue;
        const backend = resolveEngineRuntimeContribution(
          lease.registry.contributes,
          backendId,
        );
        if (!backend) continue;
        rememberRestartUnavailableSession(tracked);
      }
    } finally {
      await lease.release();
    }
  }

  if (!params.retireSession) return [];

  const retirementResults: Array<Readonly<{
    sessionId: string;
    result: StopSessionResult;
  }>> = [];
  for (const sessionId of restartUnavailableSessionIds) {
    if (params.isShuttingDown?.() === true) break;
    retirementResults.push({
      sessionId,
      result: await params.retireSession(sessionId),
    });
  }
  if (params.legacyTerminals?.channel !== 'stable') return retirementResults;
  const readIdentity = params.legacyTerminals.readProcessIdentity ?? readProcessIdentityByPid;
  for (const tracked of survivors) {
    if (params.isShuttingDown?.() === true) break;
    const sessionId = tracked.happySessionId;
    if (tracked.startedBy !== 'terminal' || !sessionId || tracked.hostedSession
      || tracked.stopRequestedAtMs !== undefined) continue;
    const runner = resolveTrackedSessionRunnerIdentity(tracked);
    if (!runner || runner.pid !== tracked.pid || runner.processStartTimeMs === undefined) continue;
    const live = await readIdentity(runner.pid, { fields: ['executablePath'] });
    if (!live || live.pid !== runner.pid || live.processOwnership !== 'self'
      || live.processStartTimeMs !== runner.processStartTimeMs || !live.executablePath) continue;
    const version = readLiveVersionedRunnerExecutableRelease(live.executablePath);
    if (!version || compareSemVer(version, '0.3.0-0') !== -1) continue;
    if (!await params.legacyTerminals.ownsSession(tracked)) continue;
    if (params.isShuttingDown?.() === true) break;
    if (tracked.stopRequestedAtMs !== undefined || tracked.happySessionId !== sessionId
      || tracked.processStartTimeMs !== runner.processStartTimeMs) continue;

    rememberRestartUnavailableSession(tracked);
    retirementResults.push({ sessionId, result: await params.retireSession(sessionId, tracked) });
  }
  return retirementResults;
}
