import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { createMachineFixture, findTestInstanceByTypeWithProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { Machine } from '@/sync/domains/state/storageTypes';

installApprovalCommonModuleMocks();
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const { MachineIsolationPage } = await import('./MachineIsolationPage');
let serverId: string;

beforeEach(async () => {
  await harness.reset();
  serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://isolation-opening.example.test',
    serverIdentityId: 'srv_isolation_opening', accountId: 'acct-1', currentAccount: true });
});
afterEach(async () => {
  standardCleanup();
  await harness.reset();
});

function page(overrides: Partial<Machine>) {
  return <MachineIsolationPage serverId={serverId} machine={createMachineFixture({ id: 'm-1', ...overrides })}
    machineName="devbox" online={true} />;
}
function card(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID });
}

describe('MachineIsolationPage while the Machine opens', () => {
  it('shows loading until the synced details are opened, and says unreadable only once they could not be', async () => {
    const screen = await renderScreen(page({ metadata: null, availability: undefined }));
    expect(card(screen, 'machine-isolation-unreadable')).toBeUndefined();
    expect(card(screen, 'machine-isolation-loading')?.props.kind).toBe('loading');

    await screen.update(page({ metadata: null, availability: { kind: 'locked', reason: 'decryption_failed' } }));
    expect(card(screen, 'machine-isolation-loading')).toBeUndefined();
    expect(card(screen, 'machine-isolation-unreadable')).toBeDefined();

    // A retired Machine's details are left closed on purpose: nothing is on its way.
    await screen.update(page({ metadata: null, availability: undefined, historicalContentOmitted: true }));
    expect(card(screen, 'machine-isolation-loading')).toBeUndefined();
    expect(card(screen, 'machine-isolation-unreadable')).toBeDefined();
  });
});
