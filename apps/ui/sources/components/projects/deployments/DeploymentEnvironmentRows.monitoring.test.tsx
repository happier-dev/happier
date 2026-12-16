import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectDeploymentHealthAggregateV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';

const routerPush = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => {
  const mocked = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
  return {
    ...mocked.module,
    useRouter: () => ({ ...mocked.router, push: routerPush }),
  };
});

const { DeploymentEnvironmentRows } = await import('./DeploymentEnvironmentRows');
const { buildServiceCheckHref, deploymentEnvironmentRoute } = await import('./deploymentNavigation');

type EnvironmentItem = DeploymentEnvironmentCollectionV1['items'][number];

function createObservedItem(
  environmentId: string,
  options: Readonly<{
    savedChecks?: ReadonlyArray<Readonly<{
      sourceInstanceId: string;
      automationId: string;
      triggerId: string;
      checkId: string;
      name: string;
      status: 'up' | 'down' | 'degraded' | 'unknown';
    }>>;
    deletedAtMs?: number;
  }> = {},
): EnvironmentItem {
  const detail = createDeploymentEnvironmentDetailV1();
  const environment = {
    ...detail.environment,
    id: environmentId,
    serverId: 'server-1',
    projectSourceId: 'project-1',
    ...(options.deletedAtMs === undefined ? {} : { deletedAtMs: options.deletedAtMs }),
  };
  const targetLink = {
    ...detail.targetLinks[0]!.targetLink,
    environmentId,
  };
  const member = targetLink.members[0]!;
  const healthAggregate = projectDeploymentHealthAggregateV1({
    environment,
    targetLink,
    observations: [{
      environmentId,
      targetLinkId: targetLink.id,
      targetLinkRevision: targetLink.revision,
      machineId: member.machineId,
      installationId: member.installationId,
      role: 'runtime',
      status: 'up',
      observedAtMs: 1000,
      source: { kind: 'privateProbe', fallbackDisabled: true },
    }],
    ...(options.savedChecks
      ? { savedChecks: options.savedChecks.map((check) => ({ ...check, environmentId })) }
      : {}),
  });
  return {
    environment,
    title: 'Production',
    projectSourceName: 'Storefront',
    runtimeTargetLink: targetLink,
    currentDeployment: createDeploymentReceiptHeaderV1({ environmentId, state: 'succeeded' }),
    healthAggregate,
  };
}

afterEach(async () => {
  await standardCleanup();
  routerPush.mockReset();
});

describe('DeploymentEnvironmentRows Monitoring shortcut', () => {
  it('exposes the linked main check for a healthy environment and launches Monitoring via the canonical route', async () => {
    const item = createObservedItem('env-healthy', {
      savedChecks: [{
        sourceInstanceId: 'env-healthy-source',
        automationId: 'auto-healthy',
        triggerId: 'trig-healthy',
        checkId: 'check-http',
        name: 'HTTP · app.example.com',
        status: 'up',
      }],
    });

    const screen = await renderScreen(
      <DeploymentEnvironmentRows
        items={[item]}
        serverId="server-1"
        lifetime={null}
        testID="all-deployments"
        accessibilityLabel="Apps"
      />,
    );

    const rowTestID = 'all-deployments.row.env-healthy';
    const launcherTestID = `${rowTestID}.monitoring`;
    const rowPressable = screen.findByTestId(rowTestID);
    const launcher = screen.findByTestId(launcherTestID);

    expect(rowPressable).not.toBeNull();
    expect(launcher).not.toBeNull();
    // Sibling interactive button stays outside the row Pressable (zero nested buttons).
    expect(rowPressable!.findAll((node) => node.props?.testID === launcherTestID)).toHaveLength(0);

    await screen.pressByTestIdAsync(launcherTestID);
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(
      buildServiceCheckHref({
        automationId: 'auto-healthy',
        triggerId: 'trig-healthy',
        checkId: 'check-http',
      }),
    );

    routerPush.mockReset();
    await screen.pressByTestIdAsync(rowTestID);
    expect(routerPush).toHaveBeenCalledWith(
      deploymentEnvironmentRoute({
        serverId: 'server-1',
        projectSourceId: 'project-1',
        environmentId: 'env-healthy',
      }),
    );
  });

  it('continues to expose failing state and launches Monitoring for an unhealthy/degraded environment', async () => {
    const item = createObservedItem('env-degraded', {
      savedChecks: [{
        sourceInstanceId: 'env-degraded-source',
        automationId: 'auto-degraded',
        triggerId: 'trig-degraded',
        checkId: 'check-api',
        name: 'HTTP · api.example.com',
        status: 'down',
      }],
    });

    const screen = await renderScreen(
      <DeploymentEnvironmentRows
        items={[item]}
        serverId="server-1"
        lifetime={null}
        testID="all-deployments"
        accessibilityLabel="Apps"
      />,
    );

    const rowTestID = 'all-deployments.row.env-degraded';
    const launcherTestID = `${rowTestID}.monitoring`;
    expect(screen.findByTestId(rowTestID)?.props.accessibilityLabel).toContain('Degraded');
    expect(screen.findByTestId(launcherTestID)).not.toBeNull();

    await screen.pressByTestIdAsync(launcherTestID);
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(
      buildServiceCheckHref({
        automationId: 'auto-degraded',
        triggerId: 'trig-degraded',
        checkId: 'check-api',
      }),
    );
  });

  it('does not render a Monitoring launcher when an environment has no linked check or is removed', async () => {
    const unlinked = createObservedItem('env-no-check');
    const removed = createObservedItem('env-removed', {
      deletedAtMs: 1_700_000_000_000,
      savedChecks: [{
        sourceInstanceId: 'env-removed-source',
        automationId: 'auto-removed',
        triggerId: 'trig-removed',
        checkId: 'check-removed',
        name: 'HTTP · old.example.com',
        status: 'up',
      }],
    });

    const screen = await renderScreen(
      <DeploymentEnvironmentRows
        items={[unlinked, removed]}
        serverId="server-1"
        lifetime={null}
        testID="all-deployments"
        accessibilityLabel="Apps"
      />,
    );

    expect(screen.findByTestId('all-deployments.row.env-no-check')).not.toBeNull();
    expect(screen.findByTestId('all-deployments.row.env-no-check.monitoring')).toBeNull();
    expect(screen.findByTestId('all-deployments.row.env-removed')).not.toBeNull();
    expect(screen.findByTestId('all-deployments.row.env-removed.monitoring')).toBeNull();
  });
});
