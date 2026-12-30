// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDeploymentReadControllerV1,
  type DeploymentReadTransportV1,
} from '@happier-dev/deployments';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentEnvironmentHeaderV1,
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  MachineServiceRowV1Schema,
  MachineServicesListResultV1Schema,
} from '@happier-dev/protocol';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { act, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import {
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
  createHydratedPlainMachineFixture,
  createPlainSharedMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { installHostResourceWatchSocket } from './resourceWatchSocket.testFixture';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/utils/web/reactDomCjs', async () =>
  (
    await import('@/dev/testkit/mocks/reactDomCjs')
  ).createReactDomCjsRendererMock(),
);
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routerMock.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);

// The Machine RPC transport is a system boundary: an Action placed on the Machine reaches its daemon through it.
const machineTransport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineTransport.rpc));

// Only the Home HTTP and Machine RPC boundaries are substituted: the Environment page, the Machine services Resource, the Action
// front door and the shared Run a command sheet run for real (L-A-1107, P1 §3 service row ⋯).
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDetail } =
  await import('./DeploymentEnvironmentDetail');
const { createDeploymentActions } = await import('./deploymentActions');

const accountId = 'account-owner';
const serverIdentityId = 'srv_environment_service_rows';
const machineId = 'machine-a';
let serverId: string;
type Envelope = ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>;
let servicesSocket: ReturnType<typeof installHostResourceWatchSocket> | undefined;

function answerAction(
  actionId: string,
  read: (envelope: Envelope) => unknown,
) {
  const path = `/v1/actions/${actionId}`;
  homes.answer(serverId, `${path}/execution-authorization`, {
    select: (body) => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(
        (body as { envelope: unknown }).envelope,
      );
      return {
        body: {
          v: 1,
          token: 'service-rows-admission',
          binding: {
            serverIdentityId,
            accountId,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId,
            requestId: envelope.requestId,
            target: { kind: 'machine', machineId },
            machineId,
            installationId: 'installation-a',
            custodianAccountId: accountId,
            accountEncryptionMode: 'plain',
            requestEnvelopeDigest:
              computeExternalActionRequestEnvelopeDigestV1(envelope),
          },
        },
      };
    },
  });
  homes.answer(serverId, path, {
    select: (body) => {
      const authorized =
        ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(
        authorized.success ? authorized.data.envelope : body,
      );
      return {
        body: {
          v: 1,
          actionId,
          requestId: envelope.requestId,
          execution: { ok: true, result: read(envelope) },
        },
      };
    },
  });
}

/** The daemon's Resource wire for one services snapshot; the production Resource store owns demand. */
type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;
type RowMenu = Readonly<{ secondaryActions: readonly Readonly<{ id: string }>[]; onSecondaryAction: (id: string) => void }>;
/** A service row's one ⋯ menu: the list row's own, its operations beside Select (DESIGN-ACCEPT-OWNED-1202 §1 e). */
function serviceRowMenu(screen: RenderedScreen, service: string): RowMenu | null {
  const node = screen.findAll((candidate) => candidate.props.testID === `project-deployments.environment.services.${service}`
    && Array.isArray(candidate.props.secondaryActions))[0];
  return node ? node.props as RowMenu : null;
}
async function pressServiceRowAction(screen: RenderedScreen, service: string, id: string) {
  await waitForHomeGovernance(() => expect(serviceRowMenu(screen, service)?.secondaryActions.map(action => action.id)).toContain(id));
  await act(async () => serviceRowMenu(screen, service)!.onSecondaryAction(id));
}

function answerServices(value: unknown, forInput: (input: unknown) => unknown = () => value) {
  function contentFor(input: unknown) {
    const bytes = Buffer.from(JSON.stringify(forInput(input)));
    return {
      contentType: 'application/json',
      bytesBase64: bytes.toString('base64'),
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const,
    };
  }
  const actionId = 'machines.services.list';
  answerAction(actionId, envelope => {
    const continuation = envelope.resourceContinuation;
    if (!continuation) return forInput(envelope.input);
    if (continuation.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) throw new Error('Expected a finite Services resource read');
    const { resource } = continuation.params;
    return { ok: true, resource, ...contentFor(resource.input) };
  });
  servicesSocket = installHostResourceWatchSocket(resource => {
    expect(resource.hostRead).toBe(actionId);
    const content = contentFor(resource.input);
    return { actionId, digest: () => content.digest, baseline: () => [content] };
  });
}

beforeEach(async () => {
  await homes.reset();
  await initializeRealAppRuntimeForTests();
  installHomeGovernanceBoundaries(homes);
  serverId = await homes.addHome({
    name: 'Service rows',
    serverUrl: 'https://service-rows.test',
    serverIdentityId,
    accountId,
    currentAccount: true,
    active: true,
  });
  const hydrated = createHydratedPlainMachineFixture({ id: machineId, accountId,
    machine: { activeAt: Date.now(), installationId: 'installation-a', presenceProtocolVersion: 1 } });
  const machine = createPlainMachineRowFixture({ id: machineId, accountId, machine: hydrated });
  homes.answer(serverId, 'GET /v1/machines', { body: [machine] });
  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (input) => ({
      body: await createMachineReadBatchResponseFixture(input, (id) =>
        id === machineId ? machine : null,
      ).json(),
    }),
  });
  await publishMachineInventoryForTest({ serverId, accountId }, [hydrated]);
});
afterEach(async () => {
  const { Modal } = await import('@/modal');
  await act(async () => {
    Modal.hideAll();
  });
  standardCleanup();
  servicesSocket?.mockRestore();
  servicesSocket = undefined;
  await homes.reset();
});

function environment(declared: Readonly<{ domains?: readonly unknown[]; services?: readonly string[];
  template?: DeploymentEnvironmentContentV1['template']; canDeploy?: boolean }> = {}) {
  const base = createDeploymentEnvironmentDetailV1();
  const detail = {
    ...base,
    content: declared.template ? { ...base.content, template: declared.template } : base.content,
    environment: createDeploymentEnvironmentHeaderV1({
      ...base.environment,
      serverId,
      capabilities: { ...base.environment.capabilities, deploy: declared.canDeploy ?? base.environment.capabilities.deploy },
    }),
  };
  const servingId = detail.targetLinks.find(
    (row) => row.targetLink.id === detail.environment.runtimeTargetLinkId,
  )!.targetLink.activeDeploymentId!;
  const receipt = createDeploymentReceiptDetailV1();
  const servingHeader = createDeploymentReceiptHeaderV1({
    id: servingId,
    state: 'succeeded',
  });
  const serving = createDeploymentReceiptDetailV1({
    deployment: { ...servingHeader, contentArtifactId: servingHeader.contentArtifactId ?? 'artifact-serving' },
    ...(declared.services ? { content: { ...receipt.content,
      images: declared.services.map(service => ({ ...receipt.content.images[0]!, service })),
      ...(receipt.content.ownServer ? { ownServer: { ...receipt.content.ownServer,
        approvedInputBasis: { ...receipt.content.ownServer.approvedInputBasis, services: [...declared.services] } } } : {}),
    } } : {}),
  });
  const transport: DeploymentReadTransportV1 = {
    listDomains: async () => ({
      ok: true,
      value: { items: (declared.domains ?? []) as never, nextCursor: null },
    }),
    listEnvironments: async () => ({
      ok: true,
      value: {
        items: [
          { environment: detail.environment, title: detail.content.name },
        ],
        nextCursor: null,
      },
    }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    listHistory: async () => ({
      ok: true,
      value: { ok: true, items: [serving.deployment], nextCursor: null },
    }),
    readReceipt: async () => ({ ok: true, value: serving }),
  };
  const scope = { serverId, accountId, projectSourceId: 'source-app' };
  return {
    detail,
    serving,
    controller: createDeploymentReadControllerV1({ scope, transport }),
    scope,
  };
}

describe('Environment service row ⋯ (P1 §3)', () => {
  it.each(['refused', 'unknown'] as const)('restarts eligible selected services through the existing Action and keeps mixed typed %s outcomes per service', async workerOutcome => {
    const { detail, serving, controller, scope } = environment({ services: ['app', 'worker', 'locked'] });
    const rows = ['app', 'worker', 'locked'].map(service => MachineServiceRowV1Schema.parse({
      serviceId: `instance-a/${service}`, name: service, authority: 'project', lifecyclePurpose: 'deployment',
      generation: `generation-${service}`, state: 'running', environmentId: detail.environment.id,
      deployment: { deploymentId: serving.deployment.id, installationId: 'installation-a', service: {
        kind: 'deployment', machineId, environmentId: detail.environment.id, environmentInstanceId: 'instance-a',
        composeService: service, serviceId: `instance-a/${service}`,
      } }, capabilities: { start: true, stop: true, restart: service !== 'locked', logs: true, accounting: false },
    }));
    answerServices(MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: rows }));
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
      ok: true, environment: { ...detail.environment, serverId: serverIdentityId }, targetLinks: detail.targetLinks.map(row => row.targetLink),
    } });
    const calls: unknown[] = [];
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'deployments.restart', machineId, installationId: 'installation-a', tokenEpoch: 0,
      execute: input => {
        calls.push(input);
        return JSON.stringify(input).includes('instance-a/worker') ? workerOutcome === 'refused'
          ? { refusal: 'deployment_conflict' } : { kind: 'outcome_unknown', operation: { operationId: 'restart-worker' } }
          : { kind: 'accepted', operation: { operationId: 'restart-app' } };
      },
      failure: result => result && typeof result === 'object' && 'refusal' in result
        ? { error: 'deployment_conflict', errorCode: 'deployment_conflict' } : null,
    });
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentDetail controller={controller}
      environmentId={detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
      serverId={serverId} phone={false} deploy={null} review={{ pendingId: null, request() {}, open() {} }}
      onOpenReceipt={() => {}} lifetime={lifetime} restart={createDeploymentActions(lifetime, 'source-app').restart} /></ModalProvider>);
    try {
      const { Collection } = await import('@happier-dev/plugin-ui');
      await waitForHomeGovernance(() => expect(serviceRowMenu(screen, 'app')).not.toBeNull());
      // One ⋯ per row: no second menu of the row's own beside the list's.
      expect(screen.findByTestId('project-deployments.environment.services.app.menu')).toBeNull();
      const collection = screen.findAllByType(Collection).find(node => node.props.testID === 'project-deployments.environment.services.table')!;
      const store = collection.props.selection?.multiple?.store;
      expect(store, 'Services opts into shared selection').toBeDefined();
      const pressKey = async (service: string, key: string, modifiers = {}) => {
        const id = `project-deployments.environment.services.${service}`;
        await act(async () => screen.findHostByTestId(id)!.props.onFocus?.({}));
        await act(async () => screen.findHostByTestId(id)!.props.onKeyDown({
          key, preventDefault() {}, stopPropagation() {}, ...modifiers,
        }));
      };
      await pressKey('app', 'x');
      expect([...store.getSnapshot().selectedKeys]).toEqual(['app']);
      await pressKey('app', 'ArrowDown', { shiftKey: true });
      expect([...store.getSnapshot().selectedKeys]).toEqual(['app', 'worker']);
      await pressKey('worker', ' ');
      expect([...store.getSnapshot().selectedKeys]).toEqual(['app']);
      await pressKey('app', 'a', { ctrlKey: true });
      expect([...store.getSnapshot().selectedKeys]).toEqual(['app', 'worker']);
      await pressKey('app', 'Escape');
      expect([...store.getSnapshot().selectedKeys]).toEqual([]);
      await pressKey('app', 'a', { ctrlKey: true });
      expect([...store.getSnapshot().selectedKeys]).toEqual(['app', 'worker']);
      expect(screen.findAllHostsByTestId('project-deployments.environment.services.selection')).toHaveLength(1);
      expect(screen.findByTestId('happier-list-selection-bar')).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.environment.services.restart-selected');
      await waitForHomeGovernance(() => expect(calls).toHaveLength(2));
      const workerState = workerOutcome === 'refused' ? 'failed' : 'unknown';
      await waitForHomeGovernance(() => expect(screen.findByTestId(`project-deployments.environment.services.worker.restart.${workerState}`)).not.toBeNull());
      expect(screen.findByTestId('project-deployments.environment.services.app.restart.accepted')).not.toBeNull();
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const workerFeedback = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === `project-deployments.environment.services.worker.restart.${workerState}`)!;
      if (workerOutcome === 'refused') expect(workerFeedback.props.diagnosticCode).toBe('deployment_conflict');
      else expect(workerFeedback.props.title).toContain('worker');
      expect(calls.map(input => JSON.stringify(input))).toEqual([
        expect.stringContaining('generation-app'), expect.stringContaining('generation-worker'),
      ]);
    } finally { await act(async () => controller.retire()); }
  });

  it.each([
    ['manage', true], ['use', true], ['manage', false],
  ] as const)('offers serving service actions for a shared Machine with %s and deploy=%s', async (role, canDeploy) => {
    const custodianAccountId = 'machine-owner';
    const hydrated = createHydratedPlainMachineFixture({ id: machineId, accountId: custodianAccountId,
      machine: { activeAt: Date.now(), installationId: 'installation-a', presenceProtocolVersion: 1, isShared: true } });
    const machine = createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId, role, machine: hydrated });
    homes.answer(serverId, 'GET /v1/machines', { body: [machine] });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async input => ({
      body: await createMachineReadBatchResponseFixture(input, id => id === machineId ? machine : null).json(),
    }) });
    await publishMachineInventoryForTest({ serverId, accountId }, [{ ...hydrated, access: machine.access }]);
    const { detail, serving, controller, scope } = environment({ canDeploy });
    const service =
      serving.content.ownServer?.approvedInputBasis.services[0] ??
      serving.content.images[0]!.service;
    const instance = 'instance-a';
    const row = MachineServiceRowV1Schema.parse({
      serviceId: `${instance}/${service}`,
      name: service,
      authority: 'project',
      lifecyclePurpose: 'deployment',
      generation: 'generation-7',
      state: 'running',
      environmentId: detail.environment.id,
      deployment: {
        deploymentId: serving.deployment.id,
        installationId: 'installation-a',
        service: {
          kind: 'deployment',
          machineId,
          environmentId: detail.environment.id,
          environmentInstanceId: instance,
          composeService: service,
          serviceId: `${instance}/${service}`,
        },
      },
      capabilities: {
        exec: true,
        start: true,
        stop: true,
        restart: true,
        logs: true,
        accounting: false,
      },
    });
    answerServices(
      MachineServicesListResultV1Schema.parse({
        kind: 'snapshot',
        services: [row],
      }),
    );
    // The Action owner reads the Environment's current record before it admits the restart.
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
      ok: true, environment: { ...detail.environment, serverId: serverIdentityId }, targetLinks: detail.targetLinks.map(row => row.targetLink),
    } });
    const restarts: unknown[] = [];
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'deployments.restart', machineId, installationId: 'installation-a', tokenEpoch: 0,
      execute: input => {
        restarts.push(input);
        return { kind: 'accepted', operation: { operationId: 'restart-1' } };
      },
    });
    const lifetime = {
      scope,
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    };
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(
      <ModalProvider><DeploymentEnvironmentDetail
        controller={controller}
        environmentId={detail.environment.id}
        demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId}
        serverId={serverId}
        phone={false}
        deploy={null}
        review={{ pendingId: null, request: () => {}, open: () => {} }}
        onOpenReceipt={() => {}}
        lifetime={lifetime}
        restart={createDeploymentActions(lifetime, 'source-app').restart}
      /></ModalProvider>,
    );
    try {
      await waitForHomeGovernance(() => expect(serviceRowMenu(screen, service)).not.toBeNull());
      if (!canDeploy || role === 'use') {
        expect(serviceRowMenu(screen, service)?.secondaryActions.map(action => action.id)).not.toContain('command');
        return;
      }
      await pressServiceRowAction(screen, service, 'restart');
      const restartCalls = () => [...restarts, ...machineTransport.rpc.mock.calls.map(([call]) => call)
        .filter(call => JSON.stringify(call).includes('deployments.restart'))];
      await waitForHomeGovernance(() => expect(restartCalls(), screen.getTextContent()).toHaveLength(1));
      // The exact serving generation and its admitted identity reach the boundary; no source operands.
      const sent = JSON.stringify(restartCalls()[0]);
      for (const operand of [detail.environment.id, serving.deployment.id, String(detail.environment.runtimeTargetLinkId),
        machineId, 'installation-a', row.deployment!.service.serviceId, 'generation-7']) expect(sent).toContain(operand);

      await pressServiceRowAction(screen, service, 'command');
      // The shared sheet, at the generation the row shows: one press runs machines.services.exec there.
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('service-command.input')).not.toBeNull(),
      );
      expect(restartCalls()).toHaveLength(1);
    } finally {
      await act(async () => {
        controller.retire();
      });
    }
  });

  it('names the domains a service serves and the volumes it stores data in, on that service\'s row only (#23)', async () => {
    const receipt = createDeploymentReceiptDetailV1();
    const service = receipt.content.ownServer?.approvedInputBasis.services[0] ?? receipt.content.images[0]!.service;
    const base = createDeploymentEnvironmentDetailV1();
    const domain = (id: string, hostname: string, target: Record<string, unknown>) => ({
      domain: { v: 1, id, environmentId: 'environment-staging', targetLinkId: base.environment.runtimeTargetLinkId, revision: 1, state: 'active',
        contentArtifactId: `content-${id}`, contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: accountId,
        createdAtMs: 1, updatedAtMs: 1 },
      title: hostname, content: { hostname, target: { containerPort: 3000, ...target }, healthCheck: { path: '/', expectStatus: 200 } } });
    const { detail, controller } = environment({
      // The Environment-level domain names no service: it is not attached to a row by inference.
      domains: [domain('served', 'app.example.test', { service }), domain('loose', 'loose.example.test', {})],
      template: { templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        definition: base.content.definition.kind === 'folder' ? { kind: 'repository', ref: 'main' } : base.content.definition, services: [service],
        volumes: [{ id: 'storage', service, target: '/data', persistent: true, backup: true }] },
    });
    answerServices(MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [] }));
    const screen = await renderScreen(<DeploymentEnvironmentDetail controller={controller}
      environmentId={detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
      serverId={serverId} phone={false} deploy={null} review={{ pendingId: null, request: () => {}, open: () => {} }}
      onOpenReceipt={() => {}} />);
    // The row names its declared Domain (Reached at, or the line under its name on a phone) and its volume mount.
    const row = () => screen.findAll(node => node.props.testID === `project-deployments.environment.services.${service}`)[0];
    const { MiddleEllipsisText } = await import('@/components/ui/text/MiddleEllipsisText');
    const reachedAt = () => row()?.findAllByType(MiddleEllipsisText).map(node => node.props.value) ?? [];
    try {
      // What is linked opens as the map; the rows are one press away.
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.services.view:list')).not.toBeNull());
      await screen.pressByTestIdAsync('project-deployments.environment.services.view:list');
      await waitForHomeGovernance(() => expect(reachedAt()).toEqual(['app.example.test']));
      expect(String(screen.findByTestId(`project-deployments.environment.services.${service}.connections`)!.props.children)).toContain('/data');
      // A row that is reached somewhere keeps the Reached at column (UI-FIDELITY-R4 R4-11).
      const { Collection } = await import('@happier-dev/plugin-ui');
      const fields = screen.findAllByType(Collection).find(node => node.props.testID === 'project-deployments.environment.services.table')!
        .props.anatomy.fields as readonly { key: string }[];
      expect(fields.map(field => field.key)).toContain('reachedAt');
    } finally { await act(async () => { controller.retire(); }); }
  });

  describe('connection map', () => {
    const map = 'project-deployments.environment.map';
    const domain = (id: string, hostname: string, service?: string, needsYou?: Record<string, unknown>) => ({
      domain: { v: 1, id, environmentId: 'environment-staging',
        targetLinkId: createDeploymentEnvironmentDetailV1().environment.runtimeTargetLinkId, revision: 1, state: 'active',
        contentArtifactId: `content-${id}`, contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: accountId,
        createdAtMs: 1, updatedAtMs: 1 },
      title: hostname, content: { hostname, target: { containerPort: 3000, ...(service ? { service } : {}) }, healthCheck: { path: '/', expectStatus: 200 } },
      ...(needsYou ? { health: { needsYou } } : {}) });
    const template = (services: readonly string[]): DeploymentEnvironmentContentV1['template'] => ({
      templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      definition: { kind: 'repository', ref: 'main' }, services: [...services],
      data: [{ engine: 'postgres', service: 'db', variables: {} }],
      volumes: [{ id: 'uploads', service: 'web', target: '/uploads', persistent: true, backup: true },
        { id: 'rows', service: 'db', target: '/var/lib/postgresql/data', persistent: true, backup: true }] });
    async function open(declared: Parameters<typeof environment>[0], props: Readonly<{ phone?: boolean; home?: string;
      onNavigate?: (next: unknown) => void; onOpenDatabase?: (id: string) => void }> = {}) {
      const setup = environment(declared);
      answerServices(MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: (declared?.services ?? []).map(service => ({
        serviceId: `instance-a/${service}`, name: service, authority: 'project', lifecyclePurpose: 'deployment',
        generation: `generation-${service}`, state: service === 'worker' ? 'failed' : 'running', environmentId: setup.detail.environment.id,
        deployment: { deploymentId: setup.serving.deployment.id, installationId: 'installation-a', service: {
          kind: 'deployment', machineId, environmentId: setup.detail.environment.id, environmentInstanceId: 'instance-a',
          composeService: service, serviceId: `instance-a/${service}` } },
        capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false } })) }));
      const { ModalProvider } = await import('@/modal');
      const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentDetail controller={setup.controller}
        environmentId={setup.detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
        serverId={props.home ?? serverId} phone={props.phone ?? false} deploy={null} review={{ pendingId: null, request: () => {}, open: () => {} }}
        onOpenReceipt={() => {}} onNavigate={props.onNavigate as never} onOpenDatabase={props.onOpenDatabase} /></ModalProvider>);
      return { ...setup, screen, retire: () => act(async () => { setup.controller.retire(); }) };
    }
    const inside = (screen: RenderedScreen, owner: string, node: string) =>
      (screen.findHostByTestId(owner)?.findAll(candidate => candidate.props.testID === node).length ?? 0) > 0;

    it('links each address and volume to the service it names, and what names none to the Environment', async () => {
      const { screen, retire } = await open({ services: ['web', 'worker', 'db'], template: template(['web', 'worker', 'db']),
        domains: [domain('main', 'shop.example.test', 'web', { cause: 'http', vantage: 'outside' }), domain('loose', 'loose.example.test')] });
      try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${map}.address:main`)).not.toBeNull());
        expect(inside(screen, `${map}.links:web`, `${map}.address:main`)).toBe(true);
        expect(inside(screen, `${map}.links:web`, `${map}.volume:uploads`)).toBe(true);
        expect(inside(screen, `${map}.links:db`, `${map}.volume:rows`)).toBe(true);
        // A service nothing names stands alone, and an address that names no service is not given one.
        expect(inside(screen, `${map}.links:worker`, `${map}.address:main`)).toBe(false);
        for (const service of ['web', 'worker', 'db']) expect(inside(screen, `${map}.links:${service}`, `${map}.address:loose`)).toBe(false);
        expect(screen.findHostByTestId(`${map}.address:loose`)).not.toBeNull();
        // States come from their owners: the service's own word and the address's own cause.
        const { t } = await import('@/text');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('machineServices.state.failed')));
        const label = (id: string) => String(screen.findHostByTestId(id)!.props['aria-label'] ?? screen.findHostByTestId(id)!.props.accessibilityLabel);
        expect(label(`${map}.address:main`)).toContain(t('projects.deployments.editors.unreachableOutside'));
        expect(label(`${map}.service:worker`)).toContain(t('machineServices.state.failed'));
        // Everything is known, so nothing is said about missing links.
        expect(screen.findByTestId(`${map}.partial`)).toBeNull();
        expect(screen.findByTestId('project-deployments.environment.services.table')).toBeNull();
      } finally { await retire(); }
    });

    it('opens the page that exists for each node', async () => {
      // A tab opens through the page's mounted Action, admitted for the Home identity the Account is signed in to.
      const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
      const { accountLifetime } = await captureLazyActionAccountContext(serverId);
      const destinations: unknown[] = [];
      const databases: string[] = [];
      const { screen, retire, detail } = await open({ services: ['web', 'db'], template: template(['web', 'db']), domains: [domain('main', 'shop.example.test', 'web')] },
        { home: accountLifetime.scope.serverId, onNavigate: next => { destinations.push(next); }, onOpenDatabase: id => { databases.push(id); } });
      try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${map}.address:main`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${map}.address:main`);
        await screen.pressByTestIdAsync(`${map}.volume:uploads`);
        await waitForHomeGovernance(() => expect(destinations).toEqual([expect.objectContaining({ tab: 'domains' }), expect.objectContaining({ tab: 'settings', section: 'backups' })]));
        await screen.pressByTestIdAsync(`${map}.service:db`);
        expect(databases).toEqual(['db']);
        routerMock.spies.push.mockClear();
        await screen.pressByTestIdAsync(`${map}.service:web`);
        const [href] = routerMock.spies.push.mock.lastCall ?? [];
        expect(typeof href).toBe('string');
        const { searchParams } = new URL(String(href), 'http://localhost');
        const { resolveMachinePageTab } = await import('@/components/machines/page/machinePageTabs');
        expect(resolveMachinePageTab(Object.fromEntries(searchParams)).params).toMatchObject({
          id: 'services', page: 'service', service: 'instance-a/web', environmentId: detail.environment.id,
        });
      } finally { await retire(); }
    });

    it('says once that links are missing, and draws no map where nothing is linked', async () => {
      // A repository's Compose file declares no volumes here: its addresses are known, the rest is not.
      const partial = await open({ services: ['web', 'worker'], domains: [domain('main', 'shop.example.test', 'web')] });
      try {
        await waitForHomeGovernance(() => expect(partial.screen.findHostByTestId(`${map}.address:main`)).not.toBeNull());
        expect(partial.screen.findAllHostsByTestId(`${map}.partial`)).toHaveLength(1);
      } finally { await partial.retire(); }
      await standardCleanup();
      const alone = await open({ services: ['web'] });
      try {
        await waitForHomeGovernance(() => expect(alone.screen.findByTestId('project-deployments.environment.services.table')).not.toBeNull());
        expect(alone.screen.findByTestId(map)).toBeNull();
        expect(alone.screen.findByTestId('project-deployments.environment.services.view:map')).toBeNull();
      } finally { await alone.retire(); }
    });

    it('opens as the list on a phone, with the map one press away', async () => {
      const { screen, retire } = await open({ services: ['web', 'db'], template: template(['web', 'db']), domains: [domain('main', 'shop.example.test', 'web')] }, { phone: true });
      try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.services.view:map')).not.toBeNull());
        expect(screen.findByTestId(map)).toBeNull();
        await screen.pressByTestIdAsync('project-deployments.environment.services.view:map');
        await waitForHomeGovernance(() => expect(inside(screen, `${map}.links:web`, `${map}.address:main`)).toBe(true));
      } finally { await retire(); }
    });
  });

  it('draws no Reached at column when no service is reached anywhere, so the table holds no column of dashes (UI-FIDELITY-R4 R4-11)', async () => {
    const { detail, controller } = environment({ services: ['web'] });
    answerServices(MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [] }));
    const screen = await renderScreen(<DeploymentEnvironmentDetail controller={controller}
      environmentId={detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
      serverId={serverId} phone={false} deploy={null} review={{ pendingId: null, request: () => {}, open: () => {} }}
      onOpenReceipt={() => {}} />);
    try {
      const { Collection } = await import('@happier-dev/plugin-ui');
      const table = () => screen.findAllByType(Collection).find(node => node.props.testID === 'project-deployments.environment.services.table');
      await waitForHomeGovernance(() => expect(table()).toBeDefined());
      const fields = table()!.props.anatomy.fields as readonly { key: string }[];
      expect(fields.map(field => field.key)).not.toContain('reachedAt');
      expect(fields.map(field => field.key)).toContain('memory');
    } finally { await act(async () => { controller.retire(); }); }
  });

  it('says a service the person stopped as that stop, through the service state owner (FIDELITY G10)', async () => {
    const { detail, serving, controller, scope } = environment();
    const service = serving.content.ownServer?.approvedInputBasis.services[0] ?? serving.content.images[0]!.service;
    const instance = 'instance-a';
    const stopped = MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [MachineServiceRowV1Schema.parse({
      serviceId: `${instance}/${service}`, name: service, authority: 'project', lifecyclePurpose: 'deployment',
      generation: 'generation-7', state: 'stopped', environmentId: detail.environment.id,
      health: { status: 'down', observedAtMs: 1, freshness: 'current', expectedDown: 'stop' },
      deployment: { deploymentId: serving.deployment.id, installationId: 'installation-a', service: { kind: 'deployment', machineId,
        environmentId: detail.environment.id, environmentInstanceId: instance, composeService: service, serviceId: `${instance}/${service}` } },
      capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
    })] });
    answerServices(stopped);
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentDetail controller={controller}
      environmentId={detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
      serverId={serverId} phone={false} deploy={null} review={{ pendingId: null, request: () => {}, open: () => {} }}
      onOpenReceipt={() => {}} lifetime={lifetime} /></ModalProvider>);
    try {
      const row = `project-deployments.environment.services.${service}`;
      await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
      const { t } = await import('@/text');
      // The owner's word for a stop the person asked for, never the bare state; the row's accessible name says it too.
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('machineServices.expectedDown.stopped')));
      expect(screen.root.findAll(node => node.props.testID === row && typeof node.props.accessibilityLabel === 'string'
        && node.props.accessibilityLabel.includes(t('machineServices.expectedDown.stopped'))).length).toBeGreaterThan(0);
    } finally { await act(async () => { controller.retire(); }); }
  });

  it('retries an unavailable service search before showing the empty runtime log', async () => {
    const { EnvironmentLogsCompanion } = await import('./EnvironmentLogsCompanion');
    const { detail, controller } = environment();
    const unavailable = MachineServicesListResultV1Schema.parse({ kind: 'unavailable', reason: 'unavailable' });
    const empty = MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [] });
    let result: typeof unavailable | typeof empty = unavailable;
    answerServices(unavailable, () => result);
    const screen = await renderScreen(<EnvironmentLogsCompanion open onClose={() => {}}
      service="app" services={[{ name: 'app' }]} serverId={serverId} environmentId={detail.environment.id}
      machineId={machineId} machineName="Test machine" machineNames={{}} controller={controller}
      deploymentId={null} demand={{ mounted: true, visible: true, focused: true }} readLogs={null}
      controllerMachineId={machineId} />);
    try {
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('environment-logs.empty')).toBeNull();
        expect(screen.findByTestId('environment-logs-unavailable-unavailable')).not.toBeNull();
      });
      result = empty;
      await screen.pressByTestIdAsync('environment-logs-retry');
      await waitForHomeGovernance(() => expect(screen.findByTestId('environment-logs.empty')).not.toBeNull());
    } finally { await screen.unmount(); await act(async () => { controller.retire(); }); }
  });

  it('shows Runtime logs for the row the Environment list knows, the same list the rows read (PAGE-ACCEPT-100 D6b)', async () => {
    const { detail, serving, controller, scope } = environment();
    const service = serving.content.ownServer?.approvedInputBasis.services[0] ?? serving.content.images[0]!.service;
    const instance = 'instance-a';
    const running = MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [MachineServiceRowV1Schema.parse({
      serviceId: `${instance}/${service}`, name: service, authority: 'project', lifecyclePurpose: 'deployment',
      generation: 'generation-7', state: 'running', environmentId: detail.environment.id,
      deployment: { deploymentId: serving.deployment.id, installationId: 'installation-a', service: { kind: 'deployment', machineId,
        environmentId: detail.environment.id, environmentInstanceId: instance, composeService: service, serviceId: `${instance}/${service}` } },
      capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
    })] });
    // Observed on #100: the service-scoped list came back empty while the Environment list named the running row.
    answerServices(running, (input) => (input as { composeService?: string }).composeService
      ? MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [] }) : running);
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentDetail controller={controller}
      environmentId={detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
      serverId={serverId} phone={false} deploy={null} review={{ pendingId: null, request: () => {}, open: () => {} }}
      onOpenReceipt={() => {}} lifetime={lifetime} /></ModalProvider>);
    try {
      await pressServiceRowAction(screen, service, 'logs');
      await waitForHomeGovernance(() => expect(screen.findByTestId('environment-logs.runtime')).not.toBeNull());
      expect(screen.findByTestId('environment-logs.empty')).toBeNull();
    } finally { await act(async () => { controller.retire(); }); }
  });

  it('opens the Logs companion on the row\'s service, and Build shows the serving receipt\'s own steps (P11)', async () => {
    const { detail, serving, controller, scope } = environment();
    const service = serving.content.ownServer?.approvedInputBasis.services[0] ?? serving.content.images[0]!.service;
    const instance = 'instance-a';
    answerServices(MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services: [MachineServiceRowV1Schema.parse({
      serviceId: `${instance}/${service}`, name: service, authority: 'project', lifecyclePurpose: 'deployment',
      generation: 'generation-7', state: 'running', environmentId: detail.environment.id,
      deployment: { deploymentId: serving.deployment.id, installationId: 'installation-a', service: { kind: 'deployment', machineId,
        environmentId: detail.environment.id, environmentInstanceId: instance, composeService: service, serviceId: `${instance}/${service}` } },
      capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
    })] }));
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentDetail controller={controller}
      environmentId={detail.environment.id} demand={{ mounted: true, visible: true, focused: true }} accountId={accountId}
      serverId={serverId} phone={false} deploy={null} review={{ pendingId: null, request: () => {}, open: () => {} }}
      onOpenReceipt={() => {}} lifetime={lifetime} /></ModalProvider>);
    try {
      // Nothing reads or renders logs until the companion is open.
      expect(screen.findByTestId('environment-logs.runtime')).toBeNull();
      await pressServiceRowAction(screen, service, 'logs');
      // The row's service opens on Runtime.
      await waitForHomeGovernance(() => expect(screen.findByTestId('environment-logs.runtime')).not.toBeNull());
      await screen.pressByTestIdAsync('environment-logs.view:build');
      await waitForHomeGovernance(() => expect(screen.findByTestId('environment-logs.build')).not.toBeNull());
    } finally { await act(async () => { controller.retire(); }); }
  });
});
