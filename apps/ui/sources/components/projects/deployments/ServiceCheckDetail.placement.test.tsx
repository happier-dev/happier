import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationDefinitionDetailSchema,
  AutomationDefinitionListItemSchema,
  HomeMonitorPlacementSetInputV1Schema,
  type AutomationDefinitionDetail,
  type HomeMonitorPlacementSetInputV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { AutomationPluginEventDefinitionTriggerInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, BILLING_PLAN_CHANGE_PATH_V1, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { AlwaysOnPlacement } from '@happier-dev/plugin-ui/components';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { createAutomationDefinitionFromDetail, createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createWorkflowAutomationHttpBoundary, createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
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
const { ServiceCheckList } = await import('./ServiceCheckList');
const { renderAccountScreen } = await import('@/dev/testkit/render/renderAccountScreen');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const { useManagedConfiguredCheckInventory } = await import('@/components/store/inventory/useManagedInventory');
const { renderHook } = await import('@/dev/testkit');
const { sync } = await import('@/sync/sync');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { Modal, ModalProvider } = await import('@/modal');
const { buildServiceCheckHref } = await import('./deploymentNavigation');
const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
const { readPluginEventAutomationPrivateDetail } = await import('@/sync/domains/automations/pluginEventAutomationEditSeed');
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

type HomeState = 'free' | 'plus' | 'plusChecksFull' | 'yearly' | 'pro' | 'proChecksFull' | 'proChecksFullEnrolled' | 'selfHosted';

function plan(state: HomeState): AccountPlanResponseV1 {
  const full = state === 'proChecksFull' || state === 'proChecksFullEnrolled';
  const active = state === 'pro' || full;
  const plus = state === 'plus' || state === 'plusChecksFull';
  const checksUsed = plus ? state === 'plus' ? 4 : 5 : full ? 25 : active ? 8 : 0;
  const plusLimits = { ...BASE_LIMITS, managedServers: 0, includedManagedServers: 0, includedServerMonitors: 5, serverMonitors: 5 };
  const enrolledMachines = state === 'proChecksFullEnrolled' ? [{ machineId: observer.id, canControlPower: false }] : [];
  return {
    plan: state === 'yearly' ? { id: 'alternate', name: 'Alternate', via: 'account', source: 'polar', subscriptionId: 'sub-alternate', interval: 'year',
      endsAt: null, renews: true, graceEndsAt: null, overdue: false } : active ? { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true,
      graceEndsAt: null, overdue: false } : plus ? { id: 'plus', name: 'Plus', via: 'account', source: 'polar', interval: 'month',
      endsAt: null, renews: true, graceEndsAt: null, overdue: false } : null,
    limits: plus ? plusLimits : active ? { ...ALWAYS_ON_LIMITS, managedServers: 3, serverMonitors: 25 } : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS, graceDays: 0, plans: state === 'selfHosted' ? [] : [{ ...PRO, id: 'alternate', name: 'Alternate',
        prices: [{ interval: 'month', amountMinor: 1400, currency: 'USD' },
          { interval: 'year', amountMinor: 11900, currency: 'USD' }] }, {
          id: 'plus', name: 'Plus', limits: plusLimits, prices: [{ interval: 'month', amountMinor: 900, currency: 'USD' }],
        }, PRO], teams: null, supporter: null, portalUrl: null,
      ...(state === 'selfHosted' ? {} : { billingReference: 'account' as const, alwaysOn: {
        homeKind: 'cloud' as const, homeName: HOME,
        alwaysOn: { status: active ? 'active' as const : 'available' as const, monthlyPriceCents: 1900, currency: 'USD', planId: PRO.id },
        managedServers: { active: enrolledMachines.length, included: active ? 3 : 0, addOnUnits: 0, unitPriceCents: 400, enrolledMachines },
        serverMonitors: { active: checksUsed, included: plus ? 5 : active ? 25 : 0, addOnPackSize: 25 as const, addOnUnits: 0, packPriceCents: 500 },
      } }),
    },
  };
}

const id = 'storefront-check';
const HOME_ID = `srv_${'d'.repeat(32)}`;
const triggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333341');
const homeTriggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333342');
const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('00000000-0000-4000-8000-000000000001');
const observer = createMachineFixture({ id: 'observer-place', active: true, activeAt: Date.now(), storageMode: 'plain' });
const check = {
  checkId: 'readiness', kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' as const },
  binding: { kind: 'healthCheck' as const }, config: { endpoint: ENDPOINT, expectStatus: 200 }, periodMs: 60_000,
  consecutiveFailuresBeforeAlerting: 1,
};
const otherCheck = { ...check, checkId: 'login', config: { endpoint: 'https://storefront.example/login', expectStatus: 200 } };
const service = { kind: 'machineService', machineId: observer.id, serviceId: 'systemd:storefront' } as const;
const staging = { kind: 'environment', environmentId: 'staging' } as const;
const slack = { channels: [{ channelId: 'happier.slack', destination: { channel: 'C-storefront' } }], phases: ['open' as const, 'recovered' as const] };
const alertsOff = { channels: [], phases: [] };
const HOME_DEFINITION = { kind: 'http' as const, target: { endpoint: ENDPOINT, expectStatus: 200 }, intervalSeconds: 60,
  timeoutMs: 30_000, consecutiveFailuresBeforeAlerting: 1 };
const MACHINE_TRIGGER = {
  kind: 'pluginEvent', eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceContractVersion: 1,
  sourceInstanceId: 'storefront-source', displayLabel: 'Storefront checks', filter: null, maximumObservationAgeMs: null,
  observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
    machineId: observer.id, pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, materializationId: 'machine-services-observer',
  } },
} as const;

type SavedSource = Pick<HealthCheckSourceConfigV1, 'subject' | 'checks'> & Partial<Pick<HealthCheckSourceConfigV1, 'alerts'>>;
/** An encrypted Account seals the Machine source; a check with a Workflow starts it, others only keep what they observe. */
type SavedAs = Readonly<{
  source?: SavedSource; sourceEnabled?: boolean; home?: typeof HOME_DEFINITION & Readonly<{ name?: string }>; homeSelectorId?: string;
  openMachine?: true; secret?: Uint8Array; startsWorkflow?: true; enabled?: boolean; homeEnabled?: boolean; lastResults?: ManagedConfiguredCheckRow['lastResults'];
}>;

const seal = (secret: Uint8Array, revision: number, sourceConfig: SavedSource & { v: number }) => sealAutomationTriggerDefinitionStoredEnvelopeV1({
  mode: 'e2ee', material: { type: 'legacy', secret }, randomBytes: length => new Uint8Array(length).fill(7),
  writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
  binding: { v: 1, automationId: id, triggerId, triggerRevision: revision, triggerKind: 'pluginEvent',
    eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceSelectorId },
  definition: { v: 1, sourceInstanceId: 'storefront-source', displayLabel: 'Storefront checks', filter: null,
    maximumObservationAgeMs: null, sourceConfig } });

function homeTrigger(checkTriggerId: string, revision: number, definition: object, selector: string, previousStatus?: string,
  movedFrom?: Extract<HomeMonitorPlacementSetInputV1, { placement: 'server' }>['movedFrom']) {
  return { id: checkTriggerId, kind: 'pluginEvent', revision, enabled: true, createdAt: 1, updatedAt: 1, sourceSelectorId: selector,
    sourceStatus: null, sourceCatalogStatus: null, eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceContractVersion: 1,
    observation: { kind: 'checkpointedPull', watcher: null },
    triggerDefinitionEnvelope: JSON.stringify({ v: 1, definition, consecutiveFailures: 0,
      ...(previousStatus && { previousStatus }), ...(movedFrom && { movedFrom }) }) };
}

function savedAutomation(savedAs: SavedAs): AutomationDefinitionDetail {
  const { source, secret } = savedAs;
  const sourceConfig = source && { v: 1, ...source };
  const machine = sourceConfig && createWorkflowAutomationTriggerDetailFixture(id, { triggerId,
    trigger: { ...MACHINE_TRIGGER, sourceConfig, enabled: savedAs.sourceEnabled ?? true } } as never, 1);
  return AutomationDefinitionDetailSchema.parse({
    id, name: 'Storefront', description: null, enabled: savedAs.enabled ?? true, existingSessionId: null,
    templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, scheduleOccurrences: [], scopeSessionId: null, workflowDefinitionId: null,
    ...(savedAs.startsWorkflow ? { targetType: 'newSession', assignments: [{ machineId: observer.id, enabled: true, priority: 100, updatedAt: null }],
      executionRecipe: { v: 1, templateVersion: 1, template: { t: 'plain', v: { v: 1, prompt: 'Investigate the failing check.' } },
        triggerEvidence: null, target: { kind: 'newSession', spawn: {
          executionTarget: { serverId: 'server-1', machineId: observer.id }, directory: { kind: 'path', path: '/workspace' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } } }
      : { targetType: null, assignments: [], observationOnly: { kind: 'observationOnly', templateVersion: 1 } }),
    triggers: [
      ...(machine ? [secret ? { ...machine, triggerDefinitionEnvelope: JSON.stringify(seal(secret, 1, sourceConfig)) } : machine] : []),
      ...(savedAs.home ? [{ ...homeTrigger(homeTriggerId, 1, savedAs.home, savedAs.homeSelectorId ?? sourceSelectorId),
        enabled: savedAs.homeEnabled ?? true }] : []),
    ],
  });
}

const oneCheck: SavedAs = { source: { subject: service, checks: [check] } };
const cameFromMachine: SavedAs = { ...oneCheck, sourceEnabled: false, home: HOME_DEFINITION };

/** One saved check on its Home: the Automation changes with each accepted write, as the Home stores it. */
async function mount(state: HomeState, savedAs: SavedAs = oneCheck, placementAnswer?: (input: HomeMonitorPlacementSetInputV1) =>
  Readonly<{ status?: number; body: unknown }> | undefined) {
  const automations = createWorkflowAutomationHttpBoundary();
  automations.rows.set(id, savedAutomation(savedAs));
  const placements: HomeMonitorPlacementSetInputV1[] = [];
  const events: string[] = [];
  const persist = async (_input: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
    if (request.init?.method === 'PUT') events.push('source');
    const response = await automations.handle(new URL(request.url), request.init);
    if (!response) throw new Error(`Automation boundary has no answer for ${request.init?.method} ${request.url}`);
    return { status: response.status, body: await response.json() as unknown };
  };
  const home = await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines: [observer],
    ...(savedAs.secret ? { e2eeSecret: savedAs.secret } : {}), httpAnswers: {
    [`POST ${ADD_ON_PATH}`]: { select: (input: unknown) => {
      events.push(`addOn:${JSON.stringify(input)}`);
      return { body: { ok: true, kind: 'updated', units: 1 } };
    } },
    ...Object.fromEntries([`GET /v3/automations/${id}`, `PUT /v3/automations/${id}`, `DELETE /v3/automations/${id}`, 'GET /v3/automations']
      .map(route => [route, { select: persist }])),
    'POST /v3/automations/query': { select: (input: unknown, request: Parameters<typeof persist>[1]) => (input as { savedHealthWatchers?: unknown }).savedHealthWatchers
      ? { body: { savedHealthWatchers: [], nextCursor: null } } : persist(input, request) },
    ...(savedAs.secret ? { '/v1/account/encryption/currentness': {
      body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: savedAs.secret, homeId: HOME_ID, accountId: 'account-a' }) } } : {}),
    '/v1/account/plan': { body: plan(state) },
    'POST /v1/billing/checkout': { select: input => (state === 'yearly' || state === 'plusChecksFull')
      ? { status: 409, body: { error: 'polar_subscription_active' } } : ({
      body: { url: (input as { product: string }).product === 'plan:always-on:month' ? CHECKOUT_URL : 'https://checkout.example/alternate' },
    }) },
    [ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH]: { select: (_input, request) => ({
      body: { estimate: new URL(request.url).searchParams.get('product') === 'plan:always-on:month'
        ? { amountMinor: 0, creditMinor: 1060, currency: 'usd' } : null },
    }) },
    [`POST ${BILLING_PLAN_CHANGE_PATH_V1}`]: { select: input => {
      events.push(`plan:${JSON.stringify(input)}`);
      return { body: { status: 'changed' } };
    } },
    [`POST ${PLACEMENT_PATH}`]: { select: (input: unknown) => {
      const request = HomeMonitorPlacementSetInputV1Schema.parse(input);
      placements.push(request);
      events.push(`placement:${request.placement}`);
      const answer = placementAnswer?.(request);
      if (answer) return answer;
      const row = automations.rows.get(id)!;
      const current = row.triggers.find(trigger => trigger.id === request.triggerId);
      const revision = current ? current.revision + 1 : 0;
      const templateVersion = row.templateVersion + 1;
      if (request.placement === 'disabled' && !current) throw new Error('Expected the saved Home trigger');
      const selector = current?.kind === 'pluginEvent' ? current.sourceSelectorId : undefined;
      const changed = request.placement === 'server' ? homeTrigger(request.triggerId, revision, request.definition,
        request.sourceSelectorId ?? selector ?? '00000000-0000-4000-8000-000000000009', request.previousStatus,
        (current?.kind === 'pluginEvent' ? JSON.parse(current.triggerDefinitionEnvelope).movedFrom : undefined) ?? request.movedFrom)
        : { ...current, revision, enabled: false };
      automations.rows.set(id, AutomationDefinitionDetailSchema.parse({ ...row, templateVersion,
        ...(row.observationOnly ? { observationOnly: { ...row.observationOnly, templateVersion } } : {}),
        triggers: [...row.triggers.filter(trigger => trigger.id !== request.triggerId), changed] }));
      return { body: { ok: true, placement: request.placement, revision } };
    } },
  } });
  const scope = captureActiveServerAccountScopeLifetime()!.scope;
  const saved = () => automations.rows.get(id)!;
  const opened = savedAs.home && !savedAs.openMachine ? homeTriggerId : triggerId;
  const row = (selected = opened): ManagedConfiguredCheckRow => {
    const { executionRecipe: _recipe, scheduleOccurrences: _occurrences, triggers, ...summary } = saved();
    const native = createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({ ...summary,
      triggers: triggers.map(({ triggerDefinitionEnvelope: _envelope, ...trigger }) => trigger) }));
    const currentHome = triggers.find(candidate => candidate.id === homeTriggerId);
    const home = selected === homeTriggerId && savedAs.home && currentHome && { placement: 'home' as const, automationId: id, triggerId: homeTriggerId,
      expectedRevision: currentHome.revision, enabled: currentHome.enabled, definition: savedAs.home, state: {} };
    return { kind: 'configuredCheck', key: id, scope, automationId: id, triggerId: selected, native,
      definitionFacts: { kind: 'available', observerMachineId: home ? null : observer.id, ...(home ? { home: home as never } : {}),
        checks: [{ checkId: home ? homeTriggerId : check.checkId,
          customName: (home ? savedAs.home?.name : savedAs.source?.checks.find(savedCheck => savedCheck.checkId === check.checkId)?.name) ?? null,
          name: 'HTTP', targetLabel: ENDPOINT, titleTarget: null, periodMs: 60_000, domainId: null, keyFlow: null }] },
      lastResults: savedAs.lastResults ?? { kind: 'available', checks: [] } };
  };
  const page = () => <ModalProvider><ServiceCheckDetail row={row()} checkId={opened === homeTriggerId ? homeTriggerId : check.checkId} nowMs={NOW}
    renderHeader={actions => actions} /></ModalProvider>;
  const screen = await renderScreen(page());
  const choice = () => screen.root.findAll(node => node.props.testIDPrefix === 'services.check.settings.placement'
    && typeof node.props.onChange === 'function')[0];
  const choose = async (next: AlwaysOnPlacement) => {
    const node = choice();
    if (!node) throw new Error('missing Check from placement choice');
    await act(async () => node.props.onChange(next));
  };
  const apply = () => screen.root.findAll(node => node.props.testID === 'services.check.settings.placement.apply'
    && typeof node.props.onPress === 'function')[0];
  const save = async () => { await act(async () => apply()!.props.onPress()); };
  const rerender = async () => { await act(async () => screen.update(page())); };
  const notice = () => screen.root.findAll(node => node.props.testID === 'services.check.settings.placement.notice'
    && typeof node.props.title === 'string')[0]?.props.title as string | undefined;
  const has = (testID: string) => screen.root.findAll(node => node.props.testID === testID).length > 0;
  // The outermost node with that testID (a component and the host it renders both carry it).
  const text = (testID: string) => (screen.root.findAll(node => node.props.testID === testID)[0]
    ?.findAll(child => typeof child.children?.[0] === 'string').map(child => String(child.children[0])) ?? [])
    .join(' ');
  /** What the computer's source says now, read with the Account's own material, and the checks the Home runs. */
  const source = () => {
    const trigger = saved().triggers.find(candidate => candidate.id === triggerId);
    if (trigger?.kind !== 'pluginEvent') return null;
    const access = savedAs.secret ? { mode: 'e2ee' as const, material: { type: 'legacy' as const, secret: savedAs.secret } } : { mode: 'plain' as const };
    const privateDetail = readPluginEventAutomationPrivateDetail(createAutomationDefinitionFromDetail(saved()), triggerId, access);
    return { enabled: trigger.enabled, ...(privateDetail!.storedDefinition.sourceConfig as SavedSource) };
  };
  const homeChecks = () => saved().triggers.flatMap(trigger => trigger.kind === 'pluginEvent'
    && trigger.eventRef.localId === HOME_MONITOR_EVENT_REFS_V1.monitor.localId
    ? [{ triggerId: trigger.id, ...JSON.parse(trigger.triggerDefinitionEnvelope) as { definition: object; previousStatus?: string } }] : []);
  await vi.waitFor(() => expect(choice()).toBeDefined());
  return { screen, row, rerender, choice, choose, apply, save, notice, placements, events, has, text, scope, home, automations, source, homeChecks };
}

const h = 'projects.deployments.monitoring.homeCheck' as const;

describe('Check from: where a saved check runs (Always-On monitor placement)', () => {
  it('refuses to add a second check from another Machine and opens the saved source', async () => {
    const view = await mount('yearly', { source: { subject: service, checks: [{ ...check,
      config: { endpoint: 'http://127.0.0.1:8080/health', expectStatus: 200 } }] } });
    const { AddCheckSetup } = await import('./AddCheckSetup');
    const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const close = vi.fn();
    const screen = await renderScreen(<AddCheckSetup lifetime={lifetime} onClose={close} testID="add-check" seed={{
      eventRef: MACHINE_TRIGGER.eventRef, sourceInstanceId: MACHINE_TRIGGER.sourceInstanceId,
      monitoringMachineId: observer.id, setupInput: { v: 1, subject: service }, newSourceSetup: true,
    }} />);
    try {
      const setup = await vi.waitFor(() => screen.findByType(PluginEventAutomationEditor).props.newSourceSetup!);
      const source = view.automations.rows.get(id)!;
      const trigger = AutomationPluginEventDefinitionTriggerInputSchema.parse({
        ...MACHINE_TRIGGER, enabled: true, sourceConfig: { v: 1, subject: service, checks: [...view.source()!.checks, otherCheck] },
        observationTransport: { kind: 'checkpointedPull',
          watcherMaterializationRef: { ...MACHINE_TRIGGER.observationTransport.watcherMaterializationRef, machineId: 'other-observer' } },
      });
      const observed: { refusal?: Awaited<ReturnType<typeof setup.onSettled>> } = {};
      await act(async () => { observed.refusal = await setup.onSettled({ kind: 'configured', trigger,
        observationOnly: { kind: 'observationOnly' } }); });
      const { refusal } = observed;
      if (!refusal) throw new Error('Add check accepted a different Machine for the saved source');
      expect(view.automations.rows.get(id)).toEqual(source);
      expect(refusal?.failure).toMatchObject({ errorCode: 'invalid_input', details: { issues: [{
        path: '/trigger/observationTransport', message: expect.stringContaining('Edit the saved source to change its Machine'),
      }] } });
      await act(async () => refusal?.remedy?.onPress());
      expect(close).toHaveBeenCalledOnce();
      expect(routerMock.spies.push).toHaveBeenCalledWith(buildServiceCheckHref({ serverId: view.scope.serverId, automationId: id, triggerId }));
    } finally {
      await screen.unmount();
      await view.screen.unmount();
    }
  });
  it('moves a computer\'s only check to the Home, switches its source off, and opens the check there', async () => {
    const view = await mount('pro');
    try {
      expect(view.choice()?.props.value).toBe('machine');
      expect(view.apply()).toBeUndefined();
      await view.choose('alwaysOn');
      expect(view.apply()?.props.title).toBe(t('common.save'));
      await view.save();
      await vi.waitFor(() => expect(view.source()?.enabled, view.notice()).toBe(false));
      expect(view.placements).toEqual([{ placement: 'server', automationId: id, triggerId: expect.any(String), expectedRevision: null,
        definition: HOME_DEFINITION, sourceSelectorId, subject: service, movedFrom: { sourceSelectorId, checkId: check.checkId } }]);
      expect(view.events).toEqual(['placement:server', 'source']);
      const [moved] = view.homeChecks();
      await vi.waitFor(() => expect(routerMock.module.router.replace).toHaveBeenLastCalledWith(
        buildServiceCheckHref({ serverId: view.scope.serverId, automationId: id, triggerId: moved!.triggerId, checkId: moved!.triggerId })));
    } finally {
      await view.screen.unmount();
    }
  });

  it('moves a check back to the computer it came from, with what was changed on the Home meanwhile', async () => {
    const view = await mount('pro', { ...cameFromMachine, home: { ...HOME_DEFINITION, intervalSeconds: 300 } });
    try {
      expect(view.choice()?.props.value).toBe('alwaysOn');
      await view.choose('machine');
      await view.save();
      await vi.waitFor(() => expect(view.homeChecks(), view.notice()).toEqual([]));
      expect(view.source()).toMatchObject({ enabled: true, checks: [{ ...check, checkId: homeTriggerId, periodMs: 300_000 }] });
      expect(routerMock.module.router.replace).toHaveBeenLastCalledWith(
        buildServiceCheckHref({ serverId: view.scope.serverId, automationId: id, triggerId, checkId: homeTriggerId }));
    } finally {
      await view.screen.unmount();
    }
  });

  it.each([['plain', undefined], ['encrypted', new Uint8Array(32).fill(23)]] as const)(
    'keeps whom a staging Environment tells when its check moves (%s Account)', async (_mode, secret) => {
      const view = await mount('pro', { source: { subject: staging, checks: [check], alerts: slack }, secret });
      try {
        await view.choose('alwaysOn');
        await view.save();
        await vi.waitFor(() => expect(view.source()?.checks, view.notice()).toEqual([]));
        expect(view.source()).toMatchObject({ enabled: true, alerts: slack });
        expect(view.homeChecks()).toHaveLength(1);
        // On the Home it still belongs to its Environment.
        expect(view.placements).toEqual([expect.objectContaining({ subject: staging })]);
      } finally {
        await view.screen.unmount();
      }
    });

  it('keeps a production Environment\'s alerts off when its check moves', async () => {
    const view = await mount('pro', { source: { subject: staging, checks: [check], alerts: alertsOff } });
    try {
      await view.choose('alwaysOn');
      await view.save();
      await vi.waitFor(() => expect(view.source()?.checks, view.notice()).toEqual([]));
      expect(view.source()?.alerts).toEqual(alertsOff);
    } finally {
      await view.screen.unmount();
    }
  });

  it('moves the one check the page shows and leaves the computer\'s other check running', async () => {
    const view = await mount('pro', { source: { subject: service, checks: [check, otherCheck] } });
    try {
      await view.choose('alwaysOn');
      await view.save();
      await vi.waitFor(() => expect(view.source(), view.notice()).toMatchObject({ enabled: true, checks: [otherCheck] }));
      expect(view.homeChecks()).toEqual([expect.objectContaining({ definition: HOME_DEFINITION })]);
      expect(view.placements[0]).not.toHaveProperty('sourceSelectorId');
    } finally {
      await view.screen.unmount();
    }
  });

  describe.each(['plain', 'encrypted'] as const)('check move in %s mode', (mode) => {
    const secret = mode === 'encrypted' ? new Uint8Array(32).fill(23) : undefined;
    const access = secret ? { mode: 'e2ee' as const, material: { type: 'legacy' as const, secret } } : { mode: 'plain' as const };

    it.each(['toHome', 'toMachine', 'pausedTwin'] as const)('keeps both definitions through %s', async (direction) => {
      const { moveHealthCheckToHome, moveHealthCheckToMachine } = await import('@/sync/ops/plans/moveHealthCheck');
      const { readHealthCheckMonitorPlacementEditSeed } = await import('@/sync/domains/automations/pluginEventAutomationEditSeed');
      const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
      const original = { ...check, checkId: 'http' };
      const replacement = { ...original, config: { endpoint: 'https://storefront.example/new', expectStatus: 200 } };
      const view = await mount('pro', { source: { subject: service, checks: [original, otherCheck] }, secret });
      await view.screen.unmount();
      const lifetime = captureActiveServerAccountScopeLifetime()!;
      const seedOf = (trigger: string) => readHealthCheckMonitorPlacementEditSeed(
        createAutomationDefinitionFromDetail(view.automations.rows.get(id)!), trigger, access);
      const machineSeed = () => {
        const seed = seedOf(triggerId);
        if (seed?.placement !== 'machine') throw new Error('Expected the Machine source');
        return seed;
      };
      const toHome = (checkId: string) => moveHealthCheckToHome({
        lifetime, offer: { kind: 'selfHosted', homeName: HOME }, seed: machineSeed(), checkId,
      });
      const toMachine = (trigger: string) => {
        const seed = seedOf(trigger);
        if (seed?.placement !== 'home') throw new Error('Expected the Home check');
        return moveHealthCheckToMachine({ lifetime, seed });
      };
      const editMachine = async (patch: Parameters<typeof updateWorkflowTrigger>[0]['patch']) => {
        const [set] = await listWorkflowTriggerSets({ automationId: id }, { accountLifetime: lifetime });
        await updateWorkflowTrigger({ automationId: id, triggerId, expectedRevision: set!.revision, patch }, { accountLifetime: lifetime });
      };
      const endpoints = () => [
        ...view.source()!.checks.map(row => (row.config as { endpoint: string }).endpoint),
        ...view.homeChecks().map(row => (row.definition as { target: { endpoint: string } }).target.endpoint),
      ].sort();

      const first = await toHome(original.checkId);
      if (first.kind !== 'moved') throw new Error(`First move returned ${first.kind}`);
      if (direction === 'pausedTwin') {
        const second = await toHome(otherCheck.checkId);
        if (second.kind !== 'moved') throw new Error(`Second move returned ${second.kind}`);
        // The last move owns the waiting shell. Before the fix, the unrelated first check takes it.
        const early = await toMachine(first.triggerId);
        const leftAtHome = early.kind === 'needsMachine' ? first.triggerId : second.triggerId;
        if (early.kind === 'needsMachine') expect((await toMachine(second.triggerId)).kind).toBe('moved');
        await editMachine({ enabled: false });
        const returned = await toMachine(leftAtHome);
        expect(endpoints()).toEqual([ENDPOINT, otherCheck.config.endpoint].sort());
        expect(returned.kind).toBe('needsMachine');
        expect(view.source()?.enabled).toBe(false);
        return;
      }

      const { source } = machineSeed();
      await editMachine({ trigger: { ...source.trigger, sourceConfig: { ...source.config, checks: [...source.config.checks, replacement] } } });
      if (direction === 'toMachine') {
        let writes = 0;
        view.automations.respondWith(method => method === 'PUT' && writes++ === 1
          ? Response.json({ error: 'storage_unavailable' }, { status: 503 }) : undefined);
        expect((await toMachine(first.triggerId)).kind).toBe('runsInBoth');
        expect(view.source()?.checks.map(row => row.checkId)).toContain(first.triggerId);
        expect(view.homeChecks()).toHaveLength(1);
      }
      const result = await (direction === 'toHome' ? toHome(replacement.checkId) : toMachine(first.triggerId));
      expect(result.kind).toBe('moved');
      expect(endpoints()).toEqual([ENDPOINT, otherCheck.config.endpoint, replacement.config.endpoint].sort());
      if (direction === 'toMachine') expect(view.source()?.checks.map(row => row.checkId)).toContain(first.triggerId);
      expect(view.events.filter(event => event.startsWith('addOn:'))).toEqual([]);
    });
  });

  it('moves two equal checks independently across fresh pages and interrupted cleanup in both directions', async () => {
    const equal = { ...check, checkId: otherCheck.checkId };
    const view = await mount('pro', { source: { subject: service, checks: [check, equal] } });
    await view.screen.unmount();

    const move = async (trigger: string, selected: string, to: AlwaysOnPlacement, after: () => void, interrupted = false) => {
      routerMock.module.router.setParams({ automation: id, trigger, check: selected });
      const page = await renderAccountScreen(<ServiceCheckPage />);
      try {
        const choice = await vi.waitFor(() => {
          const node = page.root.findAll(candidate => candidate.props.testIDPrefix === 'services.check.settings.placement'
            && typeof candidate.props.onChange === 'function')[0];
          expect(node).toBeDefined();
          return node!;
        });
        await act(async () => choice.props.onChange(to));
        await page.pressByTestIdAsync('services.check.settings.placement.apply');
        if (interrupted) {
          await vi.waitFor(() => expect(page.findHostByTestId('services.check.settings.placement.notice')).toBeTruthy());
        }
        await vi.waitFor(after);
      } finally {
        await page.unmount();
      }
    };
    const failNextWrite = (skip = 0) => {
      let writes = 0;
      view.automations.respondWith(method => {
        if (method !== 'PUT' || writes++ !== skip) return undefined;
        return Response.json({ error: 'storage_unavailable' }, { status: 503 });
      });
    };

    await move(triggerId, check.checkId, 'alwaysOn', () => expect(view.source()?.checks).toEqual([equal]));
    const first = view.homeChecks()[0]!.triggerId;
    failNextWrite();
    await move(triggerId, equal.checkId, 'alwaysOn', () => expect(view.homeChecks()).toHaveLength(2), true);
    expect(view.source()?.enabled).toBe(true);
    const second = view.homeChecks()[1]!.triggerId;
    await move(triggerId, equal.checkId, 'alwaysOn', () => expect(view.source()?.enabled).toBe(false));
    expect(view.placements).toHaveLength(2);

    await move(second, second, 'machine', () => expect(view.homeChecks().map(row => row.triggerId)).toEqual([first]));
    expect(view.source()?.checks).toEqual([equal]);
    failNextWrite(1);
    await move(first, first, 'machine', () => expect(view.source()?.checks).toEqual([equal, check]), true);
    expect(view.homeChecks()).toHaveLength(1);
    await move(first, first, 'machine', () => expect(view.homeChecks()).toEqual([]));
    expect(view.source()?.checks).toEqual([equal, check]);
    expect(view.events.filter(event => event.startsWith('addOn:'))).toEqual([]);
  });

  it('leaves a running check on the Home when an equal one there is paused', async () => {
    const view = await mount('pro', { ...oneCheck, home: HOME_DEFINITION, homeEnabled: false, openMachine: true });
    try {
      await view.choose('alwaysOn');
      await view.save();
      await vi.waitFor(() => expect(view.source()?.enabled, view.notice()).toBe(false));
      expect(view.homeChecks()).toHaveLength(2);
      expect(view.automations.rows.get(id)!.triggers.filter(trigger => trigger.enabled)).toEqual([
        expect.objectContaining({ eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor })]);
    } finally {
      await view.screen.unmount();
    }
  });

  it('says when a move stopped half way, and Save again finishes it without a second check on the Home', async () => {
    const view = await mount('pro', { source: { subject: service, checks: [check, otherCheck] } });
    try {
      let refused = false;
      view.automations.respondWith(method => {
        if (method !== 'PUT' || refused) return undefined;
        refused = true;
        return Response.json({ error: 'storage_unavailable' }, { status: 503 });
      });
      await view.choose('alwaysOn');
      await view.save();
      await vi.waitFor(() => expect(view.notice()).toContain(t('alwaysOnLookAfter.monitorRunsInBoth')));
      expect(view.homeChecks()).toHaveLength(1);
      expect(view.source()?.checks).toHaveLength(2);
      await view.rerender();
      await vi.waitFor(() => expect(view.apply()?.props.loading).toBe(false));
      await view.save();
      await vi.waitFor(() => expect(view.source()?.checks).toEqual([otherCheck]));
      expect(view.homeChecks()).toHaveLength(1);
      expect(view.placements).toHaveLength(1);
    } finally {
      await view.screen.unmount();
    }
  });

  it.each([
    { name: 'the computer already treated as one', failureStreak: 3, status: 'down' as const, previousStatus: 'down' },
    { name: 'below the count that starts something', failureStreak: 2, status: 'down' as const, previousStatus: undefined },
    { name: 'the computer could not judge', failureStreak: 3, status: 'unknown' as const, previousStatus: undefined },
  ])('tells the Home about a failure $name: $previousStatus', async ({ failureStreak, status, previousStatus }) => {
    const slow = { ...check, consecutiveFailuresBeforeAlerting: 3 };
    const view = await mount('pro', { source: { subject: service, checks: [slow] }, lastResults: { kind: 'available',
      checks: [{ checkId: check.checkId, failureStreak, result: { status, observedAt: NOW } }] } as never });
    try {
      await view.choose('alwaysOn');
      await view.save();
      await vi.waitFor(() => expect(view.placements, view.notice()).toHaveLength(1));
      expect((view.placements[0] as { previousStatus?: string }).previousStatus).toBe(previousStatus);
    } finally {
      await view.screen.unmount();
    }
  });

  it('says before moving an encrypted Account\'s check that the Home will read its address, and its name when it has one', async () => {
    const secret = new Uint8Array(32).fill(23);
    const hint = async (checks: SavedSource['checks']) => {
      const view = await mount('pro', { source: { subject: service, checks }, secret });
      try {
        expect(view.has('services.check.settings.placement.moveHint')).toBe(false);
        await view.choose('alwaysOn');
        const words = view.text('services.check.settings.placement.moveHint');
        await view.save();
        await vi.waitFor(() => expect(view.homeChecks(), view.notice()).toHaveLength(1));
        return { words, definition: view.homeChecks()[0]!.definition };
      } finally {
        await view.screen.unmount();
      }
    };
    const unnamed = await hint([check]);
    expect(unnamed.words).toContain(t(`${h}.addressHintEncrypted`));
    expect(unnamed.definition).not.toHaveProperty('name');
    const named = await hint([{ ...check, name: 'Checkout' }]);
    expect(named.words).toContain(t(`${h}.addressAndNameHintEncrypted`));
    expect(named.definition).toMatchObject({ name: 'Checkout' });
  });

  it.each([['starts nothing', undefined], ['starts a Workflow', true]] as const)('says before the move what a failure of a check does that %s', async (_name, startsWorkflow) => {
    const view = await mount('pro', { ...oneCheck, startsWorkflow });
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.moveHint')).toBe([t(`${h}.addressHint`),
        ...(startsWorkflow ? [] : [t(`${h}.nothingStarts`)])].join(' '));
    } finally {
      await view.screen.unmount();
    }
  });

  it('lists a moved check once, never its computer\'s switched-off source, and opens it on a fresh page', async () => {
    const view = await mount('pro', cameFromMachine);
    const query = { scope: view.scope, machine: null, projectKey: null, presented: true, kinds: ['configuredCheck'] as const };
    const inventory = await renderHook(() => useManagedConfiguredCheckInventory(query), {
      wrapper: ({ children }) => <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary>,
    });
    try {
      await act(async () => { await sync.refreshAutomations(); });
      await vi.waitFor(() => expect(inventory.getCurrent().operationalFamilies.configuredCheck.rows.map(row => row.triggerId)).toEqual([homeTriggerId]));
      const [set] = await listWorkflowTriggerSets({ automationId: id });
      expect(set?.triggers.map(trigger => trigger.id)).toEqual([homeTriggerId]);
      routerMock.module.router.setParams({ automation: id, trigger: homeTriggerId, check: homeTriggerId });
      const page = await renderAccountScreen(<ServiceCheckPage />);
      try {
        await vi.waitFor(() => expect(page.findHostByTestId('services.check.settings.placement')).toBeTruthy());
        expect(page.findHostByTestId('services.check.page.missing')).toBeNull();
      } finally {
        await page.unmount();
      }
    } finally {
      await inventory.unmount();
      await view.screen.unmount();
    }
  });

  it('keeps the moved check in the same workspace window and reopens its saved address', async () => {
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { resolveCompactAppDestinations, resolveDestinationRefFromHref } =
      await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
    const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
    const { parseWorkspaceLayout, serializeWorkspaceLayout } = await import('@/components/appShell/workspace/workspacePersistence');
    const { SERVICE_CHECK_ROUTE } = await import('./deploymentNavigation');
    const setup = await mount('pro');
    await setup.screen.unmount();

    const tabId = 'check-window';
    const catalog = resolveCompactAppDestinations({
      pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
    });
    const from = buildServiceCheckHref({ automationId: id, triggerId, checkId: check.checkId });
    const ref = resolveDestinationRefFromHref(catalog, from);
    if (!ref) throw new Error('Expected the saved check to be a workspace destination');
    let workspace = createWorkspaceState({ id: tabId, target: ref, pinned: false, preview: false });
    const adapter = createWorkspaceNavigationAdapter({
      getState: () => workspace,
      getCatalog: () => catalog,
      getScope: () => setup.scope,
      dispatch: action => { workspace = reduceWorkspaceState(workspace, action); },
      transport: { commit: () => {} },
      createId: () => 'new-window',
      onChange: () => {},
    });
    const host = (target: typeof ref) => (
      <DestinationInstanceHost tabId={tabId} ref={target} pathname={SERVICE_CHECK_ROUTE} focused visible
        navigation={{ push: () => {}, back: () => {}, replace: href => {
          if (typeof href !== 'string') throw new Error('Expected a check href');
          adapter.openHref(href, { tabId, replace: true });
        } }}>
        <ServiceCheckPage />
      </DestinationInstanceHost>
    );
    const window = await renderAccountScreen(host(ref));
    try {
      const choice = () => window.root.findAll(node => node.props.testIDPrefix === 'services.check.settings.placement'
        && typeof node.props.onChange === 'function')[0];
      await vi.waitFor(() => expect(choice()).toBeDefined());
      await act(async () => choice()!.props.onChange('alwaysOn'));
      await window.pressByTestIdAsync('services.check.settings.placement.apply');
      await vi.waitFor(() => expect(workspace.tabs[tabId]?.target.params.trigger).toBe(setup.homeChecks()[0]?.triggerId));
      expect(Object.keys(workspace.tabs)).toEqual([tabId]);
    } finally { await window.unmount(); }

    const restored = parseWorkspaceLayout(serializeWorkspaceLayout(workspace))?.tabs[tabId]?.target;
    expect(restored?.params).toMatchObject({ automation: id, trigger: setup.homeChecks()[0]!.triggerId, check: setup.homeChecks()[0]!.triggerId });
    const reopened = await renderAccountScreen(host(restored!));
    try {
      await vi.waitFor(() => expect(reopened.findHostByTestId('services.check.settings.placement')).toBeTruthy());
      expect(reopened.findHostByTestId('services.check.page.missing')).toBeNull();
    } finally { await reopened.unmount(); }
  });

  it('pauses a linked Home check while a different Home is focused', async () => {
    const view = await mount('pro', cameFromMachine);
    let page: Awaited<ReturnType<typeof renderAccountScreen>> | undefined;
    try {
      const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
      const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
      const other = await account.addHome({ name: 'Focused Home', serverUrl: 'https://other-checks.test',
        serverIdentityId: 'srv_other_checks', accountId: 'focused-account', currentAccount: true });
      await setActiveServer({ serverId: other, scope: 'device' });
      await switchConnectionToActiveServer();
      expect(captureActiveServerAccountScopeLifetime()?.scope.serverId).toBe('srv_other_checks');
      routerMock.module.router.setParams({ serverId: HOME_ID, automation: id, trigger: homeTriggerId, check: homeTriggerId });
      page = await renderAccountScreen(<ServiceCheckPage />);
      await vi.waitFor(() => expect(page?.findHostByTestId('services.check.settings.paused.switch')).toBeTruthy());
      await page.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(page?.findByTestId('services.check.menu.pause')).toBeTruthy());
      await page.pressByTestIdAsync('services.check.menu.pause');
      await vi.waitFor(() => {
        expect(view.automations.rows.get(id)?.triggers.find(trigger => trigger.id === homeTriggerId)?.enabled).toBe(false);
        const writes = account.home.requests.filter(request => request.path === PLACEMENT_PATH);
        expect(writes.map(request => request.serverId)).toEqual([view.home.serverId]);
      });
    } finally {
      await page?.unmount();
      await view.screen.unmount();
    }
  });

  it('confirms deletion of a named Machine check with its displayed name', async () => {
    const name = 'Production readiness';
    const view = await mount('pro', { source: { subject: staging, checks: [{ ...check, name }] } });
    const confirm = vi.mocked(Modal.confirm).mockResolvedValue(false);
    try {
      await view.screen.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(view.screen.findByTestId('services.check.menu.delete')).not.toBeNull());
      await view.screen.pressByTestIdAsync('services.check.menu.delete');
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledExactlyOnceWith(t('projects.deployments.services.deleteCheck'),
        `${name}\n${ENDPOINT}`, { confirmText: t('common.delete'), destructive: true }));
    } finally {
      confirm.mockReset();
      await view.screen.unmount();
    }
  });

  it('deletes a moved check together with the source that waited for it', async () => {
    const view = await mount('pro', cameFromMachine);
    const confirm = vi.mocked(Modal.confirm).mockResolvedValue(false);
    try {
      const deleteCheck = async () => {
        await view.screen.pressByTestIdAsync('services.check.menu');
        await vi.waitFor(() => expect(view.screen.findByTestId('services.check.menu.delete')).not.toBeNull());
        await view.screen.pressByTestIdAsync('services.check.menu.delete');
      };
      await deleteCheck();
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledExactlyOnceWith(t('projects.deployments.services.deleteCheck'),
        `HTTP\n${ENDPOINT}`, { confirmText: t('common.delete'), destructive: true }));
      expect(view.automations.rows.has(id)).toBe(true);
      confirm.mockResolvedValue(true);
      await deleteCheck();
      await vi.waitFor(() => expect(view.automations.rows.has(id)).toBe(false));
      expect(view.screen.findByTestId('actions.confirmation-review.decision-approve')).toBeNull();
    } finally {
      confirm.mockReset();
      await view.screen.unmount();
    }
  });

  /** The check as a trigger of a saved Workflow: what the Add check sheet saves when a failure starts an Agent. */
  const inSavedWorkflow = (row: ManagedConfiguredCheckRow): ManagedConfiguredCheckRow =>
    ({ ...row, native: { ...row.native, observationOnly: undefined, workflowDefinitionId: 'workflow-investigate' } as never });

  it('resumes the selected computer source when the Automation is off and leaves other triggers paused', async () => {
    const view = await mount('pro', { ...oneCheck, enabled: false });
    const siblingId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333343');
    const saved = view.automations.rows.get(id)!;
    const sibling = createWorkflowAutomationTriggerDetailFixture(id, {
      triggerId: siblingId, trigger: { ...MACHINE_TRIGGER, sourceInstanceId: 'staging-source',
        sourceConfig: { v: 1, subject: staging, checks: [otherCheck] }, enabled: true },
    }, 1);
    view.automations.rows.set(id, AutomationDefinitionDetailSchema.parse({ ...saved, triggers: [...saved.triggers, sibling] }));
    try {
      await view.screen.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(view.screen.findByTestId('services.check.menu.pause')).not.toBeNull());
      await view.screen.pressByTestIdAsync('services.check.menu.pause');
      await vi.waitFor(() => expect(view.automations.rows.get(id)?.enabled).toBe(true));
      expect(view.automations.rows.get(id)?.triggers.map(trigger => [trigger.id, trigger.enabled])).toEqual([
        [triggerId, true], [siblingId, false],
      ]);
    } finally { await view.screen.unmount(); }
  });

  it('pauses and resumes only the selected Home check and confirms that deleting it keeps the Workflow', async () => {
    const view = await mount('pro', { source: { subject: staging, checks: [otherCheck] }, home: HOME_DEFINITION });
    const confirm = vi.mocked(Modal.confirm).mockResolvedValue(false);
    const pane = await renderScreen(<ModalProvider><ServiceCheckDetail row={inSavedWorkflow(view.row())} checkId={homeTriggerId}
      nowMs={NOW} metaInHeader /></ModalProvider>);
    try {
      await vi.waitFor(() => expect(pane.findByTestId('services.check.menu')).not.toBeNull());
      await pane.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(pane.findByTestId('services.check.menu.delete')).not.toBeNull());
      await pane.pressByTestIdAsync('services.check.menu.delete');
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(confirm.mock.calls[0]![1]).toContain(t(`${h}.deleteKeepsWorkflow`));
      expect(view.homeChecks()).toHaveLength(1);
      await pane.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(pane.findByTestId('services.check.menu.pause')).not.toBeNull());
      const expectSelectedEnabled = async (enabled: boolean) => vi.waitFor(() => {
        expect(view.automations.rows.get(id)?.enabled).toBe(true);
        expect(view.source()?.enabled).toBe(true);
        expect(view.automations.rows.get(id)?.triggers.find(trigger => trigger.id === homeTriggerId)?.enabled).toBe(enabled);
      });
      await pane.pressByTestIdAsync('services.check.menu.pause');
      await expectSelectedEnabled(false);
      await pane.update(<ModalProvider><ServiceCheckDetail row={inSavedWorkflow(view.row())} checkId={homeTriggerId}
        nowMs={NOW} metaInHeader /></ModalProvider>);
      await pane.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(pane.findByTestId('services.check.menu.pause')).not.toBeNull());
      await pane.pressByTestIdAsync('services.check.menu.pause');
      await expectSelectedEnabled(true);
      const machineRow = view.row(triggerId);
      await pane.update(<ModalProvider><ServiceCheckDetail row={inSavedWorkflow(machineRow)} checkId={otherCheck.checkId}
        nowMs={NOW} metaInHeader /></ModalProvider>);
      await vi.waitFor(() => expect(pane.findByTestId('services.check.menu')).not.toBeNull());
      await pane.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(pane.findByTestId('services.check.menu.pause')).not.toBeNull());
      await pane.pressByTestIdAsync('services.check.menu.pause');
      await vi.waitFor(() => {
        expect(view.automations.rows.get(id)?.enabled).toBe(true);
        expect(view.source()?.enabled).toBe(false);
        expect(view.automations.rows.get(id)?.triggers.find(trigger => trigger.id === homeTriggerId)?.enabled).toBe(true);
      });
      const expectHomeOnly = async () => vi.waitFor(() => {
        expect(view.automations.rows.get(id)?.enabled).toBe(true);
        expect(Object.fromEntries(view.automations.rows.get(id)!.triggers.map(trigger => [trigger.id, trigger.enabled])))
          .toEqual({ [homeTriggerId]: true, [triggerId]: false });
      });
      const turnOffWithComputerOn = (homeEnabled: boolean) => {
        const saved = view.automations.rows.get(id)!;
        view.automations.rows.set(id, { ...saved, enabled: false,
          triggers: saved.triggers.map(trigger => ({ ...trigger, enabled: trigger.id === homeTriggerId ? homeEnabled : true })) });
      };
      // Turned off as a whole in Automations: Resume on the check brings back that check alone, also when it was paused itself.
      for (const homeEnabled of [true, false]) {
        turnOffWithComputerOn(homeEnabled);
        await pane.update(<ModalProvider><ServiceCheckDetail row={inSavedWorkflow(view.row())} checkId={homeTriggerId}
          nowMs={NOW} metaInHeader /></ModalProvider>);
        await vi.waitFor(() => expect(pane.findByTestId('services.check.menu')).not.toBeNull());
        await pane.pressByTestIdAsync('services.check.menu');
        await vi.waitFor(() => expect(pane.findByTestId('services.check.menu.pause')).not.toBeNull());
        await pane.pressByTestIdAsync('services.check.menu.pause');
        await expectHomeOnly();
      }
    } finally {
      confirm.mockReset();
      await pane.unmount();
      await view.screen.unmount();
    }
  });

  it('a saved check\'s row pauses and deletes it as its page does; a colleague\'s row offers neither', async () => {
    const view = await mount('pro', { home: HOME_DEFINITION });
    const confirm = vi.mocked(Modal.confirm).mockResolvedValue(true);
    const own = inSavedWorkflow(view.row());
    const shared = { ...own, kind: 'sharedCheck', key: 'shared', automationId: 'colleague', native: { ...own.native, id: 'colleague' },
      setUpBy: 'Sam', environment: { id: 'staging', title: 'Staging' } } as never;
    const list = await renderScreen(<ModalProvider><ServiceCheckList testID="monitoring.checks" rows={[own, shared]} scope={view.scope}
      selection={{ selectedKey: null, onSelect: () => {}, onSelectedRow: () => {} }} accessibilityLabel="Checks" /></ModalProvider>);
    type Menu = { secondaryActions: readonly { id: string; label: string }[]; onSecondaryAction: (action: string) => void };
    const menu = (automationId: string) => list.root.findAll(node => typeof node.props.onSecondaryAction === 'function'
      && node.props.testID === `services.checks.row.${automationId}.${homeTriggerId}`)[0]?.props as Menu | undefined;
    try {
      expect(menu(id)?.secondaryActions.map(action => action.label)).toEqual(expect.arrayContaining([
        t(`${h}.pause`), t('projects.deployments.services.deleteCheck')]));
      expect(menu('colleague')?.secondaryActions.map(action => action.id) ?? []).not.toEqual(expect.arrayContaining(['delete']));
      expect(menu('colleague')?.secondaryActions.map(action => action.id) ?? []).not.toEqual(expect.arrayContaining(['pause']));
      await act(async () => menu(id)!.onSecondaryAction('pause'));
      await vi.waitFor(() => expect(view.automations.rows.get(id)?.triggers[0]?.enabled).toBe(false));
      await act(async () => menu(id)!.onSecondaryAction('delete'));
      await vi.waitFor(() => expect(view.homeChecks()).toEqual([]));
      expect(confirm.mock.calls[0]![1]).toContain(t(`${h}.deleteKeepsWorkflow`));
      expect(routerMock.module.router.replace).not.toHaveBeenCalledWith('/monitoring');
    } finally {
      confirm.mockReset();
      await list.unmount();
      await view.screen.unmount();
    }
  });

  it('states that Pause and Resume affect the whole source before the list or detail control is pressed', async () => {
    const view = await mount('pro', { source: { subject: service, checks: [check, otherCheck] }, home: HOME_DEFINITION,
      homeSelectorId: '00000000-0000-4000-8000-000000000022' });
    const query = { scope: view.scope, machine: null, projectKey: null, presented: true, kinds: ['configuredCheck'] as const };
    const inventory = await renderHook(() => useManagedConfiguredCheckInventory(query), {
      wrapper: ({ children }) => <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary>,
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      await act(async () => { await sync.refreshAutomations(); });
      const readRows = () => inventory.getCurrent().operationalFamilies.configuredCheck.rows;
      await vi.waitFor(() => expect(readRows().filter(row => row.triggerId === triggerId).map(row => row.checkId))
        .toEqual([check.checkId, otherCheck.checkId]));
      const content = () => <ModalProvider><ServiceCheckList testID="monitoring.checks" rows={readRows()} scope={view.scope}
        selection={{ selectedKey: null, onSelect: () => {}, onSelectedRow: () => {} }} accessibilityLabel="Checks" />
        <ServiceCheckDetail row={readRows().find(row => row.checkId === otherCheck.checkId)!} checkId={otherCheck.checkId} nowMs={NOW}
          renderHeader={actions => actions} /></ModalProvider>;
      screen = await renderScreen(content());
      const menu = (suffix: string) => screen!.root.findAll(node => typeof node.props.onSecondaryAction === 'function'
        && node.props.testID === `services.checks.row.${id}.${suffix}`)[0]?.props;
      const pauseLabel = (suffix: string) => menu(suffix)?.secondaryActions.find((item: { id: string }) => item.id === 'pause')?.label;
      expect(pauseLabel(`${triggerId}.${check.checkId}`)).toBe('Pause all checks on this source');
      expect(pauseLabel(`${homeTriggerId}.${homeTriggerId}`)).toBe(t(`${h}.pause`));
      await vi.waitFor(() => expect(screen!.findByTestId('services.check.settings.paused')).not.toBeNull());
      expect(screen.getTextContent()).toContain('All checks on this source paused');
      await screen.pressByTestIdAsync('services.check.menu');
      await vi.waitFor(() => expect(screen!.findByTestId('services.check.menu.pause')).not.toBeNull());
      expect(screen.getTextContent()).toContain('Pause all checks on this source');
      await screen.pressByTestIdAsync('services.check.menu.pause');
      await vi.waitFor(() => expect(view.source()?.enabled).toBe(false));
      expect(view.automations.rows.get(id)?.triggers.find(trigger => trigger.id === homeTriggerId)?.enabled).toBe(true);
      await act(async () => { await sync.refreshAutomations(); });
      await vi.waitFor(() => expect(readRows().find(row => row.checkId === otherCheck.checkId)?.native.triggers
        .find(trigger => trigger.id === triggerId)?.enabled).toBe(false));
      await screen.update(content());
      expect(pauseLabel(`${triggerId}.${otherCheck.checkId}`)).toBe('Resume all checks on this source');
    } finally {
      await screen?.unmount();
      await inventory.unmount();
      await view.screen.unmount();
    }
  });

  it('says plainly what to do when no computer is left to take the check back', async () => {
    const never = await mount('pro', { home: HOME_DEFINITION });
    try {
      await never.choose('machine');
      // Known at the choice: no Save that could only refuse.
      expect(never.notice()).toBe(t('alwaysOnLookAfter.monitorNeedsMachine', { home: HOME }));
      expect(never.apply()).toBeUndefined();
      expect(never.homeChecks()).toHaveLength(1);
    } finally {
      await never.screen.unmount();
    }
    const gone = await mount('pro', cameFromMachine);
    try {
      gone.automations.respondWith(method => method === 'PUT'
        ? Response.json({ error: 'event_watcher_not_current' }, { status: 409 }) : undefined);
      await gone.choose('machine');
      await gone.save();
      await vi.waitFor(() => expect(gone.notice()).toBe(t('alwaysOnLookAfter.monitorNeedsMachine', { home: HOME })));
      expect(gone.homeChecks()).toHaveLength(1);
    } finally {
      await gone.screen.unmount();
    }
  });

  it('keeps a heartbeat whose address the Home made: no computer could read its pings', async () => {
    const webhookEndpointId = formatPluginWebhookEndpointIdV1(new Uint8Array(16).fill(7));
    const view = await mount('pro', { ...cameFromMachine,
      home: { ...HOME_DEFINITION, kind: 'heartbeat', target: { webhookEndpointId, graceMs: 60_000 } } as never });
    account.home.answer(view.scope.serverId, 'POST /v1/plugins/webhooks/endpoints/read', { body: { webhookEndpointId, revision: 1,
      contribution: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-heartbeat' }, sourceInstanceId: homeTriggerId,
      routing: 'accountEndpoint', readiness: 'ready', publicUrl: 'https://happier.example/v1/plugins/webhooks/wh_route_a', createdAt: 1 } });
    try {
      await view.choose('machine');
      await view.save();
      await vi.waitFor(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.monitorNeedsMachine', { home: HOME })));
      expect(view.homeChecks()).toHaveLength(1);
      expect(view.source()?.enabled).toBe(false);
    } finally {
      await view.screen.unmount();
    }
  });

  it.each([
    ['a paused check', 'alwaysOn', { ...oneCheck, enabled: false }],
    ['a check whose trigger is off', 'alwaysOn', { ...oneCheck, sourceEnabled: false }],
    ['a paused Home check', 'machine', { ...cameFromMachine, enabled: false }],
    ['a Home check whose trigger is off', 'machine', { ...cameFromMachine, homeEnabled: false }],
  ] as const)('asks to turn %s on before it moves, since its new place would start it', async (_name, place, savedAs) => {
    const view = await mount('pro', savedAs);
    try {
      await view.choose(place);
      expect(view.notice()).toBe(t(`${h}.moveWhenOn`));
      expect(view.apply()).toBeUndefined();
      expect(view.events).toEqual([]);
    } finally {
      await view.screen.unmount();
    }
  });

  it('Free: a saved Telemetry Key flow stays on its Machine without opening checkout', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const keyFlow = { ...check, kind: { pluginId: 'happier.telemetry', localId: 'key-flow' },
      config: { environmentId: 'staging', windowMs: 60_000,
        measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' },
        threshold: { operator: 'above', value: 50 } } };
    const view = await mount('free', { source: { subject: staging, checks: [keyFlow] } });
    try {
      await view.choose('alwaysOn');
      await vi.waitFor(() => expect(view.notice()).toBe(t('alwaysOnLookAfter.monitorHomeUnsupported', { home: HOME })));
      expect(view.apply()).toBeFalsy();
      expect(open).not.toHaveBeenCalled();
      expect(view.placements).toEqual([]);
      expect(view.source()?.checks).toEqual([keyFlow]);
    } finally {
      await view.screen.unmount();
    }
  });

  it('Plus with room for one more moves the check to the Home without purchase', async () => {
    const view = await mount('plus');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 4, capacity: 5 }));
      expect(view.apply()?.props.title).toBe(t('common.save'));
      await view.save();
      await vi.waitFor(() => expect(view.events).toEqual(['placement:server', 'source']));
    } finally {
      await view.screen.unmount();
    }
  });

  it('Plus at capacity shows usage and asks to upgrade before moving a sixth check', async () => {
    Platform.OS = 'web';
    const view = await mount('plusChecksFull');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 5, capacity: 5 }));
      await view.save();
      await vi.waitFor(() => expect(view.has('plan-upgrade-confirm')).toBe(true));
      expect(view.placements).toEqual([]);
      expect(view.events).toEqual([]);
    } finally {
      await act(async () => Modal.hideAll());
      await view.screen.unmount();
    }
  });

  it('shows the plan offer and notice for a saved Home check when its plan has lapsed', async () => {
    Platform.OS = 'web';
    const view = await mount('free', { home: HOME_DEFINITION });
    try {
      expect(view.notice()).toBe(t('alwaysOnLookAfter.needsAlwaysOn', { home: HOME }));
      expect(view.text('services.check.settings.placement')).toContain('$19');
      expect(view.apply()).toBeUndefined();
    } finally {
      await view.screen.unmount();
    }
  });

  it('shows usage without a plan offer or notice for a saved Home check on full Plus', async () => {
    Platform.OS = 'web';
    const view = await mount('plusChecksFull', { home: HOME_DEFINITION });
    try {
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 5, capacity: 5 }));
      expect(view.notice()).toBeUndefined();
      expect(view.text('services.check.settings.placement')).not.toContain('$19');
    } finally {
      await view.screen.unmount();
    }
  });

  it('Free: choosing the Home prices Always-On and its press opens the plan checkout, placing nothing', async () => {
    Platform.OS = 'web';
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const view = await mount('free');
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

  it('shows the yearly switch estimate before changing a Monitor subscription', async () => {
    Platform.OS = 'web';
    const view = await mount('yearly');
    try {
      await view.choose('alwaysOn');
      await view.save();
      await vi.waitFor(() => expect(view.text('plan-upgrade-due-today')).toContain('$0'));
      expect(view.text('plan-upgrade-due-today')).toContain('$10.60');
      expect(view.events).toEqual([]);

      await view.screen.pressByTestIdAsync('plan-upgrade-confirm');
      await vi.waitFor(() => expect(view.events).toEqual([`plan:${JSON.stringify({ offerId: 'always-on', reviewedSource: {
        subscriptionId: 'sub-alternate', planId: 'alternate', interval: 'year', endsAt: null, renews: true,
      } })}`]));
      expect(view.placements).toEqual([]);
    } finally {
      await act(async () => Modal.hideAll());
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
    const view = await mount('selfHosted');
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
    const view = await mount('pro');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 8, capacity: 25 }));
      expect(view.has('cloud-check-pack')).toBe(false);
    } finally {
      await view.screen.unmount();
    }
  });

  it('moves an enrolled Machine service check to a full Home without offering or buying a pack', async () => {
    Platform.OS = 'web';
    const view = await mount('proChecksFullEnrolled');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 25, capacity: 25 }));
      expect(view.has('cloud-check-pack')).toBe(false);
      expect(view.apply()?.props.title).toBe(t('common.save'));
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.events).toEqual(['placement:server', 'source']));
      expect(view.placements).toEqual([expect.objectContaining({ subject: service })]);
    } finally {
      await view.screen.unmount();
    }
  });

  it('Pro with every cloud check in use (web/desktop): the pack opens in the Home row and its press buys it, then places the check', async () => {
    Platform.OS = 'web';
    const view = await mount('proChecksFull');
    try {
      await view.choose('alwaysOn');
      expect(view.text('services.check.settings.placement.usage')).toBe(t('alwaysOnLookAfter.cloudChecksUsed', { count: 25, capacity: 25 }));
      expect(view.text('cloud-check-pack')).toContain('+$5');
      expect(view.apply()?.props.title).toBe(t('alwaysOnLookAfter.addChecks', { count: 25, price: '$5' }));
      await act(async () => view.apply()!.props.onPress());
      await vi.waitFor(() => expect(view.events).toEqual([
        `addOn:${JSON.stringify({ addOn: 'serverMonitors', units: 1 })}`, 'placement:server', 'source']));
    } finally {
      await view.screen.unmount();
    }
  });

  it.each(['ios', 'android'] as const)('every cloud check in use on %s: the limit without a price and no press (App Store 3.1.1(a))', async (os) => {
    Platform.OS = os;
    const view = await mount('proChecksFull');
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
    const view = await mount('free');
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
    { status: 409, body: { ok: false, error: 'monitor_interval_too_short' },
      line: () => t('alwaysOnLookAfter.monitorHomeUnsupported', { home: HOME }) },
    { status: 409, body: { ok: false, error: 'monitor_address_not_public' },
      line: () => t('alwaysOnLookAfter.monitorAddressNotPublic', { home: HOME }) },
  ])('says the Home\'s typed refusal $body.error in place and keeps the check where it was', async ({ status, body, line }) => {
    const view = await mount('pro', oneCheck, () => ({ status, body }));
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
    const view = await mount('pro');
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
