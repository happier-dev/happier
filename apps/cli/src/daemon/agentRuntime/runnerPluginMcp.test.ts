import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBundledPluginEnablement } from '@/plugins/projection/registry/builtIn/enablement';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { logger } from '@/ui/logger';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readClaudeMcpConfigServers } from '../../../../../packages/plugins/claude/src/agent/mcp/configServers';
import { readOpenCodeMcpConfigServers } from '../../../../../packages/plugins/opencode/src/agent/mcp/discovery';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { TrackedSession } from '@/daemon/types';
import { createDaemonRunnerPluginMcp } from './runnerPluginMcp';
import { createRunnerPluginMcpPort } from '@/agent/runtime/session/process/runnerPluginMcp';
import { RunnerPluginMcpOperationSchema } from '@/agent/runtime/session/process/runnerPluginMcpProtocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';

it('preserves the daemon preparation refusal and typed response cause when the follow-up close also fails', async () => {
  const failureCause = { phase: 'agent_runtime.daemon_response', errorClass: 'HttpStatusError', errorCode: null, httpStatus: 503 } satisfies ActionFailureCauseV1;
  const runner = createRunnerPluginMcpPort({ sessionId: 'session-1', signal: new AbortController().signal,
    // Both responses are from the daemon transport boundary.
    dispatch: async operation => ({ ok: false, error: operation.kind === 'mcp.plugin.prepare'
      ? { code: 'plugin_mcp_preparation_unavailable', message: 'Preparation refused', failureCause }
      : { code: 'native_agent_privileged_effect_outcome_unknown', message: 'Close response lost' } }),
  });
  await expect(runner.port.prepare({ catalog: { v: 1, servers: [], bindings: [] }, directory: tmpdir() }))
    .rejects.toMatchObject({ code: 'plugin_mcp_preparation_unavailable', data: { failureCause } });
});

it.each(['prepare', 'materialize'] as const)('preserves the typed MCP %s refusal and retires the preparation', async stage => {
  const failure = new PluginError({ code: 'plugin_mcp_preparation_unavailable', message: 'Plugin refused' });
  const closeFailure = new Error('Endpoint close failed');
  const closeOtherEndpoint = vi.fn();
  const release = vi.fn(async () => { if (stage === 'prepare') throw closeFailure; });
  const warning = vi.spyOn(logger, 'warn');
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: 'session-1' };
  const admittedRuntime = await createAdmittedPluginRuntimeFixture({
    runtimeOptions: { pluginIds: [], contributes: createResolvedContributionRegistry({}) },
  });
  const registry = {
    ...admittedRuntime.registry,
    projectMcpServerItems: async () => { if (stage === 'prepare') throw failure; return []; },
    materializePluginMcpServers: async ({ addDisposable }) => {
      addDisposable({ dispose() { throw closeFailure; } });
      addDisposable({ dispose: closeOtherEndpoint });
      throw failure;
    },
  } satisfies ResolvedExecutablePluginRuntimeRegistry;
  const spawnResourceCleanupByKey = new Map();
  const owner = createDaemonRunnerPluginMcp({
    acquireRegistry: async () => ({ registry, source: 'active', durableRevision: 1, release }),
    trackedSessions: new Map([[tracked.trackingKey, tracked]]),
    spawnResourceCleanupByKey,
    signal: new AbortController().signal,
    readAllowNativeAccountState: async () => true,
  });
  const context = { sessionId: 'session-1', agentId: 'claude', trackedSession: tracked, isCurrent: async () => true };
  const preparationId = randomUUID();
  try {
    const preparation = owner.dispatch({ kind: 'mcp.plugin.prepare', preparationId, directory: tmpdir(), catalog: { bindings: [] } }, context);
    if (stage === 'prepare') {
      await expect(preparation).rejects.toBe(failure);
    } else {
      await preparation;
      await expect(owner.dispatch({ kind: 'mcp.plugin.materialize', preparationId, servers: [] }, context)).rejects.toBe(failure);
      expect(closeOtherEndpoint).toHaveBeenCalledOnce();
    }
    expect(release).toHaveBeenCalledOnce();
    expect(spawnResourceCleanupByKey.has(tracked.trackingKey)).toBe(false);
    await expect(owner.dispatch({ kind: 'mcp.plugin.close', preparationId }, context)).resolves.toEqual({ kind: 'mcp.plugin.closed' });
    expect(release).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('Plugin MCP cleanup failed'), expect.objectContaining({ errorClass: 'Error' }));
  } finally {
    warning.mockRestore();
    await owner.dispose();
    await admittedRuntime.dispose();
  }
});

it('lends the declared OAuth resource only to its live Session preparation', async () => {
  const serverId = 'plugin:acme.tools/docs';
  const remote = { url: 'https://docs.example.test/mcp', headers: {}, auth: { kind: 'oauth' as const } };
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: 'session-1' };
  const other: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(456), pid: 456, startedBy: 'daemon', happySessionId: 'session-2' };
  // The active plugin's projection is the input boundary of the real preparation owner.
  const registry = { contributes: {}, projectMcpServerItems: async () => [{
    itemId: serverId, name: 'docs', rules: [], config: { id: serverId, name: 'docs', transport: 'http',
      remote, env: {}, createdAt: 0, updatedAt: 0 },
  }] } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  const controller = new AbortController();
  const owner = createDaemonRunnerPluginMcp({ acquireRegistry: async () => ({ registry, source: 'active', durableRevision: 1, release: async () => {} }),
    trackedSessions: new Map([[tracked.trackingKey, tracked], [other.trackingKey, other]]),
    spawnResourceCleanupByKey: new Map(), signal: controller.signal, readAllowNativeAccountState: async () => true });
  const context = { sessionId: tracked.happySessionId!, agentId: 'claude', trackedSession: tracked, isCurrent: async () => true };
  const runner = createRunnerPluginMcpPort({ sessionId: context.sessionId, signal: controller.signal,
    dispatch: async operation => ({ ok: true, result: await owner.dispatch(operation, context) }) });
  try {
    const preparation = await runner.port.prepare({ catalog: { v: 1, servers: [], bindings: [] }, directory: tmpdir() });
    expect(preparation.items).toMatchObject([{ itemId: serverId, config: { remote } }]);
    expect(owner.readPreparedOAuthRemote(preparation.preparationId, other, serverId)).toBeUndefined();
    expect(owner.readPreparedOAuthRemote(preparation.preparationId, tracked, 'plugin:acme.tools/other')).toBeUndefined();
    expect(owner.readPreparedOAuthRemote(preparation.preparationId, tracked, serverId)).toEqual({ url: remote.url, auth: remote.auth });
    await preparation.dispose();
    expect(owner.readPreparedOAuthRemote(preparation.preparationId, tracked, serverId)).toBeUndefined();
  } finally { await runner.dispose(); await owner.dispose(); controller.abort(); }
});

it.each([
  ['single plugins, one with a translated name', {
    'acme.tools': { machineEnabled: true, enabled: false, unavailableCode: 'plugin_account_census_failed' },
    'happier.agent.codex': { machineEnabled: true, enabled: false, unavailableCode: 'plugin_account_census_failed' },
    'happier.agent.claude': { accountEnabled: false, machineEnabled: true, enabled: false },
    'happier.agent.gemini': { accountEnabled: true, machineEnabled: true, enabled: true },
  }, ['Acme Tools', 'Codex']],
  // Every plugin this computer ships, in the state one unanswered list request leaves them in.
  ['the whole list', resolveBundledPluginEnablement({ pluginIds: BUNDLED_FIRST_PARTY_PLUGIN_METADATA.map(plugin => plugin.pluginId),
    accountFailure: { failureCause: { phase: 'plugins.account_census', errorClass: 'AxiosError', errorCode: 'ECONNRESET', httpStatus: null } } }), 'all'],
] as const)('still prepares the tools when Home could not answer for %s, and names what is missing', async (_case, pluginEnablementById, expected) => {
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: 'session-1' };
  // The admitted registry is the input boundary; its facts are the ones the Account list read produces.
  const registry = { projectMcpServerItems: async () => [], contributes: { pluginDeclarations: [
    { pluginId: 'acme.tools', manifest: { displayName: { key: 'plugin.acme.name', fallback: 'Acme Tools' } } },
  ], pluginEnablementById } } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  const controller = new AbortController();
  const owner = createDaemonRunnerPluginMcp({ acquireRegistry: async () => ({ registry, source: 'active', durableRevision: 1, release: async () => {} }),
    trackedSessions: new Map([[tracked.trackingKey, tracked]]), spawnResourceCleanupByKey: new Map(), signal: controller.signal,
    readAllowNativeAccountState: async () => true });
  const context = { sessionId: tracked.happySessionId!, agentId: 'gemini', trackedSession: tracked, isCurrent: async () => true };
  const runner = createRunnerPluginMcpPort({ sessionId: context.sessionId, signal: controller.signal,
    dispatch: async operation => ({ ok: true, result: await owner.dispatch(operation, context) }) });
  try {
    const { uncheckedPluginNames } = await runner.port.prepare({ catalog: { v: 1, servers: [], bindings: [] }, directory: tmpdir() });
    expect(uncheckedPluginNames).toEqual(expected);
  } finally { await runner.dispose(); await owner.dispose(); controller.abort(); }
});

it.each(['claude', 'opencode'] as const)('never discovers daemon-home %s servers for a requester; owner discovery stays intact', async agentId => {
  const home = await mkdtemp(join(tmpdir(), 'member-mcp-discovery-'));
  await mkdir(join(home, '.config/opencode'), { recursive: true });
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { ownerPrivate: { command: 'owner-command', args: ['owner-private-argument'] } } }));
  await writeFile(join(home, '.config/opencode/opencode.json'), JSON.stringify({ mcp: { ownerPrivate: { type: 'local', command: ['owner-command', 'owner-private-argument'] } } }));
  let nativeReads = 0;
  // Substitute the plugin invocation boundary; keep detection and both native readers real.
  const registry = { contributes: { mcpDiscoverySources: [{ pluginId: agentId, definition: {
    id: 'config', title: 'Native config', loadedInHappierSessions: true, metadata: { agentId },
  } }] }, projectMcpServerItems: async () => [], discoverMcpServersForDetection: async () => {
    nativeReads += 1;
    const result = agentId === 'claude' ? await readClaudeMcpConfigServers({ directory: null, env: { HOME: home } })
      : await readOpenCodeMcpConfigServers({ env: { HOME: home } });
    return { endpoints: [], detectedServers: result.servers, warnings: result.warnings };
  } } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: 'session-1' };
  let allowNativeAccountState = false;
  const controller = new AbortController();
  const owner = createDaemonRunnerPluginMcp({ acquireRegistry: async () => ({ registry, source: 'active', durableRevision: 1, release: async () => {} }),
    trackedSessions: new Map([[tracked.trackingKey, tracked]]), spawnResourceCleanupByKey: new Map(), signal: controller.signal,
    readAllowNativeAccountState: async () => allowNativeAccountState });
  const context = { sessionId: 'session-1', agentId, trackedSession: tracked, isCurrent: async () => true };
  try {
    const preparationId = randomUUID();
    await owner.dispatch({ kind: 'mcp.plugin.prepare', preparationId, directory: home, catalog: { bindings: [] } }, context);
    const member = await owner.dispatch({ kind: 'mcp.plugin.discover', preparationId }, context);
    expect(member).toEqual({ kind: 'mcp.plugin.discovered', detectedServers: [], unavailableReason: 'requester_native_discovery_unavailable' });
    const runner = createRunnerPluginMcpPort({ sessionId: context.sessionId, signal: controller.signal,
      dispatch: async operation => ({ ok: true, result: await owner.dispatch(operation, context) }) });
    try {
      const preparation = await runner.port.prepare({ catalog: { v: 1, servers: [], bindings: [] }, directory: home });
      await expect(preparation.discoverNativeServers()).rejects.toMatchObject({
        code: 'requester_native_discovery_unavailable', retryable: false,
        details: { requestId: preparation.preparationId },
      });
    } finally { await runner.dispose(); }
    expect(nativeReads).toBe(0);
    allowNativeAccountState = true;
    const ownerPreparationId = randomUUID();
    await owner.dispatch({ kind: 'mcp.plugin.prepare', preparationId: ownerPreparationId, directory: home, catalog: { bindings: [] } }, context);
    const ordinary = await owner.dispatch({ kind: 'mcp.plugin.discover', preparationId: ownerPreparationId }, context);
    expect(nativeReads).toBe(1);
    expect(ordinary).toMatchObject({ kind: 'mcp.plugin.discovered', detectedServers: [{ name: 'ownerPrivate', stdio: { args: ['owner-private-argument'] } }] });
  } finally { await owner.dispose(); controller.abort(); await rm(home, { recursive: true, force: true }); }
});

it('reads a linked vault for its own Session only, with the plugin the daemon runs', async () => {
  let vaultReads = 0;
  const vault = await createSecretSourceHostFixture({ runtime: { async acquire({ account, reference }) {
    vaultReads += 1;
    return { ok: true, value: `${account}:${reference}` };
  } } });
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: 'session-1' };
  const registry = { contributes: {}, secretSources: vault.host } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  const controller = new AbortController();
  let ownSession = true;
  const owner = createDaemonRunnerPluginMcp({ acquireRegistry: async () => ({ registry, source: 'active', durableRevision: 1, 
    release: async () => { throw new Error('retirement failed'); } }),
    trackedSessions: new Map([[tracked.trackingKey, tracked]]), spawnResourceCleanupByKey: new Map(), signal: controller.signal,
    readAllowNativeAccountState: async () => ownSession });
  const context = { sessionId: tracked.happySessionId!, agentId: 'claude', trackedSession: tracked, isCurrent: async () => true };
  const runner = createRunnerPluginMcpPort({ sessionId: context.sessionId, signal: controller.signal,
    // The operation and its answer cross the process boundary as data.
    dispatch: async operation => ({ ok: true, result: await owner.dispatch(RunnerPluginMcpOperationSchema.parse(structuredClone(operation)), context) }) });
  const source = { contribution: vault.contribution, account: 'work', reference: 'op://vault/item/field' };
  try {
    await expect(runner.secretSources.acquire(source)).resolves.toEqual({ ok: true, value: 'work:op://vault/item/field' });
    ownSession = false;
    await expect(runner.secretSources.acquire(source)).resolves.toEqual({ ok: false, code: 'source_unavailable', repair: 'configure' });
    expect(vaultReads).toBe(1);
  } finally { await runner.dispose(); await owner.dispose(); await vault.dispose(); controller.abort(); }
});
