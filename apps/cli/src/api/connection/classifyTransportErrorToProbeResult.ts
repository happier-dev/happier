import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import type { ManagedConnectionFailure, ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import { readAuthenticationStatus, readHomeRefusalCode } from '@/api/client/httpStatusError';
import { ConfiguredHomeGatewayRefusal, HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { InvalidHomeProxyConfigurationError } from '@/utils/proxy/resolveProxyForUrl';

type ProtectedHomeReadinessFailure = Extract<ReadinessProbeResult, { status: 'server_unreachable' }> & Readonly<{
  failure: ManagedConnectionFailure & Readonly<{
    code: InvalidHomeProxyConfigurationError['code'] | ConfiguredHomeGatewayRefusal['code'] | HomeClientCertificateUnavailableError['code'];
  }>;
}>;

export function readProtectedHomeReadinessFailure(error: unknown): ProtectedHomeReadinessFailure | undefined {
  if (error instanceof InvalidHomeProxyConfigurationError) {
    return {
      status: 'server_unreachable',
      errorMessage: error.message,
      failure: { code: error.code, retryable: false },
    };
  }
  if (error instanceof ConfiguredHomeGatewayRefusal) {
    return { status: 'server_unreachable', errorMessage: error.message,
      failure: { code: error.code, reason: error.reason, status: error.status, retryable: error.retryable } };
  }
  if (!(error instanceof HomeClientCertificateUnavailableError)) return undefined;
  return {
    status: 'server_unreachable',
    errorMessage: error.message,
    failure: { code: error.code, reason: error.reason,
      retryable: error.reason !== 'invalid_configuration' && error.reason !== 'managed_identity_unavailable' },
  };
}

/**
 * The one answer to "is this failed transport connect a terminal authentication
 * failure, or just unreachable?".
 *
 * The managed connection supervisor treats every failed `connect()` as
 * `server_unreachable` unless a classifier says otherwise, so a supervisor that
 * supplies none can never fire `onAuthFailed`: a Home that revoked the
 * credential puts that connection into the offline retry loop instead of the
 * intended terminal stop. The decision is transport-agnostic — it reads the
 * authentication status the shared HTTP error owner already exposes — so every
 * supervisor consumes this rather than restating it.
 */
export function classifyTransportErrorToProbeResult(
  error: unknown,
): Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>> | null {
  const protectedHomeFailure = readProtectedHomeReadinessFailure(error);
  if (protectedHomeFailure) return protectedHomeFailure;
  const statusCode = readAuthenticationStatus(error);
  if (!statusCode) return null;
  const reasonCode = readHomeRefusalCode(error);
  return {
    status: 'auth_failed',
    statusCode,
    ...(reasonCode ? { reasonCode } : {}),
    errorMessage: error instanceof Error ? error.message : 'Authentication failed',
  };
}

/** Only an availability failure allows another carrier to acquire the Home. */
export function allowsHomeCarrierFallbackAfterApplicationProbe(
  error: unknown,
  readiness?: Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>>,
): boolean {
  if (!readiness) return error instanceof HomeCarrierPolicyError && error.code === 'unavailable';
  return readiness.status === 'retry_later' || (readiness.status === 'server_unreachable' && !readiness.failure);
}
