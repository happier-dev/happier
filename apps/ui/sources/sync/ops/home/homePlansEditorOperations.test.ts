import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { standardCleanup } from '@/dev/testkit';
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
const editor = await import('./homePlansEditorOperations');
const { createServerAccountScope } =
  await import('@/sync/domains/scope/serverAccountScope');

const READ_PATH = '/v1/home/plans/editor/read';
const PREVIEW_PATH = '/v1/home/plans/editor/preview';
const APPLY_PATH = '/v1/home/plans/editor/apply';
const PINS = 'plans.pro.limits.pinnedSessions';

const read = (revision: number, pins: Readonly<{ value: number | null; overridden: boolean }>) => ({
  revision,
  catalog: HAPPIER_CLOUD_PLANS_CONFIG_V1,
  effective: HAPPIER_CLOUD_PLANS_CONFIG_V1,
  fields: [
    { path: 'graceDays', protocolDefault: 7, effectiveValue: 7, isOverridden: false },
    {
      path: PINS,
      protocolDefault: null,
      effectiveValue: pins.value,
      isOverridden: pins.overridden,
      ...(pins.overridden ? { overrideValue: pins.value } : {}),
    },
  ],
  scheduled: null,
});

async function owner() {
  const serverId = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
    accountId: 'account-owner',
  });
  return createServerAccountScope(serverId, 'account-owner')!;
}

beforeEach(async () => {
  await harness.reset();
});

afterEach(() => {
  standardCleanup();
});

describe('homePlansEditorOperations', () => {
  it('reads the Home’s plan limits beside the catalog defaults', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, READ_PATH, { body: read(4, { value: 200, overridden: true }) });

    const outcome = await editor.readHomePlansEditor({ scope });

    expect(outcome).toMatchObject({
      kind: 'succeeded',
      value: { revision: 4, fields: [{ path: 'graceDays' }, { path: PINS, overrideValue: 200, isOverridden: true }] },
    });
    expect(harness.requestsFor(READ_PATH).map((request) => request.input)).toEqual([{}]);
  });

  it('previews exactly the changes asked, with the date they would start', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, PREVIEW_PATH, {
      body: {
        candidate: HAPPIER_CLOUD_PLANS_CONFIG_V1,
        impact: {
          status: 'ok', affectedAccounts: 12, graceChanged: false,
          plans: [{ planId: 'pro', changedLimits: ['pinnedSessions'], affectedAccounts: 12, affectedTeams: 1 }],
          alwaysOn: { managedServers: { enrolled: 3, overLimit: 0 }, serverMonitors: { configured: 9, overLimit: 2 } },
        },
      },
    });

    const outcome = await editor.previewHomePlansEditor({
      scope,
      changes: [{ path: PINS, value: 100 }, { path: 'graceDays', reset: true }],
      effectiveAt: '2027-01-01T00:00:00.000Z',
    });

    expect(outcome).toMatchObject({ kind: 'succeeded', value: { impact: { status: 'ok', affectedAccounts: 12 } } });
    expect(harness.requestsFor(PREVIEW_PATH).map((request) => request.input)).toEqual([{
      changes: [{ path: PINS, value: 100 }, { path: 'graceDays', reset: true }],
      effectiveAt: '2027-01-01T00:00:00.000Z',
    }]);
  });

  it('applies against the revision it read and answers with the Home’s new limits', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, APPLY_PATH, { body: read(5, { value: 100, overridden: true }) });

    const outcome = await editor.applyHomePlansEditor({
      scope, expectedRevision: 4, changes: [{ path: PINS, value: 100 }],
    });

    expect(outcome).toMatchObject({ kind: 'succeeded', value: { revision: 5 } });
    expect(harness.requestsFor(APPLY_PATH).map((request) => request.input)).toEqual([
      { expectedRevision: 4, changes: [{ path: PINS, value: 100 }] },
    ]);
  });

  it('keeps the Home’s own refusal when someone else changed the plans first', async () => {
    const scope = await owner();
    harness.answer(scope.serverId, APPLY_PATH, { status: 409, body: { error: 'home_settings_revision_conflict' } });

    const outcome = await editor.applyHomePlansEditor({ scope, expectedRevision: 4, changes: [], resetAll: true });

    expect(outcome).toMatchObject({ kind: 'failed', failure: { code: 'home_settings_revision_conflict' } });
  });

  it.each([
    [409, 'plans_overrides_deployment_locked'],
    [409, 'plans_config_invalid'],
    [400, 'invalid_plan_limit'],
    [400, 'invalid_plan_field'],
    [400, 'invalid_effective_at'],
    [400, 'invalid_plan_change'],
  ] as const)('keeps the Home’s typed cause for a refused change (%i %s)', async (status, error) => {
    const scope = await owner();
    harness.answer(scope.serverId, APPLY_PATH, { status, body: { error } });

    const outcome = await editor.applyHomePlansEditor({ scope, expectedRevision: 4, changes: [{ path: PINS, value: 1 }] });

    expect(outcome).toMatchObject({ kind: 'failed', failure: { code: error } });
  });
});
