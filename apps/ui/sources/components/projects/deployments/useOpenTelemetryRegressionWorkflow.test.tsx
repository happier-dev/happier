import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { readWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { restoreWorkflowTriggerSnapshot } from '@/components/workflows/triggers/workflowTriggerDraft';

const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const listWorkflowDefinitionsMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/domains/workflows/workflowDefinitionActions', () => ({
  listWorkflowDefinitions: listWorkflowDefinitionsMock,
}));

import { useOpenTelemetryRegressionWorkflow } from './useOpenTelemetryRegressionWorkflow';

afterEach(() => {
  standardCleanup();
  router.spies.push.mockClear();
  listWorkflowDefinitionsMock.mockReset();
});

const lifetime = {
  scope: { serverId: 'home-fa35', accountId: 'account-fa35' },
  isCurrent: () => true,
  onRetire: () => ({ dispose() {} }),
} as never;

function seedPluginWorkflowResponse() {
  listWorkflowDefinitionsMock.mockResolvedValue({
    definitions: [],
    pluginWorkflows: [{
      workflow: 'plugin:happier.telemetry/regression-compare',
      pluginId: 'happier.telemetry',
      version: '1.0.0',
      title: 'Check a deployment for regressions',
      description: 'Compare each deploy with the one before',
      definition: createWorkflowDefinitionFixture({
        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }],
      }),
    }],
  });
}

describe('useOpenTelemetryRegressionWorkflow', () => {
  it('starts every deployment with this Environment, as well as a run by hand', async () => {
    seedPluginWorkflowResponse();
    const hook = await renderHook(() => useOpenTelemetryRegressionWorkflow(lifetime, {
      id: 'env-releases', projectSourceId: 'source-releases', controllerMachineId: 'machine-controller', capabilities: { manage: true },
    } as never));

    await act(async () => { expect(await hook.getCurrent().open()).toBe(true); });
    const route = router.spies.push.mock.calls.at(-1)?.[0] as { params?: { definitionDraftSeedId?: string } };
    const seed = readWorkflowDefinitionDraftSeed(String(route?.params?.definitionDraftSeedId), (lifetime as { scope: { serverId: string; accountId: string } }).scope);
    const inputs = { configuration: { serverId: 'home-fa35', environmentId: 'env-releases' } };
    expect(seed?.inputValues).toEqual(inputs);
    expect(restoreWorkflowTriggerSnapshot(null, seed!.triggers!).context).toEqual({ inputs });
  });

  it.each([
    ['a manager', { manage: true }, 'machine-controller', true],
    ['someone who only deploys', { manage: false }, 'machine-controller', false],
    ['a manager whose collector is another Machine', { manage: true }, 'machine-collector', true],
  ] as const)('puts the check on the Environment for %s: %s', async (_who, capabilities, telemetryMachineId, shared) => {
    seedPluginWorkflowResponse();
    const hook = await renderHook(() => useOpenTelemetryRegressionWorkflow(lifetime, {
      id: 'env-releases', serverId: `srv_${'a'.repeat(32)}`, projectSourceId: 'source-releases',
      controllerMachineId: 'machine-controller', telemetryMachineId, capabilities,
    } as never));
    await act(async () => { expect(await hook.getCurrent().open()).toBe(true); });
    const route = router.spies.push.mock.calls.at(-1)?.[0] as { params?: { definitionDraftSeedId?: string } };
    const seed = readWorkflowDefinitionDraftSeed(String(route?.params?.definitionDraftSeedId), (lifetime as { scope: { serverId: string; accountId: string } }).scope);
    expect(seed).toMatchObject({ shareDeployTrigger: true, scheduleEnvironment: shared
      ? { serverId: `srv_${'a'.repeat(32)}`, projectSourceId: 'source-releases', environmentId: 'env-releases' } : null });
  });

  it('seeds monitoringMachineId from telemetryMachineId when a Home-hosted Environment has no controllerMachineId', async () => {
    seedPluginWorkflowResponse();
    const hook = await renderHook(() => useOpenTelemetryRegressionWorkflow(lifetime, {
      id: 'env-hosted-fa35',
      projectSourceId: 'source-fa35',
      controllerMachineId: null,
      telemetryMachineId: 'machine-collector',
      capabilities: { manage: true },
    } as never));

    let opened = false;
    await act(async () => { opened = await hook.getCurrent().open(); });
    expect(opened).toBe(true);
    const route = router.spies.push.mock.calls.at(-1)?.[0] as { pathname?: string; params?: { definitionDraftSeedId?: string } };
    expect(route?.pathname).toBe('/workflows/new');
    const seed = readWorkflowDefinitionDraftSeed(String(route?.params?.definitionDraftSeedId), (lifetime as { scope: { serverId: string; accountId: string } }).scope);
    expect(seed?.eventSeed).toEqual({
      eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded,
      monitoringMachineId: 'machine-collector',
      setupInput: { v: 1, serverId: 'home-fa35', environmentId: 'env-hosted-fa35' },
    });
  });

  it('prefers controllerMachineId over telemetryMachineId when both are present', async () => {
    seedPluginWorkflowResponse();
    const hook = await renderHook(() => useOpenTelemetryRegressionWorkflow(lifetime, {
      id: 'env-controller',
      projectSourceId: 'source-controller',
      controllerMachineId: 'machine-controller',
      telemetryMachineId: 'machine-collector',
      capabilities: { manage: true },
    } as never));

    let opened = false;
    await act(async () => { opened = await hook.getCurrent().open(); });
    expect(opened).toBe(true);
    const route = router.spies.push.mock.calls.at(-1)?.[0] as { params?: { definitionDraftSeedId?: string } };
    const seed = readWorkflowDefinitionDraftSeed(String(route?.params?.definitionDraftSeedId), (lifetime as { scope: { serverId: string; accountId: string } }).scope);
    expect(seed?.eventSeed?.monitoringMachineId).toBe('machine-controller');
  });

  it('leaves monitoringMachineId undefined when neither controllerMachineId nor telemetryMachineId is known', async () => {
    seedPluginWorkflowResponse();
    const hook = await renderHook(() => useOpenTelemetryRegressionWorkflow(lifetime, {
      id: 'env-unplaced',
      projectSourceId: 'source-unplaced',
      controllerMachineId: null,
      telemetryMachineId: null,
      capabilities: { manage: true },
    } as never));

    let opened = false;
    await act(async () => { opened = await hook.getCurrent().open(); });
    expect(opened).toBe(true);
    const route = router.spies.push.mock.calls.at(-1)?.[0] as { params?: { definitionDraftSeedId?: string } };
    const seed = readWorkflowDefinitionDraftSeed(String(route?.params?.definitionDraftSeedId), (lifetime as { scope: { serverId: string; accountId: string } }).scope);
    expect(seed?.eventSeed).toEqual({
      eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded,
      setupInput: { v: 1, serverId: 'home-fa35', environmentId: 'env-unplaced' },
    });
  });
});
