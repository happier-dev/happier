import { describe, expect, it } from 'vitest';

import { resolveConnectedServiceQuotasDaemonOptions } from './resolveConnectedServiceQuotasDaemonOptions';

describe('resolveConnectedServiceQuotasDaemonOptions', () => {
  it('has no fetch deadline unless explicitly configured', () => {
    const opts = resolveConnectedServiceQuotasDaemonOptions({});
    expect(opts.fetchTimeoutMs).toBeUndefined();
    expect(opts.discoveryIntervalMs).toBe(15 * 60_000);
    expect(opts.probeIntervalMs).toBe(60_000);
  });

  it('retains the existing quota acquisition cadence independently of persistence freshness', () => {
    expect(resolveConnectedServiceQuotasDaemonOptions({ HAPPIER_CONNECTED_SERVICES_QUOTAS_TICK_MS: '12345' }).probeIntervalMs).toBe(12_345);
    expect(resolveConnectedServiceQuotasDaemonOptions({ HAPPIER_CONNECTED_SERVICES_QUOTAS_TICK_MS: '-1' }).probeIntervalMs).toBe(60_000);
    expect(resolveConnectedServiceQuotasDaemonOptions({ HAPPIER_CONNECTED_SERVICES_QUOTAS_TICK_MS: '1234' }).probeIntervalMs).toBe(1_234);
    expect(resolveConnectedServiceQuotasDaemonOptions({ HAPPIER_CONNECTED_SERVICES_QUOTAS_TICK_MS: '99999999' }).probeIntervalMs).toBe(99_999_999);
    expect(resolveConnectedServiceQuotasDaemonOptions({ HAPPIER_CONNECTED_SERVICES_QUOTAS_TICK_MS: '2147483648' }).probeIntervalMs).toBe(60_000);
  });

  it('uses provided fetch timeout when valid', () => {
    const opts = resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTAS_FETCH_TIMEOUT_MS: '12345',
    });
    expect(opts.fetchTimeoutMs).toBe(12_345);
  });

  it('opts into a persistence retry budget only when configured, without a private hundred-attempt ceiling', () => {
    expect(resolveConnectedServiceQuotasDaemonOptions({}).quotaPersistenceMaxConsecutiveFailures).toBeUndefined();
    expect(resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTA_IN_BAND_MAX_CONSECUTIVE_FAILURES: '1000',
    }).quotaPersistenceMaxConsecutiveFailures).toBe(1000);
  });

  it('honors configured fetch timeouts without private lower or upper ceilings', () => {
    const tooLow = resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTAS_FETCH_TIMEOUT_MS: '100',
    });
    expect(tooLow.fetchTimeoutMs).toBe(100);

    const tooHigh = resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTAS_FETCH_TIMEOUT_MS: '999999',
    });
    expect(tooHigh.fetchTimeoutMs).toBe(999999);
  });

  it('falls back when fetch timeout is not an int', () => {
    const opts = resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTAS_FETCH_TIMEOUT_MS: 'nope',
    });
    expect(opts.fetchTimeoutMs).toBeUndefined();
  });

  it('honors the pool membership discovery interval', () => {
    const shorter = resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTAS_DISCOVERY_INTERVAL_MS: '1234',
    });
    expect(shorter.discoveryIntervalMs).toBe(1234);

    const longer = resolveConnectedServiceQuotasDaemonOptions({
      HAPPIER_CONNECTED_SERVICES_QUOTAS_DISCOVERY_INTERVAL_MS: '90000',
    });
    expect(longer.discoveryIntervalMs).toBe(90_000);
  });

});
