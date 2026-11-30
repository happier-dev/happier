import { parseOptionalBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';

/** Existing Q1 default shared by acquired snapshots and persistence freshness. */
export const DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS = 60_000;

function parsePositiveInt(raw: unknown, maximum = 2_147_483_647): number | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  // Timer options use the native delay ceiling; counts use the safe integer domain.
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maximum) return null;
  return parsed;
}

export function resolveConnectedServiceQuotasDaemonOptions(env: NodeJS.ProcessEnv): Readonly<{
  fetchTimeoutMs?: number;
  quotaPersistenceMaxConsecutiveFailures?: number;
  discoveryEnabled: boolean;
  probeIntervalMs: number;
  discoveryIntervalMs: number;
}> {
  const timeoutMs = parsePositiveInt(env.HAPPIER_CONNECTED_SERVICES_QUOTAS_FETCH_TIMEOUT_MS);
  const quotaPersistenceMaxConsecutiveFailures = parsePositiveInt(
    env.HAPPIER_CONNECTED_SERVICES_QUOTA_IN_BAND_MAX_CONSECUTIVE_FAILURES,
    Number.MAX_SAFE_INTEGER,
  );

  const discoveryEnabled = parseOptionalBooleanEnv(env.HAPPIER_CONNECTED_SERVICES_QUOTAS_DISCOVERY_ENABLED);
  const probeIntervalMs = parsePositiveInt(env.HAPPIER_CONNECTED_SERVICES_QUOTAS_TICK_MS) ?? 60_000;
  const discoveryIntervalParsed = parsePositiveInt(env.HAPPIER_CONNECTED_SERVICES_QUOTAS_DISCOVERY_INTERVAL_MS);
  const discoveryIntervalMs =
    discoveryIntervalParsed ?? 15 * 60_000;

  return {
    ...(timeoutMs === null ? {} : { fetchTimeoutMs: timeoutMs }),
    ...(quotaPersistenceMaxConsecutiveFailures === null ? {} : { quotaPersistenceMaxConsecutiveFailures }),
    discoveryEnabled: discoveryEnabled === null ? true : discoveryEnabled,
    probeIntervalMs,
    discoveryIntervalMs,
  };
}
