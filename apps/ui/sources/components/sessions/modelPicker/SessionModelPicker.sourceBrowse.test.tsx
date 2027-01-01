import { serializeModelVisibilityRefV1 } from '@happier-dev/protocol/providers/selection/v1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionInvocationTransportKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { ConnectedAccountSessionModelRefV2Schema } from '@happier-dev/protocol/providers/selection/v2';

import { renderHook, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import {
  createProviderConnectionViewFixture,
  createProviderConnectionsDescribeFixture,
  createProviderModelProjectionFixture,
  createProviderModelProjectionGroupFixture,
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
  installBundledProviderDeclarationsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';
import { t } from '@/text';
import { encodeBase64 } from '@/encryption/base64';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { sessionModelPickerValueFromRef, sessionModelSelectionKey } from './sessionModelSelectionKey';
import type { SessionModelSourceBrowseHandoff } from './SessionModelSourceBrowseHandoff';
import type { ConnectedServicesServiceBinding } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';

const { describeProviderModels, projectionRequests } = vi.hoisted(() => ({
  describeProviderModels: vi.fn(),
  projectionRequests: [] as Readonly<{
    serverId: string | null;
    payload: unknown;
  }>[],
}));
// Substitute only Socket delivery; Account admission and neighboring registry
// requests retain their real owners and canonical boundary responses.
const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);

const AGENT = 'agent:happier.agent.codex/codex';
const CUSTOM_PROVIDER_MACHINE = '6a37defb-c9fd-46bd-8b59-5a341cf630a9';
const GATEWAY = ProviderConnectionIdSchema.parse('pc_gateway');
const account = createProviderSettingsAccountHarness();
const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
let serverId = '';

function gatewayRow(modelId: string, name: string) {
  return {
    ref: { agentTargetKey: AGENT, providerConnectionId: GATEWAY, modelId },
    descriptor: { id: modelId, name },
    sources: { manual: false, static: true, probe: false },
    confidence: 'verified_static',
    compatibility: {
      result: {
        status: 'verified',
        selectedProtocol: 'openai-responses',
        evidence: {
          sourceUrls: ['https://example.test'],
          verifiedAt: '2026-10-09',
        },
      },
      compatibilityFingerprint: 'compatibility:v1:gateway',
      confirmed: true,
    },
    endpointHealth: 'available',
    catalog: { stale: false },
    loadState: 'unknown',
    visibility: 'visible',
  };
}

const { SessionModelPicker } = await import('./SessionModelPicker');
const { useObservedMachineAgents } = await import('@/agents/machineAgents/useMachineAgents');
const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { useNewSessionAgentAuthoringOptionsState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionAgentAuthoringOptionsState');
const { useNewSessionAgentPickerEngineSelectionState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionAgentPickerEngineSelectionState');
const { useNewSessionBackendTargetState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionBackendTargetState');
const { buildNewSessionAgentPickerOptionInteractions } = await import('@/components/sessions/new/hooks/screenModel/buildNewSessionAgentPickerOptionInteractions');
const { AgentInputChipPickerPanel } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPanel');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { formatBackendTargetKeyV2 } = await import('@/agents/backendCatalog/backendTargetKeyV2');
const { useProviderModelProjection } = await import('@/providers/hooks/useProviderModelProjection');
const { Modal } = await import('@/modal');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { SessionModelSourceBrowseHandoffContext } = await import('./SessionModelSourceBrowseHandoff');
const { NewSessionConnectedServicesSelectionContent } = await import('@/components/sessions/new/components/NewSessionConnectedServicesSelectionContent');
await loadSyncSingletonForTests();

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
  describeProviderModels.mockReset();
  projectionRequests.length = 0;
});
beforeEach(async () => {
  rpc.state.machines.push(createMachineFixture({ id: CUSTOM_PROVIDER_MACHINE, activeAt: Date.now() }));
  installBundledProviderDeclarationsRpcBoundary(rpc);
  rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request => {
    projectionRequests.push(request);
    return describeProviderModels(request.payload);
  });
  serverId = (
    await account.restore({ waivedActions: ['providers.models.refresh'] })
  ).serverId;
});

const somebodyElsesMachine = () => ({ isShared: true, installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'),
  access: { custodian: { accountId: 'picker-owner', displayName: 'Machine owner' },
    role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } });

/** "Add provider" needs a Home whose identity is known. */
async function restoreIdentifiedHome(isShared = false) {
  await account.reset();
  const machine = createMachineFixture({ id: CUSTOM_PROVIDER_MACHINE, activeAt: Date.now(),
    ...(isShared ? somebodyElsesMachine() : {}) });
  rpc.state.machines.splice(0, rpc.state.machines.length, machine);
  serverId = (await account.restore({ machines: [machine], waivedActions: ['providers.models.refresh'], serverIdentityId: 'srv_provider_source_browse' })).serverId;
}

/** The Machine's own answer about this Agent, where the open picker reads it. */
function publishAgentSignIn(signIn: MachineAgentInventoryItem['signIn'], ownConnection?: string) {
  const token = account.home.findByServerUrl('https://provider-settings-account.test')!.token!;
  const accountId = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64').toString()).sub as string;
  machineAgentInventoryStore.publish(serverAccountScopedResourceKey({ serverId, accountId }, 'machine-agents', CUSTOM_PROVIDER_MACHINE), {
    status: 'ready', lastCheckedAt: 1, items: [{ agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null,
      update: { supported: false, command: null }, signIn, platform: { supported: true },
      install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] }],
    // The person's own connection that can start this Agent.
    ...(ownConnection ? { credentialSelectionsByAgentId: { codex: { credentialBindings: { v: 2 as const, bindingsByServiceId: {} },
      readOwnConnection: () => ({ label: ownConnection }) } } } : {}),
  });
}
const signInOrderPicker = () => <SessionModelPicker multiColumn agentTargetKey={AGENT}
  declarationContext={{ kind: 'account' }} nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
  providerGroups={[createProviderModelProjectionGroupFixture({ connectionId: GATEWAY, rows: [gatewayRow('gateway-model', 'Gateway model')] })]}
  providerProjectionAuthoritative selected={null} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} onSelect={() => {}} />;
const listedModels = (screen: Awaited<ReturnType<typeof renderScreen>>): string[] => screen.findByType(SelectionList)
  .props.rootStep.sections.flatMap((section: { options: { label: string }[] }) => section.options.map(option => option.label));

describe('SessionModelPicker source browsing', () => {
  it.each([
    { name: 'signed out', signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, first: 'Gateway model' },
    { name: 'signed out, but startable through an own connection', signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
      ownConnection: 'Gateway', first: 'Gateway model' },
    { name: 'signed in', signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, first: 'GPT-6.1 Sol' },
    { name: 'not known', signIn: { status: 'unknown', loginSupport: 'login_terminal' }, first: 'GPT-6.1 Sol' },
    { name: 'signed out without needing a sign-in', signIn: { status: 'signedOut', loginSupport: 'login_terminal', required: false }, first: 'GPT-6.1 Sol' },
  ] as const)('opens on usable sources only for an Agent known to need its sign-in ($name)', async ({ signIn, first, ...known }) => {
    publishAgentSignIn(signIn, 'ownConnection' in known ? known.ownConnection : undefined);
    // The composer around the picker already reads this Machine's Agents.
    const composer = await renderHook(() => useObservedMachineAgents({ serverId, machineId: CUSTOM_PROVIDER_MACHINE }));
    await waitForHomeGovernance(() => expect(composer.getCurrent().agents).toHaveLength(1));
    if ('ownConnection' in known) expect(composer.getCurrent().agents[0]?.state).toBe('ready');
    const screen = await renderScreen(signInOrderPicker());
    await flushHookEffects();
    expect(listedModels(screen)[0]).toBe(first);
    expect([...listedModels(screen)].sort()).toEqual(['GPT-6.1 Sol', 'Gateway model']);
  });

  it('keeps the drawn order when the sign-in answer arrives while the list is open, and takes it on the next opening', async () => {
    publishAgentSignIn({ status: 'unknown', loginSupport: 'login_terminal' });
    const screen = await renderScreen(signInOrderPicker());
    await flushHookEffects();
    expect(listedModels(screen)).toEqual(['GPT-6.1 Sol', 'Gateway model']);
    await act(async () => publishAgentSignIn({ status: 'signedOut', loginSupport: 'login_terminal' }));
    await flushHookEffects();
    expect(listedModels(screen)).toEqual(['GPT-6.1 Sol', 'Gateway model']);
    await screen.unmount();
    const reopened = await renderScreen(signInOrderPicker());
    await waitForHomeGovernance(() => expect(listedModels(reopened)).toEqual(['Gateway model', 'GPT-6.1 Sol']));
  });

  it('uses the projected name for the selected source and reads connections for an unnamed failure', async () => {
    const row = gatewayRow('gateway-model', 'Gateway model');
    const group = createProviderModelProjectionGroupFixture({ connectionId: GATEWAY,
      providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom', rows: [row] });
    const unnamedFailure = ProviderConnectionIdSchema.parse('pc_unavailable');
    const picker = (includeFailure: boolean) => <SessionModelPicker agentTargetKey={AGENT}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[group]} providerProjectionAuthoritative
      selected={row.ref} onSelect={() => {}} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }}
      projectionFailures={includeFailure ? [{ connectionId: unnamedFailure,
        error: createProviderErrorV1('provider_connection_not_found', { connectionId: unnamedFailure }) }] : undefined} />;
    const broadDescribeCount = () => rpc.state.requests.filter(request => request.machineId === CUSTOM_PROVIDER_MACHINE
      && request.method === RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE
      && !(request.payload as { connectionId?: string }).connectionId).length;
    const screen = await renderScreen(picker(false));
    await waitForHomeGovernance(() => expect(screen.findByTestId('model-picker-runs-through:value')).not.toBeNull());
    await flushHookEffects();
    const describesWithProjectedName = broadDescribeCount();
    expect(screen.findByTestId('model-picker-runs-through:value')?.props.children).toBe('Gateway · Work');
    await screen.update(picker(true));
    await waitForHomeGovernance(() => expect(broadDescribeCount()).toBe(1));
    expect(describesWithProjectedName).toBe(0);
  });

  it('offers the quota read only for the selected shared Connected Service source', async () => {
    const selection = { kind: 'team_credential_provider_model' as const, teamId: 'team-a', resourceId: 'shared-source',
      expectedResourceRevision: 1, deliveryMode: 'brokered' as const, agentTargetKey: AGENT, modelId: 'shared-model' };
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id: selection.resourceId, teamId: selection.teamId, displayName: null, resourceRevision: 1,
      readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
      directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
      sourcePresentation: { kind: 'connected_service', service: { pluginId: 'test.connected-account', localId: 'subscription' } },
      providerModels: [{ selection, descriptor: { id: selection.modelId, name: 'Shared model' },
        application: { agentTargetKey: AGENT, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
          endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
        sourceRevision: 'present', availability: 'available' }],
    });
    const picker = (selected: typeof selection | null) => <SessionModelPicker agentTargetKey={AGENT}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
      teamCredentialResources={[resource]} selected={null} selectedTeamCredentialModel={selected}
      onSelect={() => {}} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} />;
    const screen = await renderScreen(picker(selection));
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-credential-remaining-quota')).not.toBeNull());
    await screen.update(picker(null));
    expect(screen.findByTestId('team-credential-remaining-quota')).toBeNull();
  });

  it('returns from a Team-only catalog to native Automatic without browsing a Provider', async () => {
    const selected = { kind: 'team_credential_provider_model' as const, teamId: 'team-a', resourceId: 'shared-source',
      expectedResourceRevision: 1, deliveryMode: 'brokered' as const, agentTargetKey: AGENT, modelId: 'muse-spark-1.3-contributor' };
    const choose = vi.fn();
    const picker = (team: typeof selected | null) => <SessionModelPicker agentTargetKey={AGENT}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
      selected={null} selectedTeamCredentialModel={team} onSelect={choose} showTitle={false} />;
    const screen = await renderScreen(picker(selected));
    expect(screen.findByTestId('model-picker-native-source')).not.toBeNull();
    await screen.pressByTestIdAsync('model-picker-native-source');
    // Native Automatic uses the picker's canonical null selection.
    expect(choose).toHaveBeenCalledWith(null);
    expect(projectionRequests).toHaveLength(0);
    await screen.update(picker(null));
    expect(screen.findByTestId('model-picker-native-source')).toBeNull();
  });

  it('keeps Account picker options stable while unchanged catalog buckets revalidate', async () => {
    const row = gatewayRow('gateway-model', 'Gateway model');
    const group = createProviderModelProjectionGroupFixture({ connectionId: GATEWAY, rows: [row] });
    const accountGateway = ProviderConnectionIdSchema.parse('pc_account_gateway');
    const accountModel = gatewayRow('account-model', 'Account model');
    const accountRef = { ...accountModel.ref, providerConnectionId: accountGateway };
    describeProviderModels.mockResolvedValue(createProviderModelProjectionFixture({ agentTargetKey: AGENT, groups: [
      createProviderModelProjectionGroupFixture({
        connectionId: accountGateway, connectionName: 'Account gateway', rows: [{ ...accountModel, ref: accountRef }],
      }),
    ] }));
    const onSelect = vi.fn();
    const onToggleFavorite = vi.fn();
    const pickerProps = {
      agentTargetKey: AGENT,
      declarationContext: { kind: 'account' },
      nativeModels: [{ value: 'native-model', label: 'Machine model' }],
      providerGroups: [group],
      providerProjectionAuthoritative: true,
      includeProviderConnectedAccounts: true,
      selected: null,
      onSelect,
      onToggleFavorite,
      sourceBrowse: { machineId: CUSTOM_PROVIDER_MACHINE, serverId },
    } as const;
    const favorites = [{ ref: row.ref }];
    const picker = (resolving: boolean, favoriteEntries: readonly { ref: typeof row.ref }[] = favorites) =>
      <SessionModelPicker {...pickerProps} favoriteEntries={favoriteEntries} providerProjectionResolving={resolving} />;

    const screen = await renderScreen(picker(false));
    const optionId = 'model-picker-overlay-option:' + sessionModelSelectionKey(row.ref);
    await waitForHomeGovernance(() => expect(screen.findByTestId(
      'model-picker-overlay-option:' + sessionModelSelectionKey(accountRef),
    )).not.toBeNull());
    const listSections = (): React.ComponentProps<typeof SelectionList>['rootStep']['sections'] =>
      screen.findByType(SelectionList).props.rootStep.sections;
    const settledSections = listSections();

    await screen.update(picker(true));
    expect(listSections()).toBe(settledSections);
    await screen.update(picker(false));
    expect(listSections()).toBe(settledSections);

    await screen.update(picker(false, []));
    expect(listSections().some(section => section.id === 'favorites')).toBe(false);
    await screen.pressByTestIdAsync(optionId);
    expect(onSelect).toHaveBeenCalledWith(row.ref);
  });

  it('moves focus into a hidden Provider pane and returns it to that source when Back replaces the pane', async () => {
    const otherConnectionId = ProviderConnectionIdSchema.parse('pc_other_gateway');
    const hiddenSources = [GATEWAY, otherConnectionId].map(connectionId => ({
      connectionId, providerName: 'Gateway', connectionName: String(connectionId), modelCount: 1,
      connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const,
    }));
    describeProviderModels.mockReturnValue(createProviderModelProjectionFixture({ agentTargetKey: AGENT, groups: [] }));
    const selected = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'native-model' };
    const select = vi.fn();
    const hiddenSourceId = `model-picker-hidden-source:${GATEWAY}`;
    const backId = 'model-picker-source-scope-back';
    const platformFocus = vi.fn();
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={AGENT} declarationContext={{ kind: 'account' }}
      nativeModels={[{ value: selected.modelId, label: 'Machine model' }]}
      providerGroups={[]} providerProjectionAuthoritative hiddenSources={hiddenSources}
      selected={selected} onSelect={select} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} />, {
      createNodeMock: ({ props }) => ({ focus: () => platformFocus(props.testID) }),
    });
    await screen.pressByTestIdAsync(hiddenSourceId);
    expect(platformFocus).toHaveBeenLastCalledWith(backId);
    await screen.pressByTestIdAsync(backId);
    expect(platformFocus).toHaveBeenLastCalledWith(hiddenSourceId);
    expect(select).not.toHaveBeenCalled();
  });

  it.each([true, false])('retains the runner protocol restriction when browsing a hidden Provider (allowed: %s)', async (allowed) => {
    const row = gatewayRow('gateway-model', 'Gateway model');
    describeProviderModels.mockImplementation((payload: { sourceConnectionId?: string }) => ({
      ...createProviderModelProjectionFixture({ agentTargetKey: AGENT, groups: payload.sourceConnectionId
        ? [createProviderModelProjectionGroupFixture({ connectionId: GATEWAY, rows: [row] })] : [] }),
      hiddenSources: payload.sourceConnectionId ? [] : [{ connectionId: GATEWAY,
        providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named',
        connectionDisplayNameMode: 'custom', modelCount: 1 }],
    }));
    const projection = describeProviderModels({});
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={AGENT} declarationContext={{ kind: 'account' }}
      nativeModels={[{ value: 'native-model', label: 'Machine model' }]} providerGroups={[]} providerProjectionAuthoritative
      hiddenSources={projection.hiddenSources} providerProtocols={allowed ? ['openai-responses'] : []}
      selected={null} onSelect={vi.fn()} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} />);
    await screen.pressByTestIdAsync(`model-picker-hidden-source:${GATEWAY}`);
    await waitForHomeGovernance(() => expect(projectionRequests.some(request =>
      (request.payload as { sourceConnectionId?: string }).sourceConnectionId === GATEWAY)).toBe(true));
    await flushHookEffects();
    const option = screen.findByTestId('model-picker-overlay-option:' + sessionModelSelectionKey(row.ref));
    if (allowed) expect(option).not.toBeNull();
    else expect(option).toBeNull();
  });

  it.each([
    ['pi', 'openai-responses'], ['opencode', 'openai-responses'], ['codex', 'openai-responses'], ['claude', 'anthropic'],
  ] as const)('selects a managed Muse model from the CLIProxyAPI purpose for %s', async (agentId, protocol) => {
    const agentTargetKey = `agent:happier.agent.${agentId}/${agentId}`;
    const selected = ConnectedAccountSessionModelRefV2Schema.parse({ source: 'connected_account', agentTargetKey,
      modelId: 'muse-spark-1.3-contributor', endpointTemplateId: `cliproxyapi-${protocol}`,
      purpose: { consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, purpose: 'meta-upstream' },
    });
    const binding = { purpose: selected.purpose, target: { kind: 'account', account: {
      service: { pluginId: 'happier.agent.muse', localId: 'muse-account' }, accountId: 'my-muse',
    } } } as const;
    const row = gatewayRow(selected.modelId, 'Muse Spark');
    describeProviderModels.mockImplementation((payload: { connectedServices?: unknown }) => createProviderModelProjectionFixture({
      agentTargetKey, groups: payload.connectedServices ? [createProviderModelProjectionGroupFixture({
        connectionId: 'connected-source:muse', providerName: 'CLIProxyAPI', connectionName: 'My Muse account',
        connectedAccountTarget: binding.target, rows: [{ ...row, ref: selected, gatewaySlots: [binding],
          compatibility: { ...row.compatibility, result: { ...row.compatibility.result, selectedProtocol: protocol } } }],
      })] : [],
    }));
    const choose = vi.fn();
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={agentTargetKey}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]}
      providerProjectionAuthoritative selected={null} onSelect={choose} includeProviderConnectedAccounts
      sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} />);
    const optionId = `model-picker-overlay-option:${sessionModelSelectionKey(selected)}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(optionId)).not.toBeNull());
    await screen.pressByTestIdAsync(optionId);
    expect(choose).toHaveBeenCalledWith(selected, binding);
  });
  it.each([false, true])('selects the second exact Connected Account when both expose the same model (saved favorite: %s)', async (savedFavorite) => {
    const exact = ConnectedAccountSessionModelRefV2Schema.parse({ source: 'connected_account', agentTargetKey: AGENT,
      modelId: 'openai/gpt-5', endpointTemplateId: 'vercel-responses',
      purpose: { consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' }, purpose: 'model-inference' },
    });
    const accounts = ['personal', 'work'] as const;
    const bindings = accounts.map(accountId => ({ purpose: exact.purpose, target: { kind: 'account', account: {
      service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId,
    } } } as const));
    const groups = accounts.map((name, index) => {
      const binding = bindings[index]!;
      return createProviderModelProjectionGroupFixture({
        connectionId: 'connected-source:vercel-' + name, providerName: 'Vercel AI Gateway', connectionName: 'Vercel ' + name,
        connectionRole: 'named', connectionDisplayNameMode: 'custom',
        connectedAccountTarget: binding.target, rows: [{ ...gatewayRow(exact.modelId, 'Vercel model'), ref: exact, gatewaySlots: [binding] }],
      });
    });
    const choose = vi.fn();
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={AGENT}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={groups}
      favoriteEntries={savedFavorite ? [{ ref: exact, label: 'Saved Gateway favorite' }] : undefined}
      providerProjectionAuthoritative selected={null} onSelect={choose} />);
    const list = screen.findByType(SelectionList);
    const rows = (list.props.rootStep.sections as readonly import("@/components/ui/selectionList").SelectionListSectionDescriptor[])
      .flatMap(section => section.kind === 'static' ? section.options : []);
    const offers = rows.filter(row => row.label === 'Vercel model');
    expect(offers.map(row => row.accessibilityLabel)).toHaveLength(2);
    const work = offers[1];
    await act(async () => list.props.onSelect(work!.id));
    expect(choose).toHaveBeenCalledExactlyOnceWith(exact, bindings[1]);
  });
  it('reselects an unavailable intermediate tuple as the typed Provider-purpose model and binding', async () => {
    const modelId = 'openai/gpt-5';
    const legacy = { agentTargetKey: AGENT, providerConnectionId: ProviderConnectionIdSchema.parse('connected-source:previous-release'), modelId };
    const exact = ConnectedAccountSessionModelRefV2Schema.parse({ source: 'connected_account', agentTargetKey: AGENT, modelId,
      purpose: { consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' }, purpose: 'model-inference' },
      endpointTemplateId: 'vercel-responses',
    });
    const binding = { purpose: exact.purpose, target: { kind: 'account', account: {
      service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'work',
    } } } as const;
    describeProviderModels.mockImplementation((payload: { connectedServices?: unknown }) => createProviderModelProjectionFixture({
      agentTargetKey: AGENT, groups: payload.connectedServices ? [createProviderModelProjectionGroupFixture({
        connectionId: 'connected-source:vercel-work', providerName: 'Vercel AI Gateway', connectionName: 'Vercel work',
        connectedAccountTarget: binding.target,
        rows: [{ ...gatewayRow(modelId, 'Vercel model'), ref: exact, gatewaySlots: [binding] }],
      })] : [],
    }));
    const choose = vi.fn();
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={AGENT}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]}
      providerProjectionAuthoritative selected={legacy} onSelect={choose} includeProviderConnectedAccounts
      sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} />);
    await waitForHomeGovernance(() => {
      expect(screen.findByType(SelectionList).props.selectedOptionId).toBe(sessionModelSelectionKey(legacy));
      expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(exact)}`)).not.toBeNull();
    });
    expect(choose).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(exact)}`);
    expect(choose).toHaveBeenCalledWith(exact, binding);
  });
  it('lists the guest’s saved Provider before dispatching any Machine model discovery', async () => {
    await account.reset();
    const connectionId = ProviderConnectionIdSchema.parse('pc_guest_models');
    const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
      name: 'Guest models', baseUrl: 'https://models.example/v1', requiresApiKey: false });
    const machine = createMachineFixture({ id: CUSTOM_PROVIDER_MACHINE, activeAt: Date.now(), ...somebodyElsesMachine() });
    rpc.state.machines.splice(0, rpc.state.machines.length, machine);
    const guest = await account.restore({ accountId: 'picker-guest', currentAccount: true,
      serverIdentityId: 'srv_provider_guest_picker',
      machines: [machine], catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
        v: 1, id: connectionId, source: { kind: 'custom', template }, role: 'named',
        displayName: 'Guest models', displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1,
      }] } });
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })
      .find(candidate => candidate.backendTargetKey === AGENT);
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const profile = getServerProfileById(guest.serverId);
    const token = profile && account.home.findByServerUrl(profile.serverUrl)?.token;
    if (!entry || !token) throw new Error('Expected the guest New Session fixture');
    const { readProviderCatalogForAction } = await import('@/sync/engine/settings/providerCatalogEngine');
    const catalog = await readProviderCatalogForAction({ serverId: guest.serverId, accountId: guest.accountId });
    expect(catalog).toMatchObject({ status: 'ready', catalog: { connections: [{ id: connectionId }] } });
    const { NewSessionEngineOptionDetail } = await import('../new/components/NewSessionEngineOptionDetail');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}>
      <NewSessionEngineOptionDetail backendTarget={entry.backendTarget}
        selectedMachineId={machine.id} capabilityServerId={guest.serverId} includeProviderConnectedAccounts />
    </InjectedAuthProvider>);

    const projectionAdmission = bindExternalActionExecutionAuthorizationHttpPathV1('providers.models.projection');
    const guestProviderRow = `model-picker-hidden-source:${connectionId}`;
    await waitForHomeGovernance(() => {
      const picker = screen.findByType(SessionModelPicker);
      expect(picker.props.sourceBrowse).toMatchObject({ machineId: machine.id, serverId: guest.serverId });
      const discoveryRequests = account.home.requestsFor(projectionAdmission).length + projectionRequests.length;
      const guestProviderVisible = screen.findByTestId(guestProviderRow) !== null;
      const projectionError = picker.props.projectionError?.code;
      expect({ discoveryRequests, guestProviderVisible, projectionError }).toEqual({
        discoveryRequests: 0, guestProviderVisible: true, projectionError: undefined,
      });
    });
  });

  it('lets the member choose a bundled model on their own Restricted Machine without a saved model', async () => {
    await account.reset();
    const connectionId = ProviderConnectionIdSchema.parse('pc_member_deepseek');
    const machine = createMachineFixture({ id: CUSTOM_PROVIDER_MACHINE, activeAt: Date.now(), accessClass: 'restricted',
      installationId: 'member-restricted-installation', installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'),
      managedMachineRef: { homeId: 'srv_provider_own_restricted', managedId: 'member-container' } });
    rpc.state.machines.splice(0, rpc.state.machines.length, machine);
    let catalog: ProviderConnectionsCatalogV1 = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{
        v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Member DeepSeek', displayNameMode: 'custom',
        deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1,
      }], secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: formatSharedSavedSecretRefV1('member-key') } } },
    };
    const { createAccountProviderActionExecuteV1 } = await import('@happier-dev/protocol/providers/connections/accountProviderActionV1');
    const { readAccountProviderDeclarations } = await import('@/providers/catalog/accountProviderDeclarations');
    const enable = createAccountProviderActionExecuteV1({
      assertCurrent() {},
      readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
      writeCatalog: async update => { catalog = update.catalog; return { status: 'updated' }; },
      readDefinitions: async () => readAccountProviderDeclarations({ kind: 'account' }),
      now: () => 2,
    });
    expect(await enable({ actionId: 'providers.connections.enabled.set', input: {
      action: 'setEnabled', scope: 'machine', enabled: true, machineId: machine.id, connectionId,
    } }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
    { machineId: machine.id, ownRestricted: true })).toMatchObject({
      ok: true, result: { status: 'success', connection: { authorized: true, grants: { machineState: 'valid' } } },
    });
    const member = await account.restore({ accountId: 'picker-member', currentAccount: true,
      serverIdentityId: 'srv_provider_own_restricted', machines: [machine], catalog });

    const agentTargetKey = 'agent:happier.agent.claude/claude';
    const choose = vi.fn();
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={agentTargetKey}
      declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
      selected={null} onSelect={choose} sourceBrowse={{ machineId: machine.id, serverId: member.serverId }}
      hiddenSources={[{ connectionId, providerName: 'DeepSeek', connectionName: 'Member DeepSeek',
        connectionRole: 'named', connectionDisplayNameMode: 'custom', modelCount: 2 }]} />);
    await screen.pressByTestIdAsync(`model-picker-hidden-source:${connectionId}`);
    const ref = { agentTargetKey, providerConnectionId: connectionId, modelId: 'deepseek-v4-pro' };
    const row = `model-picker-overlay-option:${sessionModelSelectionKey(ref)}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    await screen.pressByTestIdAsync(row);
    expect(choose).toHaveBeenCalledWith(ref);
    expect(projectionRequests).toHaveLength(0);
    expect(account.home.requestsFor('/v1/actions/providers.models.projection')).toHaveLength(0);
  });

  it('offers only the encrypted Team member’s enabled Provider models in New Session', async () => {
    await account.reset();
    const connectionId = ProviderConnectionIdSchema.parse('pc_guest_restricted');
    const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
      name: 'Guest models', baseUrl: 'https://models.example/v1', requiresApiKey: false });
    const e2eeSecret = new Uint8Array(32).fill(17);
    const guestMachineKeys = installationKeyPairFixture();
    const machine = createMachineFixture({ id: CUSTOM_PROVIDER_MACHINE, activeAt: Date.now(), installationId: 'restricted-installation',
      ...somebodyElsesMachine(), accessClass: 'restricted',
      managedMachineRef: { homeId: 'srv_provider_restricted_picker', managedId: 'team-container' },
      installationMlDsa65PublicKey: encodeBase64(guestMachineKeys.publicKey, 'base64url') });
    const custodianConnection = ProviderConnectionIdSchema.parse('pc_custodian_models');
    const otherMemberConnection = ProviderConnectionIdSchema.parse('pc_other_member_models');
    describeProviderModels.mockResolvedValue(createProviderModelProjectionFixture({ agentTargetKey: AGENT, groups:
      [custodianConnection, otherMemberConnection].map(id => createProviderModelProjectionGroupFixture({
        connectionId: id, rows: [{ ...gatewayRow('private-model', 'Private model'),
          ref: { agentTargetKey: AGENT, providerConnectionId: id, modelId: 'private-model' } }],
      })),
    }));
    rpc.state.machines.splice(0, rpc.state.machines.length, machine);
    const serverIdentityId = 'srv_provider_restricted_picker';
    const guest = await account.restore({ accountId: 'picker-guest', currentAccount: true, serverIdentityId, e2eeSecret,
      machines: [machine], waivedActions: ['providers.connections.enabled.set'], catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
        v: 1, id: connectionId, source: { kind: 'custom', template }, role: 'named',
        displayName: 'Guest models', displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1,
      }], modelPickerVisibilityByConnectionId: { [connectionId]: true },
      manualModelsByConnectionId: { [connectionId]: [{ id: 'deepseek-guest', name: 'DeepSeek guest', addedAt: 1 }] } } });
    const actionIds = ['providers.models.projection', 'providers.connections.describe', 'providers.connections.enabled.set'] as const;
    for (const actionId of actionIds) {
      account.home.answer(guest.serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'restricted-root',
          installationRecipient: installationRecipientAnswerFixture(guestMachineKeys, 'restricted-installation'), binding: {
          accountId: guest.accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
          machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'picker-owner', restrictedTarget: true,
          accountEncryptionMode: 'e2ee', actionId, requestId: envelope.requestId,
          target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } }) };
      } });
    }
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const run = (actionId: typeof actionIds[number], input: object) => createDefaultActionExecutor().execute(actionId,
      { machineId: machine.id, ...input }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: guest.serverId, expectedAccountId: guest.accountId });
    // Off there until the person turns it on for this computer.
    expect(await run('providers.models.projection', { agentTargetKey: AGENT, sourceConnectionId: connectionId })).toMatchObject({ ok: true,
      result: { groups: [{ authorization: { authorized: false, error: { code: 'provider_not_enabled_on_machine' } } }] } });
    expect(await run('providers.connections.describe', { connectionId })).toMatchObject({ ok: true,
      result: { connections: [{ scope: 'machine', authorized: false, grants: { machineState: 'absent' },
        authorizationError: { code: 'provider_not_enabled_on_machine', connectionId, machineId: machine.id } }] } });
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })
      .find(candidate => candidate.backendTargetKey === AGENT);
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const profile = getServerProfileById(guest.serverId);
    const token = profile && account.home.findByServerUrl(profile.serverUrl)?.token;
    if (!entry || !token) throw new Error('Expected the Team member New Session fixture');
    const { NewSessionEngineOptionDetail } = await import('../new/components/NewSessionEngineOptionDetail');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token, secret: encodeBase64(e2eeSecret, 'base64url') }}>
      <NewSessionEngineOptionDetail backendTarget={entry.backendTarget}
        selectedMachineId={machine.id} capabilityServerId={guest.serverId} includeProviderConnectedAccounts
        selectedModelId="gpt-5.4" />
    </InjectedAuthProvider>);
    const moreSourceId = `model-picker-hidden-source:${connectionId}`;
    const model = { agentTargetKey: AGENT, providerConnectionId: connectionId, modelId: 'deepseek-guest' };
    const row = `model-picker-overlay-option:${sessionModelSelectionKey(model)}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(moreSourceId)).not.toBeNull());
    expect(screen.findByTestId(row)).toBeNull();
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain(t('settingsProviders.errors.notEnabledOnMachineTitle'));
      const enable = screen.findByTestId('provider-error-action:provider_not_enabled_on_machine');
      expect(enable?.props.accessibilityLabel).toBe(t('settingsProviders.errors.actions.enableOnMachine'));
    });
    await screen.pressByTestIdAsync(moreSourceId);
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain(t('settingsProviders.errors.notEnabledOnMachineTitle'));
      expect(screen.getTextContent()).toContain(t('settingsProviders.errors.actions.enableOnMachine'));
    });
    await screen.pressByTestIdAsync('model-picker-source-scope-back');

    const { ExistingSessionModelPicker } = await import('./ExistingSessionModelPicker');
    const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
    function RunningSessionPicker() {
      const currentSelection = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-5.4' };
      const projection = useProviderModelProjection({ enabled: true, machineId: machine.id, serverId: guest.serverId,
        agentTargetKey: AGENT, connectedServices, includeSavedConnections: true, currentSelection });
      return <ExistingSessionModelPicker agentTargetKey={AGENT} backend={entry} canEditFavorites={false}
        sessionAccountScope={{ serverId: guest.serverId, accountId: guest.accountId }}
        connectedServices={connectedServices} includeProviderConnectedAccounts nativeModels={[{ label: 'GPT-5.4', value: 'gpt-5.4' }]}
        providerGroups={projection.data?.groups ?? []} providerProjectionAuthoritative={projection.status === 'success'}
        combinedProjectionRequested={projection.combinedProjectionRequested} projectionFailures={projection.refreshFailures}
        projectionError={projection.error} sourceBrowse={{ machineId: machine.id, serverId: guest.serverId }}
        selected={currentSelection} onSelect={() => {}} />;
    }
    const running = await renderScreen(<InjectedAuthProvider credentials={{ token, secret: encodeBase64(e2eeSecret, 'base64url') }}>
      <RunningSessionPicker />
    </InjectedAuthProvider>);
    await waitForHomeGovernance(() => {
      expect(running.getTextContent()).toContain(t('settingsProviders.errors.notEnabledOnMachineTitle'));
      expect(running.findByTestId('provider-error-action:provider_not_enabled_on_machine')?.props.accessibilityLabel)
        .toBe(t('settingsProviders.errors.actions.enableOnMachine'));
    });
    expect(running.findByTestId(row)).toBeNull();
    await running.unmount();

    expect(await run('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true, connectionId }))
      .toMatchObject({ ok: true, result: { connection: { authorized: true, grants: { machineState: 'valid', enabledMachineIds: [machine.id] } } } });

    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    await act(async () => { await screen.findByType(SessionModelPicker).props.retryProjection(); });
    expect(screen.findByType(SessionModelPicker).props.projectionError).toBeNull();
    expect(screen.findByTestId(row)).not.toBeNull();
    for (const id of [custodianConnection, otherMemberConnection]) {
      const privateModel = { ...model, providerConnectionId: id, modelId: 'private-model' };
      expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(privateModel)}`)).toBeNull();
      expect(screen.findByTestId(`model-picker-hidden-source:${id}`)).toBeNull();
    }
    // None of the three questions was sent on to that computer, so nothing of the person's went with them.
    for (const actionId of actionIds) expect(account.home.requestsFor(`/v1/actions/${actionId}`), actionId).toHaveLength(0);
    expect(projectionRequests).toHaveLength(0);
  });

  it.each([
    { label: 'without a binding', signedIn: false, ownOnline: false, scenario: 'standard' },
    { label: 'with a default Codex binding', signedIn: true, ownOnline: false, scenario: 'standard' },
    { label: 'with a default Codex binding and an online own computer', signedIn: true, ownOnline: true, scenario: 'standard' },
    { label: 'with an unavailable saved catalog', signedIn: true, ownOnline: true, scenario: 'catalog-unavailable' },
    { label: 'through a socket reconnect', signedIn: true, ownOnline: false, scenario: 'reconnect' },
    { label: 'when refreshing saved models alone', signedIn: false, ownOnline: false, scenario: 'saved-only' },
  ])(
    'reads the Full guest picker $label', async ({ signedIn, ownOnline, scenario }) => {
      await account.reset();
      const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: signedIn ? {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'default' },
      } : {} });
      const connectionId = ProviderConnectionIdSchema.parse('pc_guest_full');
      const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
        name: 'Guest models', baseUrl: 'https://models.example/v1', requiresApiKey: false });
      const disabledId = ProviderConnectionIdSchema.parse('pc_guest_disabled');
      const e2eeSecret = new Uint8Array(32).fill(17);
      const keys = installationKeyPairFixture();
      const machine = createMachineFixture({ id: CUSTOM_PROVIDER_MACHINE, activeAt: Date.now(),
        ...somebodyElsesMachine(), accessClass: 'full', installationId: 'full-installation',
        installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url') });
      let catalog: ProviderConnectionsCatalogV1 = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{
        v: 1, id: connectionId, source: { kind: 'custom', template }, role: 'named',
        displayName: 'Guest models', displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1,
      }, {
        v: 1, id: disabledId, source: { kind: 'custom', template }, role: 'named',
        displayName: 'Disabled models', displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1,
      }], modelPickerVisibilityByConnectionId: { [connectionId]: true, [disabledId]: true },
      manualModelsByConnectionId: {
        [connectionId]: [{ id: 'guest-model', name: 'Guest model', addedAt: 1 }],
        [disabledId]: [{ id: 'disabled-model', name: 'Disabled model', addedAt: 1 }],
      } };
      // Persist the grant through the Account action owner before reopening the picker.
      const { createAccountProviderActionExecuteV1 } = await import('@happier-dev/protocol/providers/connections/accountProviderActionV1');
      const { refuseActionOnSessionWithoutRequesterSignInV1 } = await import('@happier-dev/protocol/auth/restrictedMachineCredentialScope');
      const enable = createAccountProviderActionExecuteV1({
        assertCurrent() {},
        readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
        writeCatalog: async update => { catalog = update.catalog; return { status: 'updated' }; },
        readDefinitions: async () => [],
        now: () => 2,
      });
      expect(await enable({ actionId: 'providers.connections.enabled.set', input: {
        action: 'setEnabled', scope: 'machine', enabled: true, machineId: machine.id, connectionId,
      } }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
      { machineId: machine.id, cause: refuseActionOnSessionWithoutRequesterSignInV1().failureCause })).toMatchObject({ ok: true });

      const own = createMachineFixture({ id: '84c20253-d83b-4777-a81d-c624a5439587', activeAt: Date.now() });
      const machines = ownOnline ? [machine, own] : [machine];
      rpc.state.machines.splice(0, rpc.state.machines.length, ...machines);
      const connectedModel = ConnectedAccountSessionModelRefV2Schema.parse({ source: 'connected_account', agentTargetKey: AGENT,
        modelId: 'connected-model', purpose: { consumer: { pluginId: 'happier.provider.openrouter', localId: 'openrouter' }, purpose: 'model-inference' },
        endpointTemplateId: 'responses' });
      const target = { kind: 'account', account: { service: { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' }, accountId: 'default' } } as const;
      if (ownOnline) {
        describeProviderModels.mockImplementation((payload: { includeSavedConnections?: true }) => ({
          ...createProviderModelProjectionFixture({ agentTargetKey: AGENT,
            groups: [createProviderModelProjectionGroupFixture({ connectionId: 'connected-source:responses', providerName: 'OpenRouter',
              connectionName: 'OpenRouter default', connectedAccountTarget: target,
              rows: [{ ...gatewayRow(connectedModel.modelId, 'Connected model'), ref: connectedModel, gatewaySlots: [{ purpose: connectedModel.purpose, target }] }] })] }),
          ...(payload.includeSavedConnections ? { combinedProjection: {
            savedConnections: { status: 'success', groupCount: 0 }, managedSources: { status: 'success' },
          } } : {}),
        }));
        rpc.intercept(RPC_METHODS.CAPABILITIES_INVOKE, request => {
          if (request.machineId !== own.id) throw new Error('Expected the selected account to be probed on its own computer');
          return (request.payload as { method: string }).method === 'probeModels'
            ? { ok: true, result: { agentId: 'codex', source: 'dynamic', supportsFreeform: false,
              availableModels: [{ id: 'signed-in-native', name: 'Signed-in native model' }] } }
            : { ok: false, error: { code: 'unsupported', message: 'No config options' } };
        });
      }
      const serverIdentityId = 'srv_provider_full_picker';
      const sockets: import('socket.io-client').Socket[] = [];
      const guest = await account.restore({ accountId: 'picker-guest', currentAccount: true, serverIdentityId, e2eeSecret,
        machines, catalog,
        ...(scenario === 'reconnect' ? { captureSocket: socket => { sockets.push(socket); } } : {}),
        ...(scenario === 'catalog-unavailable' ? { httpAnswers: {
          [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1]: { status: 503, body: { error: 'unavailable' } },
        } } : {}),
        waivedActions: ['providers.models.refresh', 'agents.models.list', 'agents.config_options.list'] });
      const actionId = 'providers.models.projection';
      const relayPath = `/v1/actions/${actionId}`;
      const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
      for (const actionId of ['providers.models.projection', 'providers.models.refresh'] as const) {
        account.home.answer(guest.serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
          const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'full-root',
            installationRecipient: installationRecipientAnswerFixture(keys, 'full-installation'), binding: {
              accountId: guest.accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
              machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'picker-owner', admittedMachineRole: 'use',
              accountEncryptionMode: 'e2ee', actionId, requestId: envelope.requestId,
              target: envelope.target,
              ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } }) };
        } });
        account.home.answer(guest.serverId, `/v1/actions/${actionId}`, { select: async body => {
          const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          if (!executionAuthorization || !machine.installationId) throw new Error('Expected the Home-admitted projection');
          const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
          const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
          const material = openExternalActionInvocationTransportKeyV1({ authorization: executionAuthorization,
            machineId: machine.id, installationId: machine.installationId, serverIdentityId,
            installationXWing: installationXWingFixture(keys.secretKey) });
          if (!material) throw new Error('Expected the installation-sealed invocation key');
          const input = openExternalActionRequestV2({ envelope: request, binding, material, projectMachineRuntimeDemand:
            projectExternalActionMachineRuntimeDemandV1 })?.input;
          if (actionId === 'providers.models.projection') {
            expect(input).toMatchObject({ includeSavedConnections: true, connectedServices });
          } else {
            expect(input).toMatchObject({ forceRefresh: true });
            expect(input).not.toHaveProperty('includeSavedConnections');
          }
          expect(input).not.toHaveProperty('sourceConnectionId');
          const code = 'requester_account_material_unavailable';
          return { body: prepareExternalActionResponseV2({ request, binding, executedMachineId: machine.id, material,
            randomBytes: getRandomBytes, execution: { ok: false, errorCode: code, error: code, effectAttempted: false,
              details: { requirement: 'requester_account_settings' },
              failureCause: { phase: 'requester.settings', errorClass: 'Error', errorCode: code, httpStatus: null,
                nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } },
          }).response };
        } });
      }

      const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] }).find(candidate => candidate.backendTargetKey === AGENT);
      const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
      const profile = getServerProfileById(guest.serverId);
      const token = profile && account.home.findByServerUrl(profile.serverUrl)?.token;
      if (!entry || !token) throw new Error('Expected the Full guest New Session fixture');
      const { NewSessionEngineOptionDetail } = await import('../new/components/NewSessionEngineOptionDetail');
      const onSelectionChange = vi.fn();
      const screen = await renderScreen(<InjectedAuthProvider credentials={{ token, secret: encodeBase64(e2eeSecret, 'base64url') }}>
        <NewSessionEngineOptionDetail backendTarget={entry.backendTarget} selectedMachineId={machine.id}
          capabilityServerId={guest.serverId}
          {...(scenario === 'saved-only' ? {} : { includeProviderConnectedAccounts: true,
            capabilityProbeContext: { capabilityParams: { connectedServices } } })}
          selectedModelId="gpt-5.4" onSelectionChange={onSelectionChange} />
      </InjectedAuthProvider>);
      const model = { agentTargetKey: AGENT, providerConnectionId: connectionId, modelId: 'guest-model' };
      const row = `model-picker-overlay-option:${sessionModelSelectionKey(model)}`;
      const connectedRow = `model-picker-overlay-option:${sessionModelSelectionKey(connectedModel)}`;
      if (ownOnline) await waitForHomeGovernance(() => {
        expect(screen.findByType(SessionModelPicker).props.nativeModels)
          .toEqual(expect.arrayContaining([expect.objectContaining({ value: 'signed-in-native' })]));
        expect(screen.findByTestId(connectedRow)).not.toBeNull();
      });
      expect(screen.findByType(SessionModelPicker).props.connectedServices).toEqual(scenario === 'saved-only' ? undefined : connectedServices);
      if (scenario === 'catalog-unavailable') {
        expect(screen.findByType(SessionModelPicker).props.combinedProjection).toMatchObject({
          savedConnections: { status: 'error' }, managedSources: { status: 'success' },
        });
        expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(model)}`)).toBeNull();
        expect(account.home.requestsFor(relayPath)).toHaveLength(0);
        return;
      }
      await waitForHomeGovernance(() => {
        const picker = screen.findByType(SessionModelPicker);
        const cause = picker.props.projectionError?.failureCause;
        expect({
          modelVisible: screen.findByTestId(row) !== null,
          error: picker.props.projectionError?.code,
          reason: cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined,
          mints: account.home.requestsFor(mintPath).length,
          relays: account.home.requestsFor(relayPath).length,
        }).toEqual({ modelVisible: true, error: undefined, reason: undefined, mints: 0, relays: 0 });
      });
      expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey({
        ...model, providerConnectionId: disabledId, modelId: 'disabled-model',
      })}`)).toBeNull();
      if (scenario === 'reconnect') {
        const socket = sockets.find(candidate => candidate.connected && candidate.listenersAny().length > 0);
        if (!socket) throw new Error('Expected the active guest Account socket');
        const { subscribeAccountEncryptionModeCacheInvalidation } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const transportEvents: string[] = [];
        const unsubscribe = subscribeAccountEncryptionModeCacheInvalidation(event => {
          if (event.reason) transportEvents.push(event.reason);
        }, guest.serverId);
        try {
          act(() => {
            socket.connected = false;
            for (const listener of socket.listeners('disconnect')) listener('transport close');
          });
          expect(transportEvents).toContain('transport-withdrawal');
          const visibleWhileDisconnected = screen.findByTestId(row) !== null;
          act(() => { socket.connect(); });
          expect(transportEvents.filter(event => event === 'transport-withdrawal').length).toBeGreaterThan(1);
          expect({ visibleWhileDisconnected, visibleAfterReconnect: screen.findByTestId(row) !== null })
            .toEqual({ visibleWhileDisconnected: true, visibleAfterReconnect: true });
        } finally {
          unsubscribe();
        }
      }
      await screen.pressByTestIdAsync(row);
      expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: model.modelId,
        modelSelection: expect.objectContaining({ ref: expect.objectContaining(model) }) }));
      await act(async () => { await screen.findByType(SessionModelPicker).props.retryProjection(); });
      expect({
        refreshMints: account.home.requestsFor(bindExternalActionExecutionAuthorizationHttpPathV1('providers.models.refresh')).length,
        refreshRelays: account.home.requestsFor('/v1/actions/providers.models.refresh').length,
        error: screen.findByType(SessionModelPicker).props.projectionError?.code,
        modelVisible: screen.findByTestId(row) !== null,
      }).toEqual({ refreshMints: 0, refreshRelays: 0, error: undefined, modelVisible: true });
      expect(account.home.requestsFor(mintPath)).toHaveLength(0);
      expect(account.home.requestsFor(relayPath)).toHaveLength(0);
      expect(account.home.requestsFor('/v1/account/sign-ins/other-computer')).toHaveLength(0);
      const connectedReads = rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION);
      if (ownOnline) {
        expect(connectedReads.length).toBeGreaterThan(0);
        expect(connectedReads).toEqual(connectedReads.map(() => expect.objectContaining({ machineId: own.id,
          payload: expect.objectContaining({ connectedServices }),
        })));
        expect(connectedReads.every(read => !('includeSavedConnections' in (read.payload as object)))).toBe(true);
        expect(screen.findByTestId(connectedRow)).not.toBeNull();
      } else {
        expect(connectedReads).toHaveLength(0);
      }
    });

  it('retains a hidden gateway model through the real Agent panel and target-scoped New Session owner', async () => {
    const row = gatewayRow('gateway-codex-model', 'Codex');
    describeProviderModels.mockImplementation((payload: { agentTargetKey: string; sourceConnectionId?: string }) => {
      const response = createProviderModelProjectionFixture({ agentTargetKey: payload.agentTargetKey, groups:
        payload.sourceConnectionId ? [createProviderModelProjectionGroupFixture({ connectionId: GATEWAY,
          providerName: 'CLIProxyAPI', connectionName: 'Main gateway', rows: [row] })] : [] });
      return Promise.resolve({ ...response, hiddenSources: payload.sourceConnectionId ? [] : [{ connectionId: GATEWAY,
        providerName: 'CLIProxyAPI', connectionName: 'Main gateway', connectionRole: 'default',
        connectionDisplayNameMode: 'automatic', modelCount: 1 }] });
    });
    const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude', 'codex'] });
    const claude = entries.find(entry => entry.backendTargetKey === 'agent:happier.agent.claude/claude');
    if (!claude) throw new Error('Expected the bundled Claude Agent');
    let current: ReturnType<typeof useNewSessionAgentAuthoringOptionsState> | null = null;
    let currentTarget = '';
    const closed = vi.fn();
    function Composer() {
      const { backendTarget, setBackendTarget } = useNewSessionBackendTargetState({ entries,
        routeBackendTarget: claude!.backendTarget, machineTarget: { machineId: CUSTOM_PROVIDER_MACHINE,
          serverId, load: false } });
      const targetKey = formatBackendTargetKeyV2(backendTarget);
      const selectedEntry = entries.find(entry => entry.backendTargetKey === targetKey)!;
      const authoring = useNewSessionAgentAuthoringOptionsState({ agentType: selectedEntry.agentId,
        backendTargetKey: targetKey, hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: null,
        inheritedStartModel: { v: 1, updatedAt: 1, ref: { agentTargetKey: claude!.backendTargetKey,
          providerConnectionId: null, modelId: 'haiku' } } });
      current = authoring;
      currentTarget = targetKey;
      const engine = useNewSessionAgentPickerEngineSelectionState({ selectedBackendEntry: selectedEntry,
        selectedBackendTargetKey: targetKey, setBackendTarget, ...authoring,
        modelSelectionIsExplicit: authoring.modelSelectionForPersistence !== undefined });
      const currentSelection = sessionModelPickerValueFromRef(authoring.modelSelection?.ref);
      const projection = useProviderModelProjection({ enabled: true, machineId: CUSTOM_PROVIDER_MACHINE,
        serverId, agentTargetKey: targetKey, ...(currentSelection ? { currentSelection } : {}) });
      const options = entries.map(entry => ({ id: entry.backendTargetKey, label: entry.title,
        ...buildNewSessionAgentPickerOptionInteractions({ entry, disabled: false,
          selectedMachineId: CUSTOM_PROVIDER_MACHINE, capabilityServerId: serverId, selectedPath: null,
          ...(entry.backendTargetKey === targetKey ? { connectedServices: null } : {}),
          providerProjection: projection, ...engine }) }));
      return <AgentInputChipPickerPanel title="Models" options={options} selectedOptionId={targetKey}
        onSelect={id => engine.selectBackendTarget(entries.find(entry => entry.backendTargetKey === id)!)}
        onRequestClose={closed} />;
    }
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected the signed Provider fixture');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><Composer /></InjectedAuthProvider>);
    expect(current!.modelMode).toBe('haiku');
    await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${AGENT}`);
    expect(currentTarget).toBe(AGENT);
    expect(closed).not.toHaveBeenCalled();
    const draftSelection = current!.modelSelectionForPersistence;
    const draftModel = current!.modelMode;
    await waitForHomeGovernance(() => expect(screen.findByTestId(`model-picker-hidden-source:${GATEWAY}`)).not.toBeNull());
    await screen.pressByTestIdAsync(`model-picker-hidden-source:${GATEWAY}`);
    await waitForHomeGovernance(() => expect(projectionRequests.find(request =>
      (request.payload as { sourceConnectionId?: string }).sourceConnectionId === GATEWAY)?.payload)
      .toMatchObject({ machineId: CUSTOM_PROVIDER_MACHINE, agentTargetKey: AGENT, sourceConnectionId: GATEWAY }));
    await waitForHomeGovernance(() => expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(row.ref)}`)).not.toBeNull());
    await screen.pressByTestIdAsync('model-picker-source-scope-back');
    expect(current!.modelSelectionForPersistence).toEqual(draftSelection);
    expect(current!.modelMode).toBe(draftModel);
    expect(currentTarget).toBe(AGENT);
    expect(closed).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`model-picker-hidden-source:${GATEWAY}`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(row.ref)}`)).not.toBeNull());
    await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(row.ref)}`);
    expect(current!.modelSelection?.ref).toEqual(row.ref);
    expect(current!.modelSelectionForPersistence?.ref).toEqual(row.ref);
    expect(current!.modelMode).toBe(row.ref.modelId);
  });
  it('retains a hidden gateway model in the real New Session authoring owner after the picker closes', async () => {
    const row = gatewayRow('gateway-codex-model', 'Codex');
    describeProviderModels.mockResolvedValue(createProviderModelProjectionFixture({ agentTargetKey: AGENT,
      groups: [createProviderModelProjectionGroupFixture({ connectionId: GATEWAY, providerName: 'CLIProxyAPI',
        connectionName: 'Main gateway', rows: [row] })] }));
    let current: ReturnType<typeof useNewSessionAgentAuthoringOptionsState> | null = null;
    function Composer() {
      const authoring = useNewSessionAgentAuthoringOptionsState({ agentType: 'codex', backendTargetKey: AGENT,
        hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: null });
      current = authoring;
      const [open, setOpen] = React.useState(true);
      return open ? <SessionModelPicker agentTargetKey={AGENT} nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
        providerGroups={[]} providerProjectionAuthoritative selected={sessionModelPickerValueFromRef(authoring.modelSelection?.ref)}
        hiddenSources={[{ connectionId: GATEWAY, providerName: 'CLIProxyAPI', connectionName: 'Main gateway',
          connectionRole: 'default', connectionDisplayNameMode: 'automatic', modelCount: 1 }]}
        sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} onSelect={ref => {
          authoring.setModelSelection(ref ? createPersonalSessionModelSelection(ref, 1) : null);
          setOpen(false);
        }} /> : null;
    }
    const screen = await renderScreen(<Composer />);
    await screen.pressByTestIdAsync(`model-picker-hidden-source:${GATEWAY}`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(row.ref)}`)).not.toBeNull());
    await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(row.ref)}`);
    expect(current!.modelSelection?.ref).toEqual(row.ref);
    expect(current!.modelSelectionForPersistence?.ref).toEqual(row.ref);
    expect(screen.findByTestId('model-picker-overlay-selection-list')).toBeNull();
  });
  it.each(['authorization', 'action'] as const)('shows the typed %s refusal instead of declaring the scoped Provider empty', async (source) => {
    const connectionId = 'pc_ca67d5e0-7dda-481e-a394-a5351ae770b9';
    const machineId = CUSTOM_PROVIDER_MACHINE;
    const error = createProviderErrorV1('provider_not_enabled_on_machine', { connectionId, machineId,
      ...(source === 'action' ? { requestId: 'custom-models-request' } : {}) });
    describeProviderModels.mockResolvedValue(source === 'action' ? { status: 'error', error }
      : createProviderModelProjectionFixture({ agentTargetKey: AGENT, groups: [createProviderModelProjectionGroupFixture({
        connectionId, providerName: 'Custom Responses', connectionName: 'Custom Responses',
        authorization: { authorized: false, error }, rows: [],
      })] }));
    const onSelect = vi.fn();
    const screen = await renderScreen(<SessionModelSourceBrowseHandoffContext.Provider value={{
      request: { agentTargetKey: AGENT, scope: { connectionId, label: 'Custom Responses' }, key: 1 }, taken: () => {}, browse: () => {},
    }}><SessionModelPicker agentTargetKey={AGENT} nativeModels={[]} providerGroups={[]}
      providerProjectionAuthoritative selected={null} sourceBrowse={{ machineId, serverId }} onSelect={onSelect} />
    </SessionModelSourceBrowseHandoffContext.Provider>);
    await flushHookEffects();
    await waitForHomeGovernance(() => {
      expect(projectionRequests.at(-1)?.payload).toMatchObject({ machineId, sourceConnectionId: connectionId });
      const failure = screen.findAllByType(SurfaceStateCard).find(card => card.props.diagnosticCode === error.code);
      expect(failure?.props.diagnosticCode).toBe('provider_not_enabled_on_machine');
      expect(failure?.props.diagnosticDetail).toBe(source === 'action' ? 'custom-models-request' : null);
      expect(failure?.props.action?.testID).toBe(`provider-error-action:${error.code}`);
    });
    expect(screen.findByTestId('model-picker-overlay-empty')).toBeNull();
    expect(screen.findByTestId('model-picker-source-scope-back')).not.toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(['own', 'shared'] as const)('shows the resolver reason on a disabled saved model on the %s computer', async scope => {
    const { projectAccountProviderModelsV1 } = await import('@happier-dev/protocol/providers/catalog/accountModelProjectionV1');
    const { readAccountAgentProviderRequirements } = await import('@/providers/catalog/accountProviderDeclarations');
    const connectionId = GATEWAY;
    const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-chat'),
      name: 'Chat gateway', baseUrl: 'https://models.example/v1', requiresApiKey: false });
    const model = { agentTargetKey: AGENT, providerConnectionId: connectionId, modelId: 'chat-only' };
    const catalog: ProviderConnectionsCatalogV1 = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: connectionId, source: { kind: 'custom', template },
        role: 'named', displayName: 'Chat gateway', displayNameMode: 'custom', deployment: { kind: 'external' },
        revision: 1, createdAt: 1, updatedAt: 1 }],
      manualModelsByConnectionId: { [connectionId]: [{ id: model.modelId, addedAt: 1 }, { id: 'hidden', addedAt: 1 }] },
      modelVisibilityByRef: { [serializeModelVisibilityRefV1({ scope: 'allAgents', providerConnectionId: connectionId, modelId: 'hidden' })]: 'hidden' },
    };
    const declarationContext = { kind: 'account' } as const;
    const projection = projectAccountProviderModelsV1({ catalog, definitions: [],
      agent: readAccountAgentProviderRequirements(AGENT, declarationContext),
      request: { agentTargetKey: AGENT, mode: 'picker' },
      machine: { machineId: scope === 'own' ? 'own-machine' : CUSTOM_PROVIDER_MACHINE, readError: () => null },
    });
    if (projection.status !== 'success') throw new Error(projection.error.code);
    const choose = vi.fn();
    const screen = await renderScreen(<SessionModelPicker agentTargetKey={AGENT}
      declarationContext={declarationContext} nativeModels={[]} providerGroups={projection.groups}
      providerProjectionAuthoritative selected={null} onSelect={choose} />);
    const row = `model-picker-overlay-option:${sessionModelSelectionKey(model)}`;
    await screen.pressByTestIdAsync('selection-list-section-disclosure:unavailable');
    expect(screen.findByTestId(row)?.props.disabled).toBe(true);
    expect(screen.getTextContent()).toContain(t('settingsProviders.compatibility.reasons.noCompatibleProtocol'));
    expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey({ ...model, modelId: 'hidden' })}`)).toBeNull();
    expect(choose).not.toHaveBeenCalled();
  });

  it('explains why an existing Provider cannot be used by the selected Agent', async () => {
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const connectionId = GATEWAY;
    rpc.state.responses[RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE] = createProviderConnectionsDescribeFixture({
      connections: [createProviderConnectionViewFixture({
        connectionId,
        providerName: 'Custom Messages',
        compatibility: [{ agentTargetKey, agentName: 'OpenCode', status: 'incompatible', reasons: ['no_compatible_protocol'] }],
      })],
    });
    describeProviderModels.mockResolvedValue(createProviderModelProjectionFixture({ agentTargetKey, groups: [] }));
    const onSelect = vi.fn();
    const screen = await renderScreen(<SessionModelSourceBrowseHandoffContext.Provider value={{
      request: { agentTargetKey, scope: { connectionId, label: 'Custom Messages' }, key: 1 }, taken: () => {}, browse: () => {},
    }}><SessionModelPicker agentTargetKey={agentTargetKey} nativeModels={[]} providerGroups={[]}
      providerProjectionAuthoritative selected={null} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }} onSelect={onSelect} />
    </SessionModelSourceBrowseHandoffContext.Provider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('provider-error:provider_incompatible_with_agent')).not.toBeNull());
    expect(screen.findByTestId('model-picker-overlay-empty')).toBeNull();
    await screen.pressByTestIdAsync('model-picker-source-scope-back');
    expect(onSelect).not.toHaveBeenCalled();
  });

  describe('after a provider was added from the picker', () => {
    const SOL = { vendor: 'openai', vendorModelId: 'gpt-6.1-sol' };
    const chosen = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-6.1-sol' };
    const served = (modelId: string, upstreamRef: typeof SOL) => {
      const row = gatewayRow(modelId, `Gateway ${modelId}`);
      return { ...row, descriptor: { ...row.descriptor, upstreamRef } };
    };
    const showAdded = async (onSelect: (ref: unknown) => void) => {
      function Host({ open, agent = AGENT }: { open: boolean; agent?: string }) {
        const [selected, setSelected] = React.useState<Parameters<typeof onSelect>[0]>(chosen);
        const [request, setRequest] = React.useState<SessionModelSourceBrowseHandoff['request']>(
          { agentTargetKey: AGENT, scope: { connectionId: GATEWAY, label: 'Gateway', added: true }, key: 1 });
        return <SessionModelSourceBrowseHandoffContext.Provider value={{ request, taken: () => setRequest(null), browse: () => {} }}>
          {open && <SessionModelPicker agentTargetKey={agent} declarationContext={{ kind: 'account' }}
          nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', upstreamRef: SOL }]} providerGroups={[]}
          providerProjectionAuthoritative selected={selected as typeof chosen} sourceBrowse={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId }}
          onSelect={ref => { onSelect(ref); setSelected(ref); }} />}
        </SessionModelSourceBrowseHandoffContext.Provider>;
      }
      const screen = await renderScreen(<Host open />);
      // The pane leaves and comes back, or stays while another Agent is looked at in between.
      const reopen = async () => { await screen.update(<Host open={false} />); await screen.update(<Host open />); await flushHookEffects(); };
      const lookAtAnotherAgent = async () => {
        await screen.update(<Host open agent="agent:happier.agent.claude/claude" />); await flushHookEffects();
        await screen.update(<Host open />); await flushHookEffects();
      };
      return Object.assign(screen, { reopen, lookAtAnotherAgent });
    };
    const answer = (compatibility: 'verified' | 'incompatible', rows: ReturnType<typeof served>[]) => {
      rpc.state.responses[RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE] = createProviderConnectionsDescribeFixture({
        connections: [createProviderConnectionViewFixture({ connectionId: GATEWAY, providerName: 'Gateway', displayName: 'Gateway',
          compatibility: [{ agentTargetKey: AGENT, agentName: 'Codex', status: compatibility,
            reasons: compatibility === 'verified' ? [] : ['no_compatible_protocol'] }] as never })] });
      describeProviderModels.mockResolvedValue(createProviderModelProjectionFixture({ agentTargetKey: AGENT,
        groups: rows.length ? [createProviderModelProjectionGroupFixture({ connectionId: GATEWAY, providerName: 'Gateway', rows })] : [] }));
    };

    it('keeps the chosen model and takes it through the new source when that source has it', async () => {
      answer('verified', [served('other', { vendor: 'openai', vendorModelId: 'other' }), served('openai/gpt-6.1-sol', SOL)]);
      const onSelect = vi.fn();
      const screen = await showAdded(onSelect);
      await waitForHomeGovernance(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith(
        { agentTargetKey: AGENT, providerConnectionId: GATEWAY, modelId: 'openai/gpt-6.1-sol' }));
      await flushHookEffects();
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
      // What the person chooses afterwards stays, and the picker opens on its usual list.
      await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(chosen)}`);
      expect(onSelect).toHaveBeenLastCalledWith(chosen);
      for (const comeBack of [screen.lookAtAnotherAgent, screen.reopen]) {
        await comeBack();
        expect(onSelect).toHaveBeenCalledTimes(2);
        expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
        expect(listedModels(screen)).toEqual(['GPT-6.1 Sol']);
      }
    });

    it("opens on the new source's models and chooses none when it has other models", async () => {
      answer('verified', [served('other', { vendor: 'openai', vendorModelId: 'other' })]);
      const onSelect = vi.fn();
      const screen = await showAdded(onSelect);
      await waitForHomeGovernance(() => expect(listedModels(screen)).toEqual(['Gateway other']));
      await flushHookEffects();
      expect(onSelect).not.toHaveBeenCalled();
      expect(screen.findByTestId('model-picker-source-scope-back')).not.toBeNull();
      await screen.reopen();
      expect(onSelect).not.toHaveBeenCalled();
      expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
      expect(listedModels(screen)).toEqual(['GPT-6.1 Sol']);
    });

    it('says so and leaves the choice when this Agent cannot use the new source', async () => {
      answer('incompatible', []);
      const onSelect = vi.fn();
      const screen = await showAdded(onSelect);
      await waitForHomeGovernance(() => expect(screen.findByTestId('provider-error:provider_incompatible_with_agent')).not.toBeNull());
      expect(onSelect).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync('model-picker-source-scope-back');
      expect(listedModels(screen)).toEqual(['GPT-6.1 Sol']);
    });
  });

  it('ends the composer list with Add provider, which hands the new source to the picker and changes nothing when closed', async () => {
    await restoreIdentifiedHome();
    rpc.state.responses[RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE] = createProviderConnectionsDescribeFixture({
      connections: [createProviderConnectionViewFixture({ connectionId: GATEWAY, providerName: 'Gateway', displayName: 'Gateway' })] });
    const browse = vi.fn();
    const setBindingForService = vi.fn();
    const show = vi.spyOn(Modal, 'show').mockReturnValue('add-provider');
    const token = account.home.findByServerUrl('https://provider-settings-account.test')!.token!;
    const content = (routeSources: boolean) => <InjectedAuthProvider credentials={{ token }}>
      <SessionModelSourceBrowseHandoffContext.Provider value={{ request: null, taken: () => {}, browse }}>
        <NewSessionConnectedServicesSelectionContent nativeAgentTargetKey={AGENT} supportedServiceIds={[]} profileOptionsByServiceId={{}}
          groupOptionsByServiceId={{}} bindingsByServiceId={{}} setBindingForService={setBindingForService} onOpenSettings={() => {}}
          maxHeight={420} routeSources={routeSources ? { machineId: CUSTOM_PROVIDER_MACHINE, serverId, agentTargetKey: AGENT,
            shownSources: [{ connectionId: GATEWAY, rows: [{}] }], hiddenSources: [] } : undefined} />
      </SessionModelSourceBrowseHandoffContext.Provider></InjectedAuthProvider>;
    const screen = await renderScreen(content(true));
    const rows = () => screen.findByType(SelectionList).props.rootStep.sections
      .flatMap((section: { options: { id: string; label: string; onSelect?: () => void }[] }) => section.options) as { id: string; label: string; onSelect?: () => void }[];
    await waitForHomeGovernance(() => expect(rows().at(-1)?.label).toBe(t('settingsProvidersCollection.addProvider')));
    await act(async () => rows().at(-1)!.onSelect!());
    expect(browse).not.toHaveBeenCalled();
    expect(setBindingForService).not.toHaveBeenCalled();
    const params = (show.mock.calls.at(-1)![0].props as { params: { onCreated: (created: { connectionId: string; label: string }) => void } }).params;
    await act(async () => params.onCreated({ connectionId: 'pc_new', label: 'New gateway' }));
    expect(browse).toHaveBeenCalledExactlyOnceWith(AGENT, { connectionId: 'pc_new', label: 'New gateway', added: true });
    // Where providers cannot be used, there is nothing to add.
    await screen.update(content(false));
    expect(rows().map(row => row.label)).not.toContain(t('settingsProvidersCollection.addProvider'));
    show.mockRestore();
  });

  it.each([
    { name: 'the own computer', offered: true },
    { name: "somebody else's computer", shared: true, offered: false },
    { name: 'no computer', machineId: null, offered: false },
    { name: 'a Home whose identity is not known', home: 'unknown-home', offered: false },
  ])('offers Add provider in both places only for a definite own computer ($name)', async ({ offered, ...where }) => {
    await restoreIdentifiedHome('shared' in where);
    rpc.state.responses[RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE] = createProviderConnectionsDescribeFixture({
      connections: [createProviderConnectionViewFixture({ connectionId: GATEWAY, providerName: 'Gateway', displayName: 'Gateway' })] });
    const scope = { machineId: 'machineId' in where ? null : CUSTOM_PROVIDER_MACHINE, serverId: where.home ?? serverId };
    const upstreamRef = { vendor: 'openai', vendorModelId: 'gpt-6.1-sol' };
    const source = (id: string) => {
      const connectionId = ProviderConnectionIdSchema.parse(id);
      const row = gatewayRow('gpt-6.1-sol', 'GPT-6.1 Sol');
      return createProviderModelProjectionGroupFixture({ connectionId, connectionName: id, rows: [{ ...row,
        ref: { ...row.ref, providerConnectionId: connectionId }, descriptor: { ...row.descriptor, upstreamRef } }] });
    };
    const token = account.home.findByServerUrl('https://provider-settings-account.test')!.token!;
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}>
      <SessionModelSourceBrowseHandoffContext.Provider value={{ request: null, taken: () => {}, browse: () => {} }}>
        <NewSessionConnectedServicesSelectionContent nativeAgentTargetKey={AGENT} supportedServiceIds={[]} profileOptionsByServiceId={{}}
          groupOptionsByServiceId={{}} bindingsByServiceId={{}} setBindingForService={() => {}} onOpenSettings={() => {}} maxHeight={420}
          routeSources={{ ...scope, agentTargetKey: AGENT, shownSources: [], hiddenSources: [] }} />
        <SessionModelPicker multiColumn agentTargetKey={AGENT} declarationContext={{ kind: 'account' }}
          nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', upstreamRef }]} providerGroups={[source('pc_one'), source('pc_two')]}
          providerProjectionAuthoritative selected={{ agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-6.1-sol' }}
          sourceBrowse={scope} onSelect={() => {}} />
      </SessionModelSourceBrowseHandoffContext.Provider></InjectedAuthProvider>);
    const add = t('settingsProvidersCollection.addProvider');
    const inRunsThrough = () => screen.findAllByType(SelectionList)[0]!.props.rootStep.sections
      .flatMap((section: { options: { label: string }[] }) => section.options).some((option: { label: string }) => option.label === add);
    const sourceMenu = () => screen.findAllByType(DropdownMenu).find(menu => String(menu.props.items?.[0]?.testID ?? '').startsWith('model-picker-runs-through:menu'));
    await waitForHomeGovernance(() => expect(sourceMenu()).toBeDefined());
    if (offered) await waitForHomeGovernance(() => expect(inRunsThrough()).toBe(true));
    else { await flushHookEffects(); await flushHookEffects(); }
    expect({ runsThrough: inRunsThrough(), sourceMenu: sourceMenu()!.props.items.some((item: { title: string }) => item.title === add) })
      .toEqual({ runsThrough: offered, sourceMenu: offered });
  });

  it('names a connected account whose models the picker lists in Runs through too, and opens the picker on exactly those models', async () => {
    const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
    const exact = (modelId: string, endpointTemplateId: string) => ConnectedAccountSessionModelRefV2Schema.parse({ source: 'connected_account', agentTargetKey: AGENT, modelId,
      purpose: { consumer: { pluginId: 'happier.provider.openrouter', localId: 'openrouter' }, purpose: 'model-inference' }, endpointTemplateId });
    const target = { kind: 'account', account: { service, accountId: 'plain' } } as const;
    // The Machine answers one group per endpoint that reaches the account; a person picks the account.
    const group = (endpoint: string, models: readonly string[]) => createProviderModelProjectionGroupFixture({
      connectionId: `connected-source:${endpoint}`, providerName: 'OpenRouter', connectionName: 'OpenRouter plain', connectedAccountTarget: target,
      rows: models.map(id => { const ref = exact(id, endpoint);
        return { ...gatewayRow(id, id), ref, gatewaySlots: [{ purpose: ref.purpose, target }] }; }) });
    const native = createProviderModelProjectionGroupFixture({ connectionId: 'pc_saved', providerName: 'Saved', connectionName: 'Saved',
      rows: [gatewayRow('saved-model', 'saved-model')] });
    describeProviderModels.mockImplementation((payload: { connectedServices?: unknown }) => ({ ...createProviderModelProjectionFixture({
      agentTargetKey: AGENT, groups: payload.connectedServices ? [native, group('responses', ['nova-2', 'haiku']), group('chat', ['nova-2', 'haiku'])] : [],
    }), combinedProjection: { savedConnections: { status: 'success', groupCount: 1 }, managedSources: { status: 'success' } } }));
    rpc.state.responses[RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE] = createProviderConnectionsDescribeFixture({ connections: [] });
    const browse = vi.fn();
    const token = account.home.findByServerUrl('https://provider-settings-account.test')!.token!;
    const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
    const scope = { machineId: CUSTOM_PROVIDER_MACHINE, serverId };
    const runsThrough = (supportedServiceIds: readonly string[]) => <InjectedAuthProvider credentials={{ token }}>
      <SessionModelSourceBrowseHandoffContext.Provider value={{ request: null, taken: () => {}, browse }}>
        <NewSessionConnectedServicesSelectionContent nativeAgentTargetKey={AGENT} supportedServiceIds={supportedServiceIds} profileOptionsByServiceId={{}}
          groupOptionsByServiceId={{}} bindingsByServiceId={{}} setBindingForService={() => {}} onOpenSettings={() => {}} maxHeight={420}
          routeSources={{ ...scope, agentTargetKey: AGENT, shownSources: [], hiddenSources: [],
            pickerRead: { connectedServices, includeSavedConnections: true } }} />
      </SessionModelSourceBrowseHandoffContext.Provider></InjectedAuthProvider>;
    const screen = await renderScreen(runsThrough([]));
    type Row = { id: string; label: string; subtitle?: string; onSelect?: () => void };
    const rows = (): Row[] => screen.findByType(SelectionList).props.rootStep.sections.flatMap((section: { options: Row[] }) => section.options);
    const accountRows = () => rows().filter(row => row.id.startsWith('route-source:connected-source:'));
    await waitForHomeGovernance(() => expect(accountRows()).toHaveLength(1));
    expect(accountRows()[0]!.subtitle).toBe(t('settingsProviders.detail.modelCount', { count: 2 }));
    await act(async () => accountRows()[0]!.onSelect!());
    expect(browse).toHaveBeenCalledOnce();
    const [agentTargetKey, requestedScope] = browse.mock.calls[0]!;
    // A service the popover already lists the accounts of is not named a second time.
    await screen.update(runsThrough(['happier.provider.openrouter/openrouter-api-key']));
    expect(accountRows()).toHaveLength(0);
    await screen.unmount();

    projectionRequests.length = 0;
    const choose = vi.fn();
    const picker = await renderScreen(<SessionModelSourceBrowseHandoffContext.Provider value={{
      request: { agentTargetKey, scope: requestedScope, key: 1 }, taken: () => {}, browse: () => {} }}>
      <SessionModelPicker agentTargetKey={AGENT} declarationContext={{ kind: 'account' }} nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
        providerGroups={[]} providerProjectionAuthoritative selected={null} onSelect={choose} includeProviderConnectedAccounts sourceBrowse={scope} />
    </SessionModelSourceBrowseHandoffContext.Provider>);
    const models = () => picker.findByType(SelectionList).props.rootStep.sections
      .flatMap((section: { options: { label: string }[] }) => section.options).map((option: { label: string }) => option.label);
    await waitForHomeGovernance(() => expect(models()).toEqual(['nova-2', 'haiku']));
    // The account has no saved connection to ask the Machine for.
    expect(projectionRequests.map(request => (request.payload as { sourceConnectionId?: string }).sourceConnectionId)).toEqual(projectionRequests.map(() => undefined));
    expect(choose).not.toHaveBeenCalled();
  });

  it('keeps the model count of the source in use when the whole list could not read that source', async () => {
    const saved = createProviderModelProjectionGroupFixture({ connectionId: GATEWAY, connectionName: 'Kitchen', rows: [gatewayRow('one', 'one'), gatewayRow('two', 'two')] });
    describeProviderModels.mockReturnValue({ ...createProviderModelProjectionFixture({ agentTargetKey: AGENT, groups: [] }),
      combinedProjection: { savedConnections: { status: 'success', groupCount: 0 }, managedSources: { status: 'success' } } });
    rpc.state.responses[RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE] = createProviderConnectionsDescribeFixture({
      connections: [createProviderConnectionViewFixture({ connectionId: GATEWAY, displayName: 'Kitchen',
        compatibility: [{ agentTargetKey: AGENT, agentName: 'Codex', status: 'experimental', reasons: ['model_capability_evidence_required'] }] })] });
    const token = account.home.findByServerUrl('https://provider-settings-account.test')!.token!;
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}>
      <SessionModelSourceBrowseHandoffContext.Provider value={{ request: null, taken: () => {}, browse: () => {} }}>
        <NewSessionConnectedServicesSelectionContent nativeAgentTargetKey={AGENT} supportedServiceIds={[]} profileOptionsByServiceId={{}}
          groupOptionsByServiceId={{}} bindingsByServiceId={{}} setBindingForService={() => {}} onOpenSettings={() => {}} maxHeight={420}
          routeSources={{ machineId: CUSTOM_PROVIDER_MACHINE, serverId, agentTargetKey: AGENT, shownSources: [saved], hiddenSources: [],
            pickerRead: { connectedServices: { v: 2, bindingsByServiceId: {} }, includeSavedConnections: true } }} />
      </SessionModelSourceBrowseHandoffContext.Provider></InjectedAuthProvider>);
    const row = () => screen.findByType(SelectionList).props.rootStep.sections
      .flatMap((section: { options: { id: string; subtitle?: string }[] }) => section.options).find((option: { id: string }) => option.id === `route-source:${GATEWAY}`);
    await waitForHomeGovernance(() => { expect(projectionRequests).toHaveLength(1); expect(row()).toBeDefined(); });
    await flushHookEffects();
    expect(row()?.subtitle).toBe(t('settingsProviders.detail.modelCount', { count: 2 }));
  });

  it('commits its own sign-in when a native model is picked, including the already selected model', async () => {
    const serviceId = 'happier.agent.codex/openai-codex';
    function Composer() {
      const [bindings, setBindings] = React.useState<Record<string, ConnectedServicesServiceBinding>>({
        [serviceId]: { source: 'connected', selection: 'group', groupId: 'codex-pool' },
      });
      const [request, setRequest] = React.useState<SessionModelSourceBrowseHandoff['request']>(null);
      return <SessionModelSourceBrowseHandoffContext.Provider value={{
        request, taken: () => {},
        browse: (agentTargetKey, scope, onSelect?: () => void) => setRequest({ agentTargetKey, scope, key: 1, onSelect }),
      }}>
        <NewSessionConnectedServicesSelectionContent nativeAgentTargetKey={AGENT}
          appliedRoute={{ kind: 'native', sourceLabel: 'Codex pool', authSource: 'connected', connectedCount: 1, modelId: 'gpt-6.1-sol' }}
          supportedServiceIds={[serviceId]} profileOptionsByServiceId={{}} groupOptionsByServiceId={{}}
          bindingsByServiceId={bindings}
          setBindingForService={(key, value) => setBindings(current => ({ ...current, [key]: value }))}
          onOpenSettings={() => {}} maxHeight={420} />
        {request ? <SessionModelPicker agentTargetKey={AGENT}
          nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
          providerGroups={[]} providerProjectionAuthoritative
          selected={{ agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-6.1-sol' }}
          onSelect={() => setRequest(null)} /> : null}
      </SessionModelSourceBrowseHandoffContext.Provider>;
    }
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected the admitted synthetic Account credentials');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><Composer /></InjectedAuthProvider>);
    const sourceList = () => screen.findAllByType(SelectionList).find(list => list.props.testID === 'new-session.connected-services.selection-list')!;
    const nativeRow = sourceList().props.rootStep.sections.flatMap((section: { options: { id: string; onSelect: () => void }[] }) => section.options)
      .find((option: { id: string }) => option.id.startsWith('route-source:native:'));
    expect(sourceList().props.selectedOptionId).not.toBe(nativeRow.id);
    await act(async () => nativeRow.onSelect());
    expect(sourceList().props.selectedOptionId).not.toBe(nativeRow.id);
    const modelList = screen.findAllByType(SelectionList).find(list => list.props.testID !== 'new-session.connected-services.selection-list')!;
    const modelRow = modelList.props.rootStep.sections.flatMap((section: { options: { id: string }[] }) => section.options)[0];
    await act(async () => modelList.props.onSelect(modelRow.id));
    expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
    expect(sourceList().props.selectedOptionId).toBe(nativeRow.id);
  });

  it('hands off the composer native row once for its exact Agent without changing service bindings', async () => {
    const browse = vi.fn();
    const setBindingForService = vi.fn();
    const nativeAgentTargetKey = 'agent:acme.agent/reviewer';
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected the admitted synthetic Account credentials');
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={{ token }}>
      <SessionModelSourceBrowseHandoffContext.Provider value={{ request: null, taken: () => {}, browse }}>
        <NewSessionConnectedServicesSelectionContent
          nativeAgentTargetKey={nativeAgentTargetKey}
          appliedRoute={{ kind: 'native', sourceLabel: 'Own sign-in', authSource: 'native', connectedCount: 0, modelId: null }}
          supportedServiceIds={['acme.service/subscription', 'acme.service/api-key']}
          profileOptionsByServiceId={{}}
          groupOptionsByServiceId={{}}
          bindingsByServiceId={{}}
          setBindingForService={setBindingForService}
          onOpenSettings={() => {}}
          maxHeight={420}
        />
      </SessionModelSourceBrowseHandoffContext.Provider>
      </InjectedAuthProvider>,
    );
    const list = screen.findByType(SelectionList);
    const options = list.props.rootStep.sections.flatMap((section: { options: { id: string; onSelect?: () => void }[] }) => section.options);
    const nativeRows = options.filter((option: { id: string }) => option.id.startsWith('route-source:native:'));
    expect(nativeRows).toHaveLength(1);
    expect(list.props.selectedOptionId).toBe(nativeRows[0].id);
    await act(async () => { nativeRows[0].onSelect(); });
    expect(browse).toHaveBeenCalledWith(nativeAgentTargetKey, {
      connectionId: null, label: t('connectedServices.authModal.nativeAuthTitle'),
    }, expect.any(Function));
    expect(setBindingForService).not.toHaveBeenCalled();
  });

  it.each([true, false])('browses the exact Agent native models without a Provider request or committing until a model is picked (Provider browsing %s)', async (providerBrowsing) => {
    const onSelect = vi.fn();
    const nativeRef = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-6.1-sol' };
    const screen = await renderScreen(
      <SessionModelSourceBrowseHandoffContext.Provider value={{
        request: { agentTargetKey: AGENT, scope: { connectionId: null, label: 'Codex' }, key: 1 },
        taken: () => {}, browse: () => {},
      }}>
        <SessionModelPicker
          agentTargetKey={AGENT}
          nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
          providerGroups={[createProviderModelProjectionGroupFixture({
            connectionId: 'pc_gateway', rows: [gatewayRow('fable-5.1', 'Fable 5.1')],
          })]}
          providerProjectionAuthoritative
          selected={{ agentTargetKey: AGENT, providerConnectionId: GATEWAY, modelId: 'fable-5.1' }}
          sourceBrowse={providerBrowsing ? { machineId: 'machine-a', serverId } : undefined}
          favoriteEntries={[{ ref: { agentTargetKey: AGENT, providerConnectionId: GATEWAY, modelId: 'fable-5.1' }, label: 'Fable 5.1' }]}
          onSelect={onSelect}
        />
      </SessionModelSourceBrowseHandoffContext.Provider>,
    );
    await flushHookEffects();
    expect(projectionRequests).toHaveLength(0);
    expect(screen.findByTestId('model-picker-source-scope-back')).not.toBeNull();
    const list = screen.findByType(SelectionList);
    const options = list.props.rootStep.sections.flatMap((section: { options: { id: string; label: string }[] }) => section.options);
    expect(options.map((option: { label: string }) => option.label)).toEqual(['GPT-6.1 Sol']);
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => { list.props.onSelect(options[0].id); });
    expect(onSelect).toHaveBeenCalledWith(nativeRef);
    await act(async () => { screen.findByTestId('model-picker-source-scope-back')!.props.onPress(); });
    expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
    expect(screen.getTextContent()).toContain('Fable 5.1');
  });

  it('reaches a source hidden from the picker, browses it in place, and commits only a picked model', async () => {
    describeProviderModels.mockResolvedValue(
      createProviderModelProjectionFixture({
        agentTargetKey: AGENT,
        groups: [
          createProviderModelProjectionGroupFixture({
            connectionId: 'pc_gateway',
            providerName: 'Main gateway',
            connectionName: 'Main gateway',
            rows: [gatewayRow('fable-5.1', 'Fable 5.1'), gatewayRow('fable-5.2', 'Fable 5.2')],
          }),
        ],
      }),
    );
    const selected = {
      agentTargetKey: AGENT,
      providerConnectionId: null,
      modelId: 'gpt-6.1-sol',
    };
    const onSelect = vi.fn();
    const onToggleFavorite = vi.fn();
    const favoriteRef = { agentTargetKey: AGENT, providerConnectionId: GATEWAY, modelId: 'fable-5.1' };
    const screen = await renderScreen(
      <SessionModelPicker
        multiColumn
        agentTargetKey={AGENT}
        nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
        providerGroups={[]}
        providerProjectionAuthoritative
        selected={selected}
        hiddenSources={[
          {
            connectionId: GATEWAY,
            providerName: 'Main gateway',
            connectionName: 'Main gateway',
            connectionRole: 'default',
            connectionDisplayNameMode: 'automatic',
            modelCount: 1,
          },
        ]}
        sourceBrowse={{ machineId: 'machine-a', serverId }}
        onSelect={onSelect}
        favoriteKeys={new Set([sessionModelSelectionKey(favoriteRef)])}
        onToggleFavorite={onToggleFavorite}
        favoriteActionVisibility="all"
        favoriteEntries={[{ ref: selected, label: 'GPT-6.1 Sol' }]}
      />,
    );
    // Ordinary browse makes no scoped request until the person reaches for the source.
    expect(projectionRequests).toHaveLength(0);
    const link = screen.findByTestId('model-picker-hidden-source:pc_gateway');
    expect(link).not.toBeNull();
    await act(async () => {
      (link!.props.onPress as () => void)();
    });
    await flushHookEffects();

    const scopedPayload = projectionRequests.at(-1)?.payload;
    expect(scopedPayload).toMatchObject({ sourceConnectionId: 'pc_gateway' });
    // The Agent's own model says nothing about this source, so choosing one never reads the source again.
    expect(scopedPayload).not.toHaveProperty('currentSelection');
    expect(screen.findByTestId('model-picker-source-scope-back')).not.toBeNull();
    // The way here was the list it left: the browsed source does not say it is hidden from it.
    expect(screen.getTextContent()).not.toContain(t('agentInput.model.hiddenFromMainPicker'));
    const optionLabels = () =>
      (
        screen.findByType(SelectionList).props.rootStep
          .sections as ReadonlyArray<{
          options: ReadonlyArray<{ id: string; label: string }>;
        }>
      ).flatMap((section) => section.options.map((option) => option.label));
    // Only the browsed source; the native selection elsewhere is not reported as missing.
    await waitForHomeGovernance(() => expect(optionLabels()).toEqual(['Fable 5.1', 'Fable 5.2']));
    // The scope bar already names the one source; its group heading would say it twice.
    expect((screen.findByType(SelectionList).props.rootStep.sections as ReadonlyArray<{ title?: string }>)
      .map((section) => section.title)).toEqual([undefined]);
    expect(onSelect).not.toHaveBeenCalled();
    const favoriteTestID = `model-picker-overlay-option-favorite:${sessionModelSelectionKey(favoriteRef)}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(favoriteTestID)).not.toBeNull());
    const favorite = screen.findByTestId(favoriteTestID);
    expect(favorite).not.toBeNull();
    expect(favorite!.props.accessibilityLabel).toContain(t('profiles.actions.removeFromFavorites'));
    const otherRef = { ...favoriteRef, modelId: 'fable-5.2' };
    const otherFavorite = screen.findByTestId(`model-picker-overlay-option-favorite:${sessionModelSelectionKey(otherRef)}`);
    expect(otherFavorite).not.toBeNull();
    expect(otherFavorite!.props.accessibilityLabel).toContain(t('profiles.actions.addToFavorites'));
    await act(async () => { favorite!.props.onPress(); });
    expect(onToggleFavorite).toHaveBeenCalledWith(favoriteRef);
    expect(onSelect).not.toHaveBeenCalled();

    // Back returns to every shown source without committing anything.
    const back = screen.findByTestId('model-picker-source-scope-back');
    await act(async () => {
      (back!.props.onPress as () => void)();
    });
    expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
    expect(optionLabels()).toEqual(['GPT-6.1 Sol']);
    expect(onSelect).not.toHaveBeenCalled();

    // Browsing again and picking a card commits exactly that model and its source.
    await act(async () => {
      (
        screen.findByTestId('model-picker-hidden-source:pc_gateway')!.props
          .onPress as () => void
      )();
    });
    await flushHookEffects();
    const list = screen.findByType(SelectionList);
    const fable = (
      list.props.rootStep.sections as ReadonlyArray<{
        options: ReadonlyArray<{ id: string; label: string }>;
      }>
    )
      .flatMap((section) => section.options)
      .find((option) => option.label === 'Fable 5.1');
    await act(async () => {
      (list.props.onSelect as (id: string) => void)(fable!.id);
    });
    expect(onSelect).toHaveBeenCalledWith({
      agentTargetKey: AGENT,
      providerConnectionId: 'pc_gateway',
      modelId: 'fable-5.1',
    });
  });

  it('says where else to look when a search matches nothing shown, and keeps the words in the opened source', async () => {
    describeProviderModels.mockResolvedValue(
      createProviderModelProjectionFixture({
        agentTargetKey: AGENT,
        groups: [
          createProviderModelProjectionGroupFixture({
            connectionId: 'pc_gateway',
            providerName: 'Main gateway',
            connectionName: 'Main gateway',
            rows: Array.from({ length: 12 }, (_, index) => gatewayRow(`fable-${index}`, `Fable ${index}`)),
          }),
        ],
      }),
    );
    const nativeModels = Array.from({ length: 12 }, (_, index) => ({ value: `native-${index}`, label: `Native ${index}` }));
    const screen = await renderScreen(
      <SessionModelPicker
        multiColumn
        agentTargetKey={AGENT}
        nativeModels={nativeModels}
        providerGroups={[]}
        providerProjectionAuthoritative
        selected={null}
        hiddenSources={[
          {
            connectionId: GATEWAY,
            providerName: 'Main gateway',
            connectionName: 'Main gateway',
            connectionRole: 'default',
            connectionDisplayNameMode: 'automatic',
            modelCount: 12,
          },
        ]}
        sourceBrowse={{ machineId: 'machine-a', serverId }}
        onSelect={() => {}}
      />,
    );
    const search = () => screen.findByTestId('model-picker-overlay-search')!;
    await act(async () => { search().props.onChangeText('Fable 7'); });
    expect(screen.getTextContent()).toContain(t('agentInput.model.noMatchLookInMoreSources'));

    await act(async () => { screen.findByTestId('model-picker-hidden-source:pc_gateway')!.props.onPress(); });
    await flushHookEffects();
    await waitForHomeGovernance(() => expect(search()?.props.value).toBe('Fable 7'));
    expect(screen.getTextContent()).toContain('Fable 7');
    expect(screen.getTextContent()).not.toContain('Fable 8');
  });

  it('offers no hidden-source line where the host cannot browse', async () => {
    const screen = await renderScreen(
      <SessionModelPicker
        agentTargetKey={AGENT}
        nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
        providerGroups={[]}
        providerProjectionAuthoritative
        selected={null}
        hiddenSources={[
          {
            connectionId: GATEWAY,
            providerName: 'Main gateway',
            connectionName: 'Main gateway',
            connectionRole: 'default',
            connectionDisplayNameMode: 'automatic',
            modelCount: 1,
          },
        ]}
        onSelect={() => {}}
      />,
    );
    expect(screen.findByTestId('model-picker-hidden-sources')).toBeNull();
  });

  it('drops an old native scope when the Agent changes in the mounted picker', async () => {
    const nativeModels = [{ value: 'native-model', label: 'Native model' }];
    const favorite = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'native-model' };
    const favorites = [{ ref: favorite }, { ref: gatewayRow('gateway-model', 'Gateway model').ref }];
    const providerGroups = [] as const;
    const onSelect = vi.fn();
    const handoff = {
      request: { agentTargetKey: AGENT, scope: { connectionId: null, label: 'Codex' }, key: 1 },
      taken: () => {}, browse: () => {},
    };
    const picker = (agentTargetKey: string, resolving = false) => <SessionModelSourceBrowseHandoffContext.Provider value={handoff}>
      <SessionModelPicker agentTargetKey={agentTargetKey}
        nativeModels={nativeModels} favoriteEntries={favorites}
        providerGroups={providerGroups} providerProjectionAuthoritative providerProjectionResolving={resolving} selected={null}
        onSelect={onSelect} />
    </SessionModelSourceBrowseHandoffContext.Provider>;
    const screen = await renderScreen(picker(AGENT));
    expect(screen.findByTestId('model-picker-source-scope-back')).not.toBeNull();
    const listSections = (): React.ComponentProps<typeof SelectionList>['rootStep']['sections'] =>
      screen.findByType(SelectionList).props.rootStep.sections;
    const sections = listSections();
    await screen.update(picker(AGENT, true));
    expect(listSections()).toBe(sections);
    await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(favorite)}`);
    expect(onSelect).toHaveBeenCalledWith(favorite);
    await screen.update(picker('agent:acme.agent/reviewer'));
    expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
  });

  it('opens the requested source with a visible way back even without the main title, retaining selection', async () => {
    describeProviderModels.mockResolvedValue(
      createProviderModelProjectionFixture({
        agentTargetKey: AGENT,
        groups: [
          createProviderModelProjectionGroupFixture({
            connectionId: 'pc_gateway',
            providerName: 'Main gateway',
            connectionName: 'Main gateway',
            rows: [gatewayRow('fable-5.1', 'Fable 5.1')],
          }),
        ],
      }),
    );
    const onSelect = vi.fn();
    const selected = { agentTargetKey: AGENT, providerConnectionId: null, modelId: 'gpt-6.1-sol' };
    const picker = (agentTargetKey: string) => (
      <SessionModelSourceBrowseHandoffContext.Provider
        value={{
          request: { agentTargetKey: AGENT, scope: { connectionId: 'pc_gateway', label: 'Main gateway' }, key: 1 },
          taken: () => {}, browse: () => {},
        }}
      >
        <SessionModelPicker
          multiColumn
          showTitle={false}
          agentTargetKey={agentTargetKey}
          nativeModels={[{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }]}
          providerGroups={[]}
          providerProjectionAuthoritative
          selected={selected}
          sourceBrowse={{ machineId: 'machine-a', serverId }}
          onSelect={onSelect}
        />
      </SessionModelSourceBrowseHandoffContext.Provider>
    );
    const screen = await renderScreen(picker(AGENT));
    await flushHookEffects();
    expect(screen.findByTestId('model-picker-source-scope-back')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('agentInput.model.hiddenFromMainPicker'));
    expect(projectionRequests.at(-1)?.payload).toMatchObject({ sourceConnectionId: 'pc_gateway' });
    expect(onSelect).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('model-picker-source-scope-back');
    expect(screen.findByTestId('model-picker-source-scope-back')).toBeNull();
    expect(screen.findByType(SelectionList).props.selectedOptionId).toBe(sessionModelSelectionKey(selected));
    expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(selected)}`)).not.toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    await screen.unmount();

    const other = await renderScreen(picker('agent:happier.agent.claude/claude'));
    await flushHookEffects();
    expect(other.findByTestId('model-picker-source-scope-back')).toBeNull();
  });
});
