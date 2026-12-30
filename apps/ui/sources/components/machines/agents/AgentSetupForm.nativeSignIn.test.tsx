import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  renderHook,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { buildMachineAgentInventoryDescriptors, type MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { machineAgentSignInTerminalKey } from '@happier-dev/protocol/daemon/agentSignIn';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '../../../../../../packages/plugins/codex/src/manifest';

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const boundary = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn() }));
// The Machine RPC transport and the dialog host are the boundaries; the form, sign-in owner, Action executor
// and the one start sequence stay real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => createServerScopedMachineRpcBoundaryMock(boundary.rpc),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      spies: { confirm: boundary.confirm },
    }).module,
);
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { Modal } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');
const { refreshMachineAgents } = await import('@/agents/machineAgents/useMachineAgents');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { useServerCredentialAccountScopeBinding } =
  await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { serverAccountScopedResourceKey } =
  await import('@/sync/domains/scope/serverAccountScope');
const { machineAgentInventoryStore } =
  await import('@/agents/machineAgents/machineAgentInventoryStore');
const { getAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
const { AgentSetupForm } = await import('./AgentSetupForm');
const { AgentSignInTerminalHostProvider } = await import('./signInTerminalHost');
const { t } = await import('@/text');

const codexService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const purposesPath = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
const installed: MachineAgentInventoryItem = {
  agentId: 'codex',
  title: 'Codex',
  installed: true,
  version: '1',
  latestVersion: null,
  update: { supported: false, command: null },
  signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
  platform: { supported: true },
  install: {
    available: true,
    mode: 'managed',
    sizeBytes: null,
    guideUrl: null,
  },
  dependencies: [],
};

// What a daemon projects for the installed Codex plugin: its own manifest, so the launches are the ones it declares.
function codexProjection(hasService: boolean) {
  const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(
    CODEX_MANIFEST.contributes?.connectedAccountDescriptors?.find(entry => entry.id === codexService.localId),
  );
  return PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: hasService ? {
    connectedAccounts: { family: 'connectedAccounts', entriesById: {
      'happier.agent.codex/openai-codex': projectConnectedAccountDescriptorV1({
        descriptor,
        serviceId: codexService.localId, pluginId: codexService.pluginId,
        provenance: 'first_party', sourceKind: 'bundled',
        availability: { state: 'available', reason: 'resolved' }, diagnostics: [],
      }),
    } },
  } : {}, agentsById: { codex: {
    id: 'codex', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex, title: 'Codex', cli: CODEX_MANIFEST.contributes?.agents?.[0]?.cli,
    ...(hasService ? { connectedAccounts: [{ purpose: 'primary', service: codexService, credentialKinds: ['oauth'] }] } : {}),
    capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
  } } });
}

afterEach(() => standardCleanup());

/** Agent Setup on one Machine whose daemon Prepare places the Codex login in `signInScope`. */
async function renderAgentSetup(signInScope: 'machineOwner' | 'sharedAgent' | 'member', machineId = `${signInScope}-devbox`, definitionId?: string,
  onAverys?: Readonly<{ role: 'use' | 'manage'; ownUser?: boolean }>, terminalHost?: React.ComponentProps<typeof AgentSignInTerminalHostProvider>['host'], defaultMode?: 'saved' | 'refused', ready = false) {
  const projection = codexProjection(Boolean(defaultMode));
  const agentId = definitionId ? buildConfiguredAcpAgentSelectionV1(definitionId).agentId : 'codex';
  const item: MachineAgentInventoryItem = definitionId ? {
    ...installed, agentId, definitionId, title: 'Private ACP',
    signIn: { status: 'unknown', loginSupport: 'login_terminal' },
  } : onAverys ? {
    // The Machine answers for the person who asks: only their own user there can be signed in.
    ...installed, signIn: { ...installed.signIn, status: onAverys.ownUser ? 'signedIn' : 'signedOut' },
    install: { ...installed.install, ...(onAverys.ownUser ? { executionScope: 'member' as const } : {}) },
  } : ready ? { ...installed, signIn: { ...installed.signIn, status: 'signedIn' } } : installed;
  await home.reset();
  boundary.rpc.mockReset();
  boundary.confirm.mockReset();
  const serverId = await home.addHome({
    name: 'Setup',
    serverUrl: 'https://agent-setup.invalid',
    accountId: 'fixture-account',
  });
  // One Machine per case: the sign-in owner keeps each (Account, Machine, Agent) state across mounts.
  const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'fixture-account', machine: { activeAt: Date.now(),
    ...(onAverys ? { isShared: true, access: { custodian: { accountId: 'avery', displayName: 'Avery' }, role: onAverys.role,
      resourceMode: 'plain' as const, accessState: 'ready' as const } } : {}) } });
  const fixture = createPlainMachineRowFixture({
    id: machineId,
    accountId: 'fixture-account',
    machine,
  });
  if (definitionId) {
    home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, { body: AcpCatalogRowReadResponseV1Schema.parse({
      status: 'present',
      revision: 1,
      content: { t: 'plain', v: { v: 1, definitions: [{
        id: definitionId,
        name: definitionId,
        title: item.title,
        launch: { kind: 'command', command: 'custom-acp', args: ['serve'] },
        auth: { support: 'login_terminal', loginCommand: { command: 'custom-acp', args: ['login'] } },
        env: {},
        createdAt: 1,
        updatedAt: 1,
      }] } },
    }) });
  }
  const scope = { serverId, accountId: 'fixture-account' };
  if (ready) {
    const defaults = createRootLayoutFeaturesResponse();
    const features = FeaturesResponseSchema.parse({ ...defaults, capabilities: {
      ...defaults.capabilities,
      connectedServices: { ...defaults.capabilities.connectedServices, qualifiedAccounts: { protocolVersion: 4 } },
    } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const profile = AccountProfileSchema.parse({
      id: 'fixture-account',
      connectedAccountsV4: [{
        ref: { service: codexService, accountId: 'work' }, revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', status: 'connected', kind: 'oauth', authenticationModeId: 'oauth',
        configurationReady: true, configurationRevision: null, displayName: 'Work account', scopes: [],
      }],
    });
    home.answer(serverId, 'GET /v1/account/profile', { body: profile });
    // Changing sign-in starts from an already loaded Account and its working default.
    await act(async () => {
      storage.getState().activateProfileScope(scope);
      storage.getState().applyProfileForScope(scope, profile);
    });
  }
  const launchOrder: string[] = [];
  if (defaultMode) {
    home.answer(serverId, 'GET /v1/account/encryption/currentness', { body: { mode: 'plain', version: 1,
      settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    home.answer(serverId, `GET ${purposesPath}`, { body: { status: 'present', revision: 1, content: {
      t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
        purpose: { consumer: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex, purpose: 'primary' },
        target: { kind: 'account', account: { service: codexService, accountId: 'work' } },
      }] } },
    } } });
    home.answer(serverId, `POST ${purposesPath}`, { select: () => {
      launchOrder.push('write');
      return { body: { status: 'updated', revision: 2, cursor: 2 } };
    } });
    if (defaultMode === 'refused') await home.setActionPolicy(serverId, 'connectedServices.accounts.purposeDefault.set', 'ui', 'off');
  }
  home.answer(serverId, '/v1/machines', { body: [fixture] });
  home.answer(serverId, `GET /v1/machines/${machineId}`, {
    body: { machine: fixture },
  });
  await publishMachineInventoryForTest(
    { serverId, accountId: 'fixture-account' },
    [machine],
  );
  await installOwnMachineApprovalReplayBoundary({
    harness: home,
    serverId,
    accountId: 'fixture-account',
    machineId,
  });
  boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload?: { launchId?: string; definitionId?: string } }) => {
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return { protocolVersion: 1, projection };
    if (method === RPC_METHODS.CAPABILITIES_DETECT)
      return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: Date.now(), data: item } } };
    if (method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST)
      return { ok: true, jobs: [] };
    if (method === 'daemon.agents.signIn.prepare') {
      if (payload?.definitionId !== definitionId)
        return { ok: false, errorCode: 'agent_login_unsupported', error: 'agent_login_unsupported' };
      return {
        method: 'native',
        launch: { kind: 'agent_login', agentId, ...(definitionId ? { definitionId } : {}),
          ...(payload?.launchId ? { launchId: payload.launchId } : {}) },
        signInScope,
      };
    }
    if (method === 'daemon.terminal.ensure') {
      launchOrder.push('terminal');
      return { ok: true, terminalId: 'codex-login', reused: false };
    }
    if (method === 'daemon.agents.signIn.status')
      return {
        status: item.signIn.status,
        checkedAt: Date.now(),
        nativeLogin: 'login_terminal',
        connectedServices: [],
        signInScope,
      };
    throw new Error(`Unexpected fixture RPC ${method}`);
  });
  const binding = await renderHook(() =>
    useServerCredentialAccountScopeBinding(serverId),
  );
  await vi.waitFor(() =>
    expect(binding.getCurrent().binding?.scope).toEqual(scope),
  );
  const form = (
    <AgentSetupForm
      serverId={serverId}
      machineId={machineId}
      machineName="Devbox"
      agentId={agentId}
      {...(definitionId ? { definitionId } : {})}
      layout="full"
      testID="agent-setup"
    />
  );
  const screen = await renderScreen(terminalHost
    ? <AgentSignInTerminalHostProvider host={terminalHost}>{form}</AgentSignInTerminalHostProvider> : form);
  if (definitionId) {
    await waitForHomeGovernance(() => expect(getAcpCatalogSnapshot(scope)?.data?.definitions)
      .toEqual([expect.objectContaining({ id: definitionId })]));
  }
  if (ready) {
    const accountLifetime = binding.getCurrent().binding;
    if (!accountLifetime?.isCurrent()) throw new Error('Expected the Home Account to be active');
    await act(async () => refreshMachineAgents({
      serverId, machineId, accountLifetime, agentId, force: true, skipLatestVersion: true,
    }));
  } else await act(async () => {
    machineAgentInventoryStore.publish(
      serverAccountScopedResourceKey(scope, 'machine-agents', machineId),
      {
        status: 'ready',
        items: [item],
        descriptors: definitionId ? [item] : buildMachineAgentInventoryDescriptors(projection),
        lastCheckedAt: Date.now(),
        connectedServicesByAgentId: { [agentId]: defaultMode ? [{
          serviceId: 'happier.agent.codex/openai-codex', title: 'ChatGPT',
          connected: false, healthy: false, profileLabel: null, profiles: [],
        }] : [] },
      },
    );
  });
  if (!definitionId && !onAverys) {
    const expectedControl = ready ? 'agent-setup.changeSignIn' : 'agent-setup.openTerminal';
    await waitForHomeGovernance(() => expect(screen.findByTestId(expectedControl), screen.getTextContent()).not.toBeNull());
  }
  vi.mocked(Modal.show).mockClear();
  const methods = () =>
    boundary.rpc.mock.calls.map(
      ([request]) => (request as { method: string }).method,
    );
  const terminalSheets = () =>
    vi
      .mocked(Modal.show)
      .mock.calls.filter(([modal]) => modal.props && 'target' in modal.props);
  return { screen, binding, methods, terminalSheets, launchOrder };
}

describe('Agent Setup native sign-in into a shared OS user', () => {
  it.each(['setup', 'change sign-in'])('preserves the Agent default on decline and updates it before the confirmed shared login from %s', async entry => {
    const ready = entry === 'change sign-in';
    const { screen, binding, methods, terminalSheets, launchOrder } =
      await renderAgentSetup('sharedAgent', `shared-agent-${entry.replace(' ', '-')}`, undefined, undefined, undefined, 'saved', ready);
    try {
      if (ready) {
        await screen.pressByTestIdAsync('agent-setup.changeSignIn');
        await screen.pressByTestIdAsync('agent-setup.way.native');
      }
      boundary.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() =>
        expect(boundary.confirm).toHaveBeenCalledOnce(),
      );
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('agent-setup.openTerminal'), screen.getTextContent()).not.toBeNull(),
      );
      expect(methods()).toContain('daemon.agents.signIn.prepare');
      expect(methods()).not.toContain('daemon.terminal.ensure');
      expect(terminalSheets()).toHaveLength(0);
      expect(launchOrder).toEqual([]);
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() =>
        expect(
          methods().filter((method) => method === 'daemon.terminal.ensure'),
        ).toHaveLength(1),
      );
      expect(boundary.confirm).toHaveBeenCalledTimes(2);
      expect(terminalSheets()).toHaveLength(1);
      expect(launchOrder).toEqual(['write', 'terminal']);
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it('keeps the terminal closed when the confirmed default change is refused', async () => {
    const { screen, binding, methods, terminalSheets, launchOrder } =
      await renderAgentSetup('sharedAgent', 'shared-agent-refused', undefined, undefined, undefined, 'refused');
    try {
      boundary.confirm.mockResolvedValueOnce(true);
      vi.mocked(Modal.alert).mockClear();
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledWith(
        t('common.error'), t('actionConfirmations.turnedOffUnnamedMessage'), expect.any(Array),
      ));
      expect(boundary.confirm).toHaveBeenCalledOnce();
      expect(methods()).not.toContain('daemon.terminal.ensure');
      expect(terminalSheets()).toHaveLength(0);
      expect(launchOrder).toEqual([]);
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it("launches at once, with the terminal, when the login lands in the requester's own user", async () => {
    const { screen, binding, methods, terminalSheets } =
      await renderAgentSetup('member');
    try {
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() =>
        expect(methods()).toContain('daemon.terminal.ensure'),
      );
      expect(boundary.confirm).not.toHaveBeenCalled();
      expect(terminalSheets()).toHaveLength(1);
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it("tells somebody who manages another person's Machine whose sign-in this replaces", async () => {
    const { screen, binding, methods } = await renderAgentSetup('machineOwner', 'averys-managed-box', undefined, { role: 'manage' });
    try {
      boundary.confirm.mockResolvedValueOnce(false);
      await waitForHomeGovernance(() => expect(screen.findByTestId('agent-setup.openTerminal'), screen.getTextContent()).not.toBeNull());
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() => expect(boundary.confirm).toHaveBeenCalledOnce());
      expect(boundary.confirm.mock.calls[0]?.[1])
        .toBe(t('machinePresets.setup.tab.signInReplacesOwner', { owner: 'Avery', account: 'Codex', machine: 'Devbox' }));
      expect(methods()).not.toContain('daemon.terminal.ensure');
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it("asks somebody who may only use another person's Machine for an account of their own, without the sign-in the Machine refuses", async () => {
    const { screen, binding } = await renderAgentSetup('machineOwner', 'averys-shared-box', undefined, { role: 'use' });
    try {
      await waitForHomeGovernance(() => expect(screen.getTextContent())
        .toContain(t('machineAgents.requesterCredentialRequired', { agent: 'Codex', machine: 'Devbox' })));
      expect(screen.findByTestId('agent-setup.openTerminal')).toBeNull();
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it('keeps the sign-in for somebody with their own user on that Machine', async () => {
    const { screen, binding } = await renderAgentSetup('member', 'averys-members-box', undefined, { role: 'use', ownUser: true });
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('agent-setup.changeSignIn'), screen.getTextContent()).not.toBeNull());
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it('opens the selected Custom ACP sign-in terminal when its credential status is unknown', async () => {
    const definitionId = 'private-acp-login';
    const { screen, binding, terminalSheets } = await renderAgentSetup('member', 'custom-acp-devbox', definitionId);
    try {
      expect(screen.findByTestId('agent-setup.openTerminal'), screen.getTextContent()).not.toBeNull();
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() => expect(terminalSheets().map(([modal]) => modal.props)).toEqual([
        expect.objectContaining({ target: expect.objectContaining({ definitionId }) }),
      ]));
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it('comes back to the sign-in that was open before a reload when the ordinary button is pressed', async () => {
    const { screen, binding, terminalSheets } = await renderAgentSetup('member', 'reloaded-devbox');
    // The app starts empty while the daemon still holds the login; it hands that one back until somebody closes it.
    const answer = boundary.rpc.getMockImplementation()!;
    const closed: unknown[] = [];
    boundary.rpc.mockImplementation(async (request: { method: string; payload?: { launchId?: string } }) => {
      if (request.method === 'daemon.terminal.ensure') return closed.length
        ? { ok: true, terminalId: 'another-login', reused: false } : { ok: true, terminalId: 'open-login', reused: true };
      if (request.method === 'daemon.terminal.close') { closed.push(request.payload); return { ok: true }; }
      return await answer(request);
    });
    try {
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() => expect(terminalSheets()).toHaveLength(1));
      await waitForHomeGovernance(() => expect(boundary.rpc.mock.calls.map(([request]) => (request as { method: string }).method))
        .toContain('daemon.agents.signIn.status'));
      expect(closed).toEqual([]);
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it.each([['cancelled', true], ['still running', false]] as const)('closes the page terminal with Cancel once the login is %s', async (_name, closes) => {
    const terminalHost = { open: vi.fn(), close: vi.fn() };
    const machineId = `cancel-${closes}-devbox`;
    const { screen, binding, methods } = await renderAgentSetup('member', machineId, undefined, undefined, terminalHost);
    const answer = boundary.rpc.getMockImplementation()!;
    boundary.rpc.mockImplementation(async (request: { method: string }) => request.method === 'daemon.terminal.list'
      ? { ok: true, terminals: [{ terminalId: 'codex-login', terminalKey: machineAgentSignInTerminalKey(machineId, 'codex'), cwd: '/fixture', ended: false, exit: null }] }
      : request.method === 'daemon.terminal.close' ? closes ? { ok: true } : { ok: false, errorCode: 'terminal_close_failed', error: 'terminal_close_failed' } : await answer(request));
    try {
      await screen.pressByTestIdAsync('agent-setup.openTerminal');
      await waitForHomeGovernance(() => expect(screen.findByTestId('agent-setup.cancelSignIn'), screen.getTextContent()).not.toBeNull());
      await waitForHomeGovernance(() => expect(methods()).toContain('daemon.agents.signIn.status'));
      expect(terminalHost.open).toHaveBeenCalledOnce();
      await screen.pressByTestIdAsync('agent-setup.cancelSignIn');
      await waitForHomeGovernance(() => expect(methods()).toContain('daemon.terminal.close'));
      if (closes) await waitForHomeGovernance(() => expect(terminalHost.close)
        .toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ machineId: 'cancel-true-devbox', agentId: 'codex' })));
      else {
        await waitForHomeGovernance(() => expect(screen.findByTestId('agent-setup.cancelSignIn')).toBeNull());
        expect(terminalHost.close).not.toHaveBeenCalled();
      }
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });

  it("starts the device-code login Codex's own manifest declares, through to the terminal launch", async () => {
    const { screen, binding, terminalSheets } = await renderAgentSetup('member', 'device-code-devbox');
    const payloads = (method: string) => boundary.rpc.mock.calls.map(([request]) => request as { method: string; payload: unknown })
      .filter(request => request.method === method).map(request => request.payload);
    try {
      await screen.pressByTestIdAsync('agent-setup.useDeviceCode');
      await waitForHomeGovernance(() => expect(payloads('daemon.terminal.ensure')).toHaveLength(1));
      expect(payloads('daemon.agents.signIn.prepare')).toEqual([{ agentId: 'codex', method: 'native', launchId: 'device_code' }]);
      expect(payloads('daemon.terminal.ensure')[0]).toMatchObject({
        launch: { kind: 'agent_login', agentId: 'codex', launchId: 'device_code' } });
      expect(terminalSheets()).toHaveLength(1);
    } finally {
      await screen.unmount();
      await binding.unmount();
    }
  });
});
