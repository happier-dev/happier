import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createActiveAccountSettingsConnectedAccountPurposeBindingStore, createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createSessionGrantConnectedAccounts } from '@/daemon/connectedServices/sessionGrants/sessionGrantConnectedAccounts';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { authorizeResolvedAgentNativeExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { prepareOpenCodeQualifiedConnectedAccounts } from '../../../../../packages/plugins/opencode/src/agent/auth/services/qualifiedPurposeLaunch';
import { OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS } from '../../../../../packages/plugins/opencode/src/agent/auth/services/purposes';
import { createOpenCodeAgentRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime';
import { preparePiQualifiedConnectedAccounts } from '../../../../../packages/plugins/pi/src/agent/runtime/qualifiedConnectedAccounts';
import { PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES } from '../../../../../packages/plugins/pi/src/agent/auth/services/qualifiedPurposes';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only the listening socket is replaced; the Agent's requests pass the real daemon dispatcher.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43131, stop: async () => {} };
  },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); boundary.control = null; });

const agents = {
  opencode: OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.map(row => row.declaration),
  pi: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES,
};

it.each([
  ['opencode', 'none'], ['opencode', 'one'], ['opencode', 'all'], ['pi', 'none'], ['pi', 'one'], ['pi', 'all'],
] as const)("tells %s in an encrypted guest's Session which accounts the guest lent (%s)", async (agent, lent) => {
  const declarations = agents[agent];
  const lentDeclarations = lent === 'none' ? [] : lent === 'one' ? declarations.slice(-1) : declarations;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, agent, false, undefined, createPluginReloadController());
  const unused = async () => { throw new Error('Asking for the chosen accounts cannot use one'); };
  const { attribution, homeServerIdentityId, savedSecretOperationContext } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId };
  // The guest's sign-in came with the start. Their settings are encrypted, and the key stayed on their device.
  h.tracked.requesterSessionRuntimeContext = { ...h.requester, connectedAccountsOwner: createConnectedAccountPurposeBindingOwner({
    store: createActiveAccountSettingsConnectedAccountPurposeBindingStore({
      operationContext: { ...savedSecretOperationContext, readSnapshot: () => null } }),
    resolveTarget: unused, selectTarget: unused, materializeAccount: unused,
    projectTargetAccounts: unused, assertTargetAccountMaterializable: unused,
  }) };
  if (lentDeclarations.length) {
    const { owner } = createSessionGrantConnectedAccounts({
      grants: new Map(lentDeclarations.map(({ service }) => [`${service.pluginId}/${service.localId}`, {
        account: { service, accountId: 'lent' },
        content: { kind: 'connectedService' as const, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', authenticationModeId: 'token', payload: { v: 1 as const, values: {} } },
      }])),
      registry: {}, reloadController: { acquireRuntimeRegistry: unused, isRuntimeRegistryCurrent: () => true },
    });
    const purposes = lentDeclarations.map(({ purpose }) => ({ purpose,
      consumer: { pluginId: h.retainedAgent.pluginId, localId: h.retainedAgent.localAgentId } }));
    const lease = owner.activateSessionPurposeBindings({ sessionId: h.sessionId, purposes,
      bindings: lentDeclarations.map(({ service }, index) => ({ purpose: purposes[index]!,
        target: { kind: 'account' as const, account: { service, accountId: 'lent' } } })) });
    onTestFinished(() => lease.dispose());
    h.tracked.lentConnectedAccountsOwner = owner;
  }
  const services = await prepareRunnerDaemonPluginServices({ invocationId: 'guest-agent', signal: h.signal,
    local: createUnavailablePluginServices(), dispatch: async (operation, options) => {
      const response = await h.dispatch(operation, undefined, options?.signal);
      if (!response.ok) throw Object.assign(new Error(response.error.code), { code: response.error.code });
      if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing PluginServices result');
      return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
    } });
  const answers = await Promise.all(declarations.map(async ({ purpose }) => {
    await new Promise<void>(resolve => {
      const watch = services.connectedAccounts.watch(purpose, () => { resolve(); });
      onTestFinished(() => watch.dispose());
    });
    return [purpose, (await services.connectedAccounts.getBinding(purpose))?.account.accountId ?? null];
  }));
  expect(answers).toEqual(declarations.map(declaration =>
    [declaration.purpose, lentDeclarations.some(row => row.purpose === declaration.purpose) ? 'lent' : null]));
  if (lent === 'none') {
    const context = { signal: h.signal, services };
    const prepared = agent === 'opencode' ? await prepareOpenCodeQualifiedConnectedAccounts({}, context)
      : await preparePiQualifiedConnectedAccounts({ context });
    expect(prepared.isInvalidated()).toBe(false);
    await prepared.dispose();
  }
});

type SettingsPerson = 'guest' | 'withheld' | 'closed' | 'owner';

/** The settings service of an Agent whose guest and whose computer's owner saved different values. */
async function openAgentSettings(agent: 'claude' | 'opencode', person: SettingsPerson,
  saved: Readonly<{ guest: Readonly<Record<string, JsonValue>>; owner: Readonly<Record<string, JsonValue>> }>) {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, agent, false, undefined, createPluginReloadController(), {
    // The guest's record at the Home, read with their sign-in, and the one this computer reads with its owner's.
    readAdditionalHttpResponse: async url => url.endsWith(`/v1/account/plugin-settings/happier.agent.${agent}`)
      ? { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: saved.guest } } } } : undefined,
    pluginRuntimeOptions: { accountSettingsRecordAdapter: { bindOperation: async () => ({
      readRecord: async () => ({ status: 'present', revision: 1, values: saved.owner }),
      writeRecord: async () => ({ status: 'outcomeUnknown' }) }) } },
  });
  const { attribution, homeServerIdentityId } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  if (person === 'owner') Object.assign(h.tracked, { requesterWorkAttributionV1: undefined, requesterSessionRuntimeContext: undefined });
  if (person === 'withheld') Object.assign(h.tracked, { requesterSessionRuntimeContext: { ...h.tracked.requesterSessionRuntimeContext,
    bootstrap: { ...h.requester.bootstrap, settingsWithheld: true } } });
  if (person === 'closed') Object.assign(h.tracked, { requesterSessionRuntimeContext: undefined, scopedSessionRequester: { attribution, homeServerIdentityId } });
  const services = await prepareRunnerDaemonPluginServices({ invocationId: 'settings', signal: h.signal,
    local: createUnavailablePluginServices(), dispatch: async (operation, options) => {
      const response = await h.dispatch(operation, undefined, options?.signal);
      if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
      if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing PluginServices result');
      return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
    } });
  return { settings: services.settings, signal: h.signal };
}

it.each([
  ["a guest's Session that brought their sign-in", 'guest', { claudeCodeIncludeInNativeHistory: true }],
  ["a guest's Session whose sign-in opens no settings here", 'withheld', {}],
  ["a guest's Session whose Account stays closed here", 'closed', {}],
  ["the owner's own Session", 'owner', { claudeCodeIncludeInNativeHistory: false }],
] as const)("gives the Agent in %s nobody else's Agent settings", async (_title, person, expected) => {
  const { settings } = await openAgentSettings('claude', person, {
    guest: { claudeCodeIncludeInNativeHistory: true }, owner: { claudeCodeIncludeInNativeHistory: false } });
  expect((await settings.forScope({ kind: 'account' }).snapshot()).values).toEqual(expected);
});

it.each([
  ['a guest', 'guest', 'opencode-cli-v2'],
  ['a guest whose settings stay closed here', 'closed', 'opencode-cli'],
  ['the owner', 'owner', 'opencode-cli-stable'],
] as const)('opens a conversation of %s on the OpenCode version that person chose', async (_title, person, executable) => {
  const { settings, signal } = await openAgentSettings('opencode', person, {
    guest: { opencodeCliGeneration: 'v2' }, owner: { opencodeCliGeneration: 'stable' } });
  const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal });
  // The Agent's own process is the only part replaced.
  const openAcp = vi.fn(async (_request: unknown, _options: unknown) => ({ send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} }));
  const unset = { value: null, updatedAtMs: 0 };
  await runtime.sessions?.open({ kind: 'create', sessionId: 'version', cwd: '/repo', configuration: { mode: unset, model: unset, permissionIntent: unset,
    options: { opencodeBackendMode: { value: 'acp', updatedAtMs: 1 } } } }, { signal, protocols: { acp: { open: openAcp } }, services: { settings,
    connectedAccounts: { getBinding: async () => null, watch(_purpose: string, listener: (event: unknown) => void) {
      listener({ kind: 'resync', authorityChanged: false }); return { dispose() {} }; } } } } as unknown as Parameters<NonNullable<typeof runtime.sessions>['open']>[1]);
  expect(openAcp.mock.calls[0]?.[1]).toMatchObject({ transport: { executable: { kind: 'systemTool', id: executable } } });
});

it.each([
  ["a guest's Run in the owner's Session", 'owner', 'guest', {}],
  ["the owner's Run in a guest's Session", 'guest', 'owner', { claudeCodeIncludeInNativeHistory: false }],
  ["a guest's Run in their own Session", 'guest', 'guest', { claudeCodeIncludeInNativeHistory: true }],
  ["the owner's Run in their own Session", 'owner', 'owner', { claudeCodeIncludeInNativeHistory: false }],
  ["a Run of nobody known in the owner's Session", 'owner', null, {}],
] as const)('gives the Agent in %s the settings of who asked for the Run', async (_title, session, person, expected) => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', false, undefined, undefined, {
    runnerIdentity: () => ({ pid: process.pid, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64),
      snapshotIdentity: `path:${fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/u, '')}` }),
    readAdditionalHttpResponse: async url => url.endsWith('/v1/account/plugin-settings/happier.agent.claude')
      ? { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: { claudeCodeIncludeInNativeHistory: true } } } } } : undefined,
    pluginRuntimeOptions: { accountSettingsRecordAdapter: { bindOperation: async () => ({
      readRecord: async () => ({ status: 'present', revision: 1, values: { claudeCodeIncludeInNativeHistory: false } }),
      writeRecord: async () => ({ status: 'outcomeUnknown' }) }) } },
  });
  const guest = h.requester.bootstrap.attribution;
  if (session === 'owner') Object.assign(h.tracked, { requesterWorkAttributionV1: undefined, requesterSessionRuntimeContext: undefined });
  const nativeRequester = person && { kind: 'isolated' as const, separationRequired: person === 'guest',
    requester: person === 'guest' ? guest : { ...guest, accountId: 'custodian' } };
  const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId }, nativeRequester });
  if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
  const { snapshotId } = snapshot.result;
  try {
    const services = await prepareRunnerDaemonPluginServices({ invocationId: 'settings-run', executionRunCwd: h.cwd, signal: h.signal,
      local: createUnavailablePluginServices(), dispatch: async operation => {
        const response = await h.dispatch(operation, snapshotId);
        if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing invocation service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      } });
    expect((await services.settings.forScope({ kind: 'account' }).snapshot()).values).toEqual(expected);
  } finally {
    await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase('settings-run') }, snapshotId);
    await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
  }
});

it("runs a guest's background Run on another Agent than its Session's with the account the guest lent", async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'opencode', false, undefined, undefined,
    { additionalPluginIds: ['happier.voice.openai'], serverId: 'srv_installed_project_fixture',
      runnerIdentity: () => ({ pid: process.pid, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64),
        snapshotIdentity: `path:${fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/u, '')}` }),
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_installed_project_fixture', machineId: 'machine' }) });
  const { attribution, homeServerIdentityId } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId };
  const { service, purpose } = agents.opencode.find(row => row.service.pluginId === 'happier.voice.openai')!;
  const key = `${service.pluginId}/${service.localId}`;
  const account = { service, accountId: 'lent' };
  const grants = new Map([[key, { account, content: { kind: 'connectedService' as const, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    authenticationModeId: 'api-key', payload: { v: 1 as const, values: { token: 'lent-key' } } } }]]);
  const { owner } = createSessionGrantConnectedAccounts({ grants, registry: {},
    reloadController: { acquireRuntimeRegistry: async () => { throw new Error('The Session itself uses no account here'); }, isRuntimeRegistryCurrent: () => true } });
  // The Session runs on another Agent, so only that Agent's purpose is open in it.
  const sessionPurpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'openai-api-key' };
  const lease = owner.activateSessionPurposeBindings({ sessionId: h.sessionId, purposes: [sessionPurpose],
    bindings: [{ purpose: sessionPurpose, target: { kind: 'account', account } }] });
  onTestFinished(() => lease.dispose());
  Object.assign(h.tracked, { lentConnectedAccounts: grants, lentConnectedAccountsOwner: owner });

  const nativeRequester = { kind: 'isolated' as const, separationRequired: true, requester: attribution };
  const runId = 'guest-run';
  await retainExecutionRunState({ runId, callId: 'call', sidechainId: 'side', sessionId: h.sessionId, depth: 0, intent: 'agent', nativeRequester,
    backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, backendId: 'opencode', instructions: 'Run', permissionMode: 'default',
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 });
  const materialized = await boundary.control!.materializeConnectedServicesForExecutionRun!({ activationId: randomUUID(), runId, runnerPid: h.runner.pid,
    agentId: 'opencode', cwd: h.cwd, connectedServices: { v: 2, bindingsByServiceId: { [key]: { source: 'connected', selection: 'profile', profileId: 'lent' } } } });
  if (!materialized.ok) throw new Error(`Missing the lent account's material: ${JSON.stringify(materialized)}`);
  const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId }, nativeRequester });
  if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
  const { snapshotId } = snapshot.result;
  try {
    const services = await prepareRunnerDaemonPluginServices({ invocationId: runId, executionRunCwd: h.cwd, signal: h.signal,
      local: createUnavailablePluginServices(), dispatch: async operation => {
        const response = await h.dispatch(operation, snapshotId);
        if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing invocation service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      } });
    expect((await services.connectedAccounts.getBinding(purpose))?.account.accountId).toBe('lent');

    const executable = join(h.cwd, 'agent-fixture');
    await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // OpenCode opens its process with the lent account's key.
    const launch = await authorizeResolvedAgentNativeExecLaunchForHost(services.exec, { command: executable, args: [], cwd: h.cwd,
      env: { PATH: process.env.PATH ?? '', ...materialized.env, OPENAI_API_KEY: 'lent-key' } }, h.signal, undefined, 'acp');
    try { expect(launch.env.OPENAI_API_KEY).toBe('lent-key'); } finally { await launch.release(); }
  } finally {
    await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(runId) }, snapshotId);
    await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
  }
});
