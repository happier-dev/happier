import { DaemonHomeRouteObservationSchema, type DaemonHomeRouteObservation } from '@happier-dev/protocol';
import { formatHomeCertificateFailureReason } from '@/server/homeClientCertificateFiles';

export function readPublishedDaemonHomeRoute(value: unknown): DaemonHomeRouteObservation | undefined {
  return DaemonHomeRouteObservationSchema.safeParse(value).data;
}

export function formatPublishedDaemonHomeRoute(observation: DaemonHomeRouteObservation): string {
  if (observation.carrier === null) {
    return 'proxyReason' in observation
      ? 'Protected Home proxy configuration is invalid'
      : formatHomeCertificateFailureReason(observation.certificateReason);
  }
  if (observation.carrier === 'standard') return 'Standard';
  return observation.certificateReason === 'missing' ? 'Iroh (HTTPS client certificate missing)' : 'Iroh';
}
