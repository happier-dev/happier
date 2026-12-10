import * as React from 'react';
import * as purposeChoices from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';
import * as metadataEngine from '@/sync/engine/settings/connectedMetadataCatalogEngine';
import { AppShellPluginUiProjectionProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createDeferred, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsHarness, createProviderSettingsAccountHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { observeMachinePresenceForTest } from '@/dev/testkit/harness/machinePresence';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { usePluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { CONNECTED_ACCOUNT_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';

import { renderScreen as renderBaseScreen } from '@/dev/testkit';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { storage } from '@/sync/domains/state/storageStore';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';

const initialStorageState = storage.getState();

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routeState = vi.hoisted(() => ({ pathname: '/settings/providers/cpx-moving' }));
const connectedAccountState = vi.hoisted(() => ({
  additionalAccounts: [] as Array<Record<string, unknown>>,
  profileId: 'account-a' as string,
}));
const descriptorSource = { readable: true, status: 'ready' as 'ready' | 'loading' };
const homeIdentity = 'srv_purpose_chooser';
const descriptor = ConnectedAccountUiProjectionEntryV1Schema.parse({
  id: 'gateway', serviceId: 'gateway', pluginId: 'acme.managed.provider',
  provenance: 'external', sourceKind: 'test', title: 'Acme Gateway account',
  authentication: { defaultModeId: 'oauth', modes: [{
    id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'http://127.0.0.1:4000/auth/callback',
    pkce: 'required', outcomeReconciliation: 'none',
  }] },
  capabilities: [], availability: { state: 'available', reason: 'ready' }, diagnostics: [],
});
// The existing daemon/HTTP harness keeps AppShell projection and feature owners real.
vi.mock('socket.io-client', async importOriginal =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Substitute Metro's deferred module loading only; catalog refresh executes the real Action.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const accountHarness = createProviderSettingsAccountHarness();
const features = (qualifiedAccounts = true) => createRootLayoutFeaturesResponse({
  features: { connectedServices: { enabled: true }, plugins: { enabled: true,
    ui: { enabled: true, reactNativeBundles: { enabled: true } } } },
  capabilities: { connectedServices: { qualifiedAccounts: qualifiedAccounts ? { protocolVersion: 4 } : undefined } },
});
let descriptorGate = createDeferred<void>();
const disposeLoader = await installRealActionExecutorModuleLoader();
beforeEach(async () => {
  descriptorGate = createDeferred<void>();
  rpc.reset();
  rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () => {
    if (descriptorSource.status === 'loading') await descriptorGate.promise;
    return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
      protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {
        connectedAccounts: { family: 'connectedAccounts',
          entriesById: descriptorSource.readable ? { 'acme.managed.provider/gateway': descriptor } : {} },
      } },
    });
  });
  await accountHarness.restore({ currentAccount: true, serverIdentityId: homeIdentity, features: features() });
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the restored Account scope');
  observeMachinePresenceForTest(scope, rpc.state.machines.map(machine => machine.id));
});
afterAll(() => { descriptorGate.resolve(); disposeLoader(); });

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ pathname: () => routeState.pathname }).module;
});

vi.mock('@expo/vector-icons', () => ({
  Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props),
}));


function seedAccountProfile() {
  storage.setState({
    profile: AccountProfileSchema.parse({
      ...profileDefaults,
      id: connectedAccountState.profileId,
      connectedAccountsV4: [{
        ref: {
          service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
          accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af',
        },
        status: 'connected',
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        configurationReady: true,
        configurationRevision: null,
        displayName: 'Personal OpenAI',
        scopes: [],
      }, ...connectedAccountState.additionalAccounts],
      connectedAccountGroupsV4: [],
    }),
    settings: {
      ...settingsDefaults,
    },
  });
}

function ChooserProjectionFixture({ children }: React.PropsWithChildren) {
  // The App Shell observes projection updates passively. Establish the initial
  // descriptor read through the real Machine projection owner.
  usePluginUiProjectionCurrentness({
    machineId: rpc.state.machines[0]?.id,
    serverId: accountHarness.serverId,
    sections: CONNECTED_ACCOUNT_PROJECTION_SECTIONS,
  });
  return <AppShellPluginUiProjectionProvider>{children}</AppShellPluginUiProjectionProvider>;
}

async function renderScreen(element: React.ReactElement) {
  seedAccountProfile();
  const screen = await renderBaseScreen(element, { wrapper: ChooserProjectionFixture });
  if (descriptorSource.status !== 'loading') {
    await vi.waitFor(() => {
      const reads = rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
      expect(getConnectedServiceRegistrySnapshot().status, `Machine descriptor requests: ${reads.length}`).toBe('ready');
    });
  }
  return screen;
}

afterEach(async () => {
  descriptorGate.resolve();
  standardCleanup();
  await accountHarness.reset();
  storage.setState(initialStorageState, true);
  routeState.pathname = '/settings/providers/cpx-moving';
  connectedAccountState.additionalAccounts = [];
  connectedAccountState.profileId = 'account-a';
  descriptorSource.readable = true;
  descriptorSource.status = 'ready';
});

type Screen = Awaited<ReturnType<typeof renderBaseScreen>>;

function openMenuNode(screen: Screen) {
  const menu = screen.findAllByType(DropdownMenu).find(node => node.props.open === true);
  if (!menu) throw new Error('Expected the purpose-target menu to be open');
  return menu;
}

function hasOpenMenu(screen: Screen) {
  return screen.findAllByType(DropdownMenu).some(node => node.props.open === true);
}

/** The open menu's choices and Refresh, read through the shared DropdownMenu's own item and select contract. */
function purposeMenu(screen: Screen) {
  const items: ReadonlyArray<DropdownMenuItem> = openMenuNode(screen).props.items;
  const options = items.filter(item => item.category === 'targets').map(item => ({
    id: item.id, label: item.title, subtitle: item.subtitle, accessibilityLabel: item.accessibilityLabel,
    disabled: item.disabled === true, checked: item.checked === true,
  }));
  const reload = items.find(item => item.testID?.endsWith(':reload'));
  return {
    options,
    select: async (id: string) => { await act(async () => { openMenuNode(screen).props.onSelect(id); }); },
    refresh: reload ? {
      status: reload.subtitle,
      refreshing: reload.loading === true,
      onRefresh: () => { openMenuNode(screen).props.onSelect(reload.id); },
    } : null,
  };
}

/** DropdownMenu opens on the next frame after its trigger's press (its own scheduling). */
const nextFrame = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

async function closePurposeMenu(screen: Screen) {
  await act(async () => { openMenuNode(screen).props.onOpenChange(false); });
}

function findItemByTestId(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return screen.findAllByType(Item).find((node) => node.props?.testID === testID);
}

describe('ConnectedAccountPurposeTargetChooser', () => {
  it('keeps eight closed slots free of option builds and label demand across a 200-account update', async () => {
    const choices = vi.spyOn(purposeChoices, 'buildConnectedAccountPurposeTargetChoices');
    const observe = metadataEngine.observeConnectedMetadataCatalog;
    const released = vi.fn();
    // Observe the real demand lifecycle; both acquisition and release still run their owner.
    const demand = vi.spyOn(metadataEngine, 'observeConnectedMetadataCatalog').mockImplementation(scope => {
      const release = observe(scope);
      return () => { released(); release(); };
    });
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const runtime = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previousApplied = runtime.getAppliedActiveServerSnapshot();
    const previousAvailable = runtime.isAppliedActiveServerRuntimeAvailable();
    const activeServer = getActiveServerSnapshot();
    runtime.publishAppliedActiveServerSnapshot(activeServer);
    connectedAccountState.additionalAccounts = Array.from({ length: 199 }, (_, index) => ({
      ref: { service: { pluginId: 'acme.managed.provider', localId: 'gateway' }, accountId: `account-${index}` },
      status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true,
      configurationRevision: null, displayName: `Other ${index}`, scopes: [],
    }));
    const commits = vi.fn();
    const screen = await renderScreen(<View>{Array.from({ length: 8 }, (_, index) => (
      <React.Profiler key={index} id={`slot-${index}`} onRender={commits}>
        <ConnectedAccountPurposeTargetChooser testID={`slot-${index}`} localizedTextPluginId="acme.provider.author"
          declaration={{ purpose: `slot-${index}`, service: { pluginId: 'acme.managed.provider', localId: 'gateway' } }}
          value={{ kind: 'account', account: {
            service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
            accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af',
          } }} onChange={() => undefined} />
      </React.Profiler>
    ))}</View>);
    let unmounted = false;
    try {
      expect(choices).toHaveBeenCalledTimes(0);
      expect(demand).toHaveBeenCalledTimes(0);
      commits.mockClear();
      await act(async () => {
        const profile = storage.getState().profile;
        storage.setState({ profile: { ...profile, connectedAccountsV4: (profile.connectedAccountsV4 ?? []).map((account, index) =>
          index === 199 ? { ...account, displayName: 'Changed unrelated account' } : account) } });
      });
      expect(commits).toHaveBeenCalledTimes(0);
      expect(choices).toHaveBeenCalledTimes(0);
      expect(demand).toHaveBeenCalledTimes(0);
      await act(async () => { findItemByTestId(screen, 'slot-0')?.props.onPress(); await nextFrame(); });
      expect(choices).toHaveBeenCalledTimes(1);
      expect(demand).toHaveBeenCalledTimes(1);
      expect(purposeMenu(screen).options).toHaveLength(201);
      await act(async () => {
        const profile = storage.getState().profile;
        storage.setState({ profile: { ...profile, connectedAccountsV4: (profile.connectedAccountsV4 ?? []).map((account, index) =>
          index === 0 ? { ...account, displayName: 'Current personal account' } : account) } });
      });
      expect(purposeMenu(screen).options.some(option => option.label === 'Current personal account')).toBe(true);
      expect(findItemByTestId(screen, 'slot-0')?.props.detail).toBe('Current personal account');
      await closePurposeMenu(screen);
      expect(hasOpenMenu(screen)).toBe(false);
      expect(released).toHaveBeenCalledTimes(1);
      choices.mockClear();
      await act(async () => {
        const profile = storage.getState().profile;
        storage.setState({ profile: { ...profile, connectedAccountsV4: [...(profile.connectedAccountsV4 ?? [])] } });
      });
      expect(choices).toHaveBeenCalledTimes(0);
      expect(demand).toHaveBeenCalledTimes(1);
      await act(async () => { findItemByTestId(screen, 'slot-0')?.props.onPress(); await nextFrame(); });
      expect(demand).toHaveBeenCalledTimes(2);
      expect(purposeMenu(screen).options.some(option => option.label === 'Current personal account')).toBe(true);
      await screen.unmount();
      unmounted = true;
      expect(released).toHaveBeenCalledTimes(2);
    } finally {
      if (!unmounted) await screen.unmount();
      choices.mockRestore(); demand.mockRestore();
      runtime.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    }
  });

  it('keeps an Account-scoped purpose target inert when its enclosing Administration target is foreign', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const onChange = vi.fn();
    const screen = await renderScreen(
      <ConnectedAccountPurposeTargetChooser
        testID="agent-connected-account-purpose:primary"
        localizedTextPluginId="acme.provider.author"
        declaration={{
          purpose: 'primary',
          service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
          required: false,
        }}
        value={null}
        onChange={onChange}
        disabled
        disabledReason="Switch server Accounts to continue"
      />,
    );

    const trigger = findItemByTestId(screen, 'agent-connected-account-purpose:primary');
    expect(trigger?.props).toMatchObject({
      disabled: true,
      detail: 'Switch server Accounts to continue',
      onPress: undefined,
    });
    expect(hasOpenMenu(screen)).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('names its purpose and choices in words, never by routing identity', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const props = {
      testID: 'provider-connection-managed-purpose-chooser:openai-upstream',
      localizedTextPluginId: 'acme.provider.author',
      declaration: {
        purpose: 'openai-upstream',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        title: { key: 'managed.openaiPurpose', fallback: 'Use OpenAI upstream account' },
        required: true,
      },
      value: null,
      onChange: vi.fn(),
      onReload: vi.fn(),
      reloadSubtitle: 'settingsProviders.status.disabled',
    };
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser {...props} />);
    const trigger = findItemByTestId(screen, props.testID);

    expect(trigger?.props).toEqual(expect.objectContaining({
      title: 'Use OpenAI upstream account',
      accessibilityLabel: 'Use OpenAI upstream account · Choose an account or group',
      // One message per state: the value says what to do, the row does not repeat it (DESIGN-ACCEPT-OWNED-1202 §3 Vercel a).
      detail: 'Choose an account or group',
      subtitle: undefined,
    }));
    expect(trigger?.props.title).not.toContain('openai-upstream');
    // With no translation Resource, the real resolver preserves the author's fallback.
    expect(trigger?.props.title).toBe(props.declaration.title.fallback);
    expect(trigger?.props.title).not.toContain('acme.managed.provider');
    expect(trigger?.props.title).not.toContain('gateway');
    await act(async () => {
      trigger?.props.onPress();
      await nextFrame();
    });
    const options = purposeMenu(screen).options;
    expect(options).toEqual(expect.arrayContaining([
      expect.objectContaining({
        label: 'Personal OpenAI',
        accessibilityLabel: 'Acme Gateway account · Personal OpenAI',
        disabled: false,
      }),
    ]));
    // The canonical accountId is routing identity, not copy: it may key the row
    // and its testID, but no field a user reads or a screen reader speaks.
    for (const item of options) {
      expect(item.label).not.toContain('35f1d8ec-633c-4bda-9e0d-7055ac95b8af');
      expect(item.subtitle ?? '').not.toContain('35f1d8ec-633c-4bda-9e0d-7055ac95b8af');
      expect(item.accessibilityLabel ?? '').not.toContain('35f1d8ec-633c-4bda-9e0d-7055ac95b8af');
    }
  });

  it('offers the entitled Team selections only when its surface supplies the Team catalog', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const { TeamCredentialResourceCatalogEntryV1Schema } = await import('@happier-dev/protocol/teams');
    const service = { pluginId: 'acme.managed.provider', localId: 'gateway' };
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id: 'resource-pool',
      teamId: 'team-acme',
      displayName: { content: { t: 'plain', v: 'Acme shared pool' }, recipientEnvelope: null },
      resourceRevision: 3,
      readiness: { kind: 'available' },
      recoveryAction: null,
      mayBroker: true,
      mayReceiveDirect: false,
      directMaterialState: 'never_delivered',
      sessionUsePolicy: 'personal_allowed',
      providerModels: [],
      connectedServiceSelections: [
        { source: 'team_resource', resourceId: 'resource-pool', deliveryMode: 'brokered' },
      ],
      sourcePresentation: { kind: 'connected_service', service },
    });
    const onChange = vi.fn();
    const props = {
      testID: 'agent-connected-account-purpose:subscription',
      localizedTextPluginId: 'acme.provider.author',
      declaration: { purpose: 'subscription', service, required: true },
      value: null,
      onChange,
    };
    const withoutCatalog = await renderScreen(<ConnectedAccountPurposeTargetChooser {...props} />);
    await act(async () => {
      findItemByTestId(withoutCatalog, props.testID)?.props.onPress();
      await nextFrame();
    });
    expect(purposeMenu(withoutCatalog).options
      .some((option) => option.label === 'Acme shared pool')).toBe(false);

    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      {...props}
      teamCredentialCatalog={{
        resources: [resource],
        displayNames: { [resource.id]: 'Acme shared pool' },
        teamNameById: { 'team-acme': 'Acme' },
        resourceStatusByKey: new Map([['team-acme:resource-pool', { kind: 'current' as const }]]),
      }}
    />);
    await act(async () => {
      findItemByTestId(screen, props.testID)?.props.onPress();
      await nextFrame();
    });
    const teamOption = purposeMenu(screen).options
      .find((option) => option.label === 'Acme shared pool');
    expect(teamOption).toEqual(expect.objectContaining({ disabled: false }));
    if (!teamOption) throw new Error('Expected the entitled Team option');
    await purposeMenu(screen).select(teamOption.id);
    // The Team choice reaches the writer as the canonical Team selection of
    // its Team, never as a purpose target (lane 10 child 02 :271).
    expect(onChange).toHaveBeenCalledWith(null, {
      teamId: 'team-acme',
      selection: { source: 'team_resource', resourceId: 'resource-pool', deliveryMode: 'brokered' },
    });
  });

  it('labels a selected target and an indeterminate transport without raw purpose identifiers', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const props = {
      testID: 'provider-connection-managed-purpose-chooser:openai-upstream',
      localizedTextPluginId: 'acme.provider.author',
      declaration: {
        purpose: 'openai-upstream',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        title: 'Use OpenAI upstream account',
        required: true,
      },
      value: {
        kind: 'account' as const,
        account: {
          service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
          accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af',
        },
      },
      onChange: vi.fn(),
    };
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser {...props} />);
    const trigger = findItemByTestId(screen, props.testID);

    expect(trigger?.props.accessibilityLabel).toBe(
      'Use OpenAI upstream account · Acme Gateway account · Personal OpenAI',
    );

    await act(async () => {
      primeServerFeaturesSnapshot({ serverId: accountHarness.serverId, snapshot: { status: 'error', reason: 'network' } });
    });

    expect(findItemByTestId(screen, props.testID)?.props.accessibilityLabel).toBe(
      `Use OpenAI upstream account · ${t('common.loading')}`,
    );
  });

  it('keeps a saved qualified target loading until the Account profile is hydrated', async () => {
    connectedAccountState.profileId = '';
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const selected = {
      kind: 'account' as const,
      account: {
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af',
      },
    };
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID="provider-connection-managed-purpose-chooser:hydrating"
      localizedTextPluginId="acme.provider.author"
      declaration={{
        purpose: 'openai-upstream',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        required: true,
      }}
      value={selected}
      onChange={vi.fn()}
    />);

    const trigger = findItemByTestId(screen, 'provider-connection-managed-purpose-chooser:hydrating');
    expect(trigger?.props).toEqual(expect.objectContaining({
      detail: t('common.loading'),
    }));

    connectedAccountState.profileId = 'account-a';
    await act(async () => {
      seedAccountProfile();
      await screen.update(<ConnectedAccountPurposeTargetChooser
        testID="provider-connection-managed-purpose-chooser:hydrating"
        localizedTextPluginId="acme.provider.author"
        declaration={{
          purpose: 'openai-upstream',
          service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
          required: true,
        }}
        value={selected}
        onChange={vi.fn()}
      />);
    });
    expect(findItemByTestId(screen, 'provider-connection-managed-purpose-chooser:hydrating')?.props.detail)
      .toBe('Personal OpenAI');
  });

  it('distinguishes legacy transport from a deleted target and required-unset prompt', async () => {
    primeServerFeaturesSnapshot({ serverId: accountHarness.serverId, snapshot: { status: 'ready', features: features(false) } });
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const selected = {
      kind: 'account' as const,
      account: {
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af',
      },
    };
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID="provider-connection-managed-purpose-chooser:legacy"
      localizedTextPluginId="acme.provider.author"
      declaration={{
        purpose: 'openai-upstream',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        required: true,
      }}
      value={selected}
      onChange={vi.fn()}
    />);

    expect(findItemByTestId(screen, 'provider-connection-managed-purpose-chooser:legacy')?.props).toEqual(
      expect.objectContaining({
        subtitle: undefined,
        detail: t('connectedServices.purposeTargets.legacyUnavailable'),
      }),
    );

    primeServerFeaturesSnapshot({ serverId: accountHarness.serverId, snapshot: { status: 'ready', features: features() } });
    connectedAccountState.additionalAccounts = [];
  connectedAccountState.profileId = 'account-a';
    await act(async () => {
      await screen.update(<ConnectedAccountPurposeTargetChooser
        testID="provider-connection-managed-purpose-chooser:legacy"
        localizedTextPluginId="acme.provider.author"
        declaration={{
          purpose: 'openai-upstream',
          service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
          required: true,
        }}
        value={{ ...selected, account: { ...selected.account, accountId: 'deleted' } }}
        onChange={vi.fn()}
      />);
    });
    expect(findItemByTestId(screen, 'provider-connection-managed-purpose-chooser:legacy')?.props.detail).toBe('Unavailable');
  });

  it('keeps Refresh inside its menu and reflects the reload there', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    let finishReload: () => void = () => undefined;
    const onReload = vi.fn(() => new Promise<void>((resolve) => { finishReload = resolve; }));
    const testID = 'agent-connected-account-purpose:primary';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={{
        purpose: 'primary',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        required: false,
      }}
      value={null}
      onChange={vi.fn()}
      onReload={onReload}
      reloadSubtitle="Ready"
    />);

    // The page carries one row per purpose: the choice itself, never a bare Refresh row.
    expect(screen.findAllByType(Item).map((node) => node.props.testID)).toEqual([testID]);

    await act(async () => {
      findItemByTestId(screen, testID)?.props.onPress();
      await nextFrame();
    });
    const shown = purposeMenu(screen).refresh;
    expect(shown).toEqual(expect.objectContaining({ status: 'Ready', refreshing: false }));
    expect(openMenuNode(screen).props.items.find((item: DropdownMenuItem) => item.testID === `${testID}:reload`)?.keepMenuOpen).toBe(true);

    await act(async () => {
      shown?.onRefresh();
    });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(purposeMenu(screen).refresh?.refreshing).toBe(true);

    await act(async () => {
      finishReload();
    });
    expect(purposeMenu(screen).refresh?.refreshing).toBe(false);
  });

  it('re-reads the connected-account descriptors together with the owner reload from the same open menu', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const onReload = vi.fn(async () => undefined);
    const testID = 'agent-connected-account-purpose:primary';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={{ purpose: 'primary', service: { pluginId: 'acme.managed.provider', localId: 'gateway' }, required: false }}
      value={null}
      onChange={vi.fn()}
      onReload={onReload}
      reloadSubtitle="Ready"
    />);
    await act(async () => { findItemByTestId(screen, testID)?.props.onPress(); await nextFrame(); });
    const shown = purposeMenu(screen).refresh!;
    const readsBeforeRefresh = rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).length;
    await act(async () => { shown.onRefresh(); });
    expect(onReload).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).length).toBeGreaterThan(readsBeforeRefresh));
  });

  it('turns an unreadable-descriptor choice usable in the same open menu once Refresh re-reads a recovered source', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    descriptorSource.readable = false;

    const testID = 'agent-connected-account-purpose:primary';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={{ purpose: 'primary', service: { pluginId: 'acme.managed.provider', localId: 'gateway' }, required: false }}
      value={null}
      onChange={vi.fn()}
      reloadSubtitle={t('connectedServices.purposeTargets.serviceLookupFailed')}
    />);
    await act(async () => { findItemByTestId(screen, testID)?.props.onPress(); await nextFrame(); });
    const account = () => purposeMenu(screen).options.find((option) => option.subtitle?.includes('Personal OpenAI') || option.id.includes('35f1d8ec'))!;
    expect(account().disabled).toBe(true);
    expect(account().subtitle).toContain(t('connectedServices.purposeTargets.serviceLookupFailed'));
    descriptorSource.readable = true;
    await act(async () => { purposeMenu(screen).refresh!.onRefresh(); });
    // The same menu stays open and its row turns usable.
    await vi.waitFor(() => expect(account().disabled).toBe(false));
  });

  it('says Loading, not a failed check, while the descriptor registry is still answering', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    descriptorSource.readable = false;
    descriptorSource.status = 'loading';
    const testID = 'agent-connected-account-purpose:primary';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={{ purpose: 'primary', service: { pluginId: 'acme.managed.provider', localId: 'gateway' }, required: false }}
      value={null}
      onChange={vi.fn()}
    />);
    await act(async () => { findItemByTestId(screen, testID)?.props.onPress(); await nextFrame(); });
    const subtitles = purposeMenu(screen).options.map((option) => option.subtitle ?? '').join('|');
    expect(subtitles).toContain(t('common.loading'));
    expect(subtitles).not.toContain(t('connectedServices.purposeTargets.serviceLookupFailed'));
  });

  it('does not reload another registry scope when the surface supplies its own registry', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const testID = 'agent-connected-account-purpose:scoped';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={{ purpose: 'primary', service: { pluginId: 'acme.managed.provider', localId: 'gateway' }, required: false }}
      value={null}
      onChange={vi.fn()}
      onReload={vi.fn(async () => undefined)}
      reloadSubtitle="Ready"
      registry={{ scopeKey: 'other', status: 'ready', errorReason: null, entries: [] }}
    />);
    await act(async () => { findItemByTestId(screen, testID)?.props.onPress(); await nextFrame(); });
    const shown = purposeMenu(screen).refresh!;
    const readsBeforeRefresh = rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).length;
    await act(async () => { shown.onRefresh(); });
    expect(rpc.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toHaveLength(readsBeforeRefresh);
  });

  it('draws a page row as the shared field select, saying the pool summary or what repairs it', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
    const service = { pluginId: 'acme.managed.provider', localId: 'gateway' };
    const pool = (groupId: string, displayName: string, members: string[]) => ({
      v: 1, ref: { service, groupId }, incarnation: `row-${groupId}`, displayName,
      policy: { v: 2, strategy: 'expiry_first', autoSwitch: true },
      activeConnectedAccountId: members[0] ?? null, generation: 1, runtimeStateRevision: 1, state: { status: 'ready' },
      createdAt: 1, updatedAt: 1,
      members: members.map((connectedAccountId) => ({ v: 1, connectedAccountId, priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 })),
    });
    const testID = 'provider-gateway-slot:openai';
    const render = (groupId: string) => (
      <ListPresentationProvider value="page">
        <ConnectedAccountPurposeTargetChooser testID={testID} localizedTextPluginId="acme.provider.author"
          declaration={{ purpose: 'openai', service, required: false }}
          value={{ kind: 'group', service, groupId }} onChange={vi.fn()} />
      </ListPresentationProvider>
    );
    const screen = await renderScreen(<View />);
    await act(async () => {
      storage.setState({ profile: AccountProfileSchema.parse({ ...storage.getState().profile,
        connectedAccountGroupsV4: [pool('work', 'Work pool', ['35f1d8ec-633c-4bda-9e0d-7055ac95b8af']), pool('codex', 'Codex pool', [])] }) });
      await screen.update(render('work'));
    });
    const row = () => findItemByTestId(screen, testID)!;
    // The value lives in the bordered field (lab GW1), not as a navigation row's detail.
    expect(row().props).toMatchObject({ fieldAccessory: true, accessoryLayout: 'adaptive', showChevron: false });
    expect(row().props.detail).toBeUndefined();
    expect(row().props.rightElement).toBeTruthy();
    expect(row().props.subtitle).toBe('1 account · using Personal OpenAI');
    // A saved pool that cannot serve (D14) keeps its value and says what fixes it.
    await act(async () => { await screen.update(render('codex')); });
    expect(row().props.subtitle).toBe(t('connectedServices.purposeTargets.poolEmpty'));
    await act(async () => { row().props.onPress(); await nextFrame(); });
    expect(purposeMenu(screen).options.length).toBeGreaterThan(0);
  });

  it('offers accounts only, and asks for an account, when its consumer stores one exact account', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const service = { pluginId: 'acme.managed.provider', localId: 'gateway' };
    const testID = 'relay-access:credential:tunnel.manage';
    const render = (accountsOnly: boolean) => (
      <ConnectedAccountPurposeTargetChooser testID={testID} localizedTextPluginId="acme.provider.author"
        declaration={{ purpose: 'tunnel.manage', service, required: true }}
        value={null} onChange={vi.fn()} accountsOnly={accountsOnly} />
    );
    const screen = await renderScreen(<View />);
    await act(async () => {
      storage.setState({ profile: AccountProfileSchema.parse({ ...storage.getState().profile,
        connectedAccountGroupsV4: [{
          v: 1, ref: { service, groupId: 'work' }, incarnation: 'row-work', displayName: 'Work pool',
          policy: { v: 2, strategy: 'expiry_first', autoSwitch: true },
          activeConnectedAccountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af', generation: 1, runtimeStateRevision: 1,
          state: { status: 'ready' }, createdAt: 1, updatedAt: 1,
          members: [{ v: 1, connectedAccountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af', priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }],
        }] }) });
      await screen.update(render(false));
    });
    const row = () => findItemByTestId(screen, testID)!;
    const offeredLabels = async () => {
      await act(async () => { row().props.onPress(); await nextFrame(); });
      const labels = purposeMenu(screen).options.map((option) => option.label);
      await closePurposeMenu(screen);
      return labels;
    };
    expect(await offeredLabels()).toEqual(expect.arrayContaining(['Personal OpenAI', 'Work pool']));

    await act(async () => { await screen.update(render(true)); });
    expect(row().props.detail).toBe(t('connectedServices.purposeTargets.requiredAccountPrompt'));
    const accountsOnly = await offeredLabels();
    expect(accountsOnly).toContain('Personal OpenAI');
    expect(accountsOnly).not.toContain('Work pool');
  });

  it('names an unset optional purpose in words, from the consumer when it knows what unset means', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const declaration = {
      purpose: 'primary',
      service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
      required: false,
    };
    const testID = 'agent-connected-account-purpose:primary';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={declaration}
      value={null}
      onChange={vi.fn()}
    />);
    expect(findItemByTestId(screen, testID)?.props.detail).toBe('Not set');

    await act(async () => {
      await screen.update(<ConnectedAccountPurposeTargetChooser
        testID={testID}
        localizedTextPluginId="acme.provider.author"
        declaration={declaration}
        value={null}
        noneLabel="Claude’s own sign-in"
        onChange={vi.fn()}
      />);
    });
    expect(findItemByTestId(screen, testID)?.props.detail).toBe('Claude’s own sign-in');
    await act(async () => {
      findItemByTestId(screen, testID)?.props.onPress();
      await nextFrame();
    });
    const options = purposeMenu(screen).options;
    expect(options[0]).toEqual(expect.objectContaining({ id: 'none', label: 'Claude’s own sign-in' }));
  });

  it('falls back to the canonical service display name for a legacy titleless purpose', async () => {
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID="provider-connection-managed-purpose-chooser:openai-upstream"
      localizedTextPluginId="acme.provider.author"
      declaration={{
        purpose: 'openai-upstream',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        required: true,
      }}
      value={null}
      onChange={vi.fn()}
    />);
    const trigger = findItemByTestId(screen, 'provider-connection-managed-purpose-chooser:openai-upstream');

    expect(trigger?.props).toEqual(expect.objectContaining({
      title: 'Acme Gateway account',
      accessibilityLabel: 'Acme Gateway account · Choose an account or group',
    }));
  });

  it('hands 601 account rows to the shared automatic virtualization owner without a local limit', async () => {
    connectedAccountState.additionalAccounts = Array.from({ length: 600 }, (_, index) => ({
      ref: {
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        accountId: `scale-account-${String(index).padStart(4, '0')}`,
      },
      status: 'connected',
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned',
      credentialRevision: `csr_${String(index).padStart(22, '0')}`,
      configurationReady: true,
      configurationRevision: null,
      displayName: `Scale account ${index}`,
      scopes: [],
    }));
    const { ConnectedAccountPurposeTargetChooser } = await import('./ConnectedAccountPurposeTargetChooser');
    const testID = 'provider-connection-managed-purpose-chooser:scale';
    const screen = await renderScreen(<ConnectedAccountPurposeTargetChooser
      testID={testID}
      localizedTextPluginId="acme.provider.author"
      declaration={{
        purpose: 'openai-upstream',
        service: { pluginId: 'acme.managed.provider', localId: 'gateway' },
        title: 'Use OpenAI upstream account',
        required: true,
      }}
      value={null}
      onChange={vi.fn()}
    />);

    await act(async () => {
      findItemByTestId(screen, testID)?.props.onPress();
      await nextFrame();
    });

    // Every choice reaches the menu, whose list owner windows a long inventory itself.
    const options = purposeMenu(screen).options;
    expect(options).toHaveLength(601);
    expect(options[0]?.label).toBe('Personal OpenAI');
    expect(options.map((option) => option.label)).toContain('Scale account 599');
  });
});
