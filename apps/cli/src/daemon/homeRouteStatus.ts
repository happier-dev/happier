import { DaemonHomeRouteObservationSchema, type DaemonHomeRouteObservation } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { resolveManagedCliToolNameForRing } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import { readCliProcessReleaseRing } from '@/cli/runtime/publicReleaseChannel';
import { formatHomeSignInAgain } from '@/auth/formatHomeSignInAgain';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { describeHomeCertificateFailure, describeHomeGatewayRefusal, HOME_GATEWAY_REFUSAL_REASON } from '@/server/homeClientCertificateFiles';

export const daemonWaitingForHomeMessage = 'The daemon is running and waits for its Home';

const homeWaitingMessages = {
  home_unreachable: 'Can’t reach this Home at its saved address. This computer keeps trying and connects when the Home is back.',
  home_identity_mismatch: 'A different Home is answering at this Home’s address. Your sign-in was not sent and is kept; this computer connects when your Home is back.',
} as const;

/** Why a computer is waiting for its saved Home. */
export function readSavedHttpHomeWait(readiness: Exclude<ReadinessProbeResult, { status: 'ready' }>) {
  const mismatch = readiness.status === 'server_unreachable' && readiness.failure?.code === 'home_identity_mismatch';
  return { carrier: null, waitingReason: mismatch ? 'home_identity_mismatch' : 'home_unreachable' } as const;
}

export function readDaemonHomeGatewayRefusal(readiness: ReadinessProbeResult): DaemonHomeRouteObservation | undefined {
  const failure = readiness.status === 'server_unreachable' ? readiness.failure : undefined;
  if (failure?.reason !== HOME_GATEWAY_REFUSAL_REASON || failure.status === undefined) return undefined;
  return { carrier: null, readinessRefusal: { status: failure.status, retryable: failure.retryable } };
}

export function isDaemonWaitingForSignIn(homeRoute: DaemonHomeRouteObservation | undefined): boolean {
  return homeRoute?.carrier === null && 'waitingReason' in homeRoute && homeRoute.waitingReason === 'sign_in_refused';
}

export function readPublishedDaemonHomeRoute(value: unknown): DaemonHomeRouteObservation | undefined {
  return DaemonHomeRouteObservationSchema.safeParse(value).data;
}

/**
 * Why a starting daemon can't go on before somebody repairs its Home connection. Waiting longer for it shows nothing new.
 * A Home that is only away for a moment, or a gateway that only dropped the connection, is no such reason.
 */
export function readDaemonStartBlockedByHome(
  inspection: Readonly<{ status: string; state?: Readonly<{ homeRoute?: DaemonHomeRouteObservation }> | null }>,
): DaemonHomeRouteObservation | undefined {
  const homeRoute = inspection.status === 'starting' ? inspection.state?.homeRoute : undefined;
  if (homeRoute?.carrier !== null) return undefined;
  const connectsByItself = 'waitingReason' in homeRoute ? homeRoute.waitingReason === 'home_unreachable'
    : 'readinessRefusal' in homeRoute ? homeRoute.readinessRefusal.retryable
      : 'certificateReason' in homeRoute && homeRoute.certificateReason === 'handshake_closed';
  return connectsByItself ? undefined : homeRoute;
}

/** A signed-in, unregistered Machine only needs a probe when no refusal already explains it. */
export async function readUnregisteredHomeCompatibility(params: Readonly<{
  serverUrl: string;
  authenticated: boolean;
  homeRoute?: DaemonHomeRouteObservation;
  signInRefusal?: string | null;
}>): Promise<typeof import('@/features/serverFeaturesClient').OLDER_HOME_CODE | undefined> {
  if (!params.authenticated || params.homeRoute?.carrier === null || params.signInRefusal) return undefined;
  const { fetchServerFeaturesSnapshot, isOlderHome, OLDER_HOME_CODE } = await import('@/features/serverFeaturesClient');
  const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: params.serverUrl });
  return isOlderHome(snapshot) ? OLDER_HOME_CODE : undefined;
}

export async function formatPublishedDaemonHomeRoute(observation: DaemonHomeRouteObservation): Promise<string> {
  if (observation.carrier === null) {
    if ('waitingReason' in observation) {
      if (observation.waitingReason === 'sign_in_refused') {
        const command = resolveManagedCliToolNameForRing(readCliProcessReleaseRing());
        return formatHomeSignInAgain(command);
      }
      const message = homeWaitingMessages[observation.waitingReason];
      if (observation.waitingReason !== 'home_identity_mismatch') return message;
      const [{ configuration }, { formatDifferentHomeRefusal, getServerProfile }] = await Promise.all([
        import('@/configuration'), import('@/server/serverProfiles')]);
      // A Home chosen by address for one command has no saved entry to replace.
      const profile = await getServerProfile(configuration.activeServerId).catch(() => null);
      return profile ? `${formatDifferentHomeRefusal(profile)} Otherwise do nothing: your sign-in was not sent and is kept, `
        + 'and this computer connects when your Home is back.' : message;
    }
    if ('readinessRefusal' in observation) {
      const { status, retryable } = observation.readinessRefusal;
      return describeHomeGatewayRefusal(status)
        + (retryable ? ' This computer keeps trying this address.' : '');
    }
    if ('proxyReason' in observation) return 'Protected Home proxy configuration is invalid';
    const { configuration } = await import('@/configuration');
    return describeHomeCertificateFailure(observation.certificateReason, configuration.activeServerId, {
      restartServiceAfterChoosingFiles: true,
    });
  }
  if (observation.carrier === 'standard') return 'Standard';
  return observation.certificateReason === 'missing' ? 'Iroh (HTTPS client certificate missing)' : 'Iroh';
}
