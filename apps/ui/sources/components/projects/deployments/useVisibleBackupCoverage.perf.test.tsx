import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { ProjectReadinessReadInputV1, ProjectReadinessReadResultV1 } from '@happier-dev/protocol/projects/readinessV1';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useVisibleBackupCoverage } = await import('./useVisibleBackupCoverage');

beforeEach(() => homes.reset());
afterEach(() => standardCleanup());

it('keeps backup coverage stable without flashing loading or cascading commits when visible list identity changes', async () => {
  const serverIdentityId = `srv_${'9'.repeat(32)}`;
  const serverId = await homes.addHome({
    name: 'Visible backup coverage',
    serverUrl: 'https://visible-backup-coverage.test',
    serverIdentityId,
    accountId: 'owner',
    currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  let readinessCalls = 0;
  await answerExternalActionAccountForHome(homes, serverId, {
    machineId: 'controller-1',
    actionId: 'projects.readiness.read',
    requesterInvocation: 'none',
    tokenEpoch: 0,
    execute: (raw): ProjectReadinessReadResultV1 => {
      readinessCalls++;
      const input = raw as ProjectReadinessReadInputV1;
      return {
        serverId: serverIdentityId,
        projectId: input.projectId,
        status: 'ready',
        facts: input.environments.map(({ environmentId }) => ({
          kind: 'backups',
          owner: 'deploymentBackups',
          environmentId,
          status: 'ready',
          reason: 'configured_sources_verified',
        })),
      };
    },
  });

  const makeVisible = () => [
    createDeploymentEnvironmentHeaderV1({ id: 'env-1', serverId, projectSourceId: 'src-1', controllerMachineId: 'controller-1', revision: 1 }),
    createDeploymentEnvironmentHeaderV1({ id: 'env-2', serverId, projectSourceId: 'src-2', controllerMachineId: 'controller-1', revision: 1 }),
  ];

  let renderCount = 0;
  const statuses: Array<string | null> = [];
  function Harness(props: Readonly<{ lifetime: ServerAccountScopeLifetime; visible: ReturnType<typeof makeVisible> }>) {
    renderCount++;
    const { coverage, readers } = useVisibleBackupCoverage(props.lifetime, props.visible, true);
    statuses.push(coverage?.status ?? null);
    return <>{readers}</>;
  }

  const screen = await renderScreen(<Harness lifetime={account.accountLifetime} visible={makeVisible()} />);
  try {
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('ready'));
    expect(readinessCalls).toBe(2);

    const rendersBefore = renderCount;
    statuses.length = 0;

    // Re-render with freshly constructed visible array & objects carrying identical readiness operands.
    await screen.update(<Harness lifetime={account.accountLifetime} visible={makeVisible()} />);

    // Must never flash back to 'loading', must not trigger extra cascading commits, and must not re-read.
    expect(statuses).toEqual(['ready']);
    expect(renderCount - rendersBefore).toBe(1);
    expect(readinessCalls).toBe(2);
  } finally {
    await screen.unmount();
    account.dispose();
  }
});
