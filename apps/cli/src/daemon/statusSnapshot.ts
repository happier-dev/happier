import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import type { DoctorSnapshot } from '@happier-dev/protocol';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import { readDaemonState } from '@/persistence';
import { inspectPublishedDaemonPresence, readPublishedDaemonRunState } from './controlLiveness';
import { resolveDaemonServiceInstallationSnapshotFromEnv } from '@/daemon/service/cli';
import { readPublishedDaemonHomeRoute } from './homeRouteStatus';

type WireDaemonStatus = NonNullable<DoctorSnapshot['daemonStatus']>;
/** Local daemon facts keep the recorded release ring; the doctor wire projection narrows it. */
export type DaemonStatusSnapshot = Omit<WireDaemonStatus, 'daemon'> & {
  daemon: Omit<WireDaemonStatus['daemon'], 'startedWithPublicReleaseChannel'> & {
    startedWithPublicReleaseChannel?: PublicReleaseRingLabel | null;
  };
};

function resolveComparableKey(rawUrl: string): string | null {
  const value = String(rawUrl ?? '').trim();
  if (!value) {
    return null;
  }
  try {
    return createServerAddressComparableKey(value);
  } catch {
    return null;
  }
}

async function readDaemonAndServiceStatus() {
  const [serviceSnapshot, daemonObservation] = await Promise.all([
    resolveDaemonServiceInstallationSnapshotFromEnv(),
    (async () => {
      const daemonState = await readDaemonState().catch(() => null);
      const pid = typeof daemonState?.pid === 'number' ? daemonState.pid : null;
      return { daemonState, pid, runState: await readPublishedDaemonRunState(pid != null ? daemonState : null, configuration.daemonLockFile) };
    })(),
  ]);
  const { daemonState, pid, runState } = daemonObservation;
  const daemonServiceLabel = typeof daemonState?.serviceLabel === 'string' ? daemonState.serviceLabel : null;
  const daemonServiceManaged = resolveDaemonStartupSourceServiceManagedState(daemonState?.startupSource, daemonServiceLabel);
  // An authenticated publication can confirm takeover while the platform probe lags.
  const needsServiceProof = !serviceSnapshot.installed && daemonServiceManaged === true
    && daemonServiceLabel != null && daemonServiceLabel === serviceSnapshot.label;
  let controlVerified = runState.controlVerified;
  // The run state asks the control of a visible daemon only when it published readiness.
  if (needsServiceProof && runState.running && daemonState?.controlToken && daemonState.machineControlReady !== true && !controlVerified) {
    const presence = await inspectPublishedDaemonPresence(daemonState).catch(() => null);
    controlVerified = presence?.status === 'running' && presence.controlVerified;
  }
  return { daemonState, runState, pid, daemonServiceLabel, daemonServiceManaged, serviceSnapshot,
    serviceInstalled: serviceSnapshot.installed || (needsServiceProof && controlVerified) };
}

export async function readDaemonStatusSnapshot(): Promise<DaemonStatusSnapshot> {
  const [readiness, status] = await Promise.all([
    resolveActiveServerAuthReadiness(),
    readDaemonAndServiceStatus(),
  ]);
  const { daemonState, runState: { running: daemonRunning, healthy: daemonHealthy }, pid, daemonServiceLabel, daemonServiceManaged,
    serviceInstalled, serviceSnapshot } = status;
  const activeServerId = configuration.activeServerId;
  const localServerUrl = configuration.apiServerUrl !== configuration.serverUrl
    ? configuration.apiServerUrl : null;

  const machineId = readiness.machineId;
  const accountId = readiness.credentials?.token ? readAccountIdFromToken(readiness.credentials.token) : null;
  const homeRoute = daemonRunning ? readPublishedDaemonHomeRoute(daemonState?.homeRoute) : undefined;

  return {
    server: {
      activeServerId,
      serverUrl: configuration.serverUrl,
      localServerUrl,
      publicServerUrl: configuration.publicServerUrl,
      webappUrl: configuration.webappUrl,
      comparableKey: resolveComparableKey(configuration.publicServerUrl || configuration.serverUrl),
    },
    daemon: {
      running: daemonRunning,
      healthy: daemonHealthy,
      pid,
      httpPort: typeof daemonState?.httpPort === 'number' && daemonState.httpPort > 0 ? daemonState.httpPort : null,
      startedWithCliVersion: typeof daemonState?.startedWithCliVersion === 'string'
        ? daemonState.startedWithCliVersion
        : undefined,
      startedWithPublicReleaseChannel: daemonState?.startedWithPublicReleaseChannel ?? null,
      runtimeId: typeof daemonState?.runtimeId === 'string' ? daemonState.runtimeId : undefined,
      startupSource: typeof daemonState?.startupSource === 'string' ? daemonState.startupSource : undefined,
      serviceManaged: daemonServiceManaged,
      serviceLabel: daemonServiceLabel,
      ...(homeRoute ? { homeRoute } : {}),
    },
    service: {
      installed: serviceInstalled,
      autostart: serviceSnapshot.autostart ?? null,
      running: serviceInstalled && daemonRunning,
    },
    auth: {
      authenticated: readiness.authenticated,
      credentialState: readiness.credentialState,
      machineRegistered: readiness.machineRegistered,
      machineRegistrationState: readiness.machineRegistrationState,
      machineId,
      needsAuth: readiness.unusableReason !== null || !readiness.machineRegistered,
      accountId,
      accountLabel: readiness.accountLabel,
    },
  };
}
import { resolveDaemonStartupSourceServiceManagedState } from '@/daemon/ownership/daemonOwnershipMetadata';
