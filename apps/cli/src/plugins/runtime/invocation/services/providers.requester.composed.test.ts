import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { decodeRunnerDaemonPluginServiceWireValueV1, RunnerDaemonPluginServiceOperationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createRunnerDaemonPluginServicesHost } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createCurrentRuntimeProviderOperationsSource, createRuntimeProviderOperationsProducer,
  type RuntimeProviderOperationsProducer } from '@/providers/runtimeServices';
import { createCommittedContributedActionInvoker } from '../actions/createCommittedContributedActionDeps';
import { createPluginActionCallerMaterializationFixture } from './actionCaller.testkit';
import { createProductionPluginInvocationServiceOwners } from './production';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createUnavailablePluginServices } from './unavailable';

const connectionId = ProviderConnectionIdSchema.parse('pc_owner');
const causeOf = (accountId: string | null): ActionRequestAttributionV1 => ({ requestRef: 'turn',
  requester: accountId ? { serverId: 'home', accountId } : null, ...(accountId ? {} : { fromAnotherPerson: true }),
  persona: { serverId: 'home', sessionId: 'shared' }, origin: null });

/** An installed plugin whose Action declares no Account change and uses the Provider service, on the owner's computer. */
function createGateway() {
  const reached: string[] = [];
  const answer = <T>(name: string, value: T) => async () => { reached.push(name); return value; };
  // The Machine's Provider owners are the boundary; only the operations these Actions use are present.
  const machineServices = {
    describeConnections: answer('describe', { status: 'success', connections: [], available: [], availableTruncated: false,
      discoveryCandidates: [], discoveryCandidatesTruncated: false, localInstallations: [], diagnostics: [], diagnosticsTruncated: false }),
    mutateModelSettings: answer('mutateModelSettings', { status: 'success', action: 'resetVisibility' }),
    models: answer('models', { status: 'success', connectionId, connectionRevision: 1, manualModelPolicy: 'allowed',
      modelLoadAction: 'descriptor_absent', models: [] }),
  } as unknown as RuntimeProviderOperationsProducer['machineServices'];
  const producer = createRuntimeProviderOperationsProducer({ machineId: 'machine-local', machineServices, featureGate: { isEnabled: () => true } });
  let runtime: ReturnType<typeof createExternalActionRuntime> | undefined;
  const invokeContributedAction = createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: async () => {
    if (!runtime) throw new Error('runtime_registry_not_loaded');
    return { registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} };
  } });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), invokeContributedAction });
  const owners = createProductionPluginInvocationServiceOwners({
    providers: createCurrentRuntimeProviderOperationsSource(() => producer),
    // The daemon's own sign-in names the Account that runs this work.
    actionExecutor: { execute: async (actionId, input, context) =>
      await executor.execute(actionId, input, { ...context, runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home' }) },
    invokeContributedAction: async () => { throw new Error('Unexpected direct plugin call'); },
  });
  const use = async (input: JsonValue, { services: { providers } }: PluginInvocationContext): Promise<JsonValue> => {
    const result = input === 'connections' ? await providers.connections.describe({})
      : input === 'models' ? await providers.catalog.listModels({ connectionId })
        : await providers.catalog.mutateModelSettings({ action: 'resetVisibility', scope: { kind: 'connection', connectionId } });
    return { status: result.status };
  };
  runtime = createExternalActionRuntime('global', 'acme.gateway', undefined, undefined, undefined, undefined, owners, 'safe', undefined,
    { surfaces: ['agent', 'plugin'], run: use });
  const action = { pluginId: 'acme.gateway', localId: 'inspect' };

  const callInTurn = async (cause: ActionRequestAttributionV1, input: JsonValue) => {
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', defaultSessionId: 'shared',
      actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
      runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home', actionRequestAttributionV1: cause };
    const result = await executor.execute('action.invoke', { action, input }, context);
    return result.ok ? 'answered' : result.errorCode;
  };

  const callFromRunner = async (cause: ActionRequestAttributionV1, input: JsonValue) => {
    const lifetime = new AbortController();
    const witness = { inputId: 'turn', turnId: 'turn', userMessageSeq: 1, userMessageSeqs: [1], callerPermissionMode: 'default',
      agentStartCaller: { kind: 'session' as const, sessionId: 'shared', starterDepth: 0, turnDepth: 0 }, actionRequestAttributionV1: cause };
    const none = createUnavailablePluginServices();
    const onlyActions = { ...none, availability: (id: Parameters<typeof none.availability>[0]) =>
      id === 'actions' ? { status: 'available' as const } : none.availability(id) };
    const host = createRunnerDaemonPluginServicesHost({ createInvocation: async ({ signal }) => ({
      services: onlyActions, resourceDescriptors: {},
      subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
      dispose() {}, authorizeOperation: () => true,
      async executeCurrentGlobalAction(actionId, actionInput, options, admitted) {
        const services = owners.createServices({ plugin: { id: 'acme.agent', version: '1.0.0' },
          contribution: { id: 'agent', qualifiedId: 'acme.agent/agents/agent' }, occurrenceId: 'agent', correlationId: 'agent', surface: 'agent',
          resolveCurrentPluginMaterializationRef: createPluginActionCallerMaterializationFixture('acme.agent').resolveCurrentPluginMaterializationRef,
          session: { id: 'shared' }, signal, isOccurrenceCurrent: () => true, readActiveTurnAdmissionWitness: () => admitted ?? null,
        }, owners.createOrdinaryServiceBinding('agent', 'agent'));
        return await services.actions.execute(actionId, actionInput, options);
      },
      currentGlobalMcp: none.mcp, currentGlobalExternalSessions: none.sessions.external,
    }) });
    const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'acme.agent', pluginVersion: '1.0.0', agentId: 'acme.agent',
      localAgentId: 'agent', sourceCustody: { kind: 'managed', immutableGenerationId: 'generation', installSource: 'localPath' },
      locator: { module: './agent.js', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/plugins/agent/agent.js', loadMode: 'immutable-js' });
    try {
      const services = await prepareRunnerDaemonPluginServices({ invocationId: 'turn', signal: lifetime.signal, local: onlyActions,
        readActiveTurnAdmissionWitness: () => witness,
        dispatch: async (operation, options) => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({ sessionId: 'shared',
          runner: { pid: 1, processStartTimeMs: 1, processCommandHash: '4'.repeat(64), snapshotIdentity: 'snapshot' }, retainedAgent,
          operation: RunnerDaemonPluginServiceOperationV1Schema.parse(operation), ...options })).value) });
      return await services.actions.execute('action.invoke', { action, input })
        .then(() => 'answered', (error: unknown) => (error as { code?: string }).code ?? String(error));
    } finally {
      lifetime.abort();
      await host.dispose();
    }
  };
  return { reached, callInTurn, callFromRunner, dispose: () => owners.dispose() };
}

describe('a plugin Action that uses the Provider connections of the Account it runs as', () => {
  it.each(['callInTurn', 'callFromRunner'] as const)('answers the Session owner and refuses another person (%s)', async road => {
    const gateway = createGateway();
    try {
      // A guest's own turn, and one the Agent starts by itself after a guest.
      for (const cause of [causeOf('guest'), causeOf(null)]) {
        for (const input of ['connections', 'settings']) expect(await gateway[road](cause, input), input).toBe('permission_denied');
      }
      expect(gateway.reached).toEqual([]);
      for (const input of ['connections', 'settings']) expect(await gateway[road](causeOf('owner'), input), input).toBe('answered');
      expect(gateway.reached).toEqual(['describe', 'mutateModelSettings']);
      // The built-in model list answers a guest too.
      expect(await gateway[road](causeOf('guest'), 'models')).toBe('answered');
    } finally { await gateway.dispose(); }
  });
});
