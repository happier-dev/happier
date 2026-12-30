import { DEFAULT_CONNECTED_SERVICE_QUOTA_PROBE_INTERVAL_MS } from '../quotas/resolveConnectedServiceQuotasDaemonOptions';

export const DEFAULT_RUNTIME_AUTH_RECOVERY_BASE_BACKOFF_MS = 1_000;

/** Anchor a quota recheck to the observation so waiters sharing it use the same deadline. */
export function resolvePostResetQuotaCheckAtMs(resetAtMs: number, observedAtMs: number): number {
  return observedAtMs + Math.min(DEFAULT_CONNECTED_SERVICE_QUOTA_PROBE_INTERVAL_MS,
    Math.max(DEFAULT_RUNTIME_AUTH_RECOVERY_BASE_BACKOFF_MS, observedAtMs - resetAtMs));
}
