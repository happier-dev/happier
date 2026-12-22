import { DaemonHomeRouteObservationSchema, type DaemonHomeRouteObservation } from '@happier-dev/protocol';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { formatHomeCertificateFailureReason } from '@/server/homeClientCertificateFiles';

const homeWaitingMessages = {
  home_unreachable: 'Can’t reach this Home at its saved address. This computer keeps trying and connects when the Home is back.',
  home_identity_mismatch: 'A different Home is answering at this Home’s address. Your sign-in was not sent and is kept; this computer connects when your Home is back. If you reinstalled it, run happier auth logout, then sign in by email or recovery key.',
} as const;

/** Why a computer is waiting for the Home saved at a plain http address. */
export function readSavedHttpHomeWait(readiness: Exclude<ReadinessProbeResult, { status: 'ready' }>) {
  const mismatch = readiness.status === 'server_unreachable' && readiness.failure?.code === 'home_identity_mismatch';
  return { carrier: null, waitingReason: mismatch ? 'home_identity_mismatch' : 'home_unreachable' } as const;
}

export function readPublishedDaemonHomeRoute(value: unknown): DaemonHomeRouteObservation | undefined {
  return DaemonHomeRouteObservationSchema.safeParse(value).data;
}

export function formatPublishedDaemonHomeRoute(observation: DaemonHomeRouteObservation): string {
  if (observation.carrier === null) {
    if ('waitingReason' in observation) return homeWaitingMessages[observation.waitingReason];
    return 'proxyReason' in observation
      ? 'Protected Home proxy configuration is invalid'
      : formatHomeCertificateFailureReason(observation.certificateReason);
  }
  if (observation.carrier === 'standard') return 'Standard';
  return observation.certificateReason === 'missing' ? 'Iroh (HTTPS client certificate missing)' : 'Iroh';
}
