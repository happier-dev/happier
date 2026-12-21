import { isPidPresent } from '@happier-dev/cli-common/process';
import { createServerUrlComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import type { DoctorSnapshot } from '@happier-dev/protocol';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import { readDaemonState } from '@/persistence';
import { inspectPublishedDaemonPresence } from './controlLiveness';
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
    return createServerUrlComparableKey(value);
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
      const daemonRunning = pid != null && isPidPresent(pid);
      const verifiedHealthRead = daemonRunning && daemonState?.controlToken && daemonState.machineControlReady === true;
      const healthPresence = verifiedHealthRead ? await inspectPublishedDaemonPresence(daemonState).catch(() => null) : null;
      return { daemonState, pid, daemonRunning, verifiedHealthRead, healthPresence };
    })(),
  ]);
  const { daemonState, pid, daemonRunning, verifiedHealthRead, healthPresence } = daemonObservation;
  const daemonServiceLabel = typeof daemonState?.serviceLabel === 'string' ? daemonState.serviceLabel : null;
  const daemonServiceManaged = resolveDaemonStartupSourceServiceManagedState(daemonState?.startupSource, daemonServiceLabel);
  // An authenticated publication can confirm takeover while the platform probe lags.
  const needsServiceProof = !serviceSnapshot.installed && daemonServiceManaged === true
    && daemonServiceLabel != null && daemonServiceLabel === serviceSnapshot.label;
  const publishedPresence = !verifiedHealthRead && needsServiceProof && daemonRunning && daemonState?.controlToken
    ? await inspectPublishedDaemonPresence(daemonState).catch(() => null) : healthPresence;
  return { daemonState, daemonRunning, pid, daemonServiceLabel, daemonServiceManaged, publishedPresence, needsServiceProof, serviceSnapshot };
}

export async function readDaemonStatusSnapshot(): Promise<DaemonStatusSnapshot> {
  const [readiness, status] = await Promise.all([
    resolveActiveServerAuthReadiness(),
    readDaemonAndServiceStatus(),
  ]);
  const { daemonState, daemonRunning, pid, daemonServiceLabel, daemonServiceManaged, publishedPresence, needsServiceProof, serviceSnapshot } = status;
  const activeServerId = configuration.activeServerId;
  const localServerUrl = configuration.apiServerUrl !== configuration.serverUrl
    ? configuration.apiServerUrl : null;

  const machineId = readiness.machineId;
  const accountId = readiness.credentials?.token ? readAccountIdFromToken(readiness.credentials.token) : null;
  const currentPublication = publishedPresence?.status === 'running' && publishedPresence.controlVerified
    ? publishedPresence : null;
  let daemonHealthy: boolean | null = daemonRunning ? daemonState?.machineControlReady ?? null : false;
  if (daemonHealthy === true) daemonHealthy = currentPublication?.machineControlReady ?? null;
  const serviceInstalled = serviceSnapshot.installed || (needsServiceProof && currentPublication !== null);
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
