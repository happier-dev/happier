import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { classifyIrohHomeCarrierFailure, IrohError } from '@happier-dev/iroh-native/node';
import type { HomeCarrierPolicyFailureClassification } from '@happier-dev/cli-common/homeEnrollment';

import { allowsHomeCarrierFallbackAfterApplicationProbe } from '@/api/connection/classifyTransportErrorToProbeResult';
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
export function classifyDaemonHomeCarrierFailure(error: unknown): HomeCarrierPolicyFailureClassification {
  if (error instanceof DaemonHomeReadinessError) {
    return { fallbackAllowed: allowsHomeCarrierFallbackAfterApplicationProbe(error, error.probe) };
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
