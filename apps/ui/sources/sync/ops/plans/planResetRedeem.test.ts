import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { getAccountPlanEntry, refreshAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';

/** Through the shared Action front door: only the network and the device credential store are replaced. */
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('@/sync/ops/actions/defaultActionExecutor');

const { createServerAccountScope } =
  await import('@/sync/domains/scope/serverAccountScope');
const { redeemPlanReset } = await import('./planResetRedeem');

const REDEEM_PATH = '/v1/account/plan/resets/redeem';

async function scope() {
  const serverId = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
    accountId: 'account',
  });
  return createServerAccountScope(serverId, 'account')!;
}

beforeEach(async () => {
  await harness.reset();
});

afterEach(() => {
  resetAccountPlanResourceForTests();
  standardCleanup();
});

describe('redeemPlanReset', () => {
  it('publishes the Home quota from one redemption request', async () => {
    const target = await scope();
    const binding = await activateStorageAccountScope(target);
    const quota = {
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', resets: [],
      meters: [{ metric: 'hosted_ingress_events', used: 700, baseLimit: 25_000,
        granted: 25_000, limit: 50_000, remaining: 49_300 }],
    };
    harness.answer(target.serverId, '/v1/account/plan', { body: {
        plan: null, limits: { sessionRetentionDays: null, subagentRetentionDays: null,
          toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null },
        usage: { pinnedSessions: 0, artifactStorageBytes: null },
        supporter: { active: false, since: null, number: null, recurringSince: null },
        supporterRing: false,
    } });
    harness.answer(target.serverId, REDEEM_PATH, { body: {
      amount: 25_000, meter: 'hosted_ingress_events', period: quota.period, expiresAt: quota.expiresAt, quota,
    } });
    try {
      await refreshAccountPlan();
      expect(harness.requestsFor('/v1/account/plan')).toHaveLength(1);
      expect(await redeemPlanReset({ scope: target, grantId: 'grant-1' })).toMatchObject({ kind: 'applied' });
      expect(harness.requestsFor(REDEEM_PATH)).toHaveLength(1);
      expect(harness.requestsFor('/v1/account/plan')).toHaveLength(1);
      expect(getAccountPlanEntry().data?.quota).toEqual(quota);
    } finally { binding.dispose(); }
  });

  it('uses the held reset by its grant and says what it raised until when', async () => {
    const target = await scope();
    harness.answer(target.serverId, REDEEM_PATH, {
      body: {
        amount: 25_000,
        meter: 'hosted_ingress_events',
        period: '2026-12',
        expiresAt: '2027-01-01T00:00:00.000Z',
      },
    });

    const outcome = await redeemPlanReset({
      scope: target,
      grantId: 'grant-1',
    });

    expect(outcome).toEqual({
      kind: 'applied',
      meter: 'hosted_ingress_events',
      amount: 25_000,
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    expect(
      harness.requestsFor(REDEEM_PATH).map((request) => request.input),
    ).toEqual([{ grantId: 'grant-1' }]);
  });

  it.each([
    [410, 'reset_token_expired'],
    [409, 'reset_meter_team_paid'],
  ])('carries the Home’s %s reset refusal through the Action', async (status, code) => {
    const target = await scope();
    harness.answer(target.serverId, REDEEM_PATH, {
      status,
      body: { error: code },
    });

    const outcome = await redeemPlanReset({
      scope: target,
      grantId: 'grant-1',
    });

    expect(outcome).toEqual({ kind: 'refused', code });
  });
});
