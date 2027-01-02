import * as React from 'react';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { environmentAfterDelete, useDeploymentEnvironmentRowParts } = await import('./DeploymentEnvironmentCollection');
const { deploymentEnvironmentListFilterFacts } = await import('./useServicesListView');
const { t } = await import('@/text');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const row = (id: string, projectSourceId = 'source-app') => ({ environment: { id, projectSourceId } }) as never;

describe('selection after an Environment is deleted', () => {
  it('opens the nearest sibling of the same Project, the next one before the previous one', () => {
    const items = [row('a'), row('b'), row('c')];
    expect(environmentAfterDelete(items, 'b', 'source-app')).toBe('c');
    expect(environmentAfterDelete(items, 'c', 'source-app')).toBe('b');
  });

  it('never lands on another Project’s Environment; with no sibling it is the empty state', () => {
    expect(environmentAfterDelete([row('x', 'source-other'), row('a'), row('y', 'source-other')], 'a', 'source-app')).toBeNull();
    expect(environmentAfterDelete([row('a')], 'a', 'source-app')).toBeNull();
  });
});

it('keeps every row model stable across a minute rollover and unrelated parent render', async () => {
  const now = new Date(2026, 10, 29, 10).getTime();
  const items = Array.from({ length: 40 }, (_, index) => ({
    environment: createDeploymentEnvironmentHeaderV1({ id: `environment-${index}`, updatedAtMs: now }),
    title: `Service ${index}`,
    currentDeployment: null,
  }));
  const counts = createRenderCommitCounter();
  const Row = React.memo(function Row(_props: { part: ReturnType<typeof useDeploymentEnvironmentRowParts>[number] }) {
    useRenderCommitCounter(counts);
    return null;
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  let update = () => {};
  function Parent() {
    const [, setTick] = React.useState(0);
    update = () => setTick(1);
    const parts = useDeploymentEnvironmentRowParts(items, 'environment');
    return <>{parts.map(part => <Row key={part.environmentId} part={part} />)}</>;
  }
  const screen = await renderScreen(<Parent />);
  try {
    counts.reset();
    vi.setSystemTime(now + 60_000);
    await act(async () => update());
    expect(counts.read().renders).toBe(0);
  } finally {
    await screen.unmount();
    vi.useRealTimers();
  }
});

it('says Deployed only while a version runs on the present link, as the Environment page does', async () => {
  const item = (
    id: string,
    operation: 'deploy' | 'teardown',
    runtimeTargetLink: { id: string; activeDeploymentId?: string } | null,
    retainedLinkId?: string,
  ) => ({
    environment: createDeploymentEnvironmentHeaderV1({ id, runtimeTargetLinkId: runtimeTargetLink?.id ?? retainedLinkId }),
    title: id,
    runtimeTargetLink: runtimeTargetLink && { v: 1, revision: 1, environmentId: id, targetKind: 'ownServer', source: { kind: 'native' },
      members: [{ machineId: 'machine-a', installationId: 'installation-a', role: 'runtime' }], ...runtimeTargetLink },
    currentDeployment: createDeploymentReceiptHeaderV1({ id: `${id}-receipt`, state: 'succeeded', operation }),
  }) as never;
  const items = [
    item('serving', 'deploy', { id: 'link', activeDeploymentId: 'serving-receipt' }),
    // Stopped and removed, then linked again: the removal is the latest receipt and nothing runs on the new link.
    item('linked-again', 'teardown', { id: 'link-new' }),
    item('unlinked', 'teardown', null),
    item('withdrawn', 'deploy', null, 'withdrawn-link'),
    // An old link's removal can settle after the new link's deploy.
    item('moved', 'teardown', { id: 'link-new', activeDeploymentId: 'moved-deploy' }),
  ];
  let parts: ReturnType<typeof useDeploymentEnvironmentRowParts> = [];
  function Capture() {
    parts = useDeploymentEnvironmentRowParts(items, 'environment');
    return null;
  }
  const screen = await renderScreen(<Capture />);
  const deployed = t('projects.deployments.stateSucceeded');
  const none = t('projects.deployments.services.filterNotDeployed');
  expect(parts.map(part => part.stateWord?.text)).toEqual([deployed, none, none, none, deployed]);
  expect(parts.map(part => part.unlinked)).toEqual([false, false, true, true, false]);
  expect(items.map(row => deploymentEnvironmentListFilterFacts(row).state))
    .toEqual(['deployed', 'notDeployed', 'notDeployed', 'notDeployed', 'deployed']);
  await screen.unmount();
});

it('keeps a Deployment row on the admitted Home when the same Machine id is published by the active Home', async () => {
  const activeHome = await homes.addHome({ name: 'Personal', serverUrl: 'https://personal.test', accountId: 'alice' });
  const projectHome = await homes.addHome({ name: 'Project', serverUrl: 'https://project.test', accountId: 'alice', active: false });
  const account = await captureLazyActionAccountContext(projectHome);
  const previous = storage.getState();
  const detail = createDeploymentEnvironmentHeaderV1({ id: 'environment-project', serverId: projectHome });
  const link = {
    v: 1,
    id: 'target-link-project',
    environmentId: detail.id,
    revision: 1,
    targetKind: 'ownServer',
    source: { kind: 'native' },
    members: [{ machineId: 'shared-machine', installationId: 'shared-installation', role: 'runtime' }],
  } as never;
  const item = { environment: detail, title: 'Project app', runtimeTargetLink: link, currentDeployment: null } as never;
  let parts: ReturnType<typeof useDeploymentEnvironmentRowParts> = [];
  function Capture() {
    parts = useDeploymentEnvironmentRowParts([item], 'environment', account.accountLifetime);
    return null;
  }
  let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
  try {
    const machine = (displayName: string) => createMachineFixture({ id: 'shared-machine', installationId: 'shared-installation',
      metadata: { ...createMachineFixture().metadata!, displayName } });
    await publishMachineInventoryForTest({ serverId: activeHome, accountId: 'alice' }, [machine('Personal runner')]);
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine('Project runner')]);
    screen = await renderScreen(<Capture />);
    expect(parts[0]?.runsOn).toBe('Project runner');
  } finally {
    await screen?.unmount();
    standardCleanup();
    account.dispose();
    await homes.reset();
    storage.setState(previous);
  }
});

it.each(['added', 'removed'] as const)('names the %s server in the collection row', async operation => {
  const serverId = await homes.addHome({ name: 'Fleet', serverUrl: 'https://fleet-rows.test', accountId: 'owner' });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const items = [{
    environment: createDeploymentEnvironmentHeaderV1({ serverId, id: 'fleet' }),
    title: 'Fleet app',
    liveVersionTitle: 'Previous release',
    currentDeployment: {
      ...createDeploymentReceiptHeaderV1({ environmentId: 'fleet', state: operation === 'added' ? 'running_unverified' : 'succeeded',
        operation: operation === 'added' ? 'deploy' : 'teardown' }), title: 'Manage servers',
      ...(operation === 'added'
        ? { serverJoin: { outcome: 'succeeded' as const, machineIds: ['second'], servingMachineIds: ['first'], sameRelease: true } }
        : { serverRemovalMachineIds: ['second'] }),
    },
  }];
  let list: ReturnType<typeof useDeploymentEnvironmentRowParts> = [];
  function Capture() {
    list = useDeploymentEnvironmentRowParts(items, 'list', account.accountLifetime);
    return null;
  }
  let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
  try {
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'second', metadata: { ...createMachineFixture().metadata!, displayName: 'Second server' },
    })]);
    screen = await renderScreen(<Capture />);
    const expected = operation === 'added' ? 'Added Second server' : 'Removed Second server';
    expect(list[0]?.deploymentTitle).toBe(expected);
  } finally {
    await screen?.unmount();
    standardCleanup();
    account.dispose();
    await homes.reset();
    storage.setState(previous);
  }
});
