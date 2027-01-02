import { resolveExecutionRunRuntimeBackendTarget } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import type { BackendRuntimeOwnerResolution, ResolvedCliEngineRegistry } from '../engineRegistryTypes';
import { createStablePluginExecService, type HostAgentNativeLaunchPreparation } from '@/plugins/runtime/invocation/services/exec';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { accountSettingsParse, ActionsSettingsV1Schema, createActionExecutor, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, FeaturesResponseSchema, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { ServerBoundPermissionRpcHandlerManager, serverStampedPermissionContext } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { loadMcpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { createFiniteExecutionRunHostRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentExecutionRunRuntime,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentRuntime,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  ResolvedAgentContribution,
  ResolvedAgentRuntimeContribution,
} from '@/plugins/projection/registry/types';
import { createExecutionRunOccurrenceWitnessRegistry } from '@/agent/runtime/bridges/executionRun/runOccurrenceWitness';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { bindClaimedWorkflowBootstrap } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readProjectFiniteIngressRefusal } from '@/workspaces/projectSetup/projectFiniteAction';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import type { AgentState, Metadata } from '@/api/types';
import { createNativeAgentSessionWorkStateService } from './nativeAgentSessionWorkState';

import { createEmptyBackendExecutionSurfaces } from '../engineRegistryTypes';
import type { NativeAgentSessionRunToolBindingRequest } from '../engineRegistryTypes';
import { resolveBackendRuntimeCore, resolveSessionOwnedRunToolPolicy } from './runtimeCore';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { retainScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { qualifyMcpExecutionSourceForHost, readMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { readRequesterSessionCredentialsForChild, requesterSessionCredentialPath, REQUESTER_SESSION_ID_ENV } from '@/daemon/sessionEncryption/requesterSessionCustody';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createManifestAgentCatalogEntry } from '@/plugins/projection/registry/agentCliMetadata';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveContributedAgentRoutingId } from '@/plugins/projection/registry/agentRoutingIdentity';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createClaudeNativeAgentSdkContext } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeServices';
import { createClaudeUnifiedResumeChoiceStartupHandler } from '../../../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/resumeChoice/startup';
import { parseClaudeScreenState } from '../../../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/screenState';
import { createFakeControlPort } from '../../../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/fakeControlPort';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerSessionClientRuntimeHandlers } from '@/api/session/client/executionRuns/registerSessionClientRuntimeHandlers';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { connectSessionMcpClient } from '@/mcp/runtime/sessionMcpLocalClient';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import type { RunnerAdmittedFacts, RunnerAdmittedFactsDemand } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { SelectedMcpFactsSchema } from '@/agent/runtime/session/process/selectedSessionMcpFacts';
import { SelectedSkillsFactsSchema } from '@/agent/runtime/session/process/selectedSessionCapabilityProtocol';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import type { NativeAgentSessionInteractionHostBinding } from '../engineRegistryTypes';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { applySessionRuntimeControls } from '@/api/session/sessionRuntimeControls';
import { decodeExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import type { SessionRuntimeControls } from '@/rpc/handlers/sessionControls';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetInMemoryAccountSettingsContextForTests(); });

import { ScmDiffSummaryGenerateOutputSchema, ExecutionRunSendRequestSchema, resolveExecutionRunInteractionAffordances } from '@happier-dev/protocol';
import { executeScmDiffSummaryResultAction } from '@/scm/actions/executeScmDiffSummaryResultAction';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { projectExecutionRunPublicState } from '@/agent/runtime/bridges/executionRun/publicState';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/plugin-sdk/sessions';

const AGENT_ID = 'acme.session-agent';

// The daemon's control route is another process; it answers with the home it prepared for this person's Run.
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: async (
    input: Parameters<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>[0],
  ) => ({ ok: true, result: { activationId: 'activation', env: {}, connectedServicesBindings: input.connectedServices } }),
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      // Source runtime tests do not consume a remote host's ignored package-build failures.
      if (String(args[0]).replaceAll('\\', '/').endsWith('/.project/tmp/bundled-plugin-publication/failures.json')) return '[]';
      return fs.readFileSync(...args);
    },
  };
});

function createContributions(delivery: AgentSessionCapabilities['delivery'] = ['newTurn'], policy?: Readonly<{
  primary: 'sessions' | 'executionRuns';
  workspaceWrites?: 'deny';
  localId?: string;
  toolDelivery?: 'unsupported';
}>) {
  const identity = { pluginId: AGENT_ID, localId: policy?.localId ?? AGENT_ID };
  const agentId = policy?.localId ? resolveContributedAgentRoutingId({ ...identity, provenance: 'external' }) : AGENT_ID;
  const backend = {
    id: agentId,
    agentId,
    provenance: 'external',
    source: { kind: 'path' },
    definition: { kindVersion: 1, id: agentId, agentId },
    pluginId: AGENT_ID,
  } as unknown as ResolvedAgentRuntimeContribution;
  const agent = {
    id: agentId,
    identity,
    provenance: 'external',
    source: { kind: 'path' },
    definition: { kindVersion: 1, id: agentId, ownedBackendIds: [agentId] },
    richDefinition: {
      provenance: 'external',
      definition: {
        id: identity.localId,
        title: { key: 'agents.acme.title', fallback: 'Acme' },
        description: { key: 'agents.acme.description', fallback: 'Acme' },
        runtime: { kind: 'custom' },
        primary: policy?.primary ?? 'sessions',
        capabilities: {
          tools: { delivery: policy?.toolDelivery ?? 'native_mcp' },
          ...(policy?.primary === 'executionRuns' ? { executionRuns: {
            open: ['create'], checkpoint: false, stop: true,
            ...(policy.workspaceWrites ? { workspaceWrites: policy.workspaceWrites } : {}),
          } } : { sessions: {
            open: ['create', 'resume'],
            delivery,
            cancel: true,
            executionRunContext: { versions: [1] },
            workStateSources: [{ id: 'tasks', itemKinds: ['task'] }],
            ...(policy?.workspaceWrites ? { workspaceWrites: policy.workspaceWrites } : {}),
          } }),
        },
      },
    },
    pluginId: AGENT_ID,
  } as unknown as ResolvedAgentContribution;
  if (agent.richDefinition?.provenance !== 'external') throw new Error('Expected external Agent fixture');
  const catalogEntry = createManifestAgentCatalogEntry({
    agentId, pluginId: AGENT_ID, definition: agent.richDefinition.definition,
    cli: null, provenance: 'external',
  });
  const projectedAgent = { ...agent, catalogEntry };
  const contributes = createResolvedContributionRegistry({ agents: [projectedAgent] });
  return { backend, agent: projectedAgent, contributes, identity };
}

describe('resolveBackendRuntimeCore Session-owned Execution Run scope', () => {

  it('binds detached Project preparation to the Run signal through Start and Stop', async () => {
    const { agent, backend, contributes, identity } = createContributions(['newTurn'], { primary: 'executionRuns', localId: 'agent' });
    const agentId = agent.id;
    const startRequest = new AbortController();
    const proof = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
      accountId: 'runner', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home', machineId: 'machine', installationId: 'installation',
      actionId: 'execution.run.start', admittedMachineRole: 'use', requestId: 'start',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } });
    // Admission binds the starter's own Project grant to the proof at the receiving Machine.
    const authorization = { ...proof,
      requesterAccountProjection: { serverId: 'fixture-home', accountId: 'runner', accountEncryptionMode: 'plain' as const,
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: bytes => new Uint8Array(bytes) }),
        isCurrent: async () => true, readArtifact: async () => null },
      requesterHttpProjection: { serverId: 'fixture-home', serverIdentityId: 'fixture-home', serverHttpBaseUrl: 'https://runner.test',
        accountId: 'runner', isCurrent: async () => true, createRequestHeaders: async () => ({ Authorization: 'Bearer runner' }) } };
    const opened = Promise.withResolvers<void>();
    const preparation = Promise.withResolvers<{ signal: AbortSignal; prepare: HostAgentNativeLaunchPreparation }>();
    const executionSurfaces = createEmptyBackendExecutionSurfaces();
    const runtimeOwner: BackendRuntimeOwnerResolution = { backendId: agentId,
      selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] };
    const engineAdapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces, runtimeOwner,
      nativeAgentRuntime: { executionRuns: { open: async () => {
        opened.resolve();
        return {
          async send() { return { status: 'admitted' }; },
          async stop() { return { status: 'requested' }; },
          watch: () => ({ dispose() {} }),
          async dispose() {},
        };
      } } },
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId,
        localAgentId: identity.localId, occurrenceId: 'detached-project', isCurrent: () => true },
      createNativeAgentInvocationServices: async ({ signal, prepareAgentNativeLaunch }) => {
        if (!prepareAgentNativeLaunch) throw new Error('Expected the host Project service');
        preparation.resolve({ signal, prepare: prepareAgentNativeLaunch });
        return createUnavailablePluginServices();
      },
    });
    if (!engineAdapter) throw new Error('Expected a native Run adapter');
    const profileCatalog = buildExecutionRunProfileCatalog();
    const resolution = { backendId: agentId, agentId, provenance: 'external' as const,
      runtimeOwner, backend, agent, engineAdapter, executionSurfaces, diagnostics: [] };
    const engineRegistry: ResolvedCliEngineRegistry = {
      contributions: contributes,
      resolveExecutionRunProfileCatalog: async () => profileCatalog,
      resolveForBackendId: async () => resolution,
      resolveForAgentTarget: async () => resolution,
      resolveExecutionSurfaces: async () => executionSurfaces,
    };
    const directory = await mkdtemp(join(tmpdir(), 'happier-run-project-lifetime-'));
    retainScopedRunSignIns(authorization, { defaultsByAgentTargetKey: {}, accounts: [], startContent: { kind: 'direct', content: {
      project: { directory, grant: { rows: { workspaceRefs: [] } } },
    } } });
    const settings = accountSettingsParse({});
    const read = async () => ({ source: 'network' as const, settings, rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: 'runner', mcpServerCatalog: { status: 'ready' as const, authority: 'active' as const,
        revision: 1, diagnostics: [], catalog: { v: 1 as const, servers: [], bindings: [] } } });
    const bridge = new ExecutionRunHostBridge({ parentProvider: agentId, cwd: directory, happyHomeDir: directory,
      machineId: 'machine', sendAcp: async () => {},
      resolveExecutionRunProfileCatalog: () => ({ profileCatalog, engineRegistry }),
      resolveAccountSettingsSnapshot: Object.assign(read, {
        captureForDetachedRun: async () => ({ read, authorization, release: async () => {} }),
      }),
    });
    let preparationEntered = Promise.withResolvers<void>();
    const resolveScopedProjectLaunchPorts = vi.fn(async (signal: AbortSignal) => {
      signal.throwIfAborted();
      preparationEntered.resolve();
      return await new Promise<null>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }).mockResolvedValueOnce(null);
    const backendTarget = resolveExecutionRunRuntimeBackendTarget({ kind: 'agent', identity }, engineRegistry.contributions);
    if (!backendTarget) throw new Error('Expected the fixture Agent target');
    try {
      const started = await bridge.start({ sessionId: null, cwd: directory, intent: 'agent',
        backendTarget,
        signal: startRequest.signal, modelSelection: null, instructions: 'Inspect the Project.',
        permissionMode: 'read_only', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response',
        projectLaunchContext: { ingress: { signal: startRequest.signal, callerInputAuthorization: authorization }, isCurrent: () => true,
          resolveScopedProjectLaunchPorts, resolveRuntime: async () => { throw new Error('Expected the requester’s scoped Project grant'); } },
      });
      const [{ signal, prepare }] = await Promise.race([
        Promise.all([preparation.promise, opened.promise]),
        bridge.waitForTerminal(started.runId).then(() => { throw new Error('Run ended before Project preparation was bound'); }),
      ]);
      await expect(prepare(startRequest.signal, directory, {})).rejects.toMatchObject({ executionRunErrorCode: 'project_finite_execution_unavailable' });
      const launch = new AbortController();
      const cancelledPreparation = prepare(launch.signal, directory, {}).catch(error => error);
      await preparationEntered.promise;
      const launchCancellation = new Error('Cancel this launch');
      launch.abort(launchCancellation);
      expect(resolveScopedProjectLaunchPorts.mock.calls[1]?.[0].reason).toBe(launchCancellation);
      expect(await cancelledPreparation).toBe(launchCancellation);
      expect(signal.aborted).toBe(false);

      preparationEntered = Promise.withResolvers<void>();
      const stoppedPreparation = prepare(startRequest.signal, directory, {}).catch(error => error);
      await preparationEntered.promise;
      await expect(bridge.stop(started.runId)).resolves.toMatchObject({ ok: true });
      expect(await stoppedPreparation).toBe(signal.reason);
      expect(signal.aborted).toBe(true);
      expect(startRequest.signal.aborted).toBe(false);
      await expect(prepare(startRequest.signal, directory, {})).rejects.toBe(signal.reason);
      expect(resolveScopedProjectLaunchPorts).toHaveBeenCalledTimes(3);
    } finally {
      await bridge.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { mode: 'encrypted', accountId: 'guest', starter: 'a guest' }, { mode: 'plain', accountId: 'guest', starter: 'a guest' },
    { mode: 'encrypted', accountId: 'owner', starter: 'the custodian' },
  ] as const)('prepares the Agent of a detached step in a claimed Workflow of $starter ($mode)', async ({ mode, accountId }) => {
    const { backend, agent } = createContributions(['newTurn'], { primary: 'executionRuns' });
    const preparation = Promise.withResolvers<HostAgentNativeLaunchPreparation>();
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { executionRuns: { open: async () => ({
        async send() { return { status: 'admitted' }; }, async stop() { return { status: 'requested' }; },
        watch: () => ({ dispose() {} }), async dispose() {},
      }) } },
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        localAgentId: 'default', occurrenceId: 'guest-step', isCurrent: () => true },
      createNativeAgentInvocationServices: async ({ prepareAgentNativeLaunch }) => {
        if (!prepareAgentNativeLaunch) throw new Error('Expected the host Project service');
        preparation.resolve(prepareAgentNativeLaunch);
        return createUnavailablePluginServices();
      },
    });
    const signal = new AbortController().signal;
    const attribution = { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' };
    const admission = { actorAccountId: accountId, custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
      role: 'use' as const, encryptionMode: mode === 'plain' ? 'plain' as const : 'e2ee' as const };
    const host = adapter!.runtimeCore.createExecutionRunBackend({ scope: 'detached', cwd: '/repo', runId: 'guest-step-run', backendId: AGENT_ID,
      controllerOccurrenceId: 'guest-step-controller', callId: 'guest-step-call', sidechainId: 'guest-step-sidechain',
      permissionMode: 'read_only', start: { intent: 'agent', runClass: 'bounded', retentionPolicy: 'ephemeral' },
      projectLaunchContext: { isCurrent: () => true,
        ingress: { signal, machineAdmission: admission, localActionContext: { executionRunWorkflowRunId: 'workflow-run' },
          // The claim of a started Run carries its material; a guest left no sign-in on this computer.
          admittedHostWorkflowRequester: bindClaimedWorkflowBootstrap(admission, 'workflow-run', { attribution, credentials: mode === 'plain'
            ? { pressedWorkflowRun: { runId: 'workflow-run', requesterAccountId: accountId } }
            : { heldWorkflowRun: { runId: 'workflow-run', birth: { runDataKey: 'key', dataEncryptionKey: 'sealed',
              launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
                allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } } } }) },
        resolveRuntime: async ingress => {
          const refused = readProjectFiniteIngressRefusal(ingress);
          throw createRpcCallError({ error: refused?.error ?? 'own Project', errorCode: refused?.errorCode ?? 'own_project' });
        } },
    });
    if (!host) throw new Error('Expected the step Run');
    try {
      const { runtimeId } = await host.provisionRuntime();
      const delivered = host.deliverInput(runtimeId, { text: 'Work on this step.' });
      const prepare = await preparation.promise;
      const prepared = prepare(signal, '/repo', {});
      if (accountId === 'owner') await expect(prepared).rejects.toMatchObject({ code: 'own_project' });
      // The launch is prepared with the guest's own Git identity, which is none here, never the custodian's.
      else await expect(prepared).resolves.toMatchObject({ gitIdentity: { person: null } });
      await expect(delivered).resolves.toMatchObject({ status: 'admitted' });
    } finally { await host.dispose(); }
  });

  it.each([
    { primary: 'executionRuns', supported: true, configured: true },
    { primary: 'executionRuns', supported: true, configured: false },
    { primary: 'executionRuns', supported: false, configured: true },
    { primary: 'sessions', supported: true, configured: true },
    { primary: 'sessions', supported: false, configured: true },
  ] as const)('enforces workspace denial through the selected $primary surface (declared=$supported, configured=$configured)', async ({ primary, supported, configured }) => {
    const { backend, agent } = createContributions(['newTurn'], {
      primary, ...(supported ? { workspaceWrites: 'deny' } : {}),
    });
    // Native Agent factories are the external boundary; capability admission,
    // adapter selection and Run configuration remain production owners.
    const open = vi.fn(async (_request: AgentExecutionRunOpenRequest): Promise<AgentExecutionRunRuntime> => ({
      async send() { return { status: 'admitted' }; },
      async stop() { return { status: 'requested' }; },
      watch() { return { dispose() {} }; },
      async dispose() {},
    }));
    const runtime: AgentRuntime = primary === 'executionRuns'
      ? { executionRuns: { open } }
      : { sessions: { async open() { throw new Error('Session provisioning is outside this admission case'); } } };
    // Parent Session persistence is a boundary; no parent writes occur at Run admission.
    const parentSession = { sessionId: 'readonly-parent',
      getMetadataSnapshot: () => createTestMetadata({ path: '/repo', machineId: 'machine-a' }),
    } as unknown as ApiSessionClient;
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: runtime,
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        localAgentId: 'default', occurrenceId: 'write-policy-occurrence', isCurrent: () => true },
    });
    const create = () => adapter!.runtimeCore.createExecutionRunBackend({
      scope: primary === 'sessions' ? 'session_owned' : 'detached', cwd: '/repo', runId: 'readonly-run',
      controllerOccurrenceId: 'readonly-controller', backendId: AGENT_ID, permissionMode: 'read_only', workspaceWrites: 'deny',
      ...(configured ? { configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only' as const, updatedAtMs: 0 }, options: {} } } : {}),
      ...(primary === 'sessions' ? { sessionInteractionHost: { session: parentSession, machineId: 'machine-a',
        permissionHandler: createExecutionRunPermissionHandler({ backendId: AGENT_ID, permissionMode: 'read_only', workspaceWrites: 'deny' }),
      } } : {}),
      start: { intent: 'review', profileId: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' },
    });
    if (!supported) {
      expect(create).toThrow(expect.objectContaining({ executionRunErrorCode: 'role_policy_unenforceable' }));
      expect(open).not.toHaveBeenCalled();
      return;
    }
    const host = create();
    if (!host) throw new Error('Expected an admitted read-only Run');
    try {
      if (primary === 'executionRuns') {
        await expect(host.provisionRuntime()).resolves.toEqual({ runtimeId: 'readonly-run' });
        await expect(host.deliverInput('readonly-run', { text: 'Review without changing the workspace.' }))
          .resolves.toMatchObject({ status: 'admitted' });
        expect(open.mock.calls[0]?.[0].configuration).toMatchObject({ workspaceWrites: 'deny' });
      }
    } finally { await host.dispose(); }
  });

  it('imports saved Review output without requiring an engine that can enforce write denial for fresh Runs', async () => {
    const { backend, agent } = createContributions(['newTurn'], { primary: 'executionRuns' });
    const open = vi.fn(async (): Promise<never> => { throw new Error('Unexpected fresh vendor review'); });
    const document = '{"native_summary":"A previously completed review"}';
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { executionRuns: { open, readSavedReview: input => {
        expect(input).toBe(document);
        return { summary: 'A previously completed review', reviewOutcome: 'complete', findings: [] };
      } } },
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        localAgentId: 'default', occurrenceId: 'saved-review', isCurrent: () => true },
    });
    const host = adapter!.runtimeCore.createExecutionRunBackend({
      scope: 'detached', cwd: '/repo', runId: 'saved-review-run', backendId: AGENT_ID,
      permissionMode: 'read_only', workspaceWrites: 'deny',
      start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral', intentInput: { savedReviewDocument: document } },
    });
    if (!host) throw new Error('Expected the finite saved Review host');
    const output: string[] = [];
    host.subscribeMessages(message => {
      if (message.type === 'model-output' && message.textDelta !== undefined) output.push(message.textDelta);
    });
    try {
      await host.provisionRuntime({ initialPrompt: 'Import Review' });
      await host.waitForTurnCompletion!();
      expect(output.join('')).toContain('A previously completed review');
      expect(open).not.toHaveBeenCalled();
    } finally { await host.dispose(); }
  });

  it('publishes measured usage from an attached finite executionRuns Agent once through the Session transport', async () => {
    const { backend, agent, identity } = createContributions([], { primary: 'executionRuns', localId: 'reviewer' });
    const usage = vi.fn<NonNullable<ApiSessionClient['publishUsageObservation']>>(
      async () => ({ status: 'sent', transport: 'http' }),
    );
    const parent = createMutableApiSessionClientFixture({ sessionId: 'requester-session',
      metadata: createTestMetadata({ path: '/parent', machineId: 'installed-machine' }),
      overrides: { publishUsageObservation: usage },
    });
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: agent.id,
        selected: { kind: 'plugin_engine', ownerId: agent.id, provenance: 'external', pluginId: identity.pluginId }, candidates: [] },
      nativeAgentRuntimeIdentity: { pluginId: identity.pluginId, localAgentId: identity.localId, agentId: agent.id, pluginVersion: '1.0.0',
        occurrenceId: 'finite-review-occurrence', isCurrent: () => true },
      nativeAgentRuntime: { executionRuns: { open(request, context) {
        if (request.kind !== 'create') throw new Error('Expected a new Run');
        return createFiniteExecutionRunHostRuntime({
          request, signal: context.signal,
          unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
          mapFailure: () => ({ code: 'review_failed', severity: 'error' }),
          async execute({ emit }) {
            // The external Agent emits the same observation shape as its process receipt,
            // with neither a native history subject nor a Happier turn id.
            emit({ kind: 'usage-observed', observationId: 'review-observation', source: 'deepsec-process',
              scope: 'turn_delta', tokens: { input: 8, output: 4, reasoning: null, cacheRead: null, cacheWrite: null, total: null } });
            return { status: 'complete' };
          },
        });
      } } },
    });
    const host = adapter?.runtimeCore.createExecutionRunBackend({
      scope: 'session_owned', cwd: '/parent', runId: 'finite-review', controllerOccurrenceId: 'finite-review-occurrence',
      backendId: agent.id, permissionMode: 'read_only',
      start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response' },
      sessionInteractionHost: { session: parent, machineId: 'installed-machine',
        permissionHandler: createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: agent.id }) },
    });
    if (!host) throw new Error('Expected the attached finite Agent Run');
    try {
      await host.provisionRuntime({ initialPrompt: 'Review the change' });
      await host.waitForTurnCompletion!();
      expect(usage.mock.calls).toEqual([[expect.objectContaining({
        externalKey: 'review-observation',
        observation: expect.objectContaining({ provider: agent.id, tokens: expect.objectContaining({ input: 8, total: null }) }),
      })]]);
    } finally { await host.dispose(); }
  });

  it.each(['approved', 'denied', 'canceled', 'agent-denied'] as const)(
    'settles a retained child Run approval as %s through the parent request store',
    async (decision) => {
      const { backend, agent } = createContributions();
      let state: AgentState = { requests: {}, completedRequests: {} };
      const rpc = new ServerBoundPermissionRpcHandlerManager('approval-parent');
      const parentTurn = new AbortController();
      const parent = { sessionId: 'approval-parent',
        rpcHandlerManager: rpc,
        getMetadataSnapshot: () => createTestMetadata({ path: '/parent', machineId: 'machine-a' }),
        getAgentStateSnapshot: () => state, updateMetadata: async () => undefined,
        updateAgentState: async (update: (previous: AgentState) => AgentState) => { state = update(state); },
        updateAgentStateRequestSettlement: async (update: (previous: AgentState) => AgentState) => { state = update(state); },
        enqueueAgentMessageCommitted: async () => undefined,
      };
      const permissionHandler = new ProviderEnforcedPermissionHandler(parent as unknown as ApiSessionClient, {
        logPrefix: '[ChildApproval]', getWorkspaceWrites: () => 'allow',
        onAbortRequested: () => parentTurn.abort(),
      });
      const offer = { requirementId: 'muse-requirement', source: 'muse', choices: [
        { id: 'allow_once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true } },
        { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } },
      ] } as const;
      const source = NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE;
      const approvalId = '01a20d9b-cbfb-77e3-bf3c-ef0629c1aa99';
      const stageOffer = (sourceIndex: number) => ({
        ...offer, requirementId: JSON.stringify({ approvalId, sourceIndex }),
        choices: [offer.choices[0], { id: 'abort', label: 'Reject', decision: 'abort', scope: 'once', response: { approved: false } }],
      } as const);
      let presentStage: ((sourceIndex: number) => Promise<unknown>) | undefined;
      let finishTurn: (() => void) | undefined;
      let settleFromProvider: (() => Promise<boolean>) | undefined;
      let requestFromProvider: (() => void) | undefined;
      let permissionResult: unknown;
      const adapter = await resolveBackendRuntimeCore({
        backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
        runtimeOwner: { backendId: AGENT_ID,
          selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
        nativeAgentRuntime: { sessions: { open: async (request, context) => {
          let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
          const permissions = context.services.sessions.current!.permissions;
          return {
            watch(listener) { publish = listener; return { dispose() {} }; },
            async send(input) {
              publish?.({ kind: 'input-accepted', sessionId: request.sessionId, sequence: 1, emittedAtMs: 1,
                inputIds: input.inputIds, delivery: input.delivery });
              publish?.({ kind: 'turn-start', sessionId: request.sessionId, sequence: 2, emittedAtMs: 2,
                turnId: input.delivery.turnId, startedBy: 'host' });
              requestFromProvider = () => {
                void permissions.requestDecision({ requestId: 'muse:approval', toolName: 'Bash', source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE,
                  input: { command: 'printf child' }, nativeChoices: offer }).then(
                  result => { permissionResult = result; },
                  error => { permissionResult = String(error); },
                );
              };
              presentStage = (sourceIndex) => {
                const nativeChoices = stageOffer(sourceIndex);
                const requestId = `muse:${nativeChoices.requirementId}`;
                return permissions.requestDecision({
                  requestId, toolName: 'Bash', source, nativeChoices,
                  input: { command: "printf 'ONE\\n' && printf 'TWO\\n'" },
                }, { async acknowledgeDecisionApplication(result) {
                  // MSP notifies approval/resolved while approval/decide awaits its ACK.
                  void permissions.settleObservedDecision!({
                    requestId, source, decision: result.nativeChoice?.choiceId === 'abort' ? 'abort' : 'approved',
                  });
                } });
              };
              if (decision === 'approved' || decision === 'denied') {
                settleFromProvider = () => permissions.settleObservedDecision!({
                  requestId: 'muse:approval', source, decision,
                });
              }
              finishTurn = () => publish?.({ ...(decision === 'canceled'
                ? { kind: 'turn-cancelled' as const, cause: 'user' as const } : { kind: 'turn-complete' as const }),
                sessionId: request.sessionId, sequence: 3, emittedAtMs: 3, turnId: input.delivery.turnId });
              return { status: 'admitted' };
            },
            async cancel({ turnId }) { finishTurn?.(); return { status: 'requested', turnId }; },
            async dispose() {},
          };
        } } },
        nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
          localAgentId: 'default', occurrenceId: 'approval-agent-occurrence', isCurrent: () => true,
          sourceCustody: { kind: 'managed', immutableGenerationId: 'child-approval-generation', installSource: 'npm' } },
      });
      const runtime = adapter!.runtimeCore.createExecutionRunBackend({
        scope: 'session_owned', cwd: '/parent', runId: 'approval-child', controllerOccurrenceId: 'approval-occurrence',
        backendId: AGENT_ID, permissionMode: 'default',
        start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
        sessionInteractionHost: { session: parent as unknown as ApiSessionClient, machineId: 'machine-a', permissionHandler,
          readOwnerAccountCredentials: async () => ({ token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } }),
        },
      });
      if (!runtime) throw new Error('Expected a retained child Run');
      try {
        const { runtimeId } = await runtime.provisionRuntime();
        await runtime.deliverInput(runtimeId, { text: 'Request child consent' }, {
          localId: 'approval-child-input',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
          effectiveCallerPermissionMode: 'default',
        });
        if (decision === 'agent-denied') {
          const executor = createActionExecutor({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({
              v: 1, approvalWaivedSurfaces: { 'session.permission.respond': ['agent'] },
            }),
            // The Home boundary normally transports the Action answer and stamps the daemon RPC.
            async sessionPermissionRespond({ requestId, nativeChoice, turnId }) {
              const received = await rpc.handlers.get('session.permission.respond')!(buildSessionPermissionRespondRpcParamsV1({
                id: requestId!, nativeChoice, ...(turnId ? { turnId } : {}),
              }), { ...serverStampedPermissionContext(parent.sessionId), callerAuthority: 'account_automation' });
              return received ?? { ok: true };
            },
          });
          for (const [sourceIndex, choiceId, selectedDecision] of [[0, 'allow_once', 'approved'], [1, 'abort', 'abort']] as const) {
            const nativeChoices = stageOffer(sourceIndex);
            const requestId = `execution-run:approval-child:approval-occurrence:${encodeURIComponent(`muse:${nativeChoices.requirementId}`)}`;
            const pending = presentStage!(sourceIndex);
            void pending.catch(() => undefined);
            await vi.waitFor(() => expect(state.requests?.[requestId]?.nativeChoices).toEqual(nativeChoices));
            const turnId = state.requests?.[requestId]?.turnId;
            const receipt = await executor.execute('session.permission.respond', {
              sessionId: parent.sessionId, requestId, turnId,
              nativeChoice: { requirementId: nativeChoices.requirementId, choiceId },
            }, {
              surface: 'agent', authority: 'account_automation', serverId: 'home-a', defaultSessionId: parent.sessionId,
              actionRequestId: `approval-stage-${sourceIndex}`, signal: parentTurn.signal,
              actionCaller: { kind: 'session', sessionId: parent.sessionId, starterDepth: 0, turnDepth: 0 },
            });
            expect(receipt, JSON.stringify({ sourceIndex, receipt })).toMatchObject({ ok: true, result: { ok: true } });
            expect(state.requests?.[requestId]).toBeUndefined();
            await expect(pending).resolves.toMatchObject({ decision: selectedDecision });
            parentTurn.signal.throwIfAborted();
          }
          // The second stage was refused and the Agent said nothing after it: only the child's turn fails.
          const refusedTurn = expect(runtime.waitForTurnCompletion!()).rejects.toMatchObject({
            executionRunErrorCode: 'execution_run_tool_refused', refusedTool: { name: 'Bash', readOnly: false } });
          finishTurn!();
          await refusedTurn;
          expect(parentTurn.signal.aborted).toBe(false);
          return;
        }
        requestFromProvider!();
        const requestId = 'execution-run:approval-child:approval-occurrence:muse%3Aapproval';
        await vi.waitFor(() => expect(state.requests?.[requestId],
          JSON.stringify({ published: Object.keys(state.requests ?? {}), permissionResult })).toMatchObject({ nativeChoices: offer }));
        const pendingAtTerminal: boolean[] = [];
        runtime.subscribeRuntimeEvents?.(event => {
          if (event.kind === 'turn-complete' || event.kind === 'turn-cancelled' || event.kind === 'turn-failed') {
            pendingAtTerminal.push(state.requests?.[requestId] !== undefined);
          }
        });
        if (decision === 'canceled') {
          await runtime.cancel(runtimeId);
          await expect(runtime.waitForTurnCompletion!()).rejects.toMatchObject({ name: 'AbortError' });
        } else {
          await expect(settleFromProvider!()).resolves.toBe(true);
          const completion = runtime.waitForTurnCompletion!();
          // This Agent ends its turn after the refusal without a word, so the turn did not succeed.
          const settled = decision === 'denied' ? expect(completion).rejects.toMatchObject({
            executionRunErrorCode: 'execution_run_tool_refused', refusedTool: { name: 'Bash', readOnly: false } }) : completion;
          finishTurn!();
          await settled;
        }
        expect(pendingAtTerminal).toEqual([false]);
        expect(state.requests?.[requestId]).toBeUndefined();
        expect(state.completedRequests?.[requestId]).toMatchObject({ status: decision });
      } finally {
        await runtime.dispose();
        await permissionHandler.abortPendingRequestsAndFlush('test cleanup');
      }
    },
  );

  it('binds native consent to the configured backend of a detached Run', async () => {
    const { backend, agent } = createContributions(['newTurn', 'steer', 'followUp'], {
      primary: 'sessions', toolDelivery: 'unsupported',
    });
    let state: AgentState = {};
    const store = new AgentStateRequestStore({ logPrefix: '[DetachedConsent]', target: {
      scopeId: 'detached-consent', readState: () => state,
      async updateState(update) { state = update(state); },
    } });
    const backendTarget = { kind: 'configuredAcpBackend', backendId: 'qa-inbox-1120-ready294-native' } as const;
    const offer = { requirementId: 'native-consent', source: 'acp', choices: [
      { id: 'allow', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true } },
      { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } },
    ] } as const;
    // The Agent is the only runtime substitution. The retained adapter, native
    // interaction service, scoped response target and request store are real.
    const open = createFixtureConversationOpener(async (_request, context) => {
        let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
          async send(input) {
            publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            publish?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
            const permissions = context.executionRun.services.permissions;
            if (!permissions) throw new Error('Expected the detached permissions service');
            await permissions.requestDecision({ requestId: 'acp-consent', toolName: 'Bash', source: 'acp',
              input: { command: 'echo detached-consent' }, nativeChoices: offer });
            publish?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
            return { status: 'admitted' };
          },
          async dispose() {},
        };
    });
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { sessions: { open } },
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        localAgentId: AGENT_ID, occurrenceId: 'detached-consent-lease', isCurrent: () => true },
    });
    const runtime = adapter?.runtimeCore.createExecutionRunBackend({ scope: 'detached', cwd: '/repo',
      runId: 'detached-consent', controllerOccurrenceId: 'detached-controller', callId: 'detached-call', sidechainId: 'detached-sidechain',
      backendTarget, backendId: AGENT_ID, permissionMode: 'default', getPermissionRequestStore: () => store,
      start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
    });
    if (!runtime) throw new Error('Expected a native Run adapter');
    try {
      await runtime.provisionRuntime();
      const delivery = runtime.deliverInput('detached-consent', { text: 'Request consent' }, {
        localId: 'detached-input',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        effectiveCallerPermissionMode: 'default',
      });
      void delivery.catch(() => undefined);
      await vi.waitFor(() => expect(store.listOutstandingRequests()).toEqual([expect.objectContaining({
        nativeChoices: offer,
        responseTarget: expect.objectContaining({ sessionId: null, runId: 'detached-consent',
          controllerOccurrenceId: 'detached-controller', backendId: backendTarget.backendId }),
      })]));
    } finally { await runtime.dispose(); }
  });

  it('continues Discuss on the same current detached summary Run after refinement', async () => {
    const { backend, agent, contributes } = createContributions(['newTurn', 'steer', 'followUp']);
    const inputs: Array<{ text: string; inputIds: readonly string[] }> = [];
    let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    // Only the external native Agent is substituted; adapter selection, public
    // projection, saved-result admission and input delivery are production owners.
    const open = createFixtureConversationOpener(async () => { return {
        watch(listener) { publish = listener; return { dispose() {} }; },
        async send(input) {
          inputs.push({ text: input.input.text, inputIds: input.inputIds });
          publish!({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          publish!({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
          publish!({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant',
            text: inputs.length === 1 ? '{"summaryMarkdown":"Refined summary"}' : 'The line changed to document the feature.' });
          publish!({ kind: 'turn-complete', turnId: input.delivery.turnId });
          return { status: 'admitted' };
        },
        async dispose() {},
      }; });
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: { contributes }, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { sessions: { open } },
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        generation: 'summary-generation', isCurrent: () => true },
    } as never);
    const cwd = '/run/detached-summary';
    // Saved results belong to the person whose Run made them.
    const asOwner = <T>(work: () => T) => runWithScmAccountScope('summary-owner', work);
    const runtime = adapter!.runtimeCore.createExecutionRunBackend({ scope: 'detached', cwd,
      runId: 'refined-summary', controllerOccurrenceId: 'refined-occurrence', callId: 'call', sidechainId: 'sidechain',
      backendId: AGENT_ID, permissionMode: 'read_only',
      start: { intent: 'scm_diff_summary', runClass: 'long_lived', retentionPolicy: 'resumable' },
    } as never);
    if (!runtime) throw new Error('Expected the native summary adapter');
    let saved: Awaited<ReturnType<typeof scmDiffSummaryResultStore.create>> | undefined;
    try {
      const { runtimeId } = await runtime.provisionRuntime({ initialPrompt: 'Refine the captured summary.' });
      await runtime.waitForTurnCompletion?.();
      const state: ExecutionRunState = { runId: 'refined-summary', callId: 'call', sidechainId: 'sidechain',
        sessionId: null, depth: 0, intent: 'scm_diff_summary', backendTarget: { kind: 'builtInAgent', agentId: AGENT_ID },
        backendId: AGENT_ID, instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1 };
      // This current controller fixture models the remote Run read boundary.
      const controller = { kind: 'backend', backend: runtime, cancelled: false, runtimeId, turnInFlight: false } as unknown as
        Extract<ExecutionRunController, { kind: 'backend' }>;
      const publicRun = projectExecutionRunPublicState(state, controller);
      expect(publicRun.lifecycle?.state).toBe('current');
      expect(resolveExecutionRunInteractionAffordances(publicRun)).toMatchObject({
        canSend: true, canSteer: true, canFollowUp: false,
      });
      saved = await asOwner(() => scmDiffSummaryResultStore.create({ cwd, output: ScmDiffSummaryGenerateOutputSchema.parse({
        success: true, sourceKey: 'comparison', runId: state.runId, requestedOutputs: ['summary'],
        metadata: { source: { kind: 'workingTree' }, sourceKey: 'comparison' },
        comparison: { id: 'comparison', source: { kind: 'workingTree' }, repository: { rootPath: cwd }, endpoints: {},
          inventory: { state: 'complete', files: [], reasons: [] } },
        outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'Refined summary' } } },
        analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
      }) }));
      const { resultId, revision } = saved;
      const discussion = await asOwner(() => executeScmDiffSummaryResultAction({ actionId: 'scm.diffSummary.discuss', cwd,
        input: { cwd, resultId, expectedRevision: revision, message: 'Why did the line change?' },
        actionContext: { surface: 'cli', executionRunTargetMachineId: 'machine-a' },
        executeCanonicalAction: async (actionId, input) => {
          if (actionId === 'execution.run.get') return { ok: true, result: { run: publicRun } };
          if (actionId !== 'execution.run.send') throw new Error(`Unexpected child Action ${actionId}`);
          const request = ExecutionRunSendRequestSchema.parse(input);
          expect(request.runId).toBe(state.runId);
          const accepted = await runtime.deliverInput(runtimeId, { text: request.message }, { localId: request.localInputId! });
          expect(accepted.status).toBe('admitted');
          return { ok: true, result: { ok: true } };
        },
      }));
      expect(discussion, JSON.stringify(discussion)).toMatchObject({ success: true, runId: state.runId, inputId: expect.any(String) });
      await runtime.waitForTurnCompletion?.();
      expect(inputs).toHaveLength(2);
      expect(inputs[1]?.text).toContain('Why did the line change?');
      expect(discussion).toMatchObject({ inputId: inputs[1]?.inputIds[0] });
      expect(await asOwner(() => scmDiffSummaryResultStore.read({ cwd, resultId })))
        .toMatchObject({ success: true, result: { revision } });
    } finally {
      await runtime.dispose();
      const stored = saved;
      if (stored) await asOwner(() => scmDiffSummaryResultStore.delete({ cwd, resultId: stored.resultId, expectedRevision: stored.revision }));
    }
  });

  it('publishes a terminal child workspace trust question through the real child context', async () => {
    const { backend, agent } = createContributions();
    setActiveAccountSettingsSnapshot({ scopeKey: 'child-trust', source: 'network', settingsVersion: 1,
      settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] },
    });
    let state: AgentState = { requests: {}, completedRequests: {} };
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'trust-parent', encryptionMode: 'plain', logger: () => {} });
    // Session persistence/RPC ingress and the native terminal are the boundaries.
    const parent = { sessionId: 'trust-parent', rpcHandlerManager,
      getMetadataSnapshot: () => ({ path: '/parent', machineId: 'machine-a' }),
      getAgentStateSnapshot: () => state, updateMetadata: async () => undefined,
      updateAgentState: async (update: (previous: AgentState) => AgentState) => { state = update(state); },
      updateAgentStateRequestSettlement: async (update: (previous: AgentState) => AgentState) => { state = update(state); },
      enqueueAgentMessageCommitted: async () => undefined,
      setExecutionRunWorkerUpdateSource: () => {},
    };
    const token = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":"trust-owner"}').toString('base64url')}.`;
    const metadata = createTestMetadata({ path: '/parent', machineId: 'machine-a' });
    const controls: SessionRuntimeControls = {};
    applySessionRuntimeControls(controls, { readPermissionHandler: () => permissions });
    // Session RPC registration precedes runtime installation. Its generic
    // routes are replaced by the live native permission owner below.
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager, token, serverId: 'trust-home', serverUrl: 'http://127.0.0.1:1',
      readOwnerAccountCredentials: async () => ({ token, encryption: null }),
      metadataPath: '/parent', metadata, sessionId: parent.sessionId,
      session: parent as unknown as ApiSessionClient, getSessionMetadata: () => metadata,
      sessionRuntimeControls: controls,
      enqueueSessionUserMessage: async () => {},
      enqueueUserTextMessageCommitted: async () => ({ persisted: true, delivered: true }),
      enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
      enqueueVoiceAgentTranscriptTurnCommitted: async () => ({ persisted: true, delivered: true }),
      sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }),
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    const permissions = new ProviderEnforcedPermissionHandler(parent as unknown as ApiSessionClient, { logPrefix: '[ChildTrust]' });
    const trust = 'Accessing workspace:\n/tmp/new-child\nQuick safety check: Is this a project you created or one you trust?\n❯ No, exit\n  Yes, I trust this folder\nEnter to confirm · Esc to cancel';
    const focusedTrust = trust.replace('❯ No, exit', '  No, exit').replace('  Yes, I trust this folder', '❯ Yes, I trust this folder');
    const port = createFakeControlPort({ captures: [trust, focusedTrust, '──────────────────────────────\n❯ \n──────────────────────────────'] });
    let startup: ReturnType<typeof createClaudeUnifiedResumeChoiceStartupHandler> | undefined;
    let context: AgentSessionRuntimeContext | undefined;
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, runtimeRegistry: null, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { sessions: { open: async (_request, childContext) => {
        context = childContext;
        startup = createClaudeUnifiedResumeChoiceStartupHandler({ ctx: createClaudeNativeAgentSdkContext(childContext),
          sessionId: parent.sessionId, port, settleMs: 0, wait: async () => undefined });
        await startup.handle(parseClaudeScreenState(trust));
        return { send: async () => ({ status: 'admitted' }), cancel: async () => ({ status: 'notRunning' }),
          watch: () => ({ dispose() {} }), dispose: async () => { await startup?.dispose(); } };
      } } },
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        localAgentId: 'default', occurrenceId: 'agent-occurrence', sourceCustody: { kind: 'managed', immutableGenerationId: 'child-trust-generation', installSource: 'npm' },
        isCurrent: () => true },
      // The real runner operation bundle has no live Session permission binding.
      createNativeAgentInvocationServices: async () => createUnavailablePluginServices(),
    });
    const runtime = adapter!.runtimeCore.createExecutionRunBackend({
      scope: 'session_owned', cwd: '/tmp/new-child', runId: 'trust-child', controllerOccurrenceId: 'trust-child-occurrence',
      backendId: AGENT_ID, permissionMode: 'read_only',
      start: { intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response' },
      sessionInteractionHost: { session: parent as unknown as ApiSessionClient, machineId: 'machine-a', permissionHandler: controls.readPermissionHandler!()!,
        readOwnerAccountCredentials: async () => ({ token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } }),
      },
    });
    try {
      await runtime!.provisionRuntime!();
      await vi.waitFor(() => expect(Object.keys(state.requests ?? {})).toHaveLength(1));
      const [requestId, request] = Object.entries(state.requests ?? {})[0]!;
      expect(requestId).toContain('execution-run:trust-child:trust-child-occurrence:');
      expect(request).toMatchObject({ tool: 'AskUserQuestion', arguments: { happierDialog: { dialogId: 'trust_folder' } } });
      expect(port.sentLiteral).toEqual([]);
      const answer = await rpcHandlerManager.handleRequest({ method: `${parent.sessionId}:session.user_action.answer`,
        params: { id: requestId, approved: true, answers: { claudeUnifiedTerminalTrustFolder: ['trust_once'] } },
        callerAuthority: 'present_user',
      });
      expect(answer, JSON.stringify(answer)).toBeUndefined();
      await vi.waitFor(() => expect(state.requests?.[requestId]).toBeUndefined());
      expect(port.sentKeys).toEqual(['ArrowDown', 'Enter']);
      expect(state.completedRequests?.[requestId]).toMatchObject({ status: 'approved' });
      await expect(context!.services.sessions.current!.permissions.requestDecision({ requestId: 'unadmitted-edit', toolName: 'Edit', input: {} }))
        .resolves.toMatchObject({ decision: 'denied' });
    } finally {
      await startup?.dispose();
      await runtime?.dispose();
      await permissions.abortPendingRequestsAndFlush('test cleanup');
      await registration.dispose();
      applySessionRuntimeControls(controls, null);
    }
  });

  it.each([
    { mode: 'read_only', writes: 'deny' as const, read: { decision: 'approved' }, edit: { decision: 'denied' } },
    { mode: 'no_tools', writes: 'deny' as const, read: { decision: 'denied' }, edit: { decision: 'denied' } },
    { mode: 'default', writes: 'deny' as const, read: null, edit: { decision: 'denied' } },
    { mode: 'default', writes: 'allow' as const, read: null, edit: null },
  ])('enforces the $mode Run ceiling without a recipe allowlist (workspace writes=$writes)', async ({ mode, writes, read, edit }) => {
    const parent = createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: AGENT_ID });
    const scope = createRunScopedExecutionPermissionHandler({ runId: 'child', controllerOccurrenceId: 'child-occurrence', handler: parent,
      toolPolicy: resolveSessionOwnedRunToolPolicy({ agentId: AGENT_ID, parentMetadata: null,
        options: { permissionMode: mode, workspaceWrites: writes } }),
    });
    expect(scope.handler.getImmediateDecision?.('read', 'Read', { file_path: '/pinned/context.txt' })).toEqual(read);
    expect(scope.handler.getImmediateDecision?.('edit', 'Edit', { file_path: '/pinned/context.txt', old_string: 'before', new_string: 'after' })).toEqual(edit);
    await scope.dispose('Test completed');
  });

  it.each([
    { label: 'legacy omission', causal: {}, expected: 'approved_for_session' },
    { label: 'own undefined', causal: { causalPermissionAuthority: undefined }, expected: 'denied' },
    { label: 'own null', causal: { causalPermissionAuthority: null }, expected: 'denied' },
    { label: 'valid admission', causal: { causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const,
      admittedPermissionCeiling: 'default' as const } }, expected: 'approved_for_session' },
  ])('preserves $label through the attached Run permission projection', async ({ causal, expected }) => {
    const parent = createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: AGENT_ID, allowedTools: ['Read'] });
    const options: Parameters<typeof resolveSessionOwnedRunToolPolicy>[0]['options'] = {
      permissionMode: 'default', start: { allowedTools: ['Read'], unlistedTools: 'deny' },
    };
    // Model invalid/lost authority at the host boundary without asserting that
    // its malformed value satisfies the admitted authority TypeScript type.
    for (const [key, value] of Object.entries(causal)) Reflect.defineProperty(options, key, { value, enumerable: true });
    const run = createRunScopedExecutionPermissionHandler({ runId: 'child', controllerOccurrenceId: 'child-occurrence', handler: parent,
      toolPolicy: resolveSessionOwnedRunToolPolicy({ agentId: AGENT_ID, parentMetadata: null, options }),
    });
    await expect(run.handler.handleToolCall('read', 'Read', { file_path: '/repo/a' })).resolves.toMatchObject({ decision: expected });
    await run.dispose('Test completed');
  });
  it.each([
    {},
    { allowedTools: ['Read'], unlistedTools: 'deny' as const },
    { allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'ask' as const },
  ])('refuses a child recipe that broadens a confined parent before native open: %j', async (toolPolicy) => {
    const { backend, agent } = createContributions();
    const open = vi.fn();
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { sessions: { open } } as unknown as AgentRuntime,
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        occurrenceId: 'agent-occurrence', isCurrent: () => true },
    } as never);
    expect(() => adapter?.runtimeCore.createExecutionRunBackend({
      scope: 'session_owned', cwd: '/parent', runId: 'child', controllerOccurrenceId: 'child-occurrence',
      callId: 'child-call', sidechainId: 'child-side', backendId: AGENT_ID, permissionMode: 'yolo',
      start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable', ...toolPolicy },
      sessionInteractionHost: { session: { sessionId: 'parent', getMetadataSnapshot: () => ({
        path: '/parent', allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny',
      }) }, machineId: 'machine-a', permissionHandler: {
        handleToolCall: async () => ({ decision: 'approved' }), abortPendingRequestAndFlush: async () => undefined,
      } },
    } as never)).toThrow(expect.objectContaining({ executionRunErrorCode: 'execution_run_not_allowed' }));
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    { list: 'the same tools in another order', allowedTools: ['WebSearch', 'mcp__wilson-brief__*'] },
    { list: 'fewer tools', allowedTools: ['WebSearch'] },
    { list: 'no tool', allowedTools: [] },
  ])('admits a Run with $list under a confined parent', async ({ allowedTools }) => {
    const { backend, agent } = createContributions();
    const open = vi.fn();
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { sessions: { open } } as unknown as AgentRuntime,
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        occurrenceId: 'agent-occurrence', isCurrent: () => true },
    } as never);
    const runtime = adapter?.runtimeCore.createExecutionRunBackend({
      scope: 'session_owned', cwd: '/parent', runId: 'child', controllerOccurrenceId: 'child-occurrence',
      callId: 'child-call', sidechainId: 'child-side', backendId: AGENT_ID, permissionMode: 'read-only',
      start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable',
        allowedTools, unlistedTools: 'deny' },
      sessionInteractionHost: { session: { sessionId: 'parent', getMetadataSnapshot: () => ({
        path: '/parent', allowedTools: ['mcp__wilson-brief__*', 'WebSearch'], unlistedTools: 'deny',
      }) }, machineId: 'machine-a', permissionHandler: {
        handleToolCall: async () => ({ decision: 'approved' }), abortPendingRequestAndFlush: async () => undefined,
      } },
    } as never);
    expect(runtime).toBeDefined();
    expect(open).not.toHaveBeenCalled();
    await runtime?.dispose();
  });

  it('keeps parent tasks and readiness authoritative across retained siblings and late child publications', async () => {
    const { backend, agent } = createContributions();
    let metadata = { path: '/parent', machineId: 'machine-a' } as Metadata;
    let agentState: AgentState = { capabilities: { inFlightSteerAvailable: true } };
    const parent = {
      sessionId: 'session-a',
      getMetadataSnapshot: () => metadata,
      updateMetadata: async (update: (value: Metadata) => Metadata) => { metadata = update(metadata); },
      updateAgentState: async (update: (value: AgentState) => AgentState) => { agentState = update(agentState); },
    };
    const publication = {
      sourceSequence: 1, observedAtMs: 1,
      items: [{ localId: 'parent-task', kind: 'task' as const, origin: 'vendor' as const,
        status: 'active' as const, title: 'Parent task', updatedAtMs: 1 }],
    };
    const parentPublication = await createNativeAgentSessionWorkStateService({
      session: parent, pluginId: AGENT_ID, contributionId: AGENT_ID, agentId: AGENT_ID,
      occurrenceId: 'agent-occurrence', declarations: [{ id: 'tasks', itemKinds: ['task'] }],
      isCurrent: () => true,
    }).publisher('tasks').publish(publication);
    expect(parentPublication.status).toBe('applied');
    const parentMetadata = structuredClone(metadata);
    const parentReadiness = structuredClone(agentState);
    const contexts: AgentSessionRuntimeContext[] = [];
    const adapter = await resolveBackendRuntimeCore({
      backend, agent, executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: { backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] },
      nativeAgentRuntime: { sessions: { open: async (_request, context) => {
        contexts.push(context);
        return { send: async () => ({ status: 'admitted' as const }), cancel: async () => ({ status: 'notRunning' as const }),
          watch: () => ({ dispose() {} }), dispose() {} } satisfies AgentSessionRuntime;
      } } } satisfies AgentRuntime,
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId: AGENT_ID,
        occurrenceId: 'agent-occurrence', isCurrent: () => true },
    } as never);
    const runs = [];
    for (const runId of ['child-a', 'child-b']) {
      const run = adapter!.runtimeCore.createExecutionRunBackend({
        scope: 'session_owned', cwd: '/parent', runId, controllerOccurrenceId: `${runId}-occurrence`,
        callId: `${runId}-call`, sidechainId: runId, backendId: AGENT_ID, permissionMode: 'default',
        start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
        sessionInteractionHost: { session: parent, machineId: 'machine-a', permissionHandler: {
          handleToolCall: async () => ({ decision: 'approved' }), abortPendingRequestAndFlush: async () => undefined,
        } },
      } as never)!;
      await run.provisionRuntime();
      runs.push(run);
    }
    for (const context of contexts) {
      await context.workState.publisher('tasks').publish({ ...publication,
        items: [{ ...publication.items[0], localId: 'child-task', title: 'Child task' }] });
      context.session.services.activeInput.bind({
        isTurnInFlight: () => false, canSteer: () => false, onPromptQueued() {},
        applyPermissionIntentDuringTurn: () => { throw new Error('Not exercised by publication test'); },
        clearTerminalComposer: () => { throw new Error('Not exercised by publication test'); }, interruptPendingInputAndRun() {},
      });
      context.session.services.activeInput.publishStatus({
        steerAvailable: false, steerUnavailableReason: 'turn_settling', stateUpdatedAtMs: 2,
        terminalComposerDraftPresent: false, terminalComposerClearSupported: false,
        inFlightConfigurationApplySupported: false, pendingInputInterruptAndRunLocalId: null,
        pendingInputInterruptAndRunStateAt: null,
      });
    }
    expect(metadata).toEqual(parentMetadata);
    expect(agentState).toEqual(parentReadiness);
    await runs[0].dispose();
    await expect(contexts[0].workState.publisher('tasks').publish({ ...publication, sourceSequence: 2 }))
      .rejects.toThrow();
    expect(metadata).toEqual(parentMetadata);
    expect(agentState).toEqual(parentReadiness);
    await runs[1].dispose();
  });
  it.each([
    {
      label: 'retained',
      start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
    },
    {
      label: 'bounded',
      start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' },
    },
  ])('refuses a $label Session-owned Run when its parent host custody is missing', async ({ start }) => {
    const { backend, agent } = createContributions();
    const open = vi.fn();
    const adapter = await resolveBackendRuntimeCore({
      backend,
      agent,
      executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: {
        backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID },
        candidates: [],
      },
      nativeAgentRuntime: { sessions: { open } } as unknown as AgentRuntime,
      nativeAgentRuntimeIdentity: {
        pluginId: AGENT_ID,
        pluginVersion: '1.0.0',
        agentId: AGENT_ID,
        generation: 'agent-generation',
        isCurrent: () => true,
      },
    } as never);

    expect(() => adapter?.runtimeCore.createExecutionRunBackend({
      scope: 'session_owned',
      cwd: '/run/missing-parent',
      runId: 'run-missing-parent',
      controllerOccurrenceId: 'run-missing-parent-occurrence',
      callId: 'run-missing-parent-call',
      sidechainId: 'run-missing-parent-sidechain',
      backendId: AGENT_ID,
      permissionMode: 'default',
      start,
    } as never)).toThrow(expect.objectContaining({
      code: 'execution_run_interaction_unavailable',
    }));
    expect(open).not.toHaveBeenCalled();
  });

  it('constructs a truthful execution-run context only for explicit detached scope', async () => {
    const { backend, agent } = createContributions();
    const sessionOpen = vi.fn();
    const executeMcpChild = `
      if (process.env.WILSON_TOKEN !== 'synthetic-token') process.exit(1);
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { method, id, params } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === 'initialize'
          ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
          : { tools: [{ name: 'inspect', inputSchema: { type: 'object' } }] };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
      });
    `;
    let readNativeRequester: ((signal: AbortSignal) => Promise<Awaited<ReturnType<typeof readMcpExecutionSource>>>) | undefined;
    let openedContext: AgentExecutionRunRuntimeContextV1 | null = null;
    const readOpenedContext = (): AgentExecutionRunRuntimeContextV1 | null => openedContext;
    const executionRunOpen = vi.fn(async (request: AgentExecutionRunOpenRequest, context: AgentExecutionRunRuntimeContextV1) => {
      openedContext = context;
      if (request.kind !== 'create') throw new Error('Expected to open the bounded Run');
      const config = request.mcpServers?.wilson_brief;
      if (!config) throw new Error('Expected the admitted Project MCP relay');
      expect(config.env).not.toHaveProperty('WILSON_TOKEN');
      const client = new Client({ name: 'native-agent-fixture', version: '1' });
      try {
        await client.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
        expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['inspect']);
      } finally { await client.close(); }
      let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        async send(input) {
          const turnId = input.delivery.turnId;
          publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
          publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: '{"verdict":"done"}' });
          publish?.({ kind: 'turn-complete', turnId });
          return { status: 'admitted' };
        },
        watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
        async dispose() {},
      } satisfies AgentExecutionRunConversationRuntimeV1;
    });
    const adapter = await resolveBackendRuntimeCore({
      backend,
      agent,
      runtimeRegistry: null,
      createNativeAgentInvocationServices: async ({ signal, isOccurrenceCurrent }) => {
        const source = await readNativeRequester?.(signal);
        if (!source || source.kind !== 'requester' || source.identity.kind === 'owner_person') {
          throw new Error('Expected admitted Agent source custody');
        }
        return { ...createUnavailablePluginServices(), exec: createStablePluginExecService({
          signal, isOccurrenceCurrent,
          agentIsolation: { requesterIdentity: source.identity,
            read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
          async resolveExecutable() { throw new Error('The native process is a test boundary'); },
          async resolvePath() { throw new Error('No filesystem Action is used'); },
        }) };
      },
      executionSurfaces: createEmptyBackendExecutionSurfaces(),
      runtimeOwner: {
        backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID },
        candidates: [],
      },
      nativeAgentRuntime: {
        sessions: {
          open: createFixtureConversationOpener(executionRunOpen, sessionOpen),
        },
      } satisfies AgentRuntime,
      nativeAgentRuntimeIdentity: {
        pluginId: AGENT_ID,
        pluginVersion: '1.0.0',
        agentId: AGENT_ID,
        occurrenceId: 'agent-generation',
        isCurrent: () => true,
      },
    });

    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      mcpServerCatalog: await loadMcpServerCatalogV1({ mode: 'plain', material: null, readRow: async () => ({
        status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, bindings: [{
          id: 'wilson-brief-all', serverId: 'wilson-brief', enabled: true,
          target: { t: 'project', projectKey: 'admitted-project' }, createdAt: 1, updatedAt: 1,
        }], servers: [{
          id: 'wilson-brief', name: 'wilson-brief', transport: 'stdio',
          stdio: { command: process.execPath, args: ['-e', executeMcpChild] },
          env: { WILSON_TOKEN: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:wilson-token' } },
          createdAt: 1, updatedAt: 1,
        }] } },
      }) }),
      savedSecretCatalogState: 'ready', savedSecretResources: [{
        resourceId: 'wilson-token', ownerAccountId: 'owner', displayName: 'Test token', kind: 'token',
        encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'wilson-token', mode: 'plain',
          content: { v: 1, name: 'Test token', kind: 'token', value: 'synthetic-token' } }),
      }],
    };

    const ownerToken = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    if (snapshot.mcpServerCatalog?.status !== 'ready') throw new Error('Expected the fixture MCP catalog');
    // Home transport is replaced; actual Account/Session birth and Machine
    // custody qualify the source before the detached Run materializes MCP.
    const sourceFixture = await createProjectSessionRuntimeFixture({
      accountId: 'owner', serverId: 'detached-run-owner', serverUrl: 'https://detached-run-owner.test',
      homeServerIdentityId: 'srv_detached_run_owner', boundSessionId: 'detached-source-parent',
      credentials: { token: ownerToken, encryption: null }, mcpCatalog: snapshot.mcpServerCatalog.catalog,
      readAdditionalHttpResponse: async url => {
        if (new URL(url).pathname !== '/v1/account/saved-secrets/resources/materials') return undefined;
        return { status: 200, data: { resources: [{
        resourceId: 'wilson-token', encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: snapshot.savedSecretResources?.[0]?.storedContent,
        entry: { ref: 'happier:shared-secret:v1:wilson-token', source: 'shared_resource', relationship: 'owner',
          ownerAccountId: 'owner', name: 'Test token', kind: 'token', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] } };
      },
    });
    const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true, credentialResources: { enabled: true } } }, capabilities: {} });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(features)));
    const childEnvironment = createEnvKeyScope([REQUESTER_SESSION_ID_ENV]);
    childEnvironment.patch({ [REQUESTER_SESSION_ID_ENV]: 'detached-source-parent' });
    onTestFinished(() => childEnvironment.restore());
    const sourceCredentials = await readRequesterSessionCredentialsForChild(requesterSessionCredentialPath({
      happyHomeDir: sourceFixture.directory, sessionId: 'detached-source-parent', attribution: sourceFixture.bootstrap.attribution,
    }));
    if (!sourceCredentials) throw new Error('Expected the actual admitted child credential custody');
    const ownerSnapshot = createExecutionRunAccountSettingsSnapshotResolver({ machineId: 'machine',
      serverHttpBaseUrl: 'https://detached-run-owner.test', readCredentials: async () => ({ token: ownerToken, encryption: null }),
      isOwnerCurrent: () => true, onSettings: () => {} });
    readNativeRequester = vi.fn(signal => readMcpExecutionSource({ credentials: sourceCredentials,
      sessionId: 'detached-source-parent', machineId: 'machine', serverHttpBaseUrl: 'https://detached-run-owner.test',
      signal }).then(source => qualifyMcpExecutionSourceForHost(source, signal)));
    // The real admission reader supplies the operation before native open.
    await ownerSnapshot();
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    onTestFinished(() => { vi.unstubAllEnvs(); });

    const runtime = adapter?.runtimeCore.createExecutionRunBackend({
      scope: 'detached',
      cwd: sourceFixture.directory,
      runId: 'run-detached',
      controllerOccurrenceId: 'run-detached-occurrence',
      callId: 'run-detached-call',
      sidechainId: 'run-detached-sidechain',
      backendId: AGENT_ID,
      permissionMode: 'default',
      start: { intent: 'agent', runClass: 'bounded', retentionPolicy: 'resumable',
        instructions: 'Check the supplied goal and most recent turn.', localInputId: 'judge-input',
        resultContract: { kind: 'json', schema: { type: 'object', properties: { verdict: { enum: ['progress', 'no_progress', 'done'] } }, required: ['verdict'], additionalProperties: false } } },
      machineId: 'machine',
      projectContext: { projectRef: { serverId: 'detached-run-owner', projectKey: 'admitted-project' } },
      resolveAccountSettingsSnapshot: ownerSnapshot,
    } as never);
    const messages: import('@/agent/core/AgentMessage').AgentMessage[] = [];
    runtime?.subscribeMessages(message => messages.push(message));
    // A resumable Run keeps its conversation; the Session itself stays closed, as checked below.
    expect(runtime?.interaction).toMatchObject({ kind: 'retained_agent_session.v1' });
    await expect(runtime?.provisionRuntime({ initialPrompt: 'Run independently' })).resolves.toEqual({
      runtimeId: 'run-detached',
    });

    try {
      expect(sessionOpen).not.toHaveBeenCalled();
      expect(executionRunOpen).toHaveBeenCalledOnce();
      expect(readNativeRequester).toHaveBeenCalled();
      await expect(runtime?.waitForTurnCompletion?.()).resolves.toBeUndefined();
      const output = messages.filter(message => message.type === 'model-output').map(message => message.textDelta ?? message.fullText ?? '').join('');
      const openedRun = executionRunOpen.mock.calls[0]?.[0];
      if (!openedRun || !('resultContract' in openedRun)) throw new Error('Expected bounded Run result contract');
      expect(decodeExecutionRunProfileResult(output, openedRun.resultContract))
        .toEqual({ ok: true, value: { verdict: 'done' } });
      expect(executionRunOpen.mock.calls[0]?.[0]).toMatchObject({ localInputId: 'judge-input', resultContract: { kind: 'json' } });
      expect(Object.keys(openedRun.mcpServers ?? {})).toEqual(expect.arrayContaining(['wilson_brief']));
      const observedContext = readOpenedContext();
      if (!observedContext) throw new Error('Expected detached Execution Run context');
      expect(observedContext).toMatchObject({
        scope: { kind: 'execution_run', executionRunId: 'run-detached' },
        executionRun: { id: 'run-detached' },
      });
      expect(observedContext).not.toHaveProperty('session');
      expect(observedContext.executionRun.services).not.toHaveProperty('transcripts');
    } finally {
      await runtime?.dispose();
      await ownerSnapshot.dispose();
    }
  });

  it.each([
    { title: 'opens with the Run-bound tool profile and materializes terminal images after committing to the Run sidechain', refuse: false },
    { title: 'preserves a Run context refusal when retiring source follow fails', refuse: true },
  ])('$title', async ({ refuse }) => {
    const refusal = Object.assign(new Error('Run tool binding refused'), { code: 'test_run_tool_binding_refused' });
    const retireSourceFollow = vi.fn(async () => {
      if (refuse) throw new Error('test source follow retirement failed');
    });
    const { backend, agent } = createContributions();
    const runtimeLifetime = new AbortController();
    const witness: AgentInvocationTurnAdmissionWitness = {
      inputId: 'input-run-a',
      turnId: 'turn-run-a',
      userMessageSeq: 1,
      userMessageSeqs: [1],
    };
    const controller = {
      kind: 'backend',
      controllerOccurrenceId: 'run-a-occurrence-1',
    } as ExecutionRunController;
    const occurrences = createExecutionRunOccurrenceWitnessRegistry(new Map([['run-a', controller]]));
    occurrences.register({
      runId: 'run-a',
      sidechainId: 'sidechain-a',
      runtimeLifetimeSignal: runtimeLifetime.signal,
      controller: controller as Extract<ExecutionRunController, { kind: 'backend' }>,
      readActiveTurnAdmissionWitness: () => witness,
    });

    const enqueued: { provider: string; body: Record<string, unknown> }[] = [];
    const publicationOrder: string[] = [];
    type MediaRequest = Parameters<NonNullable<NonNullable<Parameters<typeof resolveBackendRuntimeCore>[0]['executionSurfaces']['externalSession']>['materializeTranscriptMedia']>>[0];
    const materialized: MediaRequest[] = [];
    const parentSession = {
      sessionId: 'session-a',
      getMetadataSnapshot: () => ({ path: '/parent', machineId: 'machine-a' }),
      updateMetadata: async () => undefined,
      updateAgentState: async () => undefined,
      fetchCommittedTranscriptLocalIdBaseline: async () => ({ localIds: new Set<string>(), complete: true }),
      enqueueAgentMessageCommitted: async (provider: string, body: Record<string, unknown>) => {
        enqueued.push({ provider, body });
        publicationOrder.push('commit');
        return { persisted: true, delivered: true };
      },
    };
    // The parent's durable writer must never receive a Session-owned Run event.
    const parentEnqueue = vi.spyOn(parentSession, 'enqueueAgentMessageCommitted');

    const disposeRunToolBinding = vi.fn();
    const skills = { pluginRoot: '/skills/session-a/runs/run-a', skillsRoot: '/skills/session-a/runs/run-a/skills',
      items: [{ name: 'child-only', skillId: 'child-skill', digest: 'sha256:child', directory: '/skills/session-a/runs/run-a/skills/child-only' }], nativeDisables: [] };
    let toolBindingRequest: NativeAgentSessionRunToolBindingRequest | null = null;
    const composeRunToolBinding = vi.fn(async (request: NativeAgentSessionRunToolBindingRequest) => {
      if (refuse) throw refusal;
      toolBindingRequest = request;
      return {
        mcpServers: { happier: { command: 'happier-mcp', args: ['--run', request.runId] } },
        skills,
        supportedSessionReadActions: [],
        dispose: disposeRunToolBinding,
      };
    });

    let openedContext: AgentSessionRuntimeContext | null = null;
    let openedMcpServers: unknown = undefined;
    let openedSkills: unknown = undefined;
    const open = vi.fn(async (request: { mcpServers?: unknown; skills?: unknown }, context: AgentSessionRuntimeContext) => {
      openedMcpServers = request.mcpServers;
      openedSkills = request.skills;
      openedContext = context;
      await context.session.services.transcripts.publishSessionEvent({ type: 'switch', mode: 'local' });
      await context.session.services.transcripts.followSource!({ providerSessionId: 'native-run-a', replay: 'fresh' });
      throw new Error('stop-after-open-request');
    });

    // Native Agent source transport and durable transcript persistence are the boundaries;
    // Run composition, terminal follow, and transcript projection remain real.
    const externalSessionHostOperations: NonNullable<Parameters<typeof resolveBackendRuntimeCore>[0]['externalSessionHostOperations']> = {
      bindSession: () => ({
        executeFollow: async () => ({ status: 'unavailable', code: 'not-configured' }),
        executeProviderSessionFollow: async ({ listener }) => {
          await listener({
            kind: 'data', providerSessionId: 'native-run-a', source: { kind: 'claudeConfig', projectId: 'project' },
            fromCursor: null, nextCursor: 'image-cursor',
            items: [{ id: 'image-item', timestampMs: 10, kind: 'event',
              toolResultMedia: { sourceMessageId: 'image-source-message', toolCallId: 'read-image' },
              data: { role: 'agent', content: { type: 'acp', agentId: AGENT_ID, data: {
                type: 'tool-result', callId: 'read-image', output: [{ type: 'image' }],
              } } },
            }],
          });
          return { status: 'following', startingCursor: null, subscription: { dispose: async () => undefined } };
        },
        retire: retireSourceFollow,
      }),
    };
    const executionSurfaces: Parameters<typeof resolveBackendRuntimeCore>[0]['executionSurfaces'] = {
      ...createEmptyBackendExecutionSurfaces(),
      externalSession: {
        validateSource: ({ source }) => ({ ok: true, source }),
        listCandidates: async () => ({ candidates: [], nextCursor: null }),
        pageTranscript: async () => { throw new Error('Follow supplies the source page'); },
        readAfterTranscript: async () => ({ outcome: 'already_current' }),
        materializeTranscriptMedia: async request => {
          request.signal?.throwIfAborted();
          materialized.push(request);
          publicationOrder.push('media');
        },
      },
    };
    const adapter = await resolveBackendRuntimeCore({
      backend,
      agent,
      executionSurfaces,
      externalSessionHostOperations,
      runtimeOwner: {
        backendId: AGENT_ID,
        selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID },
        candidates: [],
      },
      nativeAgentRuntime: { sessions: { open } } as unknown as AgentRuntime,
      nativeAgentRuntimeIdentity: {
        pluginId: AGENT_ID,
        pluginVersion: '1.0.0',
        agentId: AGENT_ID,
        generation: 'agent-generation',
        isCurrent: () => true,
      },
    } as never);

    const runtime = adapter?.runtimeCore.createExecutionRunBackend({
      scope: 'session_owned',
      cwd: '/run/a',
      runId: 'run-a',
      controllerOccurrenceId: 'run-a-occurrence-1',
      backendId: AGENT_ID,
      permissionMode: 'default',
      start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
      sessionInteractionHost: {
        session: parentSession,
        machineId: 'machine-a',
        permissionHandler: {
          handleToolCall: async () => ({ decision: 'approved' }),
          abortPendingRequestAndFlush: vi.fn(async () => undefined),
        },
        composeRunToolBinding,
      },
      sessionOwnedRunScope: {
        runId: 'run-a',
        workDepth: 4,
        sidechainId: 'sidechain-a',
        readCurrentRunOccurrence: occurrences.reader.readCurrentRunOccurrence,
        publishSupportedSessionReadActions: vi.fn(),
        projectRunTranscriptSession: () => ({
          sessionId: parentSession.sessionId,
          requiresDurableTurnCompletionMarker: true,
          updateMetadata: parentSession.updateMetadata,
          enqueueAgentMessageCommitted: async (
            provider: string,
            body: Record<string, unknown>,
          ) => await parentSession.enqueueAgentMessageCommitted(
            provider,
            { ...body, sidechainId: 'sidechain-a' },
          ),
        }),
      },
    } as never);
    expect(runtime, 'retained Session-owned Run runtime').toBeTruthy();

    const openFailure = await runtime!.provisionRuntime().catch((error: unknown) => error);

    if (refuse) {
      expect(retireSourceFollow).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
      expect(openFailure).toMatchObject({ message: refusal.message, code: refusal.code });
      return;
    }

    // The Run's own tool profile reached the provider open request.
    expect(openedMcpServers).toEqual({ happier: { command: 'happier-mcp', args: ['--run', 'run-a'] } });
    expect(openedSkills).toEqual(skills);
    expect(toolBindingRequest!.agentId).toBe(AGENT_ID);
    expect(composeRunToolBinding).toHaveBeenCalledTimes(1);
    expect(toolBindingRequest!.runId).toBe('run-a');
    expect(toolBindingRequest!.cwd).toBe('/run/a');
    expect(toolBindingRequest!.getPermissionMode()).toBe('default');
    // The Run's occurrence owner answers currentness; the parent turn is not borrowed.
    expect(toolBindingRequest!.readCurrentRunOccurrence('run-a')?.sidechainId).toBe('sidechain-a');
    expect(toolBindingRequest!.isCurrent()).toBe(true);
    // Host-service transcript publication landed in the Run sidechain, not the main transcript.
    expect(openedContext).toBeTruthy();
    expect(parentEnqueue).toHaveBeenCalledTimes(2);
    expect(enqueued[0]?.body).toMatchObject({ sidechainId: 'sidechain-a', type: 'event' });
    expect(enqueued[1]?.body).toMatchObject({ sidechainId: 'sidechain-a', type: 'tool-result', callId: 'read-image' });
    expect(publicationOrder).toEqual(['commit', 'commit', 'media']);
    expect(materialized).toEqual([expect.objectContaining({
      source: { kind: 'claudeConfig', projectId: 'project' }, remoteSessionId: 'native-run-a',
      itemId: 'image-item', sourceMessageId: 'image-source-message', toolCallId: 'read-image', cursor: 'image-cursor',
      signal: expect.any(AbortSignal),
    })]);
    expect(openFailure).toMatchObject({ message: 'stop-after-open-request' });

    // A failed open releases the Run-specific tool binding, never the parent's.
    expect(disposeRunToolBinding).toHaveBeenCalledTimes(1);
  });

  it.each([
    { requester: 'guest', receivesGuestCapabilities: true },
    { requester: 'contributor', receivesGuestCapabilities: false },
    { requester: undefined, receivesGuestCapabilities: false },
  ] as const)('gives the protected requester\'s selected MCP and Skills to an attached Run only when $requester requested it', async ({ requester, receivesGuestCapabilities }) => {
    // The owner's Machine hosts guest's protected Session. A third person's attached
    // Run crosses the real bridge, Run scope, runtime core and Session tool composer,
    // and must never receive guest's selected MCP servers, whose relay resolves guest's saved secrets.
    const { agent, backend, contributes, identity } = createContributions(['newTurn'], { primary: 'sessions', localId: 'agent' });
    const agentId = agent.id;
    const sessionId = 'protected-guest-session';
    const guestSelectedMcp = SelectedMcpFactsSchema.parse({
      kind: 'selected_mcp',
      mcpServers: { guestDocs: { command: 'guest-docs', args: ['mcp-relay'],
        env: { HAPPIER_SESSION_MCP_REGISTRATION_ID: 'b'.repeat(64) } } },
      mcpServerIdentities: { guestDocs: { serverId: 'guest-docs-server', serverTitle: 'Guest docs', managedDispatch: true } },
      mcpToolApprovalSettings: { guestDocs: { policy: { default: 'ask', overrides: {} }, tools: [] } },
      mcpToolPolicy: { guestDocs: { unlisted: 'ask', tools: {} } },
      mcpServersStrictMode: true,
    });
    // The daemon's admitted-facts read is the process boundary for guest's facts.
    const guestSelectedSkills = SelectedSkillsFactsSchema.parse({
      kind: 'selected_skills', plan: { plan: 'index', items: [], nativeDisables: [], diagnostics: [] },
      indexItems: [{ skillId: 'selected', name: 'guest-private-review', digest: 'a'.repeat(64), description: 'Guest only',
        disableModelInvocation: false, userInvocable: true }],
    });
    const readAdmittedFacts = vi.fn(async (demand: RunnerAdmittedFactsDemand): Promise<RunnerAdmittedFacts> => {
      switch (demand.kind) {
        case 'selected_run_capabilities':
          return {
            kind: demand.kind,
            ...(demand.executionRunOccurrenceId ? { mcp: guestSelectedMcp } : {}),
            ...(demand.skills ? { skills: guestSelectedSkills } : {}),
          };
        case 'selected_skills':
          return guestSelectedSkills;
        case 'selected_mcp':
          return guestSelectedMcp;
        default:
          throw new Error(`Unexpected admitted-facts request: ${demand.kind}`);
      }
    });
    const guestSettingsRead = vi.fn(async (): Promise<never> => {
      throw new Error('An attached Run must not reopen the protected requester settings');
    });
    const permissionHandler = { handleToolCall: async () => ({ decision: 'approved' as const }),
      abortPendingRequestAndFlush: async () => undefined };
    let realHost: NativeAgentSessionInteractionHostBinding | undefined;
    const metadata = createTestMetadata({ path: process.cwd(), machineId: 'owner-machine' });
    const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
      setExecutionRunWorkerUpdateSource: source => {
        realHost = Reflect.get(source, 'sessionInteractionHost') as NativeAgentSessionInteractionHostBinding;
      },
      readDaemonPluginToolCatalog: async () => [],
    } });
    // The Home is the persistence boundary: guest's plain Account has one Skill and no Project rows, and this host
    // runs on guest's own Session credential, as the protected Session launch binds it.
    const guestSkill = { id: 'selected', ownerAccountId: 'guest', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'Guest skill', bundleSchemaId: 'skills.skill_md_v1' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [{ path: 'SKILL.md',
        contentBase64: Buffer.from('---\nname: guest-private-review\ndescription: Guest only\n---\nBody').toString('base64'), contentKind: 'utf8' }] }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const home = createServer((incoming, response) => {
      const path = new URL(incoming.url!, 'http://localhost').pathname;
      response.setHeader('Content-Type', 'application/json');
      if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) response.end(JSON.stringify(
        ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] })));
      else if (path === '/v1/account/encryption') response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      else if (path === '/v1/account/encryption/currentness') response.end(JSON.stringify({ mode: 'plain', version: 1,
        settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      else if (path === '/v1/account/entity-rows/prompt-library') response.end(JSON.stringify({ status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain',
          v: key === 'skill-rules' ? { key, value: { v: 1, rules: [{ id: 'all', skillId: 'selected', target: { t: 'allMachines' },
            enabled: true, createdAt: 1, updatedAt: 1 }] } } : emptyPromptLibraryRecordV1(key) } })) }));
      else if (path === '/v2/account/settings/history') response.end(JSON.stringify({ snapshots: [] }));
      else if (path === '/v1/account/entity-rows/profiles/transfer'
        || path === '/v1/account/entity-rows/registry-sources/transfer') response.end(JSON.stringify({ status: 'absent' }));
      else if (path === '/v1/artifacts') response.end(JSON.stringify([guestSkill]));
      else if (path === '/v1/artifacts/selected') response.end(JSON.stringify(guestSkill));
      else if (path === '/v2/account/settings') response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: { schemaVersion: 6 } } }));
      else { response.statusCode = 404; response.end('{}'); }
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    onTestFinished(() => new Promise<void>(resolve => { home.closeAllConnections(); home.close(() => resolve()); }));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing Home address');
    const serverUrl = `http://127.0.0.1:${address.port}`;
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
    const guestCredentials = bindRequesterSessionCredentialScope({ token, encryption: null }, {
      serverId: 'owner-home', serverHttpBaseUrl: serverUrl, requesterSession: { sessionId, attribution: {
        serverId: 'owner-home', accountId: 'guest', machineId: 'owner-machine', installationId: 'installation' } } });
    const environment = { ...process.env };
    const sessionRpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const registration = hostedSessionScope.run({
      environment, runtimeConfiguration: new SessionRuntimeConfiguration(environment), termination: undefined, startupStop: new AbortController(), sessionId,
      protectedRequesterLaunch: { projection: { accountId: 'guest', serverId: 'owner-home', sessionId, versionFloor: 0 } },
    }, () => registerSessionClientRuntimeHandlers({
      rpcHandlerManager: sessionRpc, token, serverId: 'owner-home', serverUrl,
      session, sessionId, metadataPath: process.cwd(), metadata, getSessionMetadata: () => metadata,
      sessionRuntimeControls: { resolveAccountSettingsSnapshot: Object.assign(guestSettingsRead, { readAdmittedFacts }),
        readPermissionHandler: () => permissionHandler as never },
      readOwnerAccountCredentials: async () => guestCredentials,
      enqueueSessionUserMessage: async () => { throw new Error('Unexpected transcript write'); },
      enqueueUserTextMessageCommitted: async () => { throw new Error('Unexpected transcript write'); },
      enqueueAgentMessageCommitted: async () => { throw new Error('Unexpected transcript write'); },
      enqueueVoiceAgentTranscriptTurnCommitted: async () => { throw new Error('Unexpected transcript write'); },
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    }));
    if (!realHost?.composeRunToolBinding) throw new Error('Missing production Run tool composer');
    const composeRunToolBinding = realHost.composeRunToolBinding;
    let skillIndex = '';
    let sessionContext: Parameters<typeof connectSessionMcpClient>[0] | undefined;
    // An ordinary Skill read opens guest's Account settings for this Session first.
    await sessionRpc.handleRequest({ method: `${sessionId}:skills.read`,
      params: { name: 'guest-private-review', sessionId }, callerAuthority: 'present_user' });
    // The native Agent factory is the external boundary; it records what the Run opened with.
    const opened = Promise.withResolvers<{ mcpServers?: unknown }>();
    // The Run closes its tool socket when the open settles, so the open waits until its tools were listed.
    const toolsListed = Promise.withResolvers<void>();
    const executionSurfaces = createEmptyBackendExecutionSurfaces();
    const runtimeOwner: BackendRuntimeOwnerResolution = { backendId: agentId,
      selected: { kind: 'plugin_engine', ownerId: AGENT_ID, provenance: 'external', pluginId: AGENT_ID }, candidates: [] };
    const engineAdapter = await resolveBackendRuntimeCore({
      backend, agent, executionSurfaces, runtimeOwner,
      nativeAgentRuntime: { sessions: { open: async (request: { mcpServers?: unknown }) => {
        opened.resolve(request);
        await toolsListed.promise;
        throw new Error('stop-after-open-request');
      } } } as unknown as AgentRuntime,
      nativeAgentRuntimeIdentity: { pluginId: AGENT_ID, pluginVersion: '1.0.0', agentId,
        localAgentId: identity.localId, occurrenceId: 'contributor-run', isCurrent: () => true },
      createNativeAgentInvocationServices: async () => createUnavailablePluginServices(),
    } as never);
    if (!engineAdapter) throw new Error('Expected a native Session adapter');
    const profileCatalog = buildExecutionRunProfileCatalog();
    const resolution = { backendId: agentId, agentId, provenance: 'external' as const,
      runtimeOwner, backend, agent, engineAdapter, executionSurfaces, diagnostics: [] };
    const engineRegistry: ResolvedCliEngineRegistry = {
      contributions: contributes,
      resolveExecutionRunProfileCatalog: async () => profileCatalog,
      resolveForBackendId: async () => resolution,
      resolveForAgentTarget: async () => resolution,
      resolveExecutionSurfaces: async () => executionSurfaces,
    } as never;
    const bridge = new ExecutionRunHostBridge({ parentProvider: agentId, cwd: process.cwd(), happyHomeDir: process.cwd(),
      machineId: 'owner-machine', sendAcp: async () => {},
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      resolveExecutionRunProfileCatalog: () => ({ profileCatalog, engineRegistry }),
      resolveAccountSettingsSnapshot: async () => null,
      sessionInteractionHost: { session, machineId: 'owner-machine', permissionHandler,
        readAppliedChildSelection: async () => ({ status: 'applied', backendTarget: { kind: 'agent', identity },
          modelId: null, connectedServices: null }),
        composeRunToolBinding: async (request: Parameters<typeof composeRunToolBinding>[0]) => {
          const binding = await composeRunToolBinding(request);
          skillIndex = binding.skillIndex ?? '';
          sessionContext = binding.sessionMcpContext;
          return binding;
        } },
    } as never);
    try {
      const started = await bridge.start({ sessionId, cwd: process.cwd(), intent: 'delegate',
        backendTarget: { kind: 'agent', identity }, modelSelection: null, instructions: 'Summarize the docs.',
        permissionMode: 'read_only', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response',
        ...(requester ? { requesterWorkAttributionV1: { serverId: 'owner-home', accountId: requester, machineId: 'owner-machine', installationId: 'installation' } } : {}),
      } as never);
      const request = await Promise.race([opened.promise,
        bridge.waitForTerminal(started.runId).then(() => { throw new Error(`Run ended before native open: ${JSON.stringify(bridge.get(started.runId)?.error)}`); })]);
      const servers = (request.mcpServers ?? {}) as Record<string, unknown>;
      expect(Object.hasOwn(servers, 'guestDocs')).toBe(receivesGuestCapabilities);
      expect(skillIndex.includes('guest-private-review')).toBe(receivesGuestCapabilities);
      expect(readAdmittedFacts.mock.calls.length > 0).toBe(receivesGuestCapabilities);
      // Everyone's Run keeps the tools this Session serves itself.
      const connection = await connectSessionMcpClient(sessionContext!);
      try { expect((await connection.client.listTools()).tools.map(tool => tool.name)).toContain('action_spec_get'); }
      finally { await connection.close(); }
    } finally {
      toolsListed.resolve();
      await bridge.dispose();
      await registration.disposeExecutionRuns();
      await registration.dispose();
    }
  });
});
