import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { once } from 'node:events';
import axios from 'axios';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveSessionSpawnMultiProviderPool, type MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { MachineAcpInventoryRequestSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { ACP_CATALOG_ROWS_ROUTE_V1, type AcpCatalogRecordV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionInventoryDeps } from './createCliActionInventoryDeps';
import { createCliActionDeps } from '../createCliActionDeps';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { buildAgentBackendInventoryItems } from '../inventory/buildAgentBackendInventoryItems';
import { buildReviewEngineInventoryItems } from '../inventory/buildReviewEngineInventoryItems';
import { resolveScmDiffSummaryDefaultModelProfile, ScmDiffSummaryModelCatalogObservationV1Schema } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliMachineInventoryActionDeps } from './machineInventory';
import { prepareSessionAgentReadiness } from '@/session/creation/prepareSessionAgentReadiness';
import { createCapabilitiesService } from '@/capabilities/service';
import { ReviewEngineInventorySchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { createAcpAgentInventoryCapability } from '@/capabilities/registry/machineAgentsInventory';
import type { CapabilitiesDetectRequest } from '@/capabilities/types';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resolveAccountConfiguredAcpLaunch } from '@/agent/runtime/registry/engineRegistry/accountConfiguredAcp';
import { refreshActiveAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

const record = { v: 1, definitions: [{ id: 'row-review', name: 'row-review', title: 'Row Review', launch: { kind: 'command' as const, command: 'review-agent', args: ['acp'] },
   env: {}, capabilities: { supportsLoadSession: true, supportsModes: 'yes', supportsModels: 'yes',
    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2 }] } satisfies AcpCatalogRecordV1;
const privateDefinitionRecord = { v: 1, definitions: [{ ...record.definitions[0],
  env: { CONFIG: { t: 'literal', v: 'private-config' }, TOKEN: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1('private-get-resource') } },
  auth: { support: 'login_terminal', loginCommand: { command: 'private-login-command', args: ['--private-auth-config'] }, envVars: ['TOKEN'] },
  defaultMode: 'private-mode', defaultModel: 'private-model',
}] } satisfies AcpCatalogRecordV1;
const servers: Server[] = [];
const targetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'row-review', configuredBackendId: 'row-review', sourceKind: 'configured' });
afterEach(async () => {
  vi.useRealTimers();
  resetActiveAccountSettingsSnapshotForTests();
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))));
});

async function createInventory(status: 'ready' | 'partial' | 'unavailable' = 'ready', options: Readonly<{
  retireOnRead?: boolean; retireOnWrite?: boolean;
  initialRevision?: number;
  initialRecord?: AcpCatalogRecordV1;
  initialRowAbsent?: boolean;
  admitPurposes?: boolean; beforeRowRead?: () => Promise<void>;
  serveMachines?: boolean;
  accountToken?: string;
}> = {}) {
  const requests: string[] = [];
  const writes: unknown[] = [];
  let currentRecord: AcpCatalogRecordV1 = options.initialRecord ?? record;
  let revision = options.initialRowAbsent ? -1 : options.initialRevision ?? 4;
  let current = true;
  let purposeStatus: 'ready' | 'unavailable' | 'absent' = 'ready';
  const credentials = { token: options.accountToken ?? 'requester-acp', encryption: null } as const;
  const server = createServer(async (request, response) => {
    requests.push(`${request.method} ${request.url}`);
    expect(request.headers.authorization, request.url).toBe(`Bearer ${credentials.token}`);
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/account/encryption/currentness') {
      response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    } else if (options.serveMachines && request.url === '/v1/machines?daemonStateScope=active') {
      response.end(JSON.stringify([true, false].map(active => ({
        id: active ? 'reachable' : 'offline', kind: 'persistent', active, activeAt: Date.now(),
        presenceProtocolVersion: 1, revokedAt: null, replacedByMachineId: null, metadata: null,
      }))));
    } else if (options.admitPurposes && request.url === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
      if (purposeStatus === 'unavailable') { response.statusCode = 503; response.end('{}'); }
      else response.end(JSON.stringify(purposeStatus === 'absent' ? { status: 'absent' } : {
        status: 'present', revision: 1, content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') },
      }));
    } else if (request.url === ACP_CATALOG_ROWS_ROUTE_V1) {
      if (request.method === 'POST') {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => { body += chunk; });
        request.on('end', () => {
          const mutation = JSON.parse(body) as { content: { t: 'plain'; v: AcpCatalogRecordV1 } };
          writes.push(mutation);
          currentRecord = mutation.content.v;
          revision += 1;
          if (options.retireOnWrite) current = false;
          response.end(JSON.stringify({ status: 'updated', revision, cursor: revision }));
        });
        return;
      }
      await options.beforeRowRead?.();
      if (options.retireOnRead) current = false;
      if (status === 'unavailable') { response.statusCode = 403; response.end(JSON.stringify({ error: 'forbidden' })); }
      else response.end(JSON.stringify(revision < 0 ? { status: 'absent' } : { status: 'present', revision, content: { t: 'plain', v: status === 'partial'
        ? { ...currentRecord, definitions: [...currentRecord.definitions, { id: 'invalid' }] } : currentRecord } }));
    } else if (options.initialRowAbsent && request.url === '/v2/account/settings') {
      response.end(JSON.stringify({ version: 7, content: { t: 'plain', v: {
        neighboringRoot: { keep: true }, acpCatalogSettingsV1: { v: 2, backends: record.definitions },
      } } }));
    } else { response.statusCode = 404; response.end('{}'); }
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 99,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: 'daemon-acp' }) });
  const incumbent = getActiveAccountSettingsSnapshot();
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
    serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, isCurrent: async () => current,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const deps = createCliActionInventoryDeps({ token: credentials.token, credentials, savedSecretOperationContext: operationContext,
    sessionId: 'requester-session', mode: 'plain', ctx: null, rawSession: { metadata: { sessionModelsV1: {
      provider: 'customAcp', availableModels: [{ id: 'stale-model', name: 'Stale model' }] } } } });
  return { deps, requests, writes, incumbent, operationContext, credentials,
    setPurposeStatus: (status: typeof purposeStatus) => { purposeStatus = status; },
    setRow: (next: AcpCatalogRecordV1) => { currentRecord = next; revision += 1; },
    readRow: () => ({ record: currentRecord, revision }) };
}

describe('ACP Action inventory row authority', () => {
  beforeAll(async () => {
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.muse', 'happier.review.deepsec', CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId] } });
    return () => runtime.dispose();
  });

  it("lists the review engines of a computer that can't open its requester's Settings", async () => {
    const credentials = { token: 'guest', encryption: null } as const;
    const isCurrent = { value: true };
    const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: null, settingsWithheld: true,
      serverHttpBaseUrl: 'http://127.0.0.1:9', isCurrent: async () => isCurrent.value });
    const deps = createCliActionInventoryDeps({ token: credentials.token, credentials, savedSecretOperationContext,
      sessionId: '', mode: 'plain', ctx: null });
    const read = () => deps.reviewEnginesList!({ sessionId: null, includeDisabled: true, engineIds: ['claude'] });
    expect(await read()).toMatchObject({ items: [expect.objectContaining({ value: 'agent:happier.agent.claude/claude', enabled: true })] });
    isCurrent.value = false;
    await expect(read()).rejects.toMatchObject({ reason: 'scope-retired' });
  });

  it('probes command availability on reachable Account computers during ACP preview', async () => {
    const { deps, requests, writes, operationContext } = await createInventory('ready', { serveMachines: true });
    const probed: string[] = [];
    const backend = { ...record.definitions[0]!, id: 'preview', name: 'preview' };
    const executor = createActionExecutor({ ...deps, machinesAgentsList: async ({ machineId }) => {
      probed.push(machineId);
      return { items: [{
        agentId: 'happier.agent.custom-acp/custom-acp', definitionId: backend.id, title: backend.title,
        installed: true, managed: false, version: null, latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
        platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
        dependencies: [],
      }] };
    } });
    const result = await runWithServerHttpBaseUrl(operationContext.serverHttpBaseUrl, () => executor.execute(
      'agents.acp.backends.upsert', { backend, dryRun: true }, { surface: 'ui', authority: 'present_user',
        presentUserConfirmation: { actionId: 'agents.acp.backends.upsert' } },
    ));
    expect(result, JSON.stringify({ result, requests })).toMatchObject({ ok: true, result: { dryRun: true, machines: [
      { machineId: 'reachable', commandFound: true },
      { machineId: 'offline', commandFound: null },
    ] } });
    expect(probed).toEqual(['reachable']);
    expect(writes).toEqual([]);
  });

  it('keeps complete backend discovery and honors a deliberate 201-row projection', async () => {
    const initialRecord = { v: 1, definitions: Array.from({ length: 202 }, (_, index) => ({
      ...record.definitions[0], id: `backend-${index}`, name: `backend-${index}`, title: `Backend ${index}`,
    })) } satisfies AcpCatalogRecordV1;
    const { deps } = await createInventory('ready', { initialRecord });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    for (const [limit, count] of [[undefined, undefined], [201, 201], [2, 2]] as const) {
      const result = await executor.execute('agents.backends.list', limit === undefined ? {} : { limit },
        { surface: 'cli', authority: 'present_user' });
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) throw new Error('Backend inventory refused');
      const parsed = PUBLIC_ACTION_OUTPUT_SCHEMAS['agents.backends.list'].parse(result.result);
      if (count === undefined) expect(parsed.items.filter(item => item.backendId?.startsWith('backend-'))).toHaveLength(202);
      else expect(parsed.items).toHaveLength(count);
    }
  });

  it.each([
    { name: 'nothing is saved', settings: accountSettingsParse({}), expectedDefault: true, expectedEnabled: true, expectedPool: false },
    { name: "Account's default is a Pool", settings: accountSettingsParse({
      multiProviderPoolsV1: [{ id: 'account-pool', label: 'Account pool', models: [], legs: [{
        group: { service: { pluginId: 'happier.agent.claude', localId: 'claude' }, groupId: 'default' },
        fallback: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, modelId: 'default' },
      }] } satisfies MultiProviderPoolV1], defaultMultiProviderPoolIdV1: 'account-pool',
    }), expectedDefault: false, expectedEnabled: true, expectedPool: true },
    { name: 'the default Agent is switched off in the Account', settings: accountSettingsParse({
      backendEnabledByTargetKey: { [buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } })]: false },
    }), expectedDefault: false, expectedEnabled: false, expectedPool: false },
  ])('publishes the start default only when real Session admission will use an Agent ($name)', async ({ settings, expectedDefault, expectedEnabled, expectedPool }) => {
    const { deps, operationContext } = await createInventory();
    const snapshot = operationContext.readSnapshot();
    if (!snapshot) throw new Error('Requester Account retired');
    await operationContext.replaceAccountSettings({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1, settings });
    if (expectedPool) expect(resolveSessionSpawnMultiProviderPool({ settings, authoredProviderBinding: false })).toMatchObject({ kind: 'pool' });
    if (!deps.agentsBackendsList) throw new Error('Agent inventory is unavailable');
    const result = await deps.agentsBackendsList({}, undefined, undefined);
    if (expectedEnabled) expect(result.items).toContainEqual(expect.objectContaining({ agentId: 'claude', enabled: true }));
    else expect(result.items).not.toContainEqual(expect.objectContaining({ agentId: 'claude' }));
    expect(result.defaultTargetKey !== undefined).toBe(expectedDefault);
  });

  it('publishes the default Agent of the admitted start', async () => {
    const { deps } = await createInventory();
    if (!deps.agentsBackendsList) throw new Error('Agent inventory is unavailable');
    const read = (projectDefaults?: ProjectSessionDefaultsV1) => deps.agentsBackendsList!({}, {
      sessionCreationDefaults: { context: projectDefaults ? { projectDefaults } : {}, authoredChoices: {} },
    }, undefined);
    const withoutProject = await read();
    expect(withoutProject.items.find(item => item.targetKey === withoutProject.defaultTargetKey)?.agentId).toBe('claude');
    const projectAgent = withoutProject.items.find(item => item.backendId === 'row-review')?.agentTarget;
    if (!projectAgent) throw new Error('The configured Agent is missing');
    const withProject = await read({ defaultAgentTarget: projectAgent });
    expect(withProject.defaultTargetKey).toBe(buildBackendTargetKeyV2(projectAgent));
  });

  it('uses the admitted Session Machine for CLI Run Agent readiness and reflects recovery', async () => {
    const initialRecord = { v: 1, definitions: [{ ...record.definitions[0],
      launch: { kind: 'command', command: process.execPath, args: [] } }] } satisfies AcpCatalogRecordV1;
    const { deps, credentials } = await createInventory('ready', { initialRecord, admitPurposes: true });
    const capability = createAcpAgentInventoryCapability({ accountId: 'custodian' });
    const machine = createCapabilitiesService({ capabilities: [capability],
      checklists: { 'machine-details': [], 'new-session': [] }, buildContext: async () => ({ cliSnapshot: null }) });
    let targetInstalled = false;
    const queriedMachines: string[] = [];
    const machineDeps = createCliMachineInventoryActionDeps({ credentials }, {
      inventoryDeps: deps,
      async callMachineAction(input) {
        if (input.method === 'daemon.extensions.contributionRegistryProjection.describe') {
          return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } };
        }
        if (input.method !== 'capabilities.detect') throw new Error('Unexpected Machine RPC');
        queriedMachines.push(input.machineId);
        const request = input.request as CapabilitiesDetectRequest;
        // This transport simulates two Machines with different executable availability.
        if (input.machineId === 'target-machine' && !targetInstalled) {
          return await machine.detect({ ...request, requests: request.requests?.map(entry => {
            if (!entry.params || typeof entry.params !== 'object' || !('definitions' in entry.params)) return entry;
            const parsed = MachineAcpInventoryRequestSchema.parse(entry.params);
            return { ...entry, params: { ...parsed, definitions: parsed.definitions.map(definition => ({ ...definition,
              launch: { kind: 'command', command: 'happier-test-missing-configured-agent-617', args: [] },
            })) } };
          }) });
        }
        return await machine.detect(request);
      },
    });
    const executor = createActionExecutor({ ...deps, ...machineDeps });
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home',
      defaultSessionId: 'target-session', defaultSessionMachineId: 'target-machine',
    } as const;
    const readChoice = async (sessionId: string) => {
      const result = await executor.execute('action.options.resolve', {
        actionId: 'subagents.plan.start', fieldPath: 'backendTargetKeys', sessionId,
      }, context);
      if (!result.ok) throw new Error(`${result.errorCode}: ${result.error}`);
      return PUBLIC_ACTION_OUTPUT_SCHEMAS['action.options.resolve'].parse(result.result).options
        .find(option => option.label === 'Row Review');
    };
    expect(await readChoice('target-session')).toMatchObject({ disabled: true, description: expect.any(String) });
    const foreignChoice = await readChoice('another-session');
    expect(foreignChoice?.label).toBe('Row Review');
    expect(foreignChoice?.disabled).toBeFalsy();
    targetInstalled = true;
    const recovered = await readChoice('target-session');
    expect(recovered?.label).toBe('Row Review');
    expect(recovered?.disabled).toBeFalsy();
    expect(queriedMachines).toEqual(['target-machine', 'target-machine']);
  });

  it.each(['guest', 'custodian'] as const)('keeps the host Account ACP catalog private for an admitted %s list', async actor => {
    const hostRecord = { v: 1, definitions: [{ ...record.definitions[0], id: 'host-only', title: 'Host private Agent',
      launch: { kind: 'command', command: process.execPath, args: ['--host-private-config'] },
    }] } satisfies AcpCatalogRecordV1;
    const { deps, credentials, requests } = await createInventory('ready', { initialRecord: hostRecord });
    const service = createCapabilitiesService({ capabilities: [createAcpAgentInventoryCapability({ accountId: 'custodian' })],
      checklists: { 'machine-details': [], 'new-session': [] }, buildContext: async () => ({ cliSnapshot: null }) });
    const nativeFacts = { installed: true, version: '1.0', latestVersion: null,
      update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'unsupported' },
      platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] };
    // Machine RPC is the boundary; Account catalog admission, Action execution,
    // definition projection and the registered ACP capability all remain real.
    const machineDeps = createCliMachineInventoryActionDeps({ credentials }, {
      inventoryDeps: deps, callMachineAction: async input => {
        if (input.method === 'daemon.extensions.contributionRegistryProjection.describe') {
          return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
            'acme/helper': { id: 'helper', title: 'Remote Helper', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
          } } };
        }
        if (input.method !== 'capabilities.detect') throw new Error('Unexpected Machine RPC');
        const response = await service.detect(input.request as CapabilitiesDetectRequest);
        return { ...response, results: { ...response.results,
          'cli.acme/helper': { ok: true, checkedAt: 1, data: nativeFacts },
        } };
      },
    });
    const executor = createActionExecutor({ ...deps, ...machineDeps });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
      accountId: actor, custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'machines.agents.list', requestId: 'list',
      machineId: 'machine', installationId: 'installation', target: { kind: 'machine', machineId: 'machine' },
      requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const context = { surface: 'cli' as const, authority: 'account_automation' as const,
      externalActionExecutionAuthorization: authorization };
    const result = await executor.execute('machines.agents.list', { machineId: 'machine' }, context);
    if (actor === 'guest') {
      expect(result).toEqual({ ok: true, result: {
        items: [{ agentId: 'acme/helper', title: 'Remote Helper', ...nativeFacts }],
        definitionCatalog: { status: 'unavailable', reason: 'requester-account-unavailable' },
      } });
      expect(requests).toEqual([]);
      // The guest's explicit executable-only draft remains usable on this root.
      const draft = await machineDeps.machinesAgentsList?.({ machineId: 'machine',
        draftDefinitions: [{ definitionId: 'guest-draft', title: 'Guest Agent',
          launch: { kind: 'command', command: process.execPath, args: [] } }],
      }, context);
      expect(draft).toMatchObject({ items: [{ definitionId: 'guest-draft', title: 'Guest Agent', installed: true }] });
      expect(requests).toEqual([]);
    } else {
      expect(result).toMatchObject({ ok: true, result: { items: [
        { agentId: 'acme/helper', title: 'Remote Helper', ...nativeFacts },
        { agentId: buildQualifiedPluginContributionKey(CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1),
          definitionId: 'host-only', title: 'Host private Agent', installed: true },
      ] } });
      expect(result).not.toHaveProperty('result.definitionCatalog');
      expect(requests).toContain(`GET ${ACP_CATALOG_ROWS_ROUTE_V1}`);
    }
  });
  it.each([['guest', 'guest-own', null], ['custodian', 'host-only', null], ['custodian', 'not-saved', 'agent_cli_not_ready']] as const)(
    'decides Session start readiness for a %s custom ACP definition %s through the real inventory owner', async (actor, definitionId, refusal) => {
      const hostRecord = { v: 1, definitions: [{ ...record.definitions[0], id: 'host-only', title: 'Host private Agent',
        launch: { kind: 'command', command: process.execPath, args: [] } }] } satisfies AcpCatalogRecordV1;
      const { deps, credentials, requests } = await createInventory('ready', { initialRecord: hostRecord });
      const service = createCapabilitiesService({ capabilities: [createAcpAgentInventoryCapability({ accountId: 'custodian' })],
        checklists: { 'machine-details': [], 'new-session': [] }, buildContext: async () => ({ cliSnapshot: null }) });
      // Machine RPC is the boundary; the inventory Action, its foreign-root rule,
      // the ACP capability and the readiness decision all remain real.
      const machineDeps = createCliMachineInventoryActionDeps({ credentials }, {
        inventoryDeps: deps, callMachineAction: async input => {
          if (input.method === 'daemon.extensions.contributionRegistryProjection.describe') {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } };
          }
          if (input.method !== 'capabilities.detect') throw new Error('Unexpected Machine RPC');
          return await service.detect(input.request as CapabilitiesDetectRequest);
        },
      });
      const executor = createActionExecutor({ ...deps, ...machineDeps });
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
        accountId: actor, custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'machines.agents.list', requestId: 'readiness',
        machineId: 'machine', installationId: 'installation', target: { kind: 'machine', machineId: 'machine' },
        requestEnvelopeDigest: 'a'.repeat(43),
      } });
      const context = { surface: 'cli' as const, authority: 'account_automation' as const,
        externalActionExecutionAuthorization: authorization };
      const agentId = buildQualifiedPluginContributionKey(CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1);
      const result = await prepareSessionAgentReadiness({ machineId: 'machine', serverId: 'home', agentId, definitionId,
        invoke: (action, input) => executor.execute(action, input, context) });
      // A guest's own definition is not this Machine's to inspect (11c33c09ff5):
      // readiness leaves the executable to the launch, which reads it under the
      // guest's own custody. The custodian's own catalog keeps its pre-birth answer.
      expect(result).toEqual(refusal ? { result: { type: 'error', code: refusal, agentId, retryable: false } } : null);
      if (actor === 'guest') expect(requests).toEqual([]);
    });
  it.each(['models', 'session_modes', 'config_options', 'summary'] as const)('returns native %s evidence in the Session workspace unless a probe directory is explicit', async kind => {
    await withTempDir('happier-acp-action-probe-', async directory => {
      // Genuine executable boundary: the real ACP transport negotiates this
      // agent's session state; catalog admission, probing and Actions are real.
      const script = writeAcpTestAgentScript({ dir: directory, fileName: 'catalog-probe.mjs', source: `
        let buffer = '';
        const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
        process.stdin.on('data', chunk => {
          buffer += chunk.toString();
          const lines = buffer.split('\\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const request = JSON.parse(line);
            if (request.method === 'initialize') {
              reply(request.id, { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
            } else if (request.method === 'session/new') {
              reply(request.id, {
                sessionId: 'catalog-probe-session',
                models: { currentModelId: 'agent-model', availableModels: [{
                  id: 'agent-model', name: 'Agent model', description: process.cwd(),
                  contextWindowTokens: 32000,
                  capabilities: { structuredOutput: 'supported' },
                  modelOptions: [{ id: 'reasoning', name: 'Reasoning', type: 'select', currentValue: 'private-current-value',
                    options: [{ value: 'private-current-value', name: 'Current reasoning' }] }],
                }] },
                modes: { currentModeId: 'agent-mode', availableModes: [{
                  id: 'agent-mode', name: 'Agent mode', description: process.cwd(),
                }] },
                configOptions: [{ id: 'agent-config', name: 'Agent config', description: process.cwd(),
                  type: 'select', currentValue: 'on', options: [{ value: 'on', name: 'On' }] }],
              });
            } else if (request.id !== undefined) {
              reply(request.id, {});
            }
          }
        });
      ` });
      const initialRecord = { v: 1, definitions: [{ ...record.definitions[0],
        launch: { kind: 'command', command: process.execPath, args: [script] },
      }] } satisfies AcpCatalogRecordV1;
      const { credentials, operationContext, requests, incumbent, setPurposeStatus } = await createInventory('ready', {
        initialRecord, admitPurposes: kind === 'summary',
      });
      if (kind === 'summary') {
        const snapshot = operationContext.readSnapshot();
        if (!snapshot) throw new Error('Requester snapshot retired');
        await operationContext.replaceAccountSettings({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1, settings: accountSettingsParse({
          backendEnabledByTargetKey: Object.fromEntries([...readCurrentContributionRegistry().agentDefinitionsById.values()]
            .flatMap(entry => entry.identity ? listAgentExecutionTargetsV1(entry.identity).map(target => [buildBackendTargetKeyV2(target), false]) : [])),
        }) });
      }
      const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
        savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: { machineId: 'configured-summary-machine', invoke: async () => { throw new Error('Unexpected recursion'); } } }));
      if (kind === 'summary') {
        const read = async (discover = false) => {
          const result = await executor.execute('agents.models.list', { purpose: 'scm_diff_summary', machineId: 'configured-summary-machine',
            ...(discover ? { discoveryTargetKey: targetKey } : {}) }, { surface: 'cli', authority: 'account_automation' });
          expect(result).toMatchObject({ ok: true });
          if (!result.ok || !result.result || typeof result.result !== 'object' || !('scmDiffSummaryCatalog' in result.result)) throw new Error('Missing catalog');
          return ScmDiffSummaryModelCatalogObservationV1Schema.parse(result.result.scmDiffSummaryCatalog);
        };
        const catalog = await read();
        expect(catalog.profiles).toEqual(expect.arrayContaining([expect.objectContaining({ structuredOutput: 'unknown',
          modelSelector: { backendTargetKey: targetKey, modelId: 'agent-model' } })]));
        expect(catalog.automaticProfiles).toEqual([]);
        expect(catalog.discoveryTargetKeys).toContain(targetKey);
        expect.soft(requests).not.toContain('GET /v2/account/settings');
        // ACP does not prove JSON support for this model: the task-runner owner
        // offers no Auto model rather than inventing an executable one.
        expect(resolveScmDiffSummaryDefaultModelProfile(catalog.profiles)).toBeNull();
        expect(await read(true)).toMatchObject({ profiles: catalog.profiles });
        const beforeFailure = operationContext.readSnapshot();
        if (!beforeFailure) throw new Error('Requester retired before metadata failure');
        await operationContext.replaceAccountSettings({ ...beforeFailure, settings: accountSettingsParse({
          ...beforeFailure.settings, backendEnabledByTargetKey: { ...beforeFailure.settings.backendEnabledByTargetKey,
            'agent:happier.agent.codex/codex': true },
        }) });
        setPurposeStatus('unavailable');
        const incomplete = await read();
        expect(incomplete).toMatchObject({ profiles: catalog.profiles, automaticProfiles: [],
          unavailableReason: 'account_metadata_unavailable' });
        expect(incomplete).not.toHaveProperty('probeFailures');
        // An Account that never chose one is complete, not unavailable.
        setPurposeStatus('absent');
        expect(await read()).not.toHaveProperty('unavailableReason');
        const afterFailure = operationContext.readSnapshot();
        if (!afterFailure) throw new Error('Requester retired during metadata failure');
        await operationContext.replaceAccountSettings({ ...afterFailure, settings: beforeFailure.settings });
        setPurposeStatus('ready');
        const recovered = await read();
        expect(recovered.profiles).toEqual(catalog.profiles);
        expect(recovered).not.toHaveProperty('unavailableReason');
        expect(requests).not.toContain('GET /v2/account/settings');
        expect(requests).not.toContain('GET /v1/account/encryption');
        expect(requests.filter(request => request.startsWith('POST '))).toEqual([]);
        const current = operationContext.readSnapshot();
        if (!current) throw new Error('Requester retired before the disabled-target check');
        await operationContext.replaceAccountSettings({ ...current, settingsVersion: current.settingsVersion + 1, settings: accountSettingsParse({
          ...current.settings, backendEnabledByTargetKey: { ...current.settings.backendEnabledByTargetKey, [targetKey]: false },
        }) });
        const disabled = await read(true);
        expect(disabled.profiles).toEqual([]);
        expect(disabled.discoveryTargetKeys).not.toContain(targetKey);
        expect(requests).toContain(`GET ${ACP_CATALOG_ROWS_ROUTE_V1}`);
        expect(requests.some(request => request.startsWith('POST'))).toBe(false);
        expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
        return;
      }
      const actionId = kind === 'models' ? 'agents.models.list'
        : kind === 'session_modes' ? 'agents.session_modes.list' : 'agents.config_options.list';
      const id = kind === 'models' ? 'agent-model' : kind === 'session_modes' ? 'agent-mode' : 'agent-config';
      const label = kind === 'models' ? 'Agent model' : kind === 'session_modes' ? 'Agent mode' : 'Agent config';
      const context = { surface: 'cli', authority: 'account_automation' } as const;
      const ordinary = await executor.execute(actionId, { backendTargetKey: targetKey }, context);
      expect(ordinary).toMatchObject({ ok: true, result: { source: 'dynamic', items: expect.arrayContaining([
        expect.objectContaining({ id, label, description: process.cwd() }),
      ]) } });
      if (!ordinary.ok) throw new Error(JSON.stringify(ordinary));
      expect(ordinary.result).not.toHaveProperty('probeObservation');

      const scoped = await runAddedHostedSession({ environment: process.env, workingDirectory: directory, end: () => {} },
        () => executor.execute(actionId, { backendTargetKey: targetKey }, context));
      expect(scoped).toMatchObject({ ok: true, result: { source: 'dynamic', items: expect.arrayContaining([
        expect.objectContaining({ id, label, description: directory }),
      ]) } });

      const explicit = await executor.execute(actionId, { backendTargetKey: targetKey,
        probe: { cwd: directory },
      }, context);
      expect(explicit).toMatchObject({ ok: true, result: { source: 'dynamic', items: expect.arrayContaining([
        expect.objectContaining({ id, label, description: directory }),
      ]), probeObservation: kind === 'models' ? {
        source: 'dynamic', availableModels: expect.arrayContaining([expect.objectContaining({
          id, name: label, description: directory, contextWindowTokens: 32000,
          modelOptions: [expect.objectContaining({ id: 'reasoning', currentValue: 'private-current-value' })],
        })]),
      } : kind === 'session_modes' ? { source: 'dynamic', availableModes: [{ id, name: label, description: directory }] }
        : { source: 'dynamic', configOptions: [expect.objectContaining({ id, name: label, description: directory })] } } });
      expect(requests).toContain(`GET ${ACP_CATALOG_ROWS_ROUTE_V1}`);
      expect(requests.some(request => request.startsWith('POST'))).toBe(false);
      expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
    });
  });

  it.each(['model list', 'Source Control summary'] as const)('scopes configured ACP models in the %s to the requesting Account', async surface => {
    await withTempDir('happier-acp-account-models-', async dir => {
      const modelFile = join(dir, 'model.txt');
      const script = writeAcpTestAgentScript({ dir, fileName: 'account-models.mjs', source: `
        import { readFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        const model = readFileSync(process.argv[2], 'utf8');
        createInterface({ input: process.stdin }).on('line', line => {
          const { id, method } = JSON.parse(line);
          if (id === undefined) return;
          const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {}, authMethods: [] }
            : method === 'session/new' ? { sessionId: 'fixture', models: {
                currentModelId: model, availableModels: [{ id: model, name: model }],
              } } : {};
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
        });
      ` });
      const initialRecord = { v: 1, definitions: [{ ...record.definitions[0],
        launch: { kind: 'command', command: process.execPath, args: [script, modelFile] },
      }] } satisfies AcpCatalogRecordV1;
      const summary = surface === 'Source Control summary';
      const machineId = 'shared-machine';
      const readModels = async (accountToken: string) => {
        const { credentials, operationContext } = await createInventory('ready', {
          initialRecord, accountToken, admitPurposes: summary,
        });
        if (summary) {
          const snapshot = operationContext.readSnapshot();
          if (!snapshot) throw new Error('Requester snapshot retired');
          await operationContext.replaceAccountSettings({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1, settings: accountSettingsParse({
            backendEnabledByTargetKey: Object.fromEntries([...readCurrentContributionRegistry().agentDefinitionsById.values()]
              .flatMap(entry => entry.identity ? listAgentExecutionTargetsV1(entry.identity).map(target => [buildBackendTargetKeyV2(target), false]) : [])),
          }) });
        }
        const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
          savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null,
          machineActionDirectTargetTransport: { machineId, invoke: async () => { throw new Error('Unexpected Machine RPC'); } },
        }));
        return executor.execute('agents.models.list', summary
          ? { purpose: 'scm_diff_summary', machineId } : { backendTargetKey: targetKey },
        { surface: 'cli', authority: 'account_automation' });
      };
      const expectedModel = (model: string) => summary ? { ok: true, result: { scmDiffSummaryCatalog: {
        profiles: expect.arrayContaining([expect.objectContaining({ modelSelector: { backendTargetKey: targetKey, modelId: model } })]),
      } } } : { ok: true, result: { source: 'dynamic', items: [{ id: 'default', label: 'Default' }, { id: model, label: model }] } };

      await writeFile(modelFile, 'first-account-model');
      expect(await readModels('first-model-account')).toMatchObject(expectedModel('first-account-model'));
      await writeFile(modelFile, 'second-account-model');
      expect(await readModels('second-model-account')).toMatchObject(expectedModel('second-account-model'));
      expect(await readModels('first-model-account')).toMatchObject(expectedModel('first-account-model'));
    });
  });

  it('lists row-backed Agents and review engines in requester custody without a Settings write', async () => {
    const { deps, requests, incumbent, operationContext } = await createInventory();
    // Temporary failure-only network diagnostic; the actual Axios adapter and replies stay unchanged.
    const currentnessPath = '/v1/account/encryption/currentness';
    const currentnessOutcomes: Array<Readonly<{ path: string; status?: number; mode?: 'plain' | 'e2ee'; code?: string }>> = [];
    const observer = axios.interceptors.response.use(response => {
      if (response.config.url?.endsWith(currentnessPath)) {
        const data: unknown = response.data;
        const mode = data && typeof data === 'object' && 'mode' in data
          && (data.mode === 'plain' || data.mode === 'e2ee') ? data.mode : undefined;
        currentnessOutcomes.push({ path: currentnessPath, status: response.status, ...(mode ? { mode } : {}) });
      }
      return response;
    }, (error: unknown) => {
      if (axios.isAxiosError(error) && error.config?.url?.endsWith(currentnessPath)) {
        currentnessOutcomes.push({ path: currentnessPath,
          ...(error.response ? { status: error.response.status } : {}),
          ...(error.code ? { code: error.code } : {}),
        });
      }
      return Promise.reject(error);
    });
    try {
      expect(await deps.agentsBackendsList!({ includeDisabled: true }, undefined, undefined)).toMatchObject({ items: expect.arrayContaining([
        expect.objectContaining({ backendId: 'row-review', label: 'Row Review' }),
      ]) });
      expect(await deps.reviewEnginesList!({ sessionId: 'requester-session' })).toMatchObject({ items: expect.arrayContaining([
        expect.objectContaining({ engineId: targetKey, label: 'Row Review' }),
      ]) });
      expect(operationContext.readSnapshot()?.settingsVersion).toBe(7);
      expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
      expect(requests).toContain(`GET ${ACP_CATALOG_ROWS_ROUTE_V1}`);
      expect(requests.some(request => request.startsWith('POST'))).toBe(false);
    } catch (error) {
      console.error('ACP inventory currentness HTTP outcomes:', JSON.stringify(currentnessOutcomes));
      throw error;
    } finally {
      axios.interceptors.response.eject(observer);
    }
  });

  it.each(['partial', 'unavailable'] as const)('discovers built-in inventory with %s ACP authority but refuses configured metadata fallback', async status => {
    const { deps } = await createInventory(status);
    const agents = await deps.agentsBackendsList!({}, undefined, undefined);
    expect(agents.items).toContainEqual(expect.objectContaining({ agentId: 'claude' }));
    expect(agents.items).not.toContainEqual(expect.objectContaining({ backendId: 'row-review' }));
    const reviews = await deps.reviewEnginesList!({ sessionId: 'requester-session' });
    expect(reviews).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ engineId: 'claude' })]) });
    expect(reviews).toMatchObject({ items: expect.not.arrayContaining([expect.objectContaining({ engineId: targetKey })]) });
    await expect(deps.agentsModelsList!({ agentId: 'customAcp', backendTargetKey: targetKey }, {}))
      .rejects.toMatchObject({ code: 'ACP_CATALOG_UNAVAILABLE' });
    await expect(deps.agentsSessionModesList!({ agentId: 'customAcp', backendTargetKey: targetKey }))
      .rejects.toMatchObject({ code: 'ACP_CATALOG_UNAVAILABLE' });
    await expect(deps.agentsConfigOptionsList!({ agentId: 'customAcp', backendTargetKey: targetKey }, {}))
      .rejects.toMatchObject({ code: 'ACP_CATALOG_UNAVAILABLE' });
  });

  it.each(['partial', 'unavailable'] as const)('returns the canonical typed refusal for a %s private detail Action', async status => {
    const { credentials, operationContext, requests, incumbent } = await createInventory(status, { initialRecord: privateDefinitionRecord });
    const observations: unknown[] = [];
    const executor = createActionExecutor({ ...createCliActionDeps({ token: credentials.token, credentials,
      savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }),
      interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),
      observeActionExecution: observation => { observations.push(observation.result); } });
    const result = await executor.execute('agents.acp.backends.get', { backendId: 'row-review' }, { surface: 'cli', authority: 'account_automation' });
    expect(result)
      .toEqual({ ok: false, errorCode: 'acp_catalog_unavailable', error: 'acp_catalog_unavailable' });
    expect(observations).toEqual([{ ok: false, errorCode: 'acp_catalog_unavailable', error: 'acp_catalog_unavailable' }]);
    expect(requests).toContain(`GET ${ACP_CATALOG_ROWS_ROUTE_V1}`);
    expect(requests.some(request => request.startsWith('POST'))).toBe(false);
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
  });

  it('returns the launcher profile descriptors through the Agent and CLI Review inventory read', async () => {
    const { deps } = await createInventory();
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    const capability = await executionRunsCapability.detect({
      context: { cliSnapshot: { path: '', clis: {}, tmux: { available: false }, windowsTerminal: { available: false } } },
      request: { id: 'tool.executionRuns', params: { sessionId: 'requester-session' } },
    });
    expect(capability).toMatchObject({ executionRunProfiles: expect.arrayContaining([
      expect.objectContaining({ id: 'happier.review.deepsec/review', optionsSchema: expect.any(Object),
        optionsInputHints: expect.any(Object) }),
    ]) });
    const input = { sessionId: 'requester-session' };
    const launcherInventory = capability as { executionRunProfiles: unknown[] };
    for (const surface of ['agent', 'cli'] as const) {
      const context = { surface, authority: 'account_automation', defaultSessionId: input.sessionId } as const;
      const control = await executor.execute('review.engines.list', input, context);
      if (!control.ok) throw new Error(`${surface} control refused: ${control.errorCode}`);
      const legacyInventory = ReviewEngineInventorySchema.parse(control.result);
      expect(legacyInventory).not.toHaveProperty('executionRunProfiles');
      const result = await executor.execute('review.engines.list', { ...input, includeExecutionRunProfiles: true }, context);
      if (!result.ok) throw new Error(`${surface} profile read refused: ${result.errorCode}`);
      expect(ReviewEngineInventorySchema.parse(result.result))
        .toMatchObject({ items: legacyInventory.items, executionRunProfiles: launcherInventory.executionRunProfiles });
    }
  });

  it('carries the catalog retirement reason through the Review inventory Action', async () => {
    const { deps } = await createInventory('ready', { retireOnRead: true });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps });
    await expect(executor.execute('review.engines.list', { sessionId: 'requester-session' },
      { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({
      ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE',
      failureCause: { phase: 'acp_catalog.snapshot.scope_retired', nativeErrorReason: 'scope-retired' },
    });
  });

  it('two overlapping Review preflights over unchanged revision both succeed', async () => {
    const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return {promise, resolve}; };
    const secondRead = deferred(); const releaseRow = deferred(); const firstProbe = deferred(); const releaseProbe = deferred();
    let reads = 0;
    const { credentials, operationContext, requests } = await createInventory('ready', {
      beforeRowRead: async () => { reads++; if (reads === 2) { secondRead.resolve(); await releaseRow.promise; } },
    });
    let probes = 0;
    const executor = createActionExecutor(createCliActionDeps({
      token: credentials.token, savedSecretOperationContext: operationContext,
      sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async (method) => {
        if (method === 'daemon.extensions.contributionRegistryProjection.describe') return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } };
        if (method !== 'capabilities.detect') throw new Error('Unexpected Machine RPC');
        if (++probes === 1) { firstProbe.resolve(); await releaseProbe.promise; }
        return { results: {} };
      } },
    }));
    const list = () => executor.execute('review.engines.list', { sessionId: null, machineId: 'machine' }, {surface: 'cli', authority: 'account_automation'});
    const a = list(); await firstProbe.promise;
    const b = list(); await secondRead.promise;
    const during = operationContext.readSnapshot()?.acpCatalog;
    releaseProbe.resolve(); const resultA = await a;
    releaseRow.resolve(); const resultB = await b;
    expect(during?.status).toBe('ready');
    expect(operationContext.readSnapshot()?.acpCatalog).toBe(during);
    expect(requests.filter(request => request === `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`)).toHaveLength(2);
    expect(resultA.ok).toBe(true); expect(resultB.ok).toBe(true);
  });


  it('unchanged control succeeds and real revision change refuses', async () => {
    const { credentials, operationContext, setRow } = await createInventory();
    let change = false;
    const executor = createActionExecutor(createCliActionDeps({
      token: credentials.token, savedSecretOperationContext: operationContext, sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async method => {
        if (method === 'daemon.extensions.contributionRegistryProjection.describe') return { protocolVersion: 1, projection: {v: 2, generation: 1, familiesById: {}, agentsById: {}} };
        if (method !== 'capabilities.detect') throw new Error('Unexpected Machine RPC');
        if (change) { setRow({ v: 1, definitions: [] }); await refreshActiveAcpCatalog({ credentials, operationContext }); }
        return {results: {}};
      } },
    }));
    const list = () => executor.execute('review.engines.list', {sessionId: null, machineId: 'machine'}, {surface: 'cli', authority: 'account_automation'});
    expect((await list()).ok).toBe(true);
    change = true;
    expect(await list()).toMatchObject({ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', failureCause: {phase: 'acp_catalog.snapshot.source_stale'}});
    expect(operationContext.readSnapshot()?.acpCatalog).toMatchObject({status: 'ready', record: {definitions: []}});
  });
  it('does not report an equivalent concurrent invocation catalog publication as stale', async () => {
    const { deps, operationContext } = await createInventory();
    const first = await deps.readAccountAcpCatalog({});
    expect(first).toMatchObject({ status: 'ready', revision: 4 });
    const results = await Promise.all([deps.readAccountAcpCatalog({}), deps.readAccountAcpCatalog({})]);
    expect(results).toEqual([first, first]);
    for (const result of results) expect(result).toBe(operationContext.readSnapshot()?.acpCatalog);
  });

  it('reuses the admitted ACP row for detached Review readiness and refuses a changed row', async () => {
    const initialRecord = { v: 1, definitions: [{ ...record.definitions[0],
      launch: { kind: 'command', command: process.execPath, args: [] },
    }, { ...record.definitions[0], id: 'unrelated-review', name: 'unrelated-review',
      launch: { kind: 'command', command: process.execPath, args: [] },
    }] } satisfies AcpCatalogRecordV1;
    const { deps, credentials, operationContext, requests, setRow } = await createInventory('ready', { initialRecord });
    const service = createCapabilitiesService({ capabilities: [createAcpAgentInventoryCapability({ accountId: 'custodian' })],
      checklists: { 'machine-details': [], 'new-session': [] }, buildContext: async () => ({ cliSnapshot: null }) });
    expect(await deps.readAccountAcpCatalog({})).toMatchObject({ status: 'ready', revision: 4 });
    requests.length = 0;
    const capabilityRequests: CapabilitiesDetectRequest[] = [];
    let changeDuringProbe = false;
    const executor = createActionExecutor(createCliActionDeps({
      token: credentials.token, savedSecretOperationContext: operationContext,
      sessionId: '', mode: 'plain', ctx: null, runtimeActionMachineId: 'requester-machine',
      // Keep Account reads on the captured holder and supply the Machine RPC boundary directly.
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async (method, request) => {
        if (method === 'daemon.extensions.contributionRegistryProjection.describe') {
          return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } };
        }
        if (method === 'capabilities.invoke') return { ok: false, error: { code: 'unsupported', message: 'No native model catalog' } };
        if (method !== 'capabilities.detect') throw new Error('Unexpected Machine RPC');
        capabilityRequests.push(request as CapabilitiesDetectRequest);
        if (changeDuringProbe) {
          setRow({ ...initialRecord, definitions: [] });
          const changed = await refreshActiveAcpCatalog({ credentials, operationContext });
          expect(changed).toMatchObject({ status: 'ready', revision: 5 });
        }
        return service.detect(request as CapabilitiesDetectRequest);
      } },
    }));
    const list = () => executor.execute('review.engines.list', { sessionId: null, machineId: 'machine', engineIds: [targetKey] },
      { surface: 'cli', authority: 'account_automation' });
    const result = await list();
    expect(result.ok, result.ok ? undefined : JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({ ok: true, result: { items: [{ engineId: targetKey, available: true }] } });
    expect(capabilityRequests).toMatchObject([{ requests: [{ id: 'tool.acpAgentInventory', params: {
      definitions: [expect.objectContaining({ definitionId: record.definitions[0]!.id })],
    } }] }]);
    expect(requests.filter(request => request === `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`)).toHaveLength(1);

    changeDuringProbe = true;
    expect(await list()).toMatchObject({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE',
      failureCause: { phase: 'acp_catalog.snapshot.source_stale', nativeErrorReason: 'source-stale' },
    });
  });

  it('shares ready ACP authority between builders and retains only built-ins without it', async () => {
    const catalogSnapshot = { status: 'ready', record, revision: 4 } as const;
    expect(await buildAgentBackendInventoryItems({ acpCatalogSnapshot: catalogSnapshot })).toContainEqual(
      expect.objectContaining({ backendId: 'row-review' }));
    expect(await buildReviewEngineInventoryItems({ acpCatalogSnapshot: catalogSnapshot })).toContainEqual(
      expect.objectContaining({ engineId: targetKey }));
    const builtInAgents = await buildAgentBackendInventoryItems({});
    expect(builtInAgents).toContainEqual(expect.objectContaining({ agentId: 'claude' }));
    expect(builtInAgents).not.toContainEqual(expect.objectContaining({ backendId: 'row-review' }));
    const builtInReviews = await buildReviewEngineInventoryItems({});
    expect(builtInReviews).toContainEqual(expect.objectContaining({ engineId: 'claude' }));
    expect(builtInReviews).not.toContainEqual(expect.objectContaining({ engineId: targetKey }));
  });

  it('uses current captured preferences on later row-backed inventory requests', async () => {
    const { deps, operationContext } = await createInventory();
    expect(await deps.agentsBackendsList!({ includeDisabled: true }, undefined, undefined)).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ backendId: 'row-review', enabled: true }),
    ]) });
    const account = operationContext.readSnapshot();
    if (!account) throw new Error('Requester Account retired');
    const rawSettings = { backendEnabledByTargetKey: { [targetKey]: false } };
    expect(await operationContext.replaceAccountSettings({ ...account, settingsVersion: 8,
      rawSettings, settings: accountSettingsParse(rawSettings) })).toBe(true);
    expect(await deps.agentsBackendsList!({ includeDisabled: true }, undefined, undefined)).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ backendId: 'row-review', enabled: false }),
    ]) });
    expect(await deps.agentsBackendsList!({}, undefined, undefined)).toMatchObject({ items: expect.not.arrayContaining([
      expect.objectContaining({ backendId: 'row-review' }),
    ]) });
  });

  it('reads the full private configured definition through the Action and redacts default observations', async () => {
    const { credentials, operationContext, requests, incumbent } = await createInventory('ready', { initialRecord: privateDefinitionRecord });
    const observations: unknown[] = [];
    const executor = createActionExecutor({ ...createCliActionDeps({ token: credentials.token, credentials,
      savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }),
      // The registered plugin hook transport is the boundary; preparation, HTTP read and redaction stay real.
      interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),
      observeActionExecution: observation => { observations.push(observation.result); } });
    for (const surface of ['cli', 'agent', 'mcp'] as const) {
      expect(await executor.execute('agents.acp.backends.get', { backendId: 'row-review' }, {
        surface, authority: 'account_automation',
      })).toEqual({ ok: true, result: { backend: privateDefinitionRecord.definitions[0], revision: 4 } });
    }
    expect(observations).toEqual(Array.from({ length: 3 }, () => ({ ok: true, result: { backendId: 'row-review', revision: 4 } })));
    expect(requests).toContain(`GET ${ACP_CATALOG_ROWS_ROUTE_V1}`);
    expect(requests.some(request => request.startsWith('POST'))).toBe(false);
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
  });

  it.each([false, true])('keeps a durable row-CAS receipt truthful when custody retires after acknowledgement: %s', async retireOnWrite => {
    const { credentials, operationContext, requests, writes, incumbent } = await createInventory('ready', { retireOnWrite });
    const deps = createCliActionDeps({ token: credentials.token, credentials, savedSecretOperationContext: operationContext,
      sessionId: 'requester-session', mode: 'plain', ctx: null });
    const result = await runWithServerHttpBaseUrl(operationContext.serverHttpBaseUrl, () => deps.updateAccountAcpCatalogSettings!({ mutate: current => ({
      ...current as { v: 2; backends: AcpCatalogRecordV1['definitions'] },
      backends: [{ ...record.definitions[0], title: 'Edited Review' }],
    }) }));
    expect(requests).toContain(`POST ${ACP_CATALOG_ROWS_ROUTE_V1}`);
    expect(result).toEqual({ ok: true, revision: 5 });
    expect(writes).toEqual([{ expectedRevision: 4, content: { t: 'plain', v: {
      v: 1, definitions: [{ ...record.definitions[0], title: 'Edited Review' }],
    } }, referencedSavedSecretIds: [], savedSecretRevisions: [] }]);
    expect(requests).not.toContain('POST /v2/account/settings');
    if (retireOnWrite) expect(operationContext.readSnapshot()).toBeNull();
    else expect(operationContext.readSnapshot()?.acpCatalog).toMatchObject({ status: 'ready', revision: 5 });
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
  });

  it.each([false, true])('settles both public mutation Actions on the saved row and leaves settings history alone (custody retires after the write: %s)', async retireOnWrite => {
    const savedAt = Date.now();
    vi.setSystemTime(savedAt);
    for (const actionId of ['agents.acp.backends.upsert', 'agents.acp.backends.delete'] as const) {
      const { credentials, operationContext, requests, writes, incumbent, readRow } = await createInventory('ready', { retireOnWrite });
      const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
        savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }));
      const backend = { ...record.definitions[0], title: 'Acknowledged Action edit' };
      const result = await executor.execute(actionId, actionId === 'agents.acp.backends.upsert' ? { backend } : { backendId: backend.id }, {
        surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId },
      });
      const savedBackend = { ...backend, updatedAt: savedAt };
      expect(writes).toHaveLength(1);
      expect(readRow()).toEqual({ revision: 5, record: { v: 1, definitions: actionId === 'agents.acp.backends.upsert' ? [savedBackend] : [] } });
      expect(result).toMatchObject({ ok: true, result: actionId === 'agents.acp.backends.upsert'
        ? { backend: savedBackend, revision: 5 } : { backendId: backend.id, deleted: true } });
      expect(result).not.toHaveProperty('result.cleanup');
      expect(requests.filter(request => request.includes('/account/settings'))).toEqual([]);
      expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
    }
  });

  it('edits, reads and deletes through confirmed public Actions and the same row CAS', async () => {
    const { credentials, operationContext, writes, requests } = await createInventory();
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }));
    const backend = { ...record.definitions[0], title: 'Action edit' };
    const savedAt = Date.now();
    vi.setSystemTime(savedAt);
    const savedBackend = { ...backend, updatedAt: savedAt };
    expect(await executor.execute('agents.acp.backends.upsert', { backend }, { surface: 'cli', authority: 'present_user',
      presentUserConfirmation: { actionId: 'agents.acp.backends.upsert' } })).toMatchObject({ ok: true, result: { backend: savedBackend, revision: 5 } });
    expect(await executor.execute('agents.acp.backends.get', { backendId: backend.id }, { surface: 'cli', authority: 'present_user' }))
      .toEqual({ ok: true, result: { backend: savedBackend, revision: 5 } });
    expect(await executor.execute('agents.acp.backends.delete', { backendId: backend.id }, { surface: 'cli', authority: 'present_user',
      presentUserConfirmation: { actionId: 'agents.acp.backends.delete' } })).toMatchObject({ ok: true, result: { backendId: backend.id, deleted: true } });
    expect(await executor.execute('agents.acp.backends.get', { backendId: backend.id }, { surface: 'cli', authority: 'present_user' }))
      .toMatchObject({ ok: false, errorCode: 'acp_backend_not_found' });
    expect(writes).toMatchObject([{ expectedRevision: 4 }, { expectedRevision: 5, content: { t: 'plain', v: { v: 1, definitions: [] } } }]);
    expect(requests).not.toContain('POST /v2/account/settings');
  });

  it('starts a newly saved configured definition from the current row when the runner retained a ready older catalog', async () => {
    const { deps, credentials, operationContext, incumbent } = await createInventory();
    await deps.readAccountAcpCatalog({});
    const snapshot = operationContext.readSnapshot();
    if (!snapshot) throw new Error('Requester snapshot retired');
    const runnerOperation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
      serverHttpBaseUrl: operationContext.serverHttpBaseUrl, isCurrent: async () => true });
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }));
    const backend = { ...record.definitions[0], id: 'new-configured-definition', name: 'new-configured-definition',
      title: 'New configured definition' };
    const save = (definition: typeof backend) => executor.execute('agents.acp.backends.upsert', { backend: definition }, {
      surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'agents.acp.backends.upsert' },
    });
    expect(await save(backend)).toMatchObject({ ok: true, result: { backend, revision: 5 } });
    expect(runnerOperation.readSnapshot()?.acpCatalog).toMatchObject({ status: 'ready', revision: 4 });
    const firstLaunch = await resolveAccountConfiguredAcpLaunch(backend.id, runnerOperation);
    expect(firstLaunch).toMatchObject({
      configuredBackend: { backendId: backend.id, title: backend.title, launch: backend.launch },
    });
    await resolveAccountConfiguredAcpLaunch(backend.id, runnerOperation);
    expect(await firstLaunch.resolveHostLaunch({ cwd: process.cwd() })).toMatchObject({
      command: backend.launch.command, args: backend.launch.args,
    });
    const updated = { ...backend, title: 'Updated configured definition',
      launch: { ...backend.launch, args: [...backend.launch.args, '--updated'] } };
    const savedAt = Date.now();
    vi.setSystemTime(savedAt);
    expect(await save(updated)).toMatchObject({ ok: true, result: { backend: { ...updated, updatedAt: savedAt }, revision: 6 } });
    const updatedLaunch = await resolveAccountConfiguredAcpLaunch(backend.id, runnerOperation);
    expect(updatedLaunch).toMatchObject({
      configuredBackend: { backendId: backend.id, title: updated.title, launch: updated.launch },
    });
    expect(await firstLaunch.resolveHostLaunch({ cwd: process.cwd() })).toMatchObject({
      command: backend.launch.command, args: backend.launch.args,
    });
    expect(await updatedLaunch.resolveHostLaunch({ cwd: process.cwd() })).toMatchObject({
      command: updated.launch.command, args: updated.launch.args,
    });
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
  });

  it('refuses both public stale draft mutations before any POST and preserves the actual row revision', async () => {
    const { credentials, operationContext, writes, requests } = await createInventory('ready', { initialRevision: 1 });
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }));
    for (const actionId of ['agents.acp.backends.upsert', 'agents.acp.backends.delete'] as const) {
      const input = actionId === 'agents.acp.backends.upsert'
        ? { backend: { ...record.definitions[0], title: 'Stale draft' }, expectedRevision: 0 }
        : { backendId: 'row-review', expectedRevision: 0 };
      expect(await executor.execute(actionId, input, { surface: 'cli', authority: 'present_user',
        presentUserConfirmation: { actionId } })).toMatchObject({ ok: false, errorCode: 'acp_catalog_conflict', details: { revision: 1 } });
    }
    expect(writes).toEqual([]);
    expect(requests.some(request => request.startsWith('POST'))).toBe(false);
    expect(await executor.execute('agents.acp.backends.get', { backendId: 'row-review' }, { surface: 'cli', authority: 'present_user' }))
      .toEqual({ ok: true, result: { backend: record.definitions[0], revision: 1 } });
  });

  it('leaves a 0.2 catalog in Account Settings untouched until the App has turned it into a row', async () => {
    const { credentials, operationContext, writes, requests, incumbent } = await createInventory('ready', { initialRowAbsent: true });
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      savedSecretOperationContext: operationContext, sessionId: 'requester-session', mode: 'plain', ctx: null }));
    const result = await executor.execute('agents.acp.backends.upsert', {
      backend: { ...record.definitions[0], title: 'Authored before the upgrade' },
      expectedRevision: 'absent', sourceSettingsVersion: 7,
    }, { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'agents.acp.backends.upsert' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE',
      details: { reason: 'source-transfer-required' } });
    expect(writes).toEqual([]);
    expect(requests.filter(request => request.startsWith('POST '))).toEqual([]);
    expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
  });
});
