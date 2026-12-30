import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { WorkflowDefinitionArtifactBodyV1Schema, WorkflowDefinitionArtifactHeaderV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
const modalSpies = vi.hoisted(() => ({ show: null as null | ReturnType<typeof vi.fn> }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  const boundary = createModalModuleMock();
  modalSpies.show = boundary.spies.show;
  return boundary.module;
});

const MACHINE_ID = 'vps';
const machine = createMachineFixture({ id: MACHINE_ID, active: true, isShared: false });
const rpc = createProviderSettingsHarness({ machines: [machine] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { MachineServicesHubTab } = await import('./MachineTabCompositions');
const { MachinePageStateContext } = await import('./machinePageContext');
const { useManagedEnrolledMachine } = await import('@/components/settings/machines/managed/useManagedEnrolledMachine');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
const { buildTriggerTarget } = await import('@/components/workflows/triggers/sessionTriggerForm');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { t } = await import('@/text');

afterEach(async () => {
  standardCleanup();
  routerMock.spies.push.mockClear();
  modalSpies.show?.mockClear();
  await account.reset();
  rpc.reset();
});

const triggerIdOf = (id: string) => `33333333-3333-4333-8333-33333333333${id}`;
const checkSummary = (id: string, eventRef: Readonly<{ pluginId: string; localId: string }> = HEALTH_CHECK_EVENT_REFS_V1.status) => createAutomationDefinitionSummary({ id, name: `Check ${id}`, description: null, enabled: true,
  targetType: 'existingSession', existingSessionId: 'session-1', templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
  triggers: [{ id: triggerIdOf(id), revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
    eventRef, sourceSelectorId: '22222222-2222-4222-8222-222222222222',
    sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null }] } as never);

/** One saved check of an Environment, as the Home answers it. */
async function environmentCheck(id: string, environmentId: string) {
  const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventDeclarationV1');
  const summary = checkSummary(id);
  const { detail: _detail, linkedExistingSessionId: _session, ...input } = summary;
  const trigger = summary.triggers[0]!;
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected a check Event');
  return AutomationDefinitionDetailSchema.parse({ ...input, targetType: null, existingSessionId: null,
    observationOnly: { kind: 'observationOnly', templateVersion: summary.templateVersion },
    triggers: [{ ...trigger, triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain' as const,
      binding: { v: 1, automationId: summary.id, triggerId: trigger.id, triggerRevision: trigger.revision,
        triggerKind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
      definition: { v: 1, sourceInstanceId: `health:${environmentId}`, displayLabel: `Check ${id}`,
        sourceConfig: { v: 1, subject: { kind: 'environment', environmentId }, checks: [{ checkId: 'readiness',
          kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' }, binding: { kind: 'healthCheck' },
          config: { endpoint: `https://${environmentId}.example/ready`, expectStatus: 204 }, periodMs: 300_000, consecutiveFailuresBeforeAlerting: 1 }] },
        filter: null, maximumObservationAgeMs: null },
    })) }] });
}

/** One check the Home runs by itself: a Machine's own offline check, or an address of an Environment. */
async function homeCheck(id: string, stored: Readonly<Record<string, unknown>>) {
  const { AutomationDefinitionDetailSchema, HomeMonitorStoredAutomationDefinitionV1Schema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const summary = checkSummary(id, HOME_MONITOR_EVENT_REFS_V1.monitor);
  const { detail: _detail, linkedExistingSessionId: _session, ...input } = summary;
  return AutomationDefinitionDetailSchema.parse({ ...input, targetType: null, existingSessionId: null,
    observationOnly: { kind: 'observationOnly', templateVersion: summary.templateVersion },
    triggers: [{ ...summary.triggers[0]!, triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({ v: 1, ...stored })) }] });
}
const HOME_RATE = { intervalSeconds: 300, timeoutMs: 1000, consecutiveFailuresBeforeAlerting: 1 };

const NOTIFY_WORKFLOW = '11111111-1111-4111-8111-111111111111';
const homeId = (n: number) => `srv_looked_after_checks_${n}`;
let homes = 0;
async function openServices(options: Readonly<{ savedNotify?: { enabled: boolean }; offlineAlert?: boolean; twoProjects?: boolean; otherHomeActive?: boolean; shared?: boolean }> = {}) {
  const serverIdentityId = homeId(++homes);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId, id: 'shop', projectSourceId: 'shop-source' });
  const twin = createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId, id: 'blog', projectSourceId: 'blog-source' });
  const environments = options.twoProjects ? [environment, twin] : [environment];
  const details = [await environmentCheck('1', 'shop'), await environmentCheck('2', 'elsewhere'),
    await homeCheck('3', { definition: { kind: 'daemon_offline', target: { machineId: MACHINE_ID }, ...HOME_RATE } }),
    await homeCheck('4', { definition: { kind: 'daemon_offline', target: { machineId: 'other' }, ...HOME_RATE } }),
    await homeCheck('5', { subject: { kind: 'environment', environmentId: 'shop' },
      definition: { kind: 'http', target: { endpoint: 'https://from-home.example/ready', expectStatus: 200 }, ...HOME_RATE } })];
  const { serverId } = await account.restore({ serverIdentityId, machines: [machine],
    settings: { machineOfflineAlertsV1: { machineIds: options.offlineAlert ? [MACHINE_ID] : [] } },
    httpAnswers: {
      // A Home without plans looks after Machines itself, at no price.
      '/v1/account/plan': { status: 404, body: { error: 'not_found' } },
      '/v1/deployments/machine-references': { body: { homeId: serverIdentityId, machineId: MACHINE_ID, coverage: 'complete', nextCursor: null,
        references: environments.map(({ id }) => ({ kind: 'deployment_environment', id, name: '', deploymentRoles: ['runtime'] })) } },
      '/v1/deployments/environments': { body: { ok: true, items: environments, nextCursor: null } },
      '/v1/projects/sources': { body: { ok: true, sources: environments.map(({ projectSourceId }) => ({ id: projectSourceId, revision: 1,
        name: projectSourceId === 'shop-source' ? 'Shop' : 'Blog', audience: [], owner: { kind: 'account', accountId: 'account-a' }, createdByAccountId: 'account-a' })),
        coverage: { complete: true, nextCursor: null } } },
      'POST /v3/automations/query': { select: input => ({ body: typeof input === 'object' && input !== null && 'subject' in input
        ? { automations: [], nextCursor: null, skippedNotSharedCount: 0, attached: options.savedNotify ? [{
          automationId: 'tell-me', triggerId: 'offline', workflowDefinitionId: NOTIFY_WORKFLOW, relation: 'direct',
          enabled: options.savedNotify.enabled, revision: 1,
          summary: { kind: 'pluginEvent', eventRef: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'machine-offline' } },
          setUpBy: { accountId: 'account-a', displayName: 'Owner' } }] : [] }
        : { automations: details, nextCursor: null } }) },
    } });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const writer = await captureLazyActionAccountContext(serverId);
  const { scope } = writer.accountLifetime;
  try {
    for (const { id, contentArtifactId } of environments) await writer.createArtifactDocument({ artifactId: contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: options.twoProjects ? 'Production' : `${id === 'shop' ? 'Shop' : 'Blog'} Production` }, body: '{}' });
    const target = buildTriggerTarget({ kind: 'notifyMe', message: 'It went offline', title: '', channels: [] }, 'account');
    if (target?.kind !== 'inline') throw new Error('Expected the notify steps');
    await writer.createArtifactDocument({ artifactId: NOTIFY_WORKFLOW,
      header: WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1', definitionId: NOTIFY_WORKFLOW,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Tell me' } }),
      body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({ kind: 'workflow-definition.v1', definition: target.definition })) });
  } finally { writer.dispose(); }
  await act(async () => { storage.setState({ automations: { '1': checkSummary('1'), '2': checkSummary('2'),
    ...Object.fromEntries(['3', '4', '5'].map(id => [id, checkSummary(id, HOME_MONITOR_EVENT_REFS_V1.monitor)])) }, isDataReady: true,
    automationDefinitionNextCursor: null }); });
  const activeHome = options.otherHomeActive ? await account.addHome({
    name: 'Other Home', serverUrl: 'https://other-machine-checks.example', accountId: 'other-owner',
  }) : serverId;
  // The page around this tab, with the Machine and managed record it has read.
  function Page(props: React.PropsWithChildren) {
    const managedEnrolled = useManagedEnrolledMachine({ serverId, enrolledMachineId: MACHINE_ID });
    const target = { machineId: MACHINE_ID, requestedServerId: serverId, serverId, activeServerId: activeHome,
      machine: { ...machine, isShared: options.shared === true }, machineName: 'hetzner-vps', machineSentenceName: 'hetzner-vps',
      isServerSwitching: false, isHydratingMachine: false, switchReady: true };
    return <MachinePageStateContext.Provider value={{ target, managedEnrolled, refreshKey: 0, reload: async () => {} }}>{props.children}</MachinePageStateContext.Provider>;
  }
  const screen = await renderScreen(<InboxArtifactSourceBoundary><AppPaneProvider><Page>
    <MachineServicesHubTab serverId={serverId} machineId={MACHINE_ID} machineName="hetzner-vps" online
      params={{ id: 'services' }} setParams={() => {}} />
  </Page></AppPaneProvider></InboxArtifactSourceBoundary>);
  const settle = (check: () => unknown) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const label = (testID: string) => screen.findHostByTestId(testID)?.props.accessibilityLabel as string | undefined;
  if (!options.otherHomeActive) {
    await settle(() => expect(screen.findHostByTestId('machine-detail.response.tellYou'), screen.getTextContent()).not.toBeNull());
  }
  return { screen, settle, label, scope, activeHome };
}

const section = 'alwaysOnLookAfter' as const;

it('opens the Machine health starter on its addressed Home with the check left for setup', async () => {
  const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
  const { screen, settle, scope, activeHome } = await openServices({ otherHomeActive: true });
  const restorePopoverGlobals = withPopoverWebGlobals();
  try {
    expect(getActiveServerId()).toBe(activeHome);
    const starter = 'subject-triggers-starter:healthFailed';
    await settle(() => expect(screen.findByTestId(starter), screen.getTextContent()).not.toBeNull());
    await act(async () => screen.findByTestId(starter)!.props.onPress());
    await act(async () => screen.findByTestId('workflow-builder-open-editor')!.props.onPress());
    const route = routerMock.spies.push.mock.calls.at(-1)?.[0];
    if (typeof route !== 'object' || route === null || !('params' in route)) throw new Error('Expected Workflow editor route');
    const params = route.params;
    if (typeof params !== 'object' || params === null || !('definitionDraftSeedId' in params) ||
        typeof params.definitionDraftSeedId !== 'string') throw new Error('Expected Workflow definition draft seed ID');
    const seed = readWorkflowDefinitionDraftSeed(params.definitionDraftSeedId, scope);
    expect(seed?.incompleteTriggers?.pending[0]?.eventSeed).toEqual({
      eventRef: HEALTH_CHECK_EVENT_REFS_V1.failed,
      monitoringMachineId: MACHINE_ID,
      setupInput: { v: 1, serverId: scope.serverId },
    });
    expect(getActiveServerId()).toBe(activeHome);
  } finally {
    restorePopoverGlobals();
    await screen.unmount();
  }
});

// Watching runs as the computer's owner, so nobody else is offered a folder or a health check of it to watch.
it.each([true, false])('offers to watch a folder or a health check only on an own computer (shared: %s)', async (shared) => {
  const { screen, settle } = await openServices({ shared });
  await settle(() => expect(screen.findByTestId('subject-triggers-starter:nightly'), screen.getTextContent()).not.toBeNull());
  expect(['folderWatch', 'healthFailed'].filter(starter => screen.findByTestId(`subject-triggers-starter:${starter}`) !== null))
    .toEqual(shared ? [] : ['folderWatch', 'healthFailed']);
});

it('lists the checks of what runs on this Machine and no other, and opens one', async () => {
  const { screen, settle } = await openServices();
  const own = `services.checks.row.1.${triggerIdOf('1')}.readiness`;
  await settle(() => expect(screen.findHostByTestId(own), screen.getTextContent()).not.toBeNull());
  expect(screen.getTextContent()).not.toContain('elsewhere.example');
  // Checks the Home runs belong here the same way: this Machine's own, and its Environment's.
  const listed = (id: string) => screen.tree.root.findAll(node => typeof node.type === 'string'
    && typeof node.props.testID === 'string' && node.props.testID.startsWith(`services.checks.row.${id}.`)).length > 0;
  expect(['1', '2', '3', '4', '5'].filter(listed)).toEqual(['1', '3', '5']);
  await screen.pressByTestIdAsync(own);
  expect(JSON.stringify(routerMock.spies.push.mock.calls)).toContain(triggerIdOf('1'));
});

it('adds a check for what runs here, observed from this Machine', async () => {
  const { screen, settle } = await openServices();
  await settle(() => expect(screen.findHostByTestId('machine-detail.checks.add')).not.toBeNull());
  await screen.pressByTestIdAsync('machine-detail.checks.add');
  const [config] = modalSpies.show!.mock.calls.at(-1)!;
  expect(config.props).toMatchObject({
    deploymentEnvironment: { projectSourceId: 'shop-source', environmentId: 'shop' },
    seed: { monitoringMachineId: MACHINE_ID, setupInput: { subject: { kind: 'environment', environmentId: 'shop' }, environmentName: 'Shop Production' } },
  });
});

it('names the Project of each subject when several run here, since Environments share names', async () => {
  const { screen, settle } = await openServices({ twoProjects: true });
  await settle(() => expect(screen.findHostByTestId('machine-detail.checks.add')).not.toBeNull());
  const titles = () => screen.findAllByType(DropdownMenu).flatMap(menu => menu.props.items as readonly { id: string; title: string }[])
    .filter(item => item.id.startsWith('environment:')).map(item => item.title).sort();
  await settle(() => expect(titles()).toEqual(['Blog · Production', 'Shop · Production']));
});

it('says each response is off until it is saved, and opens it filled in for this Machine', async () => {
  const { screen, settle, label, scope } = await openServices();
  await settle(() => expect(label('machine-detail.response.investigate')).toContain(t('common.off')));
  expect(label('machine-detail.response.tellYou')).toContain(t('common.off'));
  const opened = async (testID: string) => {
    routerMock.spies.push.mockClear();
    await screen.pressByTestIdAsync(testID);
    const route = routerMock.spies.push.mock.calls[0]?.[0] as { pathname: string; params: { definitionDraftSeedId: string } };
    expect(route.pathname).toBe('/workflows/[id]');
    return readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, scope);
  };
  // The Machine's own event: Save sets it up with this Machine as its subject, which is how this page finds it again.
  const offline = { kind: 'machine', machineId: MACHINE_ID, event: 'offline' };
  expect(await opened('machine-detail.response.tellYou')).toMatchObject({ nativeEvent: offline,
    definition: { blocks: [{ kind: 'action', actionId: 'notifications.notify_me' }] } });
  expect(await opened('machine-detail.response.investigate')).toMatchObject({ nativeEvent: offline,
    definition: { blocks: [{ kind: 'step', document: { text: t(`${section}.investigatePrompt`, { machine: 'hetzner-vps' }) } }] } });
});

it('opens the saved Automation that tells the person, and says whether it is on', async () => {
  const { screen, settle, label } = await openServices({ savedNotify: { enabled: true } });
  await settle(() => expect(label('machine-detail.response.tellYou')).toContain(t('common.on')));
  await settle(() => expect(label('machine-detail.response.investigate')).toContain(t('common.off')));
  await screen.pressByTestIdAsync('machine-detail.response.tellYou');
  expect(routerMock.spies.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/workflows',
    params: expect.objectContaining({ trigger: 'tell-me', triggerId: 'offline' }) }));
});

it('never says telling is off while this Machine has its offline alert', async () => {
  const { settle, label } = await openServices({ savedNotify: { enabled: false }, offlineAlert: true });
  await settle(() => expect(label('machine-detail.response.tellYou')).toContain(t('common.on')));
});
