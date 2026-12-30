import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MachineServiceRowV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { DeploymentServiceCopies, DeploymentServiceCopiesScope } = await import('./DeploymentServiceCopies');
type Scope = React.ComponentProps<typeof DeploymentServiceCopiesScope>;

afterEach(standardCleanup);

it.each([
  { from: 1, to: 1, reason: 'reviewed', says: null },
  { from: 1, to: 1, reason: 'native_failed', says: 'reason' },
  { from: 1, to: 3, reason: 'reviewed', says: 'counts' },
] as const)('tells the last change of the copies only as far as it changed something ($from to $to, $reason)', async ({ from, to, reason, says }) => {
  const service = { kind: 'deployment', machineId: 'member', environmentId: 'environment', environmentInstanceId: 'instance',
    composeService: 'web', serviceId: 'instance/web' };
  const row = MachineServiceRowV1Schema.parse({ serviceId: service.serviceId, name: 'Web', authority: 'project',
    lifecyclePurpose: 'deployment', generation: 'generation', state: 'running', environmentId: 'environment',
    deployment: { deploymentId: 'serving', installationId: 'installed', service },
    configuration: { replicas: 1, ports: [] }, runningCopies: to, lastCopyChange: { when: Date.now() - 120_000, from, to, reason },
    capabilities: { start: false, stop: false, restart: true, logs: true, accounting: true } });
  const screen = await renderScreen(<DeploymentServiceCopiesScope
    environment={{ id: 'environment', revision: 1, controllerMachineId: 'member' } as Scope['environment']}
    definition={{ kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', services: ['web'], profiles: [],
      copiesPerComputer: [{ service: 'web', copies: { least: 1, most: 3, targetCpu: 80 } }] } }}
    serverId="home" accountId="account" machines={[{ id: 'member', name: 'Studio' }]} active={false}
    local={{ machineId: 'member', rows: [row], offline: false }}
    apply={async () => { throw new Error('not pressed'); }} requestApproval={() => {}} refresh={() => {}}>
    <DeploymentServiceCopies service="web" />
  </DeploymentServiceCopiesScope>);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('1–3'));
  const text = screen.getTextContent();
  const counts = `${from} → ${to}`;
  const why = t(`projects.deployments.overviewStatus.copies.changeReason.${reason}`);
  expect([text.includes(counts), text.includes(why)]).toEqual([says === 'counts', says !== null]);
});
