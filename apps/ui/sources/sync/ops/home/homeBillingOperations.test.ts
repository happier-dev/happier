import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { accountDisplayProfileFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';

// The native confirmation dialog is a user-interaction boundary; these cases accept the intent.
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ confirmResult: true }).module;
});

/** Through the shared Action front door: only the network and the device credential store are replaced. */
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('@/sync/ops/actions/defaultActionExecutor');
const billing = await import('./homeBillingOperations');
const { createServerAccountScope } =
  await import('@/sync/domains/scope/serverAccountScope');

const PEOPLE_PATH = '/v1/home/billing/people/list';
const PLAN_SET_PATH = '/v1/home/billing/plan/set';

async function owner() {
  const serverId = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
    accountId: 'account-owner',
  });
  return createServerAccountScope(serverId, 'account-owner')!;
}

const person = (accountId: string, name: string, planId: string | null) => ({
  accountId,
  homeRole: 'member',
  status: 'active',
  profile: accountDisplayProfileFixture(name),
  planId,
  source: planId === 'pro' ? 'polar' : null,
  planEndsAt: null,
});

beforeEach(async () => {
  await harness.reset();
});

afterEach(() => {
  standardCleanup();
});

describe('homeBillingOperations', () => {
  it('projects one page of People in one read', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, PEOPLE_PATH, {
      body: {
        items: [
          person('a', 'Ana Silva', 'pro'),
          person('b', 'Ben Okafor', null),
        ],
        nextCursor: null,
      },
    });

    const outcome = await billing.listHomeBillingPeople({
      scope,
      filter: { accountIds: ['a', 'b'] },
    });

    expect(outcome).toMatchObject({
      kind: 'succeeded',
      value: {
        items: [
          { accountId: 'a', planId: 'pro', profile: { name: 'Ana Silva' } },
          { accountId: 'b', planId: null },
        ],
      },
    });
    expect(
      harness.requestsFor(PEOPLE_PATH).map((request) => request.input),
    ).toEqual([{ filter: { accountIds: ['a', 'b'] } }]);
  });

  it('answers a plan change with what the Home did', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, PLAN_SET_PATH, {
      body: {
        kind: 'grant',
        grantId: 'grant-1',
        providerRecoveryNeeded: false,
      },
    });

    const outcome = await billing.setHomeBillingPlan({
      scope,
      accountId: 'a',
      planId: 'pro',
      endsAt: null,
      reason: 'Support',
    });

    expect(outcome).toEqual({
      kind: 'succeeded',
      value: {
        kind: 'grant',
        grantId: 'grant-1',
        providerRecoveryNeeded: false,
      },
    });
    expect(
      harness.requestsFor(PLAN_SET_PATH).map((request) => request.input),
    ).toEqual([
      { accountId: 'a', planId: 'pro', endsAt: null, reason: 'Support' },
    ]);
  });

  it('carries the Home’s typed refusal', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, PLAN_SET_PATH, {
      status: 409,
      body: { error: 'home_billing_provider_managed' },
    });

    const outcome = await billing.setHomeBillingPlan({
      scope,
      accountId: 'a',
      planId: 'plus',
    });

    expect(outcome).toMatchObject({
      kind: 'failed',
      failure: { code: 'home_billing_provider_managed' },
    });
  });
});
