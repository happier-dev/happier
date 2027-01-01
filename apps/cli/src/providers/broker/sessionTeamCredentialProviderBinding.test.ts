import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate as activateClaude, PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '@happier-dev/plugins-claude';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectSessionObservedControlsV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { applyNativeAgentConfigurationUpdate } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createClaudeAgentRuntime } from '../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import {
  createDetachedClaudeExec, createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture,
} from '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { activate as activateQwen, PLUGIN_MANIFEST as QWEN_MANIFEST } from '@happier-dev/plugins-qwen';
import { createBrokerProviderRegistry } from './providerBroker.testkit';
import { projectNativeAgentProviderBindingConfiguration } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import { MACHINE_HTTP_LOCAL_CAPABILITY_HEADER } from '@happier-dev/iroh-native/node';
import { plainShareAdmission } from './teamCredentialShareAdmission.testkit';
import { createProviderBrokerRequestHandler } from './providerBrokerRequestHandler';
import { startProviderBrokerApplicationServer } from './providerBrokerApplicationServer';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';
import { resolveProviderConnectionBrokerDownstreamUrl } from './providerConnectionBrokerApplication';
import { createProviderBrokerEndpointDiscovery } from './providerBrokerEndpointDiscovery';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { prepareExecutionRunRuntimeProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerPreparation';
import { resolveExecutionRunChildSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { createDetachedRunTeamCredentialProviderBindingPreparer } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { evaluateTeamCredentialRequestPolicyV1 } from './requestPolicyV1';
import { PROVIDER_BROKER_ENDPOINT_PATH_HEADER, PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH } from './providerBrokerPrivateProtocol';
import type { PluginApi } from '@happier-dev/plugin-sdk';
import { TeamCredentialDirectMaterialPayloadV1Schema, type TeamCredentialProviderModelCatalogEntryV1 } from '@happier-dev/protocol/teams';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { resolveTeamCredentialModelCompatibility } from './teamCredentialModelCompatibility';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { PROVIDER_BROKER_TEAM_POLICY_REFUSAL_PHASE, ProviderBrokerOpenResponseV1Schema, ProviderBrokerAdmissionFailureCodeV1Schema, createProviderBrokerRouteGrantSigningInputV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { createProviderBrokerMachineCarrierTunnelOpen } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import type { DaemonMachineIrohRuntime } from '@/daemon/peer/iroh/daemonMachineIrohRuntime';
import { MachineCarrierError } from '@/daemon/peer/iroh/machineCarrier';
import { IrohNativeOperationError } from '@happier-dev/iroh-native/node';
import {
  normalizeSessionTeamCredentialLaunch,
  readSessionTeamCredentialResourceCatalog,
  SessionTeamCredentialLaunchUnavailableError,
} from '@/session/services/sessionTeamCredentialLaunch';
import { logger } from '@/ui/logger';
import { logger as materializationLogger } from '@/utils/logger';
import { observeConnectedServiceMaterializationPhase } from '@/daemon/connectedServices/materialize/materializationPhase';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, writeProviderBrokerApplicationFailure } from './providerBrokerApplicationServer';
import { KIMI_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../packages/plugins/kimi/src/agent/connectedAccount';

import {
  openExactSessionTeamCredentialProviderBinding,
  openSessionTeamCredentialProviderBinding,
  type SessionTeamCredentialDirectOpen,
} from './sessionTeamCredentialProviderBinding';

type ProviderAdapter = NonNullable<NonNullable<Parameters<PluginApi['agents']['register']>[2]>['providerBinding']>;
type ExactOpenBroker = NonNullable<Parameters<typeof openExactSessionTeamCredentialProviderBinding>[0]['openBroker']>;

const prepareSpawnEnv: ProviderAdapter['prepare'] = () => ({ v: 1, materialization: 'spawnEnv' });
const prepareConfigFile: ProviderAdapter['prepare'] = () => ({ v: 1, materialization: 'configFile' });
const materializeEmptySpawnEnv: ProviderAdapter['materialize'] = () => ({ v: 1, kind: 'spawnEnv', env: [] });
const materializeBrokerAuthoritySpawnEnv = (input: Parameters<ProviderAdapter['materialize']>[0]) => ({
  v: 1,
  kind: 'spawnEnv',
  env: [{
    name: 'BROKER_AUTHORITY',
    value: input.credential.kind === 'apiKey' ? input.credential.value : null,
    source: 'provider',
  }],
}) as const satisfies ReturnType<ProviderAdapter['materialize']>;
const selectedTeamNativeConfig = 'default_model = "selected-team-model"\n';
const materializeBrokerAuthorityConfigFile: ProviderAdapter['materialize'] = input => ({
  v: 1,
  kind: 'configFile',
  nativeHome: true,
  env: materializeBrokerAuthoritySpawnEnv(input).env,
  files: [{ relativePath: 'config.toml', utf8: selectedTeamNativeConfig }],
});
const materializeNullBrokerAuthoritySpawnEnv: ProviderAdapter['materialize'] = () => ({
  v: 1,
  kind: 'spawnEnv',
  env: [{ name: 'BROKER_AUTHORITY', value: null, source: 'provider' }],
});

function lease(adapter: ProviderAdapter, protocol = 'openai-responses', credentialHeader?: string,
  connectedAccountLaunch?: typeof KIMI_CONNECTED_ACCOUNT_LAUNCH, reasoningEffortValues?: readonly string[],
  agent?: Readonly<{ pluginId: string; definition: NonNullable<typeof QWEN_MANIFEST.contributes.agents>[number] }>): PluginRuntimeRegistryLease {
  const agentId = agent?.definition.id ?? 'codex';
  const pluginId = agent?.pluginId ?? 'happier.agent.codex';
  const registry = {
    contributes: {
      agentDefinitionsById: new Map([[agentId, { definition: {
        id: agentId, kindVersion: 1,
        providerRequirements: agent?.definition.providerRequirements ?? {
          acceptsProtocols: [protocol], required: { streaming: true, toolRoundTrips: true },
          ...(reasoningEffortValues?.length ? { supportsReasoningEffort: true, reasoningEffortValues } : {}),
          credentialSupport: { supportsNoAuth: false, apiKeyTransports: [{
            protocol,
            destination: { kind: 'httpHeader', names: credentialHeader ? [credentialHeader] : 'anyValidated', formats: credentialHeader ? [credentialHeader === 'authorization' ? 'bearer' : 'raw'] : ['raw', 'bearer'] },
          }] },
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['BROKER_AUTHORITY'] },
          materialization: connectedAccountLaunch ? 'configFile' : 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: false,
        },
      }, identity: { pluginId, localId: agentId } }]]),
    },
    agentRuntimesByAgentId: new Map([[agentId, {
      pluginId, pluginVersion: '1', agentId, generation: '1',
      providerBinding: adapter, isCurrent: () => true,
      ...(connectedAccountLaunch ? { connectedAccountLaunch } : {}),
      retirementSignal: new AbortController().signal,
      createRuntime: vi.fn(),
    }]]),
  } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  return { registry, source: 'active', durableRevision: 1, release: async () => undefined };
}

const row = {
  selection: {
    kind: 'team_credential_provider_model' as const,
    resourceId: 'resource-1', teamId: 'team-1', expectedResourceRevision: 3,
    deliveryMode: 'brokered' as const,
    agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
  },
  descriptor: { id: 'gpt-5', name: 'GPT-5 Dynamic', description: 'Source-owned descriptor', contextWindowTokens: 131_072,
    capabilities: { toolRoundTrips: 'supported' as const } },
  application: {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    implementationIdentity: { pluginId: 'happier.provider.clipro', localId: 'clipro' },
    endpointTemplateId: 'responses', protocol: 'openai-responses',
  },
  sourceRevision: 'catalog:3', availability: 'available' as const,
  sourceFacts: ProviderModelBindingSourceV1Schema.parse({
    endpoint: { id: 'responses', protocol: 'openai-responses', capabilities: {
      streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported',
    } },
    credential: { kind: 'apiKey', required: true, slotId: 'apiKey', transports: [{ id: 'bearer',
      protocols: ['openai-responses'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] },
    compatibilityOverrides: [{ agentTargetKey: 'agent:happier.agent.codex/codex', protocol: 'openai-responses', status: 'verified',
      reason: 'Fixture contract', evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-20' } }],
  }),
} as const;

const authority = {
  payload: {
    v: 1 as const, grantId: 'grant-1', aud: 'happier-provider-broker-route-v1' as const,
    issuedAt: 1, expiresAt: 2, teamId: 'team-1', resourceId: 'resource-1',
    brokerPlacementFingerprint: 'c'.repeat(64),
    initiatorTokenEpoch: 0,
    sourceRevision: 'catalog:3',
    initiator: { accountId: 'account-1', machineId: 'worker-1', endpointId: 'a'.repeat(64) },
    target: { custodianAccountId: 'account-2', machineId: 'broker-1', endpointId: 'b'.repeat(64) },
    consumer: { kind: 'session' as const, sessionId: 'session-1' },
    application: row.application,
  },
  signature: { alg: 'ml-dsa-65' as const, keyId: 'home', valueBase64Url: 'A'.repeat(4412) },
};

describe('Session Team credential Provider binding', () => {
  afterEach(() => resetActiveAccountSettingsSnapshotForTests());

  it.each([
    { entry: 'Session', consumer: { kind: 'session', sessionId: 'session-1' }, nativeEfforts: ['low', 'medium', 'high'] },
    { entry: 'Qwen Session', consumer: { kind: 'session', sessionId: 'qwen-1' }, nativeEfforts: ['low', 'medium'] },
    { entry: 'guest Session', consumer: { kind: 'session', sessionId: 'guest-1' }, nativeEfforts: [] },
    { entry: 'Run', consumer: { kind: 'execution_run', executionRunId: 'run-1' }, nativeEfforts: ['low', 'medium', 'high'] },
    { entry: 'Workflow step', consumer: { kind: 'execution_run', executionRunId: 'step-run' }, nativeEfforts: ['low', 'medium', 'high'] },
  ] as const)('uses the owner’s default for a $entry and refuses unshared choices', async ({ entry, consumer, nativeEfforts }) => {
    vi.unstubAllGlobals();
    const protocol = 'anthropic';
    const qwenAgent = entry === 'Qwen Session' ? QWEN_MANIFEST.contributes.agents?.[0] : undefined;
    if (entry === 'Qwen Session' && !qwenAgent) throw new Error('Expected the Qwen Agent declaration');
    const agentTargetKey = qwenAgent ? `agent:${QWEN_MANIFEST.id}/${qwenAgent.id}` : row.application.agentTargetKey;
    let adapter: ProviderAdapter = { v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv };
    if (qwenAgent) {
      const activation = await createPluginTestkit({ manifest: QWEN_MANIFEST, module: { activate: activateQwen } });
      onTestFinished(() => activation.dispose());
      const registeredAdapter = activation.registration('agents', qwenAgent.id)?.providerBinding;
      if (!registeredAdapter) throw new Error('Expected the Qwen Provider adapter');
      adapter = registeredAdapter;
    }
    const application = { ...row.application, agentTargetKey, endpointTemplateId: 'messages', protocol };
    const descriptor = { ...row.descriptor, id: 'standin-1', capabilities: {
      ...row.descriptor.capabilities, reasoningControls: 'supported' as const,
    }, ...(nativeEfforts.length === 0 ? {} : { modelOptions: [{
      id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Reasoning effort', type: 'select' as const,
      currentValue: qwenAgent ? 'low' : 'high', options: nativeEfforts.map(value => ({ value, name: value })),
    }] }) };
    const occurrence = consumer.kind === 'execution_run' ? { executionRunOccurrenceId: 'occurrence-1' } : {};
    const payload = { ...authority.payload, application, consumer, ...occurrence };
    const signingKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(11)), secretKey: new Uint8Array(32).fill(11) };
    const selectedAuthority = { payload, signature: { ...authority.signature,
      valueBase64Url: Buffer.from(signMlDsa65(
        Buffer.from(createProviderBrokerRouteGrantSigningInputV1(payload)), signingKey.secretKey)).toString('base64url'),
    } };
    const policySnapshot = {
      resourceRevision: 3, sourceRevision: row.sourceRevision, application,
      source: TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection',
        connectionId: 'pc_source', connectionSecurityFingerprint: 'connection-security:v1:source', credentialSlotId: 'apiKey' }),
      policy: { allowedProtocolKinds: ['anthropic_messages' as const], allowedModelIds: [descriptor.id],
        reasoningEffort: { allowedValues: ['medium', 'low'], defaultValue: 'low' } },
      modelCatalog: { models: [descriptor, { id: 'standin-2' }],
        resolveModel: (id: string) => [descriptor.id, 'standin-2'].includes(id) ? { id } : null },
    };
    const forwarded: unknown[] = [];
    const access = {
      endpointUrl: () => 'http://127.0.0.1:1234',
      request: async (request: { body?: Uint8Array }) => {
        forwarded.push(JSON.parse(new TextDecoder().decode(request.body)));
        return { ok: true, status: 200, statusText: 'OK', headers: {}, body: null };
      },
    };
    const handler = createProviderBrokerRequestHandler({
      shareAdmission: plainShareAdmission(), createRequestId: () => 'request-1',
      authorizeModelCatalog: async () => ({ ok: true, requestPolicySnapshot: policySnapshot }),
      resolveRequestPolicy: async () => policySnapshot,
      admit: async admission => {
        expect(admission.authority.payload.initiator.accountId).toBe('account-1');
        expect(admission.authority.payload.target.custodianAccountId).toBe('account-2');
        return { ok: true, access, sourceMemberKey: 'member' };
      },
    });
    const requester = { authenticatedRemoteEndpointId: payload.initiator.endpointId,
      authority: selectedAuthority, expected: payload,
      streamLifetime: { acquireSource: async () => ({ access, sourceMemberKey: 'member' }),
        retire: async () => {}, close: async () => {} } };
    const capability = 'c'.repeat(64);
    const broker = await startProviderBrokerApplicationServer({ handler, localConsumer: {
      agentProtocol: protocol,
      authorize: headers => headers[MACHINE_HTTP_LOCAL_CAPABILITY_HEADER] === capability,
      request: request => handler({ context: requester, request }),
    } });
    onTestFinished(() => broker.close());
    const localOrigin = broker.localConsumerEndpointUrl!;
    const signal = new AbortController().signal;
    const opened = await openExactSessionTeamCredentialProviderBinding({
      consumer, machineId: payload.initiator.machineId, agentId: qwenAgent?.id ?? 'codex',
      selection: { ...row.selection, agentTargetKey, modelId: descriptor.id, descriptor, application, sourceRevision: row.sourceRevision,
        sourceFacts: { ...row.sourceFacts, endpoint: { ...row.sourceFacts.endpoint, id: application.endpointTemplateId, protocol },
          compatibilityOverrides: row.sourceFacts.compatibilityOverrides!.map(override => ({ ...override, agentTargetKey, protocol })) },
        brokerMachineId: payload.target.machineId },
      lease: lease(adapter, protocol, undefined, undefined, nativeEfforts, qwenAgent ? { pluginId: QWEN_MANIFEST.id, definition: qwenAgent } : undefined),
      materializationBaseDir: '/tmp/happier-team-effort-test', signal,
      openBroker: async () => ({ ok: true, authority: selectedAuthority, target: {
        custodianAccountId: payload.target.custodianAccountId, brokerMachineId: payload.target.machineId,
        endpointId: payload.target.endpointId, endpointRevision: 1, endpoint: { endpointId: payload.target.endpointId },
      } }),
      openTunnel: async () => ({ localPort: Number(new URL(localOrigin).port), localCapability: capability,
        observedPath: 'direct', retire: async () => {}, close: async () => {} }),
      ...(entry === 'guest Session' ? { exposeEndpoint: async () => ({
        endpointUrl: localOrigin, cleanup: async () => {},
      }) } : {}),
    });
    try {
      const unset = { value: null, updatedAtMs: 1 };
      if (qwenAgent) {
        expect(opened.providerBinding.model.modelOptions?.[0]?.options?.map(option => option.value)).toEqual(['low', 'medium']);
      }
      const send = async (choice?: string, model?: string, path = '/v1/messages?beta=true') => {
        const configuration = projectNativeAgentProviderBindingConfiguration({
          mode: unset, model: unset, permissionIntent: unset, options: choice === undefined ? {}
            : { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: choice, updatedAtMs: 1 } },
        }, opened.providerBinding);
        const effort = configuration.options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
        const body = qwenAgent || nativeEfforts.length === 0
          ? { thinking: { type: 'enabled', budget_tokens: 32000 },
            ...(effort === undefined ? {} : { output_config: { effort } }) }
          : { thinking: { type: 'adaptive', display: 'omitted' }, output_config: { effort: effort ?? 'high' } };
        return fetch(new URL(path, opened.providerBinding.upstream.normalizedUrl!), {
          method: 'POST', headers: { [MACHINE_HTTP_LOCAL_CAPABILITY_HEADER]: capability, 'content-type': 'application/json' },
          body: JSON.stringify({ model: model ?? configuration.model.value, max_tokens: 32000, ...body }),
        });
      };
      expect((await send()).ok).toBe(true);
      expect((await send('medium')).ok).toBe(true);
      expect((await send('low')).ok).toBe(true);
      expect(forwarded).toEqual(['low', 'medium', 'low'].map(effort => expect.objectContaining({
        model: descriptor.id, max_tokens: 32000, output_config: { effort },
        thinking: qwenAgent || nativeEfforts.length === 0 ? { type: 'enabled', budget_tokens: 32000 } : { type: 'adaptive', display: 'omitted' },
      })));
      for (const [response, reason] of [
        [await send('high'), 'reasoning_effort_not_allowed'],
        [await send(undefined, 'standin-2'), 'model_not_allowed'],
        [await send(undefined, descriptor.id, '/v1/chat/completions'), 'route_not_allowed'],
      ] as const) {
        expect([response.status, response.headers.get(PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER)]).toEqual([403, reason]);
      }
      expect(forwarded).toHaveLength(3);
    } finally { await opened.cleanup(); }
  });

  it('sends and reports the selected effort for a shared Muse model on Claude across turns and resume', async () => {
    vi.unstubAllGlobals();
    const protocol = 'anthropic';
    const modelId = 'muse-spark-1.2';
    const definition = CLAUDE_MANIFEST.contributes.agents?.[0];
    if (!definition) throw new Error('Missing Claude Agent declaration');
    const pluginId = CLAUDE_MANIFEST.id;
    const agentTargetKey = `agent:${pluginId}/${definition.id}`;
    const activation = await createPluginTestkit({ manifest: CLAUDE_MANIFEST, module: { activate: activateClaude } });
    onTestFinished(() => activation.dispose());
    const adapter = activation.registration('agents', definition.id)?.providerBinding;
    if (!adapter) throw new Error('Missing Claude Provider adapter');
    const selection = { ...row.selection, agentTargetKey, modelId };
    const application = { ...row.application, agentTargetKey, endpointTemplateId: 'messages', protocol };
    const descriptor = { ...row.descriptor, id: modelId, name: 'Muse Spark 1.2',
      capabilities: { ...row.descriptor.capabilities, reasoningControls: 'supported' as const },
      modelOptions: [{
        id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Reasoning effort', type: 'select' as const,
        currentValue: 'xhigh', options: ['low', 'medium', 'high', 'xhigh'].map(value => ({ value, name: value })),
      }],
    };
    const sourceFacts = ProviderModelBindingSourceV1Schema.parse({
      endpoint: { ...row.sourceFacts.endpoint, id: 'messages', protocol },
      credential: { kind: 'apiKey', required: true, slotId: 'apiKey', transports: [{
        id: 'api-key', protocols: [protocol], uses: ['runtime'],
        destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
      }] },
      compatibilityOverrides: row.sourceFacts.compatibilityOverrides?.map(override => ({ ...override, agentTargetKey, protocol })),
    });
    const payload = { ...authority.payload, application };
    const signingKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(11)), secretKey: new Uint8Array(32).fill(11) };
    const selectedAuthority = { payload, signature: { ...authority.signature,
      valueBase64Url: Buffer.from(signMlDsa65(
        Buffer.from(createProviderBrokerRouteGrantSigningInputV1(payload)), signingKey.secretKey)).toString('base64url'),
    } };
    const policySnapshot = {
      resourceRevision: 3, sourceRevision: row.sourceRevision, application,
      source: TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection',
        connectionId: 'pc_muse', connectionSecurityFingerprint: 'connection-security:v1:muse', credentialSlotId: 'apiKey' }),
      policy: { allowedProtocolKinds: ['anthropic_messages' as const], allowedModelIds: [modelId], reasoningEffort: null },
      modelCatalog: { models: [descriptor], resolveModel: (id: string) => id === modelId ? descriptor : null },
    };
    const forwarded: unknown[] = [];
    const access = {
      endpointUrl: () => 'http://127.0.0.1:1234',
      request: async (request: { body?: Uint8Array }) => {
        forwarded.push(JSON.parse(new TextDecoder().decode(request.body)));
        return { ok: true, status: 200, statusText: 'OK', headers: {}, body: null };
      },
    };
    const handler = createProviderBrokerRequestHandler({
      shareAdmission: plainShareAdmission(), createRequestId: () => 'request-1',
      authorizeModelCatalog: async () => ({ ok: true, requestPolicySnapshot: policySnapshot }),
      resolveRequestPolicy: async () => policySnapshot,
      admit: async () => ({ ok: true, access, sourceMemberKey: 'member' }),
    });
    const requester = { authenticatedRemoteEndpointId: payload.initiator.endpointId,
      authority: selectedAuthority, expected: payload,
      streamLifetime: { acquireSource: async () => ({ access, sourceMemberKey: 'member' }),
        retire: async () => {}, close: async () => {} } };
    const capability = 'c'.repeat(64);
    const broker = await startProviderBrokerApplicationServer({ handler, localConsumer: {
      agentProtocol: protocol,
      authorize: headers => headers[MACHINE_HTTP_LOCAL_CAPABILITY_HEADER] === capability
        || headers.authorization === `Bearer ${capability}` || headers['x-api-key'] === capability,
      request: request => handler({ context: requester, request }),
    } });
    onTestFinished(() => broker.close());
    const sessionId = payload.consumer.sessionId;
    const providerSessionId = 'claude-shared-muse-checkpoint';
    const cwd = '/tmp/happier-team-effort-test';
    const stored = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({
      flavor: 'claude',
      sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 1, currentModelId: modelId, availableModels: [descriptor] },
      sessionConfigOptionOverridesV1: { v: 1, updatedAt: 2, overrides: { reasoning_effort: { value: 'low', updatedAt: 2 } } },
    }) });
    onTestFinished(() => stored.close());
    const open = async (kind: 'create' | 'resume') => {
      const signal = new AbortController().signal;
      const admitted = await openSessionTeamCredentialProviderBinding({
        consumer: payload.consumer, machineId: payload.initiator.machineId, agentId: definition.id, agentTargetKey, modelId,
        binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: row.selection.resourceId,
          teamId: row.selection.teamId, expectedResourceRevision: row.selection.expectedResourceRevision, deliveryMode: 'brokered' },
        lease: lease(adapter, protocol, undefined, undefined, undefined, { pluginId, definition }),
        materializationBaseDir: cwd, signal,
        readCatalog: async () => [{ ...row, selection, descriptor, application, sourceFacts }],
        openBroker: async () => ({ ok: true, authority: selectedAuthority, target: {
          custodianAccountId: payload.target.custodianAccountId, brokerMachineId: payload.target.machineId,
          endpointId: payload.target.endpointId, endpointRevision: 1, endpoint: { endpointId: payload.target.endpointId },
        } }),
        openTunnel: async () => ({ localPort: Number(new URL(broker.localConsumerEndpointUrl!).port), localCapability: capability,
          observedPath: 'direct', retire: async () => {}, close: async () => {} }),
      });
      if (!admitted) throw new Error('Missing the admitted shared model');
      onTestFinished(() => admitted.cleanup());
      const configuration = projectNativeAgentProviderBindingConfiguration(projectAgentSessionConfigurationFromMetadataSnapshot({
        metadata: stored.getMetadataSnapshot(), modelSelection: { source: 'team_resource', ...selection },
        providerModelOptions: admitted.providerBinding.model.modelOptions,
        mode: { value: null, updatedAtMs: 0 }, model: { value: modelId, updatedAtMs: 1 },
        permissionIntent: { value: 'default', updatedAtMs: 0 },
      }), admitted.providerBinding);
      const values = Object.fromEntries(admitted.environmentOverlay.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]]));
      const unset = admitted.environmentOverlay.filter(entry => entry.value === null).map(entry => entry.name);
      const sdk = createSdkExecFixture();
      const host = createTerminalHostFixture();
      const boundary = createPluginContextFixture(host.service, createEventsFixture().service);
      const publications = createNativeAgentSessionPublications({
        agentId: definition.id, session: null, signal, isCurrent: () => true, supportsInFlightSteer: false,
      });
      // The process stand-in reads the actual launch arguments and environment.
      let processFailure: unknown;
      const exec = createDetachedClaudeExec(sdk, async value => {
        if (!value || typeof value !== 'object' || Reflect.get(value, 'type') !== 'user') return;
        try {
          const { args = [], env } = launch.mock.lastCall![0].launch;
          const readArg = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
          const model = readArg('--model');
          const effort = readArg('--effort');
          const endpoint = new URL(env?.ANTHROPIC_BASE_URL ?? '');
          expect(endpoint.origin).toBe(broker.localConsumerEndpointUrl);
          const headers = new Headers({ 'content-type': 'application/json' });
          if (env?.ANTHROPIC_AUTH_TOKEN) headers.set('authorization', `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`);
          if (env?.ANTHROPIC_API_KEY) headers.set('x-api-key', env.ANTHROPIC_API_KEY);
          const response = await fetch(new URL('v1/messages', endpoint), {
            method: 'POST', headers,
            body: JSON.stringify({ model, max_tokens: 32, ...(effort ? { output_config: { effort } } : {}) }),
          });
          expect(response.status).toBe(200);
          const index = forwarded.length;
          await sdk.emit({ type: 'system', subtype: 'init', session_id: providerSessionId, model });
          await sdk.emit({ type: 'assistant', uuid: `assistant-${index}`, session_id: providerSessionId,
            message: { id: `message-${index}`, role: 'assistant', model, content: [{ type: 'text', text: 'Ready' }] } });
          await sdk.emit({ type: 'result', uuid: `result-${index}`, subtype: 'success', is_error: false,
            session_id: providerSessionId, result: 'Ready' });
        } catch (error) {
          processFailure = error;
          throw error;
        }
      });
      const launch = vi.spyOn(exec.clients, 'spawn');
      const runtime = createClaudeAgentRuntime({ plugin: { id: pluginId, version: '0.0.0' }, agent: { id: definition.id }, signal });
      const native = await runtime.sessions.open({
        ...(kind === 'resume' ? { kind, providerSessionId } : { kind }), sessionId, cwd,
        configuration, providerBinding: admitted.providerBinding, launchEnvironment: { values, unset },
      }, {
        signal, services: { exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage },
        session: { id: sessionId, services: { ...publications.services, features: boundary.features,
          terminalHost: host.service, sessionHooks: boundary.agentRuntime.sessionHooks, transcripts: boundary.agentRuntime.transcripts,
          accountUsage: boundary.agentRuntime.accountUsage, workflowActivity: boundary.sessions.current.workflowActivity } },
        workState: { publisher: () => ({ publish: async () => undefined }) },
      } as unknown as AgentSessionRuntimeContext);
      const publisher = createSessionRuntimeModelsPublisher({ agentId: definition.id, session: stored, source: publications.modelsSource });
      const completed: string[] = [];
      native.watch(event => { if (event.kind === 'turn-complete') completed.push(event.turnId); });
      const turn = async (turnId: string) => {
        await expect(native.send({ inputIds: [turnId], input: { text: turnId },
          delivery: { kind: 'newTurn', turnId } })).resolves.toMatchObject({ status: 'admitted' });
        await vi.waitFor(() => {
          if (processFailure) throw processFailure;
          expect(completed).toContain(turnId);
        });
        await publisher.flush();
        return projectSessionObservedControlsV1(stored.getMetadataSnapshot())?.model;
      };
      return { native, launch, turn, configuration, binding: admitted.providerBinding, async stop() {
        publisher.dispose();
        await native.dispose('session_closed');
        publications.dispose();
        await admitted.cleanup();
      } };
    };
    const first = await open('create');
    let observed;
    let changed;
    try {
      observed = await first.turn('first-turn');
      const update = applyNativeAgentConfigurationUpdate(first.configuration, {
        configOption: { id: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'medium' },
      }, undefined, first.binding);
      await expect(first.native.updateConfiguration!(update.request)).resolves.toMatchObject({ status: 'deferred' });
      await stored.updateMetadata(metadata => ({ ...metadata, sessionConfigOptionOverridesV1: {
        v: 1, updatedAt: update.snapshot.options.reasoning_effort!.updatedAtMs,
        overrides: { reasoning_effort: { value: 'medium', updatedAt: update.snapshot.options.reasoning_effort!.updatedAtMs } },
      } }));
      changed = await first.turn('changed-turn');
    } finally { await first.stop(); }
    const resumed = await open('resume');
    try {
      const resumedObservation = await resumed.turn('resumed-turn');
      expect(resumed.launch.mock.lastCall?.[0].launch.args).toEqual(expect.arrayContaining(['--resume', providerSessionId]));
      expect(forwarded).toEqual(['low', 'medium', 'medium'].map(effort => ({
        model: modelId, max_tokens: 32, output_config: { effort },
      })));
      expect([observed, changed, resumedObservation]).toEqual(['low', 'medium', 'medium'].map(reasoningEffort => ({
        id: modelId, reasoningEffort,
      })));
    } finally { await resumed.stop(); }
  });

  it.each([
    { kind: 'session', sessionId: 'session-1' },
    { kind: 'execution_run', executionRunId: 'run-1' },
  ] as const)('reports an unavailable broker for a $kind without a local carrier', async consumer => {
    await expect(openSessionTeamCredentialProviderBinding({
      consumer, machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: row.selection.resourceId,
        teamId: row.selection.teamId, expectedResourceRevision: row.selection.expectedResourceRevision, deliveryMode: 'brokered' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-missing-carrier', signal: new AbortController().signal,
      readCatalog: async () => [row],
    })).rejects.toMatchObject({
      code: 'broker_unavailable',
      failureCause: { code: 'broker_unavailable', actionCause: {
        phase: 'providers.team_credential.tunnel_start', errorCode: 'native_runtime_absent',
      } },
    });
  });

  it.each([
    { relayUrls: ['https://relay.home.example/'], nativeCode: 'transport_timeout', errorCode: 'machines_unreachable' },
    { relayUrls: undefined, nativeCode: 'home-unreachable', errorCode: 'machines_unreachable_no_relay' },
    { relayUrls: undefined, nativeCode: 'endpoint-identity-mismatch', errorCode: null },
  ])('names $errorCode when the broker the Home just reached answers this computer with $nativeCode', async ({ relayUrls, nativeCode, errorCode }) => {
    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-unreachable', signal: new AbortController().signal,
      openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
        brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1,
        endpoint: { endpointId: 'b'.repeat(64), ...(relayUrls ? { relayUrls } : {}) } } }),
      openTunnel: async () => { throw new IrohNativeOperationError(nativeCode, 'native dial failed'); },
    })).rejects.toMatchObject({
      code: 'broker_unavailable',
      failureCause: { actionCause: { phase: 'providers.team_credential.tunnel_start', errorCode, nativeErrorCode: nativeCode } },
    });
  });

  it.each([
    { modelId: 'Vendor/Café', raw: 'Vendor/Café', encoded: undefined },
    { modelId: 'Vendor/模型', raw: undefined, encoded: encodeURIComponent('Vendor/模型') },
  ])('sends the selected model $modelId on real loopback Fetch with the compatible private header', async ({ modelId, raw, encoded }) => {
    vi.unstubAllGlobals();
    let requestUrl: string | undefined;
    let rawModelId: string | string[] | undefined;
    let encodedModelId: string | string[] | undefined;
    const listener = createServer((request, response) => {
      requestUrl = request.url;
      rawModelId = request.headers['x-happier-provider-model-id'];
      encodedModelId = request.headers['x-happier-provider-model-id-utf8'];
      response.writeHead(204, { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' }).end();
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback broker listener');

    let opened: Awaited<ReturnType<typeof openExactSessionTeamCredentialProviderBinding>> | undefined;
    try {
      await expect(openExactSessionTeamCredentialProviderBinding({
        sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
        selection: { ...row.selection, modelId, descriptor: { ...row.descriptor, id: modelId }, application: row.application,
          sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
        lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
        materializationBaseDir: '/tmp/happier-team-unicode-model', signal: new AbortController().signal,
        openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
          brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
        openTunnel: async () => ({ localPort: address.port, localCapability: 'c'.repeat(64), observedPath: 'direct',
          retire: async () => undefined, close: async () => undefined }),
      }).then(binding => { opened = binding; return binding; })).resolves.toMatchObject({
        providerBinding: { upstream: { normalizedUrl: `http://127.0.0.1:${address.port}/v1` } },
      });
      expect(requestUrl).toBe(PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH);
      expect(rawModelId).toBe(raw);
      expect(encodedModelId).toBe(encoded);
    } finally {
      await opened?.cleanup();
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
  });

  it.each(['authorization', 'x-api-key', 'x-goog-api-key'])('delivers a Team broker capability through the worker declared %s transport across owner and member Accounts', async header => {
    const worker = lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv,
      materialize(input) {
        expect(input.credential).toMatchObject({ kind: 'apiKey', transport: {
          destination: { kind: 'httpHeader', name: header, format: header === 'authorization' ? 'bearer' : 'raw' },
        } });
        return materializeBrokerAuthoritySpawnEnv(input);
      } }, 'openai-responses', header);
    const opened = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: worker, materializationBaseDir: '/tmp/happier-team-bearer', signal: new AbortController().signal,
      openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
        brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay',
        retire: async () => undefined, close: async () => undefined }),
    });
    try {
      expect(opened.environmentOverlay).toContainEqual({ name: 'BROKER_AUTHORITY', value: 'c'.repeat(64), source: 'provider' });
      expect(opened.additionalRedactionValues).toContain('c'.repeat(64));
    } finally { await opened.cleanup(); }
  });

  it.each(['session', 'execution_run'] as const)('uses the admitted requester at the borrowed broker after rotating a %s pool', async kind => {
    vi.unstubAllGlobals();
    const consumer = kind === 'session' ? authority.payload.consumer
      : { kind: 'execution_run' as const, executionRunId: 'detached-run' };
    const pool = { ...authority, payload: { ...authority.payload, consumer, connectedPool: true as const,
      ...(kind === 'execution_run' ? { executionRunOccurrenceId: 'run-occurrence' } : {}) } };
    const poolMachine = { custodianAccountId: 'account-2', brokerMachineId: 'broker-1',
      endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } };
    const upstreamMachine = { custodianAccountId: 'upstream-owner', brokerMachineId: 'upstream-broker',
      endpointId: 'd'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'd'.repeat(64) } };
    const disposition = { borrowed: false, allowed: false };
    const observations: string[] = [];
    const poolReceipt = 'opaque-admitted-request';
    const poolServer = createServer((request, response) => {
      if (request.url === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
        response.writeHead(204, { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' }).end();
        return;
      }
      if (!disposition.borrowed) {
        response.writeHead(200).end('owned output');
        return;
      }
      response.writeHead(204, { 'x-happier-provider-broker-pool-usage-event': poolReceipt }).end();
    });
    const upstreamServer = createServer((request, response) => {
      expect(request.url).toBe('/v1/responses');
      expect(request.headers.authorization).toBeUndefined();
      observations.push('provider');
      response.writeHead(200).end('borrowed output');
    });
    for (const server of [poolServer, upstreamServer]) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      onTestFinished(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
    }
    const recorded: unknown[] = [];
    const worker = await openSessionTeamCredentialProviderBinding({
      consumer, machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'brokered' },
      readCatalog: async () => [row], beginBrokerRequest: () => denial => { recorded.push(denial); },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv },
        'openai-responses', 'authorization'),
      materializationBaseDir: '/tmp/happier-team-borrowed-pool', signal: new AbortController().signal,
      async openBroker(request) {
        if (!request.poolMember) return { ok: true, authority: pool, target: poolMachine };
        expect(request.poolMember).toEqual({ authority: pool, usageEventId: poolReceipt });
        expect(request.consumer).toEqual(consumer);
        expect(request.initiatorMachineId).toBe('worker-1');
        observations.push(`Home:${pool.payload.initiator.accountId}`);
        if (!disposition.allowed) return { ok: false, reasonCode: 'access_removed' };
        const upstream = { ...pool, payload: {
          ...authority.payload, consumer, teamId: 'upstream-team', resourceId: 'upstream-resource',
          ...('executionRunOccurrenceId' in pool.payload ? { executionRunOccurrenceId: pool.payload.executionRunOccurrenceId } : {}),
          target: { custodianAccountId: upstreamMachine.custodianAccountId,
            machineId: upstreamMachine.brokerMachineId, endpointId: upstreamMachine.endpointId },
          poolRequest: { resourceId: pool.payload.resourceId, usageEventId: poolReceipt, modelId: 'gpt-5', turnId: null },
        } };
        return { ok: true, authority: upstream, target: upstreamMachine };
      },
      async openTunnel({ brokerOpen }) {
        const upstream = brokerOpen.target.brokerMachineId === 'upstream-broker';
        if (upstream) observations.push(`carrier:${brokerOpen.authority.payload.initiator.accountId}`);
        const address = (upstream ? upstreamServer : poolServer).address();
        if (!address || typeof address === 'string') throw new Error('test broker is not listening');
        return { localPort: address.port, localCapability: 'carrier-capability', observedPath: 'direct',
          retire: async () => {}, close: async () => {} };
      },
    });
    if (!worker) throw new Error('Expected the pool binding');
    const agentCredential = worker.environmentOverlay.find(entry => entry.name === 'BROKER_AUTHORITY')?.value;
    const endpointUrl = worker.providerBinding.upstream.normalizedUrl;
    const send = async () => await fetch(`${endpointUrl}/responses`, {
      method: 'POST', headers: { authorization: `Bearer ${agentCredential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', input: 'hello' }),
    });
    try {
      expect(await (await send()).text()).toBe('owned output');
      disposition.borrowed = true;
      const denial = await send();
      expect(denial.status).toBe(400);
      expect(denial.headers.get(PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER)).toBe('access_removed');
      expect(denial.headers.get('x-happier-provider-broker-pool-usage-event')).toBeNull();
      const body = await denial.text();
      expect(body).not.toMatch(/upstream-(resource|team|owner)/u);
      // The person reads why from this record, never from the Agent's own wording.
      expect(recorded).toEqual([null, { v: 1, resourceId: 'resource-1', reasonCode: 'access_removed' }]);
      expect(observations).toEqual(['Home:account-1']);
      disposition.allowed = true;
      expect(await (await send()).text()).toBe('borrowed output');
      expect(observations).toEqual(['Home:account-1', 'Home:account-1', 'carrier:account-1', 'provider']);
    } finally { await worker.cleanup(); }
  });

  it('materializes the broker path at the placed Agent endpoint and releases that exposure with the binding', async () => {
    const diagnostic = vi.spyOn(materializationLogger, 'infoFile').mockImplementation(() => {});
    onTestFinished(() => diagnostic.mockRestore());
    let materializedUrl: string | undefined;
    let controllerUrl: string | undefined;
    let exposureClosed = false;
    const exposeEndpoint = async ({ endpointUrl }: { endpointUrl: string }) => {
      controllerUrl = endpointUrl;
      return { endpointUrl: 'http://127.0.0.1:43210', cleanup: async () => { exposureClosed = true; } };
    };
    const opened = await observeConnectedServiceMaterializationPhase(
      { agentId: 'codex', materializationKey: 'session-1' },
      'credential_binding_resolution',
      () => openExactSessionTeamCredentialProviderBinding({
        sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
        selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
          sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
        lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize(input) {
          materializedUrl = input.binding.endpoint.normalizedUrl;
          return materializeBrokerAuthoritySpawnEnv(input);
        } }),
        materializationBaseDir: '/tmp/happier-team-target', signal: new AbortController().signal,
        exposeEndpoint,
        openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
          brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
        openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay',
          retire: async () => undefined, close: async () => undefined }),
      }),
    );
    try {
      expect(controllerUrl).toBe('http://127.0.0.1:43123');
      expect(materializedUrl).toBe('http://127.0.0.1:43210/v1');
      expect(opened.providerBinding.upstream.normalizedUrl).toBe(materializedUrl);
      expect(opened.environmentOverlay).toContainEqual({ name: 'BROKER_AUTHORITY', value: 'c'.repeat(64), source: 'provider' });
      const records = diagnostic.mock.calls.map(([, fields]) => fields as Record<string, unknown>);
      const root = records.find(record => record.phase === 'credential_binding_resolution' && record.status === 'started');
      const spans = records.filter(record => record.parentPhaseId === root?.phaseId);
      const phases = ['broker_carrier_open', 'broker_endpoint_resolve', 'broker_consumer_endpoint_expose', 'broker_agent_materialize'];
      for (const phase of phases) {
        expect(spans).toContainEqual(expect.objectContaining({ phase, status: 'started' }));
        expect(spans).toContainEqual(expect.objectContaining({ phase, status: 'completed' }));
      }
      expect(JSON.stringify(records)).not.toMatch(/127\.0\.0\.1|c{64}|A{86}/);
    } finally { await opened.cleanup(); }
    expect(exposureClosed).toBe(true);
  });

  it('overlaps broker_endpoint_resolve and broker_consumer_endpoint_expose in one wave and cleans up exposure on endpoint failure', async () => {
    vi.unstubAllGlobals();
    const bothStarted = Promise.withResolvers<void>();
    let endpointStarted = false;
    let exposeStarted = false;
    let exposureClosed = false;
    let exposeAborted = false;
    const server = createServer((req, res) => {
      if (req.url === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
        endpointStarted = true;
        if (exposeStarted) bothStarted.resolve();
        void Promise.race([
          bothStarted.promise,
          new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Phases ran sequentially')), 250)),
        ]).then(() => {
          res.writeHead(204, { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' });
          res.end();
        }, () => {
          res.writeHead(500);
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
    const port = (server.address() as { port: number }).port;
    const opened = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-target', signal: new AbortController().signal,
      exposeEndpoint: async ({ endpointUrl }) => {
        expect(endpointUrl).toBe(`http://127.0.0.1:${port}`);
        exposeStarted = true;
        if (endpointStarted) bothStarted.resolve();
        await Promise.race([
          bothStarted.promise,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Phases ran sequentially')), 250)),
        ]);
        return { endpointUrl: 'http://127.0.0.1:43211', cleanup: async () => { exposureClosed = true; } };
      },
      openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
        brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: port, localCapability: 'c'.repeat(64), observedPath: 'relay',
        retire: async () => undefined, close: async () => undefined }),
    });
    try {
      expect(opened.providerBinding.upstream.normalizedUrl).toBe('http://127.0.0.1:43211/v1');
    } finally { await opened.cleanup(); }
    expect(exposureClosed).toBe(true);

    // Endpoint failure aborts in-flight exposure and preserves the endpoint refusal.
    const failingServer = createServer((_req, res) => {
      res.writeHead(403, { [PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER]: 'model_not_allowed' });
      res.end();
    });
    await new Promise<void>(resolve => failingServer.listen(0, '127.0.0.1', resolve));
    onTestFinished(async () => { await new Promise<void>(resolve => failingServer.close(() => resolve())); });
    const failingPort = (failingServer.address() as { port: number }).port;
    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-target', signal: new AbortController().signal,
      exposeEndpoint: async ({ signal }) => await new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { exposeAborted = true; reject(signal.reason); }, { once: true });
      }),
      openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
        brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: failingPort, localCapability: 'c'.repeat(64), observedPath: 'relay',
        retire: async () => undefined, close: async () => undefined }),
    })).rejects.toMatchObject({ code: 'model_not_allowed' });
    expect(exposeAborted).toBe(true);
  });

  it.each(['local refusal', 'caller cancellation'] as const)('preserves %s during Agent endpoint setup', async scenario => {
    vi.unstubAllGlobals();
    const cancellation = new AbortController();
    const cancellationReason = new Error('Caller cancelled');
    const endpointStarted = Promise.withResolvers<void>();
    const server = createServer(() => { endpointStarted.resolve(); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    });
    const { port } = server.address() as { port: number };
    const refused = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-target', signal: cancellation.signal,
      exposeEndpoint: async ({ signal }) => {
        await endpointStarted.promise;
        if (scenario === 'caller cancellation') {
          cancellation.abort(cancellationReason);
          signal.throwIfAborted();
        }
        // The local endpoint owner reports a lower-level step.
        throw Object.assign(new Error('no route into the container'), { failureCause: {
          phase: 'providers.runtime_start', errorClass: 'Error', errorCode: 'ECONNREFUSED', httpStatus: null } });
      },
      openBroker: async () => ({ ok: true, authority, target: { custodianAccountId: 'account-2',
        brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: port, localCapability: 'c'.repeat(64), observedPath: 'relay',
        retire: async () => undefined, close: async () => undefined }),
    }).then(() => null, (error: unknown) => error);
    if (scenario === 'caller cancellation') {
      expect(refused).toBe(cancellationReason);
    } else {
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refused });
      expect(issue).toMatchObject({ code: 'provider_endpoint_unavailable', failureCause: { actionCause: {
        phase: 'providers.team_credential.consumer_endpoint', errorCode: 'ECONNREFUSED' } } });
    }
  });

  it.each(['brokered', 'direct', 'vendor-native'] as const)('admits an experimental Team pairing without anyone confirming (%s)', async deliveryMode => {
    const sourceFacts = { ...row.sourceFacts, compatibilityOverrides: row.sourceFacts.compatibilityOverrides!.map(override => ({
      ...override, status: 'experimental' as const,
    })) };
    const workerLease = lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeEmptySpawnEnv });
    const { compatibility: unconfirmed } = await resolveTeamCredentialModelCompatibility({ lease: workerLease, agentId: 'codex',
      model: { ...row, sourceFacts, deliveryMode } });
    expect(unconfirmed).toMatchObject({ result: { status: 'experimental' }, confirmed: true });
  });

  it('reuses the installed native placeholder without a controller catalog and awaits local release', async () => {
    const credentialTransport = row.sourceFacts.credential?.transports[0];
    if (!credentialTransport) throw new Error('Expected the native credential transport');
    const nativeDelivery = { managedId: 'managed-1', controllerInstallationId: 'controller-installation',
      guestInstallationId: 'guest-installation', bindingKey: 'binding-native', placeholderRef: 'placeholder-ref',
      sourceRevision: row.sourceRevision, providerTicket: 't'.repeat(43) };
    const offered = { ...row, selection: { ...row.selection, deliveryMode: 'vendor-native' as const },
      nativeSource: { providerTicket: nativeDelivery.providerTicket } };
    let currentModel: TeamCredentialProviderModelCatalogEntryV1 = offered;
    const placeholder = 'binding-placeholder';
    const publicHeaders = { 'http-referer': 'https://happier.dev', 'x-title': 'Happier' };
    let released = false;
    const open = () => openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: row.selection.resourceId,
        expectedResourceRevision: 3, deliveryMode: 'vendor-native', nativeDelivery },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareConfigFile, materialize: input => {
        expect(input.binding.endpoint.publicHeaders).toEqual(publicHeaders);
        return materializeBrokerAuthorityConfigFile(input);
      } }, 'openai-responses', undefined, KIMI_CONNECTED_ACCOUNT_LAUNCH),
      materializationBaseDir: '/tmp/happier-team-native', signal: new AbortController().signal,
      readCatalog: async () => { throw new Error('Installed native use must not reread the controller catalog'); },
      openVendorNative: async () => ({ model: currentModel, endpoint: { endpointTemplateId: row.application.endpointTemplateId,
        normalizedUrl: 'https://gateway.example.test/v1', protocol: row.application.protocol, publicHeaders },
        credentialTransport, placeholder,
        cleanup: async () => { await Promise.resolve(); released = true; } }),
      openBroker: async () => { throw new Error('Native cannot acquire broker authority'); },
      openTeamDirect: async () => { throw new Error('Native cannot resolve company plaintext'); },
    });
    const opened = await open();
    expect(opened?.providerBinding.upstream?.normalizedUrl).toBe('https://gateway.example.test/v1');
    expect(opened?.environmentOverlay).toEqual(expect.arrayContaining([
      { name: 'BROKER_AUTHORITY', value: placeholder, source: 'provider' },
      expect.objectContaining({ name: 'KIMI_CODE_HOME', source: 'provider' }),
    ]));
    expect(opened?.memberNativeConfig).toEqual([{ relativePath: 'config.toml',
      contentBase64: Buffer.from(selectedTeamNativeConfig).toString('base64') }]);
    await opened?.cleanup();
    expect(released).toBe(true);
    for (const substituted of [
      { ...offered, selection: { ...offered.selection, resourceId: 'another-resource' } },
      { ...offered, sourceRevision: 'changed-source' },
      { ...offered, nativeSource: { providerTicket: 'x'.repeat(43) } },
    ]) {
      currentModel = substituted;
      released = false;
      await expect(open()).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
      expect(released).toBe(true);
    }
  });

  it.each(['vendor-native', 'future-route'])('refuses an unsupported %s route without opening a broker or direct material', async deliveryMode => {
    const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: row.selection.resourceId,
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const };
    const offered = { ...row, selection: { ...row.selection } };
    // Exercise an untrusted/future route at the catalog/intent ingress boundary.
    Reflect.set(binding, 'deliveryMode', deliveryMode);
    Reflect.set(offered.selection, 'deliveryMode', deliveryMode);
    let brokerOpens = 0;
    let directOpens = 0;
    const open = openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId, binding,
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeEmptySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-unsupported-route', signal: new AbortController().signal,
      readCatalog: async () => [offered],
      openBroker: async () => { brokerOpens++; return { ok: false, reasonCode: 'broker_unavailable' }; },
      openTunnel: async () => { throw new Error('Unsupported delivery cannot open a tunnel'); },
      openTeamDirect: async () => { directOpens++; return { ok: false, reason: 'temporarily_unavailable' }; },
    });
    await expect(open).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
    expect(brokerOpens).toBe(0);
    expect(directOpens).toBe(0);
  });

  it.each(ProviderBrokerAdmissionFailureCodeV1Schema.options)('retains exact broker-open refusal %s as a typed launch error', async code => {
    const refused = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeEmptySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-broker-refusal', signal: new AbortController().signal,
      openBroker: async () => ProviderBrokerOpenResponseV1Schema.parse({ ok: false, reasonCode: code,
        failureCause: projectActionFailureCauseV1(Object.assign(new TypeError('Bearer private-fixture'), { code: 'ECONNREFUSED' })) }),
      openTunnel: async () => { throw new Error('Refused broker must not open tunnel'); },
    }).then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionTeamCredentialLaunchUnavailableError);
    expect(refused).toMatchObject({ code, failureCause: { code, phase: 'authentication',
      actionCause: { errorClass: 'TypeError', errorCode: 'ECONNREFUSED' } } });
    expect(JSON.stringify(refused)).not.toContain('private-fixture');
  });

  it('preserves the Team policy refusal in the terminal projection of a standalone detached Run', async () => {
    const consumer = { kind: 'execution_run', executionRunId: 'standalone-run' } as const;
    // The Home checked this Run's authority and found no admitted Team Session origin.
    const openBroker = vi.fn<ExactOpenBroker>(async () => ProviderBrokerOpenResponseV1Schema.parse({
      ok: false,
      reasonCode: 'resource_forbidden',
      failureCause: {
        phase: PROVIDER_BROKER_TEAM_POLICY_REFUSAL_PHASE,
        errorClass: 'Error',
        errorCode: 'team_context_required',
        httpStatus: null,
      },
    }));
    const open = openExactSessionTeamCredentialProviderBinding({
      consumer, machineId: 'worker-1', agentId: 'codex',
      selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
        sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeEmptySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-broker-refusal', signal: new AbortController().signal,
      openBroker,
      openTunnel: async () => { throw new Error('Refused broker must not open tunnel'); },
    });

    await expect(open.then(() => null, error => projectExecutionRunError(error))).resolves.toMatchObject({
      code: 'session_team_credential_binding_rejected',
      details: { reason: 'team_context_required' },
    });
    expect(openBroker.mock.calls[0]?.[0].consumer).toEqual(consumer);
  });

  it('launches experimental Team models without consent and recomputes hard compatibility with the worker adapter', async () => {
    const sourceFacts = { ...row.sourceFacts, compatibilityOverrides: row.sourceFacts.compatibilityOverrides!.map(override => ({
      ...override, status: 'experimental' as const,
    })) };
    // The worker recomputes compatibility even if the source claimed verified.
    const offered = { ...row, sourceFacts, compatibility: { result: { status: 'verified' as const,
      selectedProtocol: 'openai-responses', evidence: row.sourceFacts.compatibilityOverrides![0]!.evidence! },
      compatibilityFingerprint: 'compatibility:v1:foreign', confirmed: true } };
    const settings = ProviderSettingsV1Schema.parse(DEFAULT_PROVIDER_SETTINGS_V1);
    const publish = () => setActiveAccountSettingsSnapshot({ source: 'cache', scopeKey: 'recipient-account',
      settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog } });
    publish();
    const adapter = { v: 1 as const, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv };
    const workerLease = lease(adapter);
    const { compatibility } = await resolveTeamCredentialModelCompatibility({ lease: workerLease, agentId: 'codex',
      model: { ...offered, deliveryMode: 'brokered' } });
    const open = (selectedLease = workerLease) => openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex', agentTargetKey: row.selection.agentTargetKey,
      modelId: row.selection.modelId, binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: row.selection.resourceId,
        expectedResourceRevision: 3, deliveryMode: 'brokered' },
      lease: selectedLease, materializationBaseDir: '/tmp/happier-team-recipient-confirmation', signal: new AbortController().signal,
      readCatalog: async () => [offered], openBroker: async () => ({ ok: true, authority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
          endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay',
        retire: async () => undefined, close: async () => undefined }),
    });
    if (compatibility.result.status !== 'experimental') throw new Error('Expected experimental worker binding');
    expect(settings.experimentalBindingConfirmations).toEqual([]);
    const opened = await open();
    if (!opened) throw new Error('Expected admitted Team Provider binding');
    await opened.cleanup();
    const changedAdapter = await open(lease({ ...adapter, adapterVersion: 2 }));
    await changedAdapter?.cleanup();
    await expect(open(lease(adapter, 'anthropic'))).rejects.toMatchObject({ code: 'provider_credential_transport_unavailable' });
  });
  // The tunnel's HTTP transport is the system boundary; ordinary custody cases
  // receive the same endpoint metadata the broker publishes for Responses.
  beforeEach(() => vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () =>
    new Response(null, { status: 204, headers: { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' } }))));
  afterEach(() => vi.unstubAllGlobals());

  it.each(['default', 'off'] as const)('generates a detached Team Run through Chat with thinking %s', async mode => {
    const protocol = 'openai-chat';
    const application = { ...row.application, endpointTemplateId: 'chat', protocol };
    const descriptor = { id: 'glm-5.2', name: 'GLM-5.2', thinkingControl: 'thinking-type' } as const;
    const selection = { ...row.selection, modelId: descriptor.id };
    const signal = new AbortController().signal;
    const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(url instanceof Request ? url.url : String(url)).pathname;
      if (path === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
        return new Response(null, { status: 204, headers: { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' } });
      }
      requests.push({ path, body: JSON.parse(String(init?.body)) });
      return Response.json({ choices: [{ message: { content: 'Task result' } }] });
    }));
    const launch = await prepareExecutionRunRuntimeProviderLaunch({
      scope: 'detached', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      agentId: 'codex', runId: 'run-1', machineId: 'worker-1', happyHomeDir: '/tmp/happier-team-endpoint-test',
      teamCredentialModel: selection, backgroundTaskDirect: true,
      ...(mode === 'off' ? { sessionConfigOptionOverrides: {
        v: 1, updatedAt: 1, overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'off', updatedAt: 1 } },
      } } : {}),
      prepareTeamCredentialProviderBinding: async ({ runId, agentId, machineId, selection }) => {
        if (!machineId || !selection) throw new Error('Expected the selected Team binding for the Run');
        const consumer = { kind: 'execution_run' as const, executionRunId: runId };
        return await openExactSessionTeamCredentialProviderBinding({
          consumer, machineId, agentId,
          selection: { ...selection, brokerMachineId: 'broker-1', descriptor, application, sourceRevision: row.sourceRevision,
            sourceFacts: { ...row.sourceFacts, endpoint: { ...row.sourceFacts.endpoint, id: application.endpointTemplateId, protocol },
              compatibilityOverrides: row.sourceFacts.compatibilityOverrides!.map(override => ({ ...override, protocol })) } },
          lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }, protocol, 'authorization'),
          materializationBaseDir: '/tmp/happier-team-endpoint-test', signal,
          openBroker: async () => ({ ok: true, authority: { ...authority, payload: { ...authority.payload, application, consumer } },
            target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
              endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
          openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay',
            retire: async () => undefined, close: async () => undefined }),
        });
      },
    });
    try {
      if (!launch.generateBackgroundTaskText) throw new Error('Expected bound Team generation');
      await expect(launch.generateBackgroundTaskText('Task prompt', signal)).resolves.toBe('Task result');
      expect(requests).toEqual([{ path: '/v1/chat/completions', body: expect.objectContaining({ model: descriptor.id }) }]);
      const body = requests[0]!.body;
      if (mode === 'off') expect(body.thinking).toEqual({ type: 'disabled' });
      else expect(body).not.toHaveProperty('thinking');
      expect(body).not.toHaveProperty('reasoning_effort');
    } finally { await launch.cleanupOnExit?.(); }
  });

  it.each([
    ['anthropic', 'cliproxyapi-anthropic', '/v1/messages'],
    ['openai-responses', 'cliproxyapi-openai-responses', '/v1/responses'],
    ['openai-chat', 'cliproxyapi-openai-chat', '/v1/chat/completions'],
  ] as const)('composes the declared Team %s endpoint with the real Agent SDK and request policy', async (protocol, endpointTemplateId, expectedPath) => {
    const application = { ...row.application, implementationIdentity: {
      pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi',
    }, endpointTemplateId, protocol };
    const downstreamUrl = resolveProviderConnectionBrokerDownstreamUrl(createBrokerProviderRegistry(), application);
    if (!downstreamUrl) throw new Error('Missing declared endpoint');
    const declaredPath = new URL(downstreamUrl).pathname;
    const selectedAuthority = { ...authority, payload: { ...authority.payload, application } };
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(null, {
      status: 204, headers: { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: declaredPath },
    })));
    const opened = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: { resourceId: 'resource-1', brokerMachineId: 'broker-1', expectedResourceRevision: 3,
        agentTargetKey: row.selection.agentTargetKey, modelId: row.descriptor.id, descriptor: row.descriptor,
        sourceFacts: { ...row.sourceFacts, endpoint: { ...row.sourceFacts.endpoint, id: endpointTemplateId, protocol },
          compatibilityOverrides: row.sourceFacts.compatibilityOverrides!.map(override => ({ ...override, protocol })) },
        application, sourceRevision: row.sourceRevision },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }, protocol),
      materializationBaseDir: '/tmp/happier-team-endpoint-test', signal: new AbortController().signal,
      openBroker: async () => ({ ok: true, authority: selectedAuthority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
          endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay',
        retire: async () => undefined, close: async () => undefined }),
    });
    try {
      let policyResult: ReturnType<typeof evaluateTeamCredentialRequestPolicyV1> | undefined;
      let requestedPath = '';
      const sdkFetch: typeof fetch = async (url, init) => {
        requestedPath = new URL(url instanceof Request ? url.url : String(url)).pathname;
        policyResult = evaluateTeamCredentialRequestPolicyV1({ policy: {
          allowedProtocolKinds: null, allowedModelIds: null, reasoningEffort: null,
        }, request: { pathAndQuery: requestedPath, method: 'POST',
          body: new TextEncoder().encode(String(init?.body)) }, resolveModel: model => ({ id: model }) });
        return Response.json({ id: 'result', type: 'message', role: 'assistant', content: [], model: row.descriptor.id,
          object: 'response', output: [], choices: [], usage: { input_tokens: 0, output_tokens: 0 } });
      };
      const baseURL = opened.providerBinding.upstream.normalizedUrl;
      if (protocol === 'anthropic') await new Anthropic({ apiKey: 'test', baseURL, fetch: sdkFetch, maxRetries: 0 })
        .messages.create({ model: row.descriptor.id, max_tokens: 1, messages: [] });
      else {
        const sdk = new OpenAI({ apiKey: 'test', baseURL, fetch: sdkFetch, maxRetries: 0 });
        if (protocol === 'openai-responses') await sdk.responses.create({ model: row.descriptor.id, input: 'test' });
        else await sdk.chat.completions.create({ model: row.descriptor.id, messages: [] });
      }
      expect(requestedPath).toBe(expectedPath);
      expect(policyResult).toMatchObject({ ok: true });
    } finally { await opened.cleanup(); }
  });
  it.each([
    {
      name: 'Session',
      consumerInput: { sessionId: 'session-1' },
      expectedConsumer: { kind: 'session' as const, sessionId: 'session-1' },
    },
    {
      name: 'detached Execution Run',
      consumerInput: { consumer: { kind: 'execution_run' as const, executionRunId: 'run-1' } },
      expectedConsumer: { kind: 'execution_run' as const, executionRunId: 'run-1' },
    },
  ])('opens the current optional direct credential for a $name through the canonical Agent Provider materializer', async ({
    consumerInput,
    expectedConsumer,
  }) => {
    const directRow = {
      ...row,
      sourceFacts: { ...row.sourceFacts, credential: { ...row.sourceFacts.credential!, required: false },
        compatibilityOverrides: row.sourceFacts.compatibilityOverrides!.map(override => ({
        ...override, status: 'experimental' as const,
      })) },
      selection: { ...row.selection, deliveryMode: 'direct' as const },
      direct: {
        sourceMemberKey: 'provider:source-member',
        sourceVersion: 'source-version:7',
      },
    };
    const openBroker = vi.fn();
    const openTunnel = vi.fn();
    let disclosed = false;
    const readCatalog = vi.fn(async () => disclosed ? [] : [directRow]);
    const openTeamDirect = vi.fn<SessionTeamCredentialDirectOpen>(async () => {
      disclosed = true;
      return {
      ok: true as const,
      payload: TeamCredentialDirectMaterialPayloadV1Schema.parse({
        v: 1 as const,
        domain: 'happier.team-credential-direct-material' as const,
        homeServerIdentityId: 'home-1', teamId: 'team-1', resourceId: 'resource-1',
        resourceRevision: 3,
        recipientAccountId: 'recipient-1',
        sourceMember: {
          kind: 'provider_credential_slot' as const,
          connectionId: 'pc_source', credentialSlotId: 'apiKey',
        },
        sourceVersion: 'source-version:7',
        material: {
        kind: 'provider_api_key' as const,
        value: 'recipient-secret',
        runtimeBinding: {
          provider: { identity: row.application.implementationIdentity, definitionRevision: 1 },
          endpoints: [{
            endpointTemplateId: 'responses',
            normalizedUrl: 'https://api.example.test/v1',
            protocol: 'openai-responses' as const,
            publicHeaders: { 'X-Public-Route': 'stable' },
            credentialTransport: {
              id: 'api-key', protocols: ['openai-responses' as const], uses: ['runtime' as const],
              destination: { kind: 'httpHeader' as const, name: 'Authorization', format: 'bearer' as const },
            },
          }],
        },
        },
      }),
      };
    });
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareConfigFile),
      materialize: vi.fn(materializeBrokerAuthorityConfigFile),
    };

    const opened = await openSessionTeamCredentialProviderBinding({
      ...consumerInput, machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'direct' },
      lease: lease(adapter, 'openai-responses', undefined, KIMI_CONNECTED_ACCOUNT_LAUNCH), materializationBaseDir: '/tmp/happier-team-direct-test',
      signal: new AbortController().signal,
      readCatalog, openBroker: openBroker as never, openTunnel: openTunnel as never,
      openTeamDirect,
    });

    expect(openTeamDirect).toHaveBeenCalledWith({
      teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 3,
      sourceMemberKey: 'provider:source-member', expectedSourceVersion: 'source-version:7',
      consumer: expectedConsumer,
    });
    expect(openBroker).not.toHaveBeenCalled();
    expect(readCatalog).toHaveBeenCalledOnce();
    expect(openTunnel).not.toHaveBeenCalled();
    expect(adapter.materialize).toHaveBeenCalledWith(expect.objectContaining({
      credential: expect.objectContaining({ kind: 'apiKey', value: 'recipient-secret' }),
      binding: expect.objectContaining({ endpoint: expect.objectContaining({
        normalizedUrl: 'https://api.example.test/v1',
      }) }),
    }));
    expect(adapter.prepare).toHaveBeenCalledWith(expect.objectContaining({
      bindingKey: 'team_resource:resource-1:revision:3:route:direct',
    }));
    expect(opened?.providerBinding.upstream.normalizedUrl).toBe('https://api.example.test/v1');
    expect(opened?.memberNativeConfig).toEqual([{ relativePath: 'config.toml',
      contentBase64: Buffer.from(selectedTeamNativeConfig).toString('base64') }]);
    expect(opened?.additionalRedactionValues).toContain('recipient-secret');
    await opened?.cleanup();
  });

  it.each([
    ['temporarily_unavailable', 'provider_endpoint_unavailable'],
    ['source_changed', 'provider_authorization_changed'],
    ['access_removed', 'provider_account_grant_stale'],
    ['unsupported_direct_source', 'provider_credential_transport_unavailable'],
    ['resource_corrupt', 'provider_materialization_failed'],
  ] as const)('surfaces Team direct %s through the stable Provider error code %s', async (reason, code) => {
    const directRow = {
      ...row,
      selection: { ...row.selection, deliveryMode: 'direct' as const },
      direct: {
        sourceMemberKey: 'provider:source-member',
        sourceVersion: 'source-version:7',
      },
    };
    const materialize = vi.fn();

    await expect(openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'direct' },
      lease: lease({
        v: 1, adapterVersion: 1,
        prepare: vi.fn(prepareSpawnEnv),
        materialize,
      }),
      materializationBaseDir: '/tmp/happier-team-direct-test',
      signal: new AbortController().signal,
      readCatalog: async () => [directRow],
      openTeamDirect: async () => ({ ok: false, reason }),
    })).rejects.toMatchObject({ code });
    expect(materialize).not.toHaveBeenCalled();
  });

  it('preserves a Team authentication operation error through the Session Provider binding', async () => {
    const directRow = {
      ...row,
      selection: { ...row.selection, deliveryMode: 'direct' as const },
      direct: {
        sourceMemberKey: 'provider:source-member',
        sourceVersion: 'source-version:7',
      },
    };

    await expect(openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'direct' },
      lease: lease({
        v: 1, adapterVersion: 1,
        prepare: vi.fn(prepareSpawnEnv),
        materialize: vi.fn(materializeEmptySpawnEnv),
      }),
      materializationBaseDir: '/tmp/happier-team-direct-test',
      signal: new AbortController().signal,
      readCatalog: async () => [directRow],
      openTeamDirect: async () => ({
        ok: false,
        operationError: { error: 'team_authentication_policy_unavailable' },
      }),
    })).rejects.toMatchObject({
      name: 'TeamCredentialDirectMaterialOperationError',
      code: 'team_authentication_policy_unavailable',
    });
  });

  it.each([
    { name: 'no consumer identity', sessionId: undefined, consumer: undefined },
    {
      name: 'conflicting Session identities',
      sessionId: 'session-1',
      consumer: { kind: 'session' as const, sessionId: 'session-2' },
    },
  ])('rejects $name before catalog or direct-material access', async ({ sessionId, consumer }) => {
    const readCatalog = vi.fn(async () => []);
    const openTeamDirect = vi.fn();

    await expect(openSessionTeamCredentialProviderBinding({
      ...(sessionId ? { sessionId } : {}),
      ...(consumer ? { consumer } : {}),
      machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'direct' },
      lease: lease({
        v: 1, adapterVersion: 1,
        prepare: vi.fn(prepareSpawnEnv),
        materialize: vi.fn(materializeEmptySpawnEnv),
      }),
      materializationBaseDir: '/tmp/happier-team-direct-test',
      signal: new AbortController().signal,
      readCatalog,
      openTeamDirect,
    })).rejects.toThrow('team_credential_provider_selection_not_current');
    expect(readCatalog).not.toHaveBeenCalled();
    expect(openTeamDirect).not.toHaveBeenCalled();
  });

  it('does not silently fail over a selected direct row when current material is absent', async () => {
    const openBroker = vi.fn();
    await expect(openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'direct' },
      lease: lease({
        v: 1, adapterVersion: 1,
        prepare: vi.fn(prepareSpawnEnv),
        materialize: vi.fn(materializeEmptySpawnEnv),
      }),
      materializationBaseDir: '/tmp/happier-team-direct-test', signal: new AbortController().signal,
      readCatalog: async () => [{ ...row,
        sourceFacts: { ...row.sourceFacts, credential: { ...row.sourceFacts.credential!, required: false } },
        selection: { ...row.selection, deliveryMode: 'direct' } }],
      openBroker: openBroker as never,
    })).rejects.toThrow('team_credential_direct_material_not_current');
    expect(openBroker).not.toHaveBeenCalled();
  });

  it.each([0, 1])('opens a fresh Team Session once after %i share revision bumps', async revisionBumps => {
    const closeOrder: string[] = [];
    const retire = vi.fn(async () => { closeOrder.push('retire'); });
    const close = vi.fn(async () => undefined);
    const brokerOpened = { ok: true as const, authority,
      target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } };
    const openBroker = vi.fn(async () => brokerOpened);
    const openTunnel = vi.fn(async () => ({
      localPort: 43123,
      localCapability: 'c'.repeat(64),
      observedPath: 'relay' as const,
      retire,
      close: vi.fn(async () => { closeOrder.push('close'); await close(); }),
    }));
    const directTwin = {
      ...row,
      selection: { ...row.selection, deliveryMode: 'direct' as const },
      direct: { sourceMemberKey: 'provider:source-member', sourceVersion: 'source-version:7' },
    };
    const readCatalog = vi.fn(async () => [directTwin, row]);
    const signal = new AbortController().signal;
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareConfigFile),
      materialize: vi.fn(materializeBrokerAuthorityConfigFile),
    };

    const worker = lease(adapter, 'openai-responses', undefined, KIMI_CONNECTED_ACCOUNT_LAUNCH);
    const { kind: _kind, ...selectedModel } = row.selection;
    const homeDomainAction = vi.fn(async () => ({
      resources: [{
        id: row.selection.resourceId, teamId: row.selection.teamId, resourceRevision: row.selection.expectedResourceRevision,
        displayName: { content: { t: 'plain', v: 'Shared Pool' }, recipientEnvelope: null },
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
        sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
        connectedServiceSelections: [], providerModels: [row],
      }],
      nextCursor: null,
    }));
    const launch = await normalizeSessionTeamCredentialLaunch({
      options: {
        directory: '/tmp/happier-team-broker-test',
        modelSelection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...selectedModel,
          expectedResourceRevision: selectedModel.expectedResourceRevision - revisionBumps } },
      },
      agentId: 'codex', agentTargetKey: selectedModel.agentTargetKey, applications: [row.application],
      contributions: worker.registry.contributes,
      readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction }),
    });
    const binding = launch.options.teamCredentialBindings?.[0];
    if (!binding || !('expectedResourceRevision' in binding)) throw new Error('Expected the admitted Team model binding');
    expect(binding.expectedResourceRevision).toBe(selectedModel.expectedResourceRevision);

    const opened = await openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: selectedModel.agentTargetKey, modelId: selectedModel.modelId, binding,
      lease: worker, materializationBaseDir: '/tmp/happier-team-broker-test',
      signal, readCatalog, openBroker, openTunnel,
    });

    expect(homeDomainAction).toHaveBeenCalledOnce();
    expect(openBroker).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      expectedResourceRevision: selectedModel.expectedResourceRevision,
    }), signal);
    expect(readCatalog).toHaveBeenCalledOnce();
    expect(openTunnel).toHaveBeenCalledWith(expect.objectContaining({
      brokerOpen: brokerOpened,
      refreshBrokerOpen: expect.any(Function),
      signal,
    }));
    expect(adapter.prepare).toHaveBeenCalledWith(expect.objectContaining({
      bindingKey: 'team_resource:resource-1:revision:3:route:brokered',
    }));
    expect(opened?.providerBinding).toMatchObject({
      source: { kind: 'team_resource', resourceId: 'resource-1', resourceRevision: 3 },
      upstream: { normalizedUrl: 'http://127.0.0.1:43123/v1' },
    });
    expect(opened?.memberNativeConfig).toEqual([{ relativePath: 'config.toml',
      contentBase64: Buffer.from(selectedTeamNativeConfig).toString('base64') }]);
    // The Agent receives only its loopback endpoint and the tunnel's local
    // capability through its declared credential header. Home-signed authority stays
    // with the trusted transport owner and never enters Agent configuration.
    expect(adapter.materialize).toHaveBeenCalledWith(expect.objectContaining({
      binding: expect.objectContaining({ endpoint: expect.objectContaining({ publicHeaders: {} }) }),
      credential: { kind: 'apiKey', transport: expect.objectContaining({
        destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
      }), value: 'c'.repeat(64) },
    }));
    expect(JSON.stringify(vi.mocked(adapter.materialize).mock.calls)).not.toContain(authority.signature.valueBase64Url);
    // The carrier capability is a credential, never a public-header literal,
    // and must still be redacted like a direct source credential.
    expect(opened?.additionalRedactionValues).toContain('c'.repeat(64));
    await opened?.cleanup();
    await opened?.cleanup();
    expect(retire).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(closeOrder).toEqual(['retire', 'close']);
  });

  it.each([
    { kind: 'session', sessionId: 'session-1' },
    { kind: 'execution_run', executionRunId: 'run-1' },
  ] as const)('opens a fresh brokered $kind binding after a resource edit', async (consumer) => {
    // The Session selected revision 3; a policy edit since advanced the
    // resource to 8. The revision is a mutation precondition of the selection,
    // not identity (`04-private-iroh-broker-transport.md:272`, 10.11 A2(4)), so
    // the open re-reads it through the catalog owner and the Home rechecks it.
    const current = { ...row, selection: { ...row.selection, expectedResourceRevision: 8 } };
    const readCatalog = vi.fn(async () => [current]);
    const openBroker = vi.fn(async () => ({ ok: true as const,
      authority: { ...authority, payload: { ...authority.payload, consumer,
        ...(consumer.kind === 'execution_run' ? { executionRunOccurrenceId: 'occurrence-1' } : {}) } },
      target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }));
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeBrokerAuthoritySpawnEnv),
    };

    const opened = await openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', consumer, machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'brokered' },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal, readCatalog, openBroker,
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'direct', retire: async () => undefined, close: async () => undefined }),
    });

    expect(openBroker).toHaveBeenCalledWith(expect.objectContaining({
      consumer,
      resourceId: 'resource-1',
      expectedResourceRevision: 8,
    }), expect.anything());
    expect(opened?.providerBinding.source).toEqual({ kind: 'team_resource', resourceId: 'resource-1', resourceRevision: 8 });
    await opened?.cleanup();
  });

  it('does not revalidate a selected brokered binding against its available direct twin', async () => {
    const directTwin = {
      ...row,
      selection: { ...row.selection, deliveryMode: 'direct' as const },
      direct: { sourceMemberKey: 'provider:source-member', sourceVersion: 'source-version:7' },
    };
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeBrokerAuthoritySpawnEnv),
    };
    const readCatalog = vi.fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([directTwin]);

    const opened = await openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'brokered' },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal, readCatalog,
      openBroker: async () => ({ ok: true, authority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'direct', retire: async () => undefined, close: async () => undefined }),
    });
    expect(readCatalog).toHaveBeenCalledOnce();
    expect(adapter.materialize).toHaveBeenCalledOnce();
    expect(opened?.providerBinding.source).toMatchObject({ resourceId: row.selection.resourceId });
    await opened?.cleanup();
  });

  it.each(['retirement', 'native close'] as const)('closes the detached Run tunnel after a failed %s', async failure => {
    const order: string[] = [];
    const firstError = new Error(failure === 'retirement' ? 'lost close acknowledgement' : 'native close failed');
    const retire = vi.fn(async () => { order.push('retire-attempt'); });
    const close = vi.fn(async () => { order.push('transport-close'); });
    if (failure === 'retirement') {
      retire.mockImplementationOnce(async () => {
        order.push('retire-attempt');
        throw firstError;
      });
    } else {
      close.mockImplementationOnce(async () => {
        order.push('transport-close-attempt');
        throw firstError;
      });
    }
    const retained: Array<() => void | Promise<void>> = [];
    const prepareBinding = createDetachedRunTeamCredentialProviderBindingPreparer(async input =>
      openExactSessionTeamCredentialProviderBinding({
        consumer: input.consumer, machineId: 'worker-1', agentId: input.agentId, signal: input.signal,
        selection: {
          resourceId: input.resourceId,
          brokerMachineId: 'broker-1',
          expectedResourceRevision: input.expectedResourceRevision,
          agentTargetKey: input.agentTargetKey,
          modelId: input.modelId,
          descriptor: row.descriptor,
          sourceFacts: row.sourceFacts,
          application: row.application,
          sourceRevision: row.sourceRevision,
        },
        lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv }),
        materializationBaseDir: '/tmp/happier-team-broker-test',
        openBroker: async request => ({
          ok: true, authority: { ...authority, payload: { ...authority.payload, consumer: request.consumer } },
          target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
            endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } },
        }),
        openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay', retire, close }),
      }), () => 'worker-1');
    const launch = await prepareExecutionRunRuntimeProviderLaunch({
      scope: 'detached', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      agentId: 'codex', runId: 'run-1', machineId: 'worker-1', happyHomeDir: '/tmp/happier-team-broker-test',
      teamCredentialModel: row.selection, prepareTeamCredentialProviderBinding: prepareBinding,
      retainCleanup: cleanup => { retained.push(cleanup); },
    });
    if (!launch.cleanupOnExit || !retained[0]) throw new Error('Expected Run and retained cleanup');
    await expect(launch.cleanupOnExit()).rejects.toBe(firstError);
    const firstAttempt = failure === 'retirement' ? ['retire-attempt'] : ['retire-attempt', 'transport-close-attempt'];
    expect(order).toEqual(firstAttempt);
    await retained[0]();
    await launch.cleanupOnExit();
    expect(order).toEqual([...firstAttempt, 'retire-attempt', 'transport-close']);
  });

  it.each(['allowed', 'forbidden'] as const)('checks whether a model-only override on the parent Team connection is %s at Run launch', async availability => {
    const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
    const leaseForAgent = lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeBrokerAuthoritySpawnEnv });
    const signal = new AbortController().signal;
    const machineId = authority.payload.initiator.machineId;
    const otherModel = 'gpt-5.1';
    const otherRow = { ...row, selection: { ...row.selection, modelId: otherModel }, descriptor: { ...row.descriptor, id: otherModel } };
    const catalog = availability === 'allowed' ? [row, otherRow] : [row];
    const openBroker = vi.fn<ExactOpenBroker>(async request => ({
      ok: true, authority: { ...authority, payload: { ...authority.payload, consumer: request.consumer } },
      target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
        endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } },
    }));
    const open = (
      selection: TeamCredentialProviderModelCatalogEntryV1['selection'],
      consumer: NonNullable<Parameters<typeof openSessionTeamCredentialProviderBinding>[0]['consumer']>,
    ) => openSessionTeamCredentialProviderBinding({
      consumer, machineId, agentId: backendTarget.agentId,
      agentTargetKey: selection.agentTargetKey, modelId: selection.modelId,
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: selection.resourceId,
        expectedResourceRevision: selection.expectedResourceRevision, deliveryMode: selection.deliveryMode },
      lease: leaseForAgent, materializationBaseDir: '/tmp/happier-team-broker-test', signal,
      readCatalog: async () => catalog, openBroker,
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'direct',
        retire: async () => undefined, close: async () => undefined }),
    });
    const parent = await open(row.selection, authority.payload.consumer);
    if (!parent) throw new Error('Expected the parent Session Team Provider binding');
    onTestFinished(() => parent.cleanup());
    openBroker.mockClear();

    const child = resolveExecutionRunChildSelection({
      backendTarget, lifecycle: 'attached', modelId: otherModel,
      parent: { status: 'applied', backendTarget, connectedServices: null,
        modelId: parent.providerBinding.model.id, teamCredentialModel: row.selection },
    });
    const launch = prepareExecutionRunRuntimeProviderLaunch({
      scope: 'session_owned', backendTarget, agentId: backendTarget.agentId, runId: 'run-1', machineId,
      happyHomeDir: '/tmp/happier-team-broker-test', teamCredentialModel: child.teamCredentialModel,
      prepareTeamCredentialProviderBinding: async ({ selection, runId }) => selection
        ? await open(selection, { kind: 'execution_run', executionRunId: runId }) : null,
    });

    if (availability === 'forbidden') {
      await expect(launch).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
      expect(openBroker).not.toHaveBeenCalled();
      return;
    }
    const prepared = await launch;
    onTestFinished(() => prepared.cleanupOnExit?.());
    expect(prepared.providerBinding).toMatchObject({
      source: { kind: 'team_resource', resourceId: row.selection.resourceId, resourceRevision: row.selection.expectedResourceRevision },
      model: { id: otherModel },
    });
    expect(openBroker).toHaveBeenCalledWith(expect.objectContaining({
      resourceId: row.selection.resourceId, modelId: otherModel, consumer: { kind: 'execution_run', executionRunId: 'run-1' },
    }), signal);
  });

  it('refuses a withdrawn catalog selection at the next open before acquiring the carrier or materializing the Agent', async () => {
    const close = vi.fn(async () => undefined);
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeNullBrokerAuthoritySpawnEnv),
    };
    const readCatalog = vi.fn(async () => []);
    const openTunnel = vi.fn(async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'direct' as const,
      retire: async () => undefined, close }));
    await expect(openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'brokered' },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal, readCatalog,
      openBroker: async () => ({ ok: true, authority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel,
    })).rejects.toThrow('team_credential_provider_selection_not_current');
    expect(adapter.materialize).not.toHaveBeenCalled();
    expect(openTunnel).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it.each(['missing declaration', 'non-204', 'non-204 unknown reason', 'cancelled'] as const)(
    'does not publish Team custody when endpoint discovery is %s', async (failure) => {
      const diagnostic = vi.spyOn(logger, 'warnLocalFile');
      onTestFinished(() => diagnostic.mockRestore());
      const controller = new AbortController();
      const close = vi.fn(async () => undefined);
      const retire = vi.fn(async () => { throw new Error('retirement unavailable'); });
      const adapter: ProviderAdapter = {
        v: 1, adapterVersion: 1, prepare: prepareSpawnEnv,
        materialize: vi.fn(materializeBrokerAuthoritySpawnEnv),
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => {
        if (failure === 'cancelled') controller.abort(new Error('cancelled-during-endpoint-discovery'));
        return new Response(null, { status: failure.startsWith('non-204') ? 403 : 204,
          headers: failure === 'missing declaration' ? {} : { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1',
            ...(failure.startsWith('non-204') ? { [PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER]:
              failure === 'non-204' ? 'resource_unavailable' : 'private-unknown-reason' } : {}) } });
      }));
      const refused = await openSessionTeamCredentialProviderBinding({
        sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
        agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
        binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 3, deliveryMode: 'brokered' },
        lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test', signal: controller.signal,
        // Home catalog and the tunnel HTTP transport are external boundaries.
        readCatalog: async () => [row],
        openBroker: async () => ({ ok: true, authority,
          target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1,
            endpoint: { endpointId: 'b'.repeat(64) } } }),
        openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'direct', retire, close }),
      }).then(() => null, (error: unknown) => error);
      if (failure === 'missing declaration' || failure.startsWith('non-204')) {
        expect(refused).toBeInstanceOf(SessionTeamCredentialLaunchUnavailableError);
        const code = failure === 'missing declaration' ? 'provider_endpoint_unavailable'
          : failure === 'non-204' ? 'resource_unavailable' : 'broker_unavailable';
        expect(refused).toMatchObject({ code });
        if (failure.startsWith('non-204')) {
          const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refused });
          expect(issue).toMatchObject({ source: 'team_credential', code });
          expect(JSON.stringify({ issue, refused })).not.toContain('private-unknown-reason');
        }
        expect(diagnostic).toHaveBeenCalledWith(expect.any(String), {
          httpStatus: failure.startsWith('non-204') ? 403 : 204,
          hasEndpointPath: failure !== 'missing declaration',
          brokerReasonCode: failure === 'non-204' ? 'resource_unavailable' : null,
        });
      } else {
        expect(refused).toBeInstanceOf(Error);
        expect(refused).toHaveProperty('message', 'cancelled-during-endpoint-discovery');
      }
      expect(adapter.materialize).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
    },
  );

  it.each(['refresh before dial', 'refresh socket close', 'refresh HTTP refusal', 'first stream socket close', 'HTTP refusal'] as const)(
    'preserves the discovery refusal through the real carrier: %s', async failure => {
      const originalCause = projectActionFailureCauseV1(Object.assign(new TypeError('Bearer private-http-refusal'), { code: 'ECONNREFUSED' }));
      const diagnostic = vi.spyOn(logger, 'warnLocalFile');
      onTestFinished(() => diagnostic.mockRestore());
      const readFailureDiagnostic = vi.fn(async () => ({ closingSide: 'initiator' as const, closingStage: 'stream_decision' as const }));
      const key = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(7)), secretKey: new Uint8Array(32).fill(7) };
      const payload = { ...authority.payload, issuedAt: 100, expiresAt: 10_000 };
      const signed = { payload, signature: { alg: 'ml-dsa-65' as const, keyId: 'home',
        valueBase64Url: Buffer.from(signMlDsa65(
          Buffer.from(createProviderBrokerRouteGrantSigningInputV1(payload)), key.secretKey,
        )).toString('base64url') } };
      const opened = { ok: true as const, authority: signed,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
          endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } };
      let transport: Parameters<DaemonMachineIrohRuntime['openHttpTunnel']>[0] | undefined;
      let homeReads = 0;
      let nativeOpens = 0;
      let endpointReads = 0;
      const close = vi.fn(async () => undefined);
      // Native HTTP forwarding is the transport boundary. Keep signing,
      // verification, refresh, discovery and the Team consumer real.
      const listener = createServer(async (request, response) => {
        endpointReads++;
        try {
          await transport?.handshakeProvider?.();
          if (failure === 'refresh socket close' || failure === 'refresh HTTP refusal') await transport?.handshakeProvider?.();
          if (failure === 'HTTP refusal') {
            writeProviderBrokerApplicationFailure({
              header: (name, value) => response.setHeader(name, value),
              code: status => ({ send: body => response.writeHead(status).end(JSON.stringify(body)) }),
            }, { ok: false, reasonCode: 'resource_unavailable', failureCause: originalCause }, 'resource-1');
            return;
          }
        } catch (error) {
          // Current native forwards the real carrier refusal body with fixed
          // HTTP framing; older native closes the socket instead.
          if (failure === 'refresh HTTP refusal' && error instanceof MachineCarrierError && error.httpRefusal) {
            response.writeHead(403, { 'content-type': 'application/json' }).end(error.httpRefusal.responseBody);
            return;
          }
        }
        request.socket.destroy();
      });
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      onTestFinished(() => new Promise<void>(resolve => listener.close(() => resolve())));
      const address = listener.address();
      if (!address || typeof address === 'string') throw new Error('Missing native HTTP listener');
      const openTunnel = createProviderBrokerMachineCarrierTunnelOpen({
        accountId: 'account-1', localMachineId: 'worker-1', nowMs: () => 200,
        resolveTrustRoots: () => [{ keyId: 'home', publicKey: Buffer.from(key.publicKey).toString('base64url') }],
        runtime: { endpoint: { endpointId: 'a'.repeat(64) }, openHttpTunnel: async input => {
          nativeOpens++;
          transport = input;
          return { localPort: address.port, localCapability: 'c'.repeat(64), remoteEndpointId: 'b'.repeat(64),
            observedPath: 'direct', readFailureDiagnostic, close };
        } },
        fetchImpl: async () => new Response(null, { status: 204 }),
      });
      const adapter: ProviderAdapter = { v: 1, adapterVersion: 1, prepare: prepareSpawnEnv,
        materialize: vi.fn(materializeBrokerAuthoritySpawnEnv) };
      // Use real loopback fetch, including its UND_ERR_SOCKET cause.
      vi.unstubAllGlobals();
      const refused = await openExactSessionTeamCredentialProviderBinding({
        sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
        selection: { ...row.selection, descriptor: row.descriptor, application: row.application,
          sourceRevision: row.sourceRevision, sourceFacts: row.sourceFacts, brokerMachineId: 'broker-1' },
        lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-refusal',
        signal: new AbortController().signal,
        openBroker: async () => {
          homeReads++;
          return (failure === 'refresh before dial' && homeReads === 2)
            || ((failure === 'refresh socket close' || failure === 'refresh HTTP refusal') && homeReads === 2)
            ? { ok: false, reasonCode: 'resource_unavailable' } : opened;
        },
        // Exercise the transport's ordinary pre-opened path as well as the
        // immediate Session dial through the same typed refusal boundary.
        openTunnel: request => openTunnel(failure === 'refresh before dial'
          ? { brokerOpen: request.brokerOpen, refreshBrokerOpen: request.refreshBrokerOpen, signal: request.signal }
          : request),
      }).then(() => null, (error: unknown) => error);
      const code = failure === 'first stream socket close' ? 'provider_endpoint_unavailable' : 'resource_unavailable';
      expect(refused).toBeInstanceOf(SessionTeamCredentialLaunchUnavailableError);
      expect(refused).toMatchObject({ code });
      if (failure === 'HTTP refusal') {
        expect(refused).toMatchObject({ failureCause: { actionCause: originalCause } });
        expect(JSON.stringify(refused)).not.toContain('private-http-refusal');
      }
      expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: refused }))
        .toMatchObject({ source: failure === 'first stream socket close' ? 'agent_session_error' : 'team_credential', code });
      expect(adapter.materialize).not.toHaveBeenCalled();
      // The fresh Session grant serves the first stream. A pre-opened
      // grant or a subsequent stream still checks Home.
      expect(homeReads).toBe(failure === 'first stream socket close' || failure === 'HTTP refusal' ? 1 : 2);
      expect(endpointReads).toBe(failure === 'refresh before dial' ? 0 : 1);
      expect(nativeOpens).toBe(failure === 'refresh before dial' ? 0 : 2);
      expect(close).toHaveBeenCalledTimes(failure === 'refresh before dial' ? 0 : 2);
      expect(readFailureDiagnostic).toHaveBeenCalledTimes(failure === 'first stream socket close' ? 1 : 0);
      if (failure === 'first stream socket close') expect(diagnostic).toHaveBeenCalledWith(
        '[ProviderBroker] Endpoint discovery refused', expect.objectContaining({
          discoveryCause: 'socket_closed', refreshOutcome: 'not_requested',
          closingSide: 'initiator', closingStage: 'stream_decision',
        }),
      );
    },
  );

  it('renews an established tunnel with its prior signed authority whatever the placement was', async () => {
    const close = vi.fn(async () => undefined);
    // An exact-Machine open: the target's origin is not a runtime renewal
    // policy, so this established tunnel presents the same prior authority a
    // Pool-selected one does.
    const openBroker = vi.fn<ExactOpenBroker>(async () => ({ ok: true as const, authority,
      target: {
        custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64),
        endpointRevision: 1,
        endpoint: { endpointId: 'b'.repeat(64) },
      } }));
    const refreshedOpen = vi.fn();
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeBrokerAuthoritySpawnEnv),
    };

    const opened = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey,
        modelId: row.selection.modelId,
        descriptor: row.descriptor,
        sourceFacts: row.sourceFacts,
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal,
      openBroker,
      openTunnel: async ({ refreshBrokerOpen }) => {
        refreshedOpen(await refreshBrokerOpen());
        return { localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay', retire: async () => undefined, close };
      },
    });

    expect(openBroker).toHaveBeenCalledWith(expect.objectContaining({
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      modelId: 'gpt-5',
      sourceRevision: 'catalog:3',
      application: row.application,
    }), expect.any(AbortSignal));
    expect(openBroker).toHaveBeenCalledTimes(2);
    expect(openBroker.mock.calls[1]?.[0]).toMatchObject({
      resourceId: 'resource-1',
      refreshAuthority: authority,
    });
    expect(refreshedOpen).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(opened.providerBinding).toMatchObject({
      source: { kind: 'team_resource', resourceId: 'resource-1', resourceRevision: 3 },
      model: row.descriptor,
    });
    await opened.cleanup();
    expect(close).toHaveBeenCalledOnce();
  });

  it('binds an independently owned Execution Run to its exact broker authority', async () => {
    const close = vi.fn(async () => undefined);
    const runAuthority = {
      ...authority,
      payload: {
        ...authority.payload,
        consumer: { kind: 'execution_run' as const, executionRunId: 'run-1' },
        executionRunOccurrenceId: 'occurrence-1',
      },
    };
    const openBroker = vi.fn(async () => ({ ok: true as const, authority: runAuthority,
      target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }));
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeBrokerAuthoritySpawnEnv),
    };

    const opened = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', consumer: { kind: 'execution_run', executionRunId: 'run-1' },
      machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId, brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
        descriptor: row.descriptor, sourceFacts: row.sourceFacts,
        application: row.application, sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal, openBroker,
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay', retire: async () => undefined, close }),
    });

    expect(openBroker).toHaveBeenCalledWith(expect.objectContaining({
      consumer: { kind: 'execution_run', executionRunId: 'run-1' },
    }), expect.any(AbortSignal));
    await opened.cleanup();
    expect(close).toHaveBeenCalledOnce();
  });

  it('coalesces concurrent Session cleanup and retains failed tunnel cleanup for retry', async () => {
    let settleClose!: (error?: Error) => void;
    let closeAttempt = 0;
    const close = vi.fn(async () => {
      closeAttempt += 1;
      if (closeAttempt === 1) {
        await new Promise<void>((resolve, reject) => {
          settleClose = (error) => error ? reject(error) : resolve();
        });
      }
    });
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeBrokerAuthoritySpawnEnv),
    };
    const opened = await openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey,
        modelId: row.selection.modelId,
        descriptor: row.descriptor,
        sourceFacts: row.sourceFacts,
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal,
      openBroker: async () => ({ ok: true, authority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'relay', retire: async () => undefined, close }),
    });

    const first = opened.cleanup();
    const concurrent = opened.cleanup();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    settleClose(new Error('native tunnel cleanup failed'));
    await expect(first).rejects.toThrow('native tunnel cleanup failed');
    await expect(concurrent).rejects.toThrow('native tunnel cleanup failed');

    await expect(opened.cleanup()).resolves.toBeUndefined();
    await expect(opened.cleanup()).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('rejects a broker-open response that substituted the sealed broker Machine before opening a tunnel', async () => {
    const openTunnel = vi.fn();
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeEmptySpawnEnv),
    };

    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'sealed-broker',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey,
        modelId: row.selection.modelId,
        descriptor: row.descriptor,
        sourceFacts: row.sourceFacts,
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal,
      openBroker: async () => ({ ok: true, authority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'substituted-broker', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: openTunnel as never,
    })).rejects.toThrow('team_credential_provider_broker_machine_changed');
    expect(openTunnel).not.toHaveBeenCalled();
    expect(adapter.prepare).not.toHaveBeenCalled();
  });

  it.each([
    ['resource', { resourceId: 'substituted-resource' }, 'team_credential_provider_selection_changed'],
    ['source revision', { sourceRevision: 'catalog:substituted' }, 'team_credential_provider_selection_changed'],
    ['Session', { consumer: { kind: 'session' as const, sessionId: 'substituted-session' } }, 'team_credential_provider_broker_open_changed'],
    ['worker Machine', { initiator: { ...authority.payload.initiator, machineId: 'substituted-worker' } }, 'team_credential_provider_broker_open_changed'],
    ['custodian Account', { target: { ...authority.payload.target, custodianAccountId: 'substituted-account' } }, 'team_credential_provider_broker_open_changed'],
    ['broker Endpoint', { target: { ...authority.payload.target, endpointId: 'd'.repeat(64) } }, 'team_credential_provider_broker_open_changed'],
    ['application', { application: { ...row.application, endpointTemplateId: 'substituted-endpoint' } }, 'team_credential_provider_selection_changed'],
  ])('rejects a signed broker-open witness that substituted the exact %s', async (_label, payloadPatch, reason) => {
    const openTunnel = vi.fn();
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeEmptySpawnEnv),
    };

    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey,
        modelId: row.selection.modelId,
        descriptor: row.descriptor,
        sourceFacts: row.sourceFacts,
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal,
      openBroker: async () => ({
        ok: true,
        authority: { ...authority, payload: { ...authority.payload, ...payloadPatch } },
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } },
      }),
      openTunnel: openTunnel as never,
    })).rejects.toThrow(reason);
    expect(openTunnel).not.toHaveBeenCalled();
    expect(adapter.prepare).not.toHaveBeenCalled();
  });

  it('does not dial the exact carrier when cancellation arrives during broker open', async () => {
    const controller = new AbortController();
    const openTunnel = vi.fn();
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeEmptySpawnEnv),
    };

    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey,
        modelId: row.selection.modelId,
        descriptor: row.descriptor,
        sourceFacts: row.sourceFacts,
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: controller.signal,
      openBroker: async () => {
        controller.abort(new Error('cancelled-after-broker-open'));
        return { ok: true, authority,
          target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } };
      },
      openTunnel: openTunnel as never,
    })).rejects.toThrow('cancelled-after-broker-open');
    expect(openTunnel).not.toHaveBeenCalled();
    expect(adapter.prepare).not.toHaveBeenCalled();
  });

  it('rejects incoherent exact Agent/model selections before broker effects', async () => {
    const openBroker = vi.fn();
    const openTunnel = vi.fn();
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn(materializeEmptySpawnEnv),
    };

    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: 'agent:happier.agent.opencode/opencode',
        modelId: row.selection.modelId,
        descriptor: { ...row.descriptor, id: 'different-model' },
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal,
      openBroker: openBroker as never,
      openTunnel: openTunnel as never,
    })).rejects.toThrow('team_credential_provider_selection_invalid');
    expect(openBroker).not.toHaveBeenCalled();
    expect(openTunnel).not.toHaveBeenCalled();
    expect(adapter.prepare).not.toHaveBeenCalled();
  });

  it('rejects an incoherent catalog model before asking Home for broker authority', async () => {
    const openBroker = vi.fn<ExactOpenBroker>(async () => ({ ok: false, reasonCode: 'broker_unavailable' }));
    await expect(openSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: row.selection.resourceId,
        expectedResourceRevision: row.selection.expectedResourceRevision, deliveryMode: 'brokered' },
      lease: lease({ v: 1, adapterVersion: 1, prepare: prepareSpawnEnv, materialize: materializeEmptySpawnEnv }),
      materializationBaseDir: '/tmp/happier-team-broker-test', signal: new AbortController().signal,
      readCatalog: async () => [{ ...row, descriptor: { ...row.descriptor, id: 'different-model' } }],
      openBroker,
      openTunnel: async () => { throw new Error('Unexpected broker tunnel'); },
    })).rejects.toThrow('team_credential_provider_selection_invalid');
    expect(openBroker).not.toHaveBeenCalled();
  });

  it('closes the exact carrier when Agent materialization fails', async () => {
    const close = vi.fn(async () => undefined);
    const adapter: ProviderAdapter = {
      v: 1, adapterVersion: 1,
      prepare: vi.fn(prepareSpawnEnv),
      materialize: vi.fn<ProviderAdapter['materialize']>(() => { throw new Error('materialization_failed'); }),
    };

    await expect(openExactSessionTeamCredentialProviderBinding({
      sessionId: 'session-1', machineId: 'worker-1', agentId: 'codex',
      selection: {
        resourceId: row.selection.resourceId,
        brokerMachineId: 'broker-1',
        expectedResourceRevision: row.selection.expectedResourceRevision,
        agentTargetKey: row.selection.agentTargetKey,
        modelId: row.selection.modelId,
        descriptor: row.descriptor,
        sourceFacts: row.sourceFacts,
        application: row.application,
        sourceRevision: row.sourceRevision,
      },
      lease: lease(adapter), materializationBaseDir: '/tmp/happier-team-broker-test',
      signal: new AbortController().signal,
      openBroker: async () => ({ ok: true, authority,
        target: { custodianAccountId: 'account-2', brokerMachineId: 'broker-1', endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
      openTunnel: async () => ({ localPort: 43123, localCapability: 'c'.repeat(64), observedPath: 'direct', retire: async () => undefined, close }),
    })).rejects.toThrow('Agent provider binding materialization failed');
    expect(close).toHaveBeenCalledOnce();
  });
});


describe('broker endpoint discovery failure provenance', () => {
  it.each(['refused', 'failed'] as const)('retains the %s refresh cause through native tunnel failure', async outcome => {
    const discovery = createProviderBrokerEndpointDiscovery();
    const signal = new AbortController().signal;
    const source = Object.assign(new TypeError('Bearer private-refresh-fixture'), { code: 'ECONNREFUSED' });
    if (outcome === 'refused') {
      await discovery.refreshBrokerOpen(async () => ProviderBrokerOpenResponseV1Schema.parse({
        ok: false, reasonCode: 'resource_unavailable', failureCause: projectActionFailureCauseV1(source),
      }), signal);
    } else {
      await expect(discovery.refreshBrokerOpen(async () => { throw source; }, signal)).rejects.toBe(source);
    }
    const transportError = new Error('native socket closed');
    const failure = await discovery.openTunnel(async () => { throw transportError; }, signal).catch(error => error);
    expect(failure).toMatchObject({
      code: outcome === 'refused' ? 'resource_unavailable' : 'provider_endpoint_unavailable',
      failureCause: { phase: 'authentication', actionCause: { errorClass: 'TypeError', errorCode: 'ECONNREFUSED' } },
    });
    expect(JSON.stringify(failure)).not.toContain('private-refresh-fixture');
  });
});
