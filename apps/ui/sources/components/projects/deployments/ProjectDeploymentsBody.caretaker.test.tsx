import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { DeploymentDomainContentV1Schema, DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { createWorkflowAutomationHttpBoundary, createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { alwaysOnAccountPlanFixture } from '@/dev/testkit/fixtures/alwaysOnAccountPlan';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

// The Home's plan answer is the HTTP boundary; the Project page, the Environment page and the offer run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { refreshAccountPlan, resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { useDeploymentPresentationDemand } = await import('./useDeploymentPresentationDemand');

afterEach(async () => {
  standardCleanup();
  resetAccountPlanResourceForTests();
  await homes.reset();
});

/** The Home's plan as it answers while it looks after exactly these Machines. */
function planLookingAfter(machineIds: readonly string[]): AccountPlanResponseV1 {
  const plan = alwaysOnAccountPlanFixture('proAtLimit');
  const alwaysOn = plan.offers!.alwaysOn!;
  return { ...plan, offers: { ...plan.offers!, alwaysOn: { ...alwaysOn, managedServers: { ...alwaysOn.managedServers,
    active: machineIds.length, enrolledMachines: machineIds.map(machineId => ({ machineId, canControlPower: false })) } } } };
}

async function openEnvironment(options: Readonly<{ otherHome?: boolean; lookedAfter: readonly string[]; observer?: string; domain?: boolean }>) {
  const home = (name: string, digit: string, active: boolean) => homes.addHome({ name,
    serverUrl: `https://caretaker-${digit}.example`, accountId: 'alice', serverIdentityId: `srv_${digit.repeat(32)}`, currentAccount: true, active });
  const activeId = await home('Active Home', 'a', true);
  const serverId = options.otherHome ? await home('Other Home', 'b', false) : activeId;
  for (const id of new Set([activeId, serverId])) {
    homes.answer(id, '/v1/account/plan', { body: planLookingAfter(options.lookedAfter) });
  }
  const account = await captureLazyActionAccountContext(serverId);
  const lifetime = account.accountLifetime;
  const base = createDeploymentEnvironmentDetailV1();
  // One Environment on two Machines, so a read per Machine would show.
  const detail = { ...base, content: options.observer ? { ...base.content,
    healthObserverMachineId: options.observer } : base.content, environment: { ...base.environment, serverId: lifetime.scope.serverId }, targetLinks: base.targetLinks.map(row => ({ ...row,
    targetLink: { ...row.targetLink, machines: ['vps-1', 'vps-2'], members: ['vps-1', 'vps-2'].map(machineId => ({
      ...row.targetLink.members[0]!, machineId, installationId: `${machineId}-installation` })) } })) };
  await publishMachineInventoryForTest(lifetime.scope, ['vps-1', 'vps-2', ...(options.observer ? [options.observer] : [])].map(id => createMachineFixture({
    id, installationId: `${id}-installation`, activeAt: Date.now(), metadata: { displayName: id } as never })));
  const scope = { ...lifetime.scope, projectSourceId: 'source-app' };
  const receipt = createDeploymentReceiptDetailV1();
  const environmentId = detail.environment.id;
  const targetLinkId = detail.targetLinks[0]!.targetLink.id;
  const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'checked-domain', environmentId, targetLinkId,
    state: 'active', revision: 1, createdByAccountId: 'alice', createdAtMs: 1, updatedAtMs: 1,
    contentArtifactId: 'domain-artifact', contentHeaderVersion: 1, contentBodyVersion: 1 });
  const domainItems = options.domain ? [{ domain, title: 'Address',
    content: DeploymentDomainContentV1Schema.parse({ hostname: 'app.test', target: { service: 'app', containerPort: 3000 } }) }] : [];
  if (options.domain && options.observer) {
    const automations = createWorkflowAutomationHttpBoundary();
    const id = 'saved-check';
    const subject = { kind: 'environment', environmentId } as const;
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
    const deploymentEnvironment = { serverId: scope.serverId, projectSourceId: scope.projectSourceId, environmentId };
    automations.rows.set(id, AutomationDefinitionDetailSchema.parse({
      id, name: 'Address check', description: null, enabled: true, existingSessionId: null, targetType: null,
      templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, scheduleOccurrences: [], scopeSessionId: null,
      workflowDefinitionId: null, assignments: [], deploymentEnvironment, observationOnly: { kind: 'observationOnly', templateVersion: 1, deploymentEnvironment },
      triggers: [createWorkflowAutomationTriggerDetailFixture(id, { triggerId: AutomationTriggerIdSchema.parse('domain-trigger'), trigger: {
        kind: 'pluginEvent', enabled: true, eventRef, sourceContractVersion: 1,
        sourceInstanceId: createHealthCheckSourceInstanceIdV1(subject), displayLabel: 'Address check', filter: null, maximumObservationAgeMs: null,
        sourceConfig: { v: 1, subject, checks: [{ checkId: domain.id, kind: { pluginId: eventRef.pluginId, localId: 'http' },
          binding: { kind: 'environmentHealth', domainId: domain.id, targetLinkId }, config: {}, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] },
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
          machineId: options.observer, pluginId: eventRef.pluginId, materializationId: 'watcher-materialization',
        } },
      } }, 1)],
    }));
    homes.answer(serverId, 'POST /v3/automations/query', { select: async (_input, request) => {
      const result = await automations.handle(new URL(request.url), request.init);
      if (!result) throw new Error('Expected the saved Domain check query');
      return { status: result.status, body: await result.json() };
    } });
  }
  const controller = createDeploymentReadControllerV1({ scope, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Production' }], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    readReceipt: async () => ({ ok: true, value: receipt }),
    listDomains: async () => ({ ok: true, value: { items: domainItems, nextCursor: null } }),
    listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
  } });
  const navigation = { push: () => {}, replace: () => {}, back: () => {} };
  function Page() {
    return <ProjectDeploymentsView controller={controller} demand={useDeploymentPresentationDemand(false)} lifetime={lifetime}
      serverId={scope.serverId} accountId={scope.accountId} sourceId="source-app" />;
  }
  const open = () => renderScreen(<AccountNoticeInvestigationBoundary>
    <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
      <DestinationInstanceContext.Provider value={{ tabId: 'pane-a', ref: { kind: 'route', params: { deploymentEnvironment: detail.environment.id } } as never,
        pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
        <Page />
      </DestinationInstanceContext.Provider>
    </AppShellColumnContext.Provider>
  </AccountNoticeInvestigationBoundary>);
  return { activeId, serverId, open, dispose: () => { controller.retire(); account.dispose(); } };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type Node = NonNullable<ReturnType<Screen['findByTestId']>>;
const textOf = (node: Node | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('');
const serverFact = (screen: Screen, machineId: string) => {
  const fact = screen.findHostByTestId(`project-deployments.environment.server.${machineId}`);
  return fact ? textOf(fact) : null;
};
const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });

it('the Environment page says which of its servers the Home looks after, from one plan read (f-g1)', async () => {
  const view = await openEnvironment({ lookedAfter: ['vps-1'] });
  let screen = await view.open();
  try {
    await settle(() => expect(serverFact(screen, 'vps-1')).toContain('vps-1 · looked after by Fathom Cloud'));
    expect(serverFact(screen, 'vps-2')).toContain('vps-2');
    expect(serverFact(screen, 'vps-2')).not.toContain('looked after by');
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(1);
    await screen.unmount();

    // The caretaker changed: the reopened page says who looks after each server now.
    homes.answer(view.serverId, '/v1/account/plan', { body: planLookingAfter(['vps-2']) });
    await act(async () => { await refreshAccountPlan(); });
    screen = await view.open();
    await settle(() => expect(serverFact(screen, 'vps-2')).toContain('vps-2 · looked after by Fathom Cloud'));
    expect(serverFact(screen, 'vps-1')).not.toContain('looked after by');
  } finally { await screen.unmount(); view.dispose(); }
});

it('says nothing about who looks after a server of another Home, whose plan this page does not read', async () => {
  const view = await openEnvironment({ otherHome: true, lookedAfter: ['vps-1'] });
  const screen = await view.open();
  try {
    await settle(() => expect(serverFact(screen, 'vps-1')).toContain('vps-1'));
    expect(serverFact(screen, 'vps-1')).not.toContain('looked after by');
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
  } finally { await screen.unmount(); view.dispose(); }
});

it('reopens an Environment without an address as unchecked even with a saved observer choice', async () => {
  const view = await openEnvironment({ lookedAfter: [], observer: 'watcher-b' });
  const screen = await view.open();
  try {
    await settle(() => expect(serverFact(screen, 'vps-1')).toContain('Not checked'));
    expect(serverFact(screen, 'vps-1')).not.toContain('watcher-b');
    expect(serverFact(screen, 'watcher-b')).toBeNull();
  } finally { await screen.unmount(); view.dispose(); }
});

it('reopens the app on its original server and names the saved Domain watcher', async () => {
  const view = await openEnvironment({ lookedAfter: [], observer: 'watcher-b', domain: true });
  let screen = await view.open();
  try {
    await settle(() => expect(serverFact(screen, 'vps-1')).toContain('looked after by watcher-b'));
    await screen.unmount();
    screen = await view.open();
    await settle(() => expect(serverFact(screen, 'vps-1')).toContain('looked after by watcher-b'));
    expect(serverFact(screen, 'watcher-b')).toBeNull();
  } finally { await screen.unmount(); view.dispose(); }
});
