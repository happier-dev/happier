import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationDefinitionDetailSchema,
  AutomationDefinitionListItemSchema,
  type HomeMonitorPlacementSetInputV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { AlwaysOnPlacement } from '@happier-dev/plugin-ui/components';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/components/ui/popover', async original => (await import('@/dev/testkit/mocks/popover'))
  .createInlinePopoverModuleMock(original));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
  .createModalModuleMock({ renderCustomModals: true }).module);

// The Home is the HTTP boundary (Automation detail, plan, the placement Action); the seed read, the offer, the sequence
// and the Action front door run for real.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { ServiceCheckDetail } = await import('./ServiceCheckDetail');
const { ServiceCheckPage } = await import('./ServiceCheckPage');
const { renderAccountScreen } = await import('@/dev/testkit/render/renderAccountScreen');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const { useManagedInventory } = await import('@/components/store/inventory/useManagedInventory');
const { renderHook } = await import('@/dev/testkit');
const { sync } = await import('@/sync/sync');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { t } = await import('@/text');

const originalPlatform = Platform.OS;
afterEach(async () => {
  routerMock.resetParams();
  Platform.OS = originalPlatform;
  vi.unstubAllGlobals();
  resetAccountPlanResourceForTests();
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const NOW = Date.UTC(2026, 11, 4, 10, 0, 0);
const PLACEMENT_PATH = '/v1/automations/home-monitor/placement';
const ADD_ON_PATH = '/v1/billing/always-on/add-ons/set';
const CHECKOUT_URL = 'https://checkout.example/always-on';
const ENDPOINT = 'https://storefront.example/health';
const HOME = 'Fathom Cloud';

const BASE_LIMITS = {
  sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null,
} satisfies AccountPlanResponseV1['limits'];
const ALWAYS_ON_LIMITS = { ...BASE_LIMITS, includedManagedServers: 3, includedServerMonitors: 25 };
const PRO = {
  id: 'always-on', name: 'Pro', limits: ALWAYS_ON_LIMITS,
  prices: [{ interval: 'month' as const, amountMinor: 1900, currency: 'USD', checkoutUrl: CHECKOUT_URL }],
};

type HomeState = 'free' | 'pro' | 'proChecksFull' | 'selfHosted';

function plan(state: HomeState): AccountPlanResponseV1 {
  const active = state === 'pro' || state === 'proChecksFull';
  const checksUsed = state === 'proChecksFull' ? 25 : 8;
  return {
    plan: active ? { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true,
      graceEndsAt: null, overdue: false } : null,
    limits: active ? { ...ALWAYS_ON_LIMITS, managedServers: 3, serverMonitors: 25 } : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS, graceDays: 0, plans: state === 'selfHosted' ? [] : [{ ...PRO, id: 'alternate', name: 'Alternate',
        prices: [{ interval: 'month', amountMinor: 3900, currency: 'USD' }] }, PRO], teams: null, supporter: null, portalUrl: null,
      ...(state === 'selfHosted' ? {} : { billingReference: 'account' as const, alwaysOn: {
        homeKind: 'cloud' as const, homeName: HOME,
        alwaysOn: { status: active ? 'active' as const : 'available' as const, monthlyPriceCents: 1900, currency: 'USD', planId: PRO.id },
        managedServers: { active: 0, included: 3, addOnUnits: 0, unitPriceCents: 400, enrolledMachines: [] },
        serverMonitors: { active: checksUsed, included: 25, addOnPackSize: 25 as const, addOnUnits: 0, packPriceCents: 500 },
      } }),
    },
  };
}

const id = 'storefront-check';
const triggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333341');
const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('22222222-2222-4222-8222-222222222241');
const observer = createMachineFixture({ id: 'observer-place', active: true, activeAt: Date.now(), storageMode: 'plain' });
const check = {
  checkId: 'readiness', kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' as const },
  binding: { kind: 'healthCheck' as const }, config: { endpoint: ENDPOINT, expectStatus: 200 }, periodMs: 60_000,
  consecutiveFailuresBeforeAlerting: 1,
};
const sourceConfig = { v: 1, subject: { kind: 'machineService', machineId: observer.id, serviceId: 'systemd:storefront' }, checks: [check] };
const watcher = { machineId: observer.id, machineInstallationId: 'observer-installation',
  pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, materializationId: 'machine-services-observer' };
const HOME_DEFINITION = { kind: 'http' as const, target: { endpoint: ENDPOINT, expectStatus: 200 }, intervalSeconds: 60,
  timeoutMs: 30_000, consecutiveFailuresBeforeAlerting: 1 };

function trigger(placement: 'machine' | 'home', revision: number) {
  const base = { id: triggerId, kind: 'pluginEvent', revision, enabled: true, createdAt: 1, updatedAt: 1, sourceSelectorId,
    sourceStatus: null, sourceCatalogStatus: null };
  if (placement === 'home') return { ...base, eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceContractVersion: 1,
    observation: { kind: 'checkpointedPull', watcher: null } };
  return { ...base, eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceContractVersion: 1,
    observation: { kind: 'checkpointedPull', watcher } };
}

const MACHINE_TRIGGER = {
  kind: 'pluginEvent', eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceContractVersion: 1,
  sourceInstanceId: 'storefront-source', displayLabel: 'Storefront checks', filter: null, maximumObservationAgeMs: null,
  sourceConfig, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
    machineId: watcher.machineId, pluginId: watcher.pluginId, materializationId: watcher.materializationId,
  } },
} as const;

function detail(placement: 'machine' | 'home', revision: number, movedFromMachine = false) {
  const summary = AutomationDefinitionListItemSchema.parse({
    id, name: 'Storefront', description: null, enabled: true, targetType: 'newSession', existingSessionId: null,
    templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
    assignments: [{ machineId: observer.id, enabled: true, priority: 100, updatedAt: null }],
    triggers: [trigger(placement, revision)],
  });
  const triggerDefinitionEnvelope = placement === 'home'
    ? JSON.stringify({ v: 1, definition: HOME_DEFINITION, consecutiveFailures: 0, ...(movedFromMachine ? { machineTrigger: MACHINE_TRIGGER } : {}) })
    : JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, automationId: id, triggerId, triggerRevision: revision, triggerKind: 'pluginEvent',
        eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceSelectorId },
      definition: { v: 1, sourceInstanceId: 'storefront-source', displayLabel: 'Storefront checks', filter: null,
        maximumObservationAgeMs: null, sourceConfig },
    }));
  // An ordinary Automation (its own recipe): an observation-only one is the Home's typed refusal, exercised below.
  const executionRecipe = { v: 1, templateVersion: 1, template: { t: 'plain', v: { v: 1, prompt: 'Investigate the failing check.' } },
    triggerEvidence: null, target: { kind: 'newSession', spawn: {
      executionTarget: { serverId: 'server-1', machineId: observer.id }, directory: { kind: 'path', path: '/workspace' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } };
  return { summary, detail: AutomationDefinitionDetailSchema.parse({ ...summary, executionRecipe,
    triggers: [{ ...summary.triggers[0], triggerDefinitionEnvelope }] }) };
}

/** One saved check on its Home: the Automation detail moves with each accepted placement, as the Home stores it. */
async function mount(state: HomeState, placement: 'machine' | 'home', placementAnswer?: (input: HomeMonitorPlacementSetInputV1) =>
  Readonly<{ status?: number; body: unknown }>) {
  let current = detail(placement, 1);
  const placements: HomeMonitorPlacementSetInputV1[] = [];
  const events: string[] = [];
  const scope = await account.restore({ machines: [observer], httpAnswers: {
    [`POST ${ADD_ON_PATH}`]: { select: (input: unknown) => {
      events.push(`addOn:${JSON.stringify(input)}`);
      return { body: { ok: true, kind: 'updated', units: 1 } };
    } },
    ['GET /v3/automations/' + id]: { select: () => ({ body: current.detail }) },
    '/v1/account/plan': { body: plan(state) },
    'GET /v3/automations': { select: () => ({ body: { automations: [current.summary], nextCursor: null } }) },
    'POST /v3/automations/query': { select: () => ({ body: { automations: [current.detail], nextCursor: null } }) },
    'POST /v1/billing/checkout': { select: input => ({
      body: { url: (input as { product: string }).product === 'plan:always-on:month' ? CHECKOUT_URL : 'https://checkout.example/alternate' },
    }) },
    [`POST ${PLACEMENT_PATH}`]: { select: (input: unknown) => {
      const request = input as HomeMonitorPlacementSetInputV1;
      placements.push(request);
      events.push(`placement:${request.placement}`);
      const answer = placementAnswer?.(request);
      if (answer) return answer;
      const next = request.placement === 'server' ? 'home' : 'machine';
      current = detail(next, request.expectedRevision === null ? 1 : request.expectedRevision + 1, request.placement === 'server');
      return { body: { ok: true, placement: request.placement, revision: current.summary.triggers[0]!.revision } };
    } },
  } });
  const row = (): ManagedConfiguredCheckRow => ({
    kind: 'configuredCheck', key: id, scope, automationId: id, triggerId,
    native: createAutomationDefinitionSummary(current.summary),
    definitionFacts: { kind: 'available', observerMachineId: placement === 'machine' ? observer.id : null, checks: [{ checkId: check.checkId,
      name: 'HTTP', targetLabel: ENDPOINT, titleTarget: null, periodMs: 60_000, domainId: null, keyFlow: null }] },
    lastResults: { kind: 'available', checks: [] },
  });
  const screen = await renderScreen(<ServiceCheckDetail row={row()} nowMs={NOW} />);
  const rerender = async () => { await act(async () => screen.update(<ServiceCheckDetail row={row()} nowMs={NOW} />)); };
  const choice = () => screen.root.findAll(node => node.props.testIDPrefix === 'services.check.settings.placement'
    && typeof node.props.onChange === 'function')[0];
  const choose = async (next: AlwaysOnPlacement) => {
    const node = choice();
    if (!node) throw new Error('missing Check from placement choice');
    await act(async () => node.props.onChange(next));
  };
  const apply = () => screen.root.findAll(node => node.props.testID === 'services.check.settings.placement.apply'
    && typeof node.props.onPress === 'function')[0];
  const notice = () => screen.root.findAll(node => node.props.testID === 'services.check.settings.placement.notice'
    && typeof node.props.title === 'string')[0]?.props.title as string | undefined;
  const has = (testID: string) => screen.root.findAll(node => node.props.testID === testID).length > 0;
  // The outermost node with that testID (a component and the host it renders both carry it).
  const text = (testID: string) => (screen.root.findAll(node => node.props.testID === testID)[0]
    ?.findAll(child => typeof child.children?.[0] === 'string').map(child => String(child.children[0])) ?? [])
    .join(' ');
  await vi.waitFor(() => expect(choice()).toBeDefined());
  return { screen, rerender, choice, choose, apply, notice, placements, events, has, text, scope };
}

describe('Check from: where a saved check runs (Always-On monitor placement)', () => {
  it('Pro: moves a Machine check to the Home, then back to the same Machine trigger it came from', async () => {
    const view = await mount('pro', 'machine');
    try {
      expect(view.choice()?.props.value).toBe('machine');
      expect(view.apply()).toBeUndefined();

      await view.choose('alwaysOn');
      expect(view.apply()?.props.title).toBe(t('common.save'));
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.placements).toEqual([{ placement: 'server', automationId: id, triggerId,
        expectedRevision: 1, definition: HOME_DEFINITION }]));
      await view.rerender();
      await vi.waitFor(() => expect(view.choice()?.props.value).toBe('alwaysOn'));
      expect(view.notice()).toBeUndefined();

      await view.choose('machine');
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.placements).toHaveLength(2));
      expect(view.placements[1]).toEqual({ placement: 'machine', automationId: id, triggerId, expectedRevision: 2,
        trigger: MACHINE_TRIGGER });
    } finally {
      await view.screen.unmount();
    }
  });

  it('keeps the moved check in refreshed Services inventory and opens its saved address on a fresh page', async () => {
    const view = await mount('pro', 'machine');
    const query = { scope: view.scope, machine: null, projectKey: null, presented: true, kinds: ['configuredCheck'] as const };
    const inventory = await renderHook(() => useManagedInventory(query), {
      wrapper: ({ children }) => <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary>,
    });
    try {
      await act(async () => { await sync.refreshAutomations(); });
      await vi.waitFor(() => expect(inventory.getCurrent().operationalFamilies.configuredCheck.rows.map(row => row.automationId)).toEqual([id]));
      await view.choose('alwaysOn');
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.placements.map(request => request.placement)).toEqual(['server']));
      await act(async () => { await sync.refreshAutomations(); });
      await vi.waitFor(() => expect(inventory.getCurrent().operationalFamilies.configuredCheck.rows).toEqual([
        expect.objectContaining({ automationId: id, triggerId, native: expect.objectContaining({
          triggers: [expect.objectContaining({ eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor })],
        }) }),
      ]));
      routerMock.module.router.setParams({ automation: id, trigger: triggerId, check: check.checkId });
      const page = await renderAccountScreen(<ServiceCheckPage />);
      try {
        await vi.waitFor(() => expect(page.findHostByTestId('services.check.settings.placement')).toBeTruthy());
        expect(page.findHostByTestId('services.check.page.missing')).toBeNull();
        const placement = page.root.findAll(node => node.props.testIDPrefix === 'services.check.settings.placement'
          && typeof node.props.onChange === 'function')[0];
        expect(placement?.props.value).toBe('alwaysOn');
        await act(async () => placement!.props.onChange('machine'));
        const save = page.root.findAll(node => node.props.testID === 'services.check.settings.placement.apply'
          && typeof node.props.onPress === 'function')[0];
        await act(async () => save!.props.onPress());
        await vi.waitFor(() => expect(view.placements.at(-1)).toEqual({
          placement: 'machine', automationId: id, triggerId, expectedRevision: 2, trigger: MACHINE_TRIGGER,
        }));
      } finally {
        await page.unmount();
      }
    } finally {
      await inventory.unmount();
      await view.screen.unmount();
    }
  });

  it('a check already on the Home opens there and says moving it back needs its Machine, without a request', async () => {
    const view = await mount('pro', 'home');
    try {
      expect(view.choice()?.props.value).toBe('alwaysOn');
      await view.choose('machine');
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.monitorNeedsMachine', { home: HOME })));
      expect(view.placements).toEqual([]);
      routerMock.module.router.setParams({ automation: id, trigger: triggerId, check: check.checkId });
      const page = await renderAccountScreen(<ServiceCheckPage />);
      try {
        await vi.waitFor(() => expect(page.findHostByTestId('services.check.settings.placement')).toBeTruthy());
      } finally {
        await page.unmount();
      }
    } finally {
      await view.screen.unmount();
    }
  });

  it('Free: choosing the Home prices Always-On and its press opens the plan checkout, placing nothing', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('free', 'machine');
    try {
      await view.choose('alwaysOn');
      expect(view.apply()?.props.title).toBe(t('alwaysOnLookAfter.start', { price: '$19' }));
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer'));
      expect(view.notice()).toBe(t('alwaysOnLookAfter.checkoutOpened', { home: HOME }));
      expect(view.placements).toEqual([]);
    } finally {
      await view.screen.unmount();
    }
  });

  it('buys one more monthly cloud-check pack through the verified units Action', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const raw = plan('pro');
    const offer = raw.offers!.alwaysOn!;
    const scope = await account.restore({ httpAnswers: {
      'POST /v1/billing/always-on/add-ons/set': { select: input => ({
        body: (input as { addOn: string; units: number }).addOn === 'serverMonitors'
          && (input as { units: number }).units === 3 ? { ok: true, kind: 'checkout', url: CHECKOUT_URL }
          : { ok: false, error: 'provider_unavailable' },
      }) },
    } });
    const { resolveAlwaysOnOffer } = await import('@happier-dev/plugin-ui/components');
    const { buyServerMonitorPack } = await import('@/sync/ops/plans/alwaysOnLookAfter');
    const resolved = resolveAlwaysOnOffer({ homeName: HOME, plan: { ...raw, offers: { ...raw.offers!, alwaysOn: {
      ...offer, serverMonitors: { ...offer.serverMonitors, addOnUnits: 2 },
    } } } });
    await expect(buyServerMonitorPack({ scope, offer: resolved })).resolves.toEqual({ kind: 'checkout' });
    expect(open).toHaveBeenCalledWith(CHECKOUT_URL, '_blank', 'noopener,noreferrer');
  });

  it('self-hosted (plans: []): the Home is offered with no price and its press places the check there', async () => {
    const view = await mount('selfHosted', 'machine');
    try {
      await view.choose('alwaysOn');
      expect(view.apply()?.props.title).toBe(t('common.save'));
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.placements.map(request => request.placement)).toEqual(['server']));
    } finally {
      await view.screen.unmount();
    }
  });

  it('Pro: says how many cloud checks are in use beside the Home', async () => {
    const view = await mount('pro', 'machine');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 8, capacity: 25 }));
      expect(view.has('cloud-check-pack')).toBe(false);
    } finally {
      await view.screen.unmount();
    }
  });

  it('Pro with every cloud check in use (web/desktop): the pack opens in the Home row and its press buys it, then places the check', async () => {
    Platform.OS = 'web';
    const view = await mount('proChecksFull', 'machine');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 25, capacity: 25 }));
      expect(view.text('cloud-check-pack')).toContain('+$5');
      expect(view.apply()?.props.title).toBe(t('alwaysOnLookAfter.addChecks', { count: 25, price: '$5' }));
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.events).toEqual([
        `addOn:${JSON.stringify({ addOn: 'serverMonitors', units: 1 })}`, 'placement:server']));
    } finally {
      await view.screen.unmount();
    }
  });

  it.each(['ios', 'android'] as const)('every cloud check in use on %s: the limit without a price and no press (App Store 3.1.1(a))', async (os) => {
    Platform.OS = os;
    const view = await mount('proChecksFull', 'machine');
    try {
      await view.choose('alwaysOn');
      const pack = view.text('cloud-check-pack');
      expect(pack).toContain('All 25 included checks are in use');
      expect(pack).not.toContain('$');
      expect(view.apply()).toBeUndefined();
      expect(view.events).toEqual([]);
    } finally {
      await view.screen.unmount();
    }
  });

  it.each(['ios', 'android'] as const)('Free on %s: no "Start Always-On ($19/mo)" press, a plain line instead', async (os) => {
    Platform.OS = os;
    const view = await mount('free', 'machine');
    try {
      await view.choose('alwaysOn');
      expect(view.apply()).toBeUndefined();
      expect(view.notice()).toBe(t('alwaysOnLookAfter.needsAlwaysOn', { home: HOME }));
    } finally {
      await view.screen.unmount();
    }
  });

  it.each([
    { status: 409, body: { ok: false, error: 'server_monitor_limit', included: 25, current: 25, pricePreview: null },
      line: () => t('alwaysOnLookAfter.monitorLimit', { home: HOME }) },
    { status: 409, body: { ok: false, error: 'observation_monitor_requires_machine' },
      line: () => t('alwaysOnLookAfter.monitorHomeUnsupported', { home: HOME }) },
  ])('says the Home\'s typed refusal $body.error in place and keeps the check where it was', async ({ status, body, line }) => {
    const view = await mount('pro', 'machine', () => ({ status, body }));
    try {
      await view.choose('alwaysOn');
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.notice()).toBe(line()));
      expect(view.placements).toHaveLength(1);
    } finally {
      await view.screen.unmount();
    }
  });

  it('reads edit and placement seeds once instead of twice when ServiceCheckDetail mounts with Always-On placement', async () => {
    const editSeedSpy = vi.spyOn(sync, 'getAutomationPluginEventEditSeed');
    const placementSeedSpy = vi.spyOn(sync, 'getHealthCheckMonitorPlacementEditSeed');
    const combinedSeedSpy = vi.spyOn(sync, 'getHealthCheckEditAndPlacementSeed');
    const view = await mount('pro', 'machine');
    try {
      expect(view.screen.findByTestId('services.check.settings.placement')).not.toBeNull();
      const totalSeedReads =
        editSeedSpy.mock.calls.length +
        placementSeedSpy.mock.calls.length +
        combinedSeedSpy.mock.calls.length;
      expect(totalSeedReads).toBe(1);
      expect(editSeedSpy).toHaveBeenCalledTimes(0);
      expect(placementSeedSpy).toHaveBeenCalledTimes(0);
      expect(combinedSeedSpy).toHaveBeenCalledTimes(1);
    } finally {
      editSeedSpy.mockRestore();
      placementSeedSpy.mockRestore();
      combinedSeedSpy.mockRestore();
      await view.screen.unmount();
    }
  });
});
