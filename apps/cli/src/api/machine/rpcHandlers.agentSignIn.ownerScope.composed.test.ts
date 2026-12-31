import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import {
  AGENT_SIGN_IN_PREPARE_RPC_METHOD,
  AGENT_SIGN_IN_STATUS_RPC_METHOD,
  AgentSignInStatusResponseSchema,
  machineAgentSignInTerminalKey,
} from '@happier-dev/protocol/daemon/agentSignIn';
import { cancelMachineAgentSignIn, restartMachineAgentSignIn, startMachineAgentSignIn } from '@happier-dev/protocol/daemon/startAgentSignIn';
import { DaemonTerminalCloseResponseSchema, DaemonTerminalEnsureResponseSchema, DaemonTerminalListResponseV1Schema } from '@happier-dev/protocol/daemon/terminal';
import {
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import * as ptyBoundary from '@/terminal/pty/provider';
import type { PtyExitEvent, PtySpawnParams } from '@/terminal/pty/provider';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  { name: 'owner alone', enabled: true, level: null, scope: 'member', confirmationRequired: false },
  { name: 'another Manage person with isolation enabled', enabled: true, level: 'admin', scope: 'machineOwner', confirmationRequired: true },
  { name: 'a Use guest with isolation disabled', enabled: false, level: 'view', scope: 'machineOwner', confirmationRequired: true },
  { name: 'a Use guest while the isolation policy is unread', enabled: true, unread: true, level: 'view', scope: 'machineOwner', confirmationRequired: true },
  { name: 'a Use guest with isolation enabled', enabled: true, level: 'view', scope: 'member', confirmationRequired: false },
  { name: 'a Manage person inherited from a controller', enabled: true, level: null, inherited: true, scope: 'machineOwner', confirmationRequired: true },
  { name: 'audience unavailable', enabled: true, level: null, unavailable: true, scope: 'machineOwner', confirmationRequired: true },
] as const)('reviews the owner native sign-in with $name', async scenario => {
  const custodian = { accountId: 'owner', displayName: 'Owner' };
  const guest = { accountId: 'guest', displayName: 'Guest' };
  const provenance = AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' });
  const claims = Buffer.from(JSON.stringify({ sub: custodian.accountId, provenance })).toString('base64url');
  const credentials = { token: `e30.${claims}.signature`, encryption: null };
  let audienceReads = 0;
  let audienceAuthorization: unknown;
  const f = await createInstalledFilesystemMachineFixture({
    accountId: custodian.accountId,
    credentials,
    agentIsolation: { read: () => ({
      enabled: scenario.enabled,
      status: 'unread' in scenario
        ? { kind: 'unavailable', code: 'metadata_unavailable' }
        : scenario.enabled ? { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } : { kind: 'disabled' },
      workspaceRoots: [],
    }) },
    async readAdditionalHttpResponse(url, request) {
      if (!url.endsWith('/v1/machines/machine/access')) return undefined;
      audienceReads++;
      audienceAuthorization = request?.headers?.Authorization;
      if ('unavailable' in scenario) throw new Error('Home audience unavailable');
      return { status: 200, data: MachineAccessGrantsListResponseV1Schema.parse({
        machineId: 'machine', custodian,
        access: { custodian, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        canManage: true, ownDirectGrant: false, ownAccessSources: [],
        currentRequesterDisplayIdentities: scenario.level || 'inherited' in scenario ? [custodian, guest] : [custodian],
        grants: scenario.level ? [{
          machineId: 'machine', principal: { kind: 'account', accountId: guest.accountId }, level: scenario.level,
          display: { name: guest.displayName }, readiness: 'ready',
          audience: [{ ...guest, readiness: 'ready', reason: null, canPrepareKeys: false }],
          removal: { losesAccessAccountIds: [guest.accountId] },
        }] : [],
      }) };
    },
  });
  const runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] },
  });
  onTestFinished(() => runtime.dispose());
  await writeStoredCredentialsForServerId(f.serverId, credentials);
  expect((await readStoredCredentialsForServerId(f.serverId))?.token === credentials.token).toBe(true);
  const agentId = 'codex';
  const readStatus = async () => AgentSignInStatusResponseSchema.parse(
    await f.invoke(AGENT_SIGN_IN_STATUS_RPC_METHOD, { agentId }),
  );
  expect(await readStatus()).toMatchObject({ signInScope: 'machineOwner' });
  expect(audienceReads).toBe(0);

  const reviewNativeSignInLaunch = vi.fn(async () => true);
  const result = await startMachineAgentSignIn({ machineId: f.machineId, agentId, method: 'native' }, {
    prepare: request => f.invoke(AGENT_SIGN_IN_PREPARE_RPC_METHOD, request),
    reviewNativeSignInLaunch,
    // Stop at the terminal process boundary. The RPC and launch review are real.
    ensureTerminal: async () => ({ ok: true, terminalId: 'terminal', reused: false }),
    beginConnect: async () => { throw new Error('Expected native sign-in'); },
    closeTerminal: async () => { throw new Error('Expected no terminal cleanup'); },
  });
  expect(result).toMatchObject({ terminalId: 'terminal' });
  expect(reviewNativeSignInLaunch).toHaveBeenCalledExactlyOnceWith({
    signInScope: scenario.scope, confirmationRequired: scenario.confirmationRequired,
  });
  expect(audienceReads).toBe(1);
  expect(audienceAuthorization === `Bearer ${credentials.token}`).toBe(true);
  expect(await readStatus()).toMatchObject({ signInScope: 'machineOwner' });
  expect(audienceReads).toBe(1);
});

function stubSignInPty() {
  const spawn = vi.fn((_options: PtySpawnParams) => {
    let exit: ((event: PtyExitEvent) => void) | undefined;
    return { pid: 0, write() {}, resize() {}, kill: () => exit?.({ exitCode: 0 }), terminateTree: async () => { exit?.({ exitCode: 0 }); },
      onData: () => ({ dispose() {} }), onExit: (callback: (event: PtyExitEvent) => void) => {
        exit = callback;
        return { dispose() { exit = undefined; } };
      } };
  });
  vi.spyOn(ptyBoundary, 'createNodePtyProvider').mockReturnValue({ spawn });
  return spawn;
}

it('starts the exact admitted Custom ACP definition and reports that definition’s native sign-in capability', async () => {
  const spawn = stubSignInPty();
  const runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.custom-acp'] },
  });
  onTestFinished(() => runtime.dispose());
  const definitions = [
    AcpBackendDefinitionV1Schema.parse({
      id: 'terminal-login', name: 'terminal-login', title: 'Terminal Login',
      launch: { kind: 'command', command: 'acp-test-agent' },
      auth: { support: 'login_terminal', loginCommand: { command: process.execPath, args: ['sign-in'] } },
      createdAt: 1, updatedAt: 1,
    }),
    AcpBackendDefinitionV1Schema.parse({
      id: 'manual-login', name: 'manual-login', title: 'Manual Login',
      launch: { kind: 'command', command: 'acp-test-agent' },
      auth: { support: 'manual_only' },
      createdAt: 1, updatedAt: 1,
    }),
  ];
  const accountId = 'custom-acp-login-owner';
  const provenance = AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' });
  const claims = Buffer.from(JSON.stringify({ sub: accountId, provenance })).toString('base64url');
  const fixture = await createInstalledFilesystemMachineFixture({
    accountId,
    credentials: { token: `e30.${claims}.signature`, encryption: null },
    async readAdditionalHttpResponse(url) {
      if (!url.endsWith('/v1/account/entity-rows/acp')) return undefined;
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions } } } };
    },
  });
  await writeStoredCredentialsForServerId(fixture.serverId, fixture.bootstrap.credentials);
  const previous = getActiveAccountSettingsSnapshot();
  onTestFinished(() => { if (previous) setActiveAccountSettingsSnapshot(previous); else resetActiveAccountSettingsSnapshotForTests(); });
  await bootstrapAccountSettingsContext({ credentials: fixture.bootstrap.credentials, mode: 'blocking', refresh: 'force', publication: 'active',
    caller: 'configured_acp_sign_in_fixture' });
  const target = (definitionId: string) => ({ agentId: buildConfiguredAcpAgentSelectionV1(definitionId).agentId, definitionId });
  const readStatus = async (definitionId: string) => {
    const response = await fixture.invoke(AGENT_SIGN_IN_STATUS_RPC_METHOD, target(definitionId));
    expect(response).not.toHaveProperty('error');
    return AgentSignInStatusResponseSchema.parse(response);
  };
  expect(await readStatus('terminal-login')).toMatchObject({ nativeLogin: 'login_terminal' });
  expect(await readStatus('manual-login')).toMatchObject({ nativeLogin: 'manual_only' });

  const request = { machineId: fixture.machineId, method: 'native', ...target('terminal-login') } as const;
  const operations: Parameters<typeof restartMachineAgentSignIn>[1] = {
    prepare: input => fixture.invoke(AGENT_SIGN_IN_PREPARE_RPC_METHOD, input),
    reviewNativeSignInLaunch: async () => true,
    ensureTerminal: async input => {
      const response = await fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_ENSURE, { ...input, cwd: fixture.directory });
      expect(response).toMatchObject({ ok: true });
      return DaemonTerminalEnsureResponseSchema.parse(response);
    },
    beginConnect: async () => { throw new Error('Expected native sign-in'); },
    closeTerminal: async terminalId => DaemonTerminalCloseResponseSchema.parse(await fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_CLOSE, { terminalId })),
    listTerminals: async () => DaemonTerminalListResponseV1Schema.parse(await fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_LIST, {})),
  };
  const result = await startMachineAgentSignIn(request, operations);
  expect(result).toMatchObject({ terminalKey: machineAgentSignInTerminalKey(fixture.machineId, request.agentId, request.definitionId) });
  if (!('terminalId' in result)) throw new Error('Expected an acquired sign-in terminal');
  expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file: process.execPath, args: ['sign-in'] }));
  const terminalId = result.terminalId;
  await expect(cancelMachineAgentSignIn({ machineId: fixture.machineId, ...target('manual-login'), terminalId }, operations))
    .resolves.toMatchObject({ ok: false, errorCode: 'sign_in_terminal_changed' });
  await expect(restartMachineAgentSignIn({ ...target('terminal-login'), machineId: fixture.machineId, terminalId }, operations))
    .resolves.toMatchObject({ terminalKey: result.terminalKey });
  expect(spawn).toHaveBeenCalledTimes(2);
  await expect(fixture.invoke(AGENT_SIGN_IN_PREPARE_RPC_METHOD, { method: 'native', ...target('unadmitted') }))
    .resolves.toMatchObject({ ok: false, errorCode: 'agent_login_unsupported' });
  await expect(fixture.invoke(AGENT_SIGN_IN_PREPARE_RPC_METHOD, { method: 'native', ...target('terminal-login') },
    { actorAccountId: 'guest', role: 'manage' })).resolves.toMatchObject({ ok: false, errorCode: 'agent_login_unsupported' });
});

it('shares a running native sign-in across devices and switches to a different launch', async () => {
  vi.stubEnv('HAPPIER_CODEX_PATH', process.execPath);
  onTestFinished(() => vi.unstubAllEnvs());
  const spawn = stubSignInPty();
  const runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] },
  });
  onTestFinished(() => runtime.dispose());
  const accountId = 'native-sign-in-owner';
  const claims = Buffer.from(JSON.stringify({ sub: accountId,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
  })).toString('base64url');
  const fixture = await createInstalledFilesystemMachineFixture({
    accountId,
    credentials: { token: `e30.${claims}.signature`, encryption: null },
  });
  await writeStoredCredentialsForServerId(fixture.serverId, fixture.bootstrap.credentials);

  const client = (): Parameters<typeof startMachineAgentSignIn>[1] => ({
    prepare: input => fixture.invoke(AGENT_SIGN_IN_PREPARE_RPC_METHOD, input),
    reviewNativeSignInLaunch: async () => true,
    ensureTerminal: async input =>
      DaemonTerminalEnsureResponseSchema.parse(
        await fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_ENSURE, { ...input, cwd: fixture.directory }),
      ),
    beginConnect: async () => { throw new Error('Expected native sign-in'); },
    closeTerminal: async terminalId =>
      DaemonTerminalCloseResponseSchema.parse(await fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_CLOSE, { terminalId })),
  });
  const request = { machineId: fixture.machineId, agentId: 'codex', method: 'native', launchId: 'device_code' } as const;
  const firstClient = client();
  const secondClient = client();
  const first = await startMachineAgentSignIn(request, firstClient);
  if (!('terminalId' in first)) throw new Error(`Expected a native terminal: ${JSON.stringify(first)}`);
  expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ args: ['login', '--device-auth'] }));

  expect(await startMachineAgentSignIn(request, secondClient)).toEqual(first);
  expect(spawn).toHaveBeenCalledTimes(1);
  await expect(fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_INPUT, { terminalId: first.terminalId, data: 'input' }))
    .resolves.toMatchObject({ ok: true });

  const switched = await startMachineAgentSignIn({ ...request, launchId: 'primary' }, secondClient);
  if (!('terminalId' in switched)) throw new Error(`Expected a native terminal: ${JSON.stringify(switched)}`);
  expect(switched.terminalKey).toBe(first.terminalKey);
  expect(switched.terminalId).not.toBe(first.terminalId);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenLastCalledWith(expect.objectContaining({ args: ['login'] }));
  const listed = DaemonTerminalListResponseV1Schema.parse(await fixture.invoke(RPC_METHODS.DAEMON_TERMINAL_LIST, {}));
  expect(listed).toMatchObject({ ok: true, terminals: [expect.objectContaining({ terminalId: switched.terminalId })] });
});

async function createSubscriptionSignInFixture() {
  vi.stubEnv('HAPPIER_CLAUDE_PATH', process.execPath);
  vi.stubEnv('HAPPIER_CODEX_PATH', process.execPath);
  onTestFinished(() => vi.unstubAllEnvs());
  const spawn = stubSignInPty();
  const runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.codex'] },
  });
  onTestFinished(() => runtime.dispose());
  const ownerAccountId = 'subscription-machine-owner';
  const guestAccountId = 'subscription-machine-guest';
  const fixture = await createInstalledFilesystemMachineFixture({
    accountId: ownerAccountId,
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
  });
  await writeStoredCredentialsForServerId(fixture.serverId, fixture.bootstrap.credentials);
  const clients = (actorAccountId: string) => {
    const invoke = (method: string, input: unknown) => fixture.invoke(method, input, { actorAccountId, role: 'manage' });
    const signIn: Parameters<typeof restartMachineAgentSignIn>[1] = {
      prepare: input => invoke(AGENT_SIGN_IN_PREPARE_RPC_METHOD, input),
      ensureTerminal: async input => DaemonTerminalEnsureResponseSchema.parse(await invoke(RPC_METHODS.DAEMON_TERMINAL_ENSURE, input)),
      beginConnect: async () => { throw new Error('Expected native sign-in'); },
      closeTerminal: async terminalId => DaemonTerminalCloseResponseSchema.parse(await invoke(RPC_METHODS.DAEMON_TERMINAL_CLOSE, { terminalId })),
      listTerminals: async () => DaemonTerminalListResponseV1Schema.parse(await invoke(RPC_METHODS.DAEMON_TERMINAL_LIST, {})),
    };
    return { invoke, signIn };
  };
  return { machineId: fixture.machineId, guest: clients(guestAccountId), owner: clients(ownerAccountId), spawn };
}

it.each(['action start', 'app start', 'action restart', 'terminal ensure', 'terminal restart'] as const)(
  'refuses a guest’s Claude subscription sign-in through %s before starting or replacing a terminal',
  async path => {
    const { machineId, guest, spawn } = await createSubscriptionSignInFixture();
    const request = { machineId, agentId: 'claude', method: 'native' } as const;
    const terminalKey = machineAgentSignInTerminalKey(machineId, request.agentId);
    const launch = { kind: 'agent_login', agentId: request.agentId, launchId: 'primary' } as const;
    let result: unknown;
    if (path === 'action restart' || path === 'terminal restart') {
      // A terminal acquired before admission changed must not be closed by a refused replacement.
      const current = await guest.signIn.ensureTerminal({ terminalKey });
      if (!current.ok) throw new Error(`Could not seed the live terminal: ${JSON.stringify(current)}`);
      spawn.mockClear();
      result = path === 'action restart'
        ? await restartMachineAgentSignIn({ ...request, terminalId: current.terminalId }, guest.signIn)
        : await guest.invoke(RPC_METHODS.DAEMON_TERMINAL_RESTART, { terminalKey, launch });
      expect.soft(await guest.signIn.listTerminals()).toMatchObject({
        ok: true, terminals: [expect.objectContaining({ terminalId: current.terminalId, ended: false })],
      });
    } else if (path === 'terminal ensure') {
      result = await guest.signIn.ensureTerminal({ terminalKey, launch });
    } else {
      result = await startMachineAgentSignIn(request, {
        ...guest.signIn,
        ...(path === 'app start' ? { reviewNativeSignInLaunch: async () => true } : {}),
      });
    }
    expect(result).toMatchObject({
      ok: false,
      errorCode: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
      error: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
    });
    expect(spawn).not.toHaveBeenCalled();
  },
);

it('still opens the owner’s Claude login and a Manage guest’s Codex login', async () => {
  const { machineId, owner, guest, spawn } = await createSubscriptionSignInFixture();
  await expect(startMachineAgentSignIn({ machineId, agentId: 'claude', method: 'native' }, owner.signIn))
    .resolves.toMatchObject({ terminalId: expect.any(String) });
  await expect(startMachineAgentSignIn({ machineId, agentId: 'codex', method: 'native' }, guest.signIn))
    .resolves.toMatchObject({ terminalId: expect.any(String) });
  expect(spawn).toHaveBeenLastCalledWith(expect.objectContaining({ args: ['login'] }));
});
