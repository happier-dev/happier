import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { classifyIrohHomeCarrierFailure, IrohError } from '@happier-dev/iroh-native/node';
import type { HomeCarrierPolicyFailureClassification } from '@happier-dev/cli-common/homeEnrollment';

import { allowsHomeCarrierFallbackAfterApplicationProbe } from '@/api/connection/classifyTransportErrorToProbeResult';
import { HOME_IDENTITY_MISMATCH_FAILURE_CODE } from '@/api/connection/createLoopbackReadinessProbe';
import { logger } from '@/ui/logger';

type FailedReadinessProbeResult = Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>>;

export class DaemonHomeReadinessError extends Error {
  readonly code: string | undefined;

  constructor(
    readonly probe: FailedReadinessProbeResult,
  ) {
    super(probe.errorMessage ?? `Home transport readiness failed: ${probe.status}`);
    this.code = probe.status === 'server_unreachable' ? probe.failure?.code : undefined;
  }
}

export function isMissingDaemonHomeCertificate(error: unknown): error is DaemonHomeReadinessError {
  return error instanceof DaemonHomeReadinessError
    && error.probe.status === 'server_unreachable'
    && error.probe.failure?.code === 'client_certificate_unavailable'
    && error.probe.failure.reason === 'missing';
}

/** Adapt daemon readiness outcomes; native failure policy stays shared. */
export function classifyDaemonHomeCarrierFailure(
  error: unknown,
  savedHttpsCandidate?: Readonly<{ named: boolean; certificateConfigured: boolean }>,
): HomeCarrierPolicyFailureClassification {
  if (error instanceof DaemonHomeReadinessError) {
    const probe = error.probe;
    if (savedHttpsCandidate) {
      const identityMismatch = probe.status === 'auth_failed'
        ? probe.reasonCode === HOME_IDENTITY_MISMATCH_FAILURE_CODE
        : error.code === HOME_IDENTITY_MISMATCH_FAILURE_CODE;
      if (identityMismatch && !savedHttpsCandidate.named && !savedHttpsCandidate.certificateConfigured) {
        return { fallbackAllowed: true };
      }

      // The daemon may try its declared HTTPS route after an inferred saved
      // candidate closes without answering. The declared route is verified separately.
      if (!savedHttpsCandidate.named && probe.status === 'server_unreachable'
        && probe.failure?.code === 'client_certificate_unavailable' && probe.failure.reason === 'handshake_closed') {
        return { fallbackAllowed: true };
      }
    }
    return { fallbackAllowed: allowsHomeCarrierFallbackAfterApplicationProbe(error, probe) };
  }
  const classification = classifyIrohHomeCarrierFailure(error);
  if (classification.fallbackAllowed) {
    const reason = error instanceof IrohError
      && error.code !== 'transport_closed' && error.code !== 'transport' && error.code !== 'unknown'
      ? error.code : 'transport_closed_unknown';
    logger.warnLocalFile('[DAEMON RUN] Iroh Home acquisition unavailable; evaluating declared HTTPS', { reason });
  }
  return classification;
}
