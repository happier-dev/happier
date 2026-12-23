import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationDefinitionDetailSchema, HomeMonitorStoredAutomationDefinitionV1Schema,
  type HomeMonitorPlacementSetInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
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
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { ModalProvider } = await import('@/modal');
const { t } = await import('@/text');

afterEach(async () => {
  resetAccountPlanResourceForTests();
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const PLACEMENT_PATH = '/v1/automations/home-monitor/placement';
const ENDPOINT = 'https://storefront.example/health';
const HOME = 'Fathom Cloud';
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
const HOME_ID = `srv_${'d'.repeat(32)}`;
const laptop = createMachineFixture({ id: 'laptop', active: false, activeAt: 1, storageMode: 'plain', accessClass: 'full' });
const cloudComputer: WorkflowProjectTargetV1 = { machineId: laptop.id, directory: '/repo',
  sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'cloud-small', projectFiles: { kind: 'none' } } };

type Automations = ReturnType<typeof createWorkflowAutomationHttpBoundary>;
/** What the Home saves for a placement: the check as the Workflow's trigger, and the next revision of both. */
function savePlacement({ rows }: Automations, request: HomeMonitorPlacementSetInputV1) {
  const row = rows.get(request.automationId);
  if (!row || request.placement !== 'server') throw new Error('Expected the saved Workflow a check is placed on');
  const templateVersion = row.templateVersion + 1;
  rows.set(row.id, AutomationDefinitionDetailSchema.parse({ ...row, templateVersion,
    executionRecipe: { ...row.executionRecipe, templateVersion },
    triggers: [...row.triggers, { id: request.triggerId, enabled: true, revision: 0, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
      eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
      triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({
        v: 1, definition: request.definition, consecutiveFailures: 0 })) }] }));
}

/** A person whose computers are all off opens Monitoring. */
async function openMonitoring({ placement, e2eeSecret }: Readonly<{
  placement?: (request: HomeMonitorPlacementSetInputV1, automations: Automations) => HomeDomainAnswer | undefined;
  e2eeSecret?: Uint8Array;
}> = {}) {
  const automations = createWorkflowAutomationHttpBoundary();
  const placements: HomeMonitorPlacementSetInputV1[] = [];
  const persist = async (_input: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
    const response = await automations.handle(new URL(request.url), request.init);
    if (!response) throw new Error(`Automation boundary has no answer for ${request.init?.method} ${request.url}`);
    const body = await response.json() as { id?: string };
    if (request.init?.method === 'POST' && body.id) {
      for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
        account.home.answer(account.serverId, `${method} /v3/automations/${body.id}`, { select: persist });
      }
    }
    return { status: response.status, body: body as unknown };
  };
  const { serverId } = await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines: [laptop], ...(e2eeSecret ? { e2eeSecret } : {}), httpAnswers: {
    '/v1/account/plan': { body: PLAN },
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
    <ModalProvider><AppPaneProvider><MonitoringScreen /></AppPaneProvider></ModalProvider>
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
  it('puts the check on the Home and starts its Run on the chosen cloud computer', async () => {
    const view = await openMonitoring();
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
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

  it('keeps the form and leaves no Workflow behind when the Home has no room for the check', async () => {
    const view = await openMonitoring({ placement: () => ({ status: 409,
      body: { ok: false, error: 'server_monitor_limit', included: 25, current: 25, pricePreview: null } }) });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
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

  it('tells a person with an encrypted Account that the Home reads the address, and seals everything else', async () => {
    const view = await openMonitoring({ e2eeSecret: new Uint8Array(32).fill(23) });
    try {
      await view.call('monitoring.empty.addCheck', 'onPress');
      await view.call('health-setup-endpoint', 'onChange', ENDPOINT);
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
