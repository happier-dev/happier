import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import axios from 'axios';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { ExecutionRunGetResponseSchema, QualifiedConnectedAccountListResponseV4Schema, type SessionInputAdmissionResultV1 } from '@happier-dev/protocol';
import { getAgentStaticModels } from '@happier-dev/agents';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import type { ExecutionRunState } from './executionRunTypes';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistryTypes';
import type { PluginDaemonModuleNamespace } from '@/plugins/runtime/types';
import type { ExecutionRunProfileContributionCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { reloadConfiguration } from '@/configuration';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import type { ExecutionRunAdmittedPendingInputV1, ExecutionRunPendingInputBinding } from '@/api/session/client/transport/sessionClientInteractionApi';
import type { SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { TranscriptSessionPort } from '@/api/session/transcriptPort';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createExecutionRunTranscriptCustodyError } from './executionRunTranscriptPublisher';
import { resolveExecutionRunInitialInputLocalId } from './initialInput';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { ApiClient } from '@/api/api';
import { CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES } from '@/daemon/connectedServices/runs/materializeContract';
import type { Credentials } from '@/persistence';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { withAgentPreflightCatalog } from '@/capabilities/probes/withAgentPreflightCatalog';
import { invokeCliPreflightMethod } from '@/capabilities/probes/agentPreflight';
import { readNativeExecutionRunOfferedModel } from './structuredOutputAdmission';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';

const materialize = vi.hoisted(() => vi.fn());
// Only daemon transport, external Agent process and persisted credentials are doubled.
vi.mock('@/daemon/controlClient', async original => ({
  ...await original<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: materialize,
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));
vi.mock('@/persistence', async original => ({
  ...await original<typeof import('@/persistence')>(),
  readStoredCredentials: async () => ({ token: 'pending-run-fixture', encryption: null }),
}));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

// Saved comparisons and commit plans belong to the Account that asked for them.
// The Run keeps that Account itself; the test names it only for its own reads.
const REQUESTER = { serverId: 'home', accountId: 'account-1', machineId: 'machine-1', installationId: 'installation-1' };
const inRequesterAccount = <T>(effect: () => T): T => runWithScmAccountScope(REQUESTER.accountId, effect);
const TEST_BACKEND_ID = 'test.pending-refusal/agent' as never;
let directory: string;
let homeDirectory: string;
let admittedFixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
let openNativeSession: (request: AgentSessionOpenRequest) => Promise<AgentSessionRuntime>;
const bridges: ExecutionRunHostBridge[] = [];
const parentSessions: Pick<ReturnType<typeof createMutableApiSessionClientFixture>, 'close'>[] = [];
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'happier-run-refusal-'));
  homeDirectory = mkdtempSync(join(tmpdir(), 'happier-run-refusal-home-'));
  execFileSync('git', ['init', '--quiet', directory]);
  writeFileSync(join(directory, 'change.txt'), 'one change\n');
});
beforeEach(() => {
  vi.stubEnv('HAPPIER_HOME_DIR', homeDirectory);
  reloadConfiguration();
});
afterEach(async () => {
  await Promise.all(bridges.splice(0).map(manager => manager.dispose()));
  await Promise.all(parentSessions.splice(0).map(session => session.close()));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  reloadConfiguration();
});
afterAll(async () => {
  // Model admission and the bridge must observe the same authoritative controller.
  // Its fixture owns shutdown once, after every table row has released its Runs.
  try { await admittedFixture?.dispose(); }
  finally { for (const path of [directory, homeDirectory]) rmSync(path, { recursive: true, force: true }); }
});

function createHarness(detached = false, checkConnectedServicesGenerationCurrent?: ConstructorParameters<typeof ExecutionRunHostBridge>[0]['checkConnectedServicesGenerationCurrent'],
  resolution?: { engineRegistry: ResolvedCliEngineRegistry; profileCatalog: ExecutionRunProfileContributionCatalog;
    readNativeOfferedModel?: NonNullable<Parameters<ExecutionRunHostBridge['start']>[0]['readNativeOfferedModel']> }) {
  let consume: ExecutionRunPendingInputBinding['consume'] | undefined;
  let observeInputBound!: () => void;
  const inputBound = new Promise<void>(resolve => { observeInputBound = resolve; });
  const acceptedInputs = new Set<string>();
  const rejectedInputs = new Set<string>();
  const delivering = new Map<string, ExecutionRunAdmittedPendingInputV1>();
  /** What the Home hands out again: a message this host took and let go of before its Agent had it. */
  const released: ExecutionRunAdmittedPendingInputV1[] = [];
  const reclaimedInputIds: string[] = [];
  const releaseUndeliveredInput = vi.fn((localId: string) => { released.push(delivering.get(localId)!); });
  const settlements: SessionProviderInputOutcome[] = [];
  const enqueueSessionUserMessageWithDisposition = vi.fn<(input: { text: string; localId: string }) => Promise<SessionInputAdmissionResultV1>>(
    async (input) => ({ status: 'accepted', localId: input.localId }));
  let observeFirstEnqueuedInput: () => void = () => undefined;
  const firstEnqueuedInput = new Promise<void>(resolve => { observeFirstEnqueuedInput = resolve; });
  const listExecutionRunPendingDeliveryStatuses = vi.fn(async () => [
    { localId: 'queued-1', status: 'queued' as const, deliveryStatus: { status: 'queued' as const } },
    { localId: 'blocked-1', status: 'blocked' as const, deliveryStatus: { status: 'blocked' as const, reason: 'session_input_target_unavailable' as const } },
  ]);
  const blockExecutionRunPendingDelivery = vi.fn(async () => true);
  // A finished answer counts once the Home has it.
  const enqueueAgentMessageCommitted = vi.fn<NonNullable<TranscriptSessionPort['enqueueAgentMessageCommitted']>>(
    async () => ({ persisted: true, delivered: true }));
  const sendAcp = vi.fn<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sendAcp']>(async () => undefined);
  const parentSession = createMutableApiSessionClientFixture({ sessionId: 'session-1', metadata: createTestMetadata({ path: directory }) });
  parentSessions.push(parentSession);
  const permissionHandler = new ProviderEnforcedPermissionHandler(parentSession, { logPrefix: '[Run refusal fixture]' });
  const manager = new ExecutionRunHostBridge({
    // External Account preference input for this admission fixture.
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    parentProvider: TEST_BACKEND_ID,
    cwd: detached ? directory : process.cwd(),
    sendAcp,
    checkConnectedServicesGenerationCurrent,
    ...(resolution ? { resolveExecutionRunProfileCatalog: async () => resolution } : {}),
    ...(!detached ? { sessionInteractionHost: {
      // Parent Agent configuration is an external runtime observation; child selection stays real.
      readAppliedChildSelection: async () => ({ status: 'applied' as const, backendTarget: { kind: 'builtInAgent' as const, agentId: 'claude' },
        modelId: getAgentStaticModels('claude', { catalogOnly: true })[0]!.id, connectedServices: null }),
      session: Object.assign(parentSession, {
        sessionId: 'session-1',
        enqueueAgentMessageCommitted,
        enqueueSessionUserMessageWithDisposition: async (input: Parameters<typeof enqueueSessionUserMessageWithDisposition>[0]) => {
          const disposition = await enqueueSessionUserMessageWithDisposition(input);
          observeFirstEnqueuedInput();
          return disposition;
        },
        bindExecutionRunPendingInput: (binding: ExecutionRunPendingInputBinding) => {
          consume = input => {
            delivering.set(input.localId!, input);
            const admitted = binding.consume(input);
            binding.wake?.();
            return admitted;
          };
          observeInputBound();
          return { getMetadataSnapshot: () => parentSession.getMetadataSnapshot(), waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
            shouldAttemptPendingMaterialization: () => released.length > 0, reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
            materializeNextPendingMessageSafely: async () => {
              const input = released.shift();
              if (!input) return { type: 'no_pending' as const };
              binding.consume(input);
              reclaimedInputIds.push(input.localId!);
              return { type: 'materialized' as const, localId: input.localId!, seq: null, content: null };
            },
            releaseUndeliveredInput,
            observeProviderInputSettlement: async (outcome: SessionProviderInputOutcome) => {
              settlements.push(outcome);
              if (outcome.kind === 'accepted') acceptedInputs.add(outcome.localId);
              if (outcome.kind === 'rejected_before_effect') rejectedInputs.add(outcome.localId);
              return true;
            },
            readHomeConnection: () => 1,
            waitForHomeConnection: async () => {},
            readDurableProviderInputAcceptanceV1: async (localId: string) => acceptedInputs.has(localId) ? 'accepted' as const
              : rejectedInputs.has(localId) ? 'not_accepted' as const : 'unknown' as const,
            dispose() {} };
        },
        listExecutionRunPendingDeliveryStatuses,
        blockExecutionRunPendingDelivery,
      }),
      machineId: 'machine-1',
      permissionHandler,
    } } : {}),
  });
  bridges.push(manager);
  const runs = (manager as unknown as { runs: Map<string, ExecutionRunState> }).runs;
  const controllers = (manager as unknown as { controllers: Map<string, unknown> }).controllers;
  return {
    manager,
    runs,
    controllers,
    listExecutionRunPendingDeliveryStatuses,
    blockExecutionRunPendingDelivery,
    releaseUndeliveredInput,
    reclaimedInputIds,
    enqueueAgentMessageCommitted,
    enqueueSessionUserMessageWithDisposition,
    firstEnqueuedInput,
    settlements,
    sendAcp,
    inputBound,
    consume: (input: ExecutionRunAdmittedPendingInputV1) => consume?.(input),
  };
}

describe('retained Run provider-effect refusal', () => {
  it.each(['missing_requester', 'missing_review_requester', 'native_unavailable', 'native_input_too_large', 'followup_unavailable', 'async_native_refused', 'initial', 'followup', 'publication_failed', 'active_host_refused', 'active_native_refused', 'active_unknown'] as const)(
    'settles refused inputs and failed prior publication through the admitted Agent, saved SCM result and strict public consumer (%s)', async phase => {
    const missingRequester = phase === 'missing_requester' || phase === 'missing_review_requester';
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const sent = vi.fn<AgentSessionRuntime['send']>(async () => ({ status: 'admitted' }));
    let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let nativeSessionId = '';
    const changesAgain = phase === 'initial' || phase === 'followup';
    const activationFor = (generation: number) => `11111111-1111-4111-8111-11111111111${generation}`;
    let poolGeneration = 1;
    const nativeDeliveries: { generation: number; inputIds: readonly string[] }[] = [];
    const open = vi.fn(async (request: AgentSessionOpenRequest): Promise<AgentSessionRuntime> => {
      const generation = poolGeneration;
      // The pool moves while the first replacement is opening on generation 2.
      if (changesAgain && generation === 2) poolGeneration = 3;
      return {
        watch(next) { nativeSessionId = request.sessionId; emit = next; next({ kind: 'provider-session-id', providerSessionId: 'refusal-provider-session',
          sessionId: request.sessionId, sequence: 1, emittedAtMs: 1 }); return { dispose() {} }; },
        send(request) {
          if (changesAgain) nativeDeliveries.push({ generation, inputIds: request.inputIds });
          return sent(request);
        },
        async dispose() {},
      };
    });
    const plugin = definePlugin({ id: 'test.pending-refusal', version: '0.0.0', displayName: 'Refusal fixture',
      hostAccess: { required: [{ id: 'session-runtime', capability: 'sessions', reason: 'Use the current Session.',
        scope: { access: ['read', 'write', 'control'] } }], optional: [] }, entrypoints: { daemon: './daemon.mjs' },
      agents: { agent: { declaration: { title: 'Refusal Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        connectedAccounts: [{ purpose: 'primary', service }], capabilities: { sessions: {
          open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: false, workspaceWrites: 'deny' } } },
        factory: () => ({ sessions: { open } }),
        preflightSessionControls: { probeModels: () => [{ id: 'fixture-model', name: 'Fixture model', capabilities: { structuredOutput: 'supported' } }] },
        sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } } } });
    const agent = { pluginId: plugin.manifest.id, localId: 'agent' };
    const agentId = `${agent.pluginId}/${agent.localId}`;
    const credentials: Credentials = { token: randomUUID(), encryption: { type: 'legacy', secret: randomBytes(32) } };
    const api = await ApiClient.create(credentials);
    const requester = createForegroundPurposeOwnerFixture({ consumer: agent, service, accountId: 'fixture-profile',
      materializeAccount: async () => { throw new Error('This Agent declares no Account launch material'); } });
    // Only Home HTTP is substituted. Selection, purpose activation and preflight
    // materialization use the same owners as the requester-bound daemon reader.
    const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
      ref: { service, accountId: 'fixture-profile' }, authenticationModeId: 'oauth', status: 'connected',
      revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      configurationReady: true, configurationRevision: null, scopes: [],
    }] });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (new URL(String(url)).pathname === '/v4/connect/qualified/accounts') return { status: 200, data: accounts };
      throw new Error('Unexpected requester Home read');
    });
    // Building the registry asks the Home which plugins this Account has.
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const availability = absentAccountPluginAvailabilityHttpResponse(String(url), body);
      if (availability) return availability;
      throw new Error('Unexpected fixture Home request');
    });
    openNativeSession = open;
    const fixture = admittedFixture ??= await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: homeDirectory, controller: pluginReloadController,
      plugins: [{ manifest: plugin.manifest, files: {
        'agent.mjs': `let open; export function configure(callback) { open = callback; }
          export function createRuntime() { return { sessions: { open: request => open(request) } }; }`,
        'daemon.mjs': `import * as leaf from './agent.mjs';
          export function activate(api) { api.agents.register('agent', leaf.createRuntime, {
            sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
            preflightSessionControls: { probeModels: () => [{ id: 'fixture-model', name: 'Fixture model', capabilities: { structuredOutput: 'supported' } }] } }); }
          export function configureUnitLeaf(open) { leaf.configure(open); return { activate }; }`,
      }, instantiateCommittedModule(module) {
        if (typeof module.configureUnitLeaf !== 'function') throw new Error('Missing external Agent boundary');
        const configured: unknown = module.configureUnitLeaf((request: AgentSessionOpenRequest) => openNativeSession(request));
        if (!configured || typeof configured !== 'object' || !('activate' in configured)
          || typeof configured.activate !== 'function') throw new Error('Missing external Agent activation');
        return configured as PluginDaemonModuleNamespace;
      } }] });
    let manager: ExecutionRunHostBridge | undefined;
    try {
      const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
      const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({ resolveAgentIdentity: () => agent });
      const sourceCustody = fixture.registry.readPluginSourceCustody?.(agent.pluginId);
      if (!sourceCustody) throw new Error('Missing admitted Agent source');
      materialize.mockImplementation(async (request: { runId: string; connectedServices: unknown }) => {
        if (missingRequester) {
          return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable };
        }
        const activationId = activationFor(poolGeneration);
        return { ok: true, result: {
          activationId, env: {}, connectedServicesBindings: request.connectedServices,
          registration: { v: 1, activationId, runKey: request.runId, agentId,
            agentContribution: { ...agent, sourceCustody }, materializationKey: request.runId,
            connectedServicesBindings: request.connectedServices, connectedServiceSelectionsEnv: {}, sessionDirectory: directory, materializedRoot: null },
        } };
      });
      sent.mockClear();
      sent.mockImplementation(async () => ({ status: 'admitted' }));
      let current = true;
      const generationSignals: (AbortSignal | undefined)[] = [];
      const generationReads: { activationId: string | undefined; current: boolean }[] = [];
      const readNativeOfferedModel = vi.fn<NonNullable<Parameters<ExecutionRunHostBridge['start']>[0]['readNativeOfferedModel']>>(
        request => withAgentPreflightCatalog({ agentId }, context => readNativeExecutionRunOfferedModel({
          ...request, ...context, ...(missingRequester ? {} : { promptCredentials: credentials }), accountSettings: {},
          preflightDependencies: { createApiClient: async () => api,
            activatePurposeBindings: requester.owner.activatePurposeBindings, connectedAccountsOwner: requester.owner },
        })));
      const harness = createHarness(false, async ({ signal, registration }) => {
        generationSignals.push(signal);
        if (!changesAgain) return { current };
        const { activationId } = registration;
        const isCurrent = activationId === activationFor(poolGeneration);
        generationReads.push({ activationId, current: isCurrent });
        return { current: isCurrent };
      }, { engineRegistry, profileCatalog, readNativeOfferedModel });
      manager = harness.manager;
      const comparison = await inRequesterAccount(() => captureScmComparison({ cwd: directory, source: { kind: 'workingTree' }, sessionId: 'session-1' }));
      if (missingRequester) {
        // Missing requester credentials must fail closed before any native send.
        const response = await withAgentPreflightCatalog({ agentId }, context => invokeCliPreflightMethod(agentId, 'probeModels', {
          backendTarget: { kind: 'builtInAgent', agentId }, cwd: directory,
          connectedServices: { v: 2, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
            source: 'connected', selection: 'profile', profileId: 'fixture-profile' } } },
        }, { agentCatalogEntry: context.catalogEntry, agentRegistrySnapshot: context.registrySnapshot,
          createAgentInvocationServices: context.createAgentInvocationServices, isAgentRegistryCurrent: context.isCurrent,
          createApiClient: async () => api, activatePurposeBindings: requester.owner.activatePurposeBindings,
          connectedAccountsOwner: requester.owner,
          // As a Run reads it: an absent requester never becomes this computer's own sign-in.
          accountContext: { credentials: null, accountSettings: {} },
        }, {}));
        expect(response).toMatchObject({ ok: false, error: { code: 'connected-service-preflight-failed' } });
      }
      const start = harness.manager.start({ sessionId: 'session-1', cwd: directory,
        intent: phase === 'missing_review_requester' ? 'review' : 'scm_diff_summary',
        ...(phase === 'missing_review_requester' ? { resolvedRole: resolveExecutionRunRoleV1({
          roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} },
        }) } : {}),
        backendTarget: { kind: 'builtInAgent', agentId }, initialInput: { kind: 'deferred_session_pending' },
        modelId: 'fixture-model',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        requesterWorkAttributionV1: REQUESTER,
        connectedServices: { v: 2, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
          source: 'connected', selection: 'profile', profileId: 'fixture-profile' } } },
        intentInput: { cwd: directory, source: comparison.comparison.source, comparisonId: comparison.comparison.id,
          outputs: phase === 'missing_review_requester' ? ['walkthrough'] : ['commitPlan'] } });
      const started = await start;
      if (missingRequester) {
        await harness.manager.waitForTerminal(started.runId);
        expect(readNativeOfferedModel.mock.calls[0]?.[0]).toMatchObject({ modelId: 'fixture-model' });
        expect(harness.manager.get(started.runId)).toMatchObject({ status: 'failed',
          error: { code: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable } });
        expect(open).not.toHaveBeenCalled();
        expect(sent).not.toHaveBeenCalled();
        return;
      }
      while (harness.manager.getPublic(started.runId)?.status === 'running'
        && !harness.manager.getPublic(started.runId)?.interaction) {
        await harness.manager.waitForRunStateChange(started.runId);
      }
      const provisioned = harness.manager.getPublic(started.runId);
      expect(provisioned, JSON.stringify(provisioned)).toMatchObject({ status: 'running',
        interaction: { kind: 'retained_agent_session.v1' } });
      // The Run shows as running before its saved result is seeded and it takes input.
      await harness.inputBound;
      const runtimeSignal = (harness.controllers.get(started.runId) as ExecutionRunBackendController).backend.getRuntimeLifetimeSignal();
      const resultId = (harness.runs.get(started.runId)!.intentInput as { resultId: string }).resultId;
      const scope = { cwd: directory, sessionId: 'session-1', resultId };
      const initialInputId = resolveExecutionRunInitialInputLocalId(started.runId);
      const readSavedResult = () => inRequesterAccount(() => scmDiffSummaryResultStore.read(scope));
      const input = (localId: string): ExecutionRunAdmittedPendingInputV1 => ({ role: 'user', content: { type: 'text', text: 'Generate the plan.' },
        localId, authorAccountId: 'account-1', inputAdmissionReceipt: null, pendingProviderAction: 'send' });
      // The model names a change by its short alias; the saved plan carries the change's own id.
      const change = comparison.comparison.inventory.files[0]!.occurrences[0]!;
      const planOf = (changeRef: string, rationale = 'Already analysed.') => ({
        leftOutChangeRefs: [], groups: [{ id: 'preserved', message: 'fix: retained output', rationale, changeRefs: [changeRef] }],
      });
      const priorPlan = planOf(change.id);
      const answer = JSON.stringify({ commitPlan: planOf(change.alias!) });
      const hasPriorOutput = phase !== 'initial' && phase !== 'native_unavailable' && phase !== 'native_input_too_large' && phase !== 'async_native_refused';
      const keepsRun = phase === 'followup_unavailable' || changesAgain;
      if (hasPriorOutput) {
        expect(harness.consume(input(initialInputId))).toBe(true);
        await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
        const request = sent.mock.calls[0]![0];
        if (request.delivery.kind !== 'newTurn') throw new Error('Expected native turn');
        let observePublicationFailure!: () => void;
        const publicationFailed = new Promise<void>(resolve => { observePublicationFailure = resolve; });
        if (phase === 'publication_failed') harness.enqueueAgentMessageCommitted.mockImplementation(async (_provider, body, options) => {
          if (body.type === 'message' && options.meta?.happier) {
            observePublicationFailure();
            throw createExecutionRunTranscriptCustodyError();
          }
          return { persisted: true, delivered: true };
        });
        emit!({ kind: 'input-accepted', sessionId: nativeSessionId, sequence: 2, emittedAtMs: 2, inputIds: request.inputIds, delivery: request.delivery });
        emit!({ kind: 'turn-start', sessionId: nativeSessionId, sequence: 3, emittedAtMs: 3, turnId: request.delivery.turnId, startedBy: 'host' });
        if (phase.startsWith('active_')) {
          if (phase === 'active_host_refused') current = false;
          if (phase === 'active_native_refused') sent.mockImplementation(async () => ({ status: 'rejected', retryable: true,
            diagnostic: { code: 'native_steer_refused', severity: 'error' } }));
          if (phase === 'active_unknown') sent.mockImplementation(async () => { throw new Error('Native steer response lost'); });
          expect(harness.consume({ ...input('active-steer'), pendingProviderAction: 'steer' })).toBe(true);
          if (phase === 'active_host_refused') {
            await vi.waitFor(() => expect(harness.settlements).toContainEqual(expect.objectContaining({
              kind: 'rejected_before_effect', localId: 'active-steer' })));
            expect(sent).toHaveBeenCalledOnce();
          } else {
            await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
            if (phase === 'active_native_refused') await vi.waitFor(() => expect(harness.settlements).toContainEqual(expect.objectContaining({
              kind: 'rejected_before_effect', localId: 'active-steer' })));
          }
          const controller = harness.controllers.get(started.runId) as ExecutionRunBackendController;
          expect(controller.turnInFlight).toBe(true);
          expect(harness.manager.getPublic(started.runId)).toMatchObject({ status: 'running' });
          emit!({ kind: 'message-delta', sessionId: nativeSessionId, sequence: 4, emittedAtMs: 4, turnId: request.delivery.turnId,
            channel: 'assistant', text: answer });
          emit!({ kind: 'turn-complete', sessionId: nativeSessionId, sequence: 5, emittedAtMs: 5, turnId: request.delivery.turnId });
          await vi.waitFor(async () => expect(await readSavedResult(), phase).toMatchObject({ success: true,
            result: { output: { outputs: { commitPlan: { state: 'complete', value: priorPlan } } } } }));
          if (phase === 'active_unknown') {
            expect(harness.settlements.filter(outcome => outcome.localId === 'active-steer')).toEqual([
              expect.objectContaining({ kind: 'effect_may_have_occurred', issue: expect.objectContaining({ code: 'native_send_outcome_unknown' }) }),
            ]);
            const steered = sent.mock.calls[1]![0];
            emit!({ kind: 'input-accepted', sessionId: nativeSessionId, sequence: 6, emittedAtMs: 6,
              inputIds: steered.inputIds, delivery: steered.delivery });
            await vi.waitFor(() => expect(harness.settlements).toContainEqual(expect.objectContaining({
              kind: 'accepted', localId: 'active-steer' })));
          }
          await harness.manager.dispose();
          return;
        }
        emit!({ kind: 'message-delta', sessionId: nativeSessionId, sequence: 4, emittedAtMs: 4, turnId: request.delivery.turnId,
          channel: 'assistant', text: answer });
        emit!({ kind: 'turn-complete', sessionId: nativeSessionId, sequence: 5, emittedAtMs: 5, turnId: request.delivery.turnId });
        if (phase === 'publication_failed') {
          await publicationFailed;
          const controller = harness.controllers.get(started.runId) as ExecutionRunBackendController;
          await expect(controller.pendingHostBarrier).rejects.toMatchObject({ code: 'execution_run_transcript_custody_unavailable' });
          harness.enqueueAgentMessageCommitted.mockImplementation(async () => ({ persisted: true, delivered: true }));
        }
        await vi.waitFor(async () => expect(await readSavedResult()).toMatchObject({ success: true,
          result: { output: { outputs: { commitPlan: { state: 'complete', value: priorPlan } } } } }));
        if (changesAgain) {
          await vi.waitFor(() => expect(harness.manager.getPublic(started.runId)?.turnInFlight).toBe(false));
        }
        if (!keepsRun) {
          const saved = await readSavedResult();
          if (!saved.success) throw new Error(saved.error);
          await inRequesterAccount(() => scmDiffSummaryResultStore.publishProgress({ ...scope, expectedRevision: saved.result.revision,
            output: { ...saved.result.output, outputs: { commitPlan: { state: 'partial', value: priorPlan } } } }));
        }
      }
      const nativeUnavailable = phase === 'native_unavailable' || phase === 'followup_unavailable';
      const sizeRefusal = phase === 'native_input_too_large';
      const nativeRefusal = nativeUnavailable || sizeRefusal || phase === 'async_native_refused';
      if (changesAgain) {
        generationReads.length = 0;
        poolGeneration = 2;
      } else {
        current = nativeRefusal;
      }
      if (nativeUnavailable) sent.mockImplementation(async () => ({ status: 'unavailable', retryable: true,
        diagnostic: { code: 'native_terminal_host_unavailable', severity: 'error', message: 'Terminal host unavailable' } }));
      if (sizeRefusal) sent.mockImplementation(async () => ({ status: 'rejected', retryable: false,
        diagnostic: { code: 'provider_input_too_large', severity: 'error', message: 'Input exceeds native character limit' } }));
      // The saved reason names no provider prose; its code tells the person what to change.
      const failureCode = sizeRefusal ? 'provider_input_too_large'
        : nativeRefusal ? 'native_terminal_host_unavailable' : 'execution_run_connected_service_generation_refresh_required';
      const refusedInputId = !hasPriorOutput ? initialInputId : 'followup-refused';
      if (phase === 'async_native_refused') {
        // Direct Run send has a completion waiter but no claimed Pending row.
        // Its dispatch ACK can precede a correlated native rejection.
        expect(await harness.manager.send(started.runId, { message: 'Generate the plan.', localInputId: refusedInputId }))
          .toMatchObject({ ok: true });
        await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
        const controller = harness.controllers.get(started.runId) as ExecutionRunBackendController;
        await vi.waitFor(() => expect(controller.turnInFlight).toBe(true));
        const request = sent.mock.calls[0]![0];
        emit!({ kind: 'input-rejected', sessionId: nativeSessionId, sequence: 2, emittedAtMs: 2,
          inputIds: request.inputIds, diagnostic: { code: failureCode, severity: 'error', message: 'Terminal host unavailable' }, retryable: true });
      } else {
        expect(harness.consume(input(refusedInputId))).toBe(true);
      }
      if (changesAgain) {
        await vi.waitFor(() => expect(nativeDeliveries).toEqual([
          ...(hasPriorOutput ? [{ generation: 1, inputIds: [initialInputId] }] : []),
          { generation: 3, inputIds: [refusedInputId] },
        ]));
        expect(generationReads).toEqual([
          { activationId: activationFor(1), current: false },
          { activationId: activationFor(2), current: false },
          { activationId: activationFor(3), current: true },
        ]);
        expect(harness.releaseUndeliveredInput.mock.calls).toEqual([[refusedInputId], [refusedInputId]]);
        expect(harness.reclaimedInputIds).toEqual([refusedInputId, refusedInputId]);
        expect(harness.settlements.filter(outcome => outcome.localId === refusedInputId)).toEqual([]);
        const reopened = sent.mock.calls.at(-1)![0];
        if (reopened.delivery.kind !== 'newTurn') throw new Error('Expected reopened native turn');
        emit!({ kind: 'input-accepted', sessionId: nativeSessionId, sequence: 2, emittedAtMs: 2,
          inputIds: reopened.inputIds, delivery: reopened.delivery });
        emit!({ kind: 'turn-start', sessionId: nativeSessionId, sequence: 3, emittedAtMs: 3,
          turnId: reopened.delivery.turnId, startedBy: 'host' });
        emit!({ kind: 'message-delta', sessionId: nativeSessionId, sequence: 4, emittedAtMs: 4,
          turnId: reopened.delivery.turnId, channel: 'assistant', text: answer });
        emit!({ kind: 'turn-complete', sessionId: nativeSessionId, sequence: 5, emittedAtMs: 5,
          turnId: reopened.delivery.turnId });
        await vi.waitFor(() => expect(harness.settlements.filter(outcome => outcome.localId === refusedInputId)).toEqual([
          expect.objectContaining({ kind: 'accepted', localId: refusedInputId }),
        ]));
      } else if (phase !== 'async_native_refused') await vi.waitFor(() => expect(harness.settlements).toContainEqual(expect.objectContaining({
        kind: 'rejected_before_effect', localId: refusedInputId, retryable: !sizeRefusal,
        // An answer that could not be saved is settled first, so the next message comes back before its credentials are asked about.
        diagnostic: phase === 'publication_failed' ? { code: 'execution_run_input_preparation_unavailable', severity: 'error' }
          : { code: failureCode, message: expect.any(String), severity: 'error' },
      })));
      if (!keepsRun) {
        await vi.waitFor(() => expect(harness.manager.get(started.runId)).toMatchObject({ status: 'failed',
          error: { code: phase === 'publication_failed' ? 'execution_run_transcript_custody_unavailable'
            : failureCode } }));
        await harness.manager.waitForTerminal(started.runId);
      }
      expect(generationSignals.length).toBeGreaterThan(0);
      expect(generationSignals[0]).toBe(runtimeSignal);
      // Each opening checks the account with its own lifetime signal.
      expect(new Set(generationSignals).size).toBe(changesAgain ? 3 : 1);
      const rpc = createExecutionRunRpcActionDeps({ manager: harness.manager, context: { sessionId: 'session-1', cwd: directory },
        isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
          reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
      const getRun = async () => ExecutionRunGetResponseSchema.parse(
        await rpc.executionRunGet!('session-1', { runId: started.runId, includeStructured: true }));
      const response = changesAgain ? await vi.waitFor(async () => {
        const result = await getRun();
        expect(result).toMatchObject({ run: { turnInFlight: false,
          inputTurns: { last: { state: 'completed', inputIds: [refusedInputId] } } } });
        return result;
      }) : await getRun();
      if (keepsRun) {
        expect(response).toMatchObject({ run: { status: 'running', turnInFlight: false, lifecycle: { state: 'current' },
          inputTurns: { last: { state: 'completed', inputIds: [changesAgain ? refusedInputId : initialInputId] } } } });
        expect(response.run.error).toBeUndefined();
        expect(response.run.inputTurns?.current).toBeUndefined();
      } else {
        expect(response).toMatchObject({ run: { status: 'failed', lifecycle: { state: 'recoverable' } } });
      }
      const preservedOutput = { state: keepsRun ? 'complete' : hasPriorOutput ? 'partial' : 'failed',
        ...(sizeRefusal ? { reason: 'Provider session failed', reasonCode: 'provider_input_too_large' } : {}),
        ...(hasPriorOutput || changesAgain ? { value: priorPlan } : {}) };
      expect(response).toMatchObject({ structuredMeta: { kind: 'scm_diff_summary.v1',
        payload: { outputs: { commitPlan: preservedOutput } } } });
      expect(await readSavedResult()).toMatchObject({ success: true,
        result: { output: { outputs: { commitPlan: preservedOutput } } } });
      const sentBeforeRetry = Number(hasPriorOutput) + Number(nativeRefusal || changesAgain);
      expect(sent).toHaveBeenCalledTimes(sentBeforeRetry);
      current = true;
      sent.mockImplementation(async () => ({ status: 'admitted' }));
      if (!keepsRun) expect(await harness.manager.ensure(started.runId, { resume: true })).toMatchObject({ ok: true });
      expect(harness.manager.getPublic(started.runId)).toMatchObject({ status: 'running', lifecycle: { state: 'current' } });
      // A plain message only discusses the saved result. Asking for the plan again names it first, as the refine Action does.
      expect(await inRequesterAccount(() => scmDiffSummaryResultStore.beginInput({ ...scope, inputId: 'explicit-retry', outputs: ['commitPlan'] })))
        .toMatchObject({ success: true });
      expect(harness.consume(input('explicit-retry'))).toBe(true);
      await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(sentBeforeRetry + 1));
      const retried = sent.mock.calls.at(-1)![0];
      if (retried.delivery.kind !== 'newTurn') throw new Error('Expected an explicit recovery turn');
      emit!({ kind: 'input-accepted', sessionId: nativeSessionId, sequence: 6, emittedAtMs: 6,
        inputIds: retried.inputIds, delivery: retried.delivery });
      emit!({ kind: 'turn-start', sessionId: nativeSessionId, sequence: 7, emittedAtMs: 7, turnId: retried.delivery.turnId, startedBy: 'host' });
      const retryRationale = 'Updated after the follow-up.';
      emit!({ kind: 'message-delta', sessionId: nativeSessionId, sequence: 8, emittedAtMs: 8, turnId: retried.delivery.turnId,
        channel: 'assistant', text: JSON.stringify({ commitPlan: planOf(change.alias!, retryRationale) }) });
      emit!({ kind: 'turn-complete', sessionId: nativeSessionId, sequence: 9, emittedAtMs: 9, turnId: retried.delivery.turnId });
      await vi.waitFor(async () => expect(await readSavedResult()).toMatchObject({ success: true,
        result: { output: { outputs: { commitPlan: { state: 'complete', value: planOf(change.id, retryRationale) } } } } }));
      if (keepsRun) {
        expect(harness.settlements).toContainEqual(expect.objectContaining({ kind: 'accepted', localId: 'explicit-retry' }));
        await vi.waitFor(async () => expect(await getRun()).toMatchObject({ run: { status: 'running',
          turnInFlight: false, lifecycle: { state: 'current' },
          inputTurns: { last: { state: 'completed', inputIds: ['explicit-retry'] } } } }));
      }
      await harness.manager.dispose();
    } finally { await manager?.dispose(); }
  });
});
