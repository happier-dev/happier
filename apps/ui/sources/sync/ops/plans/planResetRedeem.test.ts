import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';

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
  standardCleanup();
});

describe('redeemPlanReset', () => {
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

  it('carries the Home’s refusal when the reset is gone, so nothing reads as applied', async () => {
    const target = await scope();
    harness.answer(target.serverId, REDEEM_PATH, {
      status: 410,
      body: { error: 'reset_token_expired' },
    });

    const outcome = await redeemPlanReset({
      scope: target,
      grantId: 'grant-1',
    });

    expect(outcome).toEqual({ kind: 'refused', code: 'reset_token_expired' });
  });
});
