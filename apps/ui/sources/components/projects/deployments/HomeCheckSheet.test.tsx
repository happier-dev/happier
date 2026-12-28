import * as React from 'react';
import { getStringAsync } from 'expo-clipboard';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationDefinitionDetailSchema, HomeMonitorStoredAutomationDefinitionV1Schema,
  type HomeMonitorPlacementSetInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { NotificationChannelCatalogRecordV1Schema, NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import type { HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { formatServiceCheckMoment } from './formatServiceCheckMoment';

const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/components/ui/popover', async original => (await import('@/dev/testkit/mocks/popover'))
  .createInlinePopoverModuleMock(original));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
  .createModalModuleMock({ renderCustomModals: true, confirmResult: true }).module);

// The Home is the HTTP boundary (Artifacts, Automations, plan, preset, the placement Action). The page, the sheet, the
// Workflow and trigger owners, the placement owner and the Action front door run for real.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storage');
const { MonitoringScreen } = await import('@/components/monitoring/MonitoringScreen');
await import('./HomeCheckSheet');
const { ServiceCheckPage } = await import('./ServiceCheckPage');
const { buildServiceCheckHref } = await import('./deploymentNavigation');
const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
const { AddCheckSetup } = await import('./AddCheckSetup');
const { useDeploymentSavedCheckSnapshot, useDeploymentSavedChecks } = await import('./useDeploymentSavedChecks');
const { subjectStarterEventSeed } = await import('@/components/workflows/triggers/subjectTriggerStarters');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { ModalProvider } = await import('@/modal');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { t } = await import('@/text');

afterEach(async () => {
  routerMock.resetParams();
  resetAccountPlanResourceForTests();
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const PLACEMENT_PATH = '/v1/automations/home-monitor/placement';
const ENDPOINT = 'https://storefront.example/health';
const HOME = 'Fathom Cloud';
const ADDRESS_ID = formatPluginWebhookEndpointIdV1(new Uint8Array(16).fill(7));
const CHECKED_AT = Date.UTC(2026, 11, 20, 9, 5);
const LIMITS = {
  sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25,
} satisfies AccountPlanResponseV1['limits'];
const PLAN: AccountPlanResponseV1 = {
  plan: { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
  limits: { ...LIMITS, managedServers: 3, serverMonitors: 25 },
  usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null },
  supporterRing: false,
  offers: {
    baseLimits: LIMITS, graceDays: 0, teams: null, supporter: null, portalUrl: null, billingReference: 'account',
    plans: [{ id: 'always-on', name: 'Pro', limits: LIMITS, prices: [{ interval: 'month', amountMinor: 1900, currency: 'USD' }] }],
    alwaysOn: {
      homeKind: 'cloud', homeName: HOME,
      alwaysOn: { status: 'active', monthlyPriceCents: 1900, currency: 'USD', planId: 'always-on' },
      managedServers: { active: 0, included: 3, addOnUnits: 0, unitPriceCents: 400, enrolledMachines: [] },
      serverMonitors: { active: 8, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 },
    },
  },
};
function plusPlan(used: number): AccountPlanResponseV1 {
  const limits = { ...LIMITS, includedManagedServers: 0, managedServers: 0, includedServerMonitors: 5, serverMonitors: 5 };
  const offers = PLAN.offers!;
  const homeOffer = offers.alwaysOn!;
  return {
    ...PLAN,
    plan: { ...PLAN.plan!, id: 'plus', name: 'Plus' },
    limits,
    offers: {
      ...offers,
      plans: [...offers.plans, { id: 'plus', name: 'Plus', limits, prices: [{ interval: 'month', amountMinor: 900, currency: 'USD' }] }],
      alwaysOn: { ...homeOffer, alwaysOn: { ...homeOffer.alwaysOn, status: 'available' },
        managedServers: { ...homeOffer.managedServers, included: 0 },
        serverMonitors: { ...homeOffer.serverMonitors, included: 5, active: used } },
    },
  };
}

const HOME_ID = `srv_${'d'.repeat(32)}`;
const laptop = createMachineFixture({ id: 'laptop', active: false, activeAt: 1, storageMode: 'plain', accessClass: 'full' });
const cloudComputer: WorkflowProjectTargetV1 = { machineId: laptop.id, directory: '/repo',
  sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'cloud-small', projectFiles: { kind: 'none' } } };

const WEBHOOK = { v: 1, id: 'ops-webhook', kind: 'webhook', url: 'https://hooks.example/ops', enabled: true, topics: {},
  readyIncludeMessageText: false, requestIncludeMessageText: true, signingSecretRef: null };

type Automations = ReturnType<typeof createWorkflowAutomationHttpBoundary>
  & Readonly<{ persist: (input: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => Promise<{ status: number; body: unknown }> }>;
/** What the Home saves for a placement: the check as the Workflow's trigger, and the next revision of both. */
function savePlacement(automations: Automations, request: HomeMonitorPlacementSetInputV1, state: object = {}) {
  const { rows } = automations;
  const row = rows.get(request.automationId);
  if (request.placement !== 'server') throw new Error('Expected a check on the Home');
  if (!row && request.startsNothing) {
    rows.set(request.automationId, AutomationDefinitionDetailSchema.parse({ id: request.automationId, name: request.definition.name ?? 'Check',
      description: null, enabled: true, workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
      templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, observationOnly: { kind: 'observationOnly', templateVersion: 1 },
      scheduleOccurrences: [], assignments: [], triggers: [] }));
    savePlacement(automations, request, state);
    return;
  }
  if (!row) throw new Error('Expected the saved Workflow a check is placed on');
  const templateVersion = row.templateVersion + 1;
  rows.set(row.id, AutomationDefinitionDetailSchema.parse({ ...row, templateVersion,
    ...(row.executionRecipe ? { executionRecipe: { ...row.executionRecipe, templateVersion } } : {}),
    ...(row.observationOnly ? { observationOnly: { ...row.observationOnly, templateVersion } } : {}),
    triggers: [...row.triggers.filter(trigger => trigger.id !== request.triggerId), { id: request.triggerId, enabled: true,
      revision: request.expectedRevision === null ? 0 : request.expectedRevision + 1, createdAt: 1, updatedAt: CHECKED_AT, kind: 'pluginEvent',
      eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
      triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({
        v: 1, ...(request.subject && { subject: request.subject }), definition: request.definition.kind === 'heartbeat' ? { ...request.definition,
          target: { webhookEndpointId: ADDRESS_ID, ...request.definition.target } } : request.definition, ...state })) }] }));
}

/** A person whose computers are all off opens Monitoring. */
async function openMonitoring({ placement, e2eeSecret, machines = [laptop], channels, phones, plan = PLAN, page = () => <MonitoringScreen /> }: Readonly<{
  /** The page opened instead of Monitoring. */
  page?: () => React.ReactNode;
  plan?: AccountPlanResponseV1;
  placement?: (request: HomeMonitorPlacementSetInputV1, automations: Automations) => HomeDomainAnswer | undefined;
  e2eeSecret?: Uint8Array;
  machines?: readonly (typeof laptop)[];
  /** The places the Account saved to be told. */
  channels?: readonly object[];
  /** The phones the Home can send a notification to; without it the Home does not say. */
  phones?: readonly string[];
}> = {}) {
  const boundary = createWorkflowAutomationHttpBoundary();
  const placements: HomeMonitorPlacementSetInputV1[] = [];
  const persist = async (_input: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
    const response = await boundary.handle(new URL(request.url), request.init);
    if (!response) throw new Error(`Automation boundary has no answer for ${request.init?.method} ${request.url}`);
    const body = await response.json() as { id?: string };
    if (request.init?.method === 'POST' && body.id) {
      for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
        account.home.answer(account.serverId, `${method} /v3/automations/${body.id}`, { select: persist });
      }
    }
    return { status: response.status, body: body as unknown };
  };
  const automations: Automations = { ...boundary, persist };
  const { serverId } = await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines, ...(e2eeSecret ? { e2eeSecret } : {}), httpAnswers: {
    '/v1/account/plan': { body: plan },
    ...(channels ? { [`GET ${NOTIFICATION_CHANNELS_ROUTE_V1}`]: { body: { status: 'present', revision: 1,
      content: { t: 'plain', v: NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels }) } } } } : {}),
    ...(phones ? { 'GET /v1/push-tokens': { body: { tokens: phones.map(token => ({ id: token, token, createdAt: 1, updatedAt: 1 })) } } } : {}),
    'GET /v3/automations': { select: persist },
    'POST /v3/automations': { select: persist },
    'POST /v3/automations/query': { select: (input, request) => (input as { savedHealthWatchers?: unknown }).savedHealthWatchers
      ? { body: { savedHealthWatchers: [], nextCursor: null } } : persist(input, request) },
    ...(e2eeSecret ? { '/v1/account/encryption/currentness': {
      body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: e2eeSecret, homeId: HOME_ID, accountId: 'account-a' }) } } : {}),
    [`POST ${PLACEMENT_PATH}`]: { select: (input: unknown) => {
      const request = input as HomeMonitorPlacementSetInputV1;
      placements.push(request);
      const answer = placement?.(request, automations);
      if (answer) return answer;
      savePlacement(automations, request);
      return { body: { ok: true, placement: request.placement, revision: 0 } };
    } },
  } });
  const presetPath = machinePresetActionEndpointPathV1('machines.presets.get');
  account.home.answer(serverId, presetPath, { body: { kind: 'found', preset: { ...createPlainManagedMachinePresetFixture({
    id: 'cloud-small', homeId: HOME_ID, revision: 1, name: 'Cloud', owner: { kind: 'account', accountId: 'account-a' },
    setup: { scripts: [{ body: 'echo ready', affects: 'none' }] } }), setupRevision: 0 } } });
  storage.setState({ isDataReady: true, automationDefinitionNextCursor: null });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <ModalProvider><AppPaneProvider>{page()}</AppPaneProvider></ModalProvider>
  </InboxArtifactSourceBoundary>);
  const node = (testID: string, handler: string) => screen.root.findAll(candidate => candidate.props.testID === testID
    && typeof candidate.props[handler] === 'function')[0];
  const call = async (testID: string, handler: string, ...args: unknown[]) => {
    await vi.waitFor(() => expect(node(testID, handler), testID).toBeDefined());
    await act(async () => { node(testID, handler)!.props[handler](...args); });
  };
  const chooseAgent = async () => {
    const row = () => screen.root.findAll(candidate => candidate.props.testIDPrefix === 'home-check.then-agent'
      && typeof candidate.props.onChangeField === 'function')[0];
    await vi.waitFor(() => expect(row()).toBeDefined());
    await act(async () => row()!.props.onChangeField('agentTarget',
      { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }));
  };
  const status = () => screen.root.findAll(candidate => candidate.props.testID === 'home-check.status')
    .flatMap(found => found.findAll(child => typeof child.children?.[0] === 'string')).map(child => String(child.children[0]))[0];
  return { screen, automations, placements, node, call, chooseAgent, status };
}

describe('Add check while every computer is off', () => {
  it('keeps a watched service check in the Machine editor when the Home offers Always-On', async () => {
    const subject = { kind: 'machineService', machineId: laptop.id, serviceId: 'watched-web' } as const;
    const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
    const close = vi.fn();
    const view = await openMonitoring({ page: () => {
      const lifetime = captureActiveServerAccountScopeLifetime();
      if (!lifetime) throw new Error('Expected the signed-in Account');
      return <AddCheckSetup testID="add-check" lifetime={lifetime} onClose={close} seed={{
        eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceInstanceId: createHealthCheckSourceInstanceIdV1(subject),
        setupInput: { v: 1, subject }, newSourceSetup: true,
      }} />;
    } });
    try {
      await vi.waitFor(() => {
        expect(view.screen.findByTestId('home-check.add')).toBeNull();
        const editor = view.screen.findByType(PluginEventAutomationEditor);
        expect(editor.props.newSourceSetup?.seed.setupInput.subject).toEqual(subject);
        expect(editor.props.newSourceSetup?.heading?.originAlternative).toBeUndefined();
      });
    } finally {
      await view.screen.unmount();
    }
  });

  it('puts the check on the Home and starts its Run on the chosen cloud computer', async () => {
    const view = await openMonitoring();
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'sendPrompt');
      expect(view.node('home-check.add', 'onPress')?.props.disabled).toBe(true);
      await view.call('home-check.runs-on', 'onChange', cloudComputer);
      await view.chooseAgent();
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.placements, view.status()).toHaveLength(1));

      const [created] = view.automations.creates;
      expect(created).toMatchObject({ enabled: false, triggers: [] });
      expect(view.placements[0]).toEqual({ placement: 'server', automationId: created!.automationId, triggerId: expect.any(String),
        expectedRevision: null, definition: expect.objectContaining({ kind: 'http', target: expect.objectContaining({ endpoint: ENDPOINT }) }) });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(JSON.stringify(routerMock.spies.push.mock.calls), view.status()).toContain(created!.automationId);
      });
      // The place it runs is confirmed after the check is saved, and keeps the check.
      const [confirmed] = view.automations.reconciles;
      expect(confirmed).toMatchObject({ automationId: created!.automationId, input: { enabled: true, expectedTemplateVersion: 2,
        triggers: [{ kind: 'existing', triggerId: view.placements[0]!.triggerId }], removedTriggers: [] } });
      expect(view.automations.rows.get(created!.automationId)).toMatchObject({ enabled: true, triggers: [{ id: view.placements[0]!.triggerId }],
        executionRecipe: { workflow: { t: 'plain', v: { workspace: { sessionPlacement: { kind: 'preset', presetId: 'cloud-small' } } } } } });
      expect(view.node('home-check.add', 'onPress')).toBeUndefined();
    } finally {
      await view.screen.unmount();
    }
  });

  it('takes over the address typed for a computer and needs nothing else to tell the phone', async () => {
    const { showHomeCheckSheet } = await import('./HomeCheckSheet');
    const view = await openMonitoring();
    try {
      await act(async () => { showHomeCheckSheet({ lifetime: captureActiveServerAccountScopeLifetime()!,
        initialDraft: { kind: 'http', endpoint: ENDPOINT } }); });
      expect(view.node('health-setup-endpoint', 'onChange')?.props.value).toBe(ENDPOINT);
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.placements, view.status()).toHaveLength(1));
      expect(view.placements[0]).toMatchObject({ definition: { kind: 'http', target: { endpoint: ENDPOINT } } });
    } finally {
      await view.screen.unmount();
    }
  });

  it('starts its Run on a cloud computer for a person who has no computer at all', async () => {
    const { SessionPlacementChips } = await import('@/components/sessions/new/placement/SessionPlacementChips');
    const view = await openMonitoring({ machines: [] });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'sendPrompt');
      const chips = () => view.screen.findAllByType(SessionPlacementChips)[0];
      await vi.waitFor(() => expect(chips()?.props.onSelectManagedPreset).toBeDefined());
      const cloud = createPlainManagedMachinePresetFixture({ id: 'cloud-small', homeId: HOME_ID, revision: 1, name: 'Cloud',
        owner: { kind: 'account', accountId: 'owner' },
        launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud', choices: {} } });
      await act(async () => { chips()!.props.onSelectManagedPreset!(cloud.opened); });
      await view.chooseAgent();
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.automations.reconciles, view.status()).toHaveLength(1));

      const [created] = view.automations.creates;
      const saved = view.automations.rows.get(created!.automationId);
      expect(saved).toMatchObject({ enabled: true, assignments: [], executionRecipe: { workflow: { t: 'plain',
        v: { workspace: { sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'cloud-small' } } } } } });
    } finally {
      await view.screen.unmount();
    }
  });

  it('adds a heartbeat check: the Home makes the address, and the Run says which job went quiet', async () => {
    const view = await openMonitoring();
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-kind', 'onChange', 'heartbeat');
      await view.call('home-check.then', 'onSelect', 'sendPrompt');
      expect(view.node('health-setup-endpoint', 'onChange')).toBeUndefined();
      await view.call('health-setup-more', 'onExpandedChange', true);
      await view.call('health-setup-name', 'onChange', 'Nightly backup');
      const prompt = t('projects.deployments.monitoring.homeCheck.heartbeatPrompt', { name: 'Nightly backup' });
      await vi.waitFor(() => expect(view.screen.root.findAll(node => node.props.value === prompt).length).toBeGreaterThan(0));
      await view.call('home-check.runs-on', 'onChange', cloudComputer);
      await view.chooseAgent();
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.automations.reconciles, view.status()).toHaveLength(1));
      expect(view.placements[0]).toMatchObject({ placement: 'server', definition: { kind: 'heartbeat', name: 'Nightly backup',
        target: { graceMs: 60_000 }, consecutiveFailuresBeforeAlerting: 1 } });
    } finally {
      await view.screen.unmount();
    }
  });

  it('explains how to enable plugin webhooks when the Home refuses a new heartbeat', async () => {
    const view = await openMonitoring({ placement: () => ({ status: 409,
      body: { ok: false, error: 'feature_unavailable' } }) });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-kind', 'onChange', 'heartbeat');
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => {
        expect(view.placements).toMatchObject([{ definition: { kind: 'heartbeat' } }]);
        expect(view.automations.rows.size).toBe(0);
        expect(view.status()).toBe(t('errors.heartbeatPluginWebhooksDisabled'));
      });
    } finally {
      await view.screen.unmount();
    }
  });

  it('keeps the form and leaves no Workflow behind when the Home has no room for the check', async () => {
    const view = await openMonitoring({ placement: () => ({ status: 409,
      body: { ok: false, error: 'server_monitor_limit', included: 25, current: 25, pricePreview: null } }) });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'sendPrompt');
      await view.call('home-check.runs-on', 'onChange', cloudComputer);
      await view.chooseAgent();
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(view.placements).toHaveLength(1);
        expect(view.automations.rows.size).toBe(0);
        expect(view.status()).toBe(t('alwaysOnLookAfter.monitorLimit', { home: HOME }));
      });
      expect(view.node('health-setup-endpoint', 'onChange')?.props.value).toBe(ENDPOINT);
      expect(view.status()).not.toContain(t('projects.deployments.monitoring.homeCheck.leftBehind'));
    } finally {
      await view.screen.unmount();
    }
  });

  it('leaves neither the check nor its Workflow when the answer that saved it is lost', async () => {
    const view = await openMonitoring({ placement: (request, automations) => {
      savePlacement(automations, request);
      return { status: 502, body: { error: 'bad_gateway' } };
    } });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'sendPrompt');
      await view.call('home-check.runs-on', 'onChange', cloudComputer);
      await view.chooseAgent();
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(view.placements).toHaveLength(1);
        expect(view.automations.rows.size).toBe(0);
        expect(view.status()).toBeTruthy();
      });
      expect(view.status()).not.toContain(t('projects.deployments.monitoring.homeCheck.leftBehind'));
      expect(view.node('health-setup-endpoint', 'onChange')?.props.value).toBe(ENDPOINT);
    } finally {
      await view.screen.unmount();
    }
  });

  it('lets the Home itself tell the phone: no computer to choose, no message to write and no Workflow', async () => {
    const view = await openMonitoring({ channels: [WEBHOOK] });
    const h = 'projects.deployments.monitoring.homeCheck' as const;
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'notifyMe');
      await vi.waitFor(() => expect(view.screen.getTextContent()).toContain(t(`${h}.nothingStarts`)));
      expect(view.screen.getTextContent()).toContain(t(`${h}.phoneAndDevices`));
      expect(view.node('home-check.runs-on', 'onChange')).toBeUndefined();
      expect(view.screen.findByTestId('home-check.then-message')).toBeNull();
      // With every computer off, the Account's own places stay choosable; the others say what they need.
      await vi.waitFor(() => expect(view.node('home-check.send-to', 'onSelect')?.props.items).toEqual([
        expect.objectContaining({ id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID, checked: true }),
        expect.objectContaining({ id: WEBHOOK.id }),
        expect.objectContaining({ disabled: true, subtitle: t('workflows.triggers.then.sendToNeedsComputerReason') }),
      ]));
      expect(view.screen.findByTestId('home-check.send-to-failed')).toBeNull();

      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.placements, view.status()).toHaveLength(1));
      const [placed] = view.placements;
      expect(placed).toEqual({ placement: 'server', automationId: expect.any(String), triggerId: expect.any(String), expectedRevision: null,
        startsNothing: true, definition: expect.objectContaining({ target: expect.objectContaining({ endpoint: ENDPOINT }) }) });
      await vi.waitFor(() => expect(JSON.stringify(routerMock.spies.push.mock.calls), view.status()).toContain(placed!.automationId));
      expect(view.automations.creates).toEqual([]);
      expect(view.automations.reconciles).toEqual([]);
      expect(view.automations.rows.get(placed!.automationId)).toMatchObject({ enabled: true, triggers: [{ id: placed!.triggerId }] });
    } finally {
      await view.screen.unmount();
    }
  });

  it('lists a check added from an Environment there, with its page and its result, and in that Environment\'s Health', async () => {
    const environment = { serverId: HOME_ID, projectSourceId: 'source', environmentId: 'staging' };
    const seen: { rows?: ReturnType<typeof useDeploymentSavedChecks>['rows']; health?: unknown } = {};
    function EnvironmentPage() {
      const [lifetime] = React.useState(() => captureActiveServerAccountScopeLifetime()!);
      seen.rows = useDeploymentSavedChecks(lifetime, environment.environmentId, true).rows;
      seen.health = useDeploymentSavedCheckSnapshot(lifetime, environment.environmentId, true, false).snapshot?.observations;
      return <AddCheckSetup testID="add-check" lifetime={lifetime} deploymentEnvironment={environment} onClose={() => {}}
        seed={subjectStarterEventSeed('addCheck', { subject: { kind: 'environment', environmentId: environment.environmentId,
          machineId: laptop.id }, controllerMachineId: laptop.id })} />;
    }
    const view = await openMonitoring({ page: () => <EnvironmentPage />, placement: (request, automations) => {
      savePlacement(automations, request, { previousStatus: 'up' });
      return { body: { ok: true, placement: 'server', revision: 0 } };
    } });
    try {
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'notifyMe');
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.placements, view.status()).toHaveLength(1));
      const { automationId, triggerId } = view.placements[0]!;
      await act(async () => { publishHomeAccountChange(account.serverId, [automationId], { changeKinds: ['automation'], workflowTriggersAffect: true,
        deploymentSavedCheckEnvironmentIds: [environment.environmentId] }); });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(seen.rows).toEqual([expect.objectContaining({ healthStatus: 'up', observedAt: CHECKED_AT,
          href: buildServiceCheckHref({ serverId: environment.serverId, automationId, triggerId, checkId: triggerId }) })]);
        expect(seen.health).toEqual([expect.objectContaining({ environmentId: 'staging', automationId, triggerId, status: 'up' })]);
      });
    } finally {
      await view.screen.unmount();
    }
  });

  it.each([[[], true], [['ExponentPushToken[phone]'], false], [undefined, false]] as const)(
    'says before Add when no phone could hear of a failure (phones: %j)', async (phones, missing) => {
      const view = await openMonitoring({ phones });
      try {
        await view.call('monitoring.empty.addCheck', 'onPress');
        await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
        await view.call('home-check.then', 'onSelect', 'notifyMe');
        await vi.waitFor(() => expect(view.screen.getTextContent()).toContain(t(missing ? 'projects.deployments.monitoring.homeCheck.noPhoneYet' : 'projects.deployments.monitoring.homeCheck.nothingStarts')));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(view.screen.getTextContent().includes(t('projects.deployments.monitoring.homeCheck.noPhoneYet'))).toBe(missing);
        // The check still shows its result, so it can be added either way.
        expect(view.node('home-check.add', 'onPress')?.props.disabled).toBe(false);
      } finally {
        await view.screen.unmount();
      }
    });

  it('asks where it runs and what to say once a webhook is told as well', async () => {
    const view = await openMonitoring({ channels: [WEBHOOK] });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'notifyMe');
      await vi.waitFor(() => expect(view.node('home-check.send-to', 'onSelect')?.props.items).toHaveLength(3));
      await view.call('home-check.send-to', 'onSelect', WEBHOOK.id);
      const message = t('projects.deployments.monitoring.homeCheck.message', { address: ENDPOINT });
      await vi.waitFor(() => expect(view.screen.root.findAll(node => node.props.value === message).length).toBeGreaterThan(0));
      expect(view.node('home-check.add', 'onPress')?.props.disabled).toBe(true);
      await view.call('home-check.runs-on', 'onChange', cloudComputer);
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.automations.reconciles, view.status()).toHaveLength(1));
      expect(view.placements[0]).not.toHaveProperty('startsNothing');
      // The saved Workflow is what tells the webhook.
      const written = account.home.requests.filter(request => request.path.startsWith('/v1/artifacts') && request.input !== undefined)
        .map(request => { const { body } = (request.input ?? {}) as { body?: string }; return body ? atob(body) : ''; }).join();
      expect(written).toContain(WEBHOOK.id);
    } finally {
      await view.screen.unmount();
    }
  });

  it('leaves no check behind when the answer that saved a check for the phone is lost', async () => {
    const view = await openMonitoring({ placement: (request, automations) => {
      savePlacement(automations, request);
      for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
        account.home.answer(account.serverId, `${method} /v3/automations/${request.automationId}`, { select: automations.persist });
      }
      return { status: 502, body: { error: 'bad_gateway' } };
    } });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'notifyMe');
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(view.placements).toHaveLength(1);
        expect(view.automations.rows.size).toBe(0);
        expect(view.status()).toBeTruthy();
      });
    } finally {
      await view.screen.unmount();
    }
  });

  it('tells a person with an encrypted Account that the Home reads the address, and seals everything else', async () => {
    const view = await openMonitoring({ e2eeSecret: new Uint8Array(32).fill(23) });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
      await view.call('home-check.then', 'onSelect', 'sendPrompt');
      expect(view.screen.getTextContent()).toContain(t('projects.deployments.monitoring.homeCheck.addressHintEncrypted'));
      await view.call('home-check.runs-on', 'onChange', { machineId: laptop.id, directory: '/repo' });
      await view.chooseAgent();
      await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
      await view.call('home-check.add', 'onPress');
      await vi.waitFor(() => expect(view.automations.reconciles, view.status()).toHaveLength(1));

      expect(view.placements[0]).toMatchObject({ placement: 'server', definition: { target: { endpoint: ENDPOINT } } });
      const saved = account.home.requests.filter(request => request.path !== PLACEMENT_PATH && request.input !== undefined);
      expect(saved.length).toBeGreaterThan(0);
      expect(view.automations.creates[0]!.executionRecipe).toMatchObject({ workflow: { t: 'encrypted' } });
      const readable = JSON.stringify(saved.map(request => request.input));
      for (const secret of ['storefront.example', '/repo']) expect(readable).not.toContain(secret);
    } finally {
      await view.screen.unmount();
    }
  });
});

describe('The page of a check the Home runs', () => {
  /** The check a person added, as its page finds it once the Home has looked. */
  async function openCheck(state: object, field: readonly [testID: string, value: string] = ['health-setup-endpoint', ENDPOINT],
    options?: { addPlan: AccountPlanResponseV1; editPlan: AccountPlanResponseV1 }) {
    const view = await openMonitoring({ plan: options?.addPlan });
    await view.call('monitoring.empty.addCheck', 'onPress');
    await view.call(field[0], 'onChange', field[1]);
    await view.call('home-check.then', 'onSelect', 'sendPrompt');
    await view.call('home-check.runs-on', 'onChange', cloudComputer);
    await view.chooseAgent();
    await vi.waitFor(() => expect(view.node('home-check.add', 'onPress')?.props.disabled, view.status()).toBe(false));
    if (options) expect(view.node('home-check.add', 'onPress')?.props.title).toBe(t('projects.deployments.settingsSections.addCheck'));
    await view.call('home-check.add', 'onPress');
    await vi.waitFor(() => expect(view.automations.reconciles, view.status()).toHaveLength(1));
    if (options) account.home.answer(account.serverId, '/v1/account/plan', { body: options.editPlan });
    await view.screen.unmount();
    const [placed] = view.placements;
    if (placed?.placement !== 'server') throw new Error('Expected a check on the Home');
    savePlacement(view.automations, { ...placed, expectedRevision: 0 }, state);
    if (options) {
      const { refreshAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');
      await refreshAccountPlan({ serverId: account.serverId });
    }
    routerMock.module.router.setParams({ automation: placed.automationId, trigger: placed.triggerId, check: placed.triggerId });
    const screen = await renderScreen(<InboxArtifactSourceBoundary>
      <ModalProvider><AppPaneProvider><ServiceCheckPage /></AppPaneProvider></ModalProvider>
    </InboxArtifactSourceBoundary>);
    const node = (testID: string, handler: string) => screen.root.findAll(candidate => candidate.props.testID === testID
      && typeof candidate.props[handler] === 'function')[0];
    const call = async (testID: string, handler: string, ...args: unknown[]) => {
      await vi.waitFor(() => expect(node(testID, handler), testID).toBeDefined());
      await act(async () => { node(testID, handler)!.props[handler](...args); });
    };
    return { screen, call, node, automations: view.automations, placements: view.placements, automationId: placed.automationId,
      triggerId: placed.triggerId };
  }
  const h = 'projects.deployments.monitoring.homeCheck' as const;

  it('says when the Home last looked and why its failure started nothing', async () => {
    const page = await openCheck({ previousStatus: 'up', pending: { dueMs: CHECKED_AT - 60_000, status: 'down', reason: 'noEnabledAssignment' } });
    try {
      await vi.waitFor(() => expect(page.screen.getTextContent()).toContain(t(`${h}.alertNotStarted`)));
      const text = page.screen.getTextContent();
      expect(text).toContain(t(`${h}.alertNoMachine`));
      expect(text).toContain(formatServiceCheckMoment(CHECKED_AT));
      expect(text).toContain(HOME);
      // Nothing the Home does not keep is shown as an empty figure.
      expect(page.screen.findByTestId('services.check.facts')).toBeNull();
    } finally {
      await page.screen.unmount();
    }
  });

  it('says why the check fails: the answer the Home got and the one the check expects', async () => {
    const page = await openCheck({ previousStatus: 'down',
      cause: { kind: 'http', vantage: 'outside', reason: 'http_status_mismatch', httpStatus: 200, expectStatus: 404 } });
    try {
      await vi.waitFor(() => expect(page.screen.getTextContent())
        .toContain(t('projects.deployments.services.causeAnswered', { status: '200', expected: '404' })));
    } finally {
      await page.screen.unmount();
    }
  });

  it('shows a new result as soon as the Home announces it, while the page stays open', async () => {
    const page = await openCheck({ previousStatus: 'up', pending: { dueMs: CHECKED_AT - 60_000, status: 'down', reason: 'noEnabledAssignment' } });
    try {
      await vi.waitFor(() => expect(page.screen.getTextContent()).toContain(t(`${h}.alertNotStarted`)));
      const [placed] = page.placements;
      if (placed?.placement !== 'server') throw new Error('Expected a check on the Home');
      savePlacement(page.automations, { ...placed, expectedRevision: 0 }, { previousStatus: 'up' });
      await act(async () => publishHomeAccountChange(account.serverId, [page.automationId], { changeKinds: ['automation'] }));
      await vi.waitFor(() => expect(page.screen.getTextContent()).toContain(t('projects.deployments.healthUp')));
      expect(page.screen.getTextContent()).not.toContain(t(`${h}.alertNotStarted`));
    } finally {
      await page.screen.unmount();
    }
  });

  it('says what a failure starts and on which computer', async () => {
    const page = await openCheck({ previousStatus: 'up' });
    try {
      await vi.waitFor(() => expect(page.node('services.check.settings.whenFails', 'onPress')?.props.subtitle)
        .toBe(`${t(`${h}.investigateName`, { name: ENDPOINT })} · Cloud`));
    } finally {
      await page.screen.unmount();
    }
  });

  it('shows a check that answers again as working, with no alert', async () => {
    const page = await openCheck({ previousStatus: 'up' });
    try {
      await vi.waitFor(() => expect(page.screen.findByTestId(`services.check.result.${CHECKED_AT}`)).not.toBeNull());
      expect(page.screen.getTextContent()).toContain(t('projects.deployments.healthUp'));
      expect(page.screen.getTextContent()).not.toContain(t(`${h}.alertNotStarted`));
    } finally {
      await page.screen.unmount();
    }
  });

  it('says that a check the Home could not make has no known result', async () => {
    const page = await openCheck({ previousStatus: 'unknown' });
    try {
      await vi.waitFor(() => expect(page.screen.getTextContent()).toContain(t('projects.deployments.healthUnknown')));
      expect(page.screen.getTextContent()).not.toContain(t('projects.deployments.monitoring.notChecked'));
    } finally {
      await page.screen.unmount();
    }
  });

  it('Plus adds its fifth check and edits it at capacity without checkout', async () => {
    const page = await openCheck({}, ['health-setup-endpoint', ENDPOINT], { addPlan: plusPlan(4), editPlan: plusPlan(5) });
    try {
      await page.call('services.check.settings.address', 'onPress');
      await page.call('health-setup-endpoint', 'onChange', 'https://storefront.example/ready');
      await page.call('home-check-edit.save', 'onPress');
      await vi.waitFor(() => expect(page.placements).toHaveLength(2));
      expect(page.placements[1]).toMatchObject({ placement: 'server', expectedRevision: 1,
        definition: { kind: 'http', target: { endpoint: 'https://storefront.example/ready' } } });
    } finally {
      await page.screen.unmount();
    }
  });

  it('changes the address the Home opens and keeps the cloud computer it may start', async () => {
    const page = await openCheck({ previousStatus: 'up' });
    try {
      await page.call('services.check.settings.address', 'onPress');
      await vi.waitFor(() => expect(page.node('health-setup-endpoint', 'onChange')?.props.value).toBe(ENDPOINT));
      expect(page.node('home-check-edit.save', 'onPress')?.props.disabled).toBe(true);
      await page.call('health-setup-endpoint', 'onChange', 'https://storefront.example/ready');
      await page.call('home-check-edit.save', 'onPress');
      await vi.waitFor(() => expect(page.placements).toHaveLength(2));
      expect(page.placements[1]).toMatchObject({ placement: 'server', automationId: page.automationId, triggerId: page.triggerId,
        expectedRevision: 1, definition: { kind: 'http', target: { endpoint: 'https://storefront.example/ready' } } });
      // Saving the check ends the permission to start the computer, so it is given again.
      await vi.waitFor(() => expect(page.automations.reconciles).toHaveLength(2));
      expect(page.automations.reconciles[1]).toMatchObject({ automationId: page.automationId, input: { enabled: true } });
      await vi.waitFor(() => expect(page.node('home-check-edit.save', 'onPress')).toBeUndefined());
      await vi.waitFor(() => expect(page.screen.getTextContent()).toContain('storefront.example/ready'));
    } finally {
      await page.screen.unmount();
    }
  });

  it('copies the address of a heartbeat on request, and changes how late a ping may be without a new address', async () => {
    const page = await openCheck({ previousStatus: 'up' }, ['health-setup-kind', 'heartbeat']);
    const publicUrl = 'https://happier.example/v1/plugins/webhooks/wh_route_nightly';
    account.home.answer(account.serverId, 'POST /v1/plugins/webhooks/endpoints/read', { body: { webhookEndpointId: ADDRESS_ID, revision: 1,
      contribution: { pluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, localId: 'health-heartbeat' }, sourceInstanceId: page.triggerId,
      routing: 'accountEndpoint', readiness: 'ready', publicUrl, createdAt: 1 } });
    try {
      expect(account.home.requests.some(request => request.path === '/v1/plugins/webhooks/endpoints/read')).toBe(false);
      await page.call('services.check.settings.heartbeat', 'onPress');
      await vi.waitFor(async () => expect(await getStringAsync()).toBe(publicUrl));

      await page.call('services.check.settings.alert', 'onPress');
      await page.call('health-setup-grace', 'onChange', 300_000);
      await page.call('home-check-edit.save', 'onPress');
      await vi.waitFor(() => expect(page.placements).toHaveLength(2));
      expect(page.placements[1]).toMatchObject({ definition: { kind: 'heartbeat', target: { webhookEndpointId: ADDRESS_ID, graceMs: 300_000 } } });
    } finally {
      await page.screen.unmount();
    }
  });

  it('leads from its Workflow\'s trigger back to the check, which only its own page can change', async () => {
    const screen = await renderScreen(<TriggerPluginEventRows testID="row" machineId={null} serverId={HOME_ID} onChange={() => {}}
      when={{ kind: 'pluginEvent', value: null, eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor }}
      eventEdit={{ automationId: 'automation-1', triggerId: 'trigger-1' }} />);
    try {
      await screen.pressByTestIdAsync('row-configure-event');
      expect(routerMock.spies.push).toHaveBeenLastCalledWith(buildServiceCheckHref({ serverId: HOME_ID, automationId: 'automation-1', triggerId: 'trigger-1' }));
      expect(screen.findByTestId('row-event-read')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('deletes the check', async () => {
    const page = await openCheck({ previousStatus: 'up' });
    try {
      await page.call('services.check.menu', 'onPress');
      await page.call('services.check.menu.delete', 'onPress');
      await vi.waitFor(() => expect(page.automations.rows.get(page.automationId)?.triggers ?? []).toEqual([]));
      await vi.waitFor(() => expect(routerMock.spies.replace).toHaveBeenLastCalledWith('/monitoring'));
    } finally {
      await page.screen.unmount();
    }
  });
});
