import { accountSettingsParse, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { vi } from 'vitest';

import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createEmptyBackendExecutionSurfaces, type EngineAdapterResolution, type ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistryTypes';
import { projectEngineRuntimeContributionFromAgent } from '@/agent/runtime/registry/engineRegistry/contributions';
import { createLease, createNativeAgentRuntimeSessionPlanFixture, createNativeSessionClientTestPort,
  createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { resolveBackendRuntimeCore } from '@/agent/runtime/registry/engineRegistry/runtimeCore';
import { resolveBackendRuntimeOwner } from '@/agent/runtime/registry/engineRegistry/runtimeOwnerResolution';
import { createCurrentSessionTranscriptPort } from '@/api/session/createCurrentSessionTranscriptPort';
import type { HostCurrentSessionUiServices } from '@/agent/runtime/state/currentSessionUiTypes';
import type { AgentState } from '@/api/types';
import { createPluginInteractionsService } from '@/plugins/runtime/invocation/services/interactions';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import type { SimulatedEngine } from './types';

export type PersonAnswer = 'approved' | 'approved_for_session' | 'denied';

/** What a person can do with one Agent conversation, whichever way the host runs it. */
export interface EngineConversation {
  /** Starts a turn; resolves once the host has handed the message over. */
  send(text: string): Promise<void>;
  /** Sends into the running turn with the host's own default for a busy conversation. */
  sendWhileBusy(text: string): Promise<void>;
  /** Answers the one request that is open now. */
  answer(answer: PersonAnswer): Promise<void>;
  /** How often a person was asked so far. */
  readonly asked: number;
  stop(): Promise<void>;
  /** Closes this conversation and opens it again with a further message. */
  reopen(text: string): Promise<EngineConversation>;
  /** Waits until the running turn has ended and says how, as a person would see it. */
  outcome(): Promise<Readonly<{ status: 'completed' | 'cancelled' | 'failed'; reason: string }>>;
  dispose(): Promise<void>;
}

function readAgent(engine: SimulatedEngine) {
  const agent = readAgentCatalogSnapshot().agentDefinitionsById.get(engine.agentId as never);
  if (!agent?.pluginId) throw new Error(`Agent '${engine.agentId}' is not in the catalog`);
  return { agent, pluginId: agent.pluginId, backend: projectEngineRuntimeContributionFromAgent(agent, agent.id) };
}

const services = (engine: SimulatedEngine) => async (input: Readonly<{ signal: AbortSignal; session?: Readonly<{ id: string; current: HostCurrentSessionUiServices }>;
  readActiveTurnAdmissionWitness?: () => never }>) => ({ ...createUnavailablePluginServices(), ...engine.services,
  // The person's side of a Session reaches the plugin through the same interaction service as in the App.
  ...(input.session ? { interactions: createPluginInteractionsService({ currentSession: input.session.current, signal: input.signal,
    isOccurrenceCurrent: () => true, readActiveTurnAdmissionWitness: input.readActiveTurnAdmissionWitness,
    requester: { pluginId: readAgent(engine).pluginId, contributionId: engine.agentId, occurrenceId: 'engine-test', invocationId: 'engine-test' } }) } : {}) });

const options = (engine: SimulatedEngine) => ({ v: 1 as const, updatedAt: 1, overrides: { [engine.effortOption]: { value: engine.effort, updatedAt: 1 } } });

function createAskStore() {
  let state: AgentState = {};
  const store = new AgentStateRequestStore({ logPrefix: '[engine test]', target: {
    scopeId: 'engine-test', readState: () => state, updateState: async update => { state = update(state); },
  } });
  return { store, read: () => state };
}

/** Picks the person's answer from the one open request, in the form the App sends for it. */
const readAnswer = (read: () => AgentState, answer: PersonAnswer) => vi.waitFor(() => {
  const open = Object.entries(read().requests ?? {});
  if (open.length !== 1) throw new Error(`Expected one open request, found ${open.length}`);
  const [requestId, { nativeChoices }] = open[0]!;
  if (!nativeChoices) return { requestId };
  const choice = nativeChoices.choices.find(({ decision, scope }) => answer === 'approved_for_session'
    ? scope !== 'once' && (decision === 'approved' || decision === answer) : scope === 'once' && decision === answer);
  if (!choice) throw new Error(`The person is not offered '${answer}', only: ${nativeChoices.choices.map(offered => offered.label).join(', ')}`);
  return { requestId, nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: choice.id } };
});

const countAsked = (state: AgentState) => Object.keys(state.requests ?? {}).length + Object.keys(state.completedRequests ?? {}).length;

/** The ordinary Session path: authored declaration, real plugin runtime, the host's Session owner. */
export async function openSession(engine: SimulatedEngine, text: string, resume?: string): Promise<EngineConversation> {
  const { agent, pluginId, backend } = readAgent(engine);
  const committed = async () => ({ persisted: true, delivered: true });
  const rpc = new ServerBoundPermissionRpcHandlerManager('engine-session');
  const session = createNativeSessionClientTestPort('engine-session', { rpcHandlerManager: rpc,
    enqueueAgentMessageCommitted: committed, enqueueUserTextMessageCommitted: committed,
  });
  const permissionHandler = createProviderEnforcedPermissionHandler({ session: session as never, logPrefix: '[engine test]' });
  const readState = () => session.getAgentStateSnapshot() as AgentState;
  const plan = await createNativeAgentRuntimeSessionPlanFixture({
    runtime: engine.runtime, agent, backend, lease: { ...createLease(agent.id), pluginId },
    createInvocationServices: services(engine), createSessionHostServiceOwners: () => ({ ...createSessionHostServiceOwners(), ...engine.sessionOwners }),
    sessionInput: buildPluginSessionBindingInput({
      credentials: { token: 'fixture-token', encryption: null }, directory: engine.cwd,
      backendTarget: { kind: 'backend', backendId: agent.id }, modelId: engine.model, permissionMode: 'default', sessionConfigOptionOverrides: options(engine),
      ...(resume ? { resume } : {}),
      environmentVariables: { ...engine.env, ...(engine.launchSecret ? { [engine.launchSecret.name]: engine.launchSecret.value } : {}) },
    }),
  });
  const { operations } = await plan.config.createSessionRuntime({
    directory: engine.cwd, metadata: {}, machineId: 'machine', session, transcriptSession: createCurrentSessionTranscriptPort(() => session as never), messageBuffer: {}, mcpServers: {},
    permissionHandler, getPermissionMode: () => 'default', setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
  } as never);
  let inputs = 0;
  let turn: ReturnType<EngineConversation['outcome']> = Promise.reject(new Error('No turn has started'));
  void turn.catch(() => undefined);
  const nextInput = () => ({ localId: `input-${++inputs}`, userMessageSeq: inputs,
    causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const } });
  const conversation: EngineConversation = {
    async send(text) {
      operations.beginTurnLifecycle?.();
      let cancelled = false;
      const unsubscribe = operations.subscribeRuntimeEvents(event => { cancelled ||= event.kind === 'turn-cancelled'; });
      try {
        await operations.sendTurnPrompt(text, nextInput());
      } catch (error) {
        turn = Promise.resolve({ status: 'failed', reason: error instanceof Error ? error.message : String(error) });
        throw error;
      }
      turn = operations.waitForTurnCompletion().then(
        () => ({ status: cancelled ? 'cancelled' as const : 'completed' as const, reason: '' }),
        (error: unknown) => ({ status: cancelled ? 'cancelled' as const : 'failed' as const, reason: error instanceof Error ? error.message : String(error) }),
      ).finally(unsubscribe);
    },
    sendWhileBusy: text => operations.steerInFlightTurn!(text, nextInput()),
    async answer(answer) {
      const { requestId: id, nativeChoice } = await readAnswer(readState, answer);
      const result = await rpc.handlers.get('permission')!(nativeChoice ? { id, nativeChoice }
        : { id, approved: answer !== 'denied', decision: answer });
      if ((result as { ok?: boolean })?.ok === false) throw new Error(`The answer was refused: ${JSON.stringify(result)}`);
    },
    get asked() { return countAsked(readState()); },
    stop: () => operations.cancelTurn('user'),
    async reopen(text) {
      const providerSessionId = operations.readSessionIdentity().sessionId;
      await operations.resetOrDisposeRuntime();
      if (!providerSessionId) throw new Error('The Session does not know its vendor conversation');
      return await openSession(engine, text, providerSessionId);
    },
    outcome: () => turn,
    dispose: async () => { await operations.resetOrDisposeRuntime(); },
  };
  await conversation.send(text);
  return conversation;
}

/** The background Run path: the Run owner a person's or Workflow's start reaches, with the same declaration and plugin runtime. */
export async function startRun(engine: SimulatedEngine, text: string): Promise<EngineConversation> {
  const { agent, pluginId, backend } = readAgent(engine);
  const runtimeOwner = resolveBackendRuntimeOwner({ backend, agent, runnerAgentSessionRuntimeSource: true, manifestOnlyPluginRuntime: false });
  const executionSurfaces = createEmptyBackendExecutionSurfaces();
  const engineAdapter = await resolveBackendRuntimeCore({
    backend, agent, executionSurfaces, runtimeOwner, runtimeRegistry: null, nativeAgentRuntime: engine.runtime,
    createNativeAgentInvocationServices: services(engine),
    nativeAgentRuntimeIdentity: { pluginId, pluginVersion: '0.0.0', agentId: agent.id,
      localAgentId: agent.identity?.localId ?? agent.id, occurrenceId: 'engine-test', isCurrent: () => true },
  });
  if (!engineAdapter) throw new Error(`The host cannot run Agent '${engine.agentId}'`);
  const resolution: EngineAdapterResolution = { backendId: backend.id, agentId: agent.id, provenance: 'first_party', runtimeOwner,
    backend, agent, engineAdapter, executionSurfaces, diagnostics: [] };
  const profileCatalog = buildExecutionRunProfileCatalog();
  // Plugin discovery on disk is the one step a simulated engine skips.
  const engineRegistry = { contributions: readAgentCatalogSnapshot(), resolveExecutionRunProfileCatalog: async () => profileCatalog,
    resolveForBackendId: async () => resolution, resolveForAgentTarget: async () => resolution,
    resolveExecutionSurfaces: async () => executionSurfaces } as unknown as ResolvedCliEngineRegistry;
  const asks = createAskStore();
  const launchSecret = engine.launchSecret;
  const secretId = 'vendor-key';
  const displayName = 'Vendor key';
  const revision = 1;
  const host = new ExecutionRunHostBridge({ parentProvider: agent.id as never, cwd: engine.cwd, sendAcp: async () => {},
    resolveExecutionRunProfileCatalog: async () => ({ profileCatalog, engineRegistry }),
    ...(launchSecret ? { resolveAccountSettingsSnapshot: async () => ({
      source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready',
      mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1, servers: [], bindings: [] } },
      savedSecretResources: [{
        resourceId: secretId, ownerAccountId: 'fixture-account', displayName, kind: 'apiKey',
        encryptionMode: 'plain', revision, materialStatus: 'ready',
        storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId: secretId, mode: 'plain', content: { v: 1, name: displayName, kind: 'apiKey', value: launchSecret.value },
        }),
      }],
    }) } : {}),
  });
  let inputs = 0;
  const nextInput = () => `input-${++inputs}`;
  const { runId } = await host.start({ localInputId: nextInput(), sessionId: null, intent: 'agent', modelSelection: null, modelId: engine.model,
    backendTarget: { kind: 'builtInAgent', agentId: agent.id as never }, instructions: text, permissionMode: 'default', sessionConfigOptionOverrides: options(engine),
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    ...(launchSecret ? { secretReferenceOverlay: { v: 1, bindings: {
      [launchSecret.name]: { ref: `happier:shared-secret:v1:${secretId}`, revision },
    } } } : {}),
    getPermissionRequestStore: () => asks.store });
  const send = async (message: string, options: Partial<Parameters<typeof host.send>[1]> = { localInputId: nextInput() }) => {
    const result = await host.send(runId, { message, ...options });
    if (!result.ok) throw new Error(`${result.errorCode}: ${result.error}`);
  };
  const readTurn = () => {
    const run = host.getPublic(runId);
    return { run, turn: run?.inputTurns?.current ?? run?.inputTurns?.last };
  };
  // A resumed Run counts its turns from one again.
  const turnKey = (run: NonNullable<ReturnType<typeof readTurn>['run']>, turn: { turnId: string }) => `${run.inputTurns!.occurrenceId}:${turn.turnId}`;
  const reported = new Set<string>();
  const conversation: EngineConversation = {
    // A Run that ended, for example at a usage limit, is taken up again by its next message.
    send: text => send(text, { localInputId: nextInput(), ...(host.getPublic(runId)?.status === 'running' ? {} : { resume: true }) }),
    // What a message without an explicit choice asks for.
    sendWhileBusy: text => send(text, { delivery: 'steer_if_supported' }),
    async answer(answer) {
      const { requestId, nativeChoice } = await readAnswer(asks.read, answer);
      if (answer === 'approved_for_session' && !nativeChoice) {
        throw new Error('The background Run does not offer a session approval choice');
      }
      const result = await host.completePermissionRequest(runId, nativeChoice
        ? { requestId, nativeChoice }
        : { requestId, approved: answer === 'approved' });
      if (!result.ok) throw new Error(`The answer was refused: ${result.errorCode}`);
    },
    get asked() { return countAsked(asks.read()); },
    async stop() {
      const { run, turn } = readTurn();
      if (!run?.inputTurns || !turn) throw new Error('No turn is running');
      const result = await host.cancelCurrentTurn(runId, { occurrenceId: run.inputTurns.occurrenceId, turnId: turn.turnId });
      if (!result.ok) throw new Error(`Stop was refused: ${JSON.stringify(result)}`);
    },
    async reopen(text) {
      await host.stop(runId);
      await send(text, { resume: true, localInputId: nextInput() });
      return conversation;
    },
    outcome: () => vi.waitFor(() => {
      const { run, turn } = readTurn();
      if (!run) throw new Error('The Run is gone');
      if (run.lifecycle?.state === 'recovering') throw new Error('The Run is still being closed');
      if (run.status === 'running' && (!turn || turn.state === 'active' || reported.has(turnKey(run, turn)))) throw new Error('The turn is still running');
      if (turn) reported.add(turnKey(run, turn));
      const state = turn && turn.state !== 'active' ? turn.state : run.status === 'cancelled' ? 'cancelled' : 'failed';
      return { status: state, reason: turn?.error?.message ?? run.error?.message ?? '' };
    }, { timeout: 5_000 }),
    dispose: () => host.dispose(),
  };
  return conversation;
}

/** The same engine, whose conversations throw when the host closes them. */
export function withFailingClose(engine: SimulatedEngine): SimulatedEngine {
  // The runtime objects are frozen, so the stand-in answers for them instead of wrapping them.
  const failing = <T extends object>(target: T): T => new Proxy({} as T, { has: (_, key) => key in target, get(_, key) {
    const value: unknown = Reflect.get(target, key, target);
    if (typeof value !== 'function') return value;
    return key !== 'dispose' ? value.bind(target) : async (...input: unknown[]) => {
      await value.apply(target, input);
      throw new Error('The engine could not clean up');
    };
  } });
  const sessions = engine.runtime.sessions!;
  const runs = sessions.executionRunContextV1;
  return { ...engine, runtime: { ...engine.runtime, sessions: { ...sessions,
    open: async (...input) => failing(await sessions.open(...input)),
    ...(runs ? { executionRunContextV1: { ...runs, openConversation: async (...input) => failing(await runs.openConversation(...input)) } } : {}),
  } } };
}

/** Whether the Agent's own declaration says that a message can join its running turn. */
export const canSteer = (engine: SimulatedEngine) =>
  readAgentSessionCapabilities(readAgent(engine).agent.richDefinition!.definition as never)!.delivery.includes('steer');
