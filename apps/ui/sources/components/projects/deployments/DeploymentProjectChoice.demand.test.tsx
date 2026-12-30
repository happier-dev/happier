import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentProjectChoiceGroups, useDeploymentProjectChoice } = await import('./DeploymentProjectChoice');
const { useActiveHomeAlwaysOnOffer } = await import('@/components/plans/alwaysOn/useAlwaysOnLookAfter');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');

afterEach(async () => {
  standardCleanup();
  resetAccountPlanResourceForTests();
  await homes.reset();
});

describe('deployment draft demand gating', () => {
  it('announces the current choice on a flow select trigger', async () => {
    const { FlowSelectField } = await import('@/components/ui/forms/dropdown/FlowSelectField');
    const choices = [{ id: 'release', title: 'Release project' }];
    const screen = await renderScreen(
      <FlowSelectField testID="field" label="Project" items={choices} selectedId={null} value="Choose a project" prompt onSelect={() => {}} />,
    );
    expect(screen.findByTestId('field.trigger')?.props.accessibilityLabel).toContain('Choose a project');

    await screen.update(
      <FlowSelectField testID="field" label="Project" items={choices} selectedId="release" value="Release project" onSelect={() => {}} />,
    );
    expect(screen.findByTestId('field.trigger')?.props.accessibilityLabel).toContain('Project');
    expect(screen.findByTestId('field.trigger')?.props.accessibilityLabel).toContain('Release project');
  });

  it('defers POST /v1/teams/list until the Owner dropdown opens on a new Project draft', async () => {
    const serverId = await homes.addHome({
      name: 'Teams Demand',
      serverUrl: 'https://teams-demand.example',
      accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    homes.answer(serverId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(serverId, 'POST /v1/teams/list', {
      body: { ok: true, teams: [], nextCursor: null },
    });

    let latestModel: ReturnType<typeof useDeploymentProjectChoice> | null = null;
    function Host() {
      const model = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
      latestModel = model;
      return (
        <DeploymentProjectChoiceGroups
          model={model}
          testIDPrefix="project-choice"
          description="Choose a project"
          newProjectHint="Create new"
        />
      );
    }

    const screen = await renderScreen(<Host />);
    try {
      await act(async () => { await Promise.resolve(); });
      expect(homes.requestsFor('/v1/teams/list')).toHaveLength(0);
      expect(latestModel).not.toBeNull();
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });

  it('skips GET /v1/account/plan in useActiveHomeAlwaysOnOffer when enabled is false or serverId is null', async () => {
    const serverId = await homes.addHome({
      name: 'Plan Demand',
      serverUrl: 'https://plan-demand.example',
      accountId: 'alice',
      serverIdentityId: `srv_${'b'.repeat(32)}`,
      currentAccount: true,
    });
    homes.answer(serverId, '/v1/account/plan', {
      body: {
        plan: null,
        limits: {
          sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
          artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null,
        },
        usage: { pinnedSessions: 0, artifactStorageBytes: null },
        supporter: { active: false, since: null, number: null, recurringSince: null },
        supporterRing: false,
        offers: null,
      },
    });

    function Host(props: Readonly<{ serverId: string | null; enabled?: boolean }>) {
      useActiveHomeAlwaysOnOffer(props.serverId, { enabled: props.enabled });
      return null;
    }

    const screen = await renderScreen(<Host serverId={null} />);
    try {
      await act(async () => { await Promise.resolve(); });
      expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);

      await screen.update(<Host serverId={serverId} enabled={false} />);
      await act(async () => { await Promise.resolve(); });
      expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);

      await screen.update(<Host serverId={serverId} enabled={true} />);
      await vi.waitFor(() => {
        expect(homes.requestsFor('/v1/account/plan')).toHaveLength(1);
      });
    } finally {
      await screen.unmount();
    }
  });
});
