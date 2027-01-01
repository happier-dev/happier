import { readFileSync } from 'node:fs';

import { getReleaseRingCatalogEntry, type PublicReleaseRingId, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

import { configuration } from '@/configuration';
import {
  inspectDaemonRunningStateAndCleanupStaleState,
  type DaemonRunningInspection,
} from '@/daemon/controlClient';
import { findAllHappyProcesses, type HappyProcessInfo } from '@/daemon/doctor';
import { resolveComparableCliVersion } from '@/daemon/resolveComparableCliVersion';
import {
  resolveDaemonStartupSourceServiceManagedState,
  type DaemonStartupSource,
} from '@/daemon/ownership/daemonOwnershipMetadata';
import { projectPath } from '@/projectPath';
import {
  daemonProcessMatchesCurrentScope,
  isDaemonProcessForCurrentRuntimeRoot,
} from './daemonProcessScopeIdentity';

import type { DaemonLocallyPersistedState } from '@/persistence';

export type CurrentDaemonOwner = Readonly<{
  status: Extract<DaemonRunningInspection['status'], 'starting' | 'running'>;
  source: 'state' | 'process';
  state: DaemonLocallyPersistedState;
  controlVerified?: true;
  processPresent?: true;
  currentCliVersion: string;
  currentPublicReleaseChannel: PublicReleaseRingLabel;
  versionMatches: boolean;
  releaseChannelMatches: boolean;
  serviceManaged: boolean | null;
  startupSource: DaemonStartupSource | 'unknown';
}>;

export type DaemonOwnerEvaluation =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'compatible'; owner: CurrentDaemonOwner }>
  | Readonly<{ kind: 'conflict'; owner: CurrentDaemonOwner }>;

function resolveCurrentCliVersion(): string {
  return resolveComparableCliVersion({
    fallbackVersion: configuration.currentCliVersion,
    projectRootPath: projectPath(),
    readFileSyncImpl: readFileSync,
  });
}

function readDaemonPublicationCompatibility(
  state: DaemonLocallyPersistedState,
  currentCliVersion: string,
  currentPublicReleaseChannel: PublicReleaseRingLabel,
) {
  const versionMatches = state.startedWithCliVersion === currentCliVersion;
  const releaseChannelMatches = state.startedWithPublicReleaseChannel === currentPublicReleaseChannel;
  const compatible = versionMatches && (releaseChannelMatches || !state.startedWithPublicReleaseChannel);
  return { versionMatches, releaseChannelMatches, compatible };
}

/** A routing hint. Foreground admission still verifies live control and authorizes the operation. */
export async function hasCompatibleDaemonControlPublication(): Promise<boolean> {
  const { readDaemonState } = await import('@/persistence');
  const state = await readDaemonState();
  if (!state?.httpPort || !state.controlToken) return false;
  return readDaemonPublicationCompatibility(
    state,
    resolveCurrentCliVersion(),
    getReleaseRingCatalogEntry(configuration.publicReleaseRing).publicLabel,
  ).compatible;
}

export { isDaemonProcessForCurrentRuntimeRoot } from './daemonProcessScopeIdentity';

async function findStateLessDaemonProcessForCurrentRuntimeRoot(): Promise<HappyProcessInfo | null> {
  if (process.env.NODE_ENV === 'test' && process.env.HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK !== '1') {
    return null;
  }

  const currentRuntimeRoot = projectPath();
  const matching = (await findAllHappyProcesses())
    .filter((processInfo) => isDaemonProcessForCurrentRuntimeRoot(processInfo, currentRuntimeRoot))
    .filter((processInfo) => daemonProcessMatchesCurrentScope(processInfo, { requireScopeIdentity: true }))
    .sort((a, b) => a.pid - b.pid);
  return matching[0] ?? null;
}

export async function evaluateCurrentDaemonOwner(
  expectedReleaseRing: PublicReleaseRingId = configuration.publicReleaseRing,
): Promise<DaemonOwnerEvaluation> {
  const inspection = await inspectDaemonRunningStateAndCleanupStaleState();
  const currentCliVersion = resolveCurrentCliVersion();
  const currentPublicReleaseChannel = getReleaseRingCatalogEntry(expectedReleaseRing).publicLabel;

  if (inspection.status === 'not-running') {
    const processOnlyOwner = await findStateLessDaemonProcessForCurrentRuntimeRoot();
    if (processOnlyOwner) {
      const owner: CurrentDaemonOwner = {
        status: 'running',
        source: 'process',
        state: {
          pid: processOnlyOwner.pid,
          httpPort: 0,
          startedAt: Date.now(),
          startedWithCliVersion: 'unknown',
        },
        currentCliVersion,
        currentPublicReleaseChannel,
        versionMatches: false,
        releaseChannelMatches: false,
        serviceManaged: null,
        startupSource: 'unknown',
      };
      return { kind: 'conflict', owner };
    }
    return { kind: 'none' };
  }
  if (!('state' in inspection)) {
    return { kind: 'none' };
  }

  const state = inspection.state;
  const { versionMatches, releaseChannelMatches, compatible } = readDaemonPublicationCompatibility(
    state, currentCliVersion, currentPublicReleaseChannel,
  );
  const startupSource = state.startupSource ?? 'unknown';
  const owner: CurrentDaemonOwner = {
    status: inspection.status,
    source: 'state',
    state,
    ...(inspection.status === 'running' && inspection.controlVerified ? { controlVerified: true } : {}),
    ...(inspection.status === 'starting' && inspection.processPresent ? { processPresent: true } : {}),
    currentCliVersion,
    currentPublicReleaseChannel,
    versionMatches,
    releaseChannelMatches,
    serviceManaged: resolveDaemonStartupSourceServiceManagedState(state.startupSource, state.serviceLabel),
    startupSource,
  };

  return compatible
    ? { kind: 'compatible', owner }
    : { kind: 'conflict', owner };
}
