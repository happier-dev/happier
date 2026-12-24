import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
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
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import type { MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const boundary = vi.hoisted(() => ({ rpc: vi.fn() }));
// The Machine RPC transport and the dialog host are the boundaries; the section, its rows, the form, the sign-in
// owner and the Action executor stay real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => createServerScopedMachineRpcBoundaryMock(boundary.rpc),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { useServerCredentialAccountScopeBinding } =
  await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { serverAccountScopedResourceKey } =
  await import('@/sync/domains/scope/serverAccountScope');
const { machineAgentInventoryStore } =
  await import('@/agents/machineAgents/machineAgentInventoryStore');
const { MachineAgentsSection } = await import('./MachineAgentsSection');
const { MachineAgentReadiness } = await import('./MachineAgentReadiness');
const { t } = await import('@/text');

const codex: MachineAgentInventoryItem = {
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

const codexProjection = PluginProjectionV2Schema.parse({
  v: 2, generation: 1, installedPackagesById: {}, actionsById: {}, familiesById: {}, resourcesById: {}, settingsById: {}, diagnostics: [],
  agentsById: { codex: { id: 'codex', title: 'Codex', capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
});

afterEach(() => standardCleanup());

/** One Machine whose daemon reports Codex as `item`. */
async function arrangeMachine(machineId: string, item: MachineAgentInventoryItem, onAverys = false) {
  await home.reset();
  const serverId = await home.addHome({
    name: 'Agents',
    serverUrl: 'https://agents-section.invalid',
    accountId: 'fixture-account',
  });
  const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'fixture-account', machine: { activeAt: Date.now(),
    ...(onAverys ? { isShared: true, access: { custodian: { accountId: 'avery', displayName: 'Avery' }, role: 'use' as const,
      resourceMode: 'plain' as const, accessState: 'ready' as const } } : {}) } });
  const fixture = createPlainMachineRowFixture({
    id: machineId,
    accountId: 'fixture-account',
    machine,
  });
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
  boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
    if (method === 'daemon.agents.signIn.prepare')
      return {
        method: 'native',
        launch: { kind: 'agent_login', agentId: 'codex' },
        signInScope: 'member',
      };
    if (method === 'daemon.terminal.ensure')
      return { ok: true, terminalId: 'codex-login', reused: false };
    if (method === 'daemon.agents.signIn.status')
      return {
        status: item.signIn?.status ?? 'unknown',
        checkedAt: Date.now(),
        nativeLogin: 'login_terminal',
        connectedServices: [],
        signInScope: 'member',
      };
    // The section's inventory owner checks the Machine itself: the daemon describes Codex and reports it installed.
    if (method.includes('contributionRegistryProjection.describe'))
      return { protocolVersion: 1, projection: codexProjection };
    if (method === 'capabilities.detect')
      return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: 12, data: item } } };
    return { jobs: [] };
  });
  const scope = { serverId, accountId: 'fixture-account' };
  const binding = await renderHook(() =>
    useServerCredentialAccountScopeBinding(serverId),
  );
  await vi.waitFor(() =>
    expect(binding.getCurrent().binding?.scope).toEqual(scope),
  );
  const publish = () => act(async () => {
    machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', machineId), {
      status: 'ready', items: [item], lastCheckedAt: 1, connectedServicesByAgentId: { codex: [] },
    });
  });
  return { serverId, binding, publish };
}

it('reads the open sign-in on the agent’s row: waiting in the terminal, with no second Sign in beside the form (QA89b F4)', async () => {
  const machineId = 'section-devbox';
  const { serverId, binding, publish } = await arrangeMachine(machineId, codex);
  let screen = await renderScreen(
    <MachineAgentsSection
      serverId={serverId}
      machineId={machineId}
      machineName="Devbox"
    />,
  );
  try {
    await publish();
    // Signed out: the row offers Sign in, which opens the row into its form.
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('machine-agents.codex.action.signIn'),
      ).not.toBeNull(),
    );
    await screen.pressByTestIdAsync('machine-agents.codex.action.signIn');
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('machine-agents.form.codex.openTerminal'),
        screen.getTextContent(),
      ).not.toBeNull(),
    );
    await screen.pressByTestIdAsync('machine-agents.form.codex.openTerminal');

    // The terminal is open: the row says so and its open form brings the terminal back. The row's head repeats
    // neither that nor a second Sign in.
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('machine-agents.form.codex.showTerminal'),
        screen.getTextContent(),
      ).not.toBeNull(),
    );
    expect(
      screen.findByTestId('machine-agents.codex.action.showTerminal'),
    ).toBeNull();
    expect(
      screen.findByTestId('machine-agents.codex.action.signIn'),
    ).toBeNull();
    expect(screen.getTextContent()).toContain(
      t('machineAgents.waitingForSignIn'),
    );
    expect(screen.getTextContent()).not.toContain(
      t('machineAgents.needsSignIn'),
    );
    // A refused start leads here with its Agent already open.
    await screen.unmount();
    screen = await renderScreen(<MachineAgentsSection serverId={serverId} machineId={machineId} machineName="Devbox" openAgentId="codex" />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-agents.form.codex.showTerminal'), screen.getTextContent()).not.toBeNull());
  } finally {
    await screen.unmount();
    await binding.unmount();
  }
});

it.each(['the Agents section', 'Settings → Agents'] as const)("doesn't call an Agent ready on another person's Machine because its owner is signed in: %s", async (surface) => {
  const machineId = `averys-${surface === 'the Agents section' ? 'section' : 'settings'}`;
  const { serverId, binding, publish } = await arrangeMachine(machineId, { ...codex, signIn: { status: 'signedIn', loginSupport: 'login_terminal' } }, true);
  const screen = await renderScreen(surface === 'the Agents section'
    ? <MachineAgentsSection serverId={serverId} machineId={machineId} machineName="Avery’s Mac" />
    : <MachineAgentReadiness serverId={serverId} machineId={machineId} machineName="Avery’s Mac" agentId="codex" testID="readiness" />);
  try {
    await publish();
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('machineAgents.needsSignIn')));
  } finally {
    await screen.unmount();
    await binding.unmount();
  }
});
