import { afterEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionInventoryDeps } from '@/session/actions/cliActionDeps/createCliActionInventoryDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterActionsHostExecutor } from '@/plugins/runtime/invocation/services/requesterActions';
import type { PluginActionsHostExecutor } from '@/plugins/runtime/invocation/services/actions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { SessionModelSelectionSchema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { AgentPreflightSessionControlsProbeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import axios from 'axios';
import type { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration, reloadConfiguration } from '@/configuration';
import { readNativeExecutionRunOfferedModel } from '@/agent/runtime/bridges/executionRun/structuredOutputAdmission';
import { AgentRuntimeDaemonServiceRequestV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import type { TrackedSession } from '@/daemon/types';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveBackendExecutionSurfaces } from '@/agent/runtime/registry/engineRegistry';
import { bindRequesterSessionCredentialScope, updateSettings, type StoredCredentials } from '@/persistence';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createOwnerRpcHandlerContext } from '@/rpc/handlers/encryptedRpc.testkit';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { OPENCODE_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/opencode/src/agent/preflight/models';
import { materializeOpenCodeAuthEnvironment } from '../../../../../packages/plugins/opencode/src/agent/auth/services/materialize';
import { asRecord } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeParsing';
import { OPENCODE_SERVER_BASIC_USERNAME, OPENCODE_SERVER_PASSWORD_SETTING_ID } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/attachSpec';
import { probeAgentModelsBestEffort, resetAgentModelsProbeCacheForTests } from './agentModelsProbe';

import { invokeCliPreflightMethod } from './agentPreflight';

const control = vi.hoisted(() => ({ routes: undefined as Parameters<typeof startDaemonControlServer>[0] | undefined }));
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (routes: Parameters<typeof startDaemonControlServer>[0]) => {
    control.routes = routes;
    return { port: 44322, stop: async () => { control.routes = undefined; } };
  },
}));

afterEach(resetAgentModelsProbeCacheForTests);

it('explains why the guest cannot list models when the OpenCode version command fails', async () => {
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
  const home = runtime.happyHomeDir;
  try {
    const program = await writeExecutableShim({ dir: home, fileName: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
      contents: process.platform === 'win32' ? '@echo off\r\necho PRIVATE_VERSION_FAILURE 1>&2\r\nexit /b 1\r\n'
        : '#!/bin/sh\necho PRIVATE_VERSION_FAILURE >&2\nexit 1\n' });
    vi.stubEnv('HAPPIER_OPENCODE_PATH', program);
    const entry = await runtime.registry.acquireAgentCatalogEntry?.('opencode');
    if (!entry) throw new Error('Missing OpenCode catalog entry');
    const result = await invokeCliPreflightMethod('opencode', 'probeModels', {
      cwd: home, bypassCache: true, configOptionOverrides: { opencodeBackendMode: 'server' },
    }, {
      agentCatalogEntry: entry, agentRegistrySnapshot: runtime.registry.contributes,
      accountContext: { credentials: null, accountSettings: null },
      isAgentRegistryCurrent: () => runtime.controller.isRuntimeRegistryCurrent(runtime.registry),
    }, { machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use' } });

    expect(result).toMatchObject({ ok: true, result: { availableModels: [], source: 'unavailable', refreshError: true,
      failureCause: { code: 'agent_startup_transport_failed', phase: 'client_start',
        providerErrorMessage: 'Couldn’t verify the OpenCode version on this computer.' } } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_VERSION_FAILURE');
  } finally {
    vi.unstubAllEnvs();
    await runtime.dispose();
  }
});

it.each(['saved', 'explicit'] as const)('reads models and modes from the %s OpenCode server through the admitted runtime', async placement => {
  const pluginId = 'happier.agent.opencode';
  const password = 'inventory-fixture-password';
  const authorization = `Basic ${Buffer.from(`${OPENCODE_SERVER_BASIC_USERNAME}:${password}`).toString('base64')}`;
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (request.headers.authorization !== authorization) { response.writeHead(401).end(); return; }
    requests.push(path);
    const body = path === '/global/health' ? { healthy: true }
      : path === '/agent' ? [{ name: 'remote-mode', mode: 'primary', description: `Agent description ${password}` }]
      : path === '/provider' ? { all: [{ id: 'remote', models: {
        'remote-model': { id: 'remote-model', name: 'Remote model', family: `Model family ${authorization}` },
      } }], connected: ['remote'] } : null;
    response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    pluginIds: [pluginId], accountSettingsRecordAdapter: { bindOperation: async () => ({
      readRecord: async () => ({ status: 'present', revision: 1, values: { opencodeServerBaseUrlByServerIdV1: {
        [configuration.activeServerId]: placement === 'saved' ? baseUrl : 'http://127.0.0.1:1',
        'another-home': 'http://127.0.0.1:2',
      } } }),
      writeRecord: async () => { throw new Error('Inventory must not write Account settings'); },
    }) },
  } });
  const stop = () => new Promise<void>(resolve => server.close(() => resolve()));
  const env = vi.stubEnv('PATH', runtime.happyHomeDir);
  try {
    const secrets = runtime.registry.createDaemonPluginSecretAdministrationPort?.({ pluginId, signal: new AbortController().signal });
    if (!secrets) throw new Error('Missing daemon secret administration');
    await secrets.set({ secretId: OPENCODE_SERVER_PASSWORD_SETTING_ID, canonicalOrigin: baseUrl, value: password });
    const entry = await runtime.registry.acquireAgentCatalogEntry?.('opencode');
    if (!entry) throw new Error('Missing OpenCode catalog entry');
    const probe = (method: 'probeModels' | 'probeModes', modelSelection?: SessionModelSelection) => invokeCliPreflightMethod('opencode', method, {
      cwd: runtime.happyHomeDir, bypassCache: true, modelSelection,
      ...(placement === 'explicit' ? { configOptionOverrides: { opencodeServerBaseUrl: baseUrl } } : {}),
    }, {
      agentCatalogEntry: entry, agentRegistrySnapshot: runtime.registry.contributes,
      accountContext: { credentials: null, accountSettings: null },
      isAgentRegistryCurrent: () => runtime.controller.isRuntimeRegistryCurrent(runtime.registry),
    }, {});
    const models = await probe('probeModels');
    expect(models, JSON.stringify(models)).toMatchObject({
      ok: true,
      result: { availableModels: expect.arrayContaining([expect.objectContaining({ id: 'remote/remote-model', name: 'Remote model' })]) },
    });
    const modes = await probe('probeModes');
    expect(modes, JSON.stringify(modes)).toMatchObject({
      ok: true,
      result: { availableModes: expect.arrayContaining([expect.objectContaining({ id: 'remote-mode' })]) },
    });
    expect(models).toMatchObject({ result: { availableModels: expect.arrayContaining([
      expect.objectContaining({ id: 'remote/remote-model', description: 'Model family [REDACTED]' }),
    ]) } });
    expect(modes).toMatchObject({ result: { availableModes: expect.arrayContaining([
      expect.objectContaining({ id: 'remote-mode', description: 'Agent description [REDACTED]' }),
    ]) } });
    expect(requests).toEqual(expect.arrayContaining(['/provider', '/agent']));
    expect(JSON.stringify({ models, modes }).includes(authorization)).toBe(false);
    expect(JSON.stringify({ models, modes })).not.toContain(password);
    if (placement === 'saved') {
      const attachedRequests = requests.slice();
      const managed = await probe('probeModels', SessionModelSelectionSchema.parse({
        v: 2, updatedAt: 1,
        ref: {
          source: 'account_provider_connection',
          agentTargetKey: 'agent:happier.agent.opencode/opencode',
          providerConnectionId: 'fixture-provider',
          modelId: 'provider-model',
        },
      }));
      expect(managed, JSON.stringify(managed)).toMatchObject({ ok: true, result: { refreshError: true } });
      expect(requests).toEqual(attachedRequests);
    }
    await stop();
    const unavailable = await probe('probeModels');
    expect(unavailable, JSON.stringify(unavailable)).toMatchObject({
      ok: true,
      result: {
        refreshError: true,
        failureCause: { code: 'plugin_managed_service_unavailable', actionCause: { errorCode: 'ECONNREFUSED' } },
      },
    });
    const unavailableModes = await probe('probeModes');
    expect(unavailableModes).toMatchObject({ ok: true, result: { availableModes: [], source: 'unavailable' } });
    expect(JSON.stringify({ unavailable, unavailableModes })).not.toContain(password);
  } finally {
    env.unstubAllEnvs();
    if (server.listening) await stop();
    await runtime.dispose();
  }
});

it.each(['guest-first', 'owner-first', 'addressed-home', 'guest-run', 'unadmitted-run', 'closed-run', 'owner-run', 'local-actions', 'plugin-tool'] as const)(
  'keeps the saved OpenCode inventory within its admitted Account and Home (%s)', async order => {
    const home = await mkdtemp(join(tmpdir(), 'opencode-inventory-home-'));
    const otherHomeUrl = 'https://other-home.example.test';
    const otherProfileId = 'other-home';
    const pluginId = 'happier.agent.opencode';
    const password = 'owner-fixture-password';
    const authorization = `Basic ${Buffer.from(`${OPENCODE_SERVER_BASIC_USERNAME}:${password}`).toString('base64')}`;
    const requests: string[] = [];
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      requests.push(path);
      if (request.headers.authorization !== authorization) { response.writeHead(401).end(); return; }
      const body = path === '/global/health' ? { healthy: true }
        : path === '/agent' ? [{ name: 'owner-mode', mode: 'primary' }]
        : path === '/provider' ? { all: [{ id: 'private', models: {
          'owner-model': { id: 'owner-model', name: 'Owner model' },
        } }], connected: ['private'] }
        : path === '/command' ? [{ name: 'owner-command', description: 'Private command' }]
        : path === '/skill' ? [] : null;
      response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_SERVER_URL', 'https://active-home.example.test');
    reloadConfiguration();
    try {
      const activeProfileId = configuration.activeServerId;
      await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [otherProfileId]: {
        id: otherProfileId, name: 'Other Home', serverUrl: 'https://canonical-home.example.test',
        localServerUrl: otherHomeUrl, webappUrl: otherHomeUrl, createdAt: 1, updatedAt: 1,
      } } }));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const addressedHome = order === 'addressed-home';
      let accountReads = 0;
      runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: home, runtimeOptions: {
        pluginIds: [pluginId], accountSettingsRecordAdapter: { bindOperation: async () => ({
          readRecord: async () => {
            accountReads++;
            return { status: 'present', revision: 1, values: { opencodeServerBaseUrlByServerIdV1: {
              [activeProfileId]: addressedHome ? 'http://127.0.0.1:1' : baseUrl,
              [otherProfileId]: addressedHome ? baseUrl : 'http://127.0.0.1:1',
            } } };
          },
          writeRecord: async () => { throw new Error('Inventory must not write Account settings'); },
        }) },
      } });
      vi.stubEnv('PATH', home);
      const secrets = runtime.registry.createDaemonPluginSecretAdministrationPort?.({ pluginId, signal: new AbortController().signal });
      if (!secrets) throw new Error('Missing daemon secret administration');
      await secrets.set({ secretId: OPENCODE_SERVER_PASSWORD_SETTING_ID, canonicalOrigin: baseUrl, value: password });

      const { invokeRpc } = registerCapabilitiesHandlers({ registerHandler: () => {} }, {
        filesystemEffectAdmission: createFilesystemEffectAdmission({
          resolveHomeServerIdentityId: async () => 'home',
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        }),
      });
      const owner = createOwnerRpcHandlerContext('open-code-inventory');
      if (!owner.machineAdmission) throw new Error('Missing owner admission');
      const guest = { ...owner, machineAdmission: { ...owner.machineAdmission, actorAccountId: 'other-account', role: 'use' as const } };
      if (order === 'closed-run') {
        const pid = process.pid;
        const sessionId = 'closed-account-session';
        const retainedAgent = runtime.registry.agentRuntimesByAgentId.get('opencode')?.sessionRunnerFactoryBinding;
        if (!retainedAgent) throw new Error('Missing admitted OpenCode runner binding');
        const machineId = 'fixture-machine';
        const tracked: TrackedSession = {
          trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: sessionId,
          scopedSessionRequester: {
            attribution: { accountId: guest.machineAdmission.actorAccountId, machineId,
              serverId: activeProfileId, installationId: 'fixture-installation' },
            homeServerIdentityId: 'fixture-home-identity',
          },
        };
        const daemon = await createRequesterSessionControlRuntimeFixture({
          happyHomeDir: home, activeServerDir: configuration.activeServerDir, serverId: activeProfileId,
          serverHttpBaseUrl: configuration.serverUrl, machineId, custodianAccountId: owner.machineAdmission.custodianAccountId,
          credentials: { token: 'owner-fixture-token', encryption: null },
          connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
          registry: new ConnectedServiceRuntimeRegistry(), trackedSessions: new Map([[tracked.trackingKey, tracked]]),
          getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        });
        try {
          const routes = control.routes?.agentRuntimeDaemonServices;
          if (!routes) throw new Error('Missing daemon Run service routes');
          const context: Parameters<typeof routes.dispatch>[1] = {
            sessionId, runner: { pid, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64), snapshotIdentity: 'closed-model-read' },
            retainedAgent, invocationContext: { cwd: home, environment: {}, providerBindingActive: false },
            trackedSession: tracked, isCurrent: async () => true,
          };
          const dispatch = (operation: unknown, executionRunSnapshotId?: string) => routes.dispatch(
            AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
              context: { sessionId, token: 'A'.repeat(43), executionRunSnapshotId }, operation }), context);
          const backendTarget = { kind: 'backend', backendId: 'opencode' };
          const acquired = await dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget });
          if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error(JSON.stringify(acquired));
          const { snapshotId } = acquired.result;
          try {
            const result = await dispatch({ kind: 'execution_run.native_offered_model.read_v1',
              backendTarget, modelId: 'private/owner-model', cwd: home }, snapshotId);
            expect.soft(result).toMatchObject({ ok: false, error: { code: 'model_catalog_unavailable' } });
            expect(requests).toEqual([]);
          } finally {
            await dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
          }
        } finally {
          await daemon.dispose();
        }
        return;
      }
      if (order === 'guest-run' || order === 'unadmitted-run' || order === 'owner-run') {
        const ownerRun = order === 'owner-run';
        // Every requester's credentials carry the Home they were admitted for; the installed Account's don't.
        const credentials: StoredCredentials = ownerRun ? { token: 'owner-run', encryption: null }
          : bindRequesterSessionCredentialScope({ token: 'guest-run', encryption: null },
            { serverId: activeProfileId, serverHttpBaseUrl: configuration.serverUrl });
        const settings = accountSettingsParse({});
        const operation = createInvocationSavedSecretOperationContextV1({
          machineAdmission: ownerRun ? owner.machineAdmission : order === 'guest-run' ? guest.machineAdmission : undefined,
          credentials,
          snapshot: { source: 'network', settings, rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
            settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
          serverHttpBaseUrl: configuration.serverUrl,
          isCurrent: async () => true,
        });
        const catalogEntry = await runtime.registry.acquireAgentCatalogEntry?.('opencode');
        if (!catalogEntry) throw new Error('Missing OpenCode catalog entry');
        const result = readNativeExecutionRunOfferedModel({
          backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, modelId: 'private/owner-model', cwd: home,
          catalogEntry, registrySnapshot: runtime.registry.contributes,
          createAgentInvocationServices: runtime.registry.createAgentInvocationServices,
          accountSettings: settings, promptCredentials: credentials,
          preflightDependencies: { savedSecretOperationContext: operation },
        });
        if (ownerRun) {
          await expect(result).resolves.toMatchObject({ id: 'private/owner-model' });
          expect(requests).toContain('/provider');
        } else {
          await expect.soft(result).rejects.toMatchObject({ code: 'model_catalog_unavailable' });
          expect(requests).toEqual([]);
        }
        return;
      }
      if (order === 'local-actions') {
        // The owner's own command line has a context for its Account, but no Machine admission.
        const executor = (requester: boolean) => {
          const credentials = { token: requester ? 'guest-actions' : 'owner-actions', encryption: null } as const;
          const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
            ...(requester ? { machineAdmission: guest.machineAdmission } : {}),
            credentials,
            snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
              loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
            serverHttpBaseUrl: configuration.serverUrl,
            isCurrent: async () => true,
          });
          return createActionExecutor({ ...createUnavailableActionTransportDeps(),
            ...createCliActionInventoryDeps({ token: credentials.token, sessionId: '', mode: 'plain', ctx: null,
              credentials, savedSecretOperationContext }),
          });
        };
        const input = {
          agentId: 'opencode',
          probe: { cwd: home, runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: {
            backendMode: 'server', serverBaseUrl: baseUrl, serverBaseUrlExplicit: true,
          } } },
        };
        const context = { surface: 'cli', authority: 'present_user' } as const;
        const local = executor(false);
        expect(await local.execute('agents.models.list', input, context)).toMatchObject({
          ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ id: 'private/owner-model' })]) },
        });
        expect(await local.execute('agents.session_modes.list', input, context)).toMatchObject({
          ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ id: 'owner-mode' })]) },
        });
        const requester = executor(true);
        for (const action of ['agents.models.list', 'agents.session_modes.list', 'agents.config_options.list'] as const) {
          const previousRequests = requests.slice();
          const result = await requester.execute(action, input, context);
          expect.soft(result, action).toMatchObject({ ok: true });
          expect.soft(JSON.stringify(result), action).not.toMatch(/owner-model|owner-mode/);
          expect.soft(requests, action).toEqual(previousRequests);
        }
        return;
      }
      if (order === 'plugin-tool') {
        // A plugin's tool runs in the owner's process and with the owner's sign-in, whoever it works for.
        const tokenFor = (accountId: string) => `h.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.s`;
        const operationFor = (accountId: string, machineAdmission?: typeof guest.machineAdmission | typeof owner.machineAdmission, settingsWithheld = false) => {
          const credentials = { token: tokenFor(accountId), encryption: null } as const;
          return createInvocationSavedSecretOperationContextV1({ ...(machineAdmission ? { machineAdmission } : {}), credentials, settingsWithheld,
            snapshot: settingsWithheld ? null : { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
              loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
            serverHttpBaseUrl: configuration.serverUrl, isCurrent: async () => true });
        };
        const installed = operationFor(owner.machineAdmission.custodianAccountId);
        const options: Parameters<typeof createCliActionExecutorFromCredentials>[0] = {
          credentials: installed.credentials, readCredentials: async () => installed.credentials, savedSecretOperationContext: installed,
          serverId: activeProfileId, serverApiUrl: configuration.serverUrl, machineId: 'fixture-machine',
          pluginActionExecutionOwner: 'current_process',
          actionsSettingsProvider: createSnapshotActionSettingsProvider(() => installed.readSnapshot()!, installed),
        };
        const tools = createRequesterActionsHostExecutor(options, createCliActionExecutorFromCredentials(options));
        const input = { agentId: 'opencode', probe: { cwd: home, runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: {
          backendMode: 'server', serverBaseUrl: baseUrl, serverBaseUrlExplicit: true } } } };
        const call = async (action: Parameters<PluginActionsHostExecutor['execute']>[0], context: object) => await tools.execute(action, input,
          { surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId }, serverId: activeProfileId,
            runtimeAccountId: owner.machineAdmission?.custodianAccountId, signal: new AbortController().signal, ...context } as Parameters<PluginActionsHostExecutor['execute']>[2]);
        for (const context of [{}, { machineAdmission: owner.machineAdmission }]) {
          const models = await call('agents.models.list', context);
          expect(models, JSON.stringify(models)).toMatchObject({
            ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ id: 'private/owner-model' })]) } });
          expect(await call('agents.session_modes.list', context)).toMatchObject({
            ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ id: 'owner-mode' })]) } });
        }
        // Another person without a sign-in here, with their own, and with one whose settings stay encrypted.
        const visitors = [undefined, ...[false, true].map(withheld =>
          operationFor(guest.machineAdmission.actorAccountId, guest.machineAdmission, withheld))];
        for (const context of visitors.map(visitor => ({ machineAdmission: guest.machineAdmission, ...(visitor
          ? { requesterSessionBootstrap: { credentials: visitor.credentials, savedSecretOperationContext: visitor } } : {}) }))) {
          for (const action of ['agents.models.list', 'agents.session_modes.list', 'agents.config_options.list'] as const) {
            const previousRequests = requests.slice();
            const result = await call(action, context);
            expect.soft(result, action).toMatchObject({ ok: true });
            expect.soft(JSON.stringify(result), action).not.toMatch(/owner-model|owner-mode/);
            expect.soft(requests, action).toEqual(previousRequests);
          }
        }
        return;
      }
      const methods = ['probeModels', 'probeModes', 'probeConfigOptions', 'probeCatalogs'] as const;
      const probe = (method: typeof methods[number], context: typeof owner) =>
        invokeRpc({ id: 'cli.opencode', method, params: { cwd: home } }, context);
      const readOwnerInventory = async () => {
        const models = await probe('probeModels', owner);
        expect(models, JSON.stringify(models)).toMatchObject({
          ok: true, result: { availableModels: expect.arrayContaining([expect.objectContaining({ id: 'private/owner-model' })]) },
        });
        expect(await probe('probeModes', owner)).toMatchObject({
          ok: true, result: { availableModes: expect.arrayContaining([expect.objectContaining({ id: 'owner-mode' })]) },
        });
        expect(await probe('probeConfigOptions', owner)).toMatchObject({ ok: true, result: { configOptions: [] } });
        expect(await probe('probeCatalogs', owner)).toMatchObject({
          ok: true, result: { commands: { items: expect.arrayContaining([expect.objectContaining({ command: 'owner-command' })]) } },
        });
        expect(requests).toEqual(expect.arrayContaining(['/provider', '/agent', '/command']));
      };
      if (addressedHome) {
        const registry = runtime.registry;
        await runWithServerHttpBaseUrl(otherHomeUrl, async () => {
          await readOwnerInventory();
          const surfaces = await resolveBackendExecutionSurfaces('opencode', { runtimeRegistry: registry });
          expect(await surfaces.resolveTerminalPresentation?.({ cwd: home })).toMatchObject({
            kind: 'provider_attach', runtimeDescriptorV1: { agent: { serverBaseUrl: `${baseUrl}/` } },
          });
          expect(configuration.activeServerId).toBe(activeProfileId);
        });
        return;
      }

      if (order === 'owner-first') await readOwnerInventory();
      for (const method of methods) {
        const previousRequests = requests.slice();
        const previousReads = accountReads;
        const result = await probe(method, guest);
        expect.soft(result, method).toMatchObject(method === 'probeCatalogs'
          ? { ok: false, error: { code: 'preflight-catalog-unavailable' } }
          : { ok: true });
        expect.soft(JSON.stringify(result), method).not.toMatch(/owner-model|owner-mode|owner-command/);
        expect.soft(requests, method).toEqual(previousRequests);
        expect.soft(accountReads, method).toBe(previousReads);
      }
      if (order === 'guest-first') await readOwnerInventory();
      if (order === 'owner-first') {
        const input = {
          id: 'cli.opencode', method: 'probeModels',
          params: { cwd: home, configOptionOverrides: { opencodeServerBaseUrl: baseUrl } },
        };
        expect(await invokeRpc(input, owner)).toMatchObject({
          ok: true, result: { availableModels: expect.arrayContaining([expect.objectContaining({ id: 'private/owner-model' })]) },
        });
        const previousRequests = requests.slice();
        expect.soft(JSON.stringify(await invokeRpc(input, guest))).not.toContain('owner-model');
        expect.soft(requests).toEqual(previousRequests);
      }
    } finally {
      try { await runtime?.dispose(); }
      finally {
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
        vi.unstubAllEnvs();
        reloadConfiguration();
        await rm(home, { recursive: true, force: true });
      }
    }
  },
);

async function probeWithSelectedAccount(root: string, context: AgentPreflightSessionControlsProbeContextV1) {
  const agentId = 'opencode';
  const pluginId = 'happier.agent.opencode';
  const service = { pluginId: 'happier.agent.grok', localId: 'xai' };
  const accountId = 'selected-xai';
  const { owner } = createForegroundPurposeOwnerFixture({
    consumer: { pluginId, localId: agentId }, service, accountId, purpose: 'xai-api-key',
    materializeAccount: async () => ({ kind: 'environment', env: { XAI_API_KEY: 'fixture-key' } }),
  });
  const runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: [pluginId, service.pluginId], connectedAccounts: owner },
  });
  const accountList = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    if (!new URL(url).pathname.endsWith('/qualified/accounts')) throw new Error('Unexpected Account API request');
    return { status: 200, data: { service, accounts: [{
      ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key',
      revisionSemantics: 'revisioned', credentialRevision: 'csr_accounta00000000000001',
      configurationRevision: null, configurationReady: true, displayName: 'Selected xAI', scopes: [],
    }] } };
  });
  try {
    const entry = await runtime.registry.acquireAgentCatalogEntry!(agentId);
    if (!entry?.preparePreflightLaunchEnvironment) throw new Error('OpenCode preflight preparation is unavailable');
    const catalogEntry: AgentCatalogEntry = {
      ...entry,
      getPreflightSessionControlsProbeAdapter: async () => ({
        probeModelsRaw: async ({ env }) => OPENCODE_PREFLIGHT_SESSION_CONTROLS.probeModels({
          ...context,
          environment: Object.fromEntries(Object.entries(env ?? {}).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          )),
        }),
      }),
    };
    return await runWithServerHttpBaseUrl('https://preflight.example.test', () => invokeCliPreflightMethod(
      agentId, 'probeModels', {
        cwd: root, bypassCache: true, connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.grok/xai': { source: 'connected', selection: 'profile', profileId: accountId },
        } },
      }, {
        agentCatalogEntry: catalogEntry,
        agentRegistrySnapshot: runtime.registry.contributes,
        accountContext: { credentials: { token: 'fixture-requester', encryption: null }, accountSettings: null },
        createApiClient: async () => ({} as ApiClient),
        connectedAccountsOwner: owner,
        activatePurposeBindings: input => owner.activatePurposeBindings(input),
        isAgentRegistryCurrent: () => runtime.controller.isRuntimeRegistryCurrent(runtime.registry),
        createAgentInvocationServices: runtime.registry.createAgentInvocationServices,
        agentRuntimeCacheKey: runtime.registry.readPluginOccurrenceId?.(pluginId) ?? undefined,
      }, {},
    ));
  } finally {
    accountList.mockRestore();
    await runtime.dispose();
  }
}

it.each(['stable', 'v2'] as const)('replaces the same native auth scope cache after a ChatGPT inventory refusal (%s)', async generation => {
  const rootDir = await mkdtemp(join(tmpdir(), 'opencode-warm-catalog-'));
  try {
    const { configPart } = await materializeOpenCodeAuthEnvironment({
      connectedAccountMaterializationAuthority: 'qualified', materializationId: 'selected-chatgpt', rootDir,
      requestAuth: { capabilityPath: join(rootDir, 'capability.json'), purposeBindings: [{
        purpose: { consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, purpose: 'openai-codex-model-request' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'selected-chatgpt' } },
      }] },
    });
    const chatGptBaseURL = generation === 'stable'
      ? asRecord(asRecord(asRecord(configPart?.provider)?.openai)?.options)?.baseURL
      : asRecord(asRecord(asRecord(configPart?.providers)?.openai)?.settings)?.baseURL;
    expect(chatGptBaseURL).toBeTypeOf('string');
    let baseURL: unknown = 'https://api.openai.com/v1';
    let otherProviderPresent = true;
    let transportFailed = false;
    // Only the native managed-service HTTP transport is replaced. The writer,
    // native dialect decoders, plugin catalog, host parser and cache stay real.
    const context: AgentPreflightSessionControlsProbeContextV1 = {
      cwd: '/repo', accountSettings: { opencodeCliGeneration: generation }, environment: {},
      signal: new AbortController().signal,
      resolveDeclaredSystemTool: async () => ({ executablePath: '/usr/local/bin/opencode' }),
      runDeclaredSystemToolCommand: async () => ({ ok: true, stdout: generation === 'stable' ? '1.18.33' : '2.0.20', stderr: '', exitCode: 0 }),
      probeDeclaredAcpCatalogs: async () => { throw new Error('Unexpected ACP transport'); },
      withDeclaredJsonRpcClient: async () => { throw new Error('Unexpected JSON-RPC transport'); },
      withDeclaredManagedService: async (_spec, inspect) => inspect({ request: async request => {
        if (transportFailed) throw new Error('Native inventory transport failed');
        const path = new URL(request.pathAndQuery, 'http://native.invalid').pathname;
        const model = { id: 'gpt-5.4-mini', providerID: 'openai', name: 'GPT-5.4 mini', capabilities: { input: ['text'] } };
        const otherModel = { id: 'other-model', providerID: 'other', name: 'Other model', capabilities: { input: ['text'] } };
        const body = path === '/provider'
          ? { all: [{ id: 'openai', options: { baseURL }, models: { 'gpt-5.4-mini': model } }, ...(otherProviderPresent ? [{ id: 'other', models: { 'other-model': otherModel } }] : [])], connected: ['openai', 'other'], default: {} }
          : { data: path === '/api/model' ? [model, ...(otherProviderPresent ? [otherModel] : [])]
            : path === '/api/provider' ? [{ id: 'openai', settings: { baseURL } }, ...(otherProviderPresent ? [{ id: 'other' }] : [])] : [] };
        return { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(body)).body };
      } }, context.signal),
    };
    const catalogEntry = {
      id: 'example.opencode-cache/agent', cliSubcommand: 'example.opencode-cache/agent', vendorResumeSupport: 'unsupported',
      getPreflightSessionControlsProbeAdapter: async () => ({ probeModelsRaw: async () => OPENCODE_PREFLIGHT_SESSION_CONTROLS.probeModels(context) }),
    } satisfies AgentCatalogEntry;
    // Native `auth login` changes the endpoint, not this existing cache scope.
    const params = { agentId: catalogEntry.id, catalogEntry, cwd: context.cwd };
    const api = await probeAgentModelsBestEffort(params);
    expect(api.availableModels.map(model => model.id)).toContain('openai/gpt-5.4-mini');
    baseURL = chatGptBaseURL;
    const partial = await probeAgentModelsBestEffort({ ...params, bypassCache: true });
    // The other Provider's models stay usable, so this is a complete list and no failed refresh.
    expect(partial).toMatchObject({ source: 'dynamic' });
    expect(partial).not.toHaveProperty('refreshError');
    expect(partial).not.toHaveProperty('catalogObserved');
    expect(partial.availableModels.map(model => model.id)).toEqual(['default', 'other/other-model']);
    expect(await probeAgentModelsBestEffort(params)).toEqual(partial);

    const selected = await probeWithSelectedAccount(rootDir, context);
    expect(selected, JSON.stringify(selected)).toMatchObject({
      ok: true, result: {
        availableModels: [], supportsFreeform: true, source: 'unavailable', cacheable: false, refreshError: true,
        refreshErrorMessage: expect.stringContaining('account_unverified'),
      },
    });
    otherProviderPresent = false;
    const unavailable = await probeAgentModelsBestEffort({ ...params, bypassCache: true });
    expect(unavailable).toMatchObject({ source: 'unavailable', availableModels: [], refreshError: true, cacheable: false });
    expect(unavailable).not.toHaveProperty('catalogObserved');
    resetAgentModelsProbeCacheForTests();
    expect(await probeAgentModelsBestEffort(params)).toMatchObject({ source: 'unavailable', availableModels: [], refreshError: true });
    baseURL = 'https://api.openai.com/v1';
    const recovered = await probeAgentModelsBestEffort({ ...params, bypassCache: true });
    expect(recovered.availableModels.map(model => model.id)).toContain('openai/gpt-5.4-mini');
    expect(recovered).not.toHaveProperty('refreshError');
    transportFailed = true;
    const failed = await probeAgentModelsBestEffort({ ...params, bypassCache: true });
    expect(failed.availableModels).toEqual(recovered.availableModels);
    expect(failed).toMatchObject({ refreshError: true, cacheable: false });
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
