import * as React from 'react';
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { createVoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { commitExternalVoiceProviderRegistration, removeExternalVoiceProviderRegistration } from '@/voice/registry/externalVoiceProviderRegistrations';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { settingsParse } from '@/sync/domains/settings/settings';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import {
  readLocalConversationVoiceSettings,
  voiceSettingsDefaults,
  voiceSettingsParse,
  writeLocalConversationVoiceSettings,
  type VoiceLocalConversationSettings,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { createDeferred, flushHookEffects, renderSettingsView as renderSettingsViewWithProviders,
  standardCleanup, waitForTestEvent, type SettingsViewHarness } from '@/dev/testkit';
import { sync } from '@/sync/sync';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { resolveLocalVoiceRecognitionLanguage } from '@/voice/local/localVoiceSettings';
import { t } from '@/text';
import { PluginProjectionV2Schema} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { refreshProviderCatalog, resetProviderCatalogEngineForTests } from '@/sync/engine/settings/providerCatalogEngine';
import { resetProviderCatalogSnapshotsForTests } from '@/sync/store/settings/providerCatalogSnapshot';
import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { resolveVoiceConfiguredAgentTarget } from '@/voice/agent/resolveVoiceConfiguredAgentTarget';
import { storage } from '@/sync/domains/state/storage';
import { createHydratedPlainMachineFixture, createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { fetchAndApplyMachines } from '@/sync/engine/machines/syncMachines';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { getVoiceContributedSettingsDeclarations, voiceSettingsDeclarationRegistry } from '@/voice/settings/voiceContributedSettingsDeclarations';
import { getVoiceContributedSettingRefs } from '@/voice/settings/useVoiceContributedSettingRefs';
import { resetDynamicModelProbeCacheForTests } from '@/sync/domains/models/dynamicModelProbeCache';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { refreshAuthenticatedServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { refreshAcpCatalog, resetAcpCatalogEngineForTests } from '@/sync/engine/settings/acpCatalogEngine';
import { getAcpCatalogSnapshot, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { createProviderSettingsHarness,
  createProviderModelProjectionFixture, createProviderModelProjectionGroupFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { OverlayPortalHost, OverlayPortalProvider } from '@/components/ui/popover';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { teamSummaryFixture } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { buildAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { getBundledAgentDeclaration } from '@/agents/catalog/catalog';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const providerTransport = createProviderSettingsHarness();
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let rowDefinitions: readonly unknown[];
let teamResources: readonly TeamCredentialResourceCatalogEntryV1[] = [];
const teamCatalogReads: string[] = [];
let persistedSettings = settingsParse({});
let providerCatalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
let persistedSettingsVersion = 4;
const settingsWrites: unknown[] = [];
async function publishMachineCensus() {
  if (!account) throw new Error('Expected a restored test Account');
  await fetchAndApplyMachines({ credentials: account.credentials, expectedAccountMode: 'plain', encryption: null,
    machineDataKeys: new Map(), sourceServerId: account.serverId, throwOnError: true, replace: true,
    applyMachines: (machines, replace, rows) => storage.getState().applyMachines(machines, replace, {
      sourceServerId: account!.serverId,
      activityUpdates: rows.map(({ id, active, activeAt }) => ({ id, active, activeAt })),
    }),
    onListComplete: () => storage.getState().markMachineListSettled(account!.serverId),
  });
  await publishMachineInventoryForTest({ serverId: account.serverId, accountId: 'voice-account' },
    Object.values(storage.getState().machines).map(machine => createHydratedPlainMachineFixture({
      id: machine.id, accountId: 'voice-account', machine,
    })));
}


(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;

const platformOsMock = vi.hoisted(() => ({ value: 'ios' as 'ios' | 'web' }));
const routeParams = vi.hoisted(() => ({ value: {} as Record<string, string> }));
const routerSpies = vi.hoisted(() => ({ value: null as null | { push: (...args: unknown[]) => unknown } }));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  const routerMock = createExpoRouterMock({ params: () => routeParams.value });
  routerSpies.value = routerMock.spies;
  return routerMock.module;
});
// These daemon responses are emitted at the Socket.IO wire boundary below;
// the scoped RPC adapter, catalogs and capability parsing stay real.
const registryDescribe = vi.hoisted(() => vi.fn<
  typeof import('@/sync/ops/machineContributionRegistryProjection').machineContributionRegistryProjectionDescribe
>());

function serveBundledVoiceAgents(agentIds: readonly ('claude' | 'codex')[] = ['codex']) {
  registryDescribe.mockResolvedValue({ supported: true, projection: PluginProjectionV2Schema.parse({
    v: 2, generation: 7, familiesById: {}, agentsById: Object.fromEntries(agentIds.map(id => [
      id, {
        id, identity: { pluginId: `happier.agent.${id}`, localId: id }, title: id === 'codex' ? 'Codex' : 'Claude',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, functionTools: true } },
      },
    ])),
  }) });
}

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
    Platform: {
      get OS() {
        return platformOsMock.value;
      },
      select: <T,>(options: { web?: T; default?: T; native?: T; ios?: T; android?: T }) =>
        options?.[platformOsMock.value] ?? options?.default ?? options?.native ?? options?.ios ?? options?.android,
    },
  });
});
vi.mock('expo-linear-gradient', () => ({
  LinearGradient: 'LinearGradient',
}));
vi.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
      colors: {
        textSecondary: '#666',
      },
    },
    });
});

// Model discovery crosses the daemon RPC boundary; model/preflight owners remain real.
const capabilitiesInvoke = vi.hoisted(() => vi.fn<typeof import('@/sync/ops/capabilities').machineCapabilitiesInvoke>());
let capabilitiesCompleted = createDeferred<void>();
installSessionActionRpcBoundary(async request => {
  const separator = request.method.indexOf(':');
  const machineId = request.method.slice(0, separator);
  const method = request.method.slice(separator + 1);
  if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
    const response = await registryDescribe(machineId);
    return response.supported ? { protocolVersion: 1, projection: response.projection } : { error: 'Method not found', errorCode: 'RPC_METHOD_NOT_FOUND' };
  }
  if (method === RPC_METHODS.CAPABILITIES_INVOKE) {
    const response = await capabilitiesInvoke(machineId, request.params as Parameters<typeof capabilitiesInvoke>[1]);
    capabilitiesCompleted.resolve();
    return response.supported ? response.response : { error: 'Method not found', errorCode: 'RPC_METHOD_NOT_FOUND' };
  }
  return providerTransport.machineRpc({ machineId, serverId: account?.serverId ?? null,
    accountId: 'voice-account', method, payload: request.params, notifyContinuation: async () => {} });
});

type LocalConversationAgentOverrides = Partial<VoiceLocalConversationSettings['agent']> & {
  machineTargetMode?: 'auto' | 'fixed';
  machineTargetId?: string | null;
  autoTargetMachineId?: string | null;
  welcome?: Partial<VoiceSettings['welcome']>;
};

type LocalConversationAdapterOverrides = Partial<Omit<VoiceLocalConversationSettings, 'agent'>> & {
  agent?: LocalConversationAgentOverrides;
};

const measureInWindow = vi.fn((callback: (x: number, y: number, width: number, height: number) => void) => {
  callback(100, 120, 280, 48);
});

function SettingsOverlayProviders({ children }: React.PropsWithChildren) {
  return <OverlayPortalProvider>{children}<OverlayPortalHost /></OverlayPortalProvider>;
}

function renderSettingsView(element: React.ReactElement) {
  return renderSettingsViewWithProviders(element, {
    wrapper: SettingsOverlayProviders,
    createNodeMock: node => typeof node.type === 'string' ? { measureInWindow } : null,
  });
}

function withProvider(voice: VoiceSettings, providerId: VoiceSettings['providerId']): VoiceSettings {
  return { ...voice, providerId };
}

function createLocalConversationVoice(overrides: LocalConversationAdapterOverrides = {}): VoiceSettings {
  const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
  const next = writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
    ...defaults,
    ...overrides,
    agent: {
      ...defaults.agent,
      ...overrides.agent,
    },
  });
  return {
    ...next,
    providerId: 'local_conversation',
    executionMachine: {
      mode: overrides.agent?.machineTargetMode === 'fixed' ? 'fixed' : 'auto',
      machineId: overrides.agent?.machineTargetId ?? null,
    },
    welcome: overrides.agent?.welcome
      ? { ...voiceSettingsDefaults.welcome, ...overrides.agent.welcome }
      : voiceSettingsDefaults.welcome,
  };
}

function findDropdownByItemTriggerTitle(
  screen: Pick<SettingsViewHarness, 'findAll'>,
  title: string,
) {
  return screen.findAll((node) => node.type === DropdownMenu && node.props?.itemTrigger?.title === title)[0] ?? null;
}

/** A choice row with its options always visible (two to four short options). */
function findSegmentedChoiceByTitle(
  screen: Pick<SettingsViewHarness, 'findAll'>,
  title: string,
) {
  return screen.findAll((node) => Array.isArray(node.props?.options) && typeof node.props?.onChange === 'function' && node.props?.title === title)[0] ?? null;
}

/** Any single-choice control for a setting, whether a menu or a segmented row. */
function findChoiceByTitle(
  screen: Pick<SettingsViewHarness, 'findAll'>,
  title: string,
) {
  return findDropdownByItemTriggerTitle(screen, title) ?? findSegmentedChoiceByTitle(screen, title);
}

/** Opens "Advanced agent behaviour", the disclosure that holds the Voice agent's lifecycle, commit and streaming rows. */
function openAdvancedAgent(screen: Pick<SettingsViewHarness, 'findAll'>) {
  const disclosure = screen.findAll((node) => node.props?.testID === 'settings.voice.local.advancedAgent'
    && typeof node.props?.onExpandedChange === 'function')[0];
  if (!disclosure) throw new Error('Expected the advanced agent disclosure');
  act(() => disclosure.props.onExpandedChange(true));
}

beforeEach(async () => {
  capabilitiesCompleted = createDeferred<void>();
  measureInWindow.mockClear();
  account = undefined;
  routeParams.value = {};
  rowDefinitions = [];
  teamResources = [];
  teamCatalogReads.length = 0;
  persistedSettings = settingsParse({ experiments: true, featureToggles: { 'voice.agent': true, 'execution.runs': true } });
  providerCatalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  persistedSettingsVersion = 4;
  settingsWrites.length = 0;
  providerTransport.reset();
  useVoiceTargetStore.setState({ autoTargetMachineByScope: {} });
  clearDaemonMergedProjectionCacheForTests();
  registryDescribe.mockResolvedValue({
    supported: true,
    projection: PluginProjectionV2Schema.parse({
      v: 2,
      generation: 7,
      agentsById: {
        'com.acme.voice.agent': {
          id: 'com.acme.voice.agent',
          identity: { pluginId: 'com.acme.voice', localId: 'agent' },
          title: 'Acme Voice',
          subtitle: 'External conversation Agent',
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, functionTools: true } },
        },
      },
      familiesById: {},
    }),
  });
  platformOsMock.value = 'ios';
  resetServerFeaturesClientForTests();
  account = await restoreServerAccountForTest({ serverUrl: 'https://voice-selection.example.test', accountId: 'voice-account',
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        const features = buildServerFeaturesResponse({ voiceEnabled: true });
        features.features.providers.enabled = true;
        tryWriteServerEnabledBitInPlace(features, 'teams', true);
        tryWriteServerEnabledBitInPlace(features, 'teams.credentialResources', true);
        return Response.json(features);
      }
      if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
      if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'voice-account' }));
      if (path === '/v1/teams/list') {
        teamCatalogReads.push(path);
        return Response.json({ items: teamResources.length ? [teamSummaryFixture({ id: 'voice-team' })] : [], nextCursor: null });
      }
      if (path === '/v1/teams/credential-resources/entitled/list' || path === '/v1/teams/credential-resources/entitled/discover') {
        teamCatalogReads.push(path);
        return Response.json({ resources: teamResources, nextCursor: null, ...(path.endsWith('/discover') ? { failures: [] } : {}) });
      }
      if (path === '/v2/account/settings') {
        if (init?.method === 'POST') {
          const body = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
          if (body.expectedVersion !== persistedSettingsVersion) return Response.json({ success: false,
            error: 'version-mismatch', currentVersion: persistedSettingsVersion,
            currentContent: { t: 'plain', v: persistedSettings } });
          if (body.content?.t !== 'plain') throw new Error('Expected plain Account Settings');
          persistedSettings = settingsParse(body.content.v);
          settingsWrites.push(body);
          return Response.json({ success: true, version: ++persistedSettingsVersion });
        }
        return Response.json({ version: persistedSettingsVersion, content: { t: 'plain', v: persistedSettings } });
      }
      if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 1,
        content: { t: 'plain', v: providerCatalog } });
      if (path === '/v1/artifacts') return Response.json([]);
      const machineId = path.startsWith('/v1/machines/') ? decodeURIComponent(path.slice('/v1/machines/'.length)) : null;
      const machineRow = (id: string) => {
        const machine = storage.getState().machines[id];
        return MachinePublishedRowV1Schema.parse({ ...createPlainMachineRowFixture({ id, accountId: 'voice-account' }),
          ...(machine ? { ...machine, metadata: encodePlainMachineStoredContent(machine.metadata),
            daemonState: encodePlainMachineStoredContent(machine.daemonState) } : {}) });
      };
      if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, machineRow);
      if (machineId?.endsWith('/access')) {
        const machine = machineRow(machineId.slice(0, -'/access'.length));
        return Response.json({ machineId: machine.id, custodian: machine.access!.custodian,
          access: machine.access, canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [] });
      }
      if (machineId) return Response.json({ machine: machineRow(machineId) });
      if (path === '/v1/machines') return Response.json(Object.keys(storage.getState().machines).map(machineRow));
      if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
      if (path === '/v1/account/project-rows/list') return Response.json({ status: 'listed', rows: [], coverage: 'complete' });
      if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 3,
        content: { t: 'plain', v: { v: 1, definitions: rowDefinitions } } });
      return createEmptyAccountBootstrapHttpResponse(path, init) ?? new Response(null, { status: 404 });
    },
  });
  const scope = { serverId: account.serverId, accountId: 'voice-account' };
  await sync.refreshAccountSettingsFromServer(4, scope);
  await updateEffectiveHomeViewState(() => ({ version: 1, groups: [], activeTargetKind: 'server', activeTargetId: account!.home.id }), { scope: 'device' });
  storage.setState({
    settingsScope: scope,
    profileScope: scope,
    settings: settingsParse({ experiments: true, featureToggles: { 'voice.agent': true, 'execution.runs': true } }),
    machines: {
      'machine-1': createMachineFixture({ activeAt: Date.now() }),
      'machine-2': createMachineFixture({ id: 'machine-2', active: false, createdAt: 2, updatedAt: 2, activeAt: 2 }),
    },
  });
  await publishMachineCensus();
  await refreshAcpCatalog(scope);
  await refreshAuthenticatedServerFeaturesSnapshot({ serverId: account.serverId, credentials: account.credentials });
  storage.getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: 'machine-1', path: '/tmp/repo' }] });
  resetDynamicModelProbeCacheForTests();
  capabilitiesInvoke.mockReset();
  capabilitiesInvoke.mockResolvedValue({ supported: true, response: { ok: true, result: {
    availableModels: [{ id: 'm1', name: 'Model 1' }, { id: 'codex-dynamic-1', name: 'Codex Dynamic 1' }],
    supportsFreeform: true,
  } } });
});
afterEach(async () => {
  standardCleanup();
  resetProviderCatalogEngineForTests();
  resetProviderCatalogSnapshotsForTests();
  resetAcpCatalogEngineForTests();
  resetAcpCatalogSnapshotsForTests();
  await account?.dispose();
  vi.restoreAllMocks();
});

// Collect the real renderer graph before timed interactions (cold transforms are not behavior).
const localConversationModule = await import('@/voice/settings/panels/LocalConversationSection');
async function loadLocalConversationSection() {
  return localConversationModule.LocalConversationSection;
}


/** Shows one stage of Your own stack: Hear first, Think and Speak one press away. */
async function chooseStage(screen: Pick<SettingsViewHarness, 'findAll'>, stage: 'hear' | 'think' | 'speak') {
  const bar = screen.findAll((node) => node.props?.testIDPrefix === 'settings.voice.local.stage'
    && typeof node.props?.onSelectTab === 'function')[0];
  if (!bar) throw new Error('Expected the Hear · Think · Speak stage bar');
  await act(async () => bar.props.onSelectTab(stage));
}

const { ExplicitLlmTaskRunnerPicker } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
const { HappierFieldRow } = await import('@happier-dev/plugin-ui/presentation');
function findEngine(screen: SettingsViewHarness) {
  return screen.tree.findAllByType(ExplicitLlmTaskRunnerPicker)[0] ?? null;
}
const agentTarget = (pluginId: string, localId: string) => ({ kind: 'agent' as const, identity: { pluginId, localId } });

/** The engine picker resolves Agents against the Voice machine's catalog; wait for that catalog before choosing. */
async function waitForAgentCatalog() {
  await vi.waitFor(() => expect(registryDescribe).toHaveBeenCalled());
  await flushHookEffects({ cycles: 2, turns: 6, frames: 1 });
}

async function renderThink(voice: VoiceSettings, setVoice: (next: VoiceSettings) => void = vi.fn()) {
  const LocalConversationSection = await loadLocalConversationSection();
  const screen = await renderSettingsView(<LocalConversationSection voice={voice} setVoice={setVoice} />);
  await chooseStage(screen, 'think');
  return screen;
}

const EXTERNAL_CONVERSATION_STT_PROVIDER_ID = 'acme.conversation/stt';

function registerExternalConversationSttProvider(): void {
  const declaration = VoiceProviderContributionSchema.parse({
    id: 'stt',
    title: 'Acme Conversation',
    kind: 'speech',
    roles: ['conversation_stt'],
    platforms: ['ios'],
    settings: {
      schemaVersion: 2,
      fields: [{
        id: 'model',
        title: 'Model',
        schema: { type: 'string', minLength: 1, maxLength: 128 },
        default: 'acme-default',
        presentation: { control: 'text' },
      }],
    },
  });
  if (declaration.kind !== 'speech') throw new Error('expected speech declaration');
  const descriptor = createVoiceProviderRegistry({
    bundledContributions: [{
      pluginId: 'acme.conversation',
      providerId: EXTERNAL_CONVERSATION_STT_PROVIDER_ID,
      declaration,
    }],
    bundledPresentations: [{
      providerId: EXTERNAL_CONVERSATION_STT_PROVIDER_ID,
      settingsSectionId: 'voice.acme.conversation',
      createSettingsSpec: () => ({
        titleKey: 'Acme Conversation',
        subtitleKey: 'Configurable external speech',
        detailKey: 'Configurable external speech',
        iconName: 'cloud',
        fields: [{
          fieldId: 'model',
          titleKey: 'Model',
          subtitleKey: 'Model',
        }],
        test: null,
      }),
    }],
  }).get(EXTERNAL_CONVERSATION_STT_PROVIDER_ID);
  if (!descriptor) throw new Error('expected external Voice descriptor');
  const token = {};
  commitExternalVoiceProviderRegistration({
    token,
    pluginId: 'acme.conversation',
    localId: 'stt',
    providerId: EXTERNAL_CONVERSATION_STT_PROVIDER_ID,
    descriptor,
    adapter: null,
  });
  onTestFinished(() => removeExternalVoiceProviderRegistration(token));
}

describe('LocalConversationSection', () => {
  it('initializes the selected contributed speech provider before editing its settings', async () => {
    registerExternalConversationSttProvider();
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn<(next: VoiceSettings) => void>();
    const voice = createLocalConversationVoice();
    expect(voice.providers[EXTERNAL_CONVERSATION_STT_PROVIDER_ID]).toBeUndefined();
    const screen = await renderSettingsView(<LocalConversationSection voice={voice} setVoice={setVoice} />);
    const chooser = findDropdownByItemTriggerTitle(screen, t('settingsVoice.pages.conversations.speechRecognitionTitle'))!;
    expect(chooser.props.items.some((item: DropdownMenuItem) => item.id === EXTERNAL_CONVERSATION_STT_PROVIDER_ID)).toBe(true);
    await act(async () => chooser.props.onSelect(EXTERNAL_CONVERSATION_STT_PROVIDER_ID));
    const selected = setVoice.mock.lastCall![0];
    expect(selected.providers[EXTERNAL_CONVERSATION_STT_PROVIDER_ID]).toEqual({
      schemaVersion: 2, config: { model: 'acme-default' },
    });
  });

  it.each([
    { stage: 'hear', providerId: 'happier.voice.google/gemini-stt', title: 'speechRecognitionTitle', field: 'language' },
    { stage: 'speak', providerId: 'happier.voice.google/google-cloud-tts', title: 'voiceEngineTitle', field: 'languageCode' },
  ] as const)('opens and edits the selected $stage provider on its first selection', async ({ stage, providerId, title, field }) => {
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn<(next: VoiceSettings) => void>();
    const render = (voice: VoiceSettings) => <LocalConversationSection voice={voice} setVoice={setVoice} />;
    const voice = createLocalConversationVoice();
    const settings = voiceSettingsParse({ ...voice, providers: { ...voice.providers, [providerId]: null } });
    expect(settings.providers[providerId]).toBeUndefined();
    const screen = await renderSettingsView(render(settings));
    await chooseStage(screen, stage);
    const chooser = () => findDropdownByItemTriggerTitle(screen, t(`settingsVoice.pages.conversations.${title}`))!;
    const select = async (id: string) => {
      await act(async () => chooser().props.onSelect(id));
      return setVoice.mock.lastCall![0];
    };
    const first = await select(providerId);
    expect(first.providers[providerId]?.config).toMatchObject({ [field]: '' });
    await screen.update(render(first));

    const language = screen.findAll((node) => node.type === DropdownMenu
      && node.props.items?.some((item: { id: string }) => item.id === 'fr-FR'))[0]!;
    await act(async () => language.props.onSelect('fr-FR'));
    await screen.update(render(setVoice.mock.lastCall![0]));
    await screen.update(render(await select('device')));
    const reselected = await select(providerId);
    expect(reselected.providers[providerId]?.config).toMatchObject({ [field]: 'fr-FR' });
  });

  it('shows Hear first, keeps Think and Speak one press away, and says where your words go once', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn();
    const screen = await renderSettingsView(<LocalConversationSection voice={createLocalConversationVoice()} setVoice={setVoice} />);
    const bar = screen.findAll((node) => node.props?.testIDPrefix === 'settings.voice.local.stage' && Array.isArray(node.props?.tabs))[0];
    expect(bar?.props.tabs.map((tab: { id: string }) => tab.id)).toEqual(['hear', 'think', 'speak']);
    expect(bar?.props.tabs.every((tab: { summary?: { value: string } }) => typeof tab.summary?.value === 'string' && tab.summary.value.length > 0)).toBe(true);
    expect(bar?.props.activeTabId).toBe('hear');
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.pages.conversations.speechRecognitionTitle'))).not.toBeNull();
    expect(findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'))).toBeNull();
    expect(screen.findAllHostsByTestId('settings.voice.local.privacy')).toHaveLength(1);

    await chooseStage(screen, 'think');
    expect(findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'))).not.toBeNull();
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.pages.conversations.speechRecognitionTitle'))).toBeNull();
    await chooseStage(screen, 'speak');
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.pages.conversations.voiceEngineTitle'))).not.toBeNull();
    expect(setVoice).not.toHaveBeenCalled();
  });

  it.each([
    ['ttsProvider', 'speak'],
    ['permissionIntent', 'think'],
    ['effort', 'think'],
    ['executionMachine', 'think'],
    ['silenceMs', 'hear'],
  ] as const)('opens the stage that holds a searched %s', async (id, stage) => {
    const LocalConversationSection = await loadLocalConversationSection();
    routeParams.value = { setting: VOICE_CONVERSATIONS_SETTINGS.settings[id].anchor };
    const setVoice = vi.fn();
    const screen = await renderSettingsView(<LocalConversationSection
      voice={createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'codex' } })} setVoice={setVoice} />);
    await flushHookEffects({ cycles: 1, turns: 4, frames: 1 });
    const bar = screen.findAll((node) => node.props?.testIDPrefix === 'settings.voice.local.stage' && Array.isArray(node.props?.tabs))[0];
    expect(bar?.props.activeTabId).toBe(stage);
    expect(screen.findAll((node) => typeof node.type === 'string' && node.props.nativeID === `setting-${VOICE_CONVERSATIONS_SETTINGS.settings[id].anchor}`).length
      + screen.findAllHostsByTestId('settings.voice.searchPrerequisite').length).toBeGreaterThan(0);
    expect(setVoice).not.toHaveBeenCalled();
  });

  it.each([
    ['happier.voice.google/google-cloud-tts', 'speakingRate', 'hear', 'speak'],
    ['happier.voice.google/gemini-stt', 'language', 'think', 'hear'],
  ] as const)('opens the prerequisite for an unselected speech setting %s %s', async (providerId, field, from, to) => {
    const LocalConversationSection = await loadLocalConversationSection();
    const declarations = getVoiceContributedSettingsDeclarations(voiceSettingsDeclarationRegistry)
      .filter(page => page.pageId === 'voiceConversations');
    const setting = getVoiceContributedSettingRefs(declarations, providerId)
      .find(ref => ref.anchor.endsWith(`.${field}`))!;
    const voice = createLocalConversationVoice();
    const setVoice = vi.fn();
    const render = () => <LocalConversationSection voice={voice} setVoice={setVoice} />;
    const screen = await renderSettingsView(render());
    await chooseStage(screen, from);
    routeParams.value = { setting: setting.anchor };
    await act(async () => screen.update(render()));
    const activeTab = () => screen.findAll((node) => node.props?.testIDPrefix === 'settings.voice.local.stage'
      && Array.isArray(node.props?.tabs))[0]?.props.activeTabId;
    expect(activeTab()).toBe(to);
    expect(screen.findAllHostsByTestId('settings.voice.searchPrerequisite')).toHaveLength(1);
    expect(screen.findAllByProps({ nativeID: `setting-${setting.anchor}` }).length).toBeGreaterThan(0);
    await chooseStage(screen, from);
    expect(activeTab()).toBe(from);
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('asks what happens to the words only while The session answers', async () => {
    const setVoice = vi.fn();
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'direct_session' }), setVoice);
    const title = t('settingsVoice.local.transcriptDelivery');
    expect(findSegmentedChoiceByTitle(screen, title)?.props.value).toBe('send');
    act(() => findSegmentedChoiceByTitle(screen, title)?.props.onChange('composer'));
    expect(readLocalConversationVoiceSettings(setVoice.mock.lastCall![0]).transcriptDelivery).toBe('composer');
    const agent = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'codex' } }));
    expect(findSegmentedChoiceByTitle(agent, title)).toBeNull();
  });

  it('hides the Voice agent rows while The session answers', async () => {
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'direct_session' }));
    expect(findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'))?.props.value).toBe('direct_session');
    expect(findEngine(screen)).toBeNull();
    expect(screen.findAll((node) => node.props?.testID === 'settings.voice.executionMachine.field')).toHaveLength(0);
    expect(findSegmentedChoiceByTitle(screen, t(VOICE_CONVERSATIONS_SETTINGS.settings.permissionIntent.titleKey))).toBeNull();
  });

  it('pairs Talk to with Runs on and authors the Voice agent engine on the Voice machine', async () => {
    serveBundledVoiceAgents();
    const voice = createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'agent', agentId: 'codex', agentTargetKey: 'agent:happier.agent.codex/codex',
      machineTargetMode: 'fixed', machineTargetId: 'machine-1',
    } });
    const screen = await renderThink(voice);
    const pair = screen.tree.findAllByType(HappierFieldRow).find((row) => row.findAll((node) => node.props?.testIDPrefix === 'settings.voice.local.conversationMode').length > 0);
    expect(pair?.findAll((node) => node.props?.testID === 'settings.voice.executionMachine.field').length).toBeGreaterThan(0);
    const engine = findEngine(screen);
    expect(engine?.props.machineId).toBe('machine-1');
    expect(engine?.props.value.agentTarget).toEqual(agentTarget('happier.agent.codex', 'codex'));
  });

  it('fixes the Voice agent the profile names when Talk to becomes A Voice agent', async () => {
    const setVoice = vi.fn();
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'direct_session', agent: { agentSource: 'session' } }), setVoice);
    act(() => findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'))?.props.onChange('agent'));
    expect(readLocalConversationVoiceSettings(setVoice.mock.lastCall![0])).toMatchObject({ conversationMode: 'agent', agent: { agentSource: 'agent' } });
  });

  it('switches Voice Agents without taking the outgoing Team model or connected account along', async () => {
    serveBundledVoiceAgents(['claude', 'codex']);
    const setVoice = vi.fn();
    const modelId = 'muse-spark-1.3-contributor';
    const voice = createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'agent', agentId: 'codex', agentTargetKey: 'agent:happier.agent.codex/codex',
      chatModelSource: 'custom', chatModelId: modelId,
      chatModelSelection: { kind: 'team_credential_provider_model', teamId: 'voice-team', resourceId: 'voice-model',
        agentTargetKey: 'agent:happier.agent.codex/codex', deliveryMode: 'brokered', expectedResourceRevision: 3, modelId },
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'team_resource', resourceId: 'voice-account', deliveryMode: 'brokered' },
      } },
    } });
    const screen = await renderThink(voice, setVoice);
    expect(findEngine(screen)?.props.value.modelSelection).toMatchObject({ v: 2, ref: { source: 'team_resource', resourceId: 'voice-model' } });
    await waitForAgentCatalog();
    await act(async () => findEngine(screen)!.props.onChange({ agentTarget: agentTarget('happier.agent.claude', 'claude') }));
    const claude = readLocalConversationVoiceSettings(setVoice.mock.lastCall![0]).agent;
    expect(claude).toMatchObject({ agentId: 'claude', agentTargetKey: 'agent:happier.agent.claude/claude', chatModelId: 'default', chatModelSelection: null });
    expect(claude.connectedServices).toBeUndefined();
  });

  it('persists the exact catalog facts of a bundled or external Agent choice', async () => {
    const setVoice = vi.fn();
    serveBundledVoiceAgents(['codex']);
    const external = createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'codex' } });
    registryDescribe.mockResolvedValue({ supported: true, projection: PluginProjectionV2Schema.parse({
      v: 2, generation: 7, familiesById: {}, agentsById: {
        codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, title: 'Codex',
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, functionTools: true } } },
        'com.acme.voice.agent': { id: 'com.acme.voice.agent', identity: { pluginId: 'com.acme.voice', localId: 'agent' }, title: 'Acme Voice',
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, functionTools: true } } },
      },
    }) });
    const screen = await renderThink(external, setVoice);
    await waitForAgentCatalog();
    await act(async () => findEngine(screen)!.props.onChange({ agentTarget: agentTarget('com.acme.voice', 'agent') }));
    const acme = readLocalConversationVoiceSettings(setVoice.mock.lastCall![0]).agent;
    expect(acme).toMatchObject({ agentSource: 'agent', agentId: 'com.acme.voice.agent', agentTargetKey: 'agent:com.acme.voice/agent',
      agentIdentity: { pluginId: 'com.acme.voice', localId: 'agent' } });
    await expect(resolveVoiceConfiguredAgentTarget({ machineId: 'machine-1', selection: acme })).resolves.toMatchObject({
      ok: true, agentId: 'com.acme.voice.agent', targetKey: 'agent:com.acme.voice/agent',
    });

    const LocalConversationSection = await loadLocalConversationSection();
    await screen.update(<LocalConversationSection voice={setVoice.mock.lastCall![0]} setVoice={setVoice} />);
    await act(async () => findEngine(screen)!.props.onChange({ agentTarget: agentTarget('happier.agent.codex', 'codex') }));
    const codex = readLocalConversationVoiceSettings(setVoice.mock.lastCall![0]).agent;
    expect(codex).toMatchObject({ agentId: 'codex', agentTargetKey: 'agent:happier.agent.codex/codex', agentIdentity: null });
    await expect(resolveVoiceConfiguredAgentTarget({ machineId: 'machine-1', selection: codex })).resolves.toMatchObject({
      ok: true, agentId: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
    });
  });

  it('refuses an Agent the Voice machine does not offer and leaves the profile unchanged', async () => {
    serveBundledVoiceAgents(['codex']);
    const setVoice = vi.fn();
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'codex' } }), setVoice);
    await waitForAgentCatalog();
    await act(async () => findEngine(screen)!.props.onChange({ agentTarget: agentTarget('com.unknown', 'agent') }));
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('keeps a model, its effort and its sign-in together in one write', async () => {
    serveBundledVoiceAgents();
    const setVoice = vi.fn();
    const targetKey = 'agent:happier.agent.codex/codex';
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'agent', agentId: 'codex', agentTargetKey: targetKey,
    } }), setVoice);
    const exact = { agentTargetKey: targetKey, providerConnectionId: 'pc_work', modelId: 'm1' };
    await act(async () => findEngine(screen)!.props.onChange({
      modelSelection: { v: 1, updatedAt: 1, ref: exact },
      sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'high', updatedAt: 1 } } },
      connectedServices: null,
    }));
    expect(setVoice).toHaveBeenCalledTimes(1);
    expect(readLocalConversationVoiceSettings(setVoice.mock.lastCall![0]).agent).toMatchObject({
      chatModelSource: 'custom', chatModelId: 'm1', chatModelSelection: exact, connectedServices: null,
      sessionConfigOptionOverrides: { overrides: { reasoning_effort: { value: 'high' } } },
    });
  });

  it.each([undefined, 'read-only'] as const)('offers three permission levels and keeps the saved one (%s)', async (permissionIntent) => {
    const voice = settingsParse({ voiceSettingsV1: {
      providerId: 'local_conversation',
      providers: { local_conversation: { schemaVersion: 1, config: {
        conversationMode: 'agent', agent: permissionIntent ? { permissionIntent } : {},
      } } },
    } }).voice;
    const setVoice = vi.fn();
    const screen = await renderThink(voice, setVoice);
    const choice = findSegmentedChoiceByTitle(screen, t(VOICE_CONVERSATIONS_SETTINGS.settings.permissionIntent.titleKey));
    expect(choice?.props.options.map((option: { id: string }) => option.id)).toEqual(['read-only', 'safe-yolo', 'yolo']);
    // A fresh local Voice agent stays confirmation-gated ('default', Gate #1); 'safe-yolo' is reviewed separately.
    expect(choice?.props.value).toBe(permissionIntent ?? 'default');
    expect(setVoice).not.toHaveBeenCalled();
  });

  it.each([{ agentId: 'opencode', askPolicy: false }, { agentId: 'muse', askPolicy: true }])(
    'changes both Provider tuples for $agentId and asks only under the person\'s own Ask choice (Ask: $askPolicy)', async ({ agentId, askPolicy }) => {
    const LocalConversationSection = await loadLocalConversationSection();
    const { Alert } = await import('react-native');
    const alert = vi.spyOn(Alert, 'alert');
    const declaration = getBundledAgentDeclaration(agentId);
    if (!declaration) throw new Error(`Expected bundled Agent ${agentId}`);
    registryDescribe.mockResolvedValue({ supported: true, projection: PluginProjectionV2Schema.parse({
      v: 2, generation: 7, familiesById: {}, agentsById: {
        [agentId]: { id: agentId, identity: declaration.identity, title: agentId },
      },
    }) });
    const setVoice = vi.fn();
    const voice = createLocalConversationVoice({
      conversationMode: 'agent',
      agent: {
        machineTargetMode: 'fixed',
        machineTargetId: 'machine-1',
        agentId: 'com.acme.voice.agent',
        agentTargetKey: 'agent:com.acme.voice/agent',
        agentIdentity: { pluginId: 'com.acme.voice', localId: 'agent' },
        providerChat: {
          status: 'needs_selection',
          providerConnectionId: ProviderConnectionIdSchema.parse('voice-openai-compatible-chat'),
          chatModelId: 'qwen-chat',
          commitModelId: 'qwen-commit',
        },
      },
    });
    storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice }, storage.getState().settings));
    if (askPolicy) storage.getState().applySettingsLocal({ actionsSettingsV1: normalizeActionsSettingsV1({
      v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } },
    }) });
    // The Home's own change moves its version; a write starts from the document read at that version.
    persistedSettings = storage.getState().settings;
    persistedSettingsVersion += 1;
    await sync.refreshAccountSettingsFromServer(persistedSettingsVersion, { serverId: account!.serverId, accountId: 'voice-account' });
    const agentTargetKey = buildAgentUniverseBackendTargetKey(agentId);
    const connectionId = 'voice-openai-compatible-chat';
    providerCatalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: connectionId, source: { kind: 'custom', template: normalizeCustomProviderTemplateV1({
        name: 'Imported Voice Chat', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:11434/v1', catalog: 'manual',
      }) }, role: 'named', displayName: 'Imported Voice Chat', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
    });
    await refreshProviderCatalog({ serverId: account!.serverId, accountId: 'voice-account' });
    providerTransport.setResponse(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
      createProviderModelProjectionFixture({ agentTargetKey, groups: [createProviderModelProjectionGroupFixture({ connectionId,
        rows: ['qwen-chat', 'qwen-commit'].map(modelId => ({
          ref: { agentTargetKey, providerConnectionId: connectionId, modelId },
          descriptor: { id: modelId, name: modelId },
          sources: { manual: true, static: false, probe: false }, confidence: 'manual',
          compatibility: { result: { status: 'experimental', selectedProtocol: 'openai-chat',
            reasons: ['compatibility_evidence_missing'], confirmationScope: { kind: 'model', modelId } },
            compatibilityFingerprint: 'compatibility:v1:voice-chat', confirmed: true },
          endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
        })),
      })] }));

    const { ModalProvider } = await import('@/modal/ModalProvider');
    const screen = await renderSettingsView(<InjectedAuthProvider credentials={account!.credentials}>
      <ModalProvider><LocalConversationSection voice={voice} setVoice={setVoice} /></ModalProvider>
    </InjectedAuthProvider>);
    await chooseStage(screen, 'think');
    // The imported chat waits on an Agent: the engine has none chosen until the person picks one.
    expect(findEngine(screen)?.props.value.agentTarget).toBeUndefined();
    expect(setVoice).not.toHaveBeenCalled();
    await waitForAgentCatalog();
    await act(async () => {
      findEngine(screen)!.props.onChange({ agentTarget: { kind: 'agent', identity: declaration.identity } });
    });
    if (askPolicy) {
      await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
      expect(settingsWrites).toHaveLength(0);
      await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
    }
    const settled = await waitForTestEvent(notify => {
      const stopScreen = screen.subscribe(notify);
      const stopStorage = storage.subscribe(notify);
      return () => { stopScreen(); stopStorage(); };
    }, () => readLocalConversationVoiceSettings(persistedSettings.voice).agent.providerChat?.status,
    status => status === 'configured');
    expect(settled).toBe('configured');
    expect(settingsWrites).toHaveLength(1);
    expect(alert).not.toHaveBeenCalled();
    expect(setVoice).not.toHaveBeenCalled();
    const nextVoice = persistedSettings.voice;
    expect(readLocalConversationVoiceSettings(nextVoice).agent).toMatchObject({
      agentSource: 'agent', agentId, agentTargetKey, agentIdentity: null,
      providerChat: {
        status: 'configured',
        chat: { agentTargetKey, providerConnectionId: 'voice-openai-compatible-chat', modelId: 'qwen-chat' },
        commit: { agentTargetKey, providerConnectionId: 'voice-openai-compatible-chat', modelId: 'qwen-commit' },
      },
    });
    await screen.update(<InjectedAuthProvider credentials={account!.credentials}>
      <ModalProvider><LocalConversationSection voice={nextVoice} setVoice={setVoice} /></ModalProvider>
    </InjectedAuthProvider>);
    // The imported chat is now the engine the picker shows.
    expect(findEngine(screen)?.props.value).toMatchObject({ agentTarget: { kind: 'agent', identity: declaration.identity },
      modelSelection: { ref: { agentTargetKey, providerConnectionId: 'voice-openai-compatible-chat', modelId: 'qwen-chat' } } });
  });

  it('shows a configured Provider chat as the engine and keeps the shared Voice agent controls', async () => {
    const chat = { agentTargetKey: 'agent:happier.agent.opencode/opencode',
      providerConnectionId: ProviderConnectionIdSchema.parse('voice-openai-compatible-chat'), modelId: 'provider-chat-model' };
    const voice = createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'agent', agentId: 'opencode', chatModelSource: 'custom', chatModelId: 'ignored-chat-model',
      providerChat: { status: 'configured', chat, commit: { ...chat, modelId: 'provider-commit-model' } },
    } });
    const screen = await renderThink(voice);
    expect(findEngine(screen)?.props.value).toMatchObject({ agentTarget: agentTarget('happier.agent.opencode', 'opencode'),
      modelSelection: { ref: chat } });
    expect(findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.itMayTitle'))).not.toBeNull();
    openAdvancedAgent(screen);
    expect(screen.findRowByTitle(t('settingsVoice.local.conversation.commitIsolation.title'))).toBeTruthy();
    expect(screen.findRowByTitle(t('settingsVoice.local.mediatorIdleTtl'))).toBeTruthy();
  });

  it('does not probe a substitute Agent for a Voice agent that still follows the session', async () => {
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'session', agentId: 'codex', machineTargetMode: 'fixed', machineTargetId: 'machine-1',
      chatModelSource: 'custom', chatModelId: 'saved-model', commitModelSource: 'custom', commitModelId: 'saved-commit',
    } }));
    await flushHookEffects({ cycles: 1, turns: 6, frames: 1 });
    expect(findEngine(screen)?.props.value.agentTarget).toBeUndefined();
    expect(capabilitiesInvoke.mock.calls.filter(([, request]) => request.method === 'probeModels')).toEqual([]);
    openAdvancedAgent(screen);
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.local.conversation.commitModelId.title'))?.props.selectedId)
      .toBe('saved-commit');
  });

  it('preflights the custom commit model on the fixed Voice machine', async () => {
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'agent', agentId: 'codex', machineTargetMode: 'fixed', machineTargetId: 'machine-1',
      commitModelSource: 'custom', commitModelId: 'codex-dynamic-1',
    } }));
    openAdvancedAgent(screen);
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.local.conversation.commitModelId.title'))).not.toBeNull();
    await capabilitiesCompleted.promise;
    expect(capabilitiesInvoke.mock.calls.map(([machineId]) => machineId)).toEqual(['machine-1']);
  });

  it.each(['ready', 'incomplete'] as const)('uses %s exact destination facts for Voice memory resume availability', async (status) => {
    const definition = AcpBackendDefinitionV1Schema.parse({ id: 'claude', name: 'configured-claude', title: 'Configured Claude',
      launch: { kind: 'command' as const, command: 'review', args: [] }, capabilities: { supportsLoadSession: true }, createdAt: 1, updatedAt: 1 });
    rowDefinitions = status === 'ready' ? [definition] : [definition, { id: 'malformed-neighbor' }];
    const scope = { serverId: account!.serverId, accountId: 'voice-account' };
    await refreshAcpCatalog(scope);
    expect(getAcpCatalogSnapshot(scope)?.catalog.status).toBe(status === 'ready' ? 'ready' : 'partial');
    const { VoiceAgentMemorySection } = await import('./VoiceAgentMemorySection');
    const voice = createLocalConversationVoice({ agent: { agentSource: 'agent', agentId: 'claude',
      agentTargetKey: 'backend:claude:configured:claude', transcript: { persistenceMode: 'persistent' } } });
    expect(readLocalConversationVoiceSettings(voice).agent).toMatchObject({
      agentSource: 'agent', agentId: 'claude', agentTargetKey: 'backend:claude:configured:claude', resumabilityMode: 'replay',
    });
    const screen = await renderSettingsView(<VoiceAgentMemorySection voice={voice} setVoice={vi.fn()} />);
    const restore = screen.findAll((node) => node.props?.testIDPrefix === 'settings.voice.memory.restore')[0];
    const resume = restore?.props.options.find((option: { id: string }) => option.id === 'provider_resume');
    expect(resume).toBeDefined();
    if (status === 'ready') expect(resume?.unavailableReason).toBeUndefined();
    else expect(typeof resume?.unavailableReason).toBe('string');
  });

  it('draws the Hands-free timing rows only while Hands-free is on', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const timingFields = (screen: Awaited<ReturnType<typeof renderSettingsView>>) => screen.findAll((node) => typeof node.props.fieldTestID === 'string'
      && /handsFree\.(silenceMs|minSpeechMs)\.field$/u.test(node.props.fieldTestID));
    const off = await renderSettingsView(<LocalConversationSection
      voice={createLocalConversationVoice({ handsFree: { ...defaults.handsFree, enabled: false } })} setVoice={() => {}} />);
    expect(timingFields(off)).toHaveLength(0);
    const on = await renderSettingsView(<LocalConversationSection
      voice={createLocalConversationVoice({ handsFree: { ...defaults.handsFree, enabled: true } })} setVoice={() => {}} />);
    expect(timingFields(on).length).toBeGreaterThan(0);
  });

  it('shows Hear timing in seconds but saves milliseconds through the existing owner', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn();
    const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = createLocalConversationVoice({ handsFree: {
      ...defaults.handsFree, enabled: true, endpointing: { silenceMs: 800, minSpeechMs: 300 },
    } });
    const screen = await renderSettingsView(<LocalConversationSection voice={voice} setVoice={setVoice} />);
    const silence = screen.findAll((node) => node.props.fieldTestID === 'settings.voice.local.handsFree.silenceMs.field')[0]!;
    expect(silence.props.value).toBe('0.8');
    act(() => silence.props.onCommit('0.45'));
    const withSilence = voiceSettingsParse(JSON.parse(JSON.stringify(setVoice.mock.calls[0]![0])));
    await screen.update(<LocalConversationSection voice={withSilence} setVoice={setVoice} />);
    const minimum = screen.findAll((node) => node.props.fieldTestID === 'settings.voice.local.handsFree.minSpeechMs.field')[0]!;
    act(() => minimum.props.onCommit('0.12'));
    const reopened = voiceSettingsParse(JSON.parse(JSON.stringify(setVoice.mock.calls[1]![0])));
    expect(readLocalConversationVoiceSettings(reopened).handsFree.endpointing).toEqual({ silenceMs: 450, minSpeechMs: 120 });
  });

  it('offers hands-free for every endpoint-driven recognizer and keeps it visible, locked, for a batch recognizer', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const handsFreeTitle = t('settingsVoice.local.conversation.handsFree.enableTitle');
    const neural = await renderSettingsView(<LocalConversationSection
      voice={createLocalConversationVoice({ stt: { ...defaults.stt, provider: 'local_neural' } })} setVoice={() => {}} />);
    expect(neural.findRowByTitle(handsFreeTitle)?.props.rightElement?.props.disabled).not.toBe(true);
    const batch = await renderSettingsView(<LocalConversationSection
      voice={createLocalConversationVoice({ stt: { ...defaults.stt, provider: 'happier.voice.openai-compat/stt' } })} setVoice={() => {}} />);
    const batchRow = batch.findRowByTitle(handsFreeTitle);
    expect(batchRow?.props.rightElement?.props.disabled).toBe(true);
    expect(typeof batchRow?.props.subtitle).toBe('string');
  });

  it('offers interrupting by speaking only for a recognizer that hears the person while Voice speaks', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const row = async (stt: typeof defaults.stt) => {
      const voice = createLocalConversationVoice({ stt, tts: { ...defaults.tts, bargeInEnabled: true } });
      const screen = await renderSettingsView(<LocalConversationSection voice={voice} setVoice={() => {}} />);
      return screen.findRowByTitle(t('settingsVoice.pages.conversations.interruptTitle'));
    };
    const live = await row({ ...defaults.stt, provider: 'local_neural' });
    expect(live?.props.rightElement?.props).toMatchObject({ value: true });
    expect(live?.props.rightElement?.props.disabled).not.toBe(true);
    const batch = await row({ ...defaults.stt, provider: 'happier.voice.openai-compat/stt' });
    expect(batch?.props.rightElement?.props).toMatchObject({ value: false, disabled: true });
    expect(batch?.props.subtitle).toBe(t('settingsVoice.pages.conversations.interruptUnsupported'));
  });

  it.each(['permissionIntent', 'idleTtlSeconds', 'commitModelId'] as const)(
    'reveals the real %s row without changing settings', async (id) => {
      const LocalConversationSection = await loadLocalConversationSection();
      const setVoice = vi.fn();
      const voice = createLocalConversationVoice({ conversationMode: 'agent', agent: {
        agentSource: 'agent', commitModelSource: 'custom', commitModelId: 'unlisted-commit',
      } });
      const render = () => <LocalConversationSection voice={voice} setVoice={setVoice} />;
      const screen = await renderSettingsView(render());
      const setting = VOICE_CONVERSATIONS_SETTINGS.settings[id];
      routeParams.value = { setting: setting.anchor };
      await act(async () => screen.update(render()));
      await flushHookEffects({ cycles: 1, turns: 4, frames: 1 });
      expect(screen.findAllByProps({ nativeID: `setting-${setting.anchor}` }).length).toBeGreaterThan(0);
      expect(screen.findAllByProps({ testID: `setting-reveal.${setting.anchor}` }).length).toBeGreaterThan(0);
      if (id !== 'permissionIntent') {
        expect(screen.findAll((node) => node.props.testID === 'settings.voice.local.advancedAgent'
          && node.props.expanded === true).length).toBeGreaterThan(0);
      }
      if (id === 'commitModelId') {
        expect(screen.findAll((node) => node.props.fieldTestID === 'settings.voice.local.commitModelId.custom.field')[0]?.props.value).toBe('unlisted-commit');
      }
      expect(setVoice).not.toHaveBeenCalled();
    },
  );

  it.each([
    { id: 'agentSource', overrides: { conversationMode: 'direct_session' } },
    { id: 'commitModelId', overrides: { conversationMode: 'agent', agent: { agentSource: 'agent', commitModelSource: 'chat' } } },
    { id: 'transcriptDelivery', overrides: { conversationMode: 'agent', agent: { agentSource: 'agent' } } },
    { id: 'silenceMs', overrides: { handsFree: { ...readLocalConversationVoiceSettings(voiceSettingsDefaults).handsFree, enabled: false } } },
    { id: 'ttsVoiceId', overrides: { tts: { ...readLocalConversationVoiceSettings(voiceSettingsDefaults).tts, provider: 'device' } } },
  ] satisfies readonly { id: keyof typeof VOICE_CONVERSATIONS_SETTINGS.settings; overrides: LocalConversationAdapterOverrides }[])(
    'explains a hidden $id at its rendered owner when search requests it', async ({ id, overrides }) => {
      const LocalConversationSection = await loadLocalConversationSection();
      const setting = VOICE_CONVERSATIONS_SETTINGS.settings[id];
      routeParams.value = { setting: setting.anchor };
      const screen = await renderSettingsView(<LocalConversationSection voice={createLocalConversationVoice(overrides)} setVoice={() => {}} />);
      await flushHookEffects({ cycles: 1, turns: 4, frames: 1 });
      expect(screen.findAllHostsByTestId('settings.voice.searchPrerequisite')).toHaveLength(1);
      expect(screen.findRowByTitle(t(setting.titleKey))?.props.subtitle).toEqual(expect.any(String));
      expect(screen.findAll((node) => typeof node.type === 'string' && node.props.nativeID === `setting-${setting.anchor}`)).toHaveLength(1);
    },
  );

  it('reveals the device recognition language and hears in that language after reopening', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn();
    const settings = VOICE_CONVERSATIONS_SETTINGS.settings;
    routeParams.value = { setting: settings.sttLanguage.anchor };
    const voice = createLocalConversationVoice({ stt: {
      ...readLocalConversationVoiceSettings(voiceSettingsDefaults).stt, provider: 'device',
    } });
    const screen = await renderSettingsView(<LocalConversationSection voice={voice} setVoice={setVoice} />);
    const languagePicker = screen.findAll((node) => node.type === DropdownMenu
      && node.props.itemTrigger?.title === t(settings.sttLanguage.titleKey))[0];
    expect(languagePicker?.props.items).toContainEqual(expect.objectContaining({ id: 'fr' }));
    act(() => languagePicker?.props.onSelect('fr'));
    const reopened = voiceSettingsParse(JSON.parse(JSON.stringify(setVoice.mock.calls[0]![0])));
    expect(resolveLocalVoiceRecognitionLanguage({ voice: reopened }, 'conversation')).toBe('fr');
    expect(resolveLocalVoiceRecognitionLanguage({ voice: reopened }, 'dictation')).toBeNull();
    expect(reopened.assistantLanguage).toBe(voice.assistantLanguage);
  });

  it('reveals the requested custom Agent editor without changing the selected Agent, and commits exact facts', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn();
    const voice = createLocalConversationVoice({ conversationMode: 'agent', agent: {
      agentSource: 'agent', agentId: 'com.acme.voice.agent', agentTargetKey: 'agent:com.acme.voice/agent',
      agentIdentity: { pluginId: 'com.acme.voice', localId: 'agent' },
    } });
    const render = () => <LocalConversationSection voice={voice} setVoice={setVoice} />;
    const screen = await renderSettingsView(render());
    expect(screen.findAll((node) => node.props.fieldTestID === 'settings.voice.local.agentId.custom.field')).toHaveLength(0);
    routeParams.value = { setting: VOICE_CONVERSATIONS_SETTINGS.settings.customAgent.anchor };
    await act(async () => screen.update(render()));
    await flushHookEffects({ cycles: 1, turns: 4, frames: 1 });
    const field = () => screen.findAll((node) => node.props.fieldTestID === 'settings.voice.local.agentId.custom.field')[0];
    expect(field()?.props.value).toBe('com.acme.voice.agent');
    expect(setVoice).not.toHaveBeenCalled();
    // The same id again changes nothing; a new id drops the catalog identity it no longer names.
    act(() => { field()!.props.onCommit('  com.acme.voice.agent  '); });
    expect(setVoice).not.toHaveBeenCalled();
    act(() => { field()!.props.onCommit('codex'); });
    const selection = readLocalConversationVoiceSettings(setVoice.mock.calls[0]?.[0]).agent;
    expect(selection).toMatchObject({ agentId: 'codex', agentTargetKey: null, agentIdentity: null });
    await expect(resolveVoiceConfiguredAgentTarget({ machineId: 'machine-1', selection })).resolves.toMatchObject({
      ok: true, agentId: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
    });
  });

  it('refuses an unavailable Agent choice, preserves it, and allows leaving or enabling it', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    storage.getState().applySettingsLocal({ featureToggles: { 'voice.agent': false, 'execution.runs': true } });
    const setVoice = vi.fn();
    const voice = createLocalConversationVoice({ conversationMode: 'direct_session' });
    const screen = await renderThink(voice, setVoice);
    const choice = () => findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'));
    const unavailableAgent = choice()?.props.options.find((option: { id: string }) => option.id === 'agent');
    expect(unavailableAgent.unavailableReason ?? unavailableAgent.disabled).toBeTruthy();
    act(() => choice()?.props.onChange('agent'));
    expect(setVoice).not.toHaveBeenCalled();
    const stored = createLocalConversationVoice({ conversationMode: 'agent' });
    await act(async () => screen.update(<LocalConversationSection voice={stored} setVoice={setVoice} />));
    expect(choice()?.props.value).toBe('agent');
    act(() => choice()?.props.onChange('direct_session'));
    expect(readLocalConversationVoiceSettings(setVoice.mock.calls[0]?.[0]).conversationMode).toBe('direct_session');
    setVoice.mockClear();
    await act(async () => storage.getState().applySettingsLocal({ featureToggles: { 'voice.agent': true, 'execution.runs': true } }));
    await act(async () => screen.update(<LocalConversationSection voice={voice} setVoice={setVoice} />));
    expect(choice()?.props.options.find((option: { id: string }) => option.id === 'agent').unavailableReason).toBeUndefined();
    act(() => choice()?.props.onChange('agent'));
    expect(readLocalConversationVoiceSettings(setVoice.mock.calls[0]?.[0]).conversationMode).toBe('agent');
  });

  it('says once why a Voice agent is unavailable, beside the action that turns it on, and hides its rows', async () => {
    storage.getState().applySettingsLocal({ featureToggles: { 'voice.agent': false, 'execution.runs': true } });
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'codex' } }));
    expect(screen.findByTestId('settings.voice.local.turnOnVoiceAgent')).toBeTruthy();
    const reason = screen.findAll((node) => node.props?.title === t('settingsFeatures.expVoiceAgent') && typeof node.props?.subtitle === 'string')[0]?.props.subtitle as string;
    expect(reason).toBeTruthy();
    expect(screen.tree.findAll((node) => typeof node.type === 'string'
      && node.children.some((child) => typeof child === 'string' && child.includes(reason)))).toHaveLength(1);
    expect(findSegmentedChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'))
      ?.props.options.find((option: { id: string }) => option.id === 'agent')?.disabled).toBe(true);
    expect(findEngine(screen)).toBeNull();
    expect(findSegmentedChoiceByTitle(screen, t(VOICE_CONVERSATIONS_SETTINGS.settings.permissionIntent.titleKey))).toBeNull();
    expect(screen.findAll((node) => node.props?.testID === 'settings.voice.local.advancedAgent')).toHaveLength(0);
    // The fix lives in Features: the prerequisite row leads there (a destination, not an operation).
    act(() => screen.pressByTestId('settings.voice.local.turnOnVoiceAgent'));
    expect(routerSpies.value?.push).toHaveBeenCalledWith('/settings/features');
  });

  it('names every rendered switch and isolates actionable row controls from row activation', async () => {
    const LocalConversationSection = await loadLocalConversationSection();
    const setVoice = vi.fn();
    const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = createLocalConversationVoice({ conversationMode: 'agent', stt: { ...defaults.stt, provider: 'device' },
      agent: { agentSource: 'agent', stayInVoiceHome: true, teleportEnabled: false, commitIsolation: true } });
    const screen = await renderSettingsView(<LocalConversationSection voice={voice} setVoice={setVoice} />);
    const handsFree = t('settingsVoice.local.conversation.handsFree.enableTitle');
    expect(screen.findRowByTitle(handsFree)?.props.rightElement?.props?.accessibilityLabel).toBe(handsFree);
    await chooseStage(screen, 'think');
    openAdvancedAgent(screen);
    for (const title of [
      t('settingsVoice.local.conversation.prewarm.title'),
      t('settingsVoice.local.conversation.agentMachine.stayInVoiceHomeTitle'),
      t('settingsVoice.local.conversation.agentMachine.allowTeleportTitle'),
      t('settingsVoice.local.conversation.commitIsolation.title'),
      t('settingsVoice.local.conversation.streaming.enableTitle'),
      t('settingsVoice.local.conversation.streaming.enableTtsTitle'),
    ]) {
      expect(screen.findRowByTitle(title)?.props.rightElement?.props?.accessibilityLabel, title).toBe(title);
    }
    for (const title of [
      t('settingsVoice.local.conversation.agentMachine.stayInVoiceHomeTitle'),
      t('settingsVoice.local.conversation.agentMachine.allowTeleportTitle'),
      t('settingsVoice.local.conversation.commitIsolation.title'),
    ]) {
      const row = screen.findRowByTitle(title);
      if (!row) throw new Error(`Expected actionable switch row "${title}"`);
      expect(row.props.rightElementOutsidePressable).toBe(true);
      setVoice.mockClear();
      act(() => row.props.onPress());
      expect(setVoice).toHaveBeenCalledTimes(1);
      setVoice.mockClear();
      act(() => row.props.rightElement.props.onValueChange(!row.props.rightElement.props.value));
      expect(setVoice).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves the conversation lifetime choice to Conversations, keeping Replies in Think', async () => {
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', rootSessionPolicy: 'continue' } }));
    expect(findSegmentedChoiceByTitle(screen, t(VOICE_CONVERSATIONS_SETTINGS.settings.verbosity.titleKey))).not.toBeNull();
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.local.conversation.rootSessionPolicy.title'))).toBeNull();
  });

  it('offers the conversation lifetime choice in Conversations for an executable Voice and saves the picked one', async () => {
    const { VoiceConversationStartSection } = await import('./VoiceConversationStartSection');
    const setVoice = vi.fn();
    const screen = await renderSettingsView(<VoiceConversationStartSection setVoice={setVoice}
      voice={createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', rootSessionPolicy: 'continue' } })} />);
    const policy = findDropdownByItemTriggerTitle(screen, t('settingsVoice.local.conversation.rootSessionPolicy.title'));
    expect(policy).not.toBeNull();
    expect(policy?.props.selectedId).toBe('continue');
    expect(policy?.props.items.map((item: DropdownMenuItem) => item.id)).toEqual(['continue', 'new']);
    act(() => policy?.props.onSelect('new'));
    expect(setVoice).toHaveBeenCalledTimes(1);
    expect(readLocalConversationVoiceSettings(setVoice.mock.calls[0]![0]).agent.rootSessionPolicy).toBe('new');
  });

  it('offers no conversation lifetime choice when Voice talks straight to the session', async () => {
    const { VoiceConversationStartSection } = await import('./VoiceConversationStartSection');
    const screen = await renderSettingsView(<VoiceConversationStartSection setVoice={vi.fn()}
      voice={createLocalConversationVoice({ conversationMode: 'direct_session' })} />);
    expect(findDropdownByItemTriggerTitle(screen, t('settingsVoice.local.conversation.rootSessionPolicy.title'))).toBeNull();
  });

  it('does not expose the retired Voice-owned Chat endpoint or credential controls', async () => {
    const screen = await renderThink(createLocalConversationVoice({ conversationMode: 'agent' }));
    const ItemComponent = Reflect.get(Item, 'type') ?? Item;
    expect(screen.findAll((node) => node.type === ItemComponent && node.props?.title === t('settingsVoice.local.chatBaseUrl'))).toHaveLength(0);
    expect(screen.findAll((node) => node.type === ItemComponent && node.props?.title === t('settingsVoice.local.chatApiKey'))).toHaveLength(0);
  });

  it('renders only while Your own stack is the stored service and survives leaving it', async () => {
    platformOsMock.value = 'web';
    const LocalConversationSection = await loadLocalConversationSection();
    const localVoice = createLocalConversationVoice({ conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'codex' } });
    const screen = await renderSettingsView(<LocalConversationSection voice={localVoice} setVoice={() => {}} />);
    expect(screen.findAllHostsByTestId('settings.voice.local.stack')).toHaveLength(1);
    await chooseStage(screen, 'think');
    await expect(screen.update(<LocalConversationSection voice={withProvider(localVoice, 'happier.voice.elevenlabs/realtime-elevenlabs')}
      setVoice={() => {}} />)).resolves.toBeUndefined();
    expect(screen.findAllHostsByTestId('settings.voice.local.stack')).toHaveLength(0);
    expect(findChoiceByTitle(screen, t('settingsVoice.pages.conversations.talkToTitle'))).toBeFalsy();
  });
});
