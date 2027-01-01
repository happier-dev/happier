import { createHttpStatusError, readHomeGatewayPageError } from '@/api/client/httpStatusError';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';

/** A background owed-key pass relies on the existing feed retry when the Home cannot name itself. */
export function throwIfSessionOwedKeyHomeUnavailable(snapshot: CliServerFeaturesSnapshot): void {
  if (snapshot.status !== 'error') return;
  const { httpStatus, homeRefusalCode, reason, retryLater, transportCategory } = snapshot;
  const gateway = snapshot.homeGatewayPage && httpStatus !== undefined ? readHomeGatewayPageError(httpStatus, undefined) : undefined;
  const httpFailure = gateway ?? (httpStatus === 429 || httpStatus === 503
    ? createHttpStatusError(httpStatus, 'Unable to read the Home identity for owed Session keys', homeRefusalCode)
    : undefined);
  if (httpFailure) throw Object.assign(httpFailure, { retryAfterMs: retryLater?.retryAfterMs });
  if (reason === 'timeout' || (reason === 'network' && transportCategory !== 'tls_error')) {
    throw Object.assign(new Error('Unable to read the Home identity for owed Session keys'),
      { code: reason === 'timeout' ? 'ETIMEDOUT' : 'ERR_NETWORK' });
  }
}
