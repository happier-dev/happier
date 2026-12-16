import * as React from 'react';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { act, renderScreen } from '@/dev/testkit';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { environmentAfterDelete, useDeploymentEnvironmentRowParts } = await import('./DeploymentEnvironmentCollection');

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
