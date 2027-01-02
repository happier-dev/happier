import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import type {
  MessageActionAvailableSnapshotV1,
  PluginMachineMaterializationRefV1,
  PluginManifestV2,
} from '@happier-dev/protocol';
import type { createPluginRegistrationScope } from '@happier-dev/cli-common/plugins/registration/scope';

import type { PluginManifest } from '../manifest.js';
import type { JsonValue } from '../identity.js';
import type { PluginInvocationContext } from '../invocation.js';
import type { PluginAccountActionContext } from '../actions/contracts.js';
import type { HttpMethod } from '../http.js';
import type { ConnectedAccountsService } from '../connectedAccounts.js';
import type {
  AdmittedTargetedOperationExecutionHandle,
} from '../actions/service.js';
import { isPluginActionHandlerInvocationNotStartedAdvisory } from '../actions/index.js';
import { definePlugin, DEFINE_PLUGIN_FAMILY_POLICY_V2 } from '../definePlugin.js';
import type { PresentationService } from '../interactions.js';
import type {
  PluginApi,
  PluginEventHandler,
  PluginMcpDiscoveryHandler,
  PluginMcpServerRuntime,
} from '../activation.js';
import type { AgentRuntimeFactory } from '../agentRuntime/index.js';
import type { PluginLoggerService } from '../services/index.js';
import type {
  TargetedContributionObservation,
  TargetedContributionPointRef,
  TargetedContributionsService,
} from '../services/targetedContributions.js';
import { createPluginTestkit } from './host.js';
import * as publicTesting from './index.js';
import type { PluginRuntimeRegistration } from '../registration/valueByFamily.js';
import type {
  PluginTestkit,
  PluginTestkitOptions,
  PluginTestkitRegistrationByFamily,
} from './types.js';
import type { ProvidersService } from '../providers/index.js';
import type { VoiceProvidersRegistrationApi } from '../voice/projections.js';
import type {
  VoiceSpeechSynthesizeRequest,
} from '../voice/speech.js';
import { isPluginError, PluginError } from '../errors.js';
import { defineContributionProtocol } from '../targetedContributionAuthoring.js';
import {
  defineProtocolLiteral,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
} from '../protocol/protocolFacade.js';

type RegisteredVoiceProviderRuntime = Parameters<VoiceProvidersRegistrationApi['register']>[1];

const manifest = {
  schemaVersion: 2,
  id: 'acme.testkit',
  version: '1.0.0',
  displayName: 'Testkit Fixture',
  engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
  contributes: {
    actions: [{
      id: 'echo',
      title: 'Echo',
      execution: { target: 'daemon' },
      scopes: ['global'],
      surfaces: ['cli'],
      placementBindings: ['commandPalette'],
      dangerLevel: 'safe',
    }],
  },
} satisfies PluginManifest;

it('keeps synthetic authenticated host identity separate from Action input', async () => {
  const plugin = definePlugin({ id: 'acme.host-identity', version: '1.0.0', actions: {
    identity: { title: 'Identity', surfaces: ['cli'], execution: { target: 'daemon' },
      run: async (_input, context) => ({ account: context.requesterAccount ?? null,
        machine: context.chosenMachine ?? null, agentCaller: context.agentCaller ?? null,
        sessionId: context.requesterSessionId ?? null, turnId: context.requesterTurnId ?? null,
        authority: context.authority ?? null }),
    },
  } });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
  const input = { requesterAccount: { accountId: 'other-account' },
    chosenMachine: { machineId: 'other-machine', installationId: 'other-installation' },
    requesterSessionId: 'other-session', requesterTurnId: 'other-turn' };
  try {
    for (const authority of ['present_user', 'account_automation'] as const) {
      await expect(kit.invokeAction('identity', input, { requesterAccount: { accountId: 'alice' },
        chosenMachine: { machineId: 'machine', installationId: 'installation' }, agentCaller: true, authority,
        requesterSessionId: 'session', requesterTurnId: 'turn',
      })).resolves.toEqual({ account: { accountId: 'alice' }, machine: { machineId: 'machine', installationId: 'installation' },
        sessionId: 'session', turnId: 'turn', agentCaller: true, authority });
    }
    await expect(kit.invokeAction('identity', input)).resolves.toEqual({ account: null, machine: null,
      sessionId: null, turnId: null, agentCaller: null, authority: null });
  } finally { await kit.dispose(); }
});

it.each(['daemon', 'account'] as const)('refuses native credential material in an ordinary public testkit invocation (%s)', async realm => {
  const run = async (_input: unknown, context: PluginAccountActionContext | PluginInvocationContext) =>
    context.services.machineProvisioners.materializeNativeCredentialHeaders({ bindingKey: 'unknown-binding' });
  const plugin = definePlugin({ id: 'acme.native-ordinary', version: '1.0.0', actions: {
    check: { title: 'Check', surfaces: ['plugin'],
      ...(realm === 'account'
        ? { execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } }, run }
        : { execution: { target: 'daemon' }, run }),
    },
  } });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
  try {
    await expect(kit.invokeAction('check', {})).resolves.toEqual({
      ok: false, code: 'native_credential_binding_unavailable',
    });
  } finally { await kit.dispose(); }
});

it('lets an authored Account Action materialize its selected purpose through supplied host services', async () => {
  const selectedAccount = { service: { pluginId: 'acme.cloud', localId: 'account' }, accountId: 'selected-account' };
  const request = { kind: 'httpHeaders' as const, origin: 'https://cloud.example.test', headerNames: ['authorization'] };
  const nativeCapabilities = ['exec', 'fs', 'managedServices', 'sessions'];
  function unavailable(): never {
    throw new PluginError({ code: 'plugin_test_service_unavailable' });
  }
  // These are the external host service ports. The real testkit still owns
  // author activation, registration, Action invocation and Account projection.
  const connectedAccounts = {
    async getBinding(purpose, options) {
      expect(purpose).toBe('cloud');
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return { purpose, service: selectedAccount.service, account: selectedAccount,
        target: { kind: 'account' as const, displayName: 'Selected cloud account' } };
    },
    async materialize(purpose, materializationRequest, options) {
      expect(purpose).toBe('cloud');
      expect(materializationRequest).toEqual(request);
      expect(options?.expectedAccount).toEqual(selectedAccount);
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      expect(options).not.toHaveProperty('nativeService');
      return { kind: 'httpHeaders' as const, headers: { Authorization: 'Bearer selected-account-token' } };
    },
    requestSelection: unavailable,
    async listAccounts(input, options) {
      expect(input).toEqual({ purpose: 'cloud' });
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return { status: 'complete' as const, accounts: [{ account: selectedAccount, displayName: 'Selected cloud account',
        state: 'connected' as const, connectedAccountOrigins: ['https://cloud.example.test'],
        connectedAccountBases: ['https://cloud.example.test'] }] };
    },
    async materializeListedAccount(input, options) {
      expect(input).toEqual({ purpose: 'cloud', account: selectedAccount, materialization: request });
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return { kind: 'httpHeaders' as const, headers: { Authorization: 'Bearer selected-account-token' } };
    },
    watch: unavailable,
  } satisfies ConnectedAccountsService;
  const http = publicTesting.createPluginHttpFixture({ async request(input) {
    expect(input.url).toBe('https://cloud.example.test/instances');
    expect(input.headers).toEqual({ Authorization: 'Bearer selected-account-token' });
    return { status: 200, headers: {}, body: new Uint8Array() };
  } });
  const plugin = definePlugin({ id: 'acme.portable-cloud', version: '1.0.0', actions: {
    list: { title: 'List cloud instances', surfaces: ['plugin'],
      execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } },
      run: async (_input, context) => {
        const binding = await context.services.connectedAccounts.getBinding('cloud', { signal: context.signal });
        if (!binding) throw new Error('Expected the selected Account binding');
        const materialized = await context.services.connectedAccounts.materialize('cloud', request, {
          expectedAccount: binding.account, signal: context.signal,
        });
        if (materialized.kind !== 'httpHeaders') throw new Error('Expected HTTP credentials');
        const listed = await context.services.connectedAccounts.listAccounts({ purpose: 'cloud' }, { signal: context.signal });
        const listedAccount = listed.accounts[0]?.account;
        if (!listedAccount) throw new Error('Expected the purpose target listing');
        expect(await context.services.connectedAccounts.materializeListedAccount({ purpose: 'cloud', account: listedAccount,
          materialization: request }, { signal: context.signal })).toEqual(materialized);
        const response = await context.services.http.request({ url: 'https://cloud.example.test/instances',
          method: 'GET', headers: materialized.headers, redirect: 'error' }, { signal: context.signal });
        return { account: binding.account, status: response.status,
          nativeCapabilities: nativeCapabilities.filter(capability => capability in context.services) };
      },
    },
  } });
  const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { connectedAccounts, http } });
  try {
    await expect(testkit.invokeAction('list', null)).resolves.toEqual({ account: selectedAccount, status: 200, nativeCapabilities: [] });
    await expect(testkit.invokeAction('list', null, { services: { connectedAccounts: undefined } }))
      .rejects.toMatchObject({ code: 'plugin_test_service_unavailable' });
  } finally { await testkit.dispose(); }
});

it.each(['daemon', 'account'] as const)('observes one registered read without running it and retires its subscription (%s)', async (localId) => {
  let runs = 0;
  let disposed = 0;
  const contexts: unknown[] = [];
  const inputSchema = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
  const resultSchema = defineProtocolObject({ done: defineProtocolLiteral(true) }, { policy: 'closed' });
  const observeRead = (input: Readonly<{ id: string }>, invalidate: import('../actions/contracts.js').PluginActionReadInvalidation, context: Readonly<{ signal: AbortSignal }>) => {
    expect(input).toEqual({ id: 'selected' });
    contexts.push(context);
    invalidate();
    return { dispose() { disposed++; } };
  };
  const plugin = definePlugin({ id: 'acme.read-observer', version: '1.0.0', actions: {
    daemon: { title: 'Read', surfaces: ['plugin'], readOnly: true, inputSchema, resultSchema,
      run: () => { runs++; return { done: true as const }; }, observeRead },
    account: { title: 'Read Account', surfaces: ['plugin'], readOnly: true, inputSchema, resultSchema,
      execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } },
      run: () => { runs++; return { done: true as const }; }, observeRead },
    write: { title: 'Write', surfaces: ['plugin'], inputSchema, resultSchema,
      run: () => { runs++; return { done: true as const }; }, observeRead },
  } });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
  const controller = new AbortController();
  const invalidate = Object.assign(vi.fn(), { retire: vi.fn() });
  try {
    await expect(kit.observeAction(localId, { id: '' }, invalidate)).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
    await expect(kit.observeAction('write', { id: 'selected' }, invalidate)).rejects.toMatchObject({ code: 'plugin_action_read_observation_unavailable' });
    const subscription = await kit.observeAction(localId, { id: 'selected' }, invalidate, { signal: controller.signal });
    expect(invalidate).toHaveBeenCalledOnce();
    expect(contexts).toHaveLength(1);
    expect(contexts[0]).toMatchObject({ plugin: { id: plugin.manifest.id }, contribution: { id: localId } });
    expect(runs).toBe(0);
    controller.abort();
    await subscription.dispose();
    expect(disposed).toBe(1);
    const ownedSubscription = await kit.observeAction(localId, { id: 'selected' }, invalidate);
    await kit.dispose();
    await ownedSubscription.dispose();
    expect(disposed).toBe(2);
  } finally { await kit.dispose(); }
  expect(disposed).toBe(2);
});

it('provides the fixed unavailable Action boundary fixture through public testing', () => {
  const error = publicTesting.createPluginActionHandlerUnavailableFixture();
  expect(error.code).toBe('plugin_action_handler_missing');
  expect(isPluginActionHandlerInvocationNotStartedAdvisory(error)).toBe(true);
  expect(error.data).toMatchObject({ name: 'PluginError', code: 'plugin_action_handler_missing', actionHandlerInvocation: 'notStarted' });
});

it.each(['status', 'undeclared'])('activates resource-only Account targets and enforces registration rights for %s', async (resourceId) => {
  const runtime = { read: () => 'Account resource', observe: () => ({ dispose() {} }) };
  const plugin = definePlugin({
    id: 'acme.account-resource-only', version: '1.0.0',
    resources: { status: { source: 'dynamic', kind: 'config', scope: 'global', contentType: 'text/plain',
      execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } }, runtime } },
  });
  const creatingTestkit = createPluginTestkit({ manifest: plugin.manifest, module: {
    activate: plugin.activate,
    activateAccount(api) { api.resources.registerDynamicResource(resourceId, runtime); },
  } });
  if (resourceId === 'undeclared') {
    await expect(creatingTestkit).rejects.toThrow();
  } else {
    const testkit = await creatingTestkit;
    try { expect(testkit.registration('resources', 'status')).toBeDefined(); }
    finally { await testkit.dispose(); }
  }
});

it.each([false, true])('retains optional native failure output in the public testkit (logs=%s)', async (withLogs) => {
  const instance = { adapter: { pluginId: 'acme.native-output', localId: 'resource' }, nativeResourceId: 'exact-resource' };
  function logs(candidate: typeof instance, request: import('../managed-services/contract.js').ManagedServiceNativeLogReadV1): Promise<import('../managed-services/contract.js').ManagedServiceNativeLogResultV1>;
  function logs(candidate: typeof instance, request: import('../managed-services/contract.js').ManagedServiceNativeLogWatchV1): Promise<import('../lifecycle.js').Disposable>;
  async function logs(candidate: typeof instance, request: import('../managed-services/contract.js').ManagedServiceNativeLogReadV1 | import('../managed-services/contract.js').ManagedServiceNativeLogWatchV1): Promise<import('../managed-services/contract.js').ManagedServiceNativeLogResultV1 | import('../lifecycle.js').Disposable> {
    if (request.kind === 'watch') {
      request.emit({ kind: 'unavailable', reason: 'unsupported' });
      return { dispose() {} };
    }
    const text = `${candidate.nativeResourceId}: native failure`;
    return { kind: 'page' as const, page: { sourceRevision: candidate.nativeResourceId,
      text: text.slice(0, request.maxBytes), nextCursor: null, truncated: text.length > request.maxBytes } };
  }
  const testkit = await createPluginTestkit({
    manifest: { schemaVersion: 2, id: instance.adapter.pluginId, version: '1.0.0', displayName: 'Native output',
      runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.js' },
      contributes: { projectNativeAdapters: [{ id: 'resource', files: ['resource.json'], roles: ['nativeServiceLifecycle'] }] } },
    module: { activate(api) {
      api.projectNativeAdapters.register('resource', { nativeServiceLifecycle: {
        async inspect() { return { phase: 'unknown', readiness: 'not_reported', endpoint: null }; },
        async stop() { return { status: 'stopped' }; },
        ...(withLogs ? { logs } satisfies Pick<NonNullable<PluginTestkitRegistrationByFamily['projectNativeAdapters']['nativeServiceLifecycle']>, 'logs'> : {}),
      } });
    } },
  });
  try {
    const lifecycle = testkit.registration('projectNativeAdapters', 'resource')?.nativeServiceLifecycle;
    expect(await lifecycle?.inspect(instance)).toEqual({ phase: 'unknown', readiness: 'not_reported', endpoint: null });
    expect(await lifecycle?.logs?.(instance, { kind: 'read', maxBytes: 8_192 })).toEqual(withLogs
      ? { kind: 'page', page: { sourceRevision: 'exact-resource', text: 'exact-resource: native failure', nextCursor: null, truncated: false } }
      : undefined);
    expect(await lifecycle?.stop(instance)).toEqual({ status: 'stopped' });
  } finally { await testkit.dispose(); }
});

it('refuses unsupported read observation in daemon and Account test hosts without running the target', async () => {
  const ref = { pluginId: 'acme.read-target', localId: 'read' };
  const plugin = definePlugin({ id: 'acme.observe-fixture', version: '1.0.0', actions: {
    daemon: { title: 'Observe', surfaces: ['plugin'], run: async (_input, context) => {
      await context.services.actions.observe(ref, null, () => undefined);
      return null;
    } },
    account: { title: 'Observe Account', surfaces: ['plugin'], execution: { target: 'account',
      account: { artifactId: 'portable', exportName: 'activate' } }, run: async (_input, context) => {
      await context.services.actions.observe(ref, null, () => undefined);
      return null;
    } },
  } });
  const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
  try {
    for (const id of ['daemon', 'account']) {
      await expect(testkit.invokeAction(id, null)).rejects.toMatchObject({ code: 'plugin_action_read_observation_unavailable' });
    }
  } finally { await testkit.dispose(); }
});

it('keeps rejected manifest field paths in public testkit errors', async () => {
  const plugin = definePlugin({
    id: 'acme.manifest-diagnostics',
    version: '1.0.0',
    ui: {
      renderers: [{
        id: 'overview-renderer', kind: 'declarative',
        root: { kind: 'text', text: 'Overview' },
        ...{ unsupportedRendererField: true },
      }],
    },
  });

  await expect(createPluginTestkit({ manifest: plugin.manifest, module: plugin }))
    .rejects.toThrow('contributes.ui.renderers.0.unsupportedRendererField');
});

it('refuses a Machine-origin request for an Account Action before its effects', async () => {
  let effects = 0;
  const definition = definePlugin({ id: 'acme.portable-origin', version: '1.0.0', actions: {
    receive: { title: 'Read Account data', surfaces: ['plugin'], placementBindings: [],
      execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } },
      run: async () => { effects += 1; return { accepted: true }; },
    },
  } });
  const account = await createPluginTestkit({ manifest: definition.manifest, module: definition });
  const caller = await createPluginTestkit({ manifest: actionManifest('acme.origin-caller', 'send', ['cli']), actionTargets: [account],
    module: { activate(api) { api.actions.register('send', async (_input, context) => {
      try {
        await context.services.actions.executeWithExecutionOrigin({ pluginId: definition.manifest.id, localId: 'receive' }, null);
        return { notStarted: false, code: 'unexpected_success' };
      } catch (error) {
        return { notStarted: isPluginActionHandlerInvocationNotStartedAdvisory(error), code: isPluginError(error) ? error.code : 'unexpected' };
      }
    }); } },
  });
  try {
    expect(await caller.invokeAction('send', null)).toEqual({ notStarted: true, code: 'plugin_action_execution_origin_unavailable' });
    expect(effects).toBe(0);
  } finally { await caller.dispose(); await account.dispose(); }
});

const agentManifest = {
  ...manifest,
  contributes: {
    agents: [{
      id: 'assistant',
      title: 'Assistant',
      runtime: { kind: 'custom' },
      primary: 'sessions',
      capabilities: {
        surfaces: ['terminal'],
        sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
      },
    }],
  },
} satisfies PluginManifest;

const mcpManifest = {
  ...manifest,
  contributes: {
    actions: manifest.contributes.actions,
    mcp: {
      servers: [{ id: 'tools', title: 'Tools', kind: 'dynamic' }],
      discoverySources: [],
    },
  },
} satisfies PluginManifest;

function actionManifest(
  pluginId: string,
  actionId: string,
  surfaces: readonly ('cli' | 'plugin')[],
  readOnly?: boolean,
): PluginManifest {
  return {
    schemaVersion: 2,
    id: pluginId,
    version: '1.0.0',
    displayName: pluginId,
    engines: { happier: '^0.3.0' },
    runtime: { apiVersion: 1 },
    contributes: {
      actions: [{
        id: actionId,
      title: actionId,
      execution: { target: 'daemon' },
      scopes: ['global'],
        surfaces: [...surfaces],
        ...(readOnly === undefined ? {} : { readOnly }),
        ...(surfaces.includes('cli') ? { placementBindings: ['commandPalette'] as const } : {}),
        dangerLevel: 'safe',
      }],
    },
  };
}

const testkitTargetedOperationInputSchema = defineProtocolObject({
  title: defineProtocolString(),
}, { policy: 'closed' });
const testkitTargetedOperationResultSchema = defineProtocolObject({
  accepted: defineProtocolUnion([
    defineProtocolLiteral(true),
    defineProtocolLiteral(false),
  ]),
}, { policy: 'closed' });
const testkitTargetedOperationProtocol = defineContributionProtocol({
  id: 'acme.testkit/providers',
  version: 1,
  operations: {
    publish: {
      required: true,
      input: { kind: 'protocolDefined', schema: testkitTargetedOperationInputSchema },
      resultSchema: testkitTargetedOperationResultSchema,
      action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    },
  },
});
const testkitTargetedTargetDefinition = definePlugin({
  id: 'acme.testkit.target',
  version: '1.0.0',
  contributionPoints: {
    providers: testkitTargetedOperationProtocol.point({ maxContributionsPerContributor: 1 }),
  },
  actions: {
    send: {
      title: 'Send provider request',
      execution: { target: 'daemon' },
      scopes: ['global'],
      surfaces: ['cli'],
      dangerLevel: 'safe',
      run: async () => null,
    },
  },
});

type TestkitTargetedOperationHandle = AdmittedTargetedOperationExecutionHandle;
type TestkitTargetedOperationRef = { current: TestkitTargetedOperationHandle | undefined };
type ColdManifestTargetedContribution = Readonly<{
  operations: Readonly<{
    publish: TestkitTargetedOperationHandle;
  }>;
}>;
function createTargetedOperationTargetModule(
  operation: TestkitTargetedOperationRef,
) {
  return {
    activate(api: PluginApi) {
      api.actions.register('send', async (_input, context) => {
        if (operation.current === undefined) {
          throw new Error('No current testkit targeted operation was captured.');
        }
        return (await context.services.actions.executeAdmittedTargetedOperationWithExecutionOrigin(
          operation.current,
          { title: 'Ready' },
        )).result;
      });
    },
  };
}

function defineTargetedOperationContributor(
  pluginId: string,
  actionId: string,
  contributionIds: readonly string[] = ['primary'],
) {
  return definePlugin({
    id: pluginId,
    version: '1.0.0',
    actions: {
      [actionId]: {
        title: actionId,
        execution: { target: 'daemon' },
        scopes: ['global'],
        surfaces: ['plugin'],
        inputSchema: testkitTargetedOperationInputSchema.jsonSchema,
        resultSchema: testkitTargetedOperationResultSchema.jsonSchema,
        dangerLevel: 'safe',
        run: async () => ({ accepted: true }),
      },
    },
    contributesTo: {
      'acme.testkit.target': {
        providers: Object.fromEntries(contributionIds.map((contributionId) => [
          contributionId,
          testkitTargetedOperationProtocol.contribute({
            operations: {
              publish: testkitTargetedOperationProtocol.operations.publish.bind(actionId),
            },
          }),
        ])),
      },
    },
  });
}

const voiceManifest = {
  ...manifest,
  contributes: {
    voiceProviders: [{
      id: 'speech',
      title: 'Speech',
      kind: 'speech',
      roles: ['conversation_tts'],
      platforms: ['web'],
      settings: {
        schemaVersion: 2,
        fields: [{
          id: 'voiceName',
          title: 'Voice',
          schema: { type: 'string', minLength: 1, maxLength: 256 },
          default: 'voice-a',
          presentation: { control: 'text' },
        }, {
          id: 'format',
          title: 'Audio format',
          schema: { type: 'string', enum: ['mp3', 'wav'] },
          default: 'wav',
          presentation: {
            control: 'select',
            options: [
              { title: 'MP3', value: 'mp3' },
              { title: 'WAV', value: 'wav' },
            ],
          },
        }],
      },
    }],
  },
} satisfies PluginManifest;

function voiceRuntime(): RegisteredVoiceProviderRuntime {
  return {
    kind: 'speech',
    synthesize: async (request: VoiceSpeechSynthesizeRequest) => ({
      requestId: request.requestId,
      bytes: new Uint8Array(),
      mimeType: 'audio/wav',
    }),
  };
}

function mcpRuntime(dispose: PluginMcpServerRuntime['dispose']): PluginMcpServerRuntime {
  return {
    async listTools() { return { items: [] }; },
    async callTool() { return { content: [] }; },
    async listResources() { return { items: [] }; },
    async listResourceTemplates() { return { items: [] }; },
    async readResource() { return { contents: [] }; },
    async subscribeResource() { return { dispose() {} }; },
    async listPrompts() { return { items: [] }; },
    async getPrompt() { return { messages: [] }; },
    dispose,
  };
}

const agentFactory: AgentRuntimeFactory = async () => ({
  sessions: {
    open: async () => { throw new Error('not invoked'); },
  },
});

const sessionRunnerFactory = Object.freeze({
  module: './agent/runtime.js',
  export: 'createSessionRunner',
  runtimeApiVersion: 1 as const,
});

type PublicRuntimeRegistrationFamily = {
  [TFamily in PluginRuntimeRegistration['family']]:
  (typeof DEFINE_PLUGIN_FAMILY_POLICY_V2)[TFamily] extends { readonly hostPrivate: true } ? never : TFamily;
}[PluginRuntimeRegistration['family']];

type MissingPluginTestkitRegistrationFamily = {
  [TFamily in PublicRuntimeRegistrationFamily]:
  PluginTestkit['registration'] extends (
    family: TFamily,
    localId: string,
  ) => Extract<PluginRuntimeRegistration, { family: TFamily }>['value'] | undefined
    ? never
    : TFamily;
}[PublicRuntimeRegistrationFamily];

type UnexpectedPluginTestkitRegistrationFamily = Exclude<
  keyof PluginTestkitRegistrationByFamily,
  PublicRuntimeRegistrationFamily
>;

function assertPublicRegistrationLookupTypes(testkit: PluginTestkit): void {
  const eventHandler = testkit.registration('events', 'watch-item');
  const mcpDiscoveryHandler = testkit.registration('mcp.discoverySources', 'catalog');
  const requestInterceptor = testkit.registration('requestInterceptors', 'api-policy');

  expectTypeOf(eventHandler).toEqualTypeOf<PluginEventHandler | undefined>();
  expectTypeOf(mcpDiscoveryHandler).toEqualTypeOf<PluginMcpDiscoveryHandler | undefined>();
  expectTypeOf(requestInterceptor).toEqualTypeOf<PluginApi['interceptors']['register'] extends (
    localId: string,
    interceptor: infer TInterceptor,
  ) => void ? TInterceptor | undefined : never>();
}

function readCanonicalTestkitActionResult(testkit: PluginTestkit): Promise<JsonValue | null> {
  return testkit.invokeAction('echo', null);
}

describe('createPluginTestkit', () => {
  it('rejects HostAccess capabilities that remain deferred from public authoring', async () => {
    const deferredRequests = [
      { capability: 'browser', scope: { operations: ['read'] } },
      { capability: 'clipboard', scope: { access: ['read'] } },
      { capability: 'externalLinks', scope: { origins: ['https://links.example.com'] } },
    ] as const;

    for (const request of deferredRequests) {
      const manifestWithDeferredAccess = {
        ...manifest,
        hostAccess: {
          required: [{ id: 'deferred-access', reason: 'Exercise the public boundary.', ...request }],
          optional: [],
        },
      } as unknown as PluginTestkitOptions['manifest'];
      await expect(createPluginTestkit({
        manifest: manifestWithDeferredAccess,
        module: { activate() {} },
      })).rejects.toThrow('deferred from public plugin authoring');
    }
  });

  it('records a declared request interceptor without simulating the canonical fetch-policy chain', async () => {
    const manifestWithRequestInterceptors = {
      ...manifest,
      contributes: {
        ...manifest.contributes,
        requestInterceptors: [{
          id: 'api-policy',
          origins: ['https://intercept.example.com'],
          methods: ['GET'],
        }],
      },
    } as unknown as PluginTestkitOptions['manifest'];
    const interceptor = vi.fn(async (request: {
      url: string;
      method: HttpMethod;
      headers: Readonly<Record<string, string>>;
    }) => ({ decision: 'continue' as const, request }));

    const testkit = await createPluginTestkit({
      manifest: manifestWithRequestInterceptors,
      module: {
        activate(api) {
          api.actions.register('echo', async () => null);
          api.interceptors.register('api-policy', interceptor);
        },
      },
    });

    try {
      expect(testkit.registrations()).toContainEqual({
        family: 'requestInterceptors',
        localId: 'api-policy',
      });
      expect(testkit.registration('requestInterceptors', 'api-policy')).toBe(interceptor);
      expect(interceptor).not.toHaveBeenCalled();
    } finally {
      await testkit.dispose();
    }
  });

  it('normalizes a void handler result to the canonical validated null result', async () => {
    const testkit = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', () => undefined);
        },
      },
    });

    try {
      await expect(testkit.invokeAction('echo', null)).resolves.toBeNull();
      expectTypeOf(readCanonicalTestkitActionResult).returns.toEqualTypeOf<Promise<JsonValue | null>>();
    } finally {
      await testkit.dispose();
    }
  });

  it('rebuilds a direct action failure from its canonical published payload', async () => {
    const cause = new Error('credential secret');
    const original = new PluginError({
      code: 'fixture_provider_failed',
      message: 'provider credential is secret',
      retryable: true,
      details: { credential: 'secret' },
      remediation: {
        kind: 'openSettings',
        path: 'accounts/acme',
      },
      diagnostics: [{ code: 'fixture_diagnostic', severity: 'error', message: 'private' }],
    }, { cause });
    const testkit = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', () => {
            throw original;
          });
        },
      },
    });

    try {
      const received = await testkit.invokeAction('echo', null).catch((error: unknown) => error);

      expect(isPluginError(received)).toBe(true);
      if (!isPluginError(received)) {
        throw new Error('Expected a PluginError');
      }
      // The error is rebuilt from the canonical payload, never transported as
      // an object: identity and `cause` do not survive, the contract does.
      expect(received).not.toBe(original);
      expect(received).toMatchObject({
        code: 'fixture_provider_failed',
        message: 'provider credential is secret',
        retryable: true,
        details: { credential: 'secret' },
        remediation: { kind: 'openSettings', path: 'accounts/acme' },
        diagnostics: [{ code: 'fixture_diagnostic', severity: 'error', message: 'private' }],
      });
      expect(Object.hasOwn(received, 'cause')).toBe(false);
      expect(received.data).toEqual(original.data);
    } finally {
      await testkit.dispose();
    }
  });

  it('rebuilds a direct Action failure with the stable code and multibyte message projection', async () => {
    const message = `ACTION_FAILURE_MARKER ${'🚫'.repeat(700)}`;
    const testkit = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', () => {
            throw new PluginError({
              code: 'Provider Failure',
              message,
            });
          });
        },
      },
    });

    try {
      const received = await testkit.invokeAction('echo', null).catch((error: unknown) => error);

      expect(isPluginError(received)).toBe(true);
      if (!isPluginError(received)) throw new Error('Expected a PluginError');
      expect(received.code).toBe('plugin_action_execution_failed');
      expect(received.message).toBe(message);
    } finally {
      await testkit.dispose();
    }
  });

  it('carries a target plugin canonical failure payload to its plugin caller', async () => {
    const cause = new Error('credential secret');
    const original = new PluginError({
      code: 'fixture_provider_failed',
      message: 'provider credential is secret',
      retryable: true,
      details: { credential: 'secret' },
      remediation: {
        kind: 'openSettings',
        path: 'accounts/acme',
      },
      diagnostics: [{ code: 'fixture_diagnostic', severity: 'error', message: 'private' }],
    }, { cause });
    const target = await createPluginTestkit({
      manifest: actionManifest('acme.target', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', () => {
            throw original;
          });
        },
      },
    });
    const caller = await createPluginTestkit({
      manifest: actionManifest('acme.caller', 'send', ['cli']),
      actionTargets: [target],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.target', localId: 'receive' },
            null,
          ));
        },
      },
    });

    try {
      const received = await caller.invokeAction('send', null).catch((error: unknown) => error);

      expect(isPluginError(received)).toBe(true);
      if (!isPluginError(received)) {
        throw new Error('Expected a PluginError');
      }
      // Plugins are trusted code: the target's own code, retryable signal and
      // published payload reach the calling plugin.
      expect(received).not.toBe(original);
      expect(received).toMatchObject({
        code: 'fixture_provider_failed',
        message: 'provider credential is secret',
        retryable: true,
        details: { credential: 'secret' },
        remediation: { kind: 'openSettings', path: 'accounts/acme' },
        diagnostics: [{ code: 'fixture_diagnostic', severity: 'error', message: 'private' }],
      });
      expect(Object.hasOwn(received, 'cause')).toBe(false);
      expect(received.data).toEqual(original.data);
    } finally {
      await caller.dispose();
      await target.dispose();
    }
  });

  it('uses the host-owned current materialization resolver to stamp each immediate caller through nested contributed Actions', async () => {
    const gamma = await createPluginTestkit({
      manifest: actionManifest('acme.gamma', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', async (_input, context) => {
            if (context.caller?.kind !== 'plugin') {
              throw new Error('Expected a host-stamped plugin caller');
            }
            return {
              surface: context.surface,
              callerPluginId: context.caller.pluginId,
              callerContribution: context.caller.contribution.qualifiedId,
              callerMaterialization: context.caller.materialization ?? null,
            };
          });
        },
      },
    });
    const betaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.beta', 'relay', ['plugin']),
      actionTargets: [gamma],
      module: {
        activate(api) {
          api.actions.register('relay', async (_input, context) => {
            if (context.caller?.kind !== 'plugin') {
              throw new Error('Expected a host-stamped plugin caller');
            }
            const caller = context.caller;
            if (!caller.materialization) {
              throw new Error('Expected a materialized testkit caller');
            }
            const gamma = await context.services.actions.execute(
              { pluginId: 'acme.gamma', localId: 'receive' },
              { upstreamCaller: caller.pluginId },
            );
            return {
              // Contributed Actions return strict JSON, so retain the caller
              // proof as a JSON projection rather than returning its runtime
              // invocation object directly.
              caller: {
                kind: caller.kind,
                pluginId: caller.pluginId,
                contribution: {
                  id: caller.contribution.id,
                  qualifiedId: caller.contribution.qualifiedId,
                },
                occurrenceId: caller.occurrenceId,
                sourceCustody: caller.sourceCustody,
                materialization: {
                  pluginId: caller.materialization.pluginId,
                  machineId: caller.materialization.machineId,
                  materializationId: caller.materialization.materializationId,
                },
                executionOrigin: caller.executionOrigin ?? null,
                ...(caller.originSurface === undefined ? {} : { originSurface: caller.originSurface }),
              },
              // The canonical contributed-Action owner represents a successful
              // void handler result as JSON null.
              gamma: gamma === undefined ? null : gamma,
            };
          });
        },
      },
    };
    const beta = await createPluginTestkit(betaOptions);
    let alphaMaterialization: PluginMachineMaterializationRefV1 = Object.freeze({
      pluginId: 'acme.alpha',
      machineId: 'machine-alpha',
      materializationId: 'materialization-alpha-current',
    });
    const resolveAlphaMaterialization = vi.fn(() => alphaMaterialization);
    const alphaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      resolveCurrentPluginMaterializationRef: resolveAlphaMaterialization,
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.beta', localId: 'relay' },
            null,
          ));
        },
      },
    };
    const alpha = await createPluginTestkit(alphaOptions);

    try {
      await expect(alpha.invokeAction('send', null)).resolves.toEqual({
        caller: {
          kind: 'plugin',
          pluginId: 'acme.alpha',
          contribution: {
            id: 'send',
            qualifiedId: 'acme.alpha/actions/send',
          },
          occurrenceId: expect.any(String),
          sourceCustody: {
            kind: 'development',
            registeredRootId: 'plugin-testkit:acme.alpha',
          },
          materialization: alphaMaterialization,
          executionOrigin: { serverIdentityId: 'srv_plugin_testkit', materializationRef: alphaMaterialization },
          originSurface: 'cli',
        },
        gamma: {
          surface: 'plugin',
          callerPluginId: 'acme.beta',
          callerContribution: 'acme.beta/actions/relay',
          callerMaterialization: {
            pluginId: 'acme.beta',
            machineId: 'plugin-testkit-machine',
            materializationId: 'plugin-testkit-acme.beta',
          },
        },
      });
      alphaMaterialization = Object.freeze({
        pluginId: 'acme.alpha',
        machineId: 'machine-alpha',
        materializationId: 'materialization-alpha-replacement',
      });
      await expect(alpha.invokeAction('send', null)).resolves.toMatchObject({
        caller: {
          materialization: alphaMaterialization,
          executionOrigin: { serverIdentityId: 'srv_plugin_testkit', materializationRef: alphaMaterialization },
        },
      });
    } finally {
      await alpha.dispose();
      await beta.dispose();
      await gamma.dispose();
    }
  });

  it('returns a contributed Action result when the host-stamped caller materialization changes while it runs', async () => {
    let alphaMaterialization: PluginMachineMaterializationRefV1 = Object.freeze({
      pluginId: 'acme.alpha',
      machineId: 'machine-alpha',
      materializationId: 'materialization-alpha-before',
    });
    const targetHandler = vi.fn(async () => {
      alphaMaterialization = Object.freeze({
        pluginId: 'acme.alpha',
        machineId: 'machine-alpha',
        materializationId: 'materialization-alpha-after',
      });
      return { accepted: true };
    });
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      resolveCurrentPluginMaterializationRef: () => alphaMaterialization,
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.beta', localId: 'receive' },
            null,
          ));
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).resolves.toEqual({ accepted: true });
      expect(targetHandler).toHaveBeenCalledOnce();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('returns a host-stamped exact target execution origin through the contributed-Action testkit path', async () => {
    const targetHandler = vi.fn(async () => ({ accepted: true }));
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      resolveCurrentPluginMaterializationRef: () => Object.freeze({
        pluginId: 'acme.alpha',
        machineId: 'machine-alpha',
        materializationId: 'materialization-alpha-current',
      }),
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.executeWithExecutionOrigin(
            { pluginId: 'acme.beta', localId: 'receive' },
            { title: 'Ready' },
          ));
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).resolves.toEqual({
        result: { accepted: true },
        executionOrigin: {
          serverIdentityId: 'srv_plugin_testkit',
          materializationRef: {
            pluginId: 'acme.beta',
            machineId: 'plugin-testkit-machine',
            materializationId: 'plugin-testkit-acme.beta',
          },
        },
      });
      expect(targetHandler).toHaveBeenCalledOnce();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('derives a fixture-only targeted snapshot from declared contributors and preserves generation currentness', async () => {
    const handlerG = vi.fn(async () => ({ accepted: true }));
    const betaGDefinition = defineTargetedOperationContributor(
      'acme.testkit.contributor',
      'publish-provider',
    );
    const betaG = await createPluginTestkit({
      manifest: betaGDefinition.manifest,
      module: {
        activate(api) {
          api.actions.register('publish-provider', handlerG);
        },
      },
    });
    const operationG: TestkitTargetedOperationRef = { current: undefined };
    const alphaG = await createPluginTestkit({
      manifest: testkitTargetedTargetDefinition.manifest,
      targetedContributionContributors: [betaG],
      module: createTargetedOperationTargetModule(operationG),
    });

    try {
      const fixtureG = alphaG.readTargetedContributionFixture(
        testkitTargetedTargetDefinition.contributionPoints.providers,
      );
      expect(fixtureG.contributions).toHaveLength(1);
      expect(fixtureG.contributions[0]).toMatchObject({
        contributor: {
          pluginId: 'acme.testkit.contributor',
          contributionId: 'primary',
        },
        protocol: { id: 'acme.testkit/providers', version: 1 },
      });
      expect(fixtureG.contributions[0]).not.toHaveProperty('descriptor');
      expect(fixtureG.contributions[0]).not.toHaveProperty('surfaces');
      expectTypeOf(fixtureG.contributions[0]).not.toHaveProperty('descriptor');
      expectTypeOf(fixtureG.contributions[0]).not.toHaveProperty('surfaces');
      const issuedG = alphaG.issueAdmittedTargetedOperation({
        point: testkitTargetedTargetDefinition.contributionPoints.providers,
        contributor: {
          testkit: betaG,
          contributionId: 'primary',
        },
        role: 'publish',
      });
      expect(Object.getOwnPropertyNames(issuedG)).toEqual(['identity']);
      expect(Object.getOwnPropertySymbols(issuedG)).toEqual([]);
      expect(issuedG.identity).toMatchObject({
        target: { pluginId: 'acme.testkit.target' },
        point: {
          pointId: 'providers',
          protocol: { id: 'acme.testkit/providers', version: 1 },
        },
        contributor: {
          pluginId: 'acme.testkit.contributor',
          contributionId: 'primary',
        },
        role: 'publish',
      });

      const original = issuedG;
      operationG.current = original;
      await expect(alphaG.invokeAction('send', null)).resolves.toEqual({ accepted: true });
      expect(handlerG).toHaveBeenCalledOnce();

      operationG.current = Object.freeze({ ...original }) as typeof original;
      await expect(alphaG.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_admitted_targeted_operation_handle_invalid',
      });
      operationG.current = Object.freeze({
        identity: Object.freeze({
          target: Object.freeze({ ...original!.identity.target }),
          point: Object.freeze({
            pointId: original!.identity.point.pointId,
            protocol: Object.freeze({ ...original!.identity.point.protocol }),
          }),
          contributor: Object.freeze({ ...original!.identity.contributor }),
          role: original!.identity.role,
        }),
      }) as NonNullable<typeof original>;
      await expect(alphaG.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_admitted_targeted_operation_handle_invalid',
      });
      expect(handlerG).toHaveBeenCalledOnce();

      await betaG.dispose();
      expect(alphaG.readTargetedContributionFixture(
        testkitTargetedTargetDefinition.contributionPoints.providers,
      ).contributions).toEqual([]);
      operationG.current = original;
      await expect(alphaG.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_action_generation_retired',
      });

      let acceptedH = true;
      const handlerH = vi.fn(async () => ({ accepted: acceptedH }));
      const betaHDefinition = defineTargetedOperationContributor(
        'acme.testkit.contributor',
        'publish-provider',
      );
      const betaH = await createPluginTestkit({
        manifest: betaHDefinition.manifest,
        module: {
          activate(api) {
            api.actions.register('publish-provider', handlerH);
          },
        },
      });
      const operationH: TestkitTargetedOperationRef = { current: undefined };
      const replacementProtocol = defineContributionProtocol({
        id: testkitTargetedOperationProtocol.id,
        version: testkitTargetedOperationProtocol.version,
        operations: {
          publish: {
            required: true,
            input: { kind: 'protocolDefined', schema: testkitTargetedOperationInputSchema },
            resultSchema: defineProtocolObject({ accepted: defineProtocolLiteral(false) }, { policy: 'closed' }),
            action: { surfaces: ['plugin'], dangerLevel: 'safe' },
          },
        },
      });
      const alphaH = await createPluginTestkit({
        manifest: {
          ...testkitTargetedTargetDefinition.manifest,
          contributes: {
            ...testkitTargetedTargetDefinition.manifest.contributes,
            pluginContributionPoints: [{
              id: 'providers',
              ...replacementProtocol.point({ maxContributionsPerContributor: 1 }),
            }],
          },
        },
        targetedContributionContributors: [betaH],
        module: createTargetedOperationTargetModule(operationH),
      });
      try {
        const freshH = alphaH.issueAdmittedTargetedOperation({
          point: testkitTargetedTargetDefinition.contributionPoints.providers,
          contributor: { testkit: betaH, contributionId: 'primary' },
          role: 'publish',
        });
        expect(freshH.identity.contributor.occurrenceId)
          .not.toBe(original.identity.contributor.occurrenceId);

        operationH.current = original;
        await expect(alphaH.invokeAction('send', null)).rejects.toMatchObject({
          code: 'plugin_action_generation_retired',
        });
        expect(handlerH).not.toHaveBeenCalled();

        operationH.current = freshH;
        // The replacement has the same public protocol identity but distinct
        // admitted bytes. Parser reuse cannot escape its owning occurrence.
        await expect(alphaH.invokeAction('send', null)).rejects.toMatchObject({
          code: 'plugin_targeted_operation_result_invalid',
        });
        acceptedH = false;
        await expect(alphaH.invokeAction('send', null)).resolves.toEqual({ accepted: false });
        expect(handlerH).toHaveBeenCalledTimes(2);
      } finally {
        await alphaH.dispose();
        await betaH.dispose();
      }
    } finally {
      await alphaG.dispose();
      await betaG.dispose();
    }
  });

  it('executes a self-contributed operation within the target plugin current occurrence', async () => {
    let kit: PluginTestkit;
    let point: TargetedContributionPointRef;
    const plugin = definePlugin({
      id: 'acme.testkit.self-target', version: '1.0.0',
      contributionPoints: {
        providers: testkitTargetedOperationProtocol.point({ maxContributionsPerContributor: 1 }),
      },
      actions: {
        send: { title: 'Use own contribution', surfaces: ['cli'], dangerLevel: 'safe',
          async run(_input, context) {
            const operation = kit.issueAdmittedTargetedOperation({
              point,
              contributor: { testkit: kit, contributionId: 'own' }, role: 'publish',
            });
            return (await context.services.actions.executeAdmittedTargetedOperationWithExecutionOrigin(
              operation, { title: 'Ready' },
            )).result;
          } },
        publish: { title: 'Own publisher', surfaces: ['plugin'], dangerLevel: 'safe',
          inputSchema: testkitTargetedOperationInputSchema.jsonSchema,
          resultSchema: testkitTargetedOperationResultSchema.jsonSchema,
          async run(input, context) {
            expect(context.caller).toMatchObject({ kind: 'plugin', pluginId: 'acme.testkit.self-target' });
            return { accepted: testkitTargetedOperationInputSchema.parse(input).title === 'Ready' };
          } },
      },
      contributesTo: { 'acme.testkit.self-target': { providers: {
        own: testkitTargetedOperationProtocol.contribute({ operations: {
          publish: testkitTargetedOperationProtocol.operations.publish.bind('publish'),
        } }),
      } } },
    });
    point = plugin.contributionPoints.providers;
    kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    try {
      const snapshot = kit.readTargetedContributionFixture(plugin.contributionPoints.providers);
      expect(snapshot.contributions).toHaveLength(1);
      expect(snapshot.contributions[0]?.contributor.occurrenceId).toBe(snapshot.occurrenceId);
      await expect(kit.invokeAction('send', null)).resolves.toEqual({ accepted: true });
    } finally { await kit.dispose(); }
    await expect(createPluginTestkit({ manifest: plugin.manifest, module: {
      activate(api) {
        return plugin.activate({ ...api, actions: { ...api.actions, register(id, run) {
          if (id !== 'publish') api.actions.register(id, run);
        } } });
      },
    } })).rejects.toThrow(/actions\/publish/u);
  });

  it('retains known targeted-operation roles while omitting an additive future role', async () => {
    const contributorDefinition = defineTargetedOperationContributor(
      'acme.testkit.additive-contributor',
      'publish-provider',
    );
    const declaredActions = contributorDefinition.manifest.contributes.actions ?? [];
    const declaredContribution = contributorDefinition.manifest.contributes.targetedPluginContributions?.[0];
    if (!declaredContribution) throw new Error('Expected one targeted contribution fixture.');
    const contributorManifest: PluginManifest = {
      ...contributorDefinition.manifest,
      contributes: {
        ...contributorDefinition.manifest.contributes,
        actions: [
          ...declaredActions,
          {
            id: 'publish-future-provider',
            title: 'Publish future provider',
            execution: { target: 'daemon' },
            scopes: ['global'],
            surfaces: ['plugin'],
            inputSchema: testkitTargetedOperationInputSchema.jsonSchema,
            resultSchema: testkitTargetedOperationResultSchema.jsonSchema,
            dangerLevel: 'safe',
          },
        ],
        targetedPluginContributions: [{
          ...declaredContribution,
          operations: {
            ...(declaredContribution.operations ?? {}),
            futurePublish: 'publish-future-provider',
          },
        }],
      },
    };
    const contributor = await createPluginTestkit({
      manifest: contributorManifest,
      module: {
        activate(api) {
          api.actions.register('publish-provider', async () => ({ accepted: true }));
          api.actions.register('publish-future-provider', async () => ({ accepted: true }));
        },
      },
    });
    const operation: TestkitTargetedOperationRef = { current: undefined };
    const target = await createPluginTestkit({
      manifest: testkitTargetedTargetDefinition.manifest,
      targetedContributionContributors: [contributor],
      module: createTargetedOperationTargetModule(operation),
    });

    try {
      const snapshot = target.readTargetedContributionFixture(
        testkitTargetedTargetDefinition.contributionPoints.providers,
      );
      expect(snapshot.contributions).toHaveLength(1);
      expect(Object.keys(snapshot.contributions[0]!.operations)).toEqual(['publish']);
    } finally {
      await target.dispose();
      await contributor.dispose();
    }
  });

  it('refuses an original admitted handle after only its target generation is replaced', async () => {
    const targetHandler = vi.fn(async () => ({ accepted: true }));
    const contributorDefinition = defineTargetedOperationContributor(
      'acme.testkit.target-currentness-contributor',
      'publish-provider',
    );
    const contributor = await createPluginTestkit({
      manifest: contributorDefinition.manifest,
      module: {
        activate(api) {
          api.actions.register('publish-provider', targetHandler);
        },
      },
    });
    const operationG: TestkitTargetedOperationRef = { current: undefined };
    const targetG = await createPluginTestkit({
      manifest: testkitTargetedTargetDefinition.manifest,
      targetedContributionContributors: [contributor],
      module: createTargetedOperationTargetModule(operationG),
    });

    let original: TestkitTargetedOperationHandle | undefined;
    try {
      original = targetG.issueAdmittedTargetedOperation({
        point: testkitTargetedTargetDefinition.contributionPoints.providers,
        contributor: { testkit: contributor, contributionId: 'primary' },
        role: 'publish',
      });
    } finally {
      await targetG.dispose();
    }
    if (original === undefined) {
      throw new Error('Expected target generation G to retain its admitted operation.');
    }

    const operationH: TestkitTargetedOperationRef = { current: undefined };
    const targetH = await createPluginTestkit({
      manifest: testkitTargetedTargetDefinition.manifest,
      targetedContributionContributors: [contributor],
      module: createTargetedOperationTargetModule(operationH),
    });

    try {
      const fresh = targetH.issueAdmittedTargetedOperation({
        point: testkitTargetedTargetDefinition.contributionPoints.providers,
        contributor: { testkit: contributor, contributionId: 'primary' },
        role: 'publish',
      });

      operationH.current = original;
      await expect(targetH.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_action_generation_retired',
      });
      expect(targetHandler).not.toHaveBeenCalled();

      operationH.current = fresh;
      await expect(targetH.invokeAction('send', null)).resolves.toEqual({ accepted: true });
      expect(targetHandler).toHaveBeenCalledOnce();
    } finally {
      await targetH.dispose();
      await contributor.dispose();
    }
  });

  it('parses admitted targeted-operation input and result through the target protocol', async () => {
    // C1 parity: production carries the target's parser pair on the opaque
    // handle and parses around the incumbent Action invocation. A testkit that
    // dropped them would pass an author's test where production rejects.
    let contributorResult: unknown = { accepted: true };
    const contributorHandler = vi.fn(async () => contributorResult);
    // The contributor declares looser schemas than the target protocol, so
    // only the target's own parser pair can reject a wrong input or result.
    const contributorDefinition = definePlugin({
      id: 'acme.testkit.contributor',
      version: '1.0.0',
      actions: {
        'publish-provider': {
          title: 'publish-provider',
          execution: { target: 'daemon' },
          scopes: ['global'],
          surfaces: ['plugin'],
          inputSchema: { type: 'object' },
          resultSchema: { type: 'object' },
          dangerLevel: 'safe',
          run: async () => ({ accepted: true }),
        },
      },
      contributesTo: {
        'acme.testkit.target': {
          providers: {
            primary: testkitTargetedOperationProtocol.contribute({
              operations: {
                publish: testkitTargetedOperationProtocol.operations.publish.bind('publish-provider'),
              },
            }),
          },
        },
      },
    });
    const contributor = await createPluginTestkit({
      manifest: contributorDefinition.manifest,
      module: {
        activate(api) {
          api.actions.register('publish-provider', contributorHandler as never);
        },
      },
    });
    const operation: TestkitTargetedOperationRef = { current: undefined };
    const target = await createPluginTestkit({
      manifest: testkitTargetedTargetDefinition.manifest,
      targetedContributionContributors: [contributor],
      module: {
        activate(api: PluginApi) {
          api.actions.register('send', async (input, context): Promise<JsonValue> => {
            if (operation.current === undefined) throw new Error('No captured operation.');
            try {
              const result = await context.services.actions.executeAdmittedTargetedOperation(
                operation.current,
                input as never,
              );
              // The captured handle's default result type still admits `void`;
              // an Action handler may only publish JSON, and this protocol's
              // result schema always yields an object.
              return { ok: true, result: result ?? null };
            } catch (error) {
              return {
                ok: false,
                code: isPluginError(error) ? error.code : 'not_a_plugin_error',
                notStarted: isPluginActionHandlerInvocationNotStartedAdvisory(error),
              };
            }
          });
        },
      },
    });

    try {
      operation.current = target.issueAdmittedTargetedOperation({
        point: testkitTargetedTargetDefinition.contributionPoints.providers,
        contributor: { testkit: contributor, contributionId: 'primary' },
        role: 'publish',
      });

      await expect(target.invokeAction('send', { title: 'Ready' })).resolves.toEqual({
        ok: true,
        result: { accepted: true },
      });
      expect(contributorHandler).toHaveBeenCalledOnce();

      // Input the target protocol does not admit never reaches the contributor.
      await expect(target.invokeAction('send', { title: 7 })).resolves.toEqual({
        ok: false,
        code: 'plugin_targeted_operation_input_invalid',
        notStarted: true,
      });
      expect(contributorHandler).toHaveBeenCalledOnce();

      // A contributor result the target protocol does not admit is not disclosed.
      contributorResult = { accepted: 'yes' };
      await expect(target.invokeAction('send', { title: 'Ready' })).resolves.toEqual({
        ok: false,
        code: 'plugin_targeted_operation_result_invalid',
        notStarted: false,
      });
      expect(contributorHandler).toHaveBeenCalledTimes(2);
    } finally {
      await target.dispose();
      await contributor.dispose();
    }
  });

  it('rehydrates carrierless targeted-operation semantics from the target manifest', async () => {
    const resultSchema = defineProtocolObject({
      accepted: defineProtocolLiteral(true),
    }, { policy: 'additive-open/drop' });
    const protocol = defineContributionProtocol({
      id: 'acme.testkit/cold-manifest-providers',
      version: 1,
      operations: {
        publish: {
          required: true,
          input: { kind: 'contributorDefined' },
          resultSchema,
          action: { surfaces: ['plugin'], dangerLevel: 'safe' },
        },
      },
    });
    const targetDefinition = definePlugin({
      id: 'acme.testkit.cold-manifest-target',
      version: '1.0.0',
      contributionPoints: {
        providers: protocol.point({ maxContributionsPerContributor: 1 }),
      },
      actions: {
        send: {
          title: 'Send provider request',
          execution: { target: 'daemon' },
          scopes: ['global'],
          surfaces: ['cli'],
          dangerLevel: 'safe',
          run: async () => null,
        },
      },
    });
    const coldPoint: TargetedContributionPointRef<ColdManifestTargetedContribution> = Object.freeze({
      targetPluginId: targetDefinition.manifest.id,
      id: 'providers',
      protocol: Object.freeze({ id: protocol.id, version: protocol.version }),
    });
    const contributorDefinition = definePlugin({
      id: 'acme.testkit.cold-manifest-contributor',
      version: '1.0.0',
      actions: {
        publish: {
          title: 'Publish provider',
          execution: { target: 'daemon' },
          scopes: ['global'],
          surfaces: ['plugin'],
          inputSchema: { type: 'null' },
          resultSchema: { type: 'object' },
          dangerLevel: 'safe',
          run: async () => ({ accepted: true, ignoredByTargetSchema: true }),
        },
      },
      contributesTo: {
        'acme.testkit.cold-manifest-target': {
          providers: {
            primary: protocol.contribute({
              operations: { publish: protocol.operations.publish.bind('publish') },
            }),
          },
        },
      },
    });
    const contributor = await createPluginTestkit({
      manifest: contributorDefinition.manifest,
      module: {
        activate(api) {
          api.actions.register('publish', async () => ({ accepted: true, ignoredByTargetSchema: true }));
        },
      },
    });
    const operation: TestkitTargetedOperationRef = { current: undefined };
    const target = await createPluginTestkit({
      manifest: targetDefinition.manifest,
      targetedContributionContributors: [contributor],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => {
            if (!operation.current) throw new Error('No captured operation.');
            return context.services.actions.executeAdmittedTargetedOperation(operation.current, null);
          });
        },
      },
    });

    try {
      operation.current = target.issueAdmittedTargetedOperation({
        point: coldPoint,
        contributor: { testkit: contributor, contributionId: 'primary' },
        role: 'publish',
      });
      await expect(target.invokeAction('send', null)).resolves.toEqual({ accepted: true });
    } finally {
      await target.dispose();
      await contributor.dispose();
    }
  });

  it('refuses an admitted targeted-operation shape instead of falling back to a generic Action ref', async () => {
    const targetHandler = vi.fn(async () => ({ accepted: true }));
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => {
            try {
              await context.services.actions.executeAdmittedTargetedOperationWithExecutionOrigin({
                identity: {
                  target: { pluginId: 'acme.target' },
                  point: { pointId: 'providers', protocol: { id: 'acme.providers', version: 1 } },
                  contributor: {
                    pluginId: 'acme.contributor',
                    contributionId: 'primary',
                    occurrenceId: 'contributor-occurrence-g',
                  },
                  role: 'publish',
                },
              } as never, null);
            } catch (error) {
              return { targetHandlerNotStarted: isPluginActionHandlerInvocationNotStartedAdvisory(error) };
            }
            return { targetHandlerNotStarted: false };
          });
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).resolves.toEqual({
        targetHandlerNotStarted: true,
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it.each([
    { serverIdentityId: 'srv_plugin_testkit', materializationRef: {
      pluginId: 'acme.beta', machineId: 'plugin-testkit-machine', materializationId: 'plugin-testkit-acme.beta-before',
    } },
    { serverIdentityId: 'srv_plugin_testkit', sourceRef: {
      pluginId: 'acme.beta', machineId: 'plugin-testkit-machine',
      sourceCustody: { kind: 'development', registeredRootId: 'source-root' },
    } },
  ] as const)('rejects a mismatched expected target execution origin before the testkit target handler (%j)', async (expectedExecutionOrigin) => {
    const targetHandler = vi.fn(async () => ({ accepted: true }));
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => {
            try {
              await context.services.actions.executeWithExecutionOrigin(
                { pluginId: 'acme.beta', localId: 'receive' },
                { title: 'Ready' },
                {
                  expectedExecutionOrigin,
                },
              );
            } catch (error) {
              return { targetHandlerNotStarted: isPluginActionHandlerInvocationNotStartedAdvisory(error) };
            }
            return { targetHandlerNotStarted: false };
          });
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).resolves.toEqual({
        targetHandlerNotStarted: true,
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it.each([
    { serverIdentityId: 'srv_plugin_testkit', machineId: 'plugin-testkit-machine', pluginId: 'acme.beta', accepted: true },
    { serverIdentityId: 'srv_other_home', machineId: 'plugin-testkit-machine', pluginId: 'acme.beta', accepted: false },
    { serverIdentityId: 'srv_plugin_testkit', machineId: 'another-machine', pluginId: 'acme.beta', accepted: false },
    { serverIdentityId: 'srv_plugin_testkit', machineId: 'plugin-testkit-machine', pluginId: 'acme.other', accepted: false },
  ])('enforces routing before a real cross-plugin Action handler (%j)', async ({ accepted, ...expectedExecutionRouting }) => {
    const targetHandler = vi.fn(async () => ({ accepted: true }));
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: { activate(api) { api.actions.register('receive', targetHandler); } },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: { activate(api) { api.actions.register('send', async (_input, context) => {
        try {
          const result = await context.services.actions.executeWithExecutionOrigin(
            { pluginId: 'acme.beta', localId: 'receive' }, { title: 'Ready' }, { expectedExecutionRouting },
          );
          return result.result;
        } catch (error) {
          return { accepted: false, notStarted: isPluginActionHandlerInvocationNotStartedAdvisory(error) };
        }
      }); } },
    });
    try {
      await expect(alpha.invokeAction('send', null)).resolves.toEqual(accepted
        ? { accepted: true } : { accepted: false, notStarted: true });
      expect(targetHandler).toHaveBeenCalledTimes(accepted ? 1 : 0);
    } finally { await alpha.dispose(); await beta.dispose(); }
  });

  it('fails closed rather than replacing an unavailable target execution origin with a synthetic fallback', async () => {
    const targetHandler = vi.fn(async () => ({ accepted: true }));
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      resolveCurrentPluginMaterializationRef: () => null,
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.executeWithExecutionOrigin(
            { pluginId: 'acme.beta', localId: 'receive' },
            { title: 'Ready' },
          ));
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_action_execution_origin_unavailable',
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('returns a contributed Action result with its admitted origin when the host-owned target origin changes while it runs', async () => {
    let betaMaterialization: PluginMachineMaterializationRefV1 = Object.freeze({
      pluginId: 'acme.beta',
      machineId: 'machine-beta',
      materializationId: 'materialization-beta-before',
    });
    const targetHandler = vi.fn(async () => {
      betaMaterialization = Object.freeze({
        pluginId: 'acme.beta',
        machineId: 'machine-beta',
        materializationId: 'materialization-beta-after',
      });
      return { accepted: true };
    });
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      resolveCurrentPluginMaterializationRef: () => betaMaterialization,
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.executeWithExecutionOrigin(
            { pluginId: 'acme.beta', localId: 'receive' },
            { title: 'Ready' },
          ));
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).resolves.toMatchObject({
        result: { accepted: true },
        executionOrigin: { materializationRef: { materializationId: 'materialization-beta-before' } },
      });
      expect(targetHandler).toHaveBeenCalledOnce();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it.each([
    ['null', () => null],
    ['a malformed materialization', () => ({
      pluginId: 'acme.alpha',
      machineId: '',
      materializationId: 'materialization-alpha-current',
    })],
    ['a materialization with an unknown field', () => ({
      pluginId: 'acme.alpha',
      machineId: 'machine-alpha',
      materializationId: 'materialization-alpha-current',
      unexpected: true,
    })],
    ['a different plugin materialization', () => ({
      pluginId: 'acme.other',
      machineId: 'machine-other',
      materializationId: 'materialization-other-current',
    })],
    ['a throwing resolver', () => { throw new Error('materialization lookup failed'); }],
  ])('fails closed for %s rather than replacing an unavailable host materialization with the synthetic default', async (_case, resolveCurrentPluginMaterializationRef) => {
    const targetHandler = vi.fn(async () => null);
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alpha = await createPluginTestkit({
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      resolveCurrentPluginMaterializationRef,
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.beta', localId: 'receive' },
            null,
          ));
        },
      },
    });

    try {
      await expect(alpha.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_action_caller_unavailable',
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('rejects a contributed target after its synthetic current materialization retires', async () => {
    const targetHandler = vi.fn(async () => null);
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alphaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => {
            try {
              await context.services.actions.execute(
                { pluginId: 'acme.beta', localId: 'receive' },
                null,
              );
            } catch (error) {
              return { targetHandlerNotStarted: isPluginActionHandlerInvocationNotStartedAdvisory(error) };
            }
            return { targetHandlerNotStarted: false };
          });
        },
      },
    };
    const alpha = await createPluginTestkit(alphaOptions);

    try {
      await beta.dispose();
      await expect(alpha.invokeAction('send', null)).resolves.toEqual({
        targetHandlerNotStarted: true,
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('requires a target Action to declare the plugin surface before dispatch', async () => {
    const targetHandler = vi.fn(async () => null);
    const beta = await createPluginTestkit({
      manifest: actionManifest('acme.beta', 'receive', ['cli']),
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alphaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.beta', localId: 'receive' },
            null,
          ));
        },
      },
    };
    const alpha = await createPluginTestkit(alphaOptions);

    try {
      await expect(alpha.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_action_unavailable',
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('validates a nested contributed Action through the canonical invocation schema', async () => {
    const targetHandler = vi.fn(async () => null);
    const betaManifest = {
      ...actionManifest('acme.beta', 'receive', ['plugin']),
      contributes: {
        actions: [{
          id: 'receive',
          title: 'receive',
          execution: { target: 'daemon' },
          scopes: ['global'],
          surfaces: ['plugin'],
          dangerLevel: 'safe',
          inputSchema: {
            type: 'object',
            properties: { message: { type: 'string' } },
            required: ['message'],
            additionalProperties: false,
          },
        }],
      },
    } satisfies PluginManifest;
    const beta = await createPluginTestkit({
      manifest: betaManifest,
      module: {
        activate(api) {
          api.actions.register('receive', targetHandler);
        },
      },
    });
    const alphaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.beta', localId: 'receive' },
            null,
          ));
        },
      },
    };
    const alpha = await createPluginTestkit(alphaOptions);

    try {
      await expect(alpha.invokeAction('send', null)).rejects.toMatchObject({
        code: 'plugin_action_input_schema_invalid',
      });
      expect(targetHandler).not.toHaveBeenCalled();
    } finally {
      await alpha.dispose();
      await beta.dispose();
    }
  });

  it('propagates caller cancellation through nested testkit contributed Actions', async () => {
    const gammaHandler = vi.fn(async (_input, context) => {
      await new Promise<void>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
      });
      return null;
    });
    const gamma = await createPluginTestkit({
      manifest: actionManifest('acme.gamma', 'receive', ['plugin']),
      module: {
        activate(api) {
          api.actions.register('receive', gammaHandler);
        },
      },
    });
    const betaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.beta', 'relay', ['plugin']),
      actionTargets: [gamma],
      module: {
        activate(api) {
          api.actions.register('relay', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.gamma', localId: 'receive' },
            null,
          ));
        },
      },
    };
    const beta = await createPluginTestkit(betaOptions);
    const alphaOptions: PluginTestkitOptions = {
      manifest: actionManifest('acme.alpha', 'send', ['cli']),
      actionTargets: [beta],
      module: {
        activate(api) {
          api.actions.register('send', async (_input, context) => await context.services.actions.execute(
            { pluginId: 'acme.beta', localId: 'relay' },
            null,
          ));
        },
      },
    };
    const alpha = await createPluginTestkit(alphaOptions);
    const caller = new AbortController();

    try {
      const pending = alpha.invokeAction('send', null, { signal: caller.signal });
      await vi.waitFor(() => expect(gammaHandler).toHaveBeenCalledOnce());
      caller.abort(new Error('caller stopped'));
      await expect(pending).rejects.toMatchObject({ code: 'plugin_action_aborted' });
    } finally {
      await alpha.dispose();
      await beta.dispose();
      await gamma.dispose();
    }
  });

  it('settles an abort-ignoring Action handler after caller cancellation', async () => {
    const caller = new AbortController();
    const handler = vi.fn(() => new Promise<never>(() => {}));
    const testkit = await createPluginTestkit({
      manifest: actionManifest('acme.abort', 'wait', ['cli'], true),
      module: {
        activate(api) {
          api.actions.register('wait', handler);
        },
      },
    });

    try {
      const pending = testkit.invokeAction('wait', null, { signal: caller.signal });
      let rejection: unknown;
      void pending.catch((error) => {
        rejection = error;
      });
      await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());

      caller.abort(new Error('caller stopped'));

      await vi.waitFor(
        () => expect(rejection).toMatchObject({ code: 'plugin_action_aborted' }),
        { timeout: 1_000 },
      );
      await expect(pending).rejects.toMatchObject({ code: 'plugin_action_aborted' });
    } finally {
      await testkit.dispose();
    }
  }, 2_000);

  it('passes a host-stamped Message Action snapshot only through the synthetic invocation context', async () => {
    const messageAction = {
      sessionId: 'session-1',
      messageId: 'message-1',
      observedRevision: 'revision-1',
      role: 'user',
      contentCategory: 'text',
      seq: 4,
      visibleText: 'Review this change.',
      structuredPresentationSummary: null,
      provenanceCategory: 'owner',
    } satisfies MessageActionAvailableSnapshotV1;
    let observed: MessageActionAvailableSnapshotV1 | undefined;
    const testkit = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => {
            observed = context.messageAction;
            return null;
          });
        },
      },
    });

    await testkit.invokeAction('echo', null, { messageAction });

    expect(observed).toEqual(messageAction);
    await testkit.dispose();
  });

  it('projects every public testkit registration family from the canonical host map', () => {
    expectTypeOf<MissingPluginTestkitRegistrationFamily>().toEqualTypeOf<never>();
    expectTypeOf<UnexpectedPluginTestkitRegistrationFamily>().toEqualTypeOf<never>();
    expectTypeOf<PluginTestkitRegistrationByFamily>().toHaveProperty('requestInterceptors');
  });

  it('lists author registrations while keeping host-private device pools out of the public inventory', async () => {
    type HostApi = ReturnType<typeof createPluginRegistrationScope>['api'];
    const devicePools = [
      { id: 'ios-pool', partOf: 'devices', displayName: 'iOS pool', platform: 'ios' },
    ] satisfies NonNullable<PluginManifestV2['contributes']>['devicePools'];
    const hostManifest = {
      ...manifest,
      contributes: {
        ...manifest.contributes,
        devicePools,
      },
    };
    const testkit = await createPluginTestkit({
      manifest: hostManifest,
      module: {
        activate(api) {
          api.actions.register('echo', async () => null);
          const daemonApi = api as PluginApi & Extract<HostApi, { devicePools: unknown }>;
          daemonApi.devicePools.register('ios-pool', {});
        },
      },
    });
    try {
      expect(testkit.registrations()).toEqual([{ family: 'actions', localId: 'echo' }]);
    } finally {
      await testkit.dispose();
    }
  });

  it('retrieves Event and MCP discovery registrations with their exact public handler identities', () => {
    expectTypeOf<PluginTestkitRegistrationByFamily['events']>()
      .toEqualTypeOf<PluginEventHandler>();
    expectTypeOf<PluginTestkitRegistrationByFamily['mcp.discoverySources']>()
      .toEqualTypeOf<PluginMcpDiscoveryHandler>();
    expectTypeOf(assertPublicRegistrationLookupTypes).returns.toEqualTypeOf<void>();
  });

  it('activates declared registrations and invokes the real registered action without daemon state', async () => {
    const presentationCalls: string[] = [];
    const presentation = Object.freeze({
      async present() {},
      async notify(message: string) {
        presentationCalls.push(`notify:${message}`);
      },
      status: Object.freeze({ async set(key: string, text: string | null) { presentationCalls.push(`status:${key}:${text}`); } }),
      widget: Object.freeze({ async set() {} }),
      composer: Object.freeze({ async replace() {} }),
    }) satisfies PresentationService;
    expect('title' in presentation).toBe(false);
    const logCalls: string[] = [];
    const logger = Object.freeze({
      debug(message: string) { logCalls.push(`debug:${message}`); },
      info(message: string) { logCalls.push(`info:${message}`); },
      warn(message: string) { logCalls.push(`warn:${message}`); },
      error(message: string) { logCalls.push(`error:${message}`); },
      diagnostic(data: Parameters<PluginLoggerService['diagnostic']>[0]) { logCalls.push(`diagnostic:${data.code}`); },
    }) satisfies PluginLoggerService;
    const testkit = await createPluginTestkit({
      manifest,
      presentation,
      services: { logger },
      module: {
        activate(api) {
          api.actions.register('echo', async (input, context) => {
            context.services.logger.info('invoked');
            const invocationPresentation = context.ui;
            if (invocationPresentation === undefined) {
              throw new Error('Expected the test presentation facade');
            }
            await invocationPresentation.notify('Finished');
            return {
              input,
              pluginId: context.plugin.id,
              contributionId: context.contribution.id,
              qualifiedContributionId: context.contribution.qualifiedId,
              serviceAvailability: context.services.availability('storage').status,
              loggerAvailability: context.services.availability('logger').status,
              loggerIsFixture: context.services.logger === logger,
              presentationIsFixture: invocationPresentation === presentation,
            };
          });
        },
      },
    });

    await expect(testkit.invokeAction('echo', { value: 42 })).resolves.toEqual({
      input: { value: 42 },
      pluginId: 'acme.testkit',
      contributionId: 'echo',
      qualifiedContributionId: 'acme.testkit/actions/echo',
      serviceAvailability: 'unavailable',
      loggerAvailability: 'available',
      loggerIsFixture: true,
      presentationIsFixture: true,
    });
    expect(logCalls).toEqual(['info:invoked']);
    expect(presentationCalls).toEqual(['notify:Finished']);
    expect(testkit.registrations()).toEqual([{ family: 'actions', localId: 'echo' }]);
    expect(testkit).not.toHaveProperty('install');
    expect(testkit).not.toHaveProperty('currentGeneration');

    await testkit.dispose();
    await expect(testkit.invokeAction('echo', null)).rejects.toThrow(/disposed/u);
  });

  it('provides typed unavailable service and presentation facades when fixtures do not opt in', async () => {
    const testkit = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => {
            const invocationPresentation = context.ui;
            if (invocationPresentation === undefined) {
              throw new Error('Expected the test presentation facade');
            }
            await invocationPresentation.notify('Finished');
            return null;
          });
        },
      },
    });

    await expect(testkit.invokeAction('echo', null)).rejects.toMatchObject({
      code: 'plugin_presentation_unavailable',
    });
    await testkit.dispose();

    const missingService = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => {
            await context.services.fs.readFile({ root: 'workspace', relativePath: 'README.md' });
            return null;
          });
        },
      },
    });
    await expect(missingService.invokeAction('echo', null)).rejects.toMatchObject({
      code: 'plugin_test_service_unavailable',
    });
    await missingService.dispose();
  });

  it('binds an explicit Provider service fixture and leaves it unavailable by default', async () => {
    const describe = vi.fn(async () => ({
      status: 'success' as const,
      connections: [],
      available: [],
      availableTruncated: false,
      discoveryCandidates: [],
      discoveryCandidatesTruncated: false,
      localInstallations: [],
      diagnostics: [],
      diagnosticsTruncated: false,
    }));
    const unused = vi.fn(async (): Promise<never> => {
      throw new Error('unused Provider fixture operation');
    });
    const providers = Object.freeze({
      batch: Object.freeze({ run: unused }),
      usage: Object.freeze({ refresh: unused }),
      connections: Object.freeze({
        describe,
        mutate: unused,
        bindingStatus: unused,
      }),
      catalog: Object.freeze({
        probe: unused,
        listModels: unused,
        setModelLoad: unused,
        projectModels: unused,
        mutateModelSettings: unused,
      }),
      migrations: Object.freeze({
        preview: unused,
        confirm: unused,
        confirmConflict: unused,
      }),
    }) satisfies ProvidersService;
    const testkit = await createPluginTestkit({
      manifest,
      services: { providers },
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => ({
            availability: context.services.availability('providers').status,
            result: await context.services.providers.connections.describe({}),
          }));
        },
      },
    });

    await expect(testkit.invokeAction('echo', null)).resolves.toMatchObject({
      availability: 'available',
      result: { status: 'success' },
    });
    expect(describe).toHaveBeenCalledWith({});
    await testkit.dispose();
  });

  it('binds an explicit Targeted Contributions fixture and leaves the host-owned admission boundary unavailable by default', async () => {
    const onInvalidated = vi.fn();
    let observedSnapshot: unknown = null;
    const targetedContributions: TargetedContributionsService = Object.freeze({
      observeForSelf<TContribution>(
        _point: TargetedContributionPointRef<TContribution>,
        _options: Readonly<{ onInvalidated: () => void }>,
      ): TargetedContributionObservation<TContribution> {
        return Object.freeze({
          dispose: vi.fn(),
          async readCurrent() {
            return Object.freeze({
              occurrenceId: 'target-occurrence',
              sourceCustody: Object.freeze({
                kind: 'development' as const,
                registeredRootId: 'target-root',
              }),
              contributions: Object.freeze([]),
            });
          },
        });
      },
    });
    const testkit = await createPluginTestkit({
      manifest,
      services: { targetedContributions },
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => {
            const active = context.services.targetedContributions;
            const observed = active.observeForSelf(
              { targetPluginId: 'acme.testkit', id: 'providers', protocol: { id: 'example-providers', version: 1 } },
              { onInvalidated },
            );
            observedSnapshot = await observed.readCurrent();
            return {
              availability: context.services.availability('targetedContributions').status,
            };
          });
        },
      },
    });

    await expect(testkit.invokeAction('echo', null)).resolves.toEqual({
      availability: 'available',
    });
    expect(observedSnapshot).toEqual({
      occurrenceId: 'target-occurrence',
      sourceCustody: { kind: 'development', registeredRootId: 'target-root' },
      contributions: [],
    });
    await testkit.dispose();

    const missing = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => {
            context.services.targetedContributions.observeForSelf(
              { targetPluginId: 'acme.testkit', id: 'providers', protocol: { id: 'example-providers', version: 1 } },
              { onInvalidated },
            );
            return null;
          });
        },
      },
    });
    await expect(missing.invokeAction('echo', null)).rejects.toMatchObject({
      code: 'plugin_test_service_unavailable',
    });
    await missing.dispose();
  });

  it('applies per-invocation fixtures only to that invocation and composes caller cancellation', async () => {
    const defaultInfo = vi.fn();
    const overrideInfo = vi.fn();
    const logger = (info: PluginLoggerService['info']): PluginLoggerService => ({
      debug() {},
      info,
      warn() {},
      error() {},
      diagnostic() {},
    });
    const testkit = await createPluginTestkit({
      manifest,
      services: { logger: logger(defaultInfo) },
      module: {
        activate(api) {
          api.actions.register('echo', async (input, context) => {
            context.services.logger.info('invoked');
            if (input === 'wait') {
              await new Promise<void>((_resolve, reject) => {
                context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
              });
            }
            return null;
          });
        },
      },
    });

    await testkit.invokeAction('echo', null, { services: { logger: logger(overrideInfo) } });
    await testkit.invokeAction('echo', null);
    expect(overrideInfo).toHaveBeenCalledOnce();
    expect(defaultInfo).toHaveBeenCalledOnce();

    const caller = new AbortController();
    const pending = testkit.invokeAction('echo', 'wait', { signal: caller.signal });
    await Promise.resolve();
    caller.abort(new Error('caller stopped'));
    await expect(pending).rejects.toMatchObject({ code: 'plugin_action_aborted' });
    await testkit.dispose();
  });

  it('rejects undeclared or missing registrations through canonical manifest rights', async () => {
    await expect(createPluginTestkit({
      manifest,
      module: { activate(api) { api.actions.register('other', () => undefined); } },
    })).rejects.toThrow(/undeclared contribution/u);

    await expect(createPluginTestkit({
      manifest,
      module: { activate() {} },
    })).rejects.toThrow(/missing registration/u);
  });

  it('registers the declared Voice runtime', async () => {
    const runtime = voiceRuntime();
    const testkit = await createPluginTestkit({
      manifest: voiceManifest,
      module: {
        activate(api) {
          api.voiceProviders.register('speech', runtime);
        },
      },
    });

    expect(testkit.registration('voiceProviders', 'speech')).toEqual({
      kind: 'speech',
      synthesize: expect.any(Function),
    });
    await testkit.dispose();

  });

  it('captures declared Agent runtimes and rejects undeclared or duplicate identities', async () => {
    const testkit = await createPluginTestkit({
      manifest: agentManifest,
      module: {
        activate(api) {
          api.agents.register('assistant', agentFactory, { sessionRunnerFactory });
        },
      },
    });
    const assistantRegistration = testkit.registration('agents', 'assistant');
    expectTypeOf(assistantRegistration).toEqualTypeOf<
      Extract<PluginRuntimeRegistration, { family: 'agents' }>['value'] | undefined
    >();
    expect(assistantRegistration).toEqual({
      factory: agentFactory,
      sessionRunnerFactory,
    });
    await testkit.dispose();

    await expect(createPluginTestkit({
      manifest: agentManifest,
      module: {
        activate(api) {
          api.agents.register('other', agentFactory);
        },
      },
    })).rejects.toThrow(/undeclared contribution/u);

    await expect(createPluginTestkit({
      manifest: agentManifest,
      module: {
        activate(api) {
          api.agents.register('assistant', agentFactory, { sessionRunnerFactory });
          api.agents.register('assistant', agentFactory, { sessionRunnerFactory });
        },
      },
    })).rejects.toThrow(/duplicate Agent runtime/u);

  });

  it('projects a trusted class-shaped provider CLI attach declaration through definePlugin', async () => {
    class TrustedProviderCliAttachDeclaration {
      readonly authorOnly = 'trusted runtime state';
      readonly baseUrl = 'http://127.0.0.1:4096';

      resolveTarget() {
        return {
          ok: true as const,
          value: { baseUrl: this.baseUrl },
        };
      }

      createArgs() {
        return ['attach'];
      }

      resolveReachability() {
        return { kind: 'http' as const, url: `${this.baseUrl}/global/health` };
      }
    }

    const providerCliAttach = new TrustedProviderCliAttachDeclaration();
    const plugin = definePlugin({
      id: 'acme.trusted-provider-cli-attach',
      version: '1.0.0',
      agents: {
        assistant: {
          declaration: {
            title: 'Assistant',
            runtime: { kind: 'custom' },
            primary: 'sessions',
            capabilities: {
              sessions: {
                open: ['create'],
                delivery: ['newTurn'],
                cancel: true,
              },
            },
          },
          factory: agentFactory,
          sessionRunnerFactory,
          providerCliAttach,
        },
      },
    });

    const testkit = await createPluginTestkit({
      manifest: plugin.manifest,
      module: plugin,
    });
    const captured = testkit.registration('agents', 'assistant')?.providerCliAttach;

    expect(captured).toBeDefined();
    expect(captured).toBe(providerCliAttach);
    expect(captured?.resolveTarget({ metadata: {} })).toEqual({
      ok: true,
      value: { baseUrl: 'http://127.0.0.1:4096' },
    });
    expect(captured?.createArgs({ baseUrl: 'http://127.0.0.1:4096' }, { cliVersion: null })).toEqual(['attach']);
    expect(captured?.resolveReachability({ baseUrl: 'http://127.0.0.1:4096' }, { cliVersion: null }))
      .toEqual({ kind: 'http', url: 'http://127.0.0.1:4096/global/health' });
    await testkit.dispose();
  });

  it('captures class, prototype, and accessor-backed Agent provider bindings', async () => {
    class StructuralProviderBinding {
      readonly owner = 'structural-provider-binding';
      modelRoles = [{ id: 'reviewer', title: 'Reviewer' }] as const;
      supportsModelSettings: true | undefined = true;

      get v() {
        return 1 as const;
      }

      get adapterVersion() {
        return 1;
      }

      get prepare() {
        return this.prepareImplementation;
      }

      prepareImplementation() {
        return {
          v: 1 as const,
          materialization: 'spawnEnv' as const,
          owner: this.owner,
        };
      }

      async materialize() {
        return {
          v: 1 as const,
          kind: 'spawnEnv' as const,
          env: [],
          owner: this.owner,
        };
      }
    }
    const providerBinding = new StructuralProviderBinding();
    const testkit = await createPluginTestkit({
      manifest: agentManifest,
      module: {
        activate(api) {
          api.agents.register('assistant', agentFactory, {
            providerBinding: providerBinding as never,
            sessionRunnerFactory,
          });
        },
      },
    });
    const registered = testkit.registration('agents', 'assistant');
    const captured = registered?.providerBinding;
    expect(captured).toMatchObject({ v: 1, adapterVersion: 1,
      modelRoles: [{ id: 'reviewer', title: 'Reviewer' }], supportsModelSettings: true });
    expect(captured).toBe(providerBinding);
    expect(Reflect.apply(captured!.prepare, captured, [])).toMatchObject({
      owner: 'structural-provider-binding',
    });
    await testkit.dispose();
  });

  it('aborts testkit-owned read invocation signals when the testkit is disposed', async () => {
    let invocationSignal: AbortSignal | undefined;
    const testkit = await createPluginTestkit({
      manifest: actionManifest('acme.testkit', 'echo', ['cli'], true),
      module: {
        activate(api) {
          api.actions.register('echo', async (_input, context) => {
            invocationSignal = context.signal;
            await new Promise<void>((resolve) => context.signal.addEventListener('abort', () => resolve(), { once: true }));
            return null;
          });
        },
      },
    });

    const invocation = testkit.invokeAction('echo', null);
    await Promise.resolve();
    expect(invocationSignal?.aborted).toBe(false);
    await testkit.dispose();
    expect(invocationSignal?.aborted).toBe(true);
    await expect(invocation).rejects.toMatchObject({
      code: 'plugin_action_generation_retired',
    });
  });

  it('runs the activation cleanup once when the testkit is disposed', async () => {
    const cleanup = vi.fn(async () => undefined);
    const testkit = await createPluginTestkit({
      manifest,
      module: {
        activate(api) {
          api.actions.register('echo', () => null);
          return cleanup;
        },
      },
    });

    await testkit.dispose();
    await testkit.dispose();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('awaits registered dynamic MCP disposal before activation cleanup', async () => {
    const cleanupOrder: string[] = [];
    const disposeRuntime = vi.fn(async () => { cleanupOrder.push('mcp'); });
    const cleanup = vi.fn(async () => { cleanupOrder.push('activation'); });
    const testkit = await createPluginTestkit({
      manifest: mcpManifest,
      module: {
        activate(api) {
          api.actions.register('echo', () => null);
          api.mcp.registerServer('tools', mcpRuntime(disposeRuntime));
          return cleanup;
        },
      },
    });

    await testkit.dispose();
    await testkit.dispose();

    expect(cleanupOrder).toEqual(['mcp', 'activation']);
    expect(disposeRuntime).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('runs the resolved activation cleanup when registration validation fails', async () => {
    const cleanup = vi.fn(async () => undefined);

    await expect(createPluginTestkit({
      manifest,
      module: { activate: () => cleanup },
    })).rejects.toThrow(/missing registration/u);

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('defers schema compilation to invocation without running the handler or losing activation cleanup', async () => {
    const cleanup = vi.fn(async () => undefined);
    const handler = vi.fn(() => null);
    const invalidSchemaManifest = {
      ...manifest,
      contributes: {
        actions: [{
          ...manifest.contributes.actions[0],
          inputSchema: { anyOf: [] },
        }],
      },
    } satisfies PluginManifest;

    const testkit = await createPluginTestkit({
      manifest: invalidSchemaManifest,
      module: {
        activate(api) {
          api.actions.register('echo', handler);
          return cleanup;
        },
      },
    });
    try {
      expect(cleanup).not.toHaveBeenCalled();
      await expect(testkit.invokeAction('echo', null)).rejects.toThrow(/anyOf/u);
      expect(handler).not.toHaveBeenCalled();
      expect(cleanup).not.toHaveBeenCalled();
    } finally {
      await testkit.dispose();
    }
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
