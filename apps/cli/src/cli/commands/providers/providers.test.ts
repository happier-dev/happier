import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  AccountSettingsSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderContributionV1Schema,
  ProviderSettingsV1Schema,
  SavedSecretSchema,
  createProviderErrorV1,
  readOwnRecordValue,
  splitProviderSettingsV1,
  type ProviderSettingsV1,
} from '@happier-dev/protocol';
import { readRetainedProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { DaemonProviderConnectionViewV1Schema, DaemonProviderConnectionMutationRequestV1Schema, DaemonProviderConnectionsDescribeRequestV1Schema, DaemonProviderConnectionsDescribeResponseV1Schema, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDeferred } from '@/testkit/async/deferred';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';

import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { createProviderConnectionService } from '@/providers/connections/service';
import { normalizeLocalServiceScan } from '@/daemon/local/services/inventory/scanner';
import { projectProviderDiscoveryCandidates } from '@/providers/discovery/project';
import { OLLAMA_PROVIDER_CONTRIBUTION } from '../../../../../../packages/plugins/ollama/src/provider/contribution';
import { createInMemoryAccountProviderActions } from '@/providers/connections/service/accountActions.testkit';
import type { ProviderConnectionServiceDeps } from '@/providers/connections/service/types';
import type { ProviderModelLoadResult } from '@/providers/modelManagement/load';
import { createProviderProbeHttpClient, type ProviderProbeTransportResponse } from '@/providers/probe/client';
import { createRuntimeProviderServices, type RuntimeProviderServices } from '@/providers/probe/runtimeServices';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { executeProvidersCommand, ProviderCliError, type ProviderCliDependencies, type ProviderCliResult } from './index';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { handleProvidersCliCommand } from '../providers';
import { handleActionsCommand } from '../actions';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { routeProviderCliActions } from './actionDependencies';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { createProviderConnectionRpcAdapter } from '@/providers/connections/rpcAdapter';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';

const contributionKey = 'acme.gateway/gateway';

function accountActionHost(persistence: Parameters<typeof createInMemoryAccountProviderActions>[0]) {
  const execute = createInMemoryAccountProviderActions(persistence);
  return (request: Parameters<typeof execute>[0]) => execute(request);
}
const existingSavedSecret = SavedSecretSchema.parse({
  id: 'secret-existing',
  name: 'Existing',
  kind: 'apiKey',
  encryptedValue: {
    _isSecretValue: true,
    encryptedValue: { t: 'enc-v1', c: 'sealed-existing' },
  },
  createdAt: 50,
  updatedAt: 50,
});

function contribution(
  name = 'Gateway',
  options: Readonly<{ credentialRequired?: boolean; baseUrl?: string }> = {},
): ResolvedProviderContribution {
  return {
    provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.gateway',
    identity: { pluginId: 'acme.gateway', localId: 'gateway' },
    definition: ProviderContributionV1Schema.parse({
      v: 1, id: 'gateway', name, kind: 'cloud',
      endpointTemplates: [{
        id: 'responses', protocol: 'openai-responses', baseUrl: options.baseUrl ?? 'https://gateway.example/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
      }],
      ...(options.credentialRequired ? {
        credential: {
          kind: 'apiKey', slotId: 'apiKey', required: true,
          transports: [{
            id: 'gateway-bearer', protocols: ['openai-responses'], uses: ['probe', 'runtime'],
            destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
          }],
        },
      } : {}),
      catalog: { source: 'manual', manualModelPolicy: 'allowed' },
    }),
  };
}

function localContribution(
  localUrlCandidates: readonly string[] = [
    'http://127.0.0.1:11434/v1',
    'http://127.0.0.1:1234/v1',
  ],
  options: Readonly<{ credentialRequired?: boolean }> = {},
): ResolvedProviderContribution {
  const value = contribution('Local Gateway', { credentialRequired: options.credentialRequired });
  return {
    ...value,
    definition: ProviderContributionV1Schema.parse({
      ...value.definition,
      kind: 'local',
      endpointTemplates: [{
        id: 'responses', protocol: 'openai-responses', localUrlCandidates,
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
      }],
      catalog: {
        source: 'probe', manualModelPolicy: 'allowed',
        probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }],
      },
      discovery: {
        v: 1,
        listener: { executableBasenames: ['local-gateway'], defaultPorts: [11434, 1234] },
        availabilityProbe: { endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' },
      },
    }),
  };
}

function harness(
  overrides: Partial<ProviderCliDependencies> = {},
  initialSecrets: readonly unknown[] = [],
  discoveryCandidates?: ProviderConnectionServiceDeps['discoveryCandidates'],
  refreshOnEnable?: ProviderConnectionServiceDeps['refreshOnEnable'],
) {
  let raw: Record<string, unknown> = { providerSettingsV1: DEFAULT_PROVIDER_SETTINGS_V1, secrets: [...initialSecrets] };
  const providersByContributionKey = new Map([[contributionKey, contribution()]]);
  const registry: ProviderContributionRegistryView = {
    providersByContributionKey,
  };
  let nextId = 1;
  const persistence: Pick<ProviderConnectionServiceDeps, 'loadSnapshot' | 'updateProviderSettings' | 'now'> = {
    loadSnapshot: async () => withSavedSecretMaterializer({
      accountSettings: AccountSettingsSchema.parse(raw),
      rawAccountSettings: raw,
      providerSettings: settings(raw),
      providerSettingsDiagnostics: [],
      registry,
    }),
    updateProviderSettings: async (mutate, options) => {
      const next = mutate(settings(raw));
      raw = { ...raw, providerSettingsV1: next,
        ...(options?.preparedSavedSecret ? { secrets: [...(raw.secrets as readonly unknown[]), options.preparedSavedSecret.record] } : {}),
      };
      return next;
    },
    now: () => 100,
  };
  const dnsEvidence = new Map([
    ['https://gateway.example/v1', ['1.1.1.1']],
    ['https://changed.example/v1', ['1.1.1.2']],
    ['http://127.0.0.1:11434/', ['127.0.0.1']],
    ['http://127.0.0.1:11434/v1', ['127.0.0.1']],
    ['http://127.0.0.1:1234/v1', ['127.0.0.1']],
    ['http://127.0.0.1:8080/v1', ['127.0.0.1']],
  ]);
  const connectionService = createProviderConnectionService({
    ...persistence,
    ...(discoveryCandidates ? { discoveryCandidates } : {}),
    refreshOnEnable,
    accountProviderActionExecute: createInMemoryAccountProviderActions(persistence),
    machineId: 'machine-a',
    featureGate: { isEnabled: () => true },
    collectDnsEvidence: async () => dnsEvidence,
    collectDnsEvidenceForConnections: async ({ connectionIds, onConnectionResolved }) => {
      for (const id of connectionIds) onConnectionResolved(id, { evidence: dnsEvidence });
      return new Map(connectionIds.map(id => [id, dnsEvidence] as const));
    },
    resolveConnection: ({ providerSettings, connectionId, machineId, registry: inputRegistry, dnsEvidence }) =>
      resolveProviderConnectionForMachine({
        providerSettings, connectionId, machineId, registry: inputRegistry,
        dnsEvidenceByEndpointUrl: dnsEvidence,
      }),
    runtimeSummary: async () => ({
      summary: { health: 'not_checked', modelCount: null, checkedAt: null, endpoints: [] },
      probeObservationIdentity: null,
    }),
  });
  const deps: ProviderCliDependencies = {
    assertProvidersFeatureEnabled: () => {},
    connections: {
      ...connectionService,
      describe: async input => {
        if (input.machineId) return connectionService.describe({ ...input, machineId: input.machineId });
        const result = await createInMemoryAccountProviderActions(persistence)(parseProviderActionRequestV1('providers.connections.describe', input));
        if (!result.ok) throw new Error(result.error);
        return DaemonProviderConnectionsDescribeResponseV1Schema.parse(result.result);
      },
      previewCreateContribution: input => connectionService.previewCreateContribution({ ...input, machineId: input.machineId ?? 'machine-a' }),
    },
    loadSnapshot: async () => ({ accountSettings: raw, machineId: 'machine-a', registry }),
    allocateConnectionId: () => `pc_${nextId++}`,
    probe: vi.fn(async () => ({ status: 'success' as const, models: [], requestFingerprint: 'probe-request:v1:test' as never })),
    models: vi.fn(async () => [{ id: 'model-a', source: 'manual' as const, stale: false, loadState: 'unknown' as const }]),
    loadModel: vi.fn(async () => ({ status: 'loaded' as const, source: 'requested' as const })),
    mutateModelSettings: vi.fn(async (input) => ({ status: 'success' as const, action: input.action })),
    readJsonFile: vi.fn(async () => { throw new Error('not configured'); }),
    prompt: vi.fn(async () => ''),
    promptSecret: vi.fn(async () => ''),
    createSavedSecret: vi.fn(async () => { throw new Error('not configured'); }),
    ...overrides,
  };
  return { deps, getRaw: () => raw, registry, providersByContributionKey, persistence, connectionService };
}

function settings(raw: Record<string, unknown>): ProviderSettingsV1 {
  const read = readRetainedProviderConnectionsCatalogV1(raw);
  if (read.status !== 'ready') throw new Error('Expected a complete retained Provider fixture');
  return { ...read.catalog, defaultsByAgentTargetKey: read.defaults };
}

describe('happier providers command domain', () => {
  it('reads the target daemon through canonical Actions instead of the standalone process services', async () => {
    const local = harness();
    const remote = harness();
    await executeProvidersCommand(['add', contributionKey, '--name', 'Daemon connection'], remote.deps);
    const rpc = createProviderConnectionRpcAdapter(remote.connectionService);
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        account: accountActionHost(remote.persistence),
        // Machine RPC is the boundary; the remote connection owner stays real.
        rpc: async ({ method, request }) => {
          if (method !== 'daemon.providers.connections.describe') throw new Error('Unexpected machine operation');
          return rpc.describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input));
        },
      }),
    });
    const deps = routeProviderCliActions(local.deps,
      (id, input) => executor.execute(id, input, { surface: 'cli' }));

    await expect(executeProvidersCommand(['show', 'pc_1', '--machine', 'machine-a'], deps)).resolves.toMatchObject({
      data: { connectionId: 'pc_1', name: 'Daemon connection' },
    });
    expect(settings(local.getRaw()).connections).toEqual([]);
  });

  it('keeps saved endpoint settings when enabling a detected connection and preserves its revision on repeat', async () => {
    const machineId = 'machine-a';
    const inventory = normalizeLocalServiceScan({
      machineId, now: 100, previous: null, workspaces: [],
      listeners: [{ pid: 42, address: '127.0.0.1', port: 11434, protocol: 'tcp' }],
      processes: new Map([[42, { pid: 42, command: '/usr/local/bin/ollama serve' }]]),
    });
    const h = harness({}, [], async ({ registry, connections }) =>
      projectProviderDiscoveryCandidates({ snapshot: inventory, registry, connections }));
    const pluginId = 'happier.provider.ollama';
    const ollamaKey = `${pluginId}/ollama`;
    h.providersByContributionKey.set(ollamaKey, {
      provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
      identity: { pluginId, localId: 'ollama' },
      definition: ProviderContributionV1Schema.parse(OLLAMA_PROVIDER_CONTRIBUTION),
    });
    const connectionId = ProviderConnectionIdSchema.parse('pc_ollama');
    const nativeAddress = { endpointTemplateId: 'ollama-native', baseUrl: 'http://127.0.0.1:11434/' };
    const customAddress = { endpointTemplateId: 'ollama-openai-chat', baseUrl: 'http://127.0.0.1:8080/v1' };
    const savedHeaders = { endpointTemplateId: 'ollama-openai-responses', publicHeaders: { 'x-client': 'local' } };
    await h.persistence.updateProviderSettings(value => ProviderSettingsV1Schema.parse({
      ...value,
      connections: [{
        v: 1, id: connectionId, role: 'default', displayName: 'Ollama', displayNameMode: 'automatic',
        source: { kind: 'contribution', contributionKey: ollamaKey }, deployment: { kind: 'external' },
        endpointOverrides: [nativeAddress],
        endpointOverridesByMachineId: { [machineId]: [customAddress, savedHeaders] },
        revision: 3, createdAt: 50, updatedAt: 75,
      }],
    }));

    const actionId = 'providers.connections.enable_detected';
    const approvalPreviews: unknown[] = [];
    const signal = new AbortController().signal;
    const context = { surface: 'cli', signal, serverId: 'home', runtimeAccountId: 'account' } as const;
    const rpc = createProviderConnectionRpcAdapter(h.connectionService);
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => normalizeActionsSettingsV1({}),
      hostActionApprovalLifetime: { actionId, signal },
      isApprovalExecutionOriginCurrent: async ({ origin }) =>
        origin.serverId === 'home' && origin.accountId === 'account',
      approvalsCreate: async ({ request }) => {
        approvalPreviews.push(request.preview);
        return { artifactId: `approval-${approvalPreviews.length}` };
      },
      approvalsWaitForDecision: async ({ request }) => ({ decision: 'approve', request }),
      approvalsUpdate: async () => ({ ok: true }),
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        account: accountActionHost(h.persistence),
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        // Machine RPC is the boundary. Describe, discovery and the mutation stay real.
        rpc: async ({ method, request }) => method === 'daemon.providers.connections.describe'
          ? rpc.describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input))
          : rpc.mutateConnection(DaemonProviderConnectionMutationRequestV1Schema.parse(request.input)),
      }),
    });
    const described = await executor.execute('providers.connections.describe', { machineId }, context);
    expect(described).toMatchObject({ ok: true });
    if (!described.ok) throw new Error(described.error);
    const description = DaemonProviderConnectionsDescribeResponseV1Schema.parse(described.result);
    if (description.status !== 'success') throw new Error(description.error.code);
    const [candidate] = description.discoveryCandidates;
    if (!candidate) throw new Error('Expected a detected provider');
    expect(candidate.connection).toEqual({ status: 'matched', connectionId });

    const enable = async (actionRequestId: string) => {
      const result = await executor.execute(actionId, {
        action: 'enableDetected', machineId, candidateId: candidate.candidateId, displayName: null, savedSecretId: null,
      }, { ...context, actionRequestId });
      expect(result, JSON.stringify(result)).toMatchObject({
        ok: true, result: { status: 'success', connection: { connectionId, authorized: true } },
      });
    };
    await enable('enable-first');
    const afterFirstSettings = settings(h.getRaw());
    expect(afterFirstSettings.machineGrants).toMatchObject([{ connectionId, machineId }]);
    const [afterFirst] = afterFirstSettings.connections;
    expect.soft(afterFirst).toMatchObject({
      revision: 4, endpointOverrides: [nativeAddress],
      endpointOverridesByMachineId: { [machineId]: [
        customAddress, { ...savedHeaders, baseUrl: 'http://127.0.0.1:11434/v1' },
      ] },
    });

    await enable('enable-repeat');
    expect(settings(h.getRaw()).connections).toEqual([afterFirst]);
    expect(approvalPreviews).toMatchObject([
      { detectedProvider: { provider: 'Ollama', address: 'http://127.0.0.1:11434' } },
      { detectedProvider: { provider: 'Ollama', address: 'http://127.0.0.1:11434' } },
    ]);
  });

  it('lists, removes and adds Account connections without requiring the local daemon', async () => {
    const local = harness({ allocateConnectionId: () => 'pc_new' });
    const account = harness();
    await executeProvidersCommand(['add', contributionKey, '--name', 'Account connection'], account.deps);
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
      'providers.connections.delete': ['cli'],
      'providers.connections.create_contribution': ['cli'],
    } });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        account: accountActionHost(account.persistence),
        // Offline machine transport must not prevent Account-only authoring.
        rpc: async () => { throw new Error('Local daemon is offline'); },
      }),
    });
    const deps = routeProviderCliActions(local.deps,
      (id, input) => executor.execute(id, input, { surface: 'cli', actionsSettings }));

    await expect(executeProvidersCommand(['list'], deps)).resolves.toMatchObject({
      data: { connections: [{ connectionId: 'pc_1', name: 'Account connection' }] },
    });
    await expect(executeProvidersCommand(['remove', 'pc_1'], deps)).resolves.toMatchObject({ ok: true });
    expect(settings(account.getRaw()).connections).toEqual([]);
    await expect(executeProvidersCommand(['add', contributionKey], deps)).resolves.toMatchObject({
      ok: true, data: { connectionId: 'pc_new', created: true },
    });
    expect(settings(account.getRaw()).connections).toHaveLength(1);
    expect(settings(local.getRaw()).connections).toEqual([]);
  });

  it.each(['local-create', 'machine-secret', 'account-create'] as const)('keeps prepared %s secret promotion behind canonical approval', async workflow => {
    const prepared = { id: 'secret-prepared', record: SavedSecretSchema.parse({ id: 'secret-prepared',
      name: 'Prepared API key', kind: 'apiKey', encryptedValue: { _isSecretValue: true, value: 'private-prepared-key' },
      createdAt: 100, updatedAt: 100 }) };
    const h = harness({ promptSecret: async () => 'private-prepared-key', createSavedSecret: async () => prepared }, [existingSavedSecret]);
    h.providersByContributionKey.set(contributionKey, workflow === 'local-create'
      ? localContribution(undefined, { credentialRequired: true }) : contribution('Gateway', { credentialRequired: true }));
    let args: readonly string[];
    let selectedEndpoint: string | undefined;
    if (workflow === 'local-create') {
      const preview = await h.deps.connections.previewCreateContribution({ machineId: 'machine-a',
        connectionId: 'pc_1', contributionKey, displayName: null, selectedCandidateId: null });
      if (preview.status === 'error' || preview.authoringPreview.status !== 'selection_required') throw new Error('Expected local candidates');
      args = ['add', contributionKey, '--candidate-id', preview.authoringPreview.candidates[0]!.candidateId!];
      selectedEndpoint = preview.authoringPreview.candidates[0]!.endpoints[0]!.normalizedUrl;
    } else if (workflow === 'machine-secret') {
      await executeProvidersCommand(['add', contributionKey, '--saved-secret-id', 'secret-existing'], h.deps);
      args = ['replace-secret', 'pc_1', '--scope', 'machine'];
    } else {
      args = ['add', contributionKey];
    }
    const before = structuredClone(h.getRaw());
    let decision: 'missing' | 'reject' | 'canceled' | 'retired' | 'approve' = 'missing';
    const observedInputs: unknown[] = [];
    const observedPreparedInputs: unknown[] = [];
    const approvalRecords: unknown[] = [];
    const deps = routeProviderCliActions(h.deps, async (actionId, input, options) => {
      const parsed = parseProviderActionRequestV1(actionId, input);
      const operand = workflow === 'account-create' && parsed.actionId === 'providers.connections.create_contribution'
        ? (({ machineId: _machineId, ...accountOperand }) => accountOperand)(parsed.input) : input;
      const rpc = createProviderConnectionRpcAdapter(h.connectionService);
      const signal = new AbortController().signal;
      const approvals = {
        approvalsCreate: async ({ request }) => { approvalRecords.push(request); return { artifactId: 'approval-1' }; },
        approvalsWaitForDecision: async ({ request }) => ({ decision: decision === 'retired' ? 'approve' as const
          : decision as 'reject' | 'canceled' | 'approve', request }),
        approvalsUpdate: async ({ request }) => { approvalRecords.push(request); return { ok: true as const }; },
      } satisfies Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsWaitForDecision' | 'approvalsUpdate'>;
      const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        readActionsSettings: () => normalizeActionsSettingsV1({}),
        hostActionApprovalLifetime: { actionId, signal },
        // Captured credentials are a genuine host boundary; the Action owner validates their stored origin.
        isApprovalExecutionOriginCurrent: async ({ origin, reportStale }) => {
          if (origin.serverId !== 'home' || origin.accountId !== 'account' || origin.requestId !== 'request-1') {
            return false;
          }
          if (decision === 'retired') {
            reportStale?.('origin_not_current');
            return false;
          }
          return true;
        },
        ...(decision === 'missing' ? {} : approvals),
        providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {},
          async rpc({ request, machineId, method }) {
            expect(machineId).toBe('machine-a');
            if (method === 'daemon.providers.connections.describe') {
              return rpc.describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input));
            }
            if (!('action' in request.input) || (request.input.action !== 'createContribution' && request.input.action !== 'bindSecret')) {
              throw new Error('Unexpected machine effect');
            }
            return rpc.mutateConnection(DaemonProviderConnectionMutationRequestV1Schema.parse(request.input), options?.preparedSavedSecret);
          },
          setDefault: async () => ({ status: 'applied' }),
          account: (request) => createInMemoryAccountProviderActions(h.persistence)(request, options?.preparedSavedSecret),
        }),
      });
      observedInputs.push(operand);
      if (options?.preparedSavedSecret) observedPreparedInputs.push(operand);
      return executor.execute(actionId, operand, { surface: 'cli', signal,
        serverId: 'home', runtimeAccountId: 'account', actionRequestId: 'request-1' });
    });
    await expect(executeProvidersCommand(args, deps)).rejects.toMatchObject({ code: 'approvals_not_supported' });
    expect(h.getRaw()).toEqual(before);
    decision = 'reject';
    await expect(executeProvidersCommand(args, deps)).rejects.toMatchObject({ code: 'approval_rejected' });
    expect(h.getRaw()).toEqual(before);
    decision = 'canceled';
    await expect(executeProvidersCommand(args, deps)).rejects.toMatchObject({ code: 'approval_canceled' });
    expect(h.getRaw()).toEqual(before);
    decision = 'retired';
    await expect(executeProvidersCommand(args, deps)).rejects.toMatchObject({ code: 'approval_stale' });
    expect(h.getRaw()).toEqual(before);
    decision = 'approve';
    const approved = await executeProvidersCommand(args, deps);
    expect(approved).toMatchObject({ ok: true });
    if (!approved.ok || typeof approved.data !== 'object' || approved.data === null
      || !('connectionId' in approved.data) || typeof approved.data.connectionId !== 'string') {
      throw new Error('Expected the approved command to return its connection');
    }
    expect((h.getRaw().secrets as readonly unknown[])).toContainEqual(prepared.record);
    const connectionId = ProviderConnectionIdSchema.parse(approved.data.connectionId);
    const bindings = settings(h.getRaw()).secretBindingsByConnectionId[connectionId];
    expect(workflow === 'machine-secret' ? bindings?.byMachineId?.['machine-a'] : bindings?.account)
      .toEqual({ apiKey: prepared.id });
    if (workflow === 'local-create') {
      expect(settings(h.getRaw()).connections.find(connection => connection.id === connectionId)
        ?.endpointOverridesByMachineId?.['machine-a'])
        .toMatchObject([{ baseUrl: selectedEndpoint }]);
    }
    if (workflow === 'account-create') expect(JSON.stringify(observedPreparedInputs)).not.toContain('machineId');
    expect(JSON.stringify(observedInputs)).not.toContain('private-prepared-key');
    expect(JSON.stringify(approvalRecords)).not.toContain('private-prepared-key');
    expect(approvalRecords).not.toEqual([]);
    for (const record of approvalRecords) {
      expect(record).toMatchObject({ requestedSurface: 'cli', approval: { flow: 'blocking' } });
    }
  });
  it('does not delete a connection while canonical CLI Action approval is required', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const before = structuredClone(h.getRaw());
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => normalizeActionsSettingsV1({}),
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        rpc: async ({ request }) => createProviderConnectionRpcAdapter(h.connectionService)
          .describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input)),
        account: accountActionHost({
          loadSnapshot: async () => withSavedSecretMaterializer({ accountSettings: AccountSettingsSchema.parse(h.getRaw()),
            rawAccountSettings: h.getRaw(), providerSettings: settings(h.getRaw()), registry: h.registry }),
          updateProviderSettings: async () => { throw new Error('Approval must precede persistence'); },
          now: () => 100,
        }),
      }),
    });
    const deps = routeProviderCliActions(h.deps,
      (actionId, input) => executor.execute(actionId, input, { surface: 'cli' }));

    await expect(executeProvidersCommand(['remove', 'pc_1'], deps)).rejects.toMatchObject({
      code: 'approvals_not_supported',
    });
    expect(h.getRaw()).toEqual(before);
  });
  it('keeps ordinary reference-only friendly writes deferred without terminal effects', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const before = structuredClone(h.getRaw());
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => normalizeActionsSettingsV1({}),
      approvalsCreate: async () => ({ artifactId: 'approval-reference' }),
      approvalsWaitForDecision: async () => { throw new Error('Reference-only CLI must not retain a blocking invocation'); },
      approvalsUpdate: async () => ({ ok: true }),
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        rpc: async ({ request }) => createProviderConnectionRpcAdapter(h.connectionService)
          .describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input)),
        account: accountActionHost(h.persistence),
      }),
    });
    const deps = routeProviderCliActions(h.deps, (actionId, input) => executor.execute(actionId, input,
      { surface: 'cli', serverId: 'home', runtimeAccountId: 'account', actionRequestId: 'reference-request' }));
    await expect(executeProvidersCommand(['remove', 'pc_1'], deps)).rejects.toMatchObject({
      code: 'approval_required', details: { kind: 'approval_request_created', artifactId: 'approval-reference',
        actionId: 'providers.connections.delete' },
    });
    expect(h.getRaw()).toEqual(before);
  });
  it('accepts and persists the exact canonical Provider contribution key', async () => {
    const h = harness();
    await expect(executeProvidersCommand(['add', contributionKey], h.deps)).resolves.toMatchObject({
      ok: true,
      data: { contributionKey },
    });
    expect(settings(h.getRaw()).connections[0]?.source).toEqual({
      kind: 'contribution',
      contributionKey,
    });
  });

  it('keeps friendly Provider contribution lookup ambiguous after key normalization', async () => {
    const h = harness();
    h.providersByContributionKey.set('acme.second/gateway', contribution());

    await expect(executeProvidersCommand(['add', 'gateway'], h.deps)).rejects.toMatchObject({
      code: 'provider_contribution_ambiguous',
      details: {
        candidates: [
          { contributionKey: 'acme.gateway/gateway' },
          { contributionKey: 'acme.second/gateway' },
        ],
      },
    });
  });

  it('fails every provider command closed at the root feature gate before settings, secrets, or services', async () => {
    const h = harness();
    const assertProvidersFeatureEnabled = vi.fn(() => {
      throw new ProviderCliError('provider_feature_disabled', 'Providers are disabled by server policy');
    });
    const loadSnapshot = vi.fn(h.deps.loadSnapshot);
    const deps = { ...h.deps, assertProvidersFeatureEnabled, loadSnapshot } as ProviderCliDependencies;
    const commands = [
      ['list'],
      ['show', 'pc_1'],
      ['add', contributionKey],
      ['add', '--custom'],
      ['edit', 'pc_1', '--name', 'Work'],
      ['enable', 'pc_1'],
      ['disable', 'pc_1'],
      ['bind-secret', 'pc_1', '--scope', 'account', '--saved-secret-id', 'secret-a'],
      ['unbind-secret', 'pc_1', '--scope', 'account'],
      ['replace-secret', 'pc_1', '--scope', 'account'],
      ['add-model', 'pc_1', '--models', 'model-a'],
      ['remove-model', 'pc_1', '--model', 'model-a'],
      ['probe', 'pc_1'],
      ['test', 'pc_1'],
      ['models', 'pc_1'],
      ['load-model', 'pc_1', '--model', 'm'],
      ['remove', 'pc_1'],
    ] as const;
    for (const args of commands) {
      await expect(executeProvidersCommand(args, deps)).rejects.toMatchObject({ code: 'provider_feature_disabled' });
    }
    expect(assertProvidersFeatureEnabled).toHaveBeenCalledTimes(commands.length);
    expect(loadSnapshot).not.toHaveBeenCalled();
    expect(h.deps.probe).not.toHaveBeenCalled();
    expect(h.deps.models).not.toHaveBeenCalled();
    expect(h.deps.loadModel).not.toHaveBeenCalled();
    expect(h.deps.prompt).not.toHaveBeenCalled();
    expect(h.deps.promptSecret).not.toHaveBeenCalled();
    expect(h.deps.createSavedSecret).not.toHaveBeenCalled();
    expect(h.getRaw()).toEqual({ providerSettingsV1: DEFAULT_PROVIDER_SETTINGS_V1, secrets: [] });
  });

  it('lists configured connections separately from available contributions and never emits secrets', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const result = await executeProvidersCommand(['list', '--available', '--json'], h.deps);
    expect(result).toMatchObject({ ok: true, kind: 'providers_list', data: {
      connections: [{ connectionId: 'pc_1', contributionKey }],
      available: [],
    } });
    expect(JSON.stringify(result)).not.toContain('secretBindingsByConnectionId');
    expect(JSON.stringify(result)).not.toContain('encryptedValue');
  });

  it('reuses a contribution default unless --name explicitly requests another connection', async () => {
    const h = harness();
    expect(await executeProvidersCommand(['add', contributionKey], h.deps)).toMatchObject({
      ok: true, data: { connectionId: 'pc_1', created: true },
    });
    expect(await executeProvidersCommand(['add', contributionKey], h.deps)).toMatchObject({
      ok: true, data: { connectionId: 'pc_1', created: false },
    });
    expect(await executeProvidersCommand(['add', contributionKey, '--name', 'Work'], h.deps)).toMatchObject({
      ok: true, data: { connectionId: 'pc_3', created: true },
    });
    expect(settings(h.getRaw()).connections.map((entry) => entry.displayName)).toEqual(['Gateway', 'Work']);
  });

  it('rejects add when the reviewed contribution destination changes before create', async () => {
    const h = harness();
    const previewCreateContribution = vi.fn(async (
      input: Parameters<typeof h.deps.connections.previewCreateContribution>[0],
    ) => {
      const preview = await h.deps.connections.previewCreateContribution(input);
      h.providersByContributionKey.set(contributionKey, contribution('Gateway', {
        baseUrl: 'https://changed.example/v1',
      }));
      return preview;
    });
    const deps: ProviderCliDependencies = {
      ...h.deps,
      connections: { ...h.deps.connections, previewCreateContribution },
    };

    await expect(executeProvidersCommand(['add', contributionKey], deps)).rejects.toMatchObject({
      code: 'provider_authorization_changed',
    });
    expect(settings(h.getRaw()).connections).toEqual([]);
  });

  it('returns exact local choices before secret entry and creates only the explicitly reviewed candidate', async () => {
    const preparedSavedSecret = {
      id: 'secret-local',
      record: {
        id: 'secret-local', name: 'Local Gateway API key', kind: 'apiKey' as const,
        encryptedValue: { _isSecretValue: true as const, encryptedValue: { t: 'enc-v1' as const, c: 'sealed-local' } },
        createdAt: 100, updatedAt: 100,
      },
    };
    const promptSecret = vi.fn(async () => 'sk-local');
    const createSavedSecret = vi.fn(async () => preparedSavedSecret);
    const h = harness({ promptSecret, createSavedSecret });
    h.providersByContributionKey.set(contributionKey, localContribution(undefined, { credentialRequired: true }));

    let selectionError: ProviderCliError | null = null;
    try {
      await executeProvidersCommand(['add', contributionKey], h.deps);
    } catch (error) {
      if (!(error instanceof ProviderCliError)) throw error;
      selectionError = error;
    }
    expect(selectionError).toMatchObject({
      code: 'provider_authorization_changed',
      details: {
        candidates: expect.arrayContaining([
          expect.objectContaining({
            candidateId: expect.stringMatching(/^discovery-candidate:v1:/u),
            endpoints: [expect.objectContaining({ normalizedUrl: 'http://127.0.0.1:1234/v1' })],
          }),
        ]),
      },
    });
    expect(selectionError?.message).toContain('--candidate-id');
    expect(selectionError?.message).toContain('http://127.0.0.1:1234/v1');
    expect(promptSecret).not.toHaveBeenCalled();
    expect(createSavedSecret).not.toHaveBeenCalled();
    expect(settings(h.getRaw()).connections).toEqual([]);
    expect(h.getRaw().secrets).toEqual([]);

    const candidates = (selectionError?.details as Readonly<{
      candidates?: readonly Readonly<{
        candidateId: string;
        endpoints: readonly Readonly<{ normalizedUrl: string }>[];
      }>[];
    }> | undefined)?.candidates ?? [];
    const selected = candidates.find((candidate) =>
      candidate.endpoints.some((endpoint) => endpoint.normalizedUrl === 'http://127.0.0.1:1234/v1'));
    if (!selected) throw new TypeError('Expected the selected local Provider candidate');

    await expect(executeProvidersCommand([
      'add', contributionKey, '--candidate-id', selected.candidateId,
    ], h.deps)).resolves.toMatchObject({ ok: true, kind: 'providers_add', data: { created: true } });
    expect(promptSecret).toHaveBeenCalledTimes(1);
    expect(createSavedSecret).toHaveBeenCalledTimes(1);
    const created = settings(h.getRaw()).connections[0];
    expect(readOwnRecordValue(created?.endpointOverridesByMachineId, 'machine-a')).toEqual([
      { endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:1234/v1' },
    ]);
    expect((h.getRaw().secrets as readonly unknown[])).toHaveLength(1);
  });

  it('rejects an expired terminal candidate before prompting for or persisting a secret', async () => {
    const promptSecret = vi.fn(async () => 'sk-must-not-be-read');
    const createSavedSecret = vi.fn(async () => { throw new Error('must not persist'); });
    const h = harness({ promptSecret, createSavedSecret });
    h.providersByContributionKey.set(contributionKey, localContribution(undefined, { credentialRequired: true }));

    let candidates: readonly Readonly<{ candidateId: string }>[] = [];
    try {
      await executeProvidersCommand(['add', contributionKey], h.deps);
    } catch (error) {
      if (!(error instanceof ProviderCliError)) throw error;
      candidates = (error.details as Readonly<{
        candidates?: readonly Readonly<{ candidateId: string }>[];
      }> | undefined)?.candidates ?? [];
    }
    const expiredCandidateId = candidates[0]?.candidateId;
    if (!expiredCandidateId) throw new TypeError('Expected an expiring local Provider candidate');
    h.providersByContributionKey.set(contributionKey, localContribution([
      'http://127.0.0.1:11435/v1',
      'http://127.0.0.1:1235/v1',
    ], { credentialRequired: true }));

    await expect(executeProvidersCommand([
      'add', contributionKey, '--candidate-id', expiredCandidateId,
    ], h.deps)).rejects.toMatchObject({ code: 'provider_authorization_changed' });
    expect(promptSecret).not.toHaveBeenCalled();
    expect(createSavedSecret).not.toHaveBeenCalled();
    expect(settings(h.getRaw()).connections).toEqual([]);
    expect(h.getRaw().secrets).toEqual([]);
  });

  it('atomically binds a hidden SavedSecret while adding a required-key contribution', async () => {
    const preparedSavedSecret = {
      id: 'secret-new',
      record: {
        id: 'secret-new', name: 'Gateway API key', kind: 'apiKey' as const,
        encryptedValue: { _isSecretValue: true as const, encryptedValue: { t: 'enc-v1' as const, c: 'sealed' } },
        createdAt: 100, updatedAt: 100,
      },
    };
    const h = harness({
      promptSecret: vi.fn(async () => 'sk-private'),
      createSavedSecret: vi.fn(async () => preparedSavedSecret),
    });
    h.providersByContributionKey.set(contributionKey, contribution('Gateway', { credentialRequired: true }));

    await expect(executeProvidersCommand(['add', contributionKey], h.deps)).resolves.toMatchObject({
      ok: true,
      data: { connectionId: 'pc_1', contributionKey, created: true },
    });

    expect(h.deps.promptSecret).toHaveBeenCalledTimes(1);
    expect(h.deps.createSavedSecret).toHaveBeenCalledWith({ name: 'Gateway API key', value: 'sk-private' });
    expect((h.getRaw().secrets as unknown[])).toHaveLength(1);
    expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1')?.account)
      .toEqual({ apiKey: 'secret-new' });
    expect(JSON.stringify(h.getRaw())).not.toContain('sk-private');
  });

  it('does not prompt, create an orphan secret, or rebind when a required-key default already exists', async () => {
    let nextSecret = 1;
    const h = harness({
      promptSecret: vi.fn(async () => `sk-private-${nextSecret}`),
      createSavedSecret: vi.fn(async () => {
        const id = `secret-${nextSecret++}`;
        return {
          id,
          record: {
            id, name: 'Gateway API key', kind: 'apiKey' as const,
            encryptedValue: { _isSecretValue: true as const, encryptedValue: { t: 'enc-v1' as const, c: `sealed-${id}` } },
            createdAt: 100, updatedAt: 100,
          },
        };
      }),
    });
    h.providersByContributionKey.set(contributionKey, contribution('Gateway', { credentialRequired: true }));

    await expect(executeProvidersCommand(['add', contributionKey], h.deps)).resolves.toMatchObject({
      ok: true,
      data: { connectionId: 'pc_1', contributionKey, created: true },
    });
    const beforeDuplicate = structuredClone(h.getRaw());
    await expect(executeProvidersCommand(['add', contributionKey], h.deps)).resolves.toMatchObject({
      ok: true,
      data: { connectionId: 'pc_1', contributionKey, created: false },
    });
    await expect(executeProvidersCommand([
      'add', contributionKey, '--saved-secret-id', 'secret-1',
    ], h.deps)).resolves.toMatchObject({
      ok: true,
      data: { connectionId: 'pc_1', contributionKey, created: false },
    });

    expect(h.deps.promptSecret).toHaveBeenCalledTimes(1);
    expect(h.deps.createSavedSecret).toHaveBeenCalledTimes(1);
    expect(h.getRaw()).toEqual(beforeDuplicate);
    expect(h.getRaw().secrets).toHaveLength(1);
    expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1')?.account)
      .toEqual({ apiKey: 'secret-1' });
  });

  it('does not create a required-key contribution when hidden secret entry is cancelled', async () => {
    const h = harness({ promptSecret: vi.fn(async () => '') });
    h.providersByContributionKey.set(contributionKey, contribution('Gateway', { credentialRequired: true }));

    await expect(executeProvidersCommand(['add', contributionKey], h.deps)).rejects.toMatchObject({
      code: 'provider_secret_missing',
    });

    expect(settings(h.getRaw()).connections).toEqual([]);
    expect(h.getRaw().secrets).toEqual([]);
  });

  it('reports credential transport, not contribution availability, when binding a no-auth contribution', async () => {
    const h = harness({}, [existingSavedSecret]);
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const before = structuredClone(h.getRaw());

    await expect(executeProvidersCommand([
      'bind-secret', 'pc_1', '--scope', 'account', '--saved-secret-id', 'secret-existing',
    ], h.deps)).rejects.toMatchObject({
      code: 'provider_credential_transport_unavailable',
      details: {
        code: 'provider_credential_transport_unavailable',
        action: 'review_credential_transport',
      },
    });

    expect(h.getRaw()).toEqual(before);
  });

  it('keeps unbind cleanup available when a contribution becomes no-auth or unavailable', async () => {
    for (const sourceState of ['no-auth', 'unavailable'] as const) {
      const h = harness({}, [existingSavedSecret]);
      h.providersByContributionKey.set(contributionKey, contribution('Gateway', { credentialRequired: true }));
      await executeProvidersCommand([
        'add', contributionKey, '--saved-secret-id', 'secret-existing',
      ], h.deps);
      expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1')?.account)
        .toEqual({ apiKey: 'secret-existing' });

      if (sourceState === 'no-auth') h.providersByContributionKey.set(contributionKey, contribution());
      else h.providersByContributionKey.delete(contributionKey);

      await expect(executeProvidersCommand([
        'unbind-secret', 'pc_1', '--scope', 'account',
      ], h.deps)).resolves.toMatchObject({
        ok: true, kind: 'providers_unbind_secret', data: { connectionId: 'pc_1' },
      });
      expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1'))
        .toBeUndefined();
    }
  });

  it('requires unique friendly connection names and returns ambiguity candidates', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey, '--name', 'Shared'], h.deps);
    await executeProvidersCommand(['add', contributionKey, '--name', 'Shared'], h.deps);
    await expect(executeProvidersCommand(['remove', 'Shared'], h.deps)).rejects.toMatchObject({
      code: 'provider_connection_ambiguous',
      details: { candidates: [{ connectionId: 'pc_1' }, { connectionId: 'pc_2' }] },
    });
  });

  it('rejects raw secret argv and derives the default Anthropic probe', async () => {
    const h = harness();
    await expect(executeProvidersCommand([
      'add', '--custom', '--name', 'Unsafe', '--protocol', 'openai-chat',
      '--base-url', 'https://gateway.example/v1', '--api-key', 'sk-leaked', '--catalog', 'manual',
    ], h.deps)).rejects.toMatchObject({ code: 'raw_secret_argv_forbidden' });
    expect(h.getRaw()).toEqual({ providerSettingsV1: DEFAULT_PROVIDER_SETTINGS_V1, secrets: [] });

    await expect(executeProvidersCommand([
      'add', '--custom', '--name', 'Anthropic gateway', '--protocol', 'anthropic',
      '--base-url', 'https://gateway.example/v1', '--catalog', 'probe',
    ], h.deps)).resolves.toMatchObject({ ok: true, kind: 'providers_add' });
    expect(settings(h.getRaw()).connections[0]?.source).toMatchObject({
      kind: 'custom',
      template: {
        catalog: {
          source: 'probe',
          probes: [{ endpointTemplateId: 'anthropic', path: '/v1/models?limit=1000', parser: 'anthropic-models' }],
        },
      },
    });
  });

  it('rejects unknown custom flags and mixing the advanced JSON form with the simple DSL', async () => {
    const h = harness({ readJsonFile: vi.fn(async () => ({
      v: 1,
      name: 'Advanced',
      kind: 'custom',
      endpointTemplates: [{
        id: 'responses', protocol: 'openai-responses', baseUrl: 'https://gateway.example/v1',
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
      }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' },
    })) });
    await expect(executeProvidersCommand([
      'add', '--custom', '--name', 'Unsafe', '--protocol', 'openai-chat',
      '--base-url', 'https://gateway.example/v1', '--catalog', 'manual', '--unsupported', 'value',
    ], h.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });
    await expect(executeProvidersCommand([
      'add', '--custom', '--advanced-json', '/tmp/provider.json', '--protocol', 'openai-chat',
    ], h.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(h.deps.readJsonFile).not.toHaveBeenCalled();
  });

  it('rejects duplicate flags across equals and separated-value syntax', async () => {
    const h = harness();
    await expect(executeProvidersCommand([
      'add', '--custom', '--name=First', '--name', 'Second', '--protocol', 'openai-chat',
      '--base-url', 'https://gateway.example/v1', '--catalog', 'manual',
    ], h.deps)).rejects.toMatchObject({ code: 'duplicate_flag' });

    h.providersByContributionKey.set(contributionKey, localContribution());
    await expect(executeProvidersCommand([
      'add', contributionKey,
      '--candidate-id=discovery-candidate:v1:first',
      '--candidate-id', 'discovery-candidate:v1:second',
    ], h.deps)).rejects.toMatchObject({ code: 'duplicate_flag' });
  });

  it('creates a custom connection, binds only a SavedSecret id, and preserves the strict template', async () => {
    const h = harness({}, [existingSavedSecret]);
    const result = await executeProvidersCommand([
      'add', '--custom', '--name', 'Company', '--protocol', 'openai-responses',
      '--base-url', 'https://gateway.example/v1', '--saved-secret-id', existingSavedSecret.id,
      '--credential-style', 'bearer', '--catalog', 'probe', '--models-path', '/models',
    ], h.deps);
    expect(result).toMatchObject({ ok: true, data: { connectionId: 'pc_1', contributionKey: null } });
    const providerSettings = settings(h.getRaw());
    expect(providerSettings.connections[0]?.source).toMatchObject({
      kind: 'custom', template: { endpointTemplates: [{ capabilities: { streaming: 'unknown' } }] },
    });
    expect(Object.values(providerSettings.secretBindingsByConnectionId)[0]?.account).toEqual({ apiKey: existingSavedSecret.id });
    expect(JSON.stringify(providerSettings)).not.toContain('sk-');
  });

  it('configures a credential on an existing custom connection and binds a saved key', async () => {
    const form = { name: 'Company', protocol: 'anthropic', baseUrl: 'https://gateway.example', catalog: 'manual' } as const;
    const h = harness({ readJsonFile: async () => normalizeCustomProviderTemplateV1({ ...form, credentialStyle: 'x-api-key' }) },
      [existingSavedSecret]);
    const run = async (command: string[]) => {
      const args = ['providers', ...command, '--json'];
      const priorExitCode = process.exitCode;
      const output = captureStdoutJsonOutput<Record<string, unknown>>();
      try {
        await handleProvidersCliCommand({ args, rawArgv: args, terminalRuntime: null }, async () => h.deps);
        return output.json();
      } finally {
        output.restore();
        process.exitCode = priorExitCode;
      }
    };
    expect(await run(['add', '--custom', '--name', form.name, '--protocol', form.protocol,
      '--base-url', form.baseUrl, '--catalog', form.catalog])).toMatchObject({ ok: true, data: { connectionId: 'pc_1' } });
    const bind = ['bind-secret', 'pc_1', '--scope', 'account', '--saved-secret-id', existingSavedSecret.id];
    expect(await run(bind)).toMatchObject({ ok: false, error: { code: 'provider_credential_transport_unavailable' } });
    expect(await run(['edit', 'pc_1', '--advanced-json', '/tmp/company-provider.json'])).toMatchObject({ ok: true });
    expect(await run(bind)).toMatchObject({ ok: true });
    const catalog = settings(h.getRaw());
    expect(catalog.connections.map(connection => connection.id)).toEqual(['pc_1']);
    expect(catalog.secretBindingsByConnectionId[ProviderConnectionIdSchema.parse('pc_1')]?.account).toEqual({ apiKey: existingSavedSecret.id });
    expect(h.deps.promptSecret).not.toHaveBeenCalled();
  });

  it('rejects a SavedSecret binding that does not exist in the current CAS snapshot', async () => {
    const h = harness();
    await expect(executeProvidersCommand([
      'add', '--custom', '--name', 'Company', '--protocol', 'openai-responses',
      '--base-url', 'https://gateway.example/v1', '--saved-secret-id', 'secret-missing',
      '--credential-style', 'bearer', '--catalog', 'manual',
    ], h.deps)).rejects.toMatchObject({ code: 'provider_secret_missing' });
    expect(settings(h.getRaw()).connections).toEqual([]);
  });

  it('atomically persists interactive no-echo secret material and its connection binding', async () => {
    const promptSecret = vi.fn(async () => 'sk-plaintext');
    const createSavedSecret = vi.fn(async () => ({
      id: 'secret-new',
      record: {
        id: 'secret-new', name: 'Interactive API key', kind: 'apiKey' as const,
        encryptedValue: { _isSecretValue: true as const, encryptedValue: { t: 'enc-v1' as const, c: 'sealed' } },
        createdAt: 100, updatedAt: 100,
      },
    }));
    const h = harness({ promptSecret, createSavedSecret });
    await executeProvidersCommand([
      'add', '--custom', '--name', 'Interactive', '--protocol', 'openai-chat',
      '--base-url', 'https://gateway.example/v1', '--credential-style', 'bearer', '--catalog', 'manual',
    ], h.deps);
    expect(promptSecret).toHaveBeenCalledTimes(1);
    expect(createSavedSecret).toHaveBeenCalledWith({ name: 'Interactive API key', value: 'sk-plaintext' });
    expect((h.getRaw().secrets as unknown[])).toHaveLength(1);
    expect(Object.values(settings(h.getRaw()).secretBindingsByConnectionId)[0]?.account).toEqual({ apiKey: 'secret-new' });
    expect(JSON.stringify(h.getRaw())).not.toContain('sk-plaintext');
  });

  it('disables the whole connection atomically when account and machine grants coexist', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    expect(await executeProvidersCommand(['enable', 'pc_1'], h.deps)).toMatchObject({
      ok: true, data: { connectionId: 'pc_1', scope: 'account', message: expect.stringMatching(/pc_1.* enabled for your Account/) },
    });
    expect(settings(h.getRaw()).accountGrants).toHaveLength(1);
    await h.deps.connections.setEndpointOverride({
      action: 'setEndpointOverride', machineId: 'machine-a', connectionId: 'pc_1', expectedRevision: 0,
      scope: 'machine', endpointTemplateId: 'responses', baseUrl: 'http://127.0.0.1:8080/v1',
    });
    await h.deps.connections.setEnabled({
      action: 'setEnabled', machineId: 'machine-a', connectionId: 'pc_1', enabled: true,
      scope: 'machine',
    });
    expect(settings(h.getRaw()).machineGrants).toHaveLength(1);
    expect(await executeProvidersCommand(['disable', 'pc_1'], h.deps))
      .toMatchObject({ ok: true, data: { scope: 'connection', message: expect.stringMatching(/pc_1.* off for all computers/) } });
    expect(settings(h.getRaw()).accountGrants).toEqual([]);
    expect(settings(h.getRaw()).machineGrants).toEqual([]);
  });

  it('turns a local connection off only on the named computer, also when that computer cannot be reached', async () => {
    const h = harness();
    await executeProvidersCommand(['add', '--custom', '--name', 'Local', '--protocol', 'openai-chat',
      '--base-url', 'http://127.0.0.1:8080/v1', '--catalog', 'manual'], h.deps);
    expect(await executeProvidersCommand(['enable', 'pc_1', '--machine', 'machine-a'], h.deps))
      .toMatchObject({ data: { message: expect.stringMatching(/is now on for the computer "machine-a"/) } });
    const grant = settings(h.getRaw()).machineGrants[0]!;
    // Another computer's own yes, saved the way its daemon returns it.
    await h.persistence.updateProviderSettings(value => ({ ...value, machineGrants: [grant, { ...grant, machineId: 'machine-b' }] }));
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'providers.connections.enabled.set': ['cli'] } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {}, account: accountActionHost(h.persistence),
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        rpc: async () => { throw new Error('machine-b is offline'); } }) });
    const deps = routeProviderCliActions(h.deps, (id, input) => executor.execute(id, input, { surface: 'cli', actionsSettings }));
    expect(await executeProvidersCommand(['disable', 'pc_1', '--machine', 'machine-b'], deps)).toMatchObject({ ok: true,
      data: { machineId: 'machine-b', scope: 'machine', message: expect.stringMatching(/pc_1.* off on the computer "machine-b"/) } });
    expect(settings(h.getRaw()).machineGrants).toEqual([grant]);
    expect(await executeProvidersCommand(['disable', 'pc_1', '--machine', 'machine-b'], deps))
      .toMatchObject({ data: { message: expect.stringMatching(/already off.*Nothing was changed/) } });
    expect(settings(h.getRaw()).machineGrants).toEqual([grant]);
  });

  it('shows every computer a connection is on for, also when one computer was named', async () => {
    const h = harness();
    await executeProvidersCommand(['add', '--custom', '--name', 'Local', '--protocol', 'openai-chat',
      '--base-url', 'http://127.0.0.1:8080/v1', '--catalog', 'manual'], h.deps);
    await executeProvidersCommand(['enable', 'pc_1', '--machine', 'machine-a'], h.deps);
    const grant = settings(h.getRaw()).machineGrants[0]!;
    await h.persistence.updateProviderSettings(value => ({ ...value, machineGrants: [{ ...grant, machineId: 'machine-b' }, grant] }));
    const show = () => executeProvidersCommand(['show', 'pc_1', '--machine', 'machine-a'], h.deps);
    // The named computer answers for itself only; the Account knows the others.
    expect(await show()).toMatchObject({ data: { grants: { enabledMachineIds: ['machine-b', 'machine-a'], machineState: 'valid' } } });
    await executeProvidersCommand(['disable', 'pc_1', '--machine', 'machine-a'], h.deps);
    expect(await show()).toMatchObject({ data: { grants: { enabledMachineIds: ['machine-b'], machineState: 'absent' } } });
  });

  it('never switches a public connection everywhere when one computer was named', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const run = (word: string) => executeProvidersCommand([word, 'pc_1', '--machine', 'machine-a'], h.deps);
    await expect(run('enable')).rejects.toMatchObject({ code: 'provider_account_scope_required' });
    expect(settings(h.getRaw()).accountGrants).toEqual([]);
    await executeProvidersCommand(['enable', 'pc_1'], h.deps);
    const on = settings(h.getRaw());
    expect(await run('enable')).toMatchObject({ ok: true,
      data: { scope: 'account', message: expect.stringMatching(/already enabled for your Account/) } });
    await expect(run('disable')).rejects.toMatchObject({ code: 'provider_account_scope_required' });
    // An Agent asks the same owner through the Action and reads the same sentence.
    const asked = await createInMemoryAccountProviderActions(h.persistence)(parseProviderActionRequestV1('providers.connections.enabled.set', {
      action: 'setEnabled', scope: 'machine', enabled: false, connectionId: 'pc_1', machineId: 'machine-a',
    }));
    if (asked.ok) throw new Error('The Action claimed to turn it off');
    expect(formatHappierMcpToolFailure(asked).content).toEqual([{ type: 'text',
      text: expect.stringMatching(/all computers together.*Nothing was changed.*providers disable pc_1.*without --machine/) }]);
    expect(settings(h.getRaw())).toEqual(on);
  });

  it.each([
    { where: 'a public address', address: '1.1.1.1', sharedComputer: false },
    { where: 'a computer shared with you', address: '1.1.1.1', sharedComputer: true },
    { where: 'a company name that is still private', address: '10.0.0.2', sharedComputer: false },
  ])('takes the separate access of one computer away and says what stays on for $where', async ({ address, sharedComputer }) => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    await executeProvidersCommand(['enable', 'pc_1'], h.deps);
    const resolved = (requiresMachineGrant?: true) => {
      const outcome = resolveProviderConnectionForMachine({ providerSettings: settings(h.getRaw()), registry: h.registry,
        connectionId: ProviderConnectionIdSchema.parse('pc_1'), machineId: 'machine-a', requiresMachineGrant,
        dnsEvidenceByEndpointUrl: new Map([['https://gateway.example/v1', [address]]]) });
      if (outcome.status !== 'resolved') throw new Error('Expected a resolved connection');
      return outcome.record;
    };
    const { connectionSecurityFingerprint } = settings(h.getRaw()).accountGrants[0]!;
    await h.persistence.updateProviderSettings(value => ({ ...value, machineGrants: [{ v: 1 as const, machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_1'), connectionSecurityFingerprint,
      endpointSetFingerprint: connectionSecurityFingerprint, confirmedAt: 100 }] }));

    const answer = await executeProvidersCommand(['disable', 'pc_1', '--machine', 'machine-a'], h.deps);

    expect(settings(h.getRaw()).machineGrants).toEqual([]);
    expect(settings(h.getRaw()).accountGrants).toHaveLength(1);
    expect(answer).toMatchObject({ ok: true, data: { machineId: 'machine-a', scope: 'machine', message: expect.stringMatching(
      /separate access.*"machine-a".*removed.*on for all computers.*can still use it if.*public.*not shared with you.*"happier providers disable pc_1"/) } });
    expect(JSON.stringify(answer)).not.toMatch(/is now off/);
    // What the sentence leaves open is what the computer itself decides afterwards.
    const usable = resolved(sharedComputer || undefined);
    const endpoint = usable.endpoints[0]!;
    expect(usable.authorization.authorized && (usable.scope === 'machine' || endpoint.endpointScope === 'account'))
      .toBe(address === '1.1.1.1' && !sharedComputer);
  });

  it('says why one computer cannot be switched on alone, in --json, through the Action command and to an Agent', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const rpc = createProviderConnectionRpcAdapter(h.connectionService);
    const surfaces = ['cli', 'agent'] as const;
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'providers.connections.enabled.set': [...surfaces] } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {}, account: accountActionHost(h.persistence),
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        // Machine RPC is the boundary; the connection owner behind it stays real.
        rpc: async ({ method, request }) => method === 'daemon.providers.connection.mutate'
          ? rpc.mutateConnection(DaemonProviderConnectionMutationRequestV1Schema.parse(request.input))
          : rpc.describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input)) }) });
    const execute = (id: Parameters<typeof executor.execute>[0], input: unknown) => executor.execute(id, input, { surface: 'cli', actionsSettings });
    const deps = routeProviderCliActions(h.deps, execute);
    const sentence = /all computers together.*Nothing was changed.*happier providers enable pc_1/;
    const input = { action: 'setEnabled', connectionId: 'pc_1', machineId: 'machine-a', enabled: true, scope: 'machine' };
    const priorExitCode = process.exitCode;
    const output = captureStdoutJsonOutput<Record<string, unknown>>();
    try {
      const args = ['providers', 'enable', 'pc_1', '--machine', 'machine-a', '--json'];
      await handleProvidersCliCommand({ args, rawArgv: args, terminalRuntime: null }, async () => deps);
      expect(output.json()).toMatchObject({ ok: false, error: {
        code: 'provider_account_scope_required', message: expect.stringMatching(sentence) } });
    } finally { output.restore(); process.exitCode = priorExitCode; }

    const invoked = captureStdoutJsonOutput<Record<string, unknown>>();
    try {
      await handleActionsCommand(['invoke', 'providers.connections.enabled.set', '--input-json', JSON.stringify(input), '--yes', '--json'], {
        readCredentialsFn: async () => ({ token: 'fixture', encryption: null, credentialProvenance: 'stored_session' }),
        createExecutorFn: () => ({ ...executor, resolveSessionTarget: async sessionId => ({ ok: true, sessionId }) }),
      });
      expect(invoked.json()).toMatchObject({ ok: false, error: {
        code: 'provider_account_scope_required', message: expect.stringMatching(sentence) } });
    } finally { invoked.restore(); process.exitCode = priorExitCode; }

    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor, getActionsSettings: () => actionsSettings });
    const told = await bridge.executeActionByToolName('action_execute', { actionId: 'providers.connections.enabled.set', input }, 'session');
    if (told.ok) throw new Error('The Agent was told that it worked');
    const block = formatHappierMcpToolFailure(told).content[0];
    if (block?.type !== 'text') throw new Error('Missing refusal');
    expect(JSON.parse(block.text)).toMatchObject({ errorCode: 'provider_account_scope_required', error: expect.stringMatching(sentence) });
    expect(settings(h.getRaw())).toMatchObject({ accountGrants: [], machineGrants: [] });
  });

  it('names the Provider, the computer and the command when a model list is refused: as text, in --json, through the Action command and to an Agent', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const actionsSettings = normalizeActionsSettingsV1({ v: 1 });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {}, account: accountActionHost(h.persistence),
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        // Machine RPC is the boundary: the computer's own answers.
        rpc: async ({ method, request }) => method === 'daemon.providers.models'
          ? { status: 'error', error: createProviderErrorV1('provider_not_enabled_on_machine', { connectionId: 'pc_1', machineId: 'machine-b' }) }
          : h.connectionService.describe({ ...DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input), machineId: 'machine-a' }) }) });
    const deps = routeProviderCliActions(h.deps, (id, input) => executor.execute(id, input, { surface: 'cli', actionsSettings }));
    const sentence = /The Provider "pc_1" is not enabled on the computer "machine-b".*"happier providers enable pc_1 --machine machine-b"/;
    const refused = { ok: false, error: { code: 'provider_not_enabled_on_machine', message: expect.stringMatching(sentence) } };
    const input = { connectionId: 'pc_1', machineId: 'machine-b' };
    const priorExitCode = process.exitCode;

    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const args = ['providers', 'models', 'pc_1', '--machine', 'machine-b'];
    try {
      await handleProvidersCliCommand({ args, rawArgv: args, terminalRuntime: null }, async () => deps);
      expect(printed.mock.calls.flat().join('\n')).toMatch(sentence);
      expect(process.exitCode).toBe(1);
    } finally { printed.mockRestore(); process.exitCode = priorExitCode; }

    for (const run of [
      () => handleProvidersCliCommand({ args: [...args, '--json'], rawArgv: [...args, '--json'], terminalRuntime: null }, async () => deps),
      () => handleActionsCommand(['invoke', 'providers.models.list', '--input-json', JSON.stringify(input), '--json'], {
        readCredentialsFn: async () => ({ token: 'fixture', encryption: null, credentialProvenance: 'stored_session' }),
        createExecutorFn: () => ({ ...executor, resolveSessionTarget: async sessionId => ({ ok: true, sessionId }) }),
      }),
    ]) {
      const output = captureStdoutJsonOutput<Record<string, unknown>>();
      try {
        await run();
        expect(output.json()).toMatchObject(refused);
      } finally { output.restore(); process.exitCode = priorExitCode; }
    }

    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor, getActionsSettings: () => actionsSettings });
    const told = await bridge.executeActionByToolName('action_execute', { actionId: 'providers.models.list', input }, 'session');
    if (told.ok) throw new Error('The Agent was told that it worked');
    const block = formatHappierMcpToolFailure(told).content[0];
    if (block?.type !== 'text') throw new Error('Missing refusal');
    expect(JSON.parse(block.text)).toMatchObject({ errorCode: 'provider_not_enabled_on_machine', error: expect.stringMatching(sentence) });
  });

  it('enables a local Provider on its resolved machine rather than authoring an ineffective Account grant', async () => {
    const h = harness();
    await executeProvidersCommand(['add', '--custom', '--name', 'Local', '--protocol', 'openai-chat',
      '--base-url', 'http://127.0.0.1:8080/v1', '--catalog', 'manual'], h.deps);
    expect(await executeProvidersCommand(['enable', 'pc_1'], h.deps)).toMatchObject({ ok: true,
      data: { connectionId: 'pc_1', machineId: 'machine-a', scope: 'machine' } });
    expect(settings(h.getRaw()).accountGrants).toEqual([]);
    expect(settings(h.getRaw()).machineGrants).toMatchObject([{ machineId: 'machine-a', connectionId: 'pc_1' }]);
  });

  it('reports the saved Machine grant while the Provider catalog request is still open', async () => {
    const machineId = 'machine-a';
    const baseUrl = 'http://127.0.0.1:8080/v1';
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-cli-enable-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const response = createDeferred<ProviderProbeTransportResponse>();
    let requestedUrl: string | undefined;
    let checking: ReturnType<RuntimeProviderServices['probe']> | undefined;
    const h = harness({}, [], undefined, input => {
      checking = runtime.probe(input);
      return checking;
    });
    const runtime = createRuntimeProviderServices({
      machineId, happyHomeDir, registry: h.registry,
      featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => {
        const { catalog } = splitProviderSettingsV1(settings(h.getRaw()));
        return {
          source: 'cache', settings: AccountSettingsSchema.parse(h.getRaw()),
          providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
          settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
          scopeKey: resolveAccountSettingsScopeKeyForToken('provider-cli-enable'),
        };
      },
      resolveAddresses: async () => ['127.0.0.1'],
      client: createProviderProbeHttpClient({
        resolveAddresses: async () => ['127.0.0.1'],
        transport: ({ url }) => {
          requestedUrl = url;
          return response.promise;
        },
      }),
    });
    await executeProvidersCommand(['add', '--custom', '--name', 'Local', '--protocol', 'openai-chat',
      '--base-url', baseUrl, '--catalog', 'probe'], h.deps);

    const rpc = createProviderConnectionRpcAdapter(h.connectionService);
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'providers.connections.enabled.set': ['cli'] } });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(), readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {}, account: accountActionHost(h.persistence),
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        rpc: async ({ method, request }) => {
          if (method === RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE) {
            return rpc.mutateConnection(DaemonProviderConnectionMutationRequestV1Schema.parse(request.input));
          }
          if (method !== RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE) throw new Error('Unexpected machine operation');
          return rpc.describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input));
        },
      }),
    });
    const deps = routeProviderCliActions(h.deps, (id, input) => executor.execute(id, input, { surface: 'cli', actionsSettings }));
    const enabling = executeProvidersCommand(['enable', 'pc_1', '--machine', machineId], deps);
    let result: ProviderCliResult | undefined;
    void enabling.then(value => { result = value; }, () => {});
    try {
      await vi.waitFor(() => expect(requestedUrl).toBe(baseUrl + '/models'));
      expect(settings(h.getRaw()).machineGrants).toMatchObject([{ machineId, connectionId: 'pc_1' }]);
      await vi.waitFor(() => expect(result).toMatchObject({ ok: true, kind: 'providers_enable',
        data: { connectionId: 'pc_1', machineId, scope: 'machine' } }));
    } finally {
      response.resolve({ status: 200, headers: { 'content-type': 'application/json' },
        body: Buffer.from('{"data":[{"id":"local-model"}]}') });
      await enabling;
      await checking;
    }
    await expect(checking).resolves.toMatchObject({ status: 'success', models: [{ id: 'local-model' }] });
  });

  it('rejects misspelled command flags instead of silently targeting the current machine', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    await expect(executeProvidersCommand(['enable', 'pc_1', '--machin', 'machine-b'], h.deps))
      .rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(settings(h.getRaw()).accountGrants).toEqual([]);
    expect(settings(h.getRaw()).machineGrants).toEqual([]);
  });

  it('rejects extra positional arguments instead of silently ignoring them', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    await expect(executeProvidersCommand(['remove', 'pc_1', 'unexpected'], h.deps))
      .rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(settings(h.getRaw()).connections).toHaveLength(1);
  });

  it('can disable an unavailable contribution without resolving endpoints or secrets', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    await executeProvidersCommand(['enable', 'pc_1'], h.deps);
    h.providersByContributionKey.delete(contributionKey);
    await expect(executeProvidersCommand(['disable', 'pc_1'], h.deps)).resolves.toMatchObject({ ok: true });
    expect(settings(h.getRaw()).accountGrants).toEqual([]);
  });

  it('delegates probe/test, models, and gated load-model through canonical service ports', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    await executeProvidersCommand(['probe', 'pc_1', '--machine', 'machine-a'], h.deps);
    await executeProvidersCommand(['test', 'pc_1', '--machine', 'machine-a'], h.deps);
    await executeProvidersCommand(['models', 'pc_1', '--machine', 'machine-a'], h.deps);
    await executeProvidersCommand(['load-model', 'pc_1', '--machine', 'machine-a', '--model', 'model-a'], h.deps);
    expect(h.deps.probe).toHaveBeenCalledTimes(2);
    expect(h.deps.probe).toHaveBeenLastCalledWith({ connectionId: 'pc_1', machineId: 'machine-a' });
    expect(h.deps.models).toHaveBeenCalledWith({ connectionId: 'pc_1', machineId: 'machine-a' });
    expect(h.deps.loadModel).toHaveBeenCalledWith({ connectionId: 'pc_1', machineId: 'machine-a', modelId: 'model-a' });
  });

  it('rejects non-canonical raw model ids before load or settings mutation work', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);

    for (const subcommand of ['load-model', 'remove-model']) {
      for (const modelId of [' model-a', 'model-a ', 'bad\tid', '   ', '']) {
        await expect(executeProvidersCommand([
          subcommand, 'pc_1', '--model', modelId,
        ], h.deps)).rejects.toMatchObject({ code: 'provider_model_not_found' });
      }
      await expect(executeProvidersCommand([
        subcommand, 'pc_1', '--model=',
      ], h.deps)).rejects.toMatchObject({ code: 'provider_model_not_found' });
      await expect(executeProvidersCommand([
        subcommand, 'pc_1',
      ], h.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });
    }

    expect(h.deps.loadModel).not.toHaveBeenCalled();
    expect(h.deps.mutateModelSettings).not.toHaveBeenCalled();
  });

  it('cancels an in-flight direct load through the command signal and reports Provider continuation truthfully', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const controller = new AbortController();
    const loadModel = vi.fn(async (input: Readonly<{
      connectionId: string;
      machineId: string;
      modelId: string;
      signal?: AbortSignal;
    }>) => await new Promise<ProviderModelLoadResult>((resolve) => {
      input.signal?.addEventListener('abort', () => resolve({
        status: 'cancelled',
        providerMayContinue: true,
      }), { once: true });
    }));
    const pending = executeProvidersCommand(
      ['load-model', 'pc_1', '--machine', 'machine-a', '--model', 'model-a'],
      { ...h.deps, loadModel },
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(loadModel).toHaveBeenCalledOnce());
    controller.abort();

    await expect(pending).resolves.toEqual({
      ok: true,
      kind: 'providers_load_model',
      data: { status: 'cancelled', providerMayContinue: true },
    });
    expect(loadModel).toHaveBeenCalledWith({
      connectionId: 'pc_1',
      machineId: 'machine-a',
      modelId: 'model-a',
      signal: controller.signal,
    });
  });

  it('surfaces probe, test, and load-model domain errors as CLI failures', async () => {
    const error = createProviderErrorV1('provider_endpoint_unreachable', {
      connectionId: 'pc_1',
      machineId: 'machine-a',
    });
    const h = harness({
      probe: vi.fn(async () => ({ status: 'error' as const, error })),
      loadModel: vi.fn(async () => ({ status: 'error' as const, error })),
    });
    await executeProvidersCommand(['add', contributionKey], h.deps);

    for (const command of [
      ['probe', 'pc_1'],
      ['test', 'pc_1'],
      ['load-model', 'pc_1', '--model', 'model-a'],
    ] as const) {
      await expect(executeProvidersCommand(command, h.deps)).rejects.toMatchObject({
        code: 'provider_endpoint_unreachable',
        details: error,
      });
    }
  });

  it('shows and edits the exact resolved connection without exposing credential identity', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const shown = await executeProvidersCommand(['show', 'pc_1'], h.deps);
    expect(shown).toMatchObject({ ok: true, kind: 'providers_show', data: {
      connectionId: 'pc_1', contributionKey, name: 'Gateway', revision: 0,
    } });
    expect(JSON.stringify(shown)).not.toContain('secretBindingsByConnectionId');
    await expect(executeProvidersCommand(['edit', 'pc_1', '--name', 'Work gateway'], h.deps))
      .resolves.toMatchObject({ ok: true, kind: 'providers_edit', data: { name: 'Work gateway', revision: 1 } });
  });

  it('shows managed deployment effects and purpose declarations from the canonical connection view', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const described = await h.deps.connections.describe({ machineId: 'machine-a' });
    if (described.status === 'error' || !described.connections[0]) {
      throw new TypeError('Expected the configured Provider connection');
    }
    const managedConnection = DaemonProviderConnectionViewV1Schema.parse({
      ...described.connections[0],
      provenance: 'first_party',
      credential: null,
      deployment: {
        kind: 'managedLocal',
        targetMachineId: 'machine-a',
        effects: {
          implementationIdentity: {
            pluginId: 'happier.provider.cliproxyapi',
            localId: 'cliproxyapi',
          },
          protocols: ['anthropic', 'openai-responses'],
          connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
          connectedAccountPurposes: [{
            purpose: 'openai-upstream',
            service: {
              pluginId: 'happier.agent.codex',
              localId: 'openai-codex',
            },
            required: true,
            materializationKinds: ['httpHeaders'],
            target: {
              kind: 'group',
              service: {
                pluginId: 'happier.agent.codex',
                localId: 'openai-codex',
              },
              groupId: 'work',
            },
          }],
        },
      },
      managedLocalOption: {
        targetMachineId: 'machine-a',
        connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
        connectedAccountPurposes: [{
          purpose: 'openai-upstream',
          service: {
            pluginId: 'happier.agent.codex',
            localId: 'openai-codex',
          },
          required: true,
          materializationKinds: ['httpHeaders'],
        }],
      },
      endpoints: [],
    });
    const describe = vi.fn(async () => ({
      ...described,
      connections: [managedConnection],
    }));

    await expect(executeProvidersCommand(['show', 'pc_1'], {
      ...h.deps,
      connections: { ...h.deps.connections, describe },
    })).resolves.toMatchObject({
      ok: true,
      kind: 'providers_show',
      data: {
        deployment: {
          kind: 'managedLocal',
          effects: {
            implementationIdentity: {
              pluginId: 'happier.provider.cliproxyapi',
              localId: 'cliproxyapi',
            },
            connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
            connectedAccountPurposes: [{
              purpose: 'openai-upstream',
              target: {
                kind: 'group',
                groupId: 'work',
              },
            }],
          },
        },
        managedLocalOption: {
          connectedAccountPurposeBindingPolicy: { minimumBound: 1 },
          connectedAccountPurposes: [{
            purpose: 'openai-upstream',
            materializationKinds: ['httpHeaders'],
          }],
        },
      },
    });
  });

  it('keeps positionals following boolean edit flags instead of consuming them as flag values', async () => {
    const automatic = harness();
    await executeProvidersCommand(['add', contributionKey], automatic.deps);
    await expect(executeProvidersCommand([
      'edit', '--automatic-name', 'pc_1',
    ], automatic.deps)).resolves.toMatchObject({
      ok: true,
      kind: 'providers_edit',
      data: { connectionId: 'pc_1' },
    });

    const clearEndpoint = harness();
    await executeProvidersCommand(['add', contributionKey], clearEndpoint.deps);
    await expect(executeProvidersCommand([
      'edit', '--clear-endpoint', 'pc_1', '--scope', 'machine', '--endpoint-template', 'responses',
    ], clearEndpoint.deps)).resolves.toMatchObject({
      ok: true,
      kind: 'providers_edit',
      data: { connectionId: 'pc_1' },
    });
  });

  it('honors the option terminator, rejects explicit boolean values, and still rejects a missing target', async () => {
    const terminated = harness();
    await expect(executeProvidersCommand([
      'add', '--', contributionKey,
    ], terminated.deps)).resolves.toMatchObject({
      ok: true,
      kind: 'providers_add',
      data: { contributionKey },
    });

    const explicitBoolean = harness();
    await expect(executeProvidersCommand([
      'list', '--available=true',
    ], explicitBoolean.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });
    await expect(executeProvidersCommand([
      'list', '--json=false',
    ], explicitBoolean.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });

    await expect(executeProvidersCommand([
      'edit', '--automatic-name',
    ], explicitBoolean.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('binds, unbinds, and atomically replaces SavedSecrets without raw argv material', async () => {
    const replacement = {
      id: 'secret-new',
      record: {
        id: 'secret-new', name: 'Replacement', kind: 'apiKey' as const,
        encryptedValue: { _isSecretValue: true as const, encryptedValue: { t: 'enc-v1' as const, c: 'sealed' } },
        createdAt: 100, updatedAt: 100,
      },
    };
    const h = harness({
      promptSecret: vi.fn(async () => 'sk-replacement'),
      createSavedSecret: vi.fn(async () => replacement),
    }, [existingSavedSecret]);
    await executeProvidersCommand([
      'add', '--custom', '--name', 'Credentialed', '--protocol', 'openai-chat',
      '--base-url', 'https://gateway.example/v1', '--credential-style', 'bearer', '--catalog', 'manual',
      '--saved-secret-id', 'secret-existing',
    ], h.deps);
    await executeProvidersCommand(['bind-secret', 'pc_1', '--saved-secret-id', 'secret-existing', '--scope', 'account'], h.deps);
    expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1')?.account).toEqual({ apiKey: 'secret-existing' });
    await executeProvidersCommand(['unbind-secret', 'pc_1', '--scope', 'account'], h.deps);
    expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1')).toBeUndefined();
    await executeProvidersCommand(['replace-secret', 'pc_1', '--scope', 'account'], h.deps);
    expect(readOwnRecordValue(settings(h.getRaw()).secretBindingsByConnectionId, 'pc_1')?.account).toEqual({ apiKey: 'secret-new' });
    expect(JSON.stringify(h.getRaw())).not.toContain('sk-replacement');
  });

  it('trims only manual entry boundaries, keeps valid model lines, and reports rejected lines', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const result = await executeProvidersCommand([
      'add-model', 'pc_1', '--models', ' Org/Model.V2 \n Model with space \nbad\tid\nsecond/model\nOrg/Model.V2 ',
    ], h.deps);
    expect(h.deps.mutateModelSettings).toHaveBeenCalledWith({
      action: 'manualAdd', machineId: 'machine-a', connectionId: 'pc_1', expectedConnectionRevision: 0,
      models: [{ id: 'Org/Model.V2' }, { id: 'Model with space' }, { id: 'second/model' }],
    });
    expect(result).toMatchObject({ ok: true, kind: 'providers_add_model', data: {
      accepted: ['Org/Model.V2', 'Model with space', 'second/model'], rejected: [{ line: 3, value: 'badid' }],
    } });
    await executeProvidersCommand(['remove-model', 'pc_1', '--model', 'Org/Model.V2'], h.deps);
    expect(h.deps.mutateModelSettings).toHaveBeenLastCalledWith({
      action: 'manualRemove', machineId: 'machine-a', connectionId: 'pc_1', expectedConnectionRevision: 0,
      modelId: 'Org/Model.V2',
    });
  });

  it('persists declared manual reasoning tiers through CLI Actions and updates the same model', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
      'providers.models.manual.add': ['cli'],
    } });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        account: accountActionHost(h.persistence),
        rpc: async () => { throw new Error('Manual models are Account-owned'); },
      }),
    });
    const deps = routeProviderCliActions(h.deps,
      (id, input) => executor.execute(id, input, { surface: 'cli', actionsSettings }));

    await executeProvidersCommand([
      'add-model', 'pc_1', '--models', 'custom-model', '--reasoning-effort-levels', 'low,high',
    ], deps);
    expect(settings(h.getRaw()).manualModelsByConnectionId[ProviderConnectionIdSchema.parse('pc_1')]).toEqual([
      { id: 'custom-model', addedAt: 100, reasoningEffortLevels: ['low', 'high'] },
    ]);
    await executeProvidersCommand([
      'add-model', 'pc_1', '--models', 'custom-model', '--reasoning-effort-levels', 'medium,max',
    ], deps);
    expect(settings(h.getRaw()).manualModelsByConnectionId[ProviderConnectionIdSchema.parse('pc_1')]).toEqual([
      { id: 'custom-model', addedAt: 100, reasoningEffortLevels: ['medium', 'max'] },
    ]);
  });

  it('rejects unknown manual reasoning tiers before writing model settings', async () => {
    const h = harness();
    await executeProvidersCommand(['add', contributionKey], h.deps);
    await expect(executeProvidersCommand([
      'add-model', 'pc_1', '--models', 'custom-model', '--reasoning-effort-levels', 'low,turbo',
    ], h.deps)).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(h.deps.mutateModelSettings).not.toHaveBeenCalled();
  });

  it('shows a connection on another selected Machine and carries its refusal through canonical Actions', async () => {
    // The CLI runs on its own daemon Machine; the selected Machine is reached only through the Action executor.
    const local = harness({ loadSnapshot: async () => ({ accountSettings: {}, machineId: 'machine-local', registry: { providersByContributionKey: new Map() } }) });
    const remote = harness();
    await executeProvidersCommand(['add', contributionKey, '--name', 'Remote connection'], remote.deps);
    const rpc = createProviderConnectionRpcAdapter(remote.connectionService);
    const describedMachineIds: string[] = [];
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
      'providers.connections.enabled.set': ['cli'],
    } });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => actionsSettings,
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        setDefault: async () => { throw new Error('Unexpected default mutation'); },
        account: accountActionHost(remote.persistence),
        rpc: async ({ machineId, method, request }) => {
          describedMachineIds.push(machineId);
          if (method === 'daemon.providers.connection.mutate') {
            return rpc.mutateConnection(DaemonProviderConnectionMutationRequestV1Schema.parse(request.input));
          }
          if (method !== 'daemon.providers.connections.describe') throw new Error('Unexpected machine operation');
          return rpc.describeConnections(DaemonProviderConnectionsDescribeRequestV1Schema.parse(request.input));
        },
      }),
    });
    const deps = routeProviderCliActions(local.deps,
      (id, input) => executor.execute(id, input, { surface: 'cli', actionsSettings }));

    await expect(executeProvidersCommand(['show', 'pc_1', '--machine', 'machine-a'], deps)).resolves.toMatchObject({
      data: { connectionId: 'pc_1', name: 'Remote connection' },
    });
    // Its address is public: a yes for one Machine never becomes a yes for all.
    await expect(executeProvidersCommand(['enable', 'pc_1', '--machine', 'machine-a'], deps))
      .rejects.toMatchObject({ code: 'provider_account_scope_required', details: { connectionId: 'pc_1', machineId: 'machine-a' } });
    expect(describedMachineIds.length).toBeGreaterThan(0);
    expect(new Set(describedMachineIds)).toEqual(new Set(['machine-a']));
    expect(settings(remote.getRaw()).accountGrants).toEqual([]);
    expect(settings(local.getRaw()).connections).toEqual([]);
  });

  it('keeps explicit guidance for the retired agent-setup subcommands', async () => {
    const h = harness();
    for (const subcommand of ['install', 'setup', 'status']) {
      await expect(executeProvidersCommand([subcommand, 'codex'], h.deps)).rejects.toMatchObject({
        code: 'legacy_agent_command_moved',
      });
    }
  });
});
