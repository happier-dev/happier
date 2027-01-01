/// <reference types="vite/client" />
import axios from 'axios';
import { buildSessionStopHoldV1, writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { sanitizeSessionRuntimeIssueV1, SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { registerSessionProviderInputAdmissionRpc } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { createSessionProviderInputConsumerSessionAdapter } from '@/agent/runtime/waitForNextPermissionModeMessage';
import { createConnectedServiceContinuationMessageDispatcher } from '@/daemon/connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher';
import { buildRuntimeGroupSwitchContinuation } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import * as switchRecovery from '@/daemon/connectedServices/continuation/switchRecovery';
import { createConnectedServiceProviderActivityProofRecorder } from '@/daemon/connectedServices/recovery/providerActivityProofRecorder';
import { verifyProviderActivityOutcome } from '@/daemon/connectedServices/recovery/verifyProviderActivityOutcome';
import { checkRuntimeAuthUsageLimitRecovery } from '@/daemon/connectedServices/runtimeAuth/checkRuntimeAuthUsageLimitRecovery';
import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { captureSessionLaunchControlMetadata } from '@/agent/runtime/createSessionMetadata';
import { readHostedSessionScope, runAddedHostedSession, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readUsageLimitIssueFailureAtMs } from '@/session/usageLimitRecoveryControls/readUsageLimitIssueFailureAtMs';
import { projectUsageLimitWait } from '@/session/usageLimitRecoveryControls/projectUsageLimitWait';
import type { MaterializeNextPendingResult } from '@/api/session/sessionClientPort';
import { readSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { continueSingleAccountUsageLimitReset } from '@/daemon/connectedServices/continuation/continueSessionAfterUsageLimitReset';
import type { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import { answerLatestTurnInputsRead, createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { encryptSessionPayload, openSessionStoredContent, sealSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { buildUsageLimitIssueFingerprint, isSessionUsageLimitRecoveryForIssue, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { EventEmitter } from 'node:events';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createStopSession } from '@/daemon/sessions/stopSession';
import { settleConnectedServiceCredentialDeletion } from '@/daemon/connectedServices/refresh/settleConnectedServiceCredentialDeletion';
import { legacyPidSessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import type { HostedSessionEnd } from '@/daemon/sessionHost/daemonSessionHost';
import { createRuntimeAuthRecoverySchedulerForDaemon } from '@/daemon/connectedServices/runtimeAuth/createRuntimeAuthRecoverySchedulerForDaemon';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CURSOR_PLUGIN } from '@happier-dev/plugins-cursor';
import type {
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  AgentSessionRuntimeEventV1Schema,
  type AgentSessionRuntimeEventV1,
} from '@happier-dev/protocol';

import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import {
  createProviderCatalogFingerprintV1,
  createProviderObservationAuthorizationFingerprintV1,
  createProviderProbeRequestFingerprintV1,
} from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { applySessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { cleanupBackendRunResources } from '@/agent/runtime/cleanupBackendRunResources';
import type { Metadata } from '@/api/types';
import type { ApiClient } from '@/api/api';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { loadCommittedTranscriptLocalIdBaseline } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { createHostTerminalTranscriptFollowService } from '@/agent/runtime/session/terminal/transcriptFollow';
import { createExternalSessionTerminalFollowProjector } from '@/session/external/terminalFollowProjection';
import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createDeferredStartupBootstrap } from '@/agent/runtime/startup/createDeferredStartupBootstrap';
import {
  computeRunnerTerminationOutcome,
  type RunnerTerminationEvent,
  type RunnerTerminationOutcome,
} from '@/agent/runtime/lifecycle/runnerTerminationOutcome';
import { registerRunnerTerminationHandlers, requestHostedSessionTermination } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import type { RuntimeTurnMessageHandler } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { createNativeAgentSessionInteractionOperations, createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createTerminalRuntimeHostOrchestration } from '@/agent/runtime/session/terminal/orchestration';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '../process/agentRuntimeDaemonServiceTurnWitness';
import { startHappyServer } from '@/mcp/startHappyServer';
import { registerHappierSessionAgentToolRpc } from '@/mcp/sessionAgentToolRpc';
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { FeaturesResponseSchema, accountSettingsParse } from '@happier-dev/protocol';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createAccountEncryptionCurrentnessRequestFixture, createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createDeferred } from '@/testkit/async/deferred';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createHostScmCommandRunner } from '@/scm/runtime';
import { runRepositoryCheckpointPhaseHere } from '@/scm/checkpoints/repositoryCheckpointPhase';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';

import { createLifecycleParams, createMetadata, machineMetadata } from './lifecycle.testkit';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { buildRunScopedExecutionPermissionRequestId, createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { writeSessionCapabilitySelectionToMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createPublicAcpSession } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createPublicAcpDiagnostic } from '@/agent/acp/runtime/publicSession/diagnostic';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { applyRegisteredSessionStateFieldMutationToMetadata } from '@/api/session/client/transport/mutations/applyRegisteredSessionStateFieldMutation';
import type { RegisteredSessionStateFieldMutationV1 } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

// A real prompt plan reads the Home's Project associations even for an
// unassociated checkout. Keep that HTTP boundary in-process, not the resolver.
let restoreProjectHttp: (() => void) | undefined;
beforeEach(() => { restoreProjectHttp = installEmptyProjectAccountRowsHttpBoundary(); });
afterEach(() => { restoreProjectHttp?.(); restoreProjectHttp = undefined; });

const { loggerDebugMock, recoveryNotify, capabilityRestart, recoveryBoundary } = vi.hoisted(() => ({
  loggerDebugMock: vi.fn(),
  recoveryNotify: vi.fn(),
  capabilityRestart: vi.fn(),
  recoveryBoundary: { outboxRoot: '' },
}));
vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: Object.create(actual.configuration, { activeServerDir: { configurable: true, get: () => recoveryBoundary.outboxRoot || actual.configuration.activeServerDir } }) };
});
vi.mock('@/daemon/controlClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlClient')>();
  return { ...actual, notifyDaemonConnectedServiceRuntimeAuthFailure: recoveryNotify, requestDaemonSessionRunnerRestart: capabilityRestart };
});

vi.mock('@/ui/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ui/logger')>();
  return {
    ...actual,
    logger: new Proxy(actual.logger, {
      get(target, property, receiver) {
        if (property === 'debug') return loggerDebugMock;
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
});

import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from './lifecycle';
import type { DaemonAgentRuntimeTurnContributionsBridge } from '../process/agentRuntimeDaemonTurnContributionsBridge';
import { sessionMcpAuthorizationHeaders, sessionMcpTestTransport } from '@/mcp/runtime/sessionMcpClient.testkit';

const RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY =
  'HAPPIER_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE';

type CheckpointFactory = typeof import('@/agent/runtime/checkpoints/repositoryCheckpointPromptLifecycle')['createRepositoryCheckpointPromptLifecycle'];
const checkpointLifecycle = Object.freeze({ observeTurnEnd: () => undefined });

const checkpointFactory = vi.hoisted(() => vi.fn<(...input: Parameters<CheckpointFactory>) => typeof checkpointLifecycle | ReturnType<CheckpointFactory>>(() => checkpointLifecycle));

let nextRuntimeEventSequence = 0;

function canonicalRuntimeEvent(input: Readonly<Record<string, unknown>>): AgentSessionRuntimeEventV1 {
  return AgentSessionRuntimeEventV1Schema.parse({
    sequence: ++nextRuntimeEventSequence,
    ...input,
    ...(input.kind === 'turn-start' && input.startedBy === undefined
      ? { startedBy: 'host' }
      : {}),
  });
}

type RunPermissionModePromptLoopFn = NonNullable<
  NonNullable<SessionLoopLifecycleParams['deps']>['runPermissionModePromptLoopFn']
>;
type NotifyDaemonConnectedServiceTurnLifecycleFn = NonNullable<
  NonNullable<SessionLoopLifecycleParams['deps']>['notifyDaemonConnectedServiceTurnLifecycleFn']
>;

vi.mock('@/agent/runtime/checkpoints/repositoryCheckpointPromptLifecycle', () => ({
  createRepositoryCheckpointPromptLifecycle: checkpointFactory,
}));

function createRevokedTranscriptFailure(privateTranscript: string): object {
  const hostile = Proxy.revocable({ privateTranscript }, {});
  hostile.revoke();
  return hostile.proxy;
}

function loggerReceivedIdentity(value: unknown): boolean {
  return loggerDebugMock.mock.calls.some((call) => call.some((argument) => argument === value));
}

/**
 * The Agent is already open here, with no factory to reopen it, so its instructions come with the first prompt.
 * As in the real opening, it knows the permission it was opened in; a first message in another one reopens it.
 */
const openAgentRuntime: typeof createNativeAgentSessionOperations = (
  session, sessionId, disposeScope, providerSessionId, usage, openedConfiguration = openedInPermission('default'), ...rest
) => ({
  ...createNativeAgentSessionOperations(session, sessionId, disposeScope, providerSessionId, usage, openedConfiguration, ...rest),
  readSessionStartupInstructionsSupport: () => false,
});

function openedInPermission(value: 'default' | 'yolo'): NonNullable<Parameters<typeof createNativeAgentSessionOperations>[5]> {
  const unset = { value: null, updatedAtMs: 0 };
  return { mode: unset, model: unset, permissionIntent: { value, updatedAtMs: 0 }, options: {} };
}

describe('runSessionLoopLifecycle presence renewal', () => {
  it.each([false, true])('uses the opened runtime cancel capability (%s) for the abort RPC', async (supported) => {
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>(resolve => { releasePromptLoop = resolve; });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: async () => { await promptLoopReleased; } });
    const rpc = new RpcHandlerManager({ scopePrefix: base.session.sessionId, encryptionMode: 'plain' });
    Object.assign(base.session, { rpcHandlerManager: rpc });
    const runtime = {
      ...base.hookRuntime,
      ...base.runtime,
      explicitTurnCancellationSupported: supported,
    };
    const running = runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime });
    try {
      await vi.waitFor(() => expect(rpc.hasHandler('abort')).toBe(true));
      const acknowledgement = await rpc.invokeLocal('abort', {});
      if (supported) {
        expect(runtime.cancelTurn).toHaveBeenCalledOnce();
      } else {
        expect(acknowledgement).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(runtime.cancelTurn).not.toHaveBeenCalled();
        expect(base.permissionHandler.reset).not.toHaveBeenCalled();
      }
    } finally {
      releasePromptLoop();
      await running;
    }
  });

  it('publishes exact-turn retries through shared metadata and clears them on foreground progress, completion and Stop', async () => {
    const registry = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(), pluginIds: [],
      }),
    });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    queue.pushIsolate({
      text: 'Answer the question', localId: 'retry-composed-first', userMessageSeq: 1, continuesTurnId: 'question-before-host-restart',
    }, { permissionMode: 'default' });
    const fixture = createMutableApiSessionClientFixture({ sessionId: 'session-1', metadata: createMetadata() });
    const registeredMutations: RegisteredSessionStateFieldMutationV1[] = [];
    const session = Object.assign(fixture, {
      async enqueueRegisteredSessionStateFieldMutation(mutation: RegisteredSessionStateFieldMutationV1) {
        registeredMutations.push(mutation);
        fixture.updateMetadata(current => applyRegisteredSessionStateFieldMutationToMetadata(current!, mutation));
      },
      enqueueSessionTurnMutation: vi.fn<NonNullable<SessionLoopLifecycleParams['session']['enqueueSessionTurnMutation']>>(async () => {}),
      async enqueueSessionEventCommitted() { return { persisted: true as const, delivered: false as const }; },
    });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let turnId = '';
    const emit = (event: Readonly<Record<string, unknown>>) => {
      if (!listener) throw new Error('Native runtime has no event subscriber');
      listener(canonicalRuntimeEvent({ sessionId: session.sessionId, emittedAtMs: Date.now(), ...event }));
    };
    const provider: AgentSessionRuntime = {
      async send(request) {
        turnId = request.delivery.turnId;
        emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
        emit({ kind: 'turn-start', turnId, startedBy: 'host' });
        return { status: 'admitted' };
      },
      watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(provider, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: { signal: new AbortController().signal } as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: async ({ turnId: cancelledTurnId }) => {
        emit({ kind: 'turn-cancelled', turnId: cancelledTurnId, cause: 'user' });
        return { status: 'requested', turnId: cancelledTurnId };
      } },
      configuration: { declared: false }, compaction: { capability: null },
    });
    let stop: (() => Promise<void>) | undefined;
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    const running = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
      config: { ...base.config, startRuntimeBeforeFirstPrompt: true, onRuntimeStopReady: value => { stop = value; },
        lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        registerRunnerTerminationHandlersFn: options => {
          termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined });
          return termination;
        } },
    });
    const readSharedProgress = () => projectSessionSharedMetadataV1({ metadata: fixture.getMetadataSnapshot() }).sessionTurnProgressV1;
    const progressMutations = () => registeredMutations.filter(mutation => mutation.fieldId === 'runtime.turnProgress');
    try {
      await vi.waitFor(() => { expect(listener).toBeTypeOf('function'); expect(stop).toBeTypeOf('function'); });
      await vi.waitFor(() => expect(turnId, JSON.stringify(base.messageBuffer.getMessages())).not.toBe(''));
      await vi.waitFor(() => expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
        action: 'begin', turnId, transcriptAnchors: expect.objectContaining({ continuesTurnId: 'question-before-host-restart' }),
      })));
      emit({ kind: 'turn-progress', turnId });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(readSharedProgress()).toBeUndefined();

      const retry = { attempt: 2, reason: 'connection_failed' as const };
      const expected = { turnId, phase: 'retrying', ...retry };
      emit({ kind: 'turn-progress', turnId, retry });
      await vi.waitFor(() => expect(readSharedProgress()).toEqual(expected));
      const shared = projectSessionSharedMetadataV1({ metadata: fixture.getMetadataSnapshot() });
      expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: { v: 1 } }).sessionTurnProgressV1).toEqual(expected);
      expect(fixture.getAgentStateSnapshot()).not.toHaveProperty('sessionTurnProgressV1');
      const publicationsBeforeUnrelatedActivity = progressMutations().length;
      emit({ kind: 'turn-progress', turnId, retry });
      emit({ kind: 'turn-start', turnId, startedBy: 'host' });
      emit({ kind: 'turn-agent-id-observed', turnId, agentTurnId: 'native-retrying-turn' });
      emit({ kind: 'turn-progress', turnId: 'another-turn' });
      emit({ kind: 'message-delta', turnId, channel: 'assistant', text: '' });
      emit({ kind: 'message-delta', turnId, sidechainId: 'child-agent', channel: 'assistant', text: 'Child output' });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(readSharedProgress()).toEqual(expected);
      expect(progressMutations()).toHaveLength(publicationsBeforeUnrelatedActivity);

      emit({ kind: 'message-delta', turnId, channel: 'assistant', text: 'The connection recovered.' });
      await vi.waitFor(() => expect(readSharedProgress()).toBeUndefined());
      emit({ kind: 'turn-progress', turnId, retry: { attempt: 3, reason: 'server_error' } });
      await vi.waitFor(() => expect(readSharedProgress()).toMatchObject({ turnId, attempt: 3 }));
      emit({ kind: 'turn-complete', turnId });
      await vi.waitFor(() => expect(readSharedProgress()).toBeUndefined());

      const completedTurnId = turnId;
      queue.push({ text: 'Continue the second turn', localId: 'retry-composed-second', userMessageSeq: 2 }, { permissionMode: 'default' });
      await vi.waitFor(() => expect(turnId).not.toBe(completedTurnId));
      await vi.waitFor(() => {
        const begin = session.enqueueSessionTurnMutation.mock.calls.map(([mutation]) => mutation)
          .find(mutation => mutation.action === 'begin' && mutation.turnId === turnId);
        expect(begin).toBeDefined();
        expect(begin).not.toHaveProperty('transcriptAnchors.continuesTurnId');
      });
      emit({ kind: 'turn-progress', turnId, retry: { attempt: 1, reason: 'rate_limited' } });
      await vi.waitFor(() => expect(readSharedProgress()).toMatchObject({ turnId, attempt: 1 }));
      fixture.updateMetadata(current => writeSessionExplicitStopV1ToMetadata(current!, {
        v: 1, cause: 'explicit_stop', requestId: 'retry-composed-stop', requestedAtMs: Date.now(),
      }));
      if (!stop) throw new Error('Runtime Stop control is unavailable');
      await stop();
      await running;
      expect(readSharedProgress()).toBeUndefined();
      expect(progressMutations().at(-1)?.op.kind).toBe('clear');
    } finally {
      termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      await running.catch(() => undefined);
      await registry.release();
    }
  });

  it.each(['loading', 'rendering'] as const)('keeps remote input live after terminal display %s fails and permits a later mount', async (phase) => {
    const registry = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(), pluginIds: [],
      }),
    });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    queue.push({ text: 'Continue remotely', localId: 'terminal-failure-input', userMessageSeq: 1 }, { permissionMode: 'default' });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let delivered!: () => void;
    const inputDelivered = new Promise<void>(resolve => { delivered = resolve; });
    const inputIds: string[] = [];
    // The external Agent runtime is the delivery boundary; its host adapter and prompt loop remain real.
    const provider: AgentSessionRuntime = {
      async send(request) {
        inputIds.push(...request.inputIds);
        for (const event of [
          { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
          { kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' },
          { kind: 'turn-complete', turnId: request.delivery.turnId },
        ]) listener?.(canonicalRuntimeEvent({ ...event, sessionId: 'session-1', emittedAtMs: 1 }));
        delivered();
        return { status: 'admitted' };
      },
      watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
      context: { signal: new AbortController().signal } as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    const displayFailure = new Error(`terminal ${phase} failed`);
    let loadAttempts = 0;
    let renderAttempts = 0;
    const unmount = vi.fn();
    const renderFn: NonNullable<SessionLoopLifecycleParams['deps']['renderFn']> = vi.fn(() => {
      renderAttempts += 1;
      if (phase === 'rendering' && renderAttempts === 1) throw displayFailure;
      return { rerender: vi.fn(), unmount, waitUntilExit: async () => undefined, waitUntilRenderFlush: async () => undefined, cleanup: vi.fn(), clear: vi.fn() };
    });
    const warn = vi.spyOn(logger, 'warnLocalFile');
    const terminal = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    let controller: Parameters<NonNullable<typeof base.config.onTerminalDisplayControllerReady>>[0] | undefined;
    let endRemoteMode!: () => void;
    const remoteModeEnded = new Promise<void>(resolve => { endRemoteMode = resolve; });
    const params: SessionLoopLifecycleParams = {
      ...base, runtime, hookRuntime: runtime,
      // Only an Agent with its own terminal mode loads its own display; any other shows the shared one.
      ...(phase === 'loading' ? { terminalRemoteModeLoop: {
        startingMode: 'remote' as const, remoteExitCode: 0, topology: 'shared' as const, remoteWritable: true,
        runTerminal: async () => ({ type: 'exit' as const, code: 0 }),
        runRemote: async () => { await remoteModeEnded; return 'exit' as const; }, onModeChange: () => undefined,
      } } : {}),
      config: { ...base.config, processLifecycleOwnership: 'caller', shouldRenderTerminalDisplay: () => true,
        loadTerminalDisplay: async () => {
          loadAttempts += 1;
          if (phase === 'loading' && loadAttempts === 1) throw displayFailure;
          return () => null;
        },
        onTerminalDisplayControllerReady: value => { controller = value; },
        lifecycleHooks: { createCheckpointLifecycle: () => ({}) },
      },
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      deps: { ...base.deps, renderFn, registerKillSessionHandlerFn: undefined,
        cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
          ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined,
        }),
      },
    };
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    let outcome: Promise<unknown> | undefined;
    try {
      outcome = runSessionLoopLifecycle(params).then(() => null, error => error);
      const arrival = await Promise.race([
        inputDelivered.then(() => ({ kind: 'delivered' })),
        outcome.then(error => ({ kind: 'ended', error })),
      ]);
      expect(arrival).toEqual({ kind: 'delivered' });
      expect(inputIds).toEqual(['terminal-failure-input']);
      expect(base.session.endSessionAndClose).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[Test] Failed to show the terminal display', displayFailure));
      // The person at this terminal reads why nothing appears, once and on one line.
      const notice = terminal.mock.calls.map(([text]) => String(text)).filter(text => text.includes("display isn't available"));
      expect(notice).toEqual([expect.stringMatching(/^[^\n]*session continues[^\n]*\n$/)]);
      if (!controller) throw new Error('Terminal display controller unavailable');
      expect(controller.isMounted()).toBe(false);
      await controller.mount();
      expect(controller.isMounted()).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      endRemoteMode();
      listener?.(canonicalRuntimeEvent({ kind: 'runtime-ended', sessionId: 'session-1', cause: 'providerEnded', retryable: false, emittedAtMs: 2 }));
      await outcome;
      warn.mockRestore();
      terminal.mockRestore();
      if (stdoutDescriptor) Object.defineProperty(process.stdout, 'isTTY', stdoutDescriptor);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
      if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
      await registry.release();
    }
  });

  it.each(['unmount', 'terminate'] as const)('does not mount a cold terminal display after %s', async (retirement) => {
    const base = createLifecycleParams();
    const params = { ...base, deps: { ...base.deps } } satisfies SessionLoopLifecycleParams;
    const modeRuns: string[] = [];
    params.terminalRemoteModeLoop = {
      startingMode: 'remote', remoteExitCode: 0, topology: 'shared', remoteWritable: true,
      runTerminal: async () => { modeRuns.push('terminal'); return { type: 'exit', code: 0 }; },
      runRemote: async () => { modeRuns.push('remote'); return 'exit'; }, onModeChange: () => undefined,
    };
    let releaseDisplay!: () => void;
    const displayReady = new Promise<void>(resolve => { releaseDisplay = resolve; });
    let loading = false;
    Object.assign(params.config, {
      loadTerminalDisplay: async () => {
        loading = true;
        await displayReady;
        return () => null;
      },
    });
    params.config.shouldRenderTerminalDisplay = () => true;
    params.config.processLifecycleOwnership = 'caller';
    let controller: Parameters<NonNullable<typeof params.config.onTerminalDisplayControllerReady>>[0] | undefined;
    let stop: (() => Promise<void>) | undefined;
    params.config.onTerminalDisplayControllerReady = value => { controller = value; };
    params.config.onRuntimeStopReady = value => { stop = value; };
    // Keep the real termination and cleanup owners. Only the Ink/OS renderer
    // boundary is replaced; the deferred callback models module loading.
    params.deps.registerRunnerTerminationHandlersFn = registerRunnerTerminationHandlers;
    params.deps.cleanupBackendRunResourcesFn = cleanupBackendRunResources;
    const unmount = vi.fn();
    const renderFn: NonNullable<SessionLoopLifecycleParams['deps']['renderFn']> = vi.fn(() => ({
      rerender: vi.fn(), unmount, waitUntilExit: async () => undefined, waitUntilRenderFlush: async () => undefined,
      cleanup: vi.fn(), clear: vi.fn(),
    }));
    params.deps.renderFn = renderFn;
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    let run: ReturnType<typeof runSessionLoopLifecycle> | undefined;
    try {
      run = runSessionLoopLifecycle(params);
      expect(renderFn).not.toHaveBeenCalled();
      await vi.waitFor(() => { expect(loading).toBe(true); });
      expect(params.deps.runPermissionModePromptLoopFn).not.toHaveBeenCalled();
      if (retirement === 'unmount') {
        if (!controller) throw new Error('Terminal display controller unavailable');
        await controller.unmount();
      } else {
        if (!stop) throw new Error('Runtime stop control unavailable');
        await stop();
      }
      releaseDisplay();
      await run;
      expect(renderFn).not.toHaveBeenCalled();
      expect(unmount).not.toHaveBeenCalled();
      if (retirement === 'terminate') {
        expect(params.session.endSessionAndClose).toHaveBeenCalledOnce();
        expect(modeRuns).toEqual([]);
      }
    } finally {
      releaseDisplay();
      await run;
      if (stdoutDescriptor) Object.defineProperty(process.stdout, 'isTTY', stdoutDescriptor);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
      if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });

  it('defers rule replacement while a collected prompt is preparing, then applies after its turn', async () => {
    capabilityRestart.mockReset();
    capabilityRestart.mockResolvedValue({ ok: true, status: 'restarted', sessionId: 'session-1' });
    const base = createLifecycleParams();
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    queue.push({ text: 'Reply only READY', localId: 'prepared-input' }, { permissionMode: 'default' });
    let releasePreparation!: () => void;
    const preparation = new Promise<void>(resolve => { releasePreparation = resolve; });
    let preparing = false;
    let sent = false;
    let sentTurnId = '';
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const provider: AgentSessionRuntime = {
      async send(request) {
        sent = true;
        sentTurnId = request.delivery.turnId;
        listener?.(canonicalRuntimeEvent({ kind: 'input-accepted', sessionId: 'session-1', inputIds: request.inputIds, delivery: request.delivery, emittedAtMs: 1 }));
        listener?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', turnId: sentTurnId, emittedAtMs: 1 }));
        return { status: 'admitted' };
      },
      watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
      context: {} as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    const fixture = createMutableApiSessionClientFixture({ sessionId: 'session-1', metadata: createMetadata() });
    const session = Object.assign(fixture, {
      updateMetadataAsCurrentPublisher: async (update: (current: Metadata) => Metadata) => {
        fixture.updateMetadata(current => update(current!));
      },
      enqueueSessionEventCommitted: async () => ({ persisted: true as const, delivered: false as const }),
    });
    let enabled = true;
    const context = { machineId: 'machine', machinePlatform: 'posix' as const, directory: '/workspace', projectKey: null, agentId: 'codex' };
    const rules = () => [{ id: 'rule', skillId: 'library', target: { t: 'allMachines' as const }, enabled, createdAt: 1, updatedAt: 1 }];
    let wake = () => {};
    const run = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
      config: { ...base.config, startRuntimeBeforeFirstPrompt: true, lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
      capabilitySelection: { agent: { vendorResume: 'supported', skillsLiveReload: 'unsupported' },
        initialSkillRules: { context, rules: rules() }, readSkillRules: () => ({ context, rules: rules() }),
        subscribeAccountSettings: listener => { wake = listener; return () => {}; } },
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources, registerKillSessionHandlerFn: undefined,
        runPermissionModePromptLoopFn: opts => runPermissionModePromptLoop({ ...opts,
          resolveFreshSessionSystemPrompt: async () => { preparing = true; await preparation; return ''; } }),
        registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
          ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined,
        }) },
    });
    try {
      await vi.waitFor(() => expect(preparing).toBe(true));
      enabled = false;
      wake();
      await vi.waitFor(() => expect(fixture.getMetadataSnapshot()?.capabilitySelectionApplyV1?.skills).toMatchObject({ source: 'rules' }));
      expect(sent).toBe(false);
      expect(capabilityRestart).not.toHaveBeenCalled();
      releasePreparation();
      await vi.waitFor(() => expect(sent).toBe(true));
      expect(capabilityRestart).not.toHaveBeenCalled();
      listener?.(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', turnId: sentTurnId, emittedAtMs: 2 }));
      await vi.waitFor(() => expect(capabilityRestart).toHaveBeenCalledOnce());
    } finally {
      releasePreparation();
      listener?.(canonicalRuntimeEvent({ kind: 'runtime-ended', sessionId: 'session-1', cause: 'providerEnded', retryable: false, emittedAtMs: 3 }));
      // Teardown may dispose the boundary while a failed assertion holds preparation.
      await run.catch(error => { if (!(error instanceof Error) || error.name !== 'AbortError') throw error; });
    }
  });

  it('applies capability changes after a provider-owned turn settles while the host input queue remains idle', async () => {
    capabilityRestart.mockReset();
    capabilityRestart.mockResolvedValue({ ok: true, status: 'restarted', sessionId: 'session-1' });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const provider: AgentSessionRuntime = {
      async send() { throw new Error('Provider-owned turn must not receive a host prompt'); },
      watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
      context: {} as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    const fixture = createMutableApiSessionClientFixture({ sessionId: 'session-1', metadata: createMetadata() });
    let acknowledgeTerminal!: () => void;
    const terminalAcknowledgement = new Promise<void>(resolve => { acknowledgeTerminal = resolve; });
    let terminalPending = false;
    const session = Object.assign(fixture, {
      enqueueSessionTurnMutation: async (mutation: Parameters<NonNullable<SessionLoopLifecycleParams['session']['enqueueSessionTurnMutation']>>[0]) => {
        if (mutation.action === 'complete') { terminalPending = true; await terminalAcknowledgement; }
      },
      updateMetadataAsCurrentPublisher: async (update: (current: Metadata) => Metadata) => {
        fixture.updateMetadata(current => update(current!));
      },
      enqueueSessionEventCommitted: async () => ({ persisted: true as const, delivered: false as const }),
    });
    const run = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
      config: { ...base.config, startRuntimeBeforeFirstPrompt: true,
        lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
      capabilitySelection: { agent: { vendorResume: 'supported', skillsLiveReload: 'unsupported' } },
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        registerKillSessionHandlerFn: undefined,
        registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
        ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined,
      }) },
    });
    try {
      await vi.waitFor(() => expect(listener).toBeTypeOf('function'));
      listener?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', turnId: 'native-turn', startedBy: 'provider', emittedAtMs: 1 }));
      fixture.updateMetadata(current => writeSessionCapabilitySelectionToMetadataV1(current!, {
        mcp: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] },
      }, { sessionActive: true }));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(capabilityRestart).not.toHaveBeenCalled();
      listener?.(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1', turnId: 'native-turn', emittedAtMs: 2 }));
      await vi.waitFor(() => expect(terminalPending).toBe(true));
      expect(capabilityRestart).not.toHaveBeenCalled();
      acknowledgeTerminal();
      await vi.waitFor(() => expect(capabilityRestart).toHaveBeenCalledWith({
        sessionId: 'session-1', mode: 'force_current_cli', reason: 'capability_selection_change',
      }, { signal: expect.any(AbortSignal) }));
      expect(capabilityRestart.mock.calls[0]?.[1]?.signal.aborted).toBe(false);
      expect(queue.size()).toBe(0);
    } finally {
      acknowledgeTerminal();
      listener?.(canonicalRuntimeEvent({ kind: 'runtime-ended', sessionId: 'session-1', cause: 'providerEnded', retryable: false, emittedAtMs: 3 }));
      await run;
    }
    expect(capabilityRestart.mock.calls[0]?.[1]?.signal.aborted).toBe(true);
  });
  it('suppresses duplicate idle publication and leaves renewal to the Session transport', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const initialTime = Date.now();
    const params = createLifecycleParams({
      runPermissionModePromptLoopFn: async (loopParams) => {
        expect(params.session.keepAlive).toHaveBeenCalledWith(false, 'remote');
        loopParams.keepAlive(); // A duplicate immediate publication must not move the lease deadline.
        await vi.advanceTimersByTimeAsync(2 * configuration.sessionKeepAliveIdleMs);
        expect(Date.now()).toBe(initialTime + 2 * configuration.sessionKeepAliveIdleMs);
        expect(params.session.keepAlive).toHaveBeenCalledTimes(1);
      },
    });
    try {
      await runSessionLoopLifecycle({
        ...params, deps: { ...params.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources },
      });
      await vi.advanceTimersByTimeAsync(2 * configuration.sessionKeepAliveIdleMs);
      expect(params.session.keepAlive).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes host thinking transitions immediately without a competing renewal timer', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const params = createLifecycleParams({
      runPermissionModePromptLoopFn: async (loopParams) => {
        await vi.advanceTimersByTimeAsync(1_000);
        loopParams.setThinking(true);
        expect(params.session.keepAlive).toHaveBeenLastCalledWith(true, 'remote');
        const thinkingStartedAt = Date.now();
        await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveThinkingMs);
        expect(Date.now()).toBe(thinkingStartedAt + configuration.sessionKeepAliveThinkingMs);
        expect(params.session.keepAlive).toHaveBeenCalledTimes(2);
        loopParams.setThinking(false);
        expect(params.session.keepAlive).toHaveBeenLastCalledWith(false, 'remote');
        const settledAt = Date.now();
        await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveIdleMs);
        expect(Date.now()).toBe(settledAt + configuration.sessionKeepAliveIdleMs);
        expect(params.session.keepAlive).toHaveBeenCalledTimes(3);
      },
    });
    try {
      await runSessionLoopLifecycle({
        ...params, deps: { ...params.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources },
      });
      await vi.advanceTimersByTimeAsync(configuration.sessionKeepAliveThinkingMs);
      expect(params.session.keepAlive).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runSessionLoopLifecycle checkpoint controls', () => {
  it('materializes a strict initial-resume startup failure as an idle failed session turn', async () => {
    const resumeFailure = new Error('resume transport unavailable');
    const baseParams = createLifecycleParams({
      runPermissionModePromptLoopFn: vi.fn(async (loopParams) => {
        await loopParams.onStrictInitialResumeFailure?.({
          resumeId: 'resume-123',
          error: resumeFailure,
        });
        throw resumeFailure;
      }),
    });
    const session = baseParams.session as unknown as {
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
    };

    await expect(runSessionLoopLifecycle({
      ...baseParams,
      initialResumeId: 'resume-123',
    })).rejects.toBe(resumeFailure);

    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'begin',
      agentId: 'codex',
    }));
    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'fail',
      agentId: 'codex',
      issue: expect.objectContaining({
        scope: 'primary_session',
        status: 'failed',
        source: 'agent_status_error',
      }),
    }));
  });

  it('awaits startup authority preparation before entering the prompt loop', async () => {
    const order: string[] = [];
    let releaseStartup!: () => void;
    const startupGate = new Promise<void>((resolve) => {
      releaseStartup = resolve;
    });
    const runPermissionModePromptLoopFn: RunPermissionModePromptLoopFn =
      vi.fn(async ({ sendReady }) => {
        order.push('prompt-loop');
        await sendReady();
      });
    const baseParams = createLifecycleParams({
      policyAgentId: 'codex',
      runPermissionModePromptLoopFn,
    });
    const createSendReady = vi.fn(() => vi.fn());
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        createSendReady,
      },
      startupCoordinator: {
        start: async () => {
          order.push('startup:start');
          await startupGate;
          order.push('startup:ready');
        },
        cleanup: vi.fn(async () => undefined),
      },
    };

    const lifecycle = runSessionLoopLifecycle(params);
    await vi.waitFor(() => {
      expect(order).toContain('startup:start');
    });
    expect(createSendReady).not.toHaveBeenCalled();
    expect(runPermissionModePromptLoopFn).not.toHaveBeenCalled();

    releaseStartup();
    await lifecycle;

    expect(order).toEqual([
      'startup:start',
      'startup:ready',
      'prompt-loop',
    ]);
    expect(createSendReady).toHaveBeenCalledOnce();
  });

  it('propagates startup authority preparation failure without entering the prompt loop', async () => {
    const authorityFailure = new Error('required startup authority refresh failed');
    const runPermissionModePromptLoopFn: RunPermissionModePromptLoopFn =
      vi.fn(async () => undefined);
    const cleanup = vi.fn(async () => undefined);
    const baseParams = createLifecycleParams({
      policyAgentId: 'codex',
      runPermissionModePromptLoopFn,
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      startupCoordinator: {
        start: vi.fn(async () => {
          throw authorityFailure;
        }),
        cleanup,
      },
    };

    await expect(runSessionLoopLifecycle(params)).rejects.toBe(authorityFailure);

    expect(runPermissionModePromptLoopFn).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(baseParams.session.close).toHaveBeenCalledOnce();
    expect(baseParams.session.endSessionAndClose).not.toHaveBeenCalled();
  });

  it('does not enter the provider prompt loop when daemon admission supplies no durable Session', async () => {
    const runPermissionModePromptLoopFn: RunPermissionModePromptLoopFn =
      vi.fn(async () => undefined);
    const bootstrap = await createDeferredStartupBootstrap({
      credentials: { token: 'test-token' } as never,
      startedBy: 'terminal',
      initialMachineId: 'machine-1',
      machineMetadata,
      initialMetadata: createMetadata(),
      createInitializedSessionMetadata: (machineId) => ({
        metadata: { ...createMetadata(), machineId },
        state: {},
      }),
      uiLogPrefix: '[Test]',
      startupMetadataOverrides: {
        permissionModeOverride: { mode: 'default', updatedAt: 1 },
      },
      deps: {
        initializeBackendApiContextFn: async () => ({
          api: {
            sessionSyncClient: vi.fn(),
            push: () => ({
              sendToAllDevices: vi.fn(),
              sendToAllDevicesAsync: vi.fn(async () => true),
            }),
          } as unknown as ApiClient,
          machineId: 'machine-1',
        }),
      },
    });
    const baseParams = createLifecycleParams({ runPermissionModePromptLoopFn });

    await expect(runSessionLoopLifecycle({
      ...baseParams,
      startupCoordinator: {
        start: bootstrap.start,
        cancel: bootstrap.cancel,
        cleanup: bootstrap.cleanup,
      },
    })).rejects.toMatchObject({
      name: 'BackendRunSessionUnavailableError',
      code: 'backend_run_session_unavailable',
    });

    expect(runPermissionModePromptLoopFn).not.toHaveBeenCalled();
    expect(baseParams.runtime.sendTurnPrompt).not.toHaveBeenCalled();
  });

  it('does not log a hostile startup cleanup rejection after startup fails', async () => {
    loggerDebugMock.mockClear();
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    onTestFinished(() => warning.mockRestore());
    const authorityFailure = new Error('required startup authority refresh failed');
    const hostileCleanupFailure = createRevokedTranscriptFailure(
      'private startup instructions must not enter cleanup logs',
    );
    const baseParams = createLifecycleParams({
      policyAgentId: 'codex',
      runPermissionModePromptLoopFn: vi.fn(async () => undefined),
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      startupCoordinator: {
        start: vi.fn(async () => {
          throw authorityFailure;
        }),
        cleanup: vi.fn(async () => {
          throw hostileCleanupFailure;
        }),
      },
    };

    await expect(runSessionLoopLifecycle(params)).rejects.toBe(authorityFailure);

    expect(loggerReceivedIdentity(hostileCleanupFailure)).toBe(false);
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      '[Test] Session teardown failed after startup failure',
      { errorClass: 'UnknownThrownValue', errorCode: null, httpStatus: null, stackFrames: [] },
    );
  });

  it('uses selected checkpoint provenance independently of the transcript provider', async () => {
    checkpointFactory.mockClear();
    const params = createLifecycleParams({
      policyAgentId: 'codex',
      checkpointToolSource: { protocol: 'native', agent: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    });

    await runSessionLoopLifecycle(params);

    expect(checkpointFactory).toHaveBeenCalledWith(expect.objectContaining({
      source: { protocol: 'native', agent: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      provider: 'codex',
    }));
  });

  it('passes pending queue delivery timing from account settings into the permission prompt loop', async () => {
    let observedPendingQueueDeliveryTiming: unknown;
    const runPermissionModePromptLoopFn: RunPermissionModePromptLoopFn = vi.fn(async (loopParams) => {
      observedPendingQueueDeliveryTiming = loopParams.pendingQueueDeliveryTiming;
    });
    const params = createLifecycleParams({ policyAgentId: 'codex', runPermissionModePromptLoopFn });
    params.opts.accountSettingsContext = {
      source: 'network',
      settings: {
        sessionPendingQueueDeliveryTiming: 'after_runtime_idle',
      } as any,
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      whenRefreshed: null,
    };

    await runSessionLoopLifecycle(params);

    expect(observedPendingQueueDeliveryTiming).toBe('after_runtime_idle');
  });
});

describe('runSessionLoopLifecycle daemon exact-turn custody', () => {
  it.each([
    ['daemon drain', 'fail'],
    ['cloud Agent during daemon drain', 'fail'],
    ['idle daemon drain', null],
    ['credential deletion', 'cancel'],
    ['host handoff', 'cancel'],
    ['turn Stop just before daemon drain', 'cancel'],
    ['standalone terminal SIGTERM', 'cancel'],
  ] as const)('settles the exact open turn on %s', async (scenario, action) => {
    const base = createLifecycleParams({ policyAgentId: 'codex' });
    const standalone = scenario === 'standalone terminal SIGTERM';
    const terminal = standalone;
    if (scenario === 'cloud Agent during daemon drain') {
      Object.assign(base.runtime, { explicitTurnCancellationSupported: false });
    }
    const processBoundary = new EventEmitter();
    const loop = createDeferred<void>();
    const started = createDeferred<void>();
    const ended = createDeferred<HostedSessionEnd>();
    const stopStarted = createDeferred<void>();
    const releaseAgent = createDeferred<void>();
    let commandEnded = false;
    const controls: { stopTurn: Parameters<SessionLoopLifecycleParams['setAbortRequestedCallback']>[0] } = { stopTurn: null };
    let endSession: NonNullable<TrackedSession['hostedSession']>['end'] | undefined;
    let emit: RuntimeTurnMessageHandler | undefined;
    const runtime = base.runtime as unknown as Record<'cancelTurn' | 'subscribeRuntimeEvents', Mock>;
    runtime.subscribeRuntimeEvents.mockImplementation((handler: RuntimeTurnMessageHandler) => {
      emit = handler;
      return () => { emit = undefined; };
    });
    runtime.cancelTurn.mockImplementation(async (reason: string) => {
      if (scenario === 'cloud Agent during daemon drain') return 'runtime_reports_outcome';
      if (scenario === 'turn Stop just before daemon drain') {
        if (reason === 'user') stopStarted.resolve();
        await releaseAgent.promise;
      }
      emit?.(canonicalRuntimeEvent({
        kind: 'turn-cancelled', sessionId: 'session-1', emittedAtMs: 2,
        turnId: 'turn-1', agentTurnId: 'agent-turn-1', cause: 'providerCancelled',
      }));
      return 'runtime_reports_outcome';
    });

    const pid = process.pid;
    const key = legacyPidSessionTrackingKey(pid);
    const tracked: TrackedSessionMap = new Map();
    const run = () => runSessionLoopLifecycle({
      ...base, opts: { ...base.opts, startedBy: terminal ? 'terminal' : undefined },
      setAbortRequestedCallback: callback => { controls.stopTurn = callback; },
      deps: {
        ...base.deps,
        registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
          ...options, process: processBoundary, exit: () => { commandEnded = true; }, sessionExitReport: null,
        }),
        runPermissionModePromptLoopFn: async () => {
          if (scenario !== 'idle daemon drain') emit?.(canonicalRuntimeEvent({
            kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 1, turnId: 'turn-1', startedBy: 'host',
          }));
          started.resolve();
          await loop.promise;
        },
      },
    });
    const running = terminal ? run() : runAddedHostedSession({
      environment: process.env, workingDirectory: process.cwd(),
      end: exitCode => {
        commandEnded = true;
        tracked.delete(key);
        ended.resolve({ exitCode, signal: null, hostLost: false });
      },
    }, () => {
      const scope = readHostedSessionScope()!;
      endSession = async stop => {
        requestHostedSessionTermination(scope, { kind: 'signal', signal: 'SIGTERM', ...stop });
        releaseAgent.resolve();
        return { status: 'termination_requested' };
      };
      return run();
    });
    onTestFinished(async () => { releaseAgent.resolve(); loop.resolve(); await running; });
    await started.promise;

    if (terminal) {
      processBoundary.emit('SIGTERM');
      await vi.waitFor(() => expect(commandEnded).toBe(true));
    } else {
      tracked.set(key, {
        trackingKey: key, pid, startedBy: 'daemon', happySessionId: 'session-1',
        hostedSession: {
          end: endSession!,
          observesCommandEnd: () => true,
          observed: ended.promise.then(() => undefined),
          readReportedExit: () => undefined,
          hasReportedCommandEnd: () => commandEnded, reportHostMissing: () => {},
          waitForCommandEnd: async () => { await ended.promise; return true; },
        },
      });
      const stopSession = createStopSession({
        trackedSessionsByKey: tracked, readHostAttachmentState: async () => ({ status: 'absent' }),
        waitForTrackedRunnersExit: async () => { throw new Error('Expected the hosted command to settle its own exit'); },
      });
      const app = createDaemonControlApp({
        getChildren: () => [...tracked.values()], machineId: 'machine-1',
        stopSession: (id, intent, _signal, stop?: { hostStopping?: true }) => stopSession(id, { ...stop, stopIntent: intent }),
        spawnSession: async () => { throw new Error('Unexpected spawn'); },
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'test-token',
      });
      onTestFinished(() => app.close());
      const stoppingTurn = scenario === 'turn Stop just before daemon drain' ? controls.stopTurn?.() : undefined;
      if (stoppingTurn) await stopStarted.promise;
      if (scenario === 'credential deletion') {
        await settleConnectedServiceCredentialDeletion({
          binding: { serviceId: 'openai', profileId: 'default' },
          affectedTargets: [{ pid, agentId: 'codex', sessionId: 'session-1' }],
          stopSession,
          isCredentialTargetPresent: () => tracked.has(key),
        });
      } else if (scenario === 'host handoff') {
        // The direct source retirement on handoff passes only the Session id.
        await expect(stopSession('session-1')).resolves.toMatchObject({ status: 'stopped' });
      } else {
        const response = await app.inject({
          method: 'POST', url: '/stop', headers: { 'x-happier-daemon-token': 'test-token' },
          payload: { stopSessions: true },
        });
        await stoppingTurn;
        expect(response.json()).toMatchObject({
          status: 'stopping', sessionResults: [{ sessionId: 'session-1', result: { status: 'stopped' } }],
        });
      }
    }
    const mutations = vi.mocked(base.session.enqueueSessionTurnMutation).mock.calls.map(([mutation]) => mutation);
    expect(mutations.filter(mutation => mutation.action === 'fail' || mutation.action === 'cancel'
      || mutation.action === 'complete')).toEqual(action ? [
      expect.objectContaining(action === 'fail'
        ? { action, turnId: 'turn-1', issue: expect.objectContaining({ code: 'session_host_lost' }) }
        : { action, turnId: 'turn-1', reason: scenario === 'turn Stop just before daemon drain' ? 'user' : 'providerCancelled' }),
    ] : []);
  });

  it('preserves caller process-lifecycle ownership while exposing canonical explicit stop', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let registration: Parameters<typeof registerRunnerTerminationHandlers>[0] | null = null;
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        processLifecycleOwnership: 'caller',
      },
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn((nextRegistration) => {
          registration = nextRegistration;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn(),
            whenTerminated: Promise.resolve({
              event: { kind: 'killSession' as const },
              outcome: computeRunnerTerminationOutcome({ kind: 'killSession' }),
            }),
          };
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(registration).toEqual(expect.objectContaining({
      processLifecycleOwnership: 'caller',
    }));
  });

  it('exposes the canonical explicit-stop operation to a scoped runtime composition', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let exposedStop: (() => Promise<void>) | null = null;
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => { releasePromptLoop = resolve; });
    const requestTermination = vi.fn();
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        onRuntimeStopReady: (stop) => { exposedStop = stop; },
      },
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn(() => ({
          dispose: vi.fn(), requestTermination,
          whenTerminated: Promise.resolve({ event: { kind: 'killSession' as const }, outcome: computeRunnerTerminationOutcome({ kind: 'killSession' }) }),
        })),
        runPermissionModePromptLoopFn: vi.fn(async () => { await promptLoopReleased; }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(exposedStop).not.toBeNull());
    await exposedStop!();
    expect(requestTermination).toHaveBeenCalledOnce();
    releasePromptLoop();
    await runPromise;
  });

  it('disposes the runtime as session_closed before explicit killSession requests runner termination', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    const order: string[] = [];
    let killSession: (() => Promise<void>) | null = null;
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const runtime = baseParams.runtime as unknown as {
      resetOrDisposeRuntime: ReturnType<typeof vi.fn>;
    };
    runtime.resetOrDisposeRuntime.mockImplementation(async (reason?: string) => {
      order.push(`runtime_disposed:${reason ?? 'missing'}`);
    });
    const requestTermination = vi.fn(() => {
      order.push('termination_requested');
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        registerKillSessionHandlerFn: vi.fn((_manager, handler) => {
          killSession = handler;
        }),
        registerRunnerTerminationHandlersFn: vi.fn(() => ({
          dispose: vi.fn(),
          requestTermination,
          whenTerminated: Promise.resolve({
            event: { kind: 'killSession' as const },
            outcome: computeRunnerTerminationOutcome({ kind: 'killSession' }),
          }),
        })),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(killSession).not.toBeNull());
    const explicitStop = killSession as (() => Promise<void>) | null;
    if (!explicitStop) throw new Error('Expected killSession handler registration');

    await explicitStop();

    expect(order).toEqual(['runtime_disposed:session_closed', 'termination_requested']);
    releasePromptLoop();
    await runPromise;
  });

  it('lets concurrent Stops share a cleanup attempt and a second Stop retry after failure', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let killSession: (() => Promise<void>) | null = null;
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const disposalError = new Error('injected runtime disposal failure');
    const runtime = baseParams.runtime as unknown as {
      resetOrDisposeRuntime: ReturnType<typeof vi.fn>;
    };
    let attempts = 0;
    runtime.resetOrDisposeRuntime.mockImplementation(async (reason?: string) => {
      if (reason === 'session_closed' && ++attempts === 1) throw disposalError;
    });
    const requestTermination = vi.fn();
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        registerKillSessionHandlerFn: vi.fn((_manager, handler) => {
          killSession = handler;
        }),
        registerRunnerTerminationHandlersFn: vi.fn(() => ({
          dispose: vi.fn(),
          requestTermination,
          whenTerminated: Promise.resolve({
            event: { kind: 'killSession' as const },
            outcome: computeRunnerTerminationOutcome({ kind: 'killSession' }),
          }),
        })),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(killSession).not.toBeNull());
    const explicitStop = killSession as (() => Promise<void>) | null;
    if (!explicitStop) throw new Error('Expected killSession handler registration');

    try {
      const firstAttempt = await Promise.allSettled([explicitStop(), explicitStop()]);
      expect(firstAttempt).toEqual([
        { status: 'rejected', reason: disposalError },
        { status: 'rejected', reason: disposalError },
      ]);
      expect(attempts).toBe(1);
      expect(requestTermination).not.toHaveBeenCalled();
      await expect(explicitStop()).resolves.toBeUndefined();
      expect(attempts).toBe(2);
      expect(requestTermination).toHaveBeenCalledOnce();
    } finally {
      releasePromptLoop();
      await runPromise.catch(() => undefined);
    }
  });

  it.each(['host shutdown', 'foreground Stop', 'session Stop', 'daemon Stop', 'unavailable Stop intent'] as const)('retains questions only across %s while retiring native permissions', async retirement => {
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const session = base.session;
    let localMetadata = createMetadata();
    const refreshSnapshot = session.refreshSessionSnapshotFromServerRequired.bind(session);
    let releaseSnapshot: () => void = () => undefined;
    const snapshotReleased = new Promise<void>(resolve => { releaseSnapshot = resolve; });
    Object.assign(session, {
      getMetadataSnapshot: () => localMetadata,
      // The mutable Session fixture is the persistence/transport boundary. Its
      // local metadata intentionally lags the already committed Stop marker.
      refreshSessionSnapshotFromServerRequired: async () => {
        if (retirement === 'daemon Stop') {
          await snapshotReleased;
          localMetadata = writeSessionExplicitStopV1ToMetadata(localMetadata, {
            v: 1, cause: 'explicit_stop', requestId: 'committed-stop', requestedAtMs: 1,
          });
        } else if (retirement === 'unavailable Stop intent') throw new Error('Home unavailable');
        else await refreshSnapshot();
      },
    });
    const rpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
    Object.assign(session, { rpcHandlerManager: rpc });
    const permission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Question lifetime]' });
    const question = permission.handleToolCall('retained-question', 'AskUserQuestion', {
      questions: [{ question: 'Continue after the runner returns?', options: [{ label: 'Yes' }] }],
    });
    void question.catch(() => undefined);
    await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.requests?.['retained-question']).toBeDefined());
    // The persistence boundary also contains a native permission from this runner.
    // It must be retired even when a durable question survives physical shutdown.
    await session.updateAgentState(state => ({ ...state, requests: { ...state.requests,
      'native-permission': { tool: 'Write', arguments: { path: '/workspace/native' }, createdAt: 1, kind: 'permission' },
    } }));
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
    );
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    let stopSession: (() => Promise<void>) | undefined;
    const running = runSessionLoopLifecycle({
      ...base, session, permissionHandler: permission,
      config: { ...base.config, onRuntimeStopReady: stop => { stopSession = stop; } },
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        registerRunnerTerminationHandlersFn: registration => {
          termination = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller',
            sessionExitReport: null, exit: () => undefined });
          return termination;
        } },
    });
    try {
      await vi.waitFor(() => expect(termination).toBeDefined());
      if (!termination) throw new Error('Runner termination unavailable');
      if (retirement === 'session Stop') {
        if (!stopSession) throw new Error('Session Stop unavailable');
        await stopSession();
      } else {
        if (retirement === 'foreground Stop') await rpc.invokeLocal('abort', {});
        termination.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      }
      if (retirement === 'daemon Stop') {
        // The authoritative read must not delay native retirement, and close
        // must wait for its permission decision instead of losing that read.
        await vi.waitFor(() => expect(base.runtime.resetOrDisposeRuntime).toHaveBeenCalledWith('host_shutdown'));
        expect(base.session.endSessionAndClose).not.toHaveBeenCalled();
        releaseSnapshot();
      }
      await termination.whenTerminated;
      await running;
      const state = session.getAgentStateSnapshot();
      expect(state?.requests?.['native-permission']).toBeUndefined();
      expect(state?.completedRequests?.['native-permission']).toMatchObject({ status: 'canceled' });
      if (retirement === 'host shutdown' || retirement === 'unavailable Stop intent') {
        expect(state?.requests?.['retained-question']).toMatchObject({ tool: 'AskUserQuestion' });
        expect(state?.completedRequests?.['retained-question']).toBeUndefined();
        const resumedRpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
        Object.assign(session, { rpcHandlerManager: resumedRpc });
        const resumedPermission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Question rejoin]' });
        try {
          await resumedRpc.invokeLocal('session.user_action.answer', {
            id: 'retained-question', approved: true, answers: { 'Continue after the runner returns?': ['Yes'] },
          });
          expect(session.getAgentStateSnapshot()?.requests?.['retained-question']).toBeUndefined();
          expect(session.getAgentStateSnapshot()?.completedRequests?.['retained-question']).toMatchObject({
            status: 'approved', structuredAnswersV1: { 'Continue after the runner returns?': ['Yes'] },
          });
        } finally {
          await resumedPermission.reset();
        }
      } else {
        expect(state?.requests?.['retained-question']).toBeUndefined();
        expect(state?.completedRequests?.['retained-question']).toMatchObject({ status: 'canceled', reason: 'Foreground turn stopped' });
      }
    } finally {
      releaseSnapshot();
      termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      await running;
      await question.catch(() => undefined);
    }
  });

  it('disposes native process custody as host_shutdown without waiting for native cancellation', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let releaseNativeCancellation!: () => void;
    const nativeCancellation = new Promise<void>((resolve) => { releaseNativeCancellation = resolve; });
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      runtime: { ...baseParams.runtime, cancelTurn: () => nativeCancellation },
      hookRuntime: { ...baseParams.hookRuntime, cancelTurn: () => nativeCancellation },
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn(),
            whenTerminated: new Promise<Readonly<{
              event: RunnerTerminationEvent;
              outcome: RunnerTerminationOutcome;
            }>>(() => undefined),
          };
        }),
        cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(termination.onTerminate).not.toBeNull());
    const onTerminate = termination.onTerminate;
    if (!onTerminate) throw new Error('Expected runner termination handler registration');

    const stopping = onTerminate(
      { kind: 'signal', signal: 'SIGTERM' },
      computeRunnerTerminationOutcome({ kind: 'signal', signal: 'SIGTERM' }),
    );
    try {
      await vi.waitFor(() => expect(baseParams.runtime.resetOrDisposeRuntime).toHaveBeenCalledWith('host_shutdown'));
      await vi.waitFor(() => expect(baseParams.session.endSessionAndClose).toHaveBeenCalled());
      await stopping;
    } finally {
      releaseNativeCancellation();
      await stopping;
      releasePromptLoop();
      await runPromise;
    }
  });

  it('fences claimed Pending input before a planned replacement disposes its runtime', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let releaseDisposal!: () => void;
    const disposalReleased = new Promise<void>((resolve) => { releaseDisposal = resolve; });
    const runtime = baseParams.runtime as unknown as { resetOrDisposeRuntime: ReturnType<typeof vi.fn> };
    runtime.resetOrDisposeRuntime.mockImplementation(async () => { await disposalReleased; });
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => { releasePromptLoop = resolve; });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn(),
            whenTerminated: new Promise<Readonly<{
              event: RunnerTerminationEvent;
              outcome: RunnerTerminationOutcome;
            }>>(() => undefined),
          };
        }),
        runPermissionModePromptLoopFn: vi.fn(async () => { await promptLoopReleased; }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(termination.onTerminate).not.toBeNull());
    const onTerminate = termination.onTerminate;
    if (!onTerminate) throw new Error('Expected runner termination handler registration');

    const stopping = onTerminate(
      { kind: 'signal', signal: 'SIGTERM' },
      computeRunnerTerminationOutcome({ kind: 'signal', signal: 'SIGTERM' }),
    );
    try {
      await vi.waitFor(() => expect(runtime.resetOrDisposeRuntime).toHaveBeenCalledWith('host_shutdown'));
      // Disposal is still pending: the prompt loop must already be unable to cross its effect boundary.
      expect(baseParams.session.retireUndispatchedProviderInput).toHaveBeenCalledOnce();
    } finally {
      releaseDisposal();
      await stopping;
      releasePromptLoop();
      await runPromise;
    }
  });

  it('durably ends the active API session before daemon-started SIGTERM cleanup completes', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'grok' });
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: { ...baseParams.opts, startedBy: 'daemon' },
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn(),
            whenTerminated: new Promise<Readonly<{
              event: RunnerTerminationEvent;
              outcome: RunnerTerminationOutcome;
            }>>(() => undefined),
          };
        }),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(termination.onTerminate).not.toBeNull());
    const onTerminate = termination.onTerminate;
    if (!onTerminate) throw new Error('Expected runner termination handler registration');

    await onTerminate(
      { kind: 'signal', signal: 'SIGTERM' },
      computeRunnerTerminationOutcome({ kind: 'signal', signal: 'SIGTERM' }),
    );

    expect(baseParams.session.endSessionAndClose).toHaveBeenCalledOnce();
    expect(baseParams.session.close).not.toHaveBeenCalled();
    releasePromptLoop();
    await runPromise;
  });

  it('admits cancellation transcript output before semantic session termination', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'grok' });
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    let releaseTranscriptAdmission!: () => void;
    const transcriptAdmissionReleased = new Promise<void>((resolve) => {
      releaseTranscriptAdmission = resolve;
    });
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
      endSessionAndClose: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted.mockImplementation(async () => {
      await transcriptAdmissionReleased;
      return { persisted: true, delivered: false };
    });
    const runtime = baseParams.runtime as unknown as {
      cancelTurn: ReturnType<typeof vi.fn>;
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents.mockImplementation((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    runtime.cancelTurn.mockImplementation(async () => {
      runtimeEventHandler?.(canonicalRuntimeEvent({
        kind: 'turn-cancelled',
        sessionId: 'session-1',
        emittedAtMs: 1,
        turnId: 'turn-1',
        agentTurnId: 'agent-turn-1',
        cause: 'hostShutdown',
      }));
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn(),
            whenTerminated: new Promise<Readonly<{
              event: RunnerTerminationEvent;
              outcome: RunnerTerminationOutcome;
            }>>(() => undefined),
          };
        }),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(termination.onTerminate).not.toBeNull());
    const onTerminate = termination.onTerminate;
    if (!onTerminate) throw new Error('Expected runner termination handler registration');

    const terminationPromise = onTerminate(
      { kind: 'signal', signal: 'SIGTERM' },
      computeRunnerTerminationOutcome({ kind: 'killSession' }),
    );
    await vi.waitFor(() => expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledOnce());
    expect(session.endSessionAndClose).not.toHaveBeenCalled();

    releaseTranscriptAdmission();
    await terminationPromise;
    expect(session.endSessionAndClose).toHaveBeenCalledOnce();
    expect(session.enqueueAgentMessageCommitted.mock.invocationCallOrder[0]).toBeLessThan(
      session.endSessionAndClose.mock.invocationCallOrder[0]!,
    );

    releasePromptLoop();
    await runPromise;
  });

  it.each([['SIGINT', 'user'], ['SIGTERM', 'providerCancelled']] as const)(
    'settles a standalone terminal turn on %s', async (signal, reason) => {
      const base = createLifecycleParams({ policyAgentId: 'codex' });
      const processBoundary = new EventEmitter();
      const started = createDeferred<void>();
      const loop = createDeferred<void>();
      const exited = createDeferred<void>();
      let emit: RuntimeTurnMessageHandler | undefined;
      const runtime = base.runtime as unknown as Record<'cancelTurn' | 'subscribeRuntimeEvents', Mock>;
      runtime.subscribeRuntimeEvents.mockImplementation((handler: RuntimeTurnMessageHandler) => {
        emit = handler;
        return () => { emit = undefined; };
      });
      runtime.cancelTurn.mockImplementation(async () => {
        emit?.(canonicalRuntimeEvent({
          kind: 'turn-cancelled', sessionId: 'session-1', emittedAtMs: 2,
          turnId: 'turn-1', agentTurnId: 'agent-turn-1', cause: 'providerCancelled',
        }));
        return 'runtime_reports_outcome';
      });
      const running = runSessionLoopLifecycle({
        ...base,
        opts: { ...base.opts, startedBy: 'terminal' },
        deps: {
          ...base.deps,
          registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
            ...options, process: processBoundary, exit: () => { exited.resolve(); }, sessionExitReport: null,
          }),
          runPermissionModePromptLoopFn: async () => {
            emit?.(canonicalRuntimeEvent({
              kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 1, turnId: 'turn-1', startedBy: 'host',
            }));
            started.resolve();
            await loop.promise;
          },
        },
      });
      onTestFinished(async () => { loop.resolve(); await running; });
      await started.promise;
      processBoundary.emit(signal);
      await exited.promise;
      const mutations = vi.mocked(base.session.enqueueSessionTurnMutation).mock.calls.map(([mutation]) => mutation);
      expect(mutations.filter(mutation => mutation.action === 'fail' || mutation.action === 'cancel'
        || mutation.action === 'complete')).toEqual([
        expect.objectContaining({ action: 'cancel', turnId: 'turn-1', reason }),
      ]);
    },
  );

  it.each([
    ['host shutdown after a person stops the turn', 'user', 'host_shutdown'],
    ['host shutdown before the native Agent reports an outcome', 'user', 'host_shutdown'],
    ['a second Stop from an Agent', 'user', 'host_shutdown'],
    ['killSession from a person', 'user', 'session_closed'],
    ['killSession from an Agent', 'providerCancelled', 'session_closed'],
    ['a signed Stop from Home', 'user', 'host_shutdown'],
    ['a managing Agent Stop from Home', 'providerCancelled', 'host_shutdown'],
  ] as const)('settles the exact turn on %s and disposes with the Session reason', async (scenario, reason, disposal) => {
    const base = createLifecycleParams({ policyAgentId: 'codex' });
    const rpc = new RpcHandlerManager({ scopePrefix: base.session.sessionId, encryptionMode: 'plain' });
    const disposeExecutionRuns = vi.fn(async () => {});
    Object.assign(base.session, { rpcHandlerManager: rpc, disposeExecutionRuns });
    const started = createDeferred<void>();
    const loop = createDeferred<void>();
    const firstStopStarted = createDeferred<void>();
    const releaseFirstStop = createDeferred<void>();
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    let emit: RuntimeTurnMessageHandler | undefined;
    vi.mocked(base.runtime.subscribeRuntimeEvents).mockImplementation(handler => {
      emit = handler;
      return () => { emit = undefined; };
    });
    let cancellations = 0;
    vi.mocked(base.runtime.cancelTurn).mockImplementation(async () => {
      if (++cancellations === 1 && !scenario.startsWith('killSession') && !scenario.endsWith('from Home')) {
        firstStopStarted.resolve();
        await releaseFirstStop.promise;
        return 'runtime_reports_outcome';
      }
      if (scenario !== 'host shutdown before the native Agent reports an outcome') {
        emit?.(canonicalRuntimeEvent({
          kind: 'turn-cancelled', sessionId: 'session-1', turnId: 'turn-1',
          emittedAtMs: 2, cause: 'providerCancelled',
        }));
      }
      return 'runtime_reports_outcome';
    });
    const running = runSessionLoopLifecycle({
      ...base,
      deps: {
        ...base.deps,
        registerKillSessionHandlerFn: undefined,
        registerRunnerTerminationHandlersFn: options => {
          termination = registerRunnerTerminationHandlers({
            ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => {},
          });
          return termination;
        },
        runPermissionModePromptLoopFn: async () => {
          emit?.(canonicalRuntimeEvent({
            kind: 'turn-start', sessionId: 'session-1', turnId: 'turn-1', startedBy: 'host', emittedAtMs: 1,
          }));
          started.resolve();
          await loop.promise;
        },
      },
    });
    try {
      await started.promise;
      if (scenario.startsWith('killSession')) {
        const verifiedPeerAuthority = scenario === 'killSession from a person' ? 'present_user' : 'account_automation';
        await expect(rpc.invokeLocal(RPC_METHODS.KILL_SESSION, {}, { verifiedPeerAuthority }))
          .resolves.toEqual({ status: 'requested' });
      } else if (scenario.endsWith('from Home')) {
        const manager = { kind: 'session' as const, sessionId: 'lead' };
        const written = buildSessionStopHoldV1({ rawSession: { id: base.session.sessionId },
          stopIntent: 'explicit_stop', requestId: 'signed-request', requestedAtMs: Date.now(),
          ...(scenario === 'a signed Stop from Home' ? { executionAuthority: 'present_user' as const } : {
            actionContext: { surface: 'agent' as const, authority: 'account_automation' as const,
              actionCaller: { ...manager, starterDepth: 0, turnDepth: 0 } }, admittedSessionCaller: manager,
          }),
        });
        if (written.kind !== 'hold') throw new Error('Expected the Home Stop hold');
        vi.mocked(base.session.getMetadataSnapshot).mockReturnValue(
          writeSessionExplicitStopV1ToMetadata(base.session.getMetadataSnapshot() ?? createMetadata(), written.stop),
        );
        termination!.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      } else {
        const stop = rpc.invokeLocal('abort', {}, { verifiedPeerAuthority: 'present_user' });
        await firstStopStarted.promise;
        if (scenario === 'a second Stop from an Agent') {
          await rpc.invokeLocal('abort', {}, { verifiedPeerAuthority: 'account_automation' });
        }
        termination!.requestTermination({ kind: 'signal', signal: 'SIGTERM', hostStopping: true });
        releaseFirstStop.resolve();
        await stop;
      }
      await termination!.whenTerminated;
      expect(vi.mocked(base.session.enqueueSessionTurnMutation).mock.calls.map(([mutation]) => mutation)
        .filter(mutation => mutation.action === 'cancel' || mutation.action === 'fail')).toEqual([
        expect.objectContaining({ action: 'cancel', turnId: 'turn-1', reason }),
      ]);
      expect(disposeExecutionRuns).toHaveBeenCalledExactlyOnceWith(disposal);
    } finally {
      releaseFirstStop.resolve();
      termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      loop.resolve();
      await running;
    }
  });

  // Claude and Codex say only that their turn was cancelled, never by whom.
  it.each([
    ["a person's Stop from the Processes page, in a shared host", { stoppedByPerson: true }, false, 'user', undefined, undefined],
    ["a person's Stop from the Processes page, in a process of its own", {}, true, 'user', undefined, undefined],
    ['a restart or a cleanup', {}, false, 'providerCancelled', undefined, undefined],
    ["a managing Agent's Stop of its helper", {}, false, 'providerCancelled', 'providerCancelled', 'lead-session'],
    ['the provider says user during computer retirement', {}, false, 'providerCancelled', 'user', undefined],
    ["the Session's own Stop", null, false, 'user', undefined, undefined],
  ] as const)('records who stopped the answer: %s', async (_label, signal, toldBefore, cause, providerCause = 'providerCancelled', managerSessionId) => {
    const base = createLifecycleParams({ policyAgentId: 'codex' });
    Object.assign(base.session, { wasStoppedByPerson: () => toldBefore });
    if (managerSessionId) {
      const metadata = writeSessionExplicitStopV1ToMetadata(createMetadata(), {
        v: 1, cause: 'explicit_stop', requestId: 'managed-stop', requestedAtMs: 1, managerSessionId,
      });
      Object.assign(base.session, { getMetadataSnapshot: () => metadata });
    }
    let emit: RuntimeTurnMessageHandler | null = null;
    const runtime = base.runtime as unknown as Record<'cancelTurn' | 'subscribeRuntimeEvents', ReturnType<typeof vi.fn>>;
    runtime.subscribeRuntimeEvents.mockImplementation((handler: RuntimeTurnMessageHandler) => { emit = handler; return () => undefined; });
    runtime.cancelTurn.mockImplementation(async () => {
      emit?.(canonicalRuntimeEvent({ kind: 'turn-cancelled', sessionId: 'session-1', emittedAtMs: 2,
        turnId: 'turn-1', agentTurnId: 'agent-turn-1', cause: providerCause }));
    });
    let abort: (() => void | Promise<void>) | null = null;
    let onTerminate: ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null = null;
    const started = Promise.withResolvers<void>();
    const loop = Promise.withResolvers<void>();
    const running = runSessionLoopLifecycle({ ...base,
      setAbortRequestedCallback: callback => { abort = callback; },
      deps: { ...base.deps,
        registerRunnerTerminationHandlersFn: vi.fn(registration => {
          onTerminate = registration.onTerminate;
          return { dispose: vi.fn(), requestTermination: vi.fn(),
            whenTerminated: new Promise<Readonly<{ event: RunnerTerminationEvent; outcome: RunnerTerminationOutcome }>>(() => undefined) };
        }),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          emit?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 1, turnId: 'turn-1', startedBy: 'host' }));
          started.resolve();
          await loop.promise;
        }),
      } });
    await started.promise;
    if (signal) {
      const event = { kind: 'signal', signal: 'SIGTERM', ...signal } as const;
      await onTerminate!(event, computeRunnerTerminationOutcome(event));
    } else await abort!();
    loop.resolve();
    await running;
    if (managerSessionId) expect(base.session.settleExplicitStopTurn).not.toHaveBeenCalled();
    expect(vi.mocked(base.session.enqueueAgentMessageCommitted!).mock.calls.map(([, body]) => body)
      .filter(body => body.type === 'turn_cancelled')).toEqual([{ type: 'turn_cancelled', id: 'agent-turn-1', cause }]);
  });

  it.each([
    ['a person closes it while it works, and the line never arrives', { stoppedByPerson: true }, true, false, 'hangs', 1],
    ['a person closes it while it works, and the line is refused', { stoppedByPerson: true }, true, false, 'fails', 1],
    ['a person closes it between two turns', { stoppedByPerson: true }, false, false, 'arrives', 0],
    ['Happier restarts while it works', {}, true, false, 'arrives', 0],
    ['a person closes an Agent that Happier can stop', { stoppedByPerson: true }, true, undefined, 'arrives', 0],
  ] as const)('says that Happier only disconnected from an Agent it cannot stop: %s', async (_label, signal, works, supported, line, lines) => {
    const base = createLifecycleParams({ policyAgentId: 'codex' });
    let emit: RuntimeTurnMessageHandler | null = null;
    const runtime = base.runtime as unknown as Record<'subscribeRuntimeEvents', ReturnType<typeof vi.fn>>;
    Object.assign(runtime, { explicitTurnCancellationSupported: supported });
    runtime.subscribeRuntimeEvents.mockImplementation((handler: RuntimeTurnMessageHandler) => { emit = handler; return () => undefined; });
    const enqueue = vi.mocked(base.session.enqueueAgentMessageCommitted!);
    enqueue.mockImplementation(async (_provider, body) => {
      if (body.type === 'message' && line === 'hangs') await new Promise(() => undefined);
      if (body.type === 'message' && line === 'fails') throw new Error('refused');
      return { persisted: true, delivered: true };
    });
    let onTerminate: ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null = null;
    const started = Promise.withResolvers<void>();
    const loop = Promise.withResolvers<void>();
    const running = runSessionLoopLifecycle({ ...base, deps: { ...base.deps,
      registerRunnerTerminationHandlersFn: vi.fn(registration => {
        onTerminate = registration.onTerminate;
        return { dispose: vi.fn(), requestTermination: vi.fn(),
          whenTerminated: new Promise<Readonly<{ event: RunnerTerminationEvent; outcome: RunnerTerminationOutcome }>>(() => undefined) };
      }),
      runPermissionModePromptLoopFn: vi.fn(async () => {
        if (works) emit?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 1, turnId: 'turn-1', startedBy: 'host' }));
        started.resolve();
        await loop.promise;
      }),
    } });
    await started.promise;
    const event = { kind: 'signal', signal: 'SIGTERM', ...signal } as const;
    await onTerminate!(event, computeRunnerTerminationOutcome(event));
    loop.resolve();
    await running;
    expect(base.session.endSessionAndClose).toHaveBeenCalledOnce();
    expect(enqueue.mock.calls.map(([, body]) => body).filter(body => body.type === 'message'))
      .toEqual(Array.from({ length: lines }, () => ({ type: 'message', message: expect.stringContaining('Happier only disconnected') })));
  });

  it('routes a confirmed terminal UI exit through the runner termination owner without awaiting native cancellation', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const runtime = baseParams.runtime as unknown as {
      cancelTurn: ReturnType<typeof vi.fn>;
    };
    let releaseCancel!: () => void;
    const cancelReleased = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    runtime.cancelTurn.mockImplementation(async () => {
      await cancelReleased;
    });
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let resolveTerminated!: (value: Readonly<{
      event: RunnerTerminationEvent;
      outcome: RunnerTerminationOutcome;
    }>) => void;
    const whenTerminated = new Promise<Readonly<{
      event: RunnerTerminationEvent;
      outcome: RunnerTerminationOutcome;
    }>>((resolve) => {
      resolveTerminated = resolve;
    });
    const requestTermination = vi.fn((event: RunnerTerminationEvent) => {
      const onTerminate = termination.onTerminate;
      if (!onTerminate) throw new Error('Expected runner termination handler registration');
      const outcome: RunnerTerminationOutcome = computeRunnerTerminationOutcome(event);
      void Promise.resolve(onTerminate(event, outcome)).then(() => {
        resolveTerminated({ event, outcome });
      });
    });
    const renderedElements: Array<Readonly<{
      props: Readonly<Record<string, unknown>>;
    }>> = [];
    const order: string[] = [];
    let releaseCleanup!: () => void;
    const cleanupReleased = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const sessionEndAndClose = baseParams.session.endSessionAndClose as unknown as ReturnType<typeof vi.fn>;
    sessionEndAndClose.mockImplementation(async () => {
      order.push('end');
    });
    const cleanupBackendRunResourcesFn = vi.fn(async (
      { stopKeepAlive }: { stopKeepAlive: () => void },
    ) => {
      stopKeepAlive();
      order.push('cleanup:start');
      await cleanupReleased;
      order.push('cleanup:end');
    });
    const renderFn: NonNullable<
      NonNullable<SessionLoopLifecycleParams['deps']>['renderFn']
    > = vi.fn((element) => {
      renderedElements.push(element as Readonly<{
        props: Readonly<Record<string, unknown>>;
      }>);
      return {
        rerender: vi.fn(),
        unmount: vi.fn(),
        waitUntilExit: vi.fn(async () => undefined),
        waitUntilRenderFlush: async () => undefined,
        cleanup: vi.fn(),
        clear: vi.fn(),
      };
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: {
        ...baseParams.opts,
        startedBy: 'terminal',
      },
      config: {
        ...baseParams.config,
        shouldRenderTerminalDisplay: () => true,
      },
      deps: {
        ...baseParams.deps,
        cleanupBackendRunResourcesFn,
        renderFn,
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination,
            whenTerminated,
          };
        }),
        runPermissionModePromptLoopFn: vi.fn(async (loopParams) => {
          const signal = loopParams.getAbortSignal();
          if (signal.aborted) return;
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }),
      },
    };
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });

    try {
      const runPromise = runSessionLoopLifecycle(params);
      await vi.waitFor(() => {
        expect(renderedElements).toHaveLength(1);
        expect(termination.onTerminate).not.toBeNull();
      });
      const onExit = renderedElements[0]?.props.onExit;
      if (typeof onExit !== 'function') throw new Error('Expected terminal display exit handler');

      let exitSettled = false;
      const exitPromise = Promise.resolve(onExit()).then(() => {
        exitSettled = true;
      });
      await vi.waitFor(() => {
        expect(runtime.cancelTurn).toHaveBeenCalledOnce();
      });
      await vi.waitFor(() => {
        expect(baseParams.session.endSessionAndClose).toHaveBeenCalledOnce();
        expect(cleanupBackendRunResourcesFn).toHaveBeenCalledOnce();
      });
      await new Promise((resolve) => setImmediate(resolve));
      const exitSettledBeforeCleanup = exitSettled;
      releaseCleanup();
      await exitPromise;
      await runPromise;
      releaseCancel();

      expect(order).toEqual([
        'end',
        'cleanup:start',
        'cleanup:end',
      ]);
      expect(exitSettledBeforeCleanup).toBe(false);
      expect(requestTermination).toHaveBeenCalledWith({
        kind: 'signal',
        signal: 'SIGINT',
      });
      // A terminal-started session that terminates stays unarchived and resumable.
      expect(baseParams.session.endSessionAndClose).toHaveBeenCalledOnce();
    } finally {
      releaseCancel();
      releaseCleanup();
      if (stdoutDescriptor) Object.defineProperty(process.stdout, 'isTTY', stdoutDescriptor);
      if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
    }
  });

  it('drains host shutdown work before closing the session', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const order: string[] = [];
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const sessionClose = baseParams.session.close as unknown as Mock;
    sessionClose.mockImplementation(async () => {
      order.push('close');
    });
    const sessionEndAndClose = baseParams.session.endSessionAndClose as unknown as ReturnType<typeof vi.fn>;
    sessionEndAndClose.mockImplementation(async () => {
      order.push('end');
      await sessionClose();
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
      },
      deps: {
        ...baseParams.deps,
        onBeforeSessionClose: async () => {
          order.push('drain');
        },
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn((_event: RunnerTerminationEvent) => undefined),
            whenTerminated: new Promise<Readonly<{
              event: RunnerTerminationEvent;
              outcome: RunnerTerminationOutcome;
            }>>(() => {}),
          };
        }),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const lifecycle = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(termination.onTerminate).not.toBeNull());
    const onTerminate = termination.onTerminate;
    if (!onTerminate) throw new Error('Expected runner termination handler registration');
    await onTerminate(
      { kind: 'signal', signal: 'SIGINT' },
      computeRunnerTerminationOutcome({ kind: 'signal', signal: 'SIGINT' }),
    );

    expect(order).toEqual(['drain', 'end', 'close']);
    releasePromptLoop();
    await lifecycle;
  });

  it('does not close the session when host shutdown work rejects', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const shutdownError = new Error('session_closed');
    const termination = {
      onTerminate: null as ((event: RunnerTerminationEvent, outcome: RunnerTerminationOutcome) => void | Promise<void>) | null,
    };
    let releasePromptLoop!: () => void;
    const promptLoopReleased = new Promise<void>((resolve) => {
      releasePromptLoop = resolve;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
      },
      deps: {
        ...baseParams.deps,
        onBeforeSessionClose: async () => {
          throw shutdownError;
        },
        registerRunnerTerminationHandlersFn: vi.fn((registration) => {
          termination.onTerminate = registration.onTerminate;
          return {
            dispose: vi.fn(),
            requestTermination: vi.fn((_event: RunnerTerminationEvent) => undefined),
            whenTerminated: new Promise<Readonly<{
              event: RunnerTerminationEvent;
              outcome: RunnerTerminationOutcome;
            }>>(() => {}),
          };
        }),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await promptLoopReleased;
        }),
      },
    };

    const lifecycle = runSessionLoopLifecycle(params);
    await vi.waitFor(() => expect(termination.onTerminate).not.toBeNull());
    const onTerminate = termination.onTerminate;
    if (!onTerminate) throw new Error('Expected runner termination handler registration');
    await expect(onTerminate(
      { kind: 'signal', signal: 'SIGINT' },
      computeRunnerTerminationOutcome({ kind: 'uncaughtException' }),
    )).rejects.toBe(shutdownError);
    expect(baseParams.session.close).not.toHaveBeenCalled();
    releasePromptLoop();
    await lifecycle;
  });

  it.each(['complete', 'wait-cancel', 'wait-complete', 'other-question'] as const)('publishes exact turn identity after durable %s acceptance', async outcome => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const waiting = outcome === 'wait-cancel' || outcome === 'wait-complete';
    const cancelled = outcome === 'wait-cancel' || outcome === 'other-question';
    let questionWaitTurnId: string | null = outcome === 'complete' ? null
      : outcome === 'other-question' ? 'other-turn' : 'turn-exact-1';
    Object.assign(baseParams.session, { requiresDurableTurnCompletionMarker: true,
      readQuestionWaitTurnId(this: { sessionId: string }) {
      return this.sessionId === 'session-1' ? questionWaitTurnId : null;
    } });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const notifyDaemonConnectedServiceTurnLifecycleFn = vi.fn<NotifyDaemonConnectedServiceTurnLifecycleFn>(async (input) => ({
      status: 'continue' as const,
      turnCustody: {
        status: 'recorded' as const,
        activeTurnId:
          input.event === 'task_started'
            ? input.turnId ?? null
            : null,
      },
    }));
    const onPersonStoppedTurn = vi.fn();
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      onPersonStoppedTurn,
      opts: {
        ...baseParams.opts,
        startedBy: 'daemon',
      },
      deps: {
        ...baseParams.deps,
        notifyDaemonConnectedServiceTurnLifecycleFn,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-exact-1',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: cancelled ? 'turn-cancelled' : 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-exact-1',
            ...(cancelled ? { cause: 'user' } : {}),
          }));
          // A successor can clear live yield intent before the ordered async
          // transcript projection runs; the original observation stays waiting.
          questionWaitTurnId = null;
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    // The turn that asked and waits was not stopped by the person, so their answer isn't held back.
    expect(onPersonStoppedTurn).toHaveBeenCalledTimes(outcome === 'other-question' ? 1 : 0);

    await vi.waitFor(() => expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenCalledTimes(2));
    expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenNthCalledWith(1, {
      sessionId: 'session-1',
      event: 'task_started',
      turnId: 'turn-exact-1',
    });
    expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenNthCalledWith(2, {
      sessionId: 'session-1',
      event: outcome === 'other-question' ? 'turn_cancelled' : 'assistant_message_end',
      ...(outcome === 'complete' ? { terminalStatus: 'completed' } : {}),
      turnId: 'turn-exact-1',
    });
    expect(vi.mocked(baseParams.session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation.action))
      .toEqual(['begin', waiting ? 'wait' : cancelled ? 'cancel' : 'complete']);
    const transcriptMarkers = vi.mocked(baseParams.session.enqueueAgentMessageCommitted!).mock.calls
      .map(([, body]) => body.type).filter(type => type === 'turn_cancelled' || type === 'task_complete');
    if (waiting) {
      expect(transcriptMarkers).toEqual([]);
    } else {
      expect(transcriptMarkers).toEqual([cancelled ? 'turn_cancelled' : 'task_complete']);
    }
  });

  it.each([true, false])('publishes only with tool activity in a linked Session checkout (tools: %s)', async (hasToolActivity) => {
    const { createRepositoryCheckpointPromptLifecycle } = await vi.importActual<{
      createRepositoryCheckpointPromptLifecycle: CheckpointFactory;
    }>('@/agent/runtime/checkpoints/repositoryCheckpointPromptLifecycle');
    const { rootPath, trackedPath } = createLocalScmRepositoryFixture({
      executable: 'git', repoMode: '.git', prefix: 'native-turn-commit-',
    });
    const cwd = `${rootPath}-linked`;
    onTestFinished(async () => {
      await rm(cwd, { force: true, recursive: true });
      await rm(rootPath, { force: true, recursive: true });
    });
    runScmExecutable(rootPath, 'git', ['worktree', 'add', '-b', 'session-checkout', cwd]);
    const base = createLifecycleParams();
    const turnId = 'turn-native-checkout-commit';
    const runtimeEventListeners = new Set<RuntimeTurnMessageHandler>();
    const emit = (event: AgentSessionRuntimeEventV1): void => {
      for (const listener of runtimeEventListeners) listener(event);
    };
    const scmCommandRunner = createHostScmCommandRunner({ isCurrent: () => true });
    const runtime: SessionLoopLifecycleParams['runtime'] & SessionLoopLifecycleParams['hookRuntime'] = {
      ...base.runtime,
      ...base.hookRuntime,
      subscribeRuntimeEvents(listener) {
        runtimeEventListeners.add(listener);
        return () => { runtimeEventListeners.delete(listener); };
      },
      runScmCommand: scmCommandRunner,
      runScmCheckpointPhase: (request, onCaptured) => runRepositoryCheckpointPhaseHere(request, { scmCommandRunner, onCaptured }),
    };
    await checkpointFactory.withImplementation(createRepositoryCheckpointPromptLifecycle, () =>
      runWithScmAccountScope('native-turn-commit', () => runSessionLoopLifecycle({
        ...base,
        runtime,
        hookRuntime: runtime,
        runtimeDirectory: cwd,
        deps: {
          ...base.deps,
          runPermissionModePromptLoopFn: async ({ checkpointLifecycle }) => {
            await checkpointLifecycle?.onBeforePromptDispatch?.({ messageId: turnId });
            await checkpointLifecycle?.onTurnStarted?.({ messageId: turnId, turnId, sequence: 1 });
            emit(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: base.session.sessionId, turnId, emittedAtMs: 1 }));
            if (hasToolActivity) emit(canonicalRuntimeEvent({
              kind: 'tool-call', sessionId: base.session.sessionId, turnId, emittedAtMs: 2,
              toolCallId: 'native-turn-commit-tool', toolName: 'Bash', input: { command: 'git commit' },
            }));
            await writeFile(join(cwd, trackedPath), 'committed during the native turn\n');
            runScmExecutable(cwd, 'git', ['add', '--', trackedPath]);
            runScmExecutable(cwd, 'git', ['commit', '-m', 'Native turn checkout commit']);
            if (hasToolActivity) emit(canonicalRuntimeEvent({
              kind: 'tool-result', sessionId: base.session.sessionId, turnId, emittedAtMs: 3,
              toolCallId: 'native-turn-commit-tool', isError: false, output: 'Native turn checkout commit',
            }));
            emit(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: base.session.sessionId, turnId, emittedAtMs: 4 }));
          },
        },
      })));
    const completed = vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls
      .map(([mutation]) => mutation).find(mutation => mutation.action === 'complete' && mutation.turnId === turnId);
    expect(completed).toBeDefined();
    expect(completed?.action === 'complete' ? completed.automationLifecycleFacts?.committed : undefined)
      .toBe(hasToolActivity ? true : undefined);
  });

  it('publishes the accepted begin and completion when the daemon has no matching marker', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    Object.assign(baseParams.session, {
      awaitTurnPublication: async () => ({ status: 'accepted' }),
      requiresDurableTurnCompletionMarker: true,
    });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const notifyDaemonConnectedServiceTurnLifecycleFn = vi.fn<NotifyDaemonConnectedServiceTurnLifecycleFn>(async () => ({
      status: 'continue',
      turnCustody: { status: 'ignored_marker_not_updated', activeTurnId: null },
    }));
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: { ...baseParams.opts, startedBy: 'daemon' },
      deps: {
        ...baseParams.deps,
        notifyDaemonConnectedServiceTurnLifecycleFn,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-without-marker',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-without-marker',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(vi.mocked(baseParams.session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation))
      .toEqual([
        expect.objectContaining({ action: 'begin', turnId: 'turn-without-marker' }),
        expect.objectContaining({ action: 'complete', turnId: 'turn-without-marker' }),
      ]);
  });

  it('retains the exact daemon marker without logging a hostile terminal mutation rejection', async () => {
    loggerDebugMock.mockClear();
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const hostileFailure = createRevokedTranscriptFailure(
      'private terminal mutation transcript must not enter logs',
    );
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const session = baseParams.session as unknown as {
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
    };
    session.enqueueSessionTurnMutation.mockImplementation(async (mutation) => {
      if (mutation.action === 'complete') {
        throw hostileFailure;
      }
    });
    let daemonActiveTurnId: string | null = null;
    const notifyDaemonConnectedServiceTurnLifecycleFn = vi.fn<NotifyDaemonConnectedServiceTurnLifecycleFn>(async (input) => {
      daemonActiveTurnId = input.event === 'task_started' ? input.turnId ?? null : null;
      return {
        status: 'continue' as const,
        turnCustody: {
          status: 'recorded' as const,
          activeTurnId: daemonActiveTurnId,
        },
      };
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: { ...baseParams.opts, startedBy: 'daemon' },
      deps: {
        ...baseParams.deps,
        notifyDaemonConnectedServiceTurnLifecycleFn,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-terminal-rejection',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-terminal-rejection',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete',
      turnId: 'turn-terminal-rejection',
    }));
    expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenCalledTimes(1);
    expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      event: 'task_started',
      turnId: 'turn-terminal-rejection',
    });
    expect(daemonActiveTurnId).toBe('turn-terminal-rejection');
    expect(loggerReceivedIdentity(hostileFailure)).toBe(false);
    expect(loggerDebugMock).toHaveBeenCalledWith(
      '[Test] Runtime terminal turn mutation failed',
      {
        error: 'runtime_terminal_turn_mutation_failed',
        action: 'complete',
      },
    );
  });
});

describe('foreground quiet at real ACP prompt delivery', () => {
  it.each(['silent', 'interrupt', 'progress', 'refused', 'ended'] as const)('handles the %s ACP case', async scenario => {
    const registry = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(), pluginIds: [],
      }),
    });
    onTestFinished(() => registry.release());
    const dir = await mkdtemp(join(tmpdir(), 'quiet-acp-'));
    const lifetime = new AbortController();
    onTestFinished(async () => { lifetime.abort(); await rm(dir, { recursive: true, force: true }); });
    const script = writeAcpTestAgentScript({
      dir, fileName: 'quiet-agent.mjs', source: String.raw`
        import { existsSync, watch, writeFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        const dir = process.argv[2];
        const send = payload => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
        let pending;
        let count = 0;
        const watcher = watch(dir, (event, file) => {
          if (event !== 'rename' || pending === undefined || !existsSync(dir + '/' + file)) return;
          if (file === 'speak') {
            send({ method: 'session/update', params: { sessionId: 'provider-session', update: {
              sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'First words' },
            } } });
          } else if (file === 'finish') {
            send({ id: pending, result: { stopReason: 'end_turn' } });
            pending = undefined;
          }
        });
        try {
          for await (const line of createInterface({ input: process.stdin })) {
            const request = JSON.parse(line);
            if (request.method === 'initialize') {
              send({ id: request.id, result: { protocolVersion: 1, agentInfo: { name: 'quiet-fixture', version: '1' }, agentCapabilities: {} } });
            } else if (request.method === 'session/new') {
              send({ id: request.id, result: { sessionId: 'provider-session' } });
            } else if (request.method === 'session/prompt') {
              writeFileSync(dir + '/prompt-' + ++count, '');
              if (process.argv[3] === 'refused') send({ id: request.id, error: { code: -32602, message: 'Refused prompt' } });
              else pending = request.id;
            } else if (request.method === 'session/cancel') {
              const cancelled = pending;
              pending = undefined;
              setTimeout(() => {
                if (cancelled !== undefined) send({ id: cancelled, result: { stopReason: 'cancelled' } });
              }, 50);
            }
          }
        } finally {
          watcher.close();
        }
      `,
    });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const interval = 1_000;
    const commit = vi.mocked(base.session.enqueueAgentMessageCommitted!);
    const session = Object.assign(base.session, {
      getMetadataSnapshot: () => ({ ...createMetadata(), path: dir, tellLeadWhenQuietAfterMs: interval }),
      hasSessionManager: () => true,
      getServerIdentityId: () => 'server-1',
      isForegroundTurnWaitingForPerson: () => false,
      getAgentStateRequestStore: () => null,
    });
    const quiet = () => commit.mock.calls.flatMap(([, body]) => body.type === 'helper-quiet-v1' ? [body] : []);
    const declaration = readAgentCatalogSnapshot().agentDefinitionsById.get('codex');
    if (!declaration?.richDefinition || !declaration.pluginId) throw new Error('Missing Codex Agent declaration');
    const publications = createNativeAgentSessionPublications({
      agentId: declaration.id, session, signal: lifetime.signal,
      isCurrent: () => !lifetime.signal.aborted, supportsInFlightSteer: false,
    });
    const dependencies = {
      pluginId: declaration.pluginId, agentId: declaration.id, signal: lifetime.signal,
      isCurrent: () => !lifetime.signal.aborted,
      systemTools: { resolve: async () => ({ toolId: 'quiet-fixture', launch: { kind: 'binary' as const, executablePath: process.execPath, args: [script, dir, scenario] } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: publications.services.models, modes: publications.services.modes,
    };
    const contextFixture = createAcpSessionRuntimeContextFixture({
      agent: declaration.richDefinition.definition, pluginId: declaration.pluginId,
      publications, session, sessionId: session.sessionId, directory: dir,
      signal: lifetime.signal, services: createUnavailablePluginServices(),
      protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, dependencies) } },
    });
    const opened = await createPublicAcpSession({ kind: 'create', sessionId: session.sessionId, cwd: dir }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'quiet-fixture' }, timeouts: { initializeMs: 5_000, idleMs: 60_000 } },
    }, dependencies);
    if (!opened.cancel) throw new Error('Missing ACP cancellation');
    const runtime = openAgentRuntime(opened, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: contextFixture.context, cwd: dir, connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: opened.cancel.bind(opened) },
      configuration: { declared: false }, compaction: { capability: null },
    }, publications);
    const events: AgentSessionRuntimeEvent[] = [];
    const unsubscribe = runtime.subscribeRuntimeEvents(event => events.push(event));
    let terminate: ((event: RunnerTerminationEvent) => void) | undefined;
    let interrupt: ((inputIds?: readonly string[]) => void | Promise<void>) | null = null;
    const queue = base.permissionModeState.messageQueue;
    const send = (n: number) => queue.pushIsolate({
      text: `Prompt ${n}`, localId: `quiet-input-${n}`, userMessageSeq: n,
    }, { permissionMode: 'default' });
    // The subprocess uses real time. Polling its receipts must leave the fake deadline clock alone.
    const pollWithClockStopped = { interval: 0 };
    const waitForPrompt = (n: number) => expect.poll(async () =>
      await readFile(join(dir, `prompt-${n}`), 'utf8').then(() => true, () => false),
      pollWithClockStopped,
    ).toBe(true);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const running = runSessionLoopLifecycle({
      ...base, session, runtime, hookRuntime: runtime, runtimeDirectory: dir,
      config: { ...base.config, startRuntimeBeforeFirstPrompt: true, lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
      setAbortRequestedCallback: callback => { interrupt = callback; },
      deps: { ...base.deps, registerRunnerTerminationHandlersFn: options => {
        const handlers = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller',
          sessionExitReport: null, exit: () => undefined });
        terminate = handlers.requestTermination;
        return handlers;
      } },
    });
    try {
      send(1);
      await waitForPrompt(1);
      if (scenario === 'refused') {
        await expect.poll(() => runtime.readActiveTurnAdmissionWitness?.(), pollWithClockStopped).toBeNull();
        await vi.advanceTimersByTimeAsync(interval * 2);
        expect(quiet()).toEqual([]);
        return;
      }
      const firstTurn = runtime.readActiveTurnAdmissionWitness?.()?.turnId;
      expect(firstTurn).toBeDefined();
      let expectedTurn = firstTurn;
      expect(events.some(event => event.kind === 'input-accepted' || event.kind === 'turn-start')).toBe(false);
      if (scenario === 'interrupt') {
        await vi.advanceTimersByTimeAsync(interval / 2);
        if (!interrupt) throw new Error('Missing foreground interrupt handler');
        await (interrupt as (ids: readonly string[]) => Promise<void>)(['quiet-input-2']);
        send(2);
        await waitForPrompt(2);
        expectedTurn = runtime.readActiveTurnAdmissionWitness?.()?.turnId;
        expect(expectedTurn).toBeDefined();
        expect(expectedTurn).not.toBe(firstTurn);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-cancelled', turnId: firstTurn }));
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-start', turnId: expectedTurn }));
      } else if (scenario === 'progress') {
        await vi.advanceTimersByTimeAsync(interval / 2);
        await writeFile(join(dir, 'speak'), '');
        await expect.poll(() => events.some(event => event.kind === 'message-delta' && event.text === 'First words'), pollWithClockStopped).toBe(true);
      } else if (scenario === 'ended') {
        await writeFile(join(dir, 'finish'), '');
        await expect.poll(() => events.some(event => event.kind === 'turn-complete'), pollWithClockStopped).toBe(true);
        await vi.advanceTimersByTimeAsync(interval * 2);
        expect(quiet()).toEqual([]);
        return;
      }
      await vi.advanceTimersByTimeAsync(interval - 1);
      expect(quiet()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(quiet()).toEqual([expect.objectContaining({ requester: expect.objectContaining({ requestRef: expectedTurn }),
        quietV1: { elapsedMs: interval } })]);
      await vi.advanceTimersByTimeAsync(interval);
      expect(quiet()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      const activeTurn = runtime.readActiveTurnAdmissionWitness?.()?.turnId;
      try {
        if (activeTurn) {
          await writeFile(join(dir, 'finish'), '');
          await expect.poll(() => events.some(event =>
            event.kind === 'turn-complete' && event.turnId === activeTurn)).toBe(true);
        }
      } finally {
        terminate?.({ kind: 'killSession' });
        await running;
        unsubscribe();
        await contextFixture.dispose();
      }
    }
  });
});

describe('runSessionLoopLifecycle runtime transcript projection', () => {
  afterAll(async () => {
    await pluginReloadController.shutdown({ timeoutMs: 5_000 });
  });

  it.each(['assistant-first', 'reasoning-first', 'two-outputs', 'cancelled', 'repeated-commit', 'session-replay'] as const)(
    'persists one native assistant message after unkeyed streaming and retains the other channel (%s)', async (scenario) => {
    const registry = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(), pluginIds: [],
      }),
    });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const stored = new Map<string, Parameters<NonNullable<typeof base.session.enqueueAgentMessageCommitted>>[1]>();
    const storedOptions = new Map<string, Parameters<NonNullable<typeof base.session.enqueueAgentMessageCommitted>>[2]>();
    const committedSequences = new Map<string, number>();
    vi.mocked(base.session.enqueueAgentMessageCommitted!).mockImplementation(async (_provider, body, options) => {
      if (!options?.localId) throw new Error('A durable transcript row requires its local identity');
      stored.set(options.localId, body);
      storedOptions.set(options.localId, options);
      // Home ACKs assign one sequence to an original; stream updates keep it.
      const committedSequence = committedSequences.get(options.localId) ?? committedSequences.size + 1;
      committedSequences.set(options.localId, committedSequence);
      return { persisted: true, delivered: true, committedSequence };
    });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      (mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
    );
    queue.push({ text: 'Explain the change', localId: 'input-stream', userMessageSeq: 1 }, { permissionMode: 'default' });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let checkpointLocalId: string | undefined;
    // The Agent runtime is the external producer boundary. Host admission, prompt loop,
    // projection, stream writer and durable-message validation remain production code.
    const provider: AgentSessionRuntime = {
      async send(request) {
        const turnId = request.delivery.turnId;
        for (const event of [
          { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
          { kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' },
          { kind: 'message-delta', turnId: request.delivery.turnId, channel: 'reasoning', text: 'Checking the change.' },
          { kind: 'message-delta', turnId: request.delivery.turnId, channel: 'assistant', text: 'The change is complete.' },
          ...(scenario === 'reasoning-first' ? [{ kind: 'transcript-message-committed', turnId,
            messageId: 'native-reasoning-fact', role: 'reasoning', text: 'Checked the change.' }] : []),
          ...(scenario === 'cancelled' ? [] : [{ kind: 'transcript-message-committed', turnId,
            messageId: 'native-assistant-fact', role: 'assistant', text: 'The authoritative change is complete.' }]),
          ...(scenario === 'two-outputs' ? [
            { kind: 'message-delta', turnId, channel: 'assistant', text: 'A second output.' },
            { kind: 'transcript-message-committed', turnId, messageId: 'native-assistant-second', role: 'assistant', text: 'The authoritative change is complete.' },
          ] : []),
          ...(scenario === 'repeated-commit' ? [
            { kind: 'message-delta', turnId, channel: 'assistant', text: 'A distinct unfinished output.' },
            { kind: 'transcript-message-committed', turnId, messageId: 'native-assistant-fact', role: 'assistant', text: 'The authoritative change is complete.' },
          ] : []),
          ...(scenario === 'cancelled' || scenario === 'repeated-commit'
            ? [{ kind: 'turn-cancelled', turnId, cause: 'user' }]
            : [{ kind: 'turn-complete', turnId }]),
          ...(scenario === 'session-replay' ? [
            { kind: 'transcript-message-committed', messageId: 'native-assistant-fact', role: 'assistant', text: 'The authoritative change is complete.' },
          ] : []),
          { kind: 'runtime-ended', cause: 'providerEnded', retryable: false },
        ]) {
          // The real report already had a durable checkpoint before native completion.
          // A fix that only discards an unpersisted draft must not pass this case.
          if ((event.kind === 'transcript-message-committed' || event.kind === 'turn-cancelled') && checkpointLocalId === undefined) {
            await vi.waitFor(() => expect([...stored.values()].some(body => body.type === 'message')).toBe(true), { timeout: 10_000 });
            checkpointLocalId = [...stored].find(([, body]) => body.type === 'message')?.[0];
          }
          listener?.(canonicalRuntimeEvent({ ...event, sessionId: 'session-1', emittedAtMs: 1 }));
        }
        return { status: 'admitted' };
      },
      watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(provider, 'session-1', undefined, undefined, undefined, undefined, undefined,
      { context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
        cwd: '/workspace', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null } });
    try {
      await runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime,
        permissionModeState: { ...base.permissionModeState, messageQueue: queue },
        deps: { ...base.deps, registerRunnerTerminationHandlersFn: (registration) => registerRunnerTerminationHandlers({
          process: registration.process, exit: registration.exit, onTerminate: registration.onTerminate, processLifecycleOwnership: 'caller',
        }) },
      });
      const rows = [...stored.values()];
      expect(rows.filter(body => body.type === 'message')).toEqual([
        { type: 'message', message: scenario === 'cancelled' ? 'The change is complete.' : 'The authoritative change is complete.' },
        ...(scenario === 'two-outputs' ? [{ type: 'message', message: 'The authoritative change is complete.' }] : []),
        ...(scenario === 'repeated-commit' ? [{ type: 'message', message: 'A distinct unfinished output.' }] : []),
      ]);
      expect(rows.filter(body => body.type === 'thinking')).toEqual([
        { type: 'thinking', text: scenario === 'reasoning-first' ? 'Checked the change.' : 'Checking the change.' },
      ]);
      expect(checkpointLocalId).toBeDefined();
      expect(stored.get(checkpointLocalId!)?.type).toBe('message');
      expect(storedOptions.get(checkpointLocalId!)?.meta).toMatchObject({ happierStreamSegmentV1: {
        segmentLocalId: checkpointLocalId,
        segmentState: scenario === 'cancelled' ? 'interrupted' : 'complete',
        ...(scenario === 'cancelled' ? {} : { sourceMessageId: 'native-assistant-fact' }),
      } });
      if (scenario === 'two-outputs') {
        const sourceIds = [...stored].filter(([, body]) => body.type === 'message').map(([localId]) =>
          storedOptions.get(localId)?.meta?.happierStreamSegmentV1);
        expect(sourceIds).toEqual([
          expect.objectContaining({ sourceMessageId: 'native-assistant-fact' }),
          expect.objectContaining({ sourceMessageId: 'native-assistant-second' }),
        ]);
      }
      if (scenario === 'repeated-commit') {
        const unfinished = [...stored].find(([, body]) => body.type === 'message' && body.message === 'A distinct unfinished output.');
        expect(unfinished).toBeDefined();
        expect(storedOptions.get(unfinished![0])?.meta).toMatchObject({ happierStreamSegmentV1: {
          segmentLocalId: unfinished![0], segmentState: 'interrupted',
        } });
      }
      if (scenario !== 'cancelled') {
        const beforeReplay = [...stored.entries()];
        const follow = createHostTerminalTranscriptFollowService({
          signal: new AbortController().signal,
          loadCommittedLocalIdBaseline: (input) => loadCommittedTranscriptLocalIdBaseline({ ...input,
            // Home page transport: these are the envelopes produced from the durable writes above.
            fetchPage: async () => ({ messages: [...stored].map(([localId, body]) => ({ localId,
              meta: buildAcpAgentMessageEnvelope({ provider: 'agent', body, meta: storedOptions.get(localId)?.meta }).meta,
            })), hasMore: false, nextBeforeSeq: null }),
          }),
          followProviderSession: async (_request, consume) => {
            await consume({ kind: 'data', phase: 'initial_replay', fromCursor: null, nextCursor: 'tail', items: [
              { id: 'native-assistant-fact', localId: 'native-assistant-fact', kind: 'agent', timestampMs: 2,
                data: StrictJsonValueSchema.parse(buildAcpAgentMessageEnvelope({ provider: 'agent', body: { type: 'message', message: 'The authoritative change is complete.' } })) },
            ] });
            return { status: 'following', startingCursor: 'tail', subscription: { dispose: async () => undefined } };
          },
          publish: createExternalSessionTerminalFollowProjector({ sessionId: 'session-1', agentId: 'agent',
            projectRuntimeEvent: (event, admission) => projectRuntimeTranscriptEvent({ session: base.session,
              provider: 'agent', event, admission }),
          }),
        });
        try {
          await expect(follow.bindProviderSession({ agentId: 'agent', providerSessionId: 'native-session' }))
            .resolves.toMatchObject({ status: 'following' });
          expect([...stored.entries()]).toEqual(beforeReplay);
        } finally {
          await follow.releaseActiveBindings();
        }
      }
    } finally {
      await registry.release();
    }
  });

  it.each([
    { starterDepth: 0, callerDepth: undefined, workDepth: 0 },
    { starterDepth: 2, callerDepth: undefined, workDepth: 2 },
    { starterDepth: 1, callerDepth: 3, workDepth: 4 },
  ])('publishes host Session caller depth $workDepth through the real prompt loop before daemon admission', async ({ starterDepth, callerDepth, workDepth }) => {
    // The real prompt loop consumes the daemon-applied contribution projection.
    // No executable Agent plugin is needed: the provider boundary below owns delivery.
    const runtimeRegistryLease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(),
        pluginIds: [],
      }),
    });
    try {
      const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        (mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
      );
      queue.push({
        text: 'Do the task', localId: 'input-depth', userMessageSeq: 1,
        ...(callerDepth === undefined ? {} : {
          inputProvenance: { v: 1, kind: 'happierSession', sourceSessionId: 'sender', via: 'mcp', callerDepth },
        }),
      }, { permissionMode: 'default' });
      let eventListener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      const provider: AgentSessionRuntime = {
        async send(request) {
          for (const event of [
            { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
            { kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' },
            { kind: 'turn-complete', turnId: request.delivery.turnId },
            { kind: 'runtime-ended', cause: 'providerEnded', retryable: false },
          ]) eventListener?.(canonicalRuntimeEvent({ ...event, sessionId: 'session-1', emittedAtMs: 1 }));
          return { status: 'admitted' };
        },
        watch(listener) { eventListener = listener; return { dispose() { eventListener = undefined; } }; },
        dispose() {},
      };
      const daemonWitnesses: unknown[] = [];
      const runtime = openAgentRuntime(
        provider, 'session-1', undefined, undefined, undefined, undefined, undefined,
        {
          // Only the session cancellation environment is consumed by this native turn.
          context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
          cwd: '/workspace', connectedAccounts: [],
          capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
          cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        },
        undefined, [], undefined, undefined,
        async (witness) => {
          daemonWitnesses.push(projectAgentRuntimeDaemonServiceTurnWitnessV1(witness));
          return { status: 'admitted' };
        },
      );
      let requestTermination: ((event: RunnerTerminationEvent) => void) | undefined;
      const runPromise = runSessionLoopLifecycle({
        ...base, runtime, hookRuntime: runtime,
        session: Object.assign(base.session, { getWorkDepth: () => starterDepth }),
        permissionModeState: { ...base.permissionModeState, messageQueue: queue },
        deps: {
          ...base.deps,
          registerRunnerTerminationHandlersFn: (registration) => {
            // Use real runtime-ended termination without exiting the test process
            // or writing the real runner's process diagnostic file.
            const handlers = registerRunnerTerminationHandlers({
              process: registration.process,
              exit: registration.exit,
              onTerminate: registration.onTerminate,
              processLifecycleOwnership: 'caller',
            });
            requestTermination = handlers.requestTermination;
            return handlers;
          },
        },
      });
      try {
        await vi.waitFor(() => expect({
          daemonWitnesses,
          transcript: vi.mocked(base.session.enqueueAgentMessageCommitted!).mock.calls,
        }).toEqual({
          daemonWitnesses: [expect.objectContaining({
            workDepth,
            agentStartCaller: { kind: 'session', sessionId: 'session-1', starterDepth, turnDepth: callerDepth === undefined ? 0 : callerDepth + 1 },
          })],
          transcript: [],
        }));
        await runPromise;
      } finally {
        requestTermination?.({ kind: 'killSession' });
        await runPromise;
      }
    } finally {
      await runtimeRegistryLease.release();
    }
  });

  it('terminates the runner when its native runtime ends', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const requestTermination = vi.fn();
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        registerRunnerTerminationHandlersFn: vi.fn(() => ({
          dispose: vi.fn(),
          requestTermination,
          whenTerminated: Promise.resolve({
            event: { kind: 'exit' as const, code: 0 },
            outcome: computeRunnerTerminationOutcome({ kind: 'exit', code: 0 }),
          }),
        })),
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'runtime-ended',
            sessionId: 'session-1',
            emittedAtMs: 1,
            cause: 'providerEnded',
            retryable: false,
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(requestTermination).toHaveBeenCalledOnce();
    expect(requestTermination).toHaveBeenCalledWith({ kind: 'exit', code: 0 });
  });

  it.each([
    { kind: 'runtime-activity-snapshot', refused: false },
    { kind: 'connected-account-identity-observed', refused: false },
    { kind: 'connected-account-identity-observed', refused: true },
  ] as const)(
    'publishes a native $kind observation and forwards connected-account evidence (refused=$refused)', async ({ kind, refused }) => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    let observeNativeEvent!: (event: AgentSessionRuntimeEvent) => void;
    const nativeSession: AgentSessionRuntime = {
      send: vi.fn(async () => ({ status: 'admitted' as const })),
      watch: (listener) => {
        observeNativeEvent = listener;
        return { dispose: () => undefined };
      },
      dispose: vi.fn(),
    };
    const publishHostRuntimeEvent = vi.fn<(event: AgentSessionRuntimeEventV1) => void>();
    const observationWarning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    onTestFinished(() => observationWarning.mockRestore());
    const observeConnectedAccountIdentity = vi.fn(async () => {
      if (refused) throw new Error('PRIVATE_DAEMON_RESPONSE');
    });
    const daemonTurnContributionsBridge = {
      observeConnectedAccountIdentity,
      resolvePrompt: vi.fn(), resolveAgentComposition: vi.fn(), resolveComposerReference: vi.fn(),
      resolveComposerAttachment: vi.fn(), afterComposerAttachmentMessageAccepted: vi.fn(),
      transformAgentContext: vi.fn(), transformSessionInput: vi.fn(), transformAgentRequest: vi.fn(),
    };
    const runtime = openAgentRuntime(
      nativeSession,
      'session-1',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        context: {} as AgentSessionRuntimeContext,
        cwd: '/repo',
        connectedAccounts: [],
        capabilities: {
          open: ['create'],
          delivery: ['newTurn'],
          cancel: false,
        },
        cancellation: { declared: false },
        configuration: { declared: false },
        compaction: { capability: null },
      },
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
    );
    const event = canonicalRuntimeEvent(kind === 'connected-account-identity-observed' ? {
      kind, sessionId: 'session-1', emittedAtMs: 100, observedAtMs: 99,
      service: { pluginId: 'happier.claude', localId: 'claude-subscription' },
      nativeSessionId: 'native-1', providerOrganizationId: 'org-1',
    } : {
      kind: 'runtime-activity-snapshot',
      sessionId: 'session-1',
      emittedAtMs: 1,
      state: 'idle',
      activeCount: 0,
    });

    await runSessionLoopLifecycle({
      ...baseParams,
      runtime,
      hookRuntime: runtime,
      config: {
        ...baseParams.config,
        publishHostRuntimeEvent,
      },
      deps: {
        ...baseParams.deps,
        daemonTurnContributionsBridge,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          observeNativeEvent(event);
          if (kind === 'connected-account-identity-observed') {
            await vi.waitFor(() => expect(observeConnectedAccountIdentity).toHaveBeenCalledOnce());
            if (refused) await vi.waitFor(() => expect(observationWarning).toHaveBeenCalledOnce());
          }
        }),
      },
    });

    expect(publishHostRuntimeEvent).toHaveBeenCalledOnce();
    expect(publishHostRuntimeEvent).toHaveBeenCalledWith(event);
    expect(observeConnectedAccountIdentity.mock.calls).toEqual(
      kind === 'connected-account-identity-observed' ? [[event, { signal: expect.any(AbortSignal) }]] : []);
    expect(observationWarning.mock.calls).toEqual(refused
      ? [['[connected-services] Provider account observation was not accepted by the daemon']] : []);
  });

  it('persists assistant and terminal transcript while ordered connected-account observations await the daemon, then aborts delivery on cleanup', async () => {
    const base = createLifecycleParams({ policyAgentId: 'codex' });
    let listener: RuntimeTurnMessageHandler | undefined;
    vi.mocked(base.runtime.subscribeRuntimeEvents!).mockImplementation(next => {
      listener = next;
      return () => undefined;
    });
    vi.mocked(base.session.enqueueAgentMessageCommitted).mockResolvedValue({
      persisted: true, delivered: true, committedSequence: 7,
    });
    let releaseFirst!: () => void;
    const firstReleased = new Promise<void>(resolve => { releaseFirst = resolve; });
    let releaseSecond!: () => void;
    const secondReleased = new Promise<void>(resolve => { releaseSecond = resolve; });
    let finishLoop!: () => void;
    const loopFinished = new Promise<void>(resolve => { finishLoop = resolve; });
    const started: Array<string | null> = [];
    let secondAborted = false;
    // The daemon transport is outside this runner. Keep transcript, terminal
    // mutation, observation sequencing and loop cancellation owners real.
    const observeConnectedAccountIdentity = vi.fn<NonNullable<DaemonAgentRuntimeTurnContributionsBridge['observeConnectedAccountIdentity']>>(
      async (observation, options) => {
        started.push(observation.providerOrganizationId);
        if (observation.providerOrganizationId === 'org-a') await firstReleased;
        else await new Promise<void>((resolve, reject) => {
          void secondReleased.then(resolve);
          const abort = () => { secondAborted = true; reject(options?.signal?.reason); };
          if (options?.signal?.aborted) abort();
          else options?.signal?.addEventListener('abort', abort, { once: true });
        });
      },
    );
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    onTestFinished(() => warning.mockRestore());
    const bridge: DaemonAgentRuntimeTurnContributionsBridge = {
      observeConnectedAccountIdentity,
      resolvePrompt: vi.fn(), resolveAgentComposition: vi.fn(), resolveComposerReference: vi.fn(),
      resolveComposerAttachment: vi.fn(), afterComposerAttachmentMessageAccepted: vi.fn(),
      transformAgentContext: vi.fn(), transformSessionInput: vi.fn(), transformAgentRequest: vi.fn(),
    };
    const running = runSessionLoopLifecycle({
      ...base,
      deps: {
        ...base.deps,
        daemonTurnContributionsBridge: bridge,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          listener?.(canonicalRuntimeEvent({ kind: 'turn-start',
            sessionId: 'session-1', emittedAtMs: 98, turnId: 'observation-turn', startedBy: 'host' }));
          for (const [index, providerOrganizationId] of ['org-a', 'org-b'].entries()) {
            listener?.(canonicalRuntimeEvent({ kind: 'connected-account-identity-observed',
              sessionId: 'session-1', emittedAtMs: 100 + index, observedAtMs: 99 + index,
              service: { pluginId: 'happier.claude', localId: 'claude-subscription' },
              nativeSessionId: 'native-1', providerOrganizationId }));
          }
          listener?.(canonicalRuntimeEvent({ kind: 'transcript-message-committed',
            sessionId: 'session-1', emittedAtMs: 102, turnId: 'observation-turn', messageId: 'assistant-during-observation',
            role: 'assistant', text: 'The answer remains available.' }));
          listener?.(canonicalRuntimeEvent({ kind: 'turn-complete',
            sessionId: 'session-1', emittedAtMs: 103, turnId: 'observation-turn' }));
          await loopFinished;
        }),
      },
    });
    try {
      await vi.waitFor(() => expect(observeConnectedAccountIdentity).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(base.session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        'codex', { type: 'message', message: 'The answer remains available.' },
        expect.objectContaining({ localId: 'assistant-during-observation' }),
      ));
      await vi.waitFor(() => expect(base.session.enqueueSessionTurnMutation).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'complete', turnId: 'observation-turn' }),
      ));
      expect(started).toEqual(['org-a']);
      releaseFirst();
      await vi.waitFor(() => expect(started).toEqual(['org-a', 'org-b']));
      finishLoop();
      await running;
      expect(secondAborted).toBe(true);
      expect(warning).not.toHaveBeenCalled();
    } finally {
      releaseFirst();
      releaseSecond();
      finishLoop();
      await running;
    }
  });

  it('fans strict agent-session lifecycle classes into Host Events without coupling producer success', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const publishHostRuntimeEvent = vi.fn<(event: AgentSessionRuntimeEventV1) => void>(() => {
      throw new Error('Host Event listener failure');
    });
    const events = [
      canonicalRuntimeEvent({
        kind: 'turn-complete',
        sessionId: 'session-1',
        emittedAtMs: 1,
        turnId: 'turn-1',
      }),
      canonicalRuntimeEvent({
        kind: 'runtime-ended',
        sessionId: 'session-1',
        emittedAtMs: 2,
        cause: 'providerEnded',
        retryable: false,
      }),
      canonicalRuntimeEvent({
        kind: 'runtime-activity-snapshot',
        sessionId: 'session-1',
        emittedAtMs: 3,
        state: 'idle',
        activeCount: 0,
      }),
    ] as const;
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        publishHostRuntimeEvent,
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          for (const event of events) runtimeEventHandler?.(event);
        }),
      },
    };

    await expect(runSessionLoopLifecycle(params)).resolves.toBeUndefined();

    expect(publishHostRuntimeEvent.mock.calls.map(([event]) => event)).toEqual(events);
  });

  it('fails closed before provider effects when required runtime event subscription rejects', async () => {
    loggerDebugMock.mockClear();
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const hostileFailure = createRevokedTranscriptFailure(
      'private runtime subscription transcript must not enter logs',
    );
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn(() => {
      throw hostileFailure;
    });
    const runPermissionModePromptLoopFn = vi.fn(async () => undefined);
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn,
      },
    };

    await expect(runSessionLoopLifecycle(params)).rejects.toMatchObject({
      code: 'runtime_event_subscription_required',
    });

    expect(loggerReceivedIdentity(hostileFailure)).toBe(false);
    expect(runPermissionModePromptLoopFn).not.toHaveBeenCalled();
    expect(baseParams.deps.cleanupBackendRunResourcesFn).toHaveBeenCalledOnce();
  });

  it.each(['native', 'http'] as const)('settles a %s Browser tool when the real host Stop cancels its containing turn', async entrypoint => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(), pluginIds: [],
      }),
    });
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
    );
    queue.push({ text: 'Open the browser', localId: 'browser-input', userMessageSeq: 1 }, { permissionMode: 'yolo' });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const provider: AgentSessionRuntime = {
      async send(request) {
        for (const event of [
          { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
          { kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' },
        ]) listener?.(canonicalRuntimeEvent({ ...event, sessionId: 'session-1', emittedAtMs: 1 }));
        return { status: 'admitted' };
      },
      watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtimeLifetime = new AbortController();
    const runtime = openAgentRuntime(provider, 'session-1', undefined, undefined, undefined, openedInPermission('yolo'), undefined, {
      context: { signal: runtimeLifetime.signal } as AgentSessionRuntimeContext,
      cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: async ({ turnId }) => {
        listener?.(canonicalRuntimeEvent({ kind: 'turn-cancelled', sessionId: 'session-1', emittedAtMs: 2, turnId, cause: 'user' }));
        return { status: 'requested', turnId };
      } },
      configuration: { declared: false }, compaction: { capability: null },
    });
    const abortTurn: { current?: (() => void | Promise<void>) | null } = {};
    let readTurnSignal: (() => AbortSignal) | undefined;
    const rpc = new RpcHandlerManager({ scopePrefix: 'session-1', encryptionMode: 'plain' });
    const session = Object.assign(base.session, {
      rpcHandlerManager: rpc,
      getServerBinding: () => ({ serverId: 'browser_home', serverUrl: 'https://browser-home.example.test' }),
      getWorkDepth: () => 0,
      getHostTurnWorkDepth: (turnId: string) => {
        const witness = runtime.readActiveTurnAdmissionWitness?.();
        return witness?.turnId === turnId ? witness?.agentStartCaller?.turnDepth : undefined;
      },
      getPermissionMode: () => 'yolo' as const,
      getActiveTurnPermissionWitness: () => runtime.readActiveTurnPermissionWitness?.(),
      getActiveTurnAdmissionWitness: () => runtime.readActiveTurnAdmissionWitness?.() ?? null,
      getHostTurnAbortSignal: () => readTurnSignal?.() ?? null,
      getRuntimeLifetimeSignal: () => runtimeLifetime.signal,
      getServerFeaturesSnapshot: () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({
        features: { browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true } } },
      }) }),
    });
    registerHappierSessionAgentToolRpc(session, {
      sessionCredentials: { token: 'browser-fixture', encryption: null }, accountSettings: accountSettingsParse({
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'browser.view.open': ['agent'] } },
      }),
      pluginRuntimeRegistryLease: lease,
    });
    let enter!: (operation: unknown) => void;
    let release!: () => void;
    const entered = new Promise<unknown>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    // The daemon is outside this Session process: it holds the Action until the test ends. All MCP and Action owners remain real.
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId: 'session-1', agentStartPolicy: accountSettingsParse({}),
      execute: async operation => {
        enter(operation);
        await released;
        return { ok: false, errorCode: 'fixture_retired', error: 'fixture_retired' };
      } });
    let terminate: ((event: RunnerTerminationEvent) => void) | undefined;
    const running = runSessionLoopLifecycle({
      ...base, session, runtime, hookRuntime: runtime,
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      setAbortRequestedCallback: (callback, signalReader?: () => AbortSignal) => {
        abortTurn.current = callback; readTurnSignal = signalReader;
      },
      deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
        const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller', sessionExitReport: null,
          exit: () => undefined });
        terminate = handlers.requestTermination;
        return handlers;
      } },
    });
    let pending: Promise<unknown> | undefined;
    let mcpServer: Awaited<ReturnType<typeof startHappyServer>> | undefined;
    let mcpClient: Client | undefined;
    try {
      await vi.waitFor(() => expect(runtime.readActiveTurnPermissionWitness?.()).not.toBeNull());
      const args = { actionId: 'browser.view.open', input: {
          kind: 'openView', commandId: 'stop-open', browserSessionId: 'session-1', viewId: 'view', platform: 'web',
          target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' },
      } };
      const turnId = runtime.readActiveTurnPermissionWitness?.()?.turnId;
      expect(turnId).toBeDefined();
      listener?.(canonicalRuntimeEvent({ kind: 'tool-call', sessionId: 'session-1', emittedAtMs: 1,
        turnId, toolCallId: 'browser-stop-tool', toolName: 'action_execute', input: args }));
      await vi.waitFor(() => expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ type: 'tool-call', callId: 'browser-stop-tool' }), expect.anything(),
      ));
      if (entrypoint === 'native') {
        pending = rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
          toolName: 'action_execute', toolCallId: 'browser-stop-tool', args,
        });
      } else {
        mcpServer = await startHappyServer(session, {
          sessionCredentials: { token: 'browser-fixture', encryption: null }, accountSettings: accountSettingsParse({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'browser.view.open': ['agent'] } },
          }),
          pluginRuntimeRegistryLease: lease,
        });
        mcpClient = new Client({ name: 'host-stop-browser', version: '1.0.0' });
        await mcpClient.connect(sessionMcpTestTransport(mcpServer));
        pending = mcpClient.callTool({ name: 'action_execute', arguments: args });
      }
      const operation = await Promise.race([entered, pending.then(result => { throw new Error(`Tool ended before daemon dispatch: ${JSON.stringify(result)}`); })]);
      expect(operation).toMatchObject({ actionId: 'browser.view.open', input: args.input });
      await abortTurn.current?.();
      // The daemon has not answered: only the stopped turn can settle the tool.
      if (entrypoint === 'native') await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      else await expect(pending).resolves.toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('cancelled') }] });
      await vi.waitFor(() => expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ type: 'tool-result', callId: 'browser-stop-tool', isError: true,
          output: expect.objectContaining({ status: 'cancelled' }) }), expect.anything(),
      ));
      expect(runtimeLifetime.signal.aborted).toBe(false);
    } finally {
      release(); terminate?.({ kind: 'killSession' }); await pending?.catch(() => undefined); await running;
      await mcpClient?.close(); mcpServer?.stop(); await daemon.close();
      vi.restoreAllMocks(); await lease.release();
      vi.unstubAllEnvs();
    }
  });

  it.each(['failed', 'pending'] as const)('physically stops the native turn while permission persistence is %s', async persistence => {
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const session = base.session;
    const rpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
    Object.assign(session, { rpcHandlerManager: rpc });
    const permission = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Stop persistence]' });
    let failWrites = false;
    let releaseWrite!: () => void;
    const writeReleased = new Promise<void>(resolve => { releaseWrite = resolve; });
    const updateAgentState = session.updateAgentState.bind(session);
    // Session persistence is the boundary; the permission handler, store and coordinator stay real.
    const writer = vi.spyOn(session, 'updateAgentState').mockImplementation(async updater => {
      if (failWrites) {
        if (persistence === 'pending') await writeReleased;
        else throw new Error('private-stop-permission-write-payload');
      }
      await updateAgentState(updater);
    });
    let pending: Promise<unknown> | undefined;
    const childScope = createRunScopedExecutionPermissionHandler({
      runId: 'independent-child', controllerOccurrenceId: 'child-controller', handler: permission,
    });
    const childRequestId = buildRunScopedExecutionPermissionRequestId({
      runId: 'independent-child', controllerOccurrenceId: 'child-controller', providerRequestId: 'child-question',
    });
    let childPending: Promise<unknown> | undefined;
    let childSettled = false;
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
    );
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const provider: AgentSessionRuntime = {
      async send() { return { status: 'admitted' }; },
      watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const cancelProvider = vi.fn();
    const declaration = readAgentCatalogSnapshot().agentDefinitionsById.get('codex');
    if (!declaration?.richDefinition || !declaration.pluginId) throw new Error('Missing Codex Agent declaration');
    const runtimeScope = new AbortController();
    const services = createUnavailablePluginServices();
    const contextFixture = createAcpSessionRuntimeContextFixture({
      agent: declaration.richDefinition.definition, pluginId: declaration.pluginId,
      sessionId: session.sessionId, directory: '/workspace', signal: runtimeScope.signal,
      session, permissionHandler: permission, services,
      protocols: createPublicAcpRuntimeProtocols({ pluginId: declaration.pluginId, agentId: declaration.id,
        signal: runtimeScope.signal, isCurrent: () => !runtimeScope.signal.aborted, services }),
    });
    onTestFinished(async () => { runtimeScope.abort(); await contextFixture.dispose(); });
    const runtime = openAgentRuntime(provider, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: contextFixture.context, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: async ({ turnId }) => {
        cancelProvider(turnId);
        listener?.(canonicalRuntimeEvent({ kind: 'turn-cancelled', sessionId: session.sessionId, emittedAtMs: 2, turnId, cause: 'user' }));
        return { status: 'requested', turnId };
      } },
      configuration: { declared: false }, compaction: { capability: null },
    });
    let readTurnSignal: (() => AbortSignal) | undefined;
    let terminate: ((event: RunnerTerminationEvent) => void) | undefined;
    const info = vi.spyOn(logger, 'infoFile');
    const running = runSessionLoopLifecycle({
      ...base, session, permissionHandler: permission, runtime, hookRuntime: runtime,
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      setAbortRequestedCallback: (_callback, signalReader) => { readTurnSignal = signalReader; },
      deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
        const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller', sessionExitReport: null,
          exit: () => undefined });
        terminate = handlers.requestTermination;
        return handlers;
      } },
    });
    try {
      await vi.waitFor(() => expect(listener).toBeTypeOf('function'));
      // A native provider can start a turn independently of the host input queue.
      listener?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: session.sessionId,
        emittedAtMs: 1, turnId: 'stop-provider-turn', startedBy: 'provider' }));
      pending = permission.handleToolCall('stop-pending', 'AskUserQuestion', { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] }, {
        turnId: 'stop-provider-turn', lifetime: 'occurrence', origin: 'host_occurrence_question',
      });
      void pending.catch(() => undefined);
      await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.requests?.['stop-pending']).toBeDefined());
      const signal = readTurnSignal?.();
      expect(signal).toBeDefined();
      failWrites = true;
      const stopping = rpc.invokeLocal('abort', {});
      void stopping.catch(() => undefined);
      try {
        // Persistence may remain unavailable indefinitely. Stop must reach the
        // native cancellation boundary before that write completes.
        await vi.waitFor(() => expect(cancelProvider).toHaveBeenCalledOnce());
        expect(signal?.aborted).toBe(true);
      } finally {
        releaseWrite();
        await stopping;
      }
      expect(signal?.aborted).toBe(true);
      expect(cancelProvider).toHaveBeenCalledOnce();
      if (persistence === 'failed') {
        expect(session.getAgentStateSnapshot()?.requests?.['stop-pending']).toBeDefined();
        expect(info).toHaveBeenCalledWith(expect.any(String), { error: 'permission_reset_failed' });
        logger.flushSync();
        const log = await readFile(logger.getLogPath(), 'utf8');
        expect(log).toContain('permission_reset_failed');
        expect(log).not.toContain('private-stop-permission-write-payload');
      } else {
        expect(session.getAgentStateSnapshot()?.requests?.['stop-pending']).toBeUndefined();
      }

      failWrites = false;
      listener?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: session.sessionId,
        emittedAtMs: 3, turnId: 'successor-foreground-turn', startedBy: 'provider' }));
      // This Run shares the Session permission owner, but its provider continues
      // independently of foreground Stop and owns its own prompt disposal.
      childPending = childScope.handler.handleToolCall('child-question', 'AskUserQuestion', {
        questions: [{ question: 'Continue the independent Run?', options: [{ label: 'Yes' }] }],
      }, { lifetime: 'occurrence', origin: 'host_occurrence_question' });
      void childPending.then(() => { childSettled = true; }, () => { childSettled = true; });
      await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.requests?.[childRequestId]).toBeDefined());
      // A saved foreground prompt has no local coordinator waiter after restart.
      await session.updateAgentState(state => ({ ...state, requests: { ...state.requests,
        'saved-foreground': { tool: 'Write', arguments: { path: '/workspace/saved' }, createdAt: 1, kind: 'permission' },
      } }));
      await rpc.invokeLocal('abort', {});
      expect(cancelProvider).toHaveBeenCalledTimes(2);
      expect(session.getAgentStateSnapshot()?.requests?.['stop-pending']).toBeUndefined();
      expect(session.getAgentStateSnapshot()?.requests?.['saved-foreground']).toBeUndefined();
      expect(session.getAgentStateSnapshot()?.requests?.[childRequestId]).toBeDefined();
      expect(childSettled).toBe(false);
      await childScope.dispose('Independent Run stopped');
      await expect(childPending).rejects.toThrow();
      expect(session.getAgentStateSnapshot()?.requests?.[childRequestId]).toBeUndefined();
      expect(session.getAgentStateSnapshot()?.completedRequests?.[childRequestId]).toMatchObject({ status: 'canceled' });
    } finally {
      releaseWrite();
      failWrites = false;
      await childScope.dispose('Test cleanup');
      await childPending?.catch(() => undefined);
      await permission.reset();
      terminate?.({ kind: 'killSession' });
      await running;
      await pending?.catch(() => undefined);
      writer.mockRestore(); info.mockRestore();
    }
  });

  it.each([
    { acknowledgement: 'lost', errorCode: 'cursor_cloud_cancel_unconfirmed' },
    { acknowledgement: 'refused', errorCode: 'provider_endpoint_auth_required' },
    { acknowledgement: 'accepted', errorCode: null },
    { acknowledgement: 'observerRetirement', errorCode: null },
    { acknowledgement: 'observerStop', errorCode: null },
  ] as const)('keeps Cursor Cloud Abort and observer retirement distinct ($acknowledgement)', async ({ acknowledgement, errorCode }) => {
    const plugin = await createPluginTestkit({ manifest: CURSOR_PLUGIN.manifest, module: { activate: CURSOR_PLUGIN.activate } });
    onTestFinished(() => plugin.dispose());
    const factory = plugin.registration('agents', 'cursor')?.factory;
    const agent = readAgentCatalogSnapshot().agentDefinitionsById.get('cursor')?.richDefinition?.definition;
    if (!factory || !agent) throw new Error('Missing registered Cursor Agent runtime');

    const promptLoop = createDeferred();
    const streamStarted = createDeferred();
    const terminalFrame = createDeferred();
    const base = createLifecycleParams({ policyAgentId: agent.id, runPermissionModePromptLoopFn: () => promptLoop.promise });
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    let stop: (() => Promise<void>) | undefined;
    const { session } = base;
    const rpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
    Object.assign(session, { rpcHandlerManager: rpc });
    const pluginId = CURSOR_PLUGIN.manifest.id;
    const lifetime = new AbortController();
    const vendorAgentId = 'bc-00000000-0000-0000-0000-000000000001';
    const vendorRunPath = `/v1/agents/${vendorAgentId}/runs/run-one`;
    const encode = new TextEncoder();
    const cancelRequests: string[] = [];
    const unavailable = createUnavailablePluginServices();
    // HTTPS/SSE is the vendor boundary. Activation, the native bridge and Abort RPC stay real.
    const services = { ...unavailable, connectedAccounts: {
      ...unavailable.connectedAccounts,
      getBinding: async () => null,
      materialize: async () => ({ kind: 'httpHeaders' as const, headers: { Authorization: 'Bearer fixture' } }),
    }, http: {
      ...unavailable.http,
      async request(request: Parameters<typeof unavailable.http.request>[0]) {
        const path = new URL(request.url).pathname;
        let body: unknown;
        let status = 200;
        if (request.method === 'POST' && path === vendorRunPath + '/cancel') {
          cancelRequests.push(path);
          if (acknowledgement === 'lost') throw new Error('Inert transport lost the acknowledgement');
          if (acknowledgement === 'refused') status = 403;
          body = { id: 'run-one' };
        } else if (path === '/v1/environments/saved-one') {
          body = { id: 'saved-one', name: 'Named environment' };
        } else if (path === '/v1/agents' && request.method === 'POST') {
          body = { agent: { id: vendorAgentId }, run: { id: 'run-one', agentId: vendorAgentId, status: 'CREATING' } };
        } else if (path === `/v1/agents/${vendorAgentId}/usage`) {
          body = { runs: [] };
        } else {
          throw new Error(`Unexpected vendor request ${request.method} ${path}`);
        }
        return { status, finalUrl: request.url, headers: {}, body: encode.encode(JSON.stringify(body)) };
      },
      async requestStream(request: Parameters<typeof unavailable.http.requestStream>[0]) {
        expect(new URL(request.url).pathname).toBe(vendorRunPath + '/stream');
        const frame = (type: string, status: string) => encode.encode(
          `event: ${type}\ndata: ${JSON.stringify({ runId: 'run-one', status })}\n\n`,
        );
        async function* chunks() {
          yield frame('status', 'RUNNING');
          streamStarted.resolve();
          await terminalFrame.promise;
          yield frame('result', acknowledgement === 'accepted' ? 'CANCELLED' : 'FINISHED');
        }
        return { status: 200, finalUrl: request.url, headers: { 'content-type': 'text/event-stream' }, chunks: chunks(), async dispose() {} };
      },
    } };
    const protocols = createPublicAcpRuntimeProtocols({ pluginId, agentId: agent.id, signal: lifetime.signal,
      isCurrent: () => !lifetime.signal.aborted, services });
    const contextFixture = createAcpSessionRuntimeContextFixture({ agent, pluginId, sessionId: session.sessionId,
      directory: base.runtimeDirectory, signal: lifetime.signal, session, services, protocols });
    onTestFinished(async () => { lifetime.abort(); await contextFixture.dispose(); });
    const cursor = await factory({ plugin: { id: pluginId, version: CURSOR_PLUGIN.manifest.version }, agent: { id: agent.id }, signal: lifetime.signal });
    const descriptor = cursor.sessions?.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'saved-one' } });
    if (!cursor.sessions || !descriptor) throw new Error('Cursor Cloud placement was not admitted');
    const provider = await cursor.sessions.open({ kind: 'create', sessionId: session.sessionId,
      cwd: base.runtimeDirectory, runtimeDescriptorV1: descriptor }, contextFixture.context);
    if (acknowledgement === 'observerRetirement') {
      const capabilities = readAgentSessionCapabilities(agent);
      if (!capabilities) throw new Error('Missing declared Cursor Session capabilities');
      createNativeAgentSessionInteractionOperations({ session: provider, sessionId: session.sessionId,
        cwd: base.runtimeDirectory, context: contextFixture.context, capabilities });
    }
    if (!provider.cancel) throw new Error('Cursor Cloud did not open a cancellable runtime');
    const runtime = openAgentRuntime(provider, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: contextFixture.context, cwd: base.runtimeDirectory, connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: provider.cancel.bind(provider) },
      configuration: { declared: false }, compaction: { capability: null },
    }, undefined, [], undefined, undefined, async () => ({ status: 'admitted' }));
    const running = runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime,
      config: { ...base.config, onRuntimeStopReady: value => { stop = value; } },
      deps: {
        ...base.deps,
        registerRunnerTerminationHandlersFn(input) {
          termination = registerRunnerTerminationHandlers({
            ...input, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined,
          });
          return termination;
        },
      },
    });
    let delivery: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(rpc.hasHandler('abort')).toBe(true));
      const turnId = 'cursor-cloud-abort-turn';
      delivery = runtime.sendTurnPrompt('Start the Cursor Cloud turn', { localId: 'cursor-cloud-abort-input', turnId });
      await Promise.race([streamStarted.promise, delivery.then(() => { throw new Error('Cursor Cloud ended before opening SSE'); })]);
      if (acknowledgement === 'observerRetirement') {
        termination!.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
        await termination!.whenTerminated;
        expect(cancelRequests).toEqual([]);
        return;
      }
      if (acknowledgement === 'observerStop') {
        await stop!();
        expect(cancelRequests).toEqual([]);
        return;
      }
      const abort = rpc.invokeLocal('abort', {});
      if (errorCode) await expect(abort).rejects.toMatchObject({ rpcErrorCode: errorCode });
      else await expect(abort).resolves.toBeUndefined();
      expect(cancelRequests).toEqual([vendorRunPath + '/cancel']);
      const mutations = () => vi.mocked(session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation.action);
      expect(mutations()).toEqual(['begin']);
      terminalFrame.resolve();
      await delivery;
      await vi.waitFor(() => expect(mutations()).toEqual(['begin', errorCode ? 'complete' : 'cancel']));
    } finally {
      terminalFrame.resolve();
      await delivery?.catch(() => undefined);
      promptLoop.resolve();
      await running;
    }
  });

  it('does not log a hostile runtime cancellation rejection', async () => {
    loggerDebugMock.mockClear();
    const info = vi.spyOn(logger, 'infoFile');
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const hostileFailure = createRevokedTranscriptFailure(
      'private cancellation transcript must not enter logs',
    );
    let abortRequested: (() => void | Promise<void>) | null = null;
    const runtime = baseParams.runtime as unknown as {
      cancelTurn: ReturnType<typeof vi.fn>;
    };
    runtime.cancelTurn.mockRejectedValue(hostileFailure);
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      setAbortRequestedCallback: (callback) => {
        abortRequested = callback;
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          await expect(abortRequested?.()).rejects.toMatchObject({ rpcErrorCode: 'runtime_cancel_failed' });
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(loggerReceivedIdentity(hostileFailure)).toBe(false);
    expect(info).toHaveBeenCalledWith(
      expect.any(String),
      { error: 'runtime_cancel_failed' },
    );
    expect(info.mock.calls.some(call => call.includes(hostileFailure))).toBe(false);
    info.mockRestore();
  });

  it.each([
    { stopPath: 'killSession', stopIntent: true, nativeCancelled: false },
    { stopPath: 'signal', stopIntent: true, nativeCancelled: false },
    { stopPath: 'signal', stopIntent: true, nativeCancelled: true },
    { stopPath: 'signal', stopIntent: false, nativeCancelled: false },
  ])('retains Discussion preface reply custody when person Stop disposes an in-flight tool ($stopPath, explicit=$stopIntent, native=$nativeCancelled)', async ({ stopPath, stopIntent, nativeCancelled }) => {
    const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const session = base.session;
    const partial = 'I will write the answer directly in the Discussion reply.';
    const turnId = 'discussion-stopped-during-tool';
    const requestLocalId = 'discussion-follow-stopped-question';
    Object.assign(session, {
      getLastObservedMessageSeq: () => 43,
      getCommittedUserMessageSeq: (localId: string) => localId === requestLocalId ? 40 : null,
      enqueueAgentMessageCommitted: vi.fn<NonNullable<SessionLoopLifecycleParams['session']['enqueueAgentMessageCommitted']>>(async (_provider, body) => ({
        persisted: true, delivered: true, committedSequence: body.type === 'message' ? 42 : 43,
      })),
    });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let acceptedTurnId = turnId;
    const provider: AgentSessionRuntime = {
      async send(request) {
        acceptedTurnId = request.delivery.turnId;
        for (const event of [
          { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
          { kind: 'turn-start', turnId: acceptedTurnId, startedBy: 'host' },
          { kind: 'message-delta', turnId: acceptedTurnId, channel: 'assistant', messageId: 'preface', text: partial },
          { kind: 'tool-call', turnId: acceptedTurnId, toolCallId: 'reply-in-flight', toolName: 'discussion_reply', input: {} },
        ]) listener?.(canonicalRuntimeEvent({ ...event, sessionId: session.sessionId, emittedAtMs: 1 }));
        return { status: 'admitted' };
      },
      watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
      async dispose() {
        // Codex retires its native subscribers before disposing app-server.
        // Its raw native interruption is not observable by the host afterward.
        listener = undefined;
      },
    };
    const declaration = readAgentCatalogSnapshot().agentDefinitionsById.get('codex');
    if (!declaration?.richDefinition || !declaration.pluginId) throw new Error('Missing Codex Agent declaration');
    const runtimeScope = new AbortController();
    const services = createUnavailablePluginServices();
    const contextFixture = createAcpSessionRuntimeContextFixture({
      agent: declaration.richDefinition.definition, pluginId: declaration.pluginId, sessionId: session.sessionId,
      directory: '/workspace', signal: runtimeScope.signal, session, services,
      protocols: createPublicAcpRuntimeProtocols({ pluginId: declaration.pluginId, agentId: declaration.id,
        signal: runtimeScope.signal, isCurrent: () => !runtimeScope.signal.aborted, services }),
    });
    onTestFinished(async () => { runtimeScope.abort(); await contextFixture.dispose(); });
    const runtime = openAgentRuntime(provider, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: contextFixture.context, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: async ({ turnId }) => {
        if (nativeCancelled) listener?.(canonicalRuntimeEvent({ kind: 'turn-cancelled', sessionId: session.sessionId,
          turnId, emittedAtMs: 2, cause: 'user' }));
        return { status: 'requested', turnId };
      } },
      configuration: { declared: false }, compaction: { capability: null },
    });
    let stop: (() => Promise<void>) | undefined;
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    const running = runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime,
      config: { ...base.config, startRuntimeBeforeFirstPrompt: true, onRuntimeStopReady: value => { stop = value; } },
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      deps: { ...base.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        registerRunnerTerminationHandlersFn: options => {
          termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined });
          return termination;
        } },
    });
    try {
      await vi.waitFor(() => { expect(listener).toBeTypeOf('function'); expect(stop).toBeTypeOf('function'); });
      // The native owner starts the already-admitted turn; protected Pending
      // readmission is exercised by its separate HTTP composition.
      await runtime.sendTurnPrompt('Answer this Discussion question', { localId: requestLocalId, turnId, userMessageSeq: 40,
        discussionAddressing: { discussionId: 'discussion-1', messageId: 'question-1', throughSeq: 1, participantSessionId: session.sessionId },
      });
      await vi.waitFor(() => expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        'codex', expect.objectContaining({ type: 'tool-call', callId: 'reply-in-flight' }), expect.anything()));
      if (!stop || !termination) throw new Error('Stop controls were not registered');
      const stoppedMetadata = writeSessionExplicitStopV1ToMetadata(createMetadata(), {
        v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: Date.now(),
      });
      if (stopIntent) Object.assign(session, { getMetadataSnapshot: () => stoppedMetadata });
      if (stopPath === 'killSession') await stop();
      else { termination.requestTermination({ kind: 'signal', signal: 'SIGTERM' }); await termination.whenTerminated; }
      await running;
      const commits = vi.mocked(session.enqueueAgentMessageCommitted!).mock.calls;
      expect(commits.filter(([, body]) => body.type === 'turn_cancelled')).toHaveLength(stopIntent ? 1 : 0);
      const rows = new Map(commits.map(([, body, options]) => [options.localId, body]));
      expect([...rows.values()].filter(body => body.type === 'message' && body.message === partial)).toHaveLength(1);
      const mutations = vi.mocked(session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation);
      expect(mutations.filter(mutation => mutation.action === 'cancel')).toEqual(stopIntent ? [
        expect.objectContaining({ turnId: acceptedTurnId }),
      ] : []);
      if (stopIntent) expect(mutations.some(mutation => mutation.action === 'append_transcript_anchors'
        && mutation.turnId === acceptedTurnId && mutation.transcriptAnchors.finalAssistantMessageSeq === 42)).toBe(true);
      expect(mutations.filter(mutation => mutation.action === 'complete' || mutation.action === 'fail')).toEqual([]);
    } finally {
      termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
      await running.catch(() => undefined);
    }
  });

  it.each(['no-partial', 'streamed-partial', 'undelivered-partial', 'committed-partial'] as const)('publishes the available partial reply with the first cancellation (%s)', async partial => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    // The provider and acknowledged transcript transport are the boundaries;
    // Stop, ordered transcript projection and terminal mutation stay real.
    const partialSeq = 42;
    Object.assign(baseParams.session, {
      getLastObservedMessageSeq: () => partial === 'no-partial' ? 40 : partialSeq,
      getCommittedUserMessageSeq: (localId: string) => localId === 'original-addressed-question' ? 40 : null,
      enqueueAgentMessageCommitted: vi.fn<NonNullable<SessionLoopLifecycleParams['session']['enqueueAgentMessageCommitted']>>(async (_provider, body) => ({
        persisted: true as const, delivered: !(body.type === 'message' && partial === 'undelivered-partial'),
        committedSequence: body.type === 'message' ? partialSeq : partialSeq + 1,
      })),
    });
    let abortRequested: (() => void | Promise<void>) | null = null;
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
      cancelTurn: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    runtime.cancelTurn.mockImplementation(async () => {
      runtimeEventHandler?.(canonicalRuntimeEvent({
        kind: 'turn-cancelled',
        sessionId: 'session-1',
        emittedAtMs: 2,
        turnId: 'turn-1',
        agentTurnId: 'agent-turn-1',
        cause: 'user',
      }));
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      setAbortRequestedCallback: (callback) => {
        abortRequested = callback;
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-1',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'input-accepted', sessionId: 'session-1', emittedAtMs: 1,
            inputIds: ['original-addressed-question'], delivery: { kind: 'newTurn', turnId: 'turn-1' },
          }));
          if (partial === 'committed-partial') runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed', sessionId: 'session-1', emittedAtMs: 1,
            turnId: 'turn-1', messageId: 'exact-stopped-partial', role: 'assistant',
            text: 'The stopped turn retained this partial answer',
          }));
          if (partial === 'streamed-partial' || partial === 'undelivered-partial') {
            runtimeEventHandler?.(canonicalRuntimeEvent({
              kind: 'message-delta', sessionId: 'session-1', emittedAtMs: 1, turnId: 'turn-1',
              messageId: 'exact-stopped-partial', channel: 'assistant',
              text: 'The stopped turn retained this partial answer',
            }));
          }
          await abortRequested?.();
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    const commits = vi.mocked(baseParams.session.enqueueAgentMessageCommitted!).mock.calls;
    expect(commits.filter(([, body]) => body.type === 'turn_cancelled')).toHaveLength(1);
    expect(baseParams.session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'codex',
      { type: 'turn_cancelled', id: 'agent-turn-1', cause: 'user' },
      expect.objectContaining({
        localId: 'agent-turn-1:turn_cancelled',
        provenance: { kind: 'non_dependent', source: 'external' },
      }),
    );
    const mutations = vi.mocked(baseParams.session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation);
    const cancel = mutations.find(mutation => mutation.action === 'cancel');
    expect(cancel).toMatchObject({ action: 'cancel', turnId: 'turn-1' });
    // Home can settle a waiting Ask on its first cancellation witness. Its
    // exact partial must already be a turn anchor by then.
    expect(mutations.filter(mutation => mutation.action === 'cancel')).toHaveLength(1);
    const retainedResultSeqs = mutations.slice(0, mutations.indexOf(cancel!)).flatMap(mutation =>
      'turnId' in mutation && mutation.turnId === 'turn-1'
        && 'transcriptAnchors' in mutation && typeof mutation.transcriptAnchors?.finalAssistantMessageSeq === 'number'
        ? [mutation.transcriptAnchors.finalAssistantMessageSeq] : []);
    if (partial === 'committed-partial' || partial === 'streamed-partial') {
      expect(commits.some(([, body]) => body.type === 'message'
        && body.message === 'The stopped turn retained this partial answer')).toBe(true);
      expect(retainedResultSeqs).toEqual([partialSeq]);
    } else {
      expect(retainedResultSeqs).toEqual([]);
    }
  });

  it.each(['next-input', 'session-close'] as const)('keeps Stop responsive with an unacknowledged foreground write (%s)', async afterStop => {
    const base = createLifecycleParams({ policyAgentId: 'codex', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const { session } = base;
    const rpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    let writeStarted = false;
    const homeAcknowledgement = createDeferred<boolean>();
    let writeSettled = false;
    let closeRetiredPendingWrite = false;
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const deliveries: (readonly string[])[] = [];
    const nativeStops: string[] = [];
    const provider: AgentSessionRuntime = {
      async send(request) {
        deliveries.push(request.inputIds);
        const { turnId } = request.delivery;
        listener?.(canonicalRuntimeEvent({ kind: 'input-accepted', sessionId: session.sessionId,
          inputIds: request.inputIds, delivery: request.delivery, emittedAtMs: 1 }));
        listener?.(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: session.sessionId, turnId, emittedAtMs: 1 }));
        if (request.inputIds.includes('first-input')) {
          listener?.(canonicalRuntimeEvent({ kind: 'transcript-message-committed', sessionId: session.sessionId,
            turnId, messageId: 'partial-answer', role: 'assistant', text: 'Partial answer awaiting Home', emittedAtMs: 2 }));
        }
        return { status: 'admitted' };
      },
      watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(provider, session.sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: {} as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      cancellation: { declared: true, cancel: async ({ turnId }) => {
        nativeStops.push(turnId);
        listener?.(canonicalRuntimeEvent({ kind: 'turn-cancelled', sessionId: session.sessionId, turnId, cause: 'user', emittedAtMs: 3 }));
        return { status: 'requested', turnId, outcomeReportedByRuntime: true };
      } },
      configuration: { declared: false }, compaction: { capability: null },
    });
    const cancelMutations = () => vi.mocked(session.enqueueSessionTurnMutation!).mock.calls
      .map(([mutation]) => mutation).filter(mutation => mutation.action === 'cancel');
    const cancelsAtClose: string[][] = [];
    Object.assign(session, {
      rpcHandlerManager: rpc,
      enqueueAgentMessageCommitted: vi.fn<NonNullable<SessionLoopLifecycleParams['session']['enqueueAgentMessageCommitted']>>(async (_provider, body) => {
        if (body.type !== 'message') return { persisted: true, delivered: true, committedSequence: 43 };
        writeStarted = true;
        const delivered = await homeAcknowledgement.promise;
        writeSettled = true;
        return { persisted: true, delivered, ...(delivered ? { committedSequence: 42 } : {}) };
      }),
      // A disconnected SessionClient retires pending delivery in prepareForClose.
      // At the transport boundary the local journal still has the text, but no Home sequence.
      prepareForClose: vi.fn(() => {
        if (writeStarted && !writeSettled) closeRetiredPendingWrite = true;
        homeAcknowledgement.resolve(false);
      }),
      endSessionAndClose: vi.fn(async () => {
        cancelsAtClose.push(cancelMutations().map(mutation => mutation.turnId ?? 'no-turn'));
      }),
    });
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    let readTurnSignal: (() => AbortSignal) | undefined;
    const running = runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime,
      permissionModeState: { ...base.permissionModeState, messageQueue: queue },
      setAbortRequestedCallback: (_callback, signalReader) => { readTurnSignal = signalReader; },
      deps: { ...base.deps, registerRunnerTerminationHandlersFn: options => {
        termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined });
        return termination;
      } },
    });
    try {
      queue.push({ text: 'Start a reply', localId: 'first-input', userMessageSeq: 40 }, { permissionMode: 'default' });
      await vi.waitFor(() => expect(deliveries).toEqual([['first-input']]));
      await vi.waitFor(() => expect(rpc.hasHandler('abort')).toBe(true));
      // The write is entered at the Session transport before Stop is requested.
      await vi.waitFor(() => expect(writeStarted).toBe(true));
      const stoppedSignal = readTurnSignal?.();
      let stopReply: unknown;
      const stopping = rpc.invokeLocal('abort', {}, { rpcContext: { callerAuthority: 'present_user' } })
        .then(value => { stopReply = value; });
      void stopping.catch(() => undefined);
      await vi.waitFor(() => expect(nativeStops).toHaveLength(1));
      expect(stoppedSignal?.aborted).toBe(true);
      await vi.waitFor(() => expect(stopReply).toEqual({ requested: true }));
      expect(writeSettled).toBe(false);
      const stoppedTurnId = nativeStops[0];
      if (afterStop === 'session-close') {
        // The outstanding ACK is never supplied. Close retires delivery and drains one cancel.
        termination!.requestTermination({ kind: 'killSession', stoppedByPerson: true });
        await vi.waitFor(() => expect(cancelsAtClose).toEqual([[stoppedTurnId]]));
        await expect(termination!.whenTerminated).resolves.toMatchObject({
          event: { kind: 'killSession', stoppedByPerson: true },
          outcome: { exitCode: 0 },
        });
        expect(closeRetiredPendingWrite).toBe(true);
        expect(cancelMutations()).toEqual([expect.objectContaining({ turnId: stoppedTurnId })]);
      } else {
        queue.push({ text: 'Try the next message', localId: 'next-input', userMessageSeq: 45 }, { permissionMode: 'default' });
        // A queued message still observes the host's existing transcript settlement boundary.
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(deliveries).toEqual([['first-input']]);
        expect(writeSettled).toBe(false);
        homeAcknowledgement.resolve(true);
        await vi.waitFor(() => expect(deliveries).toEqual([['first-input'], ['next-input']]));
        expect(cancelMutations()).toEqual([expect.objectContaining({ turnId: stoppedTurnId })]);
      }
    } finally {
      homeAcknowledgement.resolve(false);
      termination?.requestTermination({ kind: 'killSession' });
      await running;
    }
  });

  it('classifies a hostile remote handoff rejection without logging or synchronizing it', async () => {
    loggerDebugMock.mockClear();
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const hostileFailure = createRevokedTranscriptFailure(
      'private remote handoff transcript must not enter logs or sync',
    );
    let agentState: Record<string, unknown> = {};
    const session = baseParams.session as unknown as {
      updateAgentState: ReturnType<typeof vi.fn>;
    };
    session.updateAgentState = vi.fn(async (
      updater: (state: Record<string, unknown>) => Record<string, unknown>,
    ) => {
      agentState = updater(agentState);
    });
    const requestGracefulRemoteHandoff = vi.fn(async () => {
      throw hostileFailure;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      terminalRemoteModeLoop: {
        startingMode: 'terminal',
        remoteExitCode: 0,
        runTerminal: vi.fn(async () => ({ type: 'switch' as const })),
        runRemote: vi.fn(async () => 'exit' as const),
        onModeChange: vi.fn(),
        requestGracefulRemoteHandoff,
      },
      deps: {
        ...baseParams.deps,
        runTerminalRemoteSessionModeLoopFn: vi.fn(async (options) => {
          await options.onBeforeIteration?.('terminal');
          return 0;
        }),
        runPermissionModePromptLoopFn: vi.fn(async (loopParams) => {
          await expect(loopParams.beforePendingMaterialize?.()).resolves.toBe(false);
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(requestGracefulRemoteHandoff).toHaveBeenCalledWith(
      'pending_queue_after_terminal_boundary',
    );
    expect(loggerReceivedIdentity(hostileFailure)).toBe(false);
    expect(loggerDebugMock).toHaveBeenCalledWith(
      '[Test] Failed to request remote handoff',
      {
        error: 'remote_handoff_failed',
        reason: 'pending_queue_after_terminal_boundary',
      },
    );
    expect(agentState).not.toHaveProperty('terminalControl.pendingHandoffV1');
  });

  it('closes the session exactly once when the initial terminal child exits', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: {
        ...baseParams.opts,
        startedBy: 'terminal',
        startingMode: 'terminal',
      },
      terminalRemoteModeLoop: {
        startingMode: 'terminal',
        remoteExitCode: 0,
        runTerminal: vi.fn(async () => ({ type: 'exit' as const, code: 0 })),
        runRemote: vi.fn(async () => 'exit' as const),
        onModeChange: vi.fn(),
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async (loopParams) => {
          const signal = loopParams.getAbortSignal();
          if (signal.aborted) return;
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(baseParams.session.endSessionAndClose).toHaveBeenCalledOnce();
    expect(baseParams.deps.cleanupBackendRunResourcesFn).toHaveBeenCalledOnce();
  });

  it.each([
    { hasTTY: true, startingMode: undefined, first: 'terminal' },
    { hasTTY: false, startingMode: undefined, first: 'remote' },
    { hasTTY: true, startingMode: 'remote', first: 'remote' },
  ] as const)('opens the $first side first for a start with a terminal: $hasTTY and mode $startingMode', async ({ hasTTY, startingMode, first }) => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    const entered: string[] = [];
    const descriptors = [process.stdin, process.stdout].map(stream =>
      ({ stream, descriptor: Object.getOwnPropertyDescriptor(stream, 'isTTY') }));
    for (const { stream } of descriptors) {
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: hasTTY });
    }
    try {
      await runSessionLoopLifecycle({
        ...baseParams,
        opts: { ...baseParams.opts, startedBy: 'terminal', ...(startingMode ? { startingMode } : {}) },
        terminalRemoteModeLoop: {
          startingMode: 'terminal', remoteExitCode: 0, ownsCurrentTerminalDisplay: true,
          runTerminal: async () => { entered.push('terminal'); return { type: 'exit', code: 0 }; },
          runRemote: async () => { entered.push('remote'); return 'exit'; },
          onModeChange: () => undefined,
        },
        deps: {
          ...baseParams.deps,
          runPermissionModePromptLoopFn: async (loopParams) => {
            const signal = loopParams.getAbortSignal();
            if (!signal.aborted) await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true });
            });
          },
        },
      });
    } finally {
      for (const { stream, descriptor } of descriptors) {
        if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
        else Reflect.deleteProperty(stream, 'isTTY');
      }
    }
    expect(entered).toEqual([first]);
  });

  it('hands a waiting app message to the Agent once the terminal has given the session over', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    const session = baseParams.session as unknown as { wakePendingMaterialization?: () => void };
    let wake = () => {};
    const woken = new Promise<void>((resolve) => { wake = resolve; });
    session.wakePendingMaterialization = () => wake();
    let handOver = () => {};
    const handedOver = new Promise<void>((resolve) => { handOver = resolve; });
    let finish = () => {};
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const passes: (boolean | undefined)[] = [];

    await runSessionLoopLifecycle({
      ...baseParams,
      terminalRemoteModeLoop: {
        startingMode: 'terminal', remoteExitCode: 0,
        runTerminal: async () => { await handedOver; return { type: 'switch' }; },
        runRemote: async () => { await finished; return 'exit'; },
        onModeChange: () => undefined,
        requestGracefulRemoteHandoff: async () => { handOver(); return { ok: true }; },
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: async (loopParams) => {
          passes.push(await loopParams.beforePendingMaterialize?.());
          await woken;
          passes.push(await loopParams.beforePendingMaterialize?.());
          finish();
        },
      },
    });

    expect(passes).toEqual([false, true]);
  });

  it('hands over a message that waited before the Agent\'s terminal was up', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let switchHandler: ((request: unknown) => Promise<boolean>) | undefined;
    let wake = () => {};
    const woken = () => new Promise<void>((resolve) => { wake = resolve; });
    const session = Object.assign(baseParams.session, {
      wakePendingMaterialization: () => wake(),
      rpcHandlerManager: {
        ...baseParams.session.rpcHandlerManager,
        registerHandler: (method: string, handler: (request: unknown) => Promise<boolean>) => {
          if (method === 'switch') switchHandler = handler;
        },
        invokeLocal: async (_method: string, request: unknown) =>
          switchHandler ? await switchHandler(request) : { error: 'RPC method not available' },
      },
    });
    const host = createTerminalRuntimeHostOrchestration({
      session, messageQueue: new MessageQueue2<string, string>(mode => mode), projection: {} as never, process: {} as never,
    })!;
    let launch = () => {};
    const launched = new Promise<void>((resolve) => { launch = resolve; });
    let finish = () => {};
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const passes: (boolean | undefined)[] = [];

    await runSessionLoopLifecycle({
      ...baseParams, session,
      terminalRemoteModeLoop: {
        startingMode: 'terminal', remoteExitCode: 0,
        runTerminal: async () => {
          await launched;
          await new Promise<void>((resolve) => { host.switching.register(async () => { resolve(); return true; }); });
          return { type: 'switch' };
        },
        runRemote: async () => { await finished; return 'exit'; },
        onModeChange: () => undefined,
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: async (loopParams) => {
          let next = woken();
          passes.push(await loopParams.beforePendingMaterialize?.());
          launch();
          for (let pass = 0; pass < 2; pass += 1) {
            await Promise.race([next, new Promise(resolve => setTimeout(resolve, 1_000))]);
            next = woken();
            passes.push(await loopParams.beforePendingMaterialize?.());
          }
          finish();
        },
      },
    });

    expect(passes).toEqual([false, false, true]);
  });

  it.each([false, true])('settles unresolved native input custody before closing after physical terminal exit (cleanup fails: %s)', async (cleanupFails) => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const cleanupFailure = new Error('native terminal cleanup failed');
    const native: AgentSessionRuntime = {
      send: async () => ({ status: 'admitted' }),
      watch: () => ({ dispose() {} }),
      dispose: async () => { if (cleanupFails) throw cleanupFailure; },
    };
    const runtime = openAgentRuntime(native, 'session-1', undefined, undefined, undefined, undefined, undefined, {
      context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
      cwd: '/workspace', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    let closed = false;
    const outcomes: unknown[] = [];
    runtime.setOnPromptDeliveryOutcome((outcome) => {
      // The Session transport cannot admit new settlement after it closes.
      if (!closed) outcomes.push(outcome);
    });
    await runtime.sendTurnPrompt('waiting for native trust', {
      localId: 'terminal-exit-input', turnId: 'terminal-exit-turn',
    });
    const session = Object.assign(baseParams.session, {
      endSessionAndClose: async () => { closed = true; },
    });
    const running = runSessionLoopLifecycle({
      ...baseParams, session, runtime, hookRuntime: runtime,
      opts: { ...baseParams.opts, startedBy: 'terminal', startingMode: 'terminal' },
      terminalRemoteModeLoop: {
        startingMode: 'terminal', remoteExitCode: 0,
        runTerminal: async () => ({ type: 'exit', code: 0 }),
        runRemote: async () => 'exit', onModeChange: () => undefined,
      },
      deps: {
        ...baseParams.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        runPermissionModePromptLoopFn: async (params) => {
          const signal = params.getAbortSignal();
          if (!signal.aborted) await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        },
      },
    });
    if (cleanupFails) await expect(running).rejects.toBe(cleanupFailure);
    else await running;
    expect(closed).toBe(true);
    expect(outcomes).toEqual([{
      type: 'input-custody-unknown', localId: 'terminal-exit-input', userMessageSeq: null,
      issue: { code: 'native_runtime_disposed_with_input_in_flight', severity: 'warning' },
    }]);
  });

  it('retires Session RPC custody before runtime cleanup after terminal follow admission fails', async () => {
    const failure = new Error('terminal follow admission failed');
    const baseParams = createLifecycleParams({ policyAgentId: 'codex', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    const order: string[] = [];
    const close = vi.mocked(baseParams.session.close);
    close.mockImplementation(async () => { order.push('session_closed'); });
    const runtime = baseParams.runtime;
    vi.mocked(runtime.resetOrDisposeRuntime).mockImplementation(async () => {
      expect(close).toHaveBeenCalledOnce();
      order.push('runtime_disposed');
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: { ...baseParams.opts, startedBy: 'terminal', startingMode: 'terminal' },
      permissionModeState: { ...baseParams.permissionModeState, messageQueue: queue },
      terminalRemoteModeLoop: {
        startingMode: 'terminal', remoteExitCode: 0,
        runTerminal: async () => { throw failure; },
        runRemote: async () => 'exit', onModeChange: () => undefined,
      },
      deps: { ...baseParams.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources,
        onBeforeSessionClose: async () => { order.push('before_close'); } },
    };
    await expect(runSessionLoopLifecycle(params)).rejects.toBe(failure);
    expect(order).toEqual(['before_close', 'session_closed', 'runtime_disposed']);
    expect(baseParams.session.endSessionAndClose).not.toHaveBeenCalled();
  });

  it('publishes the active terminal mode through the canonical keep-alive when no provider override exists', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    Object.assign(baseParams.session, {
      hasPendingProviderInput: () => false,
      getPendingQueueState: () => ({ known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 0 }),
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      permissionModeState: { ...baseParams.permissionModeState, messageQueue: queue },
      opts: {
        ...baseParams.opts,
        startedBy: 'terminal',
        startingMode: 'terminal',
      },
      terminalRemoteModeLoop: {
        startingMode: 'terminal',
        remoteExitCode: 0,
        topology: 'shared',
        remoteWritable: true,
        runTerminal: vi.fn(async () => ({ type: 'switch' as const })),
        runRemote: vi.fn(async () => 'exit' as const),
        onModeChange: vi.fn(),
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: runPermissionModePromptLoop,
      },
    };

    await runSessionLoopLifecycle(params);

    expect(baseParams.session.keepAlive).toHaveBeenNthCalledWith(1, false, 'local');
    expect(baseParams.session.keepAlive).toHaveBeenLastCalledWith(false, 'remote');
  });

  it('uses an injected foreground daemon bridge for agent context transforms without a process-global handoff', async () => {
    const previousTokenFile =
      process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY];
    delete process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY];
    const transformedPayload = Object.freeze({
      sessionId: 'session-1',
      agentId: 'codex',
      prompt: 'daemon-transformed',
    });
    const agentComposition = {
      kind: 'composition' as const,
      managedPluginIds: ['example.agent-context-companion'],
      selectedTools: [{
        pluginId: 'example.agent-context-companion',
        localId: 'review-summary-tool',
      }],
      selectedToolBindings: [{
        tool: {
          toolId: 'example.agent-context-companion/review-summary-tool',
          actionId: 'review-summary',
          name: 'review_summary',
          title: 'Review summary',
          description: 'Summarize the bounded review transcript.',
          inputSchema: { type: 'object', additionalProperties: false },
          surfaces: ['agent', 'mcp'],
        },
        expectedContributorOccurrenceId: 'occurrence-g',
      }],
      promptAssetBlocks: [],
      toolPromptContributions: [],
      additionalInstructions: [{
        pluginId: 'example.agent-context-companion',
        text: 'Use the bounded review cursor for this next turn.',
      }],
    } satisfies Awaited<ReturnType<DaemonAgentRuntimeTurnContributionsBridge['resolveAgentComposition']>>;
    const daemonTurnContributionsBridge = {
      resolvePrompt: vi.fn(),
      resolveAgentComposition: vi.fn(async () => agentComposition),
      resolveComposerReference: vi.fn(async () => {
        throw new Error('composer reference was not requested');
      }),
      resolveComposerAttachment: vi.fn(async () => ({
        attachments: [{
          instanceId: 'review-1',
          status: 'ready' as const,
          context: 'Fresh review context.',
          data: { refreshed: true },
        }],
      })),
      afterComposerAttachmentMessageAccepted: vi.fn(async () => {}),
      transformAgentContext: vi.fn(async () => transformedPayload),
      transformSessionInput: vi.fn(),
      transformAgentRequest: vi.fn(),
    } satisfies DaemonAgentRuntimeTurnContributionsBridge;
    const transformSignal = new AbortController().signal;
    let observedPayload: unknown = null;
    let observedErrorPolicy: unknown = null;
    let observedComposition: unknown = null;
    let observedAttachment: unknown = null;
    try {
      const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
      const deps = {
        ...baseParams.deps,
        daemonTurnContributionsBridge,
        runPermissionModePromptLoopFn: vi.fn(async (loopParams) => {
          observedErrorPolicy = loopParams.transformAgentContextErrorPolicy;
          observedPayload = await loopParams.transformAgentContextBeforeDispatch?.({
            sessionId: 'session-1',
            agentId: 'codex',
            prompt: 'original',
          }, transformSignal);
          observedComposition = await loopParams.resolveAgentCompositionBeforeDispatch?.({
            signal: new AbortController().signal,
          });
          observedAttachment = await loopParams.resolveComposerAttachmentForDispatch!({
            sessionId: 'session-1',
            attachment: {
              pluginId: 'acme.review',
              localId: 'review-comment',
            },
            request: {
              sessionId: 'session-1',
              localId: 'local-1',
              attachments: [{
                instanceId: 'review-1',
                key: 'review-1',
                value: { reviewId: '42' },
              }],
            },
            signal: new AbortController().signal,
          });
        }),
      } satisfies SessionLoopLifecycleParams['deps'];
      const params: SessionLoopLifecycleParams = {
        ...baseParams,
        deps,
      };

      await runSessionLoopLifecycle(params);

      expect(observedPayload).toEqual(transformedPayload);
      expect(observedErrorPolicy).toBe('throw');
      expect(observedAttachment).toEqual({
        attachments: [{
          instanceId: 'review-1',
          status: 'ready',
          context: 'Fresh review context.',
          data: { refreshed: true },
        }],
      });
      expect(daemonTurnContributionsBridge.transformAgentContext).toHaveBeenCalledWith({
        sessionId: 'session-1',
        payload: {
          sessionId: 'session-1',
          agentId: 'codex',
          prompt: 'original',
        },
        signal: transformSignal,
      });
      expect(daemonTurnContributionsBridge.resolveAgentComposition).toHaveBeenCalledWith({
        sessionId: 'session-1',
        runtimeFamily: 'hostSession',
        machineId: 'machine-1',
        featureIds: ['execution.runs'],
        signal: expect.any(AbortSignal),
      });
      expect(daemonTurnContributionsBridge.resolveComposerAttachment).toHaveBeenCalledWith({
        sessionId: 'session-1',
        attachment: {
          pluginId: 'acme.review',
          localId: 'review-comment',
        },
        request: {
          sessionId: 'session-1',
          localId: 'local-1',
          attachments: [{
            instanceId: 'review-1',
            key: 'review-1',
            value: { reviewId: '42' },
          }],
        },
        signal: expect.any(AbortSignal),
      });
      expect(observedComposition).toEqual({
        managedPluginIds: ['example.agent-context-companion'],
        selectedTools: [{
          pluginId: 'example.agent-context-companion',
          localId: 'review-summary-tool',
        }],
        selectedToolBindings: [{
          tool: {
            toolId: 'example.agent-context-companion/review-summary-tool',
            actionId: 'review-summary',
            name: 'review_summary',
            title: 'Review summary',
            description: 'Summarize the bounded review transcript.',
            inputSchema: { type: 'object', additionalProperties: false },
            surfaces: ['agent', 'mcp'],
          },
          expectedContributorOccurrenceId: 'occurrence-g',
        }],
        prompt: expect.stringContaining('Use the bounded review cursor for this next turn.'),
      });
    } finally {
      if (previousTokenFile === undefined) {
        delete process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY];
      } else {
        process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY] =
          previousTokenFile;
      }
    }
  });

  it('ignores a legacy process-global daemon bridge handoff without an explicit runner contribution bridge', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-stream-hook-daemon-child-'));
    const tokenFilePath = join(root, 'handoff.json');
    const previousTokenFile =
      process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY];
    await writeFile(tokenFilePath, JSON.stringify({
      v: 1,
      token: 'bridge-token',
      descriptor: {
        v: 1,
        pluginId: 'happier.agent.codex',
        pluginVersion: '1.2.3',
        agentId: 'codex',
        backendId: 'codex',
        generation: 'generation-stream',
      },
    }), 'utf8');
    process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY] =
      tokenFilePath;
    vi.spyOn(
      pluginReloadController,
      'tryAcquireRuntimeRegistry',
    );
    try {
      const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
      let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
      const runtime = baseParams.runtime as unknown as {
        subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
      };
      runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
        runtimeEventHandler = handler;
        return () => undefined;
      });
      const params: SessionLoopLifecycleParams = {
        ...baseParams,
        deps: {
          ...baseParams.deps,
          runPermissionModePromptLoopFn: vi.fn(async () => {
            runtimeEventHandler?.(canonicalRuntimeEvent({
              kind: 'message-delta',
              sessionId: 'session-1',
              emittedAtMs: 2,
              turnId: 'turn-stream-daemon',
              channel: 'assistant',
              text: 'daemon-owned token',
            }));
          }),
        },
      };

      await runSessionLoopLifecycle(params);

      expect(pluginReloadController.tryAcquireRuntimeRegistry).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      if (previousTokenFile === undefined) {
        delete process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY];
      } else {
        process.env[RETIRED_AGENT_RUNTIME_DAEMON_BRIDGE_TOKEN_FILE_ENV_KEY] =
          previousTokenFile;
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it('observes message-delta runtime events through agent.stream.token without blocking projection', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const observeAgentStreamToken = vi.fn(async () => undefined);
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        observeAgentStreamToken,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-stream-1',
            channel: 'assistant',
            text: 'partial token',
          }));
          for (const scope of [{ sidechainId: 'child-1', turnId: 'turn-stream-1' }, { sidechainId: 'child-1' }]) {
            runtimeEventHandler?.(canonicalRuntimeEvent({
              kind: 'message-delta', sessionId: 'session-1', emittedAtMs: 3,
              channel: 'assistant', text: 'child token', ...scope,
            }));
          }
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(observeAgentStreamToken).toHaveBeenCalledOnce();
    expect(observeAgentStreamToken).toHaveBeenCalledWith({
      sessionId: 'session-1',
      agentId: 'codex',
      runtimeFamily: 'hostSession',
      turnId: 'turn-stream-1',
      tokenText: 'partial token',
      streamKind: 'assistant',
      timestampMs: 2,
    });
  });

  it('does not retain an arbitrary agent.stream.token observer rejection', async () => {
    loggerDebugMock.mockClear();
    const baseParams = createLifecycleParams({ policyAgentId: 'codex' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const hostile = Proxy.revocable({}, {});
    hostile.revoke();
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        observeAgentStreamToken: async () => {
          throw hostile.proxy;
        },
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-stream-private-rejection',
            channel: 'assistant',
            text: 'private token',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(loggerDebugMock).toHaveBeenCalledWith(
      '[Test] agent.stream.token observer failed (non-fatal)',
    );
  });

  it.each(['turn-failed', 'input-rejected'] as const)('projects %s runtime issues into visible durable diagnostics when no assistant text was committed', async kind => {
    const baseParams = createLifecycleParams({ policyAgentId: 'opencode' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
      getTurnAssistantTextSnapshotStore: ReturnType<typeof vi.fn>;
    };
    session.getTurnAssistantTextSnapshotStore = vi.fn(() => ({
      getCurrentTurnSnapshot: () => ({ seq: 42, source: 'committed' }),
    }));
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          if (kind === 'turn-failed') runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-1',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind,
            sessionId: 'session-1',
            emittedAtMs: 2,
            ...(kind === 'turn-failed' ? { turnId: 'turn-1' } : { inputIds: ['turn-1'], retryable: true }),
            diagnostic: {
              code: 'opencode_empty_provider_response',
              severity: 'error',
              message: 'OpenCode completed provider tool work but returned no assistant message.',
              details: { agentId: 'opencode' },
            },
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'opencode',
      {
        type: 'message',
        message: expect.stringContaining(kind === 'input-rejected'
          ? 'This message was not accepted. Change it, then send again.' : 'Provider session failed'),
      },
      {
        localId: 'turn-1:runtime_issue',
        meta: expect.objectContaining({
          runtimeIssueCode: 'opencode_empty_provider_response',
          runtimeIssueSource: 'agent_session_error',
        }),
        provenance: { kind: 'non_dependent', source: 'background' },
      },
    );
    if (kind === 'input-rejected') {
      expect(session.enqueueAgentMessageCommitted).not.toHaveBeenCalledWith('opencode', expect.objectContaining({ type: 'turn_failed' }), expect.anything());
      expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalled();
      return;
    }
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'opencode',
      { type: 'turn_failed', id: 'turn-1' },
      expect.objectContaining({
        localId: 'turn-1:turn_failed',
        meta: expect.objectContaining({
          source: 'runtime',
          runtimeIssueCode: 'opencode_empty_provider_response',
        }),
        provenance: { kind: 'non_dependent', source: 'background' },
      }),
    );
    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'fail',
      turnId: 'turn-1',
      issue: expect.objectContaining({
        code: 'opencode_empty_provider_response',
      }),
    }));
  });

  it('does not add a generic runtime diagnostic when the runtime already committed assistant text for the failed turn', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'claude',
        providerName: 'Claude',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-2',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed',
            sessionId: 'session-1',
            emittedAtMs: 2,
            messageId: 'turn-2:provider-error',
            role: 'assistant',
            text: 'Claude authentication failed.',
            turnId: 'turn-2',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-failed',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-2',
            diagnostic: {
              code: 'claude_authentication_failed',
              severity: 'error',
              message: 'Claude authentication failed.',
              details: { agentId: 'claude' },
            },
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'claude',
      { type: 'message', message: 'Claude authentication failed.' },
      expect.objectContaining({
        localId: 'turn-2:provider-error',
        provenance: { kind: 'non_dependent', source: 'external' },
      }),
    );
    expect(session.enqueueAgentMessageCommitted).not.toHaveBeenCalledWith(
      'claude',
      expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('turn failed'),
      }),
      expect.objectContaining({ localId: 'turn-2:runtime_issue' }),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'claude',
      { type: 'turn_failed', id: 'turn-2' },
      expect.objectContaining({ localId: 'turn-2:turn_failed' }),
    );
  });

  it('keeps foreground failure diagnostics visible when only child text was committed', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'claude' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'claude',
        providerName: 'Claude',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-2',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed',
            sessionId: 'session-1',
            emittedAtMs: 2,
            messageId: 'turn-2:provider-error',
            role: 'assistant',
            text: 'Claude authentication failed.',
            turnId: 'turn-2',
            sidechainId: 'child-1',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-failed',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-2',
            diagnostic: {
              code: 'claude_authentication_failed',
              severity: 'error',
              message: 'Claude authentication failed.',
              details: { agentId: 'claude' },
            },
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'claude',
      { type: 'message', message: 'Claude authentication failed.', sidechainId: 'child-1' },
      expect.objectContaining({
        localId: 'turn-2:provider-error',
        provenance: { kind: 'non_dependent', source: 'external' },
      }),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'claude',
      expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('turn failed'),
      }),
      expect.objectContaining({ localId: 'turn-2:runtime_issue' }),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'claude',
      { type: 'turn_failed', id: 'turn-2' },
      expect.objectContaining({ localId: 'turn-2:turn_failed' }),
    );
  });

  it('retains the failure cause when the runtime streamed a partial answer before failing', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'cursor',
        providerName: 'Cursor',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-3',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-3',
            channel: 'assistant',
            text: 'Partial answer before failure.',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-failed',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-3',
            diagnostic: {
              code: 'cursor_runtime_error',
              severity: 'error',
              message: 'Cursor failed after streaming partial output.',
              details: { agentId: 'cursor' },
            },
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'cursor',
      { type: 'message', message: 'Partial answer before failure.' },
      expect.objectContaining({
        meta: expect.objectContaining({
          happierStreamSegmentV1: expect.objectContaining({
            segmentState: 'interrupted',
          }),
        }),
      }),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'cursor',
      expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('Provider session failed'),
      }),
      expect.objectContaining({ localId: 'turn-3:runtime_issue',
        meta: expect.objectContaining({ runtimeIssueCode: 'cursor_runtime_error' }) }),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'cursor',
      { type: 'turn_failed', id: 'turn-3' },
      expect.objectContaining({ localId: 'turn-3:turn_failed' }),
    );
  });

  it('keeps permission-blocked runtime diagnostics visible after an assistant preamble without trusting diagnostic identity', async () => {
    const spoofedAgentId = 'spoofed-diagnostic-agent';
    const spoofedAgentTurnId = 'spoofed-diagnostic-agent-turn';
    const hostAgentTurnId = 'host-agent-turn-permission-denied';
    const baseParams = createLifecycleParams({ policyAgentId: 'opencode' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'opencode',
        providerName: 'OpenCode',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-permission-denied',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-permission-denied',
            channel: 'assistant',
            text: 'I need to inspect the repo first.',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-failed',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-permission-denied',
            agentTurnId: hostAgentTurnId,
            diagnostic: {
              code: 'opencode_permission_denied',
              severity: 'error',
              message: 'OpenCode permission request was denied.',
              details: {
                v: 1,
                source: 'permission_blocked',
                agentId: spoofedAgentId,
                agentTurnId: spoofedAgentTurnId,
              },
            },
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'opencode',
      { type: 'message', message: 'I need to inspect the repo first.' },
      expect.any(Object),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'opencode',
      { type: 'message', message: 'Permission blocked' },
      expect.objectContaining({
        localId: 'turn-permission-denied:runtime_issue',
        meta: expect.objectContaining({
          runtimeIssueCode: 'permission_blocked',
          runtimeIssueSource: 'permission_blocked',
          runtimeIssueProvider: 'opencode',
          runtimeIssueProviderTurnId: hostAgentTurnId,
        }),
      }),
    );
    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'opencode',
      { type: 'turn_failed', id: hostAgentTurnId },
      expect.objectContaining({ localId: `${hostAgentTurnId}:turn_failed` }),
    );
    expect(JSON.stringify(session.enqueueAgentMessageCommitted.mock.calls)).not.toContain(spoofedAgentId);
    expect(JSON.stringify(session.enqueueAgentMessageCommitted.mock.calls)).not.toContain(spoofedAgentTurnId);
  });

  it.each([
    { connected: true, acceptsFailure: true, recoveryUnavailable: false },
    { connected: true, acceptsFailure: false, recoveryUnavailable: false },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false },
    { connected: false, acceptsFailure: false, recoveryUnavailable: false },
    { connected: false, acceptsFailure: true, recoveryUnavailable: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: true, signInRefusal: 'scoped' },
    { connected: false, acceptsFailure: true, recoveryUnavailable: true, signInRefusal: 'own' },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, signInRefusal: 'scoped', structuredStatus: 401 },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, signInRefusal: 'scoped', structuredStatus: 429 },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, signInRefusal: 'own', structuredStatus: 401 },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, signInRefusal: 'scoped', structuredStatus: 401, directShare: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, nativeSignIn: { agent: 'claude', shared: true } },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, nativeSignIn: { agent: 'codex', shared: true } },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, nativeSignIn: { agent: 'claude', shared: false } },
    // The refused account sits behind the model source, so the Agent can't name it.
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, unnamed: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, unnamed: true, wrappedBilling: true, gateway: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, unnamed: true, wrappedBilling: true, gateway: false },
    { connected: true, acceptsFailure: true, recoveryUnavailable: false, refusalClock: 'recorded' },
    { connected: true, acceptsFailure: true, recoveryUnavailable: false, refusalClock: 'absent' },
    { connected: true, acceptsFailure: true, recoveryUnavailable: false, waiting: true },
    ...(['stalled reply', 'normal reply', 'pool exhausted'] as const).map(poolRecovery =>
      ({ connected: true, acceptsFailure: true, recoveryUnavailable: false, waiting: true, poolRecovery })),
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, waiting: true, foreground: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, waiting: true, foreground: true, deferredRestart: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, unnamed: true, gateway: true, waiting: true },
    { connected: false, acceptsFailure: true, recoveryUnavailable: false, waiting: true },
    ...(['claude', 'codex'] as const).flatMap(singleAccount => (['plain', 'e2ee'] as const).map(encryptionMode =>
      ({ connected: false, acceptsFailure: true, recoveryUnavailable: false, waiting: true, singleAccount, encryptionMode }))),
    ...(['claude', 'codex'] as const).map(singleAccount =>
      ({ connected: false, acceptsFailure: true, recoveryUnavailable: false, waiting: true, singleAccount, restoredCredit: true })),
  ] as const)('reports valid quota evidence only after the host accepts its failed turn (%j)', async (scenario) => {
    const { connected, acceptsFailure, recoveryUnavailable, unnamed, wrappedBilling, gateway, waiting, foreground, deferredRestart, signInRefusal, structuredStatus, directShare, nativeSignIn, singleAccount, encryptionMode, restoredCredit, refusalClock, poolRecovery } =
      { unnamed: false, wrappedBilling: false, gateway: false, waiting: false, foreground: false, deferredRestart: false, signInRefusal: undefined,
        structuredStatus: undefined, directShare: false, nativeSignIn: undefined, singleAccount: undefined, encryptionMode: 'plain' as const, restoredCredit: false, refusalClock: undefined, poolRecovery: undefined, ...scenario };
    const nativeAgent = nativeSignIn?.agent ?? singleAccount ?? (refusalClock ? 'claude' : undefined);
    const serviceId = nativeAgent === 'claude' ? restoredCredit ? 'happier.agent.claude/anthropic' : 'happier.agent.claude/claude-subscription'
      : nativeAgent === 'codex' ? restoredCredit ? 'happier.voice.openai/openai' : 'happier.agent.codex/openai-codex'
        : 'happier.agent.antigravity/antigravity-account';
    const sessionId = singleAccount ? 'c123456789012345678901234' : 'session-1';
    let nowMs = Date.now();
    const resetAtMs = nowMs + 120_000;
    const providerRefusedAt = refusalClock === 'recorded' ? nowMs - 200 : null;
    const apiKeySelection = { kind: 'profile', serviceId, profileId: 'selected-profile',
      credentialRevision: 'csr_abcdefghijklmnopqrstuv' } as const;
    const apiKeySelectionsRaw = serializeConnectedServiceChildSelectionValues([apiKeySelection]) ?? '';
    if (restoredCredit) {
      vi.stubEnv(HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, apiKeySelectionsRaw);
      onTestFinished(() => { vi.unstubAllEnvs(); });
    }
    if (structuredStatus) {
      vi.stubEnv(HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues([{
        kind: 'profile', serviceId: 'happier.agent.antigravity/antigravity-account',
        profileId: 'selected-profile', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      }]) ?? undefined);
      onTestFinished(() => { vi.unstubAllEnvs(); });
    }
    const outboxRoot = await mkdtemp(join(tmpdir(), 'agy-host-recovery-'));
    recoveryBoundary.outboxRoot = outboxRoot;
    try {
      const lease = await pluginReloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
          contributes: getResolvedContributionRegistry(), pluginIds: [],
        }),
      });
      try {
        const base = createLifecycleParams({
          sessionId,
          policyAgentId: nativeAgent ?? 'happier.agent.antigravity/antigravity',
          runPermissionModePromptLoopFn: runPermissionModePromptLoop,
        });
        Object.assign(base.session, { getProjectKey: () => null });
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
          (mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
        );
        queue.push({ text: 'Continue', localId: 'quota-input', userMessageSeq: 1 }, { permissionMode: 'default' });
        const reportStarted = createDeferred();
        const finishReport = createDeferred();
        const daemonResponse = createDeferred<{ statusCode: number; body: string }>();
        const deliveredWaitingInputs: string[] = [];
        const lastWaitingInputDelivered = createDeferred();
        const accountSubject = 'fixture-provider-account';
        const encryptionKey = new Uint8Array(32).fill(1);
        const ctx = { encryptionKey, encryptionVariant: 'legacy' as const };
        const material = { type: 'legacy' as const, secret: encryptionKey };
        const crypto = encryptionMode === 'e2ee'
          ? { mode: encryptionMode, ctx } as const
          : { mode: encryptionMode, ctx: null } as const;
        const credentials = {
          token: `e30.${Buffer.from(JSON.stringify({ sub: 'session-owner' })).toString('base64url')}.sig`,
          encryption: encryptionMode === 'e2ee' ? material : null,
        };
        const profileBinding = { machineId: 'test-machine', connectedServices: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'profile', profileId: 'selected-profile' },
        } } };
        const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode });
        const waitingInputs = [
          { text: 'Question 3', localId: 'waiting-3', userMessageSeq: 2 },
          { text: 'Question 4', localId: 'waiting-4', userMessageSeq: 3 },
        ];
        const pendingAtHome: typeof waitingInputs = [];
        let waitingDeferredByHome = false;
        const priorityAdmissions: string[] = [];
        let homeWait: ReturnType<typeof projectUsageLimitWait>;
        let wakePending: ((changed: boolean) => void) | undefined;
        let pendingChanged = false;
        let committedWaitCount = 0;
        let activeProfile = 'selected-profile';
        const providerWrites: string[] = [];
        const pendingAtHomeForPool: (typeof waitingInputs[number] & { priority?: true })[] = [];

        let latestInput = { localId: 'quota-input', text: 'Continue' };
        const refuse = new Set(['quota-input', 'more-questions', 'waiting-next-1']);
        const presentReceipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'session-guest',
          sessionRelationship: 'sharedEditor', verifiedPresentUser: true } as const;
        const nextWaitingInputs = [
          { text: 'Next question 1', localId: 'waiting-next-1', userMessageSeq: 6 },
          { text: 'Next question 2', localId: 'waiting-next-2', userMessageSeq: 7 },
        ];
        const publishPendingChange = () => {
          if (wakePending) wakePending(true);
          else pendingChanged = true;
        };
        if (poolRecovery) {
          // The Pending rows and terminal provider are external boundaries. Use Home's
          // real selector for the head and the exhausted-pool hold.
          const [loadHomeClaim] = Object.values(import.meta.glob<{
            selectPendingProviderInvocation(input: {
              rows: readonly { localId: string; position: number; messageRole: 'user'; requestedAction: { v: 1; kind: 'enqueue' | 'send_now' } }[];
              foregroundState: 'ready'; deliveryTiming: 'after_foreground_ready'; readRuntimeActivity: () => 'idle';
              explicitActionsOnly?: 'waiting_for_quota_reset';
            }): Readonly<{ localId: string }> | Readonly<{ deferredReason: string }>;
          }>('../../../../../../../apps/server/sources/app/session/pending/selectPendingProviderInvocation.ts'));
          const { selectPendingProviderInvocation } = await loadHomeClaim();
          base.session.materializeNextPendingMessageSafely = async () => {
            const selection = selectPendingProviderInvocation({
              rows: pendingAtHomeForPool.map((input, position) => ({ ...input, position, messageRole: 'user',
                requestedAction: { v: 1, kind: input.priority ? 'send_now' : 'enqueue' },
              })),
              foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', readRuntimeActivity: () => 'idle',
              explicitActionsOnly: activeProfile === 'selected-profile' ? 'waiting_for_quota_reset' : undefined,
            });
            if ('deferredReason' in selection) {
              if (selection.deferredReason === 'no_pending') return { type: 'no_pending' };
              expect(selection.deferredReason).toBe('waiting_for_quota_reset');
              waitingDeferredByHome = true;
              return { type: 'deferred', reason: 'waiting_for_quota_reset' };
            }
            const [next] = pendingAtHomeForPool.splice(pendingAtHomeForPool.findIndex(input => input.localId === selection.localId), 1);
            queue.pushIsolate(next!, { permissionMode: 'default' });
            return { type: 'materialized', localId: next!.localId, seq: next!.userMessageSeq, content: next!.text };
          };
        }
        if (singleAccount) {
          // Resolve Home's source with Vitest so its imports keep Home's alias scope.
          const [loadHomeClaim] = Object.values(import.meta.glob<{
            holdsPendingSessionInput(wait: { armed: boolean; dueAtMs: number | null } | undefined,
              issue: SessionRuntimeIssueV1 | null): boolean;
            selectPendingProviderInvocation(input: {
              rows: readonly { localId: string; position: number; messageRole: 'user'; requestedAction: { v: 1; kind: 'enqueue' } }[];
              foregroundState: 'ready'; deliveryTiming: 'after_foreground_ready'; readRuntimeActivity: () => 'idle';
              explicitActionsOnly?: 'waiting_for_quota_reset';
            }): Readonly<{ localId: string }> | Readonly<{ deferredReason: string }>;
          }>('../../../../../../../apps/server/sources/app/session/pending/selectPendingProviderInvocation.ts'));
          const { holdsPendingSessionInput, selectPendingProviderInvocation } = await loadHomeClaim();
          // Simulate the Home boundary for ordinary Pending claims. The runner must
          // wait for the real daemon reply before it can even attempt one.
          Object.assign(base.session, {
            ...(restoredCredit ? {
              waitForMetadataUpdate: (signal?: AbortSignal) => {
                if (signal?.aborted) return Promise.resolve(false);
                if (pendingChanged) {
                  pendingChanged = false;
                  return Promise.resolve(true);
                }
                return new Promise<boolean>(resolve => {
                  const abort = () => settle(false);
                  const settle = (changed: boolean) => {
                    signal?.removeEventListener('abort', abort);
                    if (wakePending === settle) wakePending = undefined;
                    resolve(changed);
                  };
                  signal?.addEventListener('abort', abort, { once: true });
                  wakePending = settle;
                });
              },
            } : {}),
            materializeNextPendingMessageSafely: async (): Promise<MaterializeNextPendingResult> => {
              const quotaWait = holdsPendingSessionInput(
                homeWait && { armed: homeWait.status === 'armed', dueAtMs: homeWait.dueAtMs },
                SessionRuntimeIssueV1Schema.safeParse(rawSession.lastRuntimeIssue).data ?? null,
              );
              const selection = selectPendingProviderInvocation({
                rows: pendingAtHome.map((input, position) => ({ ...input, position, messageRole: 'user',
                  requestedAction: { v: 1, kind: 'enqueue' },
                })),
                foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', readRuntimeActivity: () => 'idle',
                explicitActionsOnly: quotaWait ? 'waiting_for_quota_reset' : undefined,
              });
              if ('deferredReason' in selection) {
                if (selection.deferredReason === 'no_pending') return { type: 'no_pending' };
                if (selection.deferredReason !== 'waiting_for_quota_reset') {
                  throw new Error(`Unexpected Pending deferral: ${selection.deferredReason}`);
                }
                waitingDeferredByHome = true;
                return { type: 'deferred', reason: 'waiting_for_quota_reset' };
              }
              const [next] = pendingAtHome.splice(pendingAtHome.findIndex(input => input.localId === selection.localId), 1);
              if (!next) throw new Error('Pending selected a missing input');
              queue.pushIsolate(next, { permissionMode: 'default' });
              return { type: 'materialized', localId: next.localId, seq: next.userMessageSeq, content: next.text };
            },
          });
          const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
          const readLatestInput = () => createTurnInputFixture({
            localId: latestInput.localId,
            content: sealSessionStoredContent({ ...crypto, payload: { role: 'user', content: { type: 'text', text: latestInput.text } } }),
            inputAdmissionReceipt: presentReceipt,
          });
          const readProjectAccount = vi.mocked(axios.get).getMockImplementation()!;
          vi.mocked(axios.get).mockImplementation(async (url, config) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') return await readCurrentness();
            if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: rawSession } };
            if (path === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: {
              pending: pendingAtHome.map(({ localId }) => ({ localId, status: 'queued', requestedAction: { v: 1, kind: 'enqueue' } })),
            } };
            if (path.includes('/messages/by-local-id/')) throw Object.assign(new Error('Message not found'), {
              isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } },
            });
            return (rawSession.latestTurnId && answerLatestTurnInputsRead(url, sessionId, rawSession.latestTurnId, [readLatestInput()]))
              || await readProjectAccount(url, config);
          });
          const readHomeFeatures = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_single_account' } } }),
          );
          onTestFinished(() => { readHomeFeatures.mockRestore(); });
        }
        const scheduler: RuntimeAuthRecoveryScheduler | undefined = singleAccount ? createRuntimeAuthRecoverySchedulerForDaemon({
          activeServerDir: outboxRoot,
          nowMs: () => nowMs,
          recover: async () => ({ status: 'not_applicable' }),
          continueAfterUsageLimitReset: (intent, context) => continueSingleAccountUsageLimitReset({
            intent, ...context, credentials, machineId: 'test-machine', scheduler: scheduler!, nowMs: () => nowMs,
            readAccount: async () => ({ providerAccountId: accountSubject, credentialRevision: null }),
            readActiveBinding: () => undefined,
            machineAdmissionTransport: async request => {
              expect(request).toMatchObject({ sessionId, targetMachineId: 'test-machine', requestedAction: { v: 1, kind: 'send_now' } });
              expect(request.content.t).toBe(encryptionMode === 'e2ee' ? 'encrypted' : 'plain');
              const content = openSessionStoredContent({ ...crypto, content: request.content }) as { meta: unknown; content: { text: string } };
              expect(readSessionInputRequest(content.meta, 'stored')).toMatchObject({
                actionRequestAttributionV1: { requester: { accountId: 'session-guest' }, requestRef: latestInput.localId },
              });
              priorityAdmissions.push(request.localId);
              // The Home materializes an explicit send_now while ordinary Pending is held.
              queue.pushIsolate({ localId: request.localId, text: content.content.text, userMessageSeq: 4 }, { permissionMode: 'default' });
              return { status: 'accepted', localId: request.localId };
            },
          }),
        }) : undefined;
        const daemon = scheduler ? createDaemonControlApp({
          getChildren: () => [], machineId: 'test-machine', controlToken: 'test-token',
          stopSession: async () => ({ status: 'not_found' }),
          spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
          requestShutdown: () => {}, onHappySessionWebhook: () => {},
          runtimeAuthRecoveryScheduler: scheduler,
          ...(restoredCredit ? {
            handleConnectedServiceTurnLifecycle: async input => {
              if (input.event === 'assistant_message_end' && input.terminalStatus === 'completed') {
                expect(input.providerAnswered).toBe(true);
                const outcome = await verifyProviderActivityOutcome({
                  target: { agentId: singleAccount!, runtimeIdentityKey: 'fixture-api-key-runner',
                    connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: apiKeySelectionsRaw },
                    connectedServiceSelections: [apiKeySelection] },
                  reportedSelectionsEnvRaw: input.connectedServiceSelectionsEnvRaw,
                  event: input.event, providerAnswered: input.providerAnswered,
                });
                if (outcome.status !== 'verified') throw new Error(`Account proof unavailable: ${JSON.stringify(outcome)}`);
                await createConnectedServiceProviderActivityProofRecorder({ runtimeAuthRecovery: scheduler })({
                  sessionId, providerAnswered: input.providerAnswered, providerOutcomeTargets: outcome.targets, observedAtMs: nowMs,
                });
                await scheduler.drainPendingVisibleEvents(async ({ recoveryIntent }) => {
                  homeWait = projectUsageLimitWait(buildRuntimeAuthUsageLimitRecoveryProjection(recoveryIntent));
                }, sessionId);
                publishPendingChange();
              }
              return { status: 'continue' as const, turnCustody: { status: 'recorded' as const,
                activeTurnId: input.event === 'task_started' ? input.turnId ?? null : null } };
            },
          } : {}),
          handleConnectedServiceRuntimeAuthFailure: async () => ({
            status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' },
          }),
          commitRuntimeAuthUsageLimitWait: async intent => {
            reportStarted.resolve();
            await finishReport.promise;
            const recovery = buildRuntimeAuthUsageLimitRecoveryProjection(intent);
            const metadata = { ...profileBinding, sessionUsageLimitRecoveryV1: recovery };
            rawSession.metadata = encryptionMode === 'e2ee' ? encryptSessionPayload({ ctx, payload: metadata }) : JSON.stringify(metadata);
            homeWait = projectUsageLimitWait(recovery);
            committedWaitCount += 1;
          },
        }) : undefined;
        let failedTurnAccepted = false;
        vi.mocked(base.session.enqueueSessionTurnMutation!).mockImplementation(async (mutation) => {
          if (mutation.action === 'fail') {
            await Promise.resolve();
            if (!acceptsFailure) throw new Error('Synthetic terminal persistence rejection');
            failedTurnAccepted = true;
            rawSession.latestTurnId = mutation.turnId;
            rawSession.latestTurnStatus = 'failed';
            rawSession.lastRuntimeIssue = nativeSignIn ? projectRuntimeIssueForServer(mutation.issue) : mutation.issue;
            nowMs = Math.max(nowMs, mutation.issue.occurredAt);
          }
        });
        let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        // The native Agent SDK session is the provider boundary; host composition stays real.
        const provider: AgentSessionRuntime = {
          async send(request) {
            const inputId = request.inputIds[0]!;
            if (poolRecovery) providerWrites.push(...request.inputIds.map(id => activeProfile + ':' + id));
            if (restoredCredit && inputId !== 'quota-input') deliveredWaitingInputs.push(...request.inputIds);
            if (waiting && (restoredCredit ? !refuse.has(inputId) : inputId !== 'quota-input')) {
              if (!restoredCredit) deliveredWaitingInputs.push(...request.inputIds);
              for (const event of [
                { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
                { kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' },
                ...(restoredCredit ? [{ kind: 'usage-observed', source: 'fixture', scope: 'turn_delta',
                  turnId: request.delivery.turnId, observationId: `usage-${inputId}`,
                  tokens: { input: 3, output: 12, reasoning: null, cacheRead: 0, cacheWrite: 0, total: 15 },
                }] : []),
                { kind: 'turn-complete', turnId: request.delivery.turnId },
              ]) listener?.(canonicalRuntimeEvent({ ...event, sessionId, emittedAtMs: restoredCredit ? nowMs : 1 }));
              if (!restoredCredit && request.inputIds.some(id => priorityAdmissions.includes(id))) {
                homeWait = projectUsageLimitWait(null);
              }
              if (request.inputIds.includes('waiting-4')) lastWaitingInputDelivered.resolve();
              return { status: 'admitted' };
            }
            if (inputId === 'more-questions') {
              latestInput = { localId: inputId, text: 'More questions' };
              pendingAtHome.push(...nextWaitingInputs);
            } else if (inputId === nextWaitingInputs[0]!.localId) {
              latestInput = nextWaitingInputs[0]!;
            } else if (poolRecovery) pendingAtHomeForPool.push(...waitingInputs);
            else if (singleAccount) pendingAtHome.push(...waitingInputs);
            else if (waiting) {
              for (const input of waitingInputs) queue.pushIsolate(input, { permissionMode: 'default' });
            }
            for (const event of [
              { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
              { kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' },
              { kind: 'turn-failed', turnId: request.delivery.turnId, diagnostic: wrappedBilling ? {
                code: 'claude_billing_error', severity: 'error', message: 'Credit balance is too low',
                details: { v: 1, source: 'agent_session_error', failureCause: {
                  code: 'unclassified_provider_error', phase: 'turn', failureReason: 'unclassified_provider_error',
                  httpStatus: 400, providerErrorCode: 'invalid_request_error',
                } },
              } : directShare || nativeSignIn ? {
                code: 'provider_endpoint_auth_required', severity: 'error',
                details: { v: 1, source: 'auth_error', failureCause: {
                  phase: 'turn', failureReason: 'authentication_required', httpStatus: 401,
                } },
              } : structuredStatus ? createPublicAcpDiagnostic('acp_prompt_failure', undefined, {
                failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: structuredStatus },
              }) : {
                code: 'provider_usage_limit', severity: 'error', message: 'Usage Limit Reached',
                details: { v: 1, source: 'usage_limit', ...(refusalClock ? { occurredAt: providerRefusedAt } : {}), ...(restoredCredit ? { failureCause: {
                  phase: 'turn', failureReason: 'usage_limit', providerErrorCode: 'billing_error',
                } } : {}), ...(unnamed ? {} : { runtimeAuthClassification: {
                  kind: signInRefusal ? 'auth_expired' : 'usage_limit',
                  limitCategory: signInRefusal ? 'auth_invalid' : 'usage_limit', serviceId,
                  profileId: connected || signInRefusal || singleAccount ? 'selected-profile' : null, groupId: connected ? 'selected-pool' : null,
                  ...(connected ? { groupGeneration: 7, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv' } : {}),
                  ...(recoveryUnavailable ? { connectedServiceRecovery: 'unavailable' } : {}),
                  source: singleAccount ? 'structured_provider_error' : 'stable_provider_message',
                  ...(singleAccount ? { sourceProviderAccountId: accountSubject } : {}),
                  resetsAtMs: singleAccount && !restoredCredit ? resetAtMs : null, retryAfterMs: null, quotaScope: 'account', rateLimits: null,
                } }) },
              } },
              ...(!waiting ? [{ kind: 'runtime-ended', cause: 'providerEnded', retryable: false }] : []),
            ]) listener?.(canonicalRuntimeEvent({ ...event, sessionId, emittedAtMs: restoredCredit ? nowMs : 1 }));
            return { status: 'admitted' };
          },
          watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
          dispose() {},
        };
        const runtime = openAgentRuntime(
          provider, sessionId, undefined, undefined, undefined, undefined, undefined,
          {
            context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
            cwd: '/workspace', connectedAccounts: [],
            capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
          }, undefined, [], undefined, undefined, async () => ({ status: 'admitted' }),
        );
        const reports: unknown[] = [];
        let publicIssue: SessionRuntimeIssueV1 | undefined;
        recoveryNotify.mockImplementation(async (body: unknown) => {
          expect(vi.mocked(base.session.enqueueAgentMessageCommitted!).mock.calls.some(([, value]) => value.type === 'turn_failed')).toBe(true);
          expect(failedTurnAccepted).toBe(true);
          const mutation = vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls
            .map(([value]) => value).findLast((value) => value.action === 'fail');
          if (!mutation || mutation.action !== 'fail') throw new Error('Missing accepted failure issue');
          publicIssue = mutation.issue;
          if (!refusalClock) {
            expect(body).toMatchObject({ [unnamed ? 'modelSourceFailure' : 'classification']: {
              runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(mutation.issue),
            } });
          }
          reports.push(body);
          if (daemon) {
            const response = await daemon.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
              headers: { 'x-happier-daemon-token': 'test-token', 'content-type': 'application/json' },
              payload: JSON.stringify(body) });
            daemonResponse.resolve(response);
            return response.json();
          }
          reportStarted.resolve();
          if (waiting) await finishReport.promise;
          if (deferredRestart) return { ok: true, result: { status: 'switch_attempted', result: {
            status: 'generation_apply_failed', errorCode: 'restart_disallowed_by_execution_policy',
          } } };
          return { ok: true, result: { status: 'recovery_superseded', reason: 'source_tuple_mismatch', serviceId: 'happier.agent.antigravity/antigravity-account' } };
        });
        let terminate: ((event: RunnerTerminationEvent) => void) | undefined;
        const catalogTemplate = readAgentCatalogSnapshot().catalogEntriesById.codex;
        if (structuredStatus && !catalogTemplate) throw new Error('Missing fixture Agent catalog entry');
        const poolInputConsumer = poolRecovery ? createSessionProviderInputConsumer({
          messageQueue: queue,
          session: createSessionProviderInputConsumerSessionAdapter(base.session),
          reconcileWhenEmpty: 'skip',
          refreshBeforeQueuedBatch: false,
        }) : undefined;
        const poolRpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
        if (poolInputConsumer) {
          registerSessionProviderInputAdmissionRpc({
            consumer: poolInputConsumer,
            rpcHandlerRegistrar: poolRpc,
          });
        }
        const runLifecycle = () => runSessionLoopLifecycle({
          ...base, runtime, inputConsumer: poolInputConsumer, hookRuntime: directShare ? Object.assign(runtime, { readAppliedTeamCredentialModel: () => ({
            kind: 'team_credential_provider_model' as const, teamId: 'team-1', resourceId: 'shared-resource', expectedResourceRevision: 1,
            deliveryMode: 'direct' as const, agentTargetKey: 'agent:happier.agent.antigravity/antigravity', modelId: 'fixture-model',
          }) }) : runtime,
          opts: {
            ...base.opts,
            ...(restoredCredit ? { startedBy: 'daemon' as const }
              : foreground ? { startedBy: 'terminal' as const } : {}),
            ...(nativeSignIn ? { launchControlMetadata: captureSessionLaunchControlMetadata() } : {}),
          },
          ...(nativeSignIn ? { readActiveModelSelection: () => ({
            source: 'native', agentTargetKey: 'backend:' + nativeSignIn.agent, modelId: 'default',
          }) } : {}),
          // An installed ACP Agent may declare a single direct model account.
          ...(structuredStatus && catalogTemplate ? { agentCatalogEntry: {
            ...catalogTemplate,
            connectedAccountServiceIds: ['happier.agent.antigravity/antigravity-account'],
          } } : {}),
          ...(signInRefusal === 'scoped' ? { scopedRequester: true } : {}),
          ...(gateway ? { isActiveModelAccountPooled: () => true, readActiveModelSelection: () => ({
            source: 'connected_account' as const, agentTargetKey: 'happier.agent.claude/claude', modelId: 'fixture-model',
            purpose: { consumer: { pluginId: 'acme.provider', localId: 'gateway' }, purpose: 'upstream' },
            endpointTemplateId: 'api',
          }) } : {}),
          permissionModeState: { ...base.permissionModeState, messageQueue: queue },
          deps: { ...base.deps,
            ...(restoredCredit && daemon ? {
              notifyDaemonConnectedServiceTurnLifecycleFn: async input => {
                const response = await daemon.inject({ method: 'POST', url: '/connected-service-turn-lifecycle',
                  headers: { 'x-happier-daemon-token': 'test-token', 'content-type': 'application/json' }, payload: JSON.stringify(input) });
                expect(response.statusCode).toBe(200);
                return response.json().result;
              },
            } : {}),
            registerRunnerTerminationHandlersFn: (registration) => {
              const handlers = registerRunnerTerminationHandlers({
                process: registration.process, exit: registration.exit, onTerminate: registration.onTerminate,
                processLifecycleOwnership: 'caller',
              });
              terminate = handlers.requestTermination;
              return handlers;
            },
          },
        });
        let launchEnvironment: NodeJS.ProcessEnv | undefined;
        if (nativeSignIn) {
          const service = nativeSignIn.agent === 'claude'
            ? { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }
            : { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
          const launch = await resolveSpawnChildEnvironment({
            options: {
              directory: outboxRoot,
              connectedServices: { v: 2, bindingsByServiceId: {
                [serviceId]: nativeSignIn.shared ? {
                  source: 'team_resource', resourceId: 'shared-resource', deliveryMode: 'direct',
                  disclosedMember: { service, accountId: 'lender-account' },
                } : { source: 'connected', selection: 'profile', profileId: 'own-account' },
              } },
            },
            profileEnvironmentVariables: {},
            daemonSpawnHooks: null,
            processEnv: {},
            logDebug: () => {},
            logInfo: () => {},
            logWarn: () => {},
          });
          if (!launch.ok) throw new Error(launch.errorMessage);
          launchEnvironment = launch.extraEnvForChild;
        }
        const run = launchEnvironment
          ? runInHostedSessionScope({ environment: launchEnvironment }, runLifecycle)
          : runLifecycle();
        try {
          if (!waiting) {
            await run;
          } else {
            if (connected || gateway || singleAccount || foreground) {
              await Promise.race([
                reportStarted.promise,
                daemonResponse.promise.then(response => {
                  throw new Error(`Daemon replied before committing the wait: ${response.statusCode} ${response.body}`);
                }),
              ]);
              // Give the idle loop a chance to claim the queued inputs while the daemon
              // transport is still waiting for its recovery decision.
              await new Promise<void>(resolve => setImmediate(resolve));
              expect(deliveredWaitingInputs).toEqual([]);
              expect(poolRecovery ? pendingAtHomeForPool : singleAccount ? pendingAtHome : Array.from(queue.readDispatchableMessages()))
                .toMatchObject(waitingInputs);
              if (poolRecovery) {
                expect(providerWrites).toEqual(['selected-profile:quota-input']);
                nowMs += 60_000;
                if (poolRecovery === 'pool exhausted') {
                  finishReport.resolve();
                  await vi.waitFor(() => expect(waitingDeferredByHome).toBe(true));
                  expect(pendingAtHomeForPool).toEqual(waitingInputs);
                  expect(providerWrites).toEqual(['selected-profile:quota-input']);
                  return;
                }
                activeProfile = 'new-profile';
                const continuation = buildRuntimeGroupSwitchContinuation({
                  tracked: null, sessionId, serviceId, groupId: 'selected-pool',
                  activeProfileId: activeProfile, generation: 8, action: 'hot_applied',
                });
                const dispatcher = createConnectedServiceContinuationMessageDispatcher({
                  credentials, sendMessage: async message => {
                    expect(message.continueBeforeQueuedInput).toBe(true);
                    priorityAdmissions.push(message.localId);
                    pendingAtHomeForPool.unshift({ text: 'Continue', localId: message.localId, userMessageSeq: 4, priority: true });
                    return { ok: true, sessionId, localId: message.localId, waited: false };
                  },
                });
                const outcome = await dispatcher.enqueueInterruptedOriginContinuation({
                  sessionId, attemptId: continuation.attemptId, interruptedOriginId: 'quota-input',
                  interruption: 'provider_failed_turn', recoveryKind: 'usage_limit', resumePromptMode: 'standard',
                });
                expect(outcome).toMatchObject({ status: 'enqueued' });
                const { classification, modelSourceFailure } = reports[0] as {
                  classification: Parameters<typeof switchRecovery.releaseInputAfterUsageLimitContinuation>[0]['classification'];
                  modelSourceFailure: { turnId: string };
                };
                if (poolRecovery === 'normal reply') finishReport.resolve();
                await switchRecovery.releaseInputAfterUsageLimitContinuation({
                  sessionId, classification, continuation, outcome,
                  clear: async (_sessionId, scope) => poolRpc.invokeLocal(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, { action: 'clear', ...scope }),
                }, modelSourceFailure.turnId);
                await vi.waitFor(() => expect(providerWrites).toEqual([
                  'selected-profile:quota-input',
                  ...[...priorityAdmissions, ...waitingInputs.map(input => input.localId)].map(id => 'new-profile:' + id),
                ]));
                expect(pendingAtHomeForPool).toEqual([]);
                return;
              }
              if (scheduler) {
                expect(reports).toEqual([expect.objectContaining({ inputLocalId: 'quota-input' })]);
                expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({
                  status: 'waiting', ...(!restoredCredit ? { nextRetryAtMs: resetAtMs } : {}),
                  inputContinuations: [expect.objectContaining({ inputKey: expect.stringContaining('quota-input') })],
                })]);
                finishReport.resolve();
                expect((await daemonResponse.promise).statusCode).toBe(200);
                if (restoredCredit) {
                  expect(homeWait).toEqual({ status: 'armed', dueAtMs: null });
                  expect(SessionRuntimeIssueV1Schema.parse(rawSession.lastRuntimeIssue)).toMatchObject({
                    source: 'usage_limit', occurredAt: nowMs,
                    usageLimit: { quotaScope: 'account', resetAtMs: null, connectedService: { groupId: null, profileId: 'selected-profile' } },
                  });
                }
                await vi.waitFor(() => expect(waitingDeferredByHome).toBe(true));
                expect(deliveredWaitingInputs).toEqual([]);
                if (restoredCredit) {
                  expect(rawSession.lastRuntimeIssue).toMatchObject({
                    usageLimit: { recoveryDecision: 'manual_intervention', resetAtMs: null },
                  });
                  expect(homeWait).toEqual({ status: 'armed', dueAtMs: null });
                  const sendNew = (text: string, localId: string, userMessageSeq: number) => {
                    ++nowMs;
                    pendingAtHome.push({ text, localId, userMessageSeq });
                    // Model Home's transaction for a new present-user send, covered by the real Home suite.
                    if (homeWait?.dueAtMs === null) homeWait = projectUsageLimitWait(null);
                    publishPendingChange();
                  };
                  sendNew('Credit is available again', 'after-credit', 4);
                  const firstDrain = ['waiting-3', 'waiting-4', 'after-credit'];
                  await vi.waitFor(() => expect(deliveredWaitingInputs).toEqual(firstDrain));
                  expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ status: 'recovered', nextRetryAtMs: null });
                  expect(homeWait).toEqual({ status: 'cleared', dueAtMs: null });

                  sendNew('More questions', 'more-questions', 5);
                  await vi.waitFor(() => expect(committedWaitCount).toBe(2));
                  expect(homeWait).toEqual({ status: 'armed', dueAtMs: null });
                  sendNew('Try again', 'credit-retry', 8);
                  await vi.waitFor(() => expect(committedWaitCount).toBe(3));
                  expect(homeWait).toEqual({ status: 'armed', dueAtMs: null });
                  const beforeResume = [...firstDrain, 'more-questions', 'waiting-next-1'];
                  expect(deliveredWaitingInputs).toEqual(beforeResume);
                  const stillWaiting = [nextWaitingInputs[1]!, { text: 'Try again', localId: 'credit-retry', userMessageSeq: 8 }];
                  expect(pendingAtHome).toEqual(stillWaiting);
                  const wait = scheduler.readForSession(sessionId)[0];
                  expect(wait).toMatchObject({ status: 'waiting', nextRetryAtMs: null, profileId: 'selected-profile', groupId: null });
                  await expect(checkRuntimeAuthUsageLimitRecovery({
                    scheduler, sessionId, attemptId: wait!.attemptId!, reportResumeWhenInputAdmitted: true,
                  })).resolves.toEqual({ ok: true, status: 'resumed' });
                  expect(priorityAdmissions).toHaveLength(1);
                  await vi.waitFor(() => expect(deliveredWaitingInputs).toEqual([
                    ...beforeResume, priorityAdmissions[0], ...stillWaiting.map(input => input.localId),
                  ]));
                  expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ status: 'recovered', nextRetryAtMs: null });
                  return;
                }
                nowMs = resetAtMs;
                await scheduler.wake({ sessionId, reason: 'timer' });
                expect(scheduler.readForSession(sessionId)[0]).toMatchObject({
                  status: 'resumed_awaiting_proof', inputContinuations: [{ localId: expect.stringMatching(/^connected-service-continuation:/) }],
                });
                expect(priorityAdmissions).toHaveLength(1);
              }
            } else {
              await lastWaitingInputDelivered.promise;
            }
            finishReport.resolve();
            if (deferredRestart) {
              // The old runner is still alive after the daemon reports that restart was deferred.
              await new Promise<void>(resolve => setImmediate(() => setImmediate(resolve)));
              expect(deliveredWaitingInputs).toEqual([]);
              expect(Array.from(queue.readDispatchableMessages())).toMatchObject(waitingInputs);
            } else {
              await lastWaitingInputDelivered.promise;
              expect(deliveredWaitingInputs).toEqual([...priorityAdmissions, ...waitingInputs.map(input => input.localId)]);
            }
          }
        } finally {
          finishReport.resolve();
          terminate?.({ kind: 'killSession' });
          await run;
          scheduler?.dispose();
          await daemon?.close();
        }
        expect(vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls.some(([mutation]) => mutation.action === 'fail')).toBe(true);
        expect(failedTurnAccepted).toBe(acceptsFailure);
        if (nativeSignIn) {
          const issue = sanitizeSessionRuntimeIssueV1(JSON.parse(JSON.stringify(rawSession.lastRuntimeIssue)));
          expect(issue).toMatchObject({ source: 'auth_error', code: 'provider_endpoint_auth_required' });
          const sharedReaderIssue = projectSessionRuntimeIssueForRecipientV1(issue, false);
          if (nativeSignIn.shared) {
            expect(sharedReaderIssue?.teamCredential).toEqual({
              v: 1, resourceId: 'shared-resource', reasonCode: 'connected_service_credential_reconnect_required',
            });
            expect(JSON.stringify(sharedReaderIssue)).not.toContain('lender-account');
            expect(vi.mocked(base.session.enqueueAgentMessageCommitted!).mock.calls.map(([, body]) => body)).toContainEqual({
              type: 'message', message: expect.stringContaining('Ask the person who shared this credential to fix it.'),
            });
          } else {
            expect(sharedReaderIssue?.teamCredential).toBeUndefined();
          }
          return;
        }
        if (directShare) {
          expect(rawSession.lastRuntimeIssue).toMatchObject({ source: 'auth_error', teamCredential: {
            resourceId: 'shared-resource', reasonCode: 'connected_service_credential_reconnect_required',
          } });
          expect(vi.mocked(base.session.enqueueAgentMessageCommitted!).mock.calls.map(([, body]) => body)).toContainEqual({
            type: 'message', message: expect.stringContaining('Ask the person who shared this credential to fix it.'),
          });
          return;
        }
        if (refusalClock) {
          const report = reports[0] as { classification?: { runtimeIssueFingerprint?: string } } | undefined;
          const fingerprint = report?.classification?.runtimeIssueFingerprint;
          expect(fingerprint).toEqual(expect.any(String));
          expect(readUsageLimitIssueFailureAtMs(fingerprint)).toBe(providerRefusedAt ?? undefined);
          if (!publicIssue || !fingerprint) throw new Error('Missing published issue or recovery fingerprint');
          expect(isSessionUsageLimitRecoveryForIssue(publicIssue, { issueFingerprint: fingerprint })).toBe(true);
          expect(isSessionUsageLimitRecoveryForIssue(
            { ...publicIssue, occurredAt: publicIssue.occurredAt + 1 }, { issueFingerprint: fingerprint },
          )).toBe(false);
        }
        // The daemon's request-auth owner can have evidence even when the Agent has no named Account.
        const expectNamedReport = acceptsFailure && (structuredStatus
          ? structuredStatus === 401 && signInRefusal === 'scoped'
          : !recoveryUnavailable || signInRefusal === 'scoped');
        expect(reports).toEqual(unnamed ? [expect.objectContaining({
          sessionId, modelSourceFailure: { runtimeIssueFingerprint: expect.any(String) },
        })] : expectNamedReport ? [expect.objectContaining({ sessionId, classification: expect.objectContaining({
          kind: signInRefusal ? 'auth_expired' : 'usage_limit',
          serviceId, profileId: connected || signInRefusal || singleAccount ? 'selected-profile' : null, groupId: connected ? 'selected-pool' : null,
          ...(connected ? { groupGeneration: 7, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv' } : {}),
          ...(structuredStatus ? { expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv' } : {}),
        }) })] : []);
      } finally { await lease.release(); }
    } finally {
      recoveryNotify.mockReset(); recoveryBoundary.outboxRoot = '';
      await rm(outboxRoot, { recursive: true, force: true });
    }
  });

  it('keeps the active provider refusal when the connection has catalog evidence from another account', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-refusal-'));
    Object.defineProperty(configuration, 'happyHomeDir', { configurable: true, value: happyHomeDir });
    onTestFinished(async () => {
      Reflect.deleteProperty(configuration, 'happyHomeDir');
      await rm(happyHomeDir, { recursive: true, force: true });
    });

    const base = createLifecycleParams({ policyAgentId: 'opencode', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
    const connectionId = ProviderConnectionIdSchema.parse('pc_router');
    const modelId = 'vendor/current-model';
    const endpointUrl = 'https://router.example/v1';
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: base.machineId });
    const catalogFingerprint = createProviderCatalogFingerprintV1({
      probeRequestFingerprints: [createProviderProbeRequestFingerprintV1({
        method: 'GET', endpointUrl, path: '/v1/models', parser: 'openai-models', publicHeaders: {},
      })],
    });
    const observationAuthorizationFingerprint = createProviderObservationAuthorizationFingerprintV1({
      accountSettingsScopeKey: 'account-a', selectedSecretBindingId: null, selectedSecretRecordFingerprint: null, credential: null,
    });
    await store.update(state => ({ ...state, catalogs: [{
      key: { machineId: base.machineId, connectionId, catalogFingerprint, observationAuthorizationFingerprint },
      sourceEndpointUrl: endpointUrl,
      state: { catalogObservationId: 'observation-a', snapshot: {
        models: [{ id: 'vendor/previous-model', name: 'Previous model' }], observedAt: 10, stale: false,
      }, staleProbeModels: [] },
      lastAccessedAt: 11,
    }] }));
    const currentBinding = applySessionProviderBindingMetadataV1({ ...createMetadata(), machineId: base.machineId }, {
      v: 1, connectionId, contributionKey: null, connectionRevision: 2,
      model: { id: modelId, name: 'Current model' }, protocol: 'openai-chat', materialization: 'spawnEnv',
      compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'binding-b',
      runtimeBindingBasis: {
        v: 1, agentTargetKey: 'backend:opencode', connectionId, contributionKey: null,
        deployment: { kind: 'external' },
        endpoint: { endpointTemplateId: 'chat', normalizedUrl: endpointUrl, protocol: 'openai-chat', publicHeaders: {} },
        runtimeCredentialTransport: null,
        prepared: { v: 1, materialization: 'spawnEnv' },
        adapterVersion: 1,
        credentialAuthorization: {
          connectionSecurityFingerprint: 'connection-b', grantFingerprint: 'grant-b',
          selectedSecretBindingId: null, selectedSecretRecordFingerprint: null,
        },
        agentSupport: {
          acceptsProtocols: ['openai-chat'], required: {},
          credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
          materialization: 'spawnEnv', applyPolicy: 'live', supportsFreeformModelIds: true,
        },
      },
      displaySnapshot: { providerName: 'Router', connectionName: 'Account B Router', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
    });
    vi.mocked(base.session.getMetadataSnapshot).mockReturnValue(currentBinding);
    Object.assign(base.session, { getProjectKey: () => null });
    base.permissionModeState.messageQueue.push({ text: 'Continue', localId: 'provider-refusal', userMessageSeq: 1 }, { permissionMode: 'default' });

    const failureCause = {
      phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 400,
      providerErrorMessage: 'vendor/current-model is not a valid model ID',
    } as const;
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const provider: AgentSessionRuntime = {
      async send(request) {
        const turnId = request.delivery.turnId;
        for (const event of [
          { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
          { kind: 'turn-start', turnId, startedBy: 'host' },
          { kind: 'turn-failed', turnId, diagnostic: {
            code: 'opencode_provider_session_error', severity: 'error',
            details: { v: 1, source: 'agent_session_error', failureCause },
          } },
          { kind: 'runtime-ended', cause: 'providerEnded', retryable: false },
        ]) listener?.(canonicalRuntimeEvent({ ...event, sessionId: base.session.sessionId, emittedAtMs: 1 }));
        return { status: 'admitted' };
      },
      watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
      dispose() {},
    };
    const runtime = openAgentRuntime(
      provider, base.session.sessionId, undefined, undefined, undefined, undefined, undefined,
      {
        context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
        cwd: '/workspace', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      }, undefined, [], undefined, undefined, async () => ({ status: 'admitted' }),
    );
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => resolveExecutablePluginRuntimeRegistry({
        contributes: getResolvedContributionRegistry(), pluginIds: [],
      }),
    });
    let termination: ReturnType<typeof registerRunnerTerminationHandlers> | undefined;
    try {
      await runSessionLoopLifecycle({
        ...base, runtime, hookRuntime: runtime,
        deps: { ...base.deps, registerRunnerTerminationHandlersFn: options => {
          termination = registerRunnerTerminationHandlers({
            ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit: () => undefined,
          });
          return termination;
        } },
      });
    } finally {
      termination?.requestTermination({ kind: 'killSession' });
      await lease.release();
    }

    expect(base.session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'opencode',
      { type: 'message', message: `Test Agent turn failed: ${failureCause.providerErrorMessage}` },
      expect.objectContaining({ meta: expect.objectContaining({
        runtimeIssueHasNativeReason: true,
        runtimeIssueV1: expect.objectContaining({
          failureCause,
        }),
      }) }),
    );
  });

  it('flushes streamed assistant text before publishing a turn-failed marker', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'cursor',
        providerName: 'Cursor',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-4',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-4',
            channel: 'assistant',
            text: 'Visible partial answer.',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-failed',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-4',
            diagnostic: {
              code: 'cursor_runtime_error',
              severity: 'error',
              message: 'Cursor failed after streaming partial output.',
              details: { agentId: 'cursor' },
            },
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    const streamedAssistantCallIndex = session.enqueueAgentMessageCommitted.mock.calls.findIndex(([provider, body, opts]) => {
      return provider === 'cursor'
        && body.type === 'message'
        && body.message === 'Visible partial answer.'
        && opts.meta?.happierStreamSegmentV1?.segmentState === 'interrupted';
    });
    const turnFailedCallIndex = session.enqueueAgentMessageCommitted.mock.calls.findIndex(([provider, body, opts]) => {
      return provider === 'cursor'
        && body.type === 'turn_failed'
        && body.id === 'turn-4'
        && opts.localId === 'turn-4:turn_failed';
    });

    expect(streamedAssistantCallIndex).toBeGreaterThanOrEqual(0);
    expect(turnFailedCallIndex).toBeGreaterThanOrEqual(0);
    expect(session.enqueueAgentMessageCommitted.mock.invocationCallOrder[streamedAssistantCallIndex]!).toBeLessThan(
      session.enqueueAgentMessageCommitted.mock.invocationCallOrder[turnFailedCallIndex]!,
    );
  });

  it('waits for runtime transcript projection durability before cleanup completes', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'opencode' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    let releaseCommit!: () => void;
    const commitReleased = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted = vi.fn(async () => {
      await commitReleased;
      return { persisted: true as const, delivered: false as const };
    });
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const cleanupBackendRunResourcesFn = vi.fn(async ({ stopKeepAlive }: { stopKeepAlive: () => void }) => {
      stopKeepAlive();
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        cleanupBackendRunResourcesFn,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed',
            sessionId: 'session-1',
            emittedAtMs: 1,
            messageId: 'turn-1:terminal-note',
            role: 'assistant',
            text: 'Terminal failure marker',
            turnId: 'turn-1',
          }));
        }),
      },
    };

    let settled = false;
    const runPromise = runSessionLoopLifecycle(params).then(() => {
      settled = true;
    });

    await vi.waitFor(() => {
      expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        'opencode',
        { type: 'message', message: 'Terminal failure marker' },
        expect.objectContaining({
          localId: 'turn-1:terminal-note',
          provenance: { kind: 'non_dependent', source: 'external' },
        }),
      );
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(settled).toBe(false);
    expect(cleanupBackendRunResourcesFn).not.toHaveBeenCalled();

    releaseCommit();
    await runPromise;

    expect(settled).toBe(true);
    expect(cleanupBackendRunResourcesFn).toHaveBeenCalledTimes(1);
  });

  it('does not log a hostile runtime transcript projection rejection', async () => {
    loggerDebugMock.mockClear();
    const baseParams = createLifecycleParams({ policyAgentId: 'opencode' });
    const hostileFailure = createRevokedTranscriptFailure(
      'private projected transcript must not enter logs',
    );
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted.mockRejectedValue(hostileFailure);
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed',
            sessionId: 'session-1',
            emittedAtMs: 1,
            messageId: 'turn-private-projection:assistant',
            role: 'assistant',
            text: 'private projected transcript must not enter logs',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(loggerReceivedIdentity(hostileFailure)).toBe(false);
    expect(loggerDebugMock).toHaveBeenCalledWith(
      '[Test] Runtime transcript projection failed (non-fatal)',
      {
        error: 'runtime_transcript_projection_failed',
        eventKind: 'transcript-message-committed',
        role: 'assistant',
      },
    );
  });

  it('waits for transcript projection durability before publishing terminal turn mutations', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'antigravity' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    let releaseCommit!: () => void;
    const commitReleased = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted = vi.fn(async () => {
      await commitReleased;
      return { persisted: true as const, delivered: true as const, committedSequence: 7 };
    });
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-1',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed',
            sessionId: 'session-1',
            emittedAtMs: 2,
            messageId: 'turn-1:assistant',
            role: 'assistant',
            text: 'Antigravity answered.',
            turnId: 'turn-1',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-1',
          }));
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);

    await vi.waitFor(() => {
      expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        'antigravity',
        { type: 'message', message: 'Antigravity answered.' },
        expect.objectContaining({
          localId: 'turn-1:assistant',
          provenance: { kind: 'non_dependent', source: 'external' },
        }),
      );
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'begin',
      turnId: 'turn-1',
    }));
    expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete',
      turnId: 'turn-1',
    }));

    releaseCommit();
    await runPromise;

    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete',
      turnId: 'turn-1',
    }));
  });

  it.each([false, true, 'source-first'] as const)('projects public runtime message deltas before publishing terminal turn mutations (Session-scoped final=%s)', async (sourceFinal) => {
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted = vi.fn(async () => ({
      persisted: true as const, delivered: true as const, committedSequence: 7,
    }));
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'cursor',
        providerName: 'Cursor',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-1',
            startedBy: 'host',
          }));
          if (sourceFinal === 'source-first') runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed', sessionId: 'session-1', emittedAtMs: 2,
            messageId: 'native-cursor-final', role: 'assistant', text: 'Cursor answered.',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-1',
            channel: 'assistant',
            text: 'Cursor ',
            messageId: 'native-cursor-final',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-1',
            channel: 'assistant',
            text: 'answered.',
            messageId: 'native-cursor-final',
          }));
          if (sourceFinal === true) runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'transcript-message-committed', sessionId: 'session-1', emittedAtMs: 3,
            messageId: 'native-cursor-final', role: 'assistant', text: 'Cursor answered.',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 4,
            turnId: 'turn-1',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'cursor',
      { type: 'message', message: 'Cursor answered.' },
      expect.objectContaining(sourceFinal === 'source-first' ? {
        localId: 'native-cursor-final',
        meta: expect.objectContaining({ source: 'runtime', runtimeEventKind: 'transcript-message-committed' }),
      } : {
        meta: expect.objectContaining({
          happierStreamSegmentV1: expect.objectContaining({
            segmentKind: 'assistant',
            segmentState: 'complete',
          }),
        }),
      }),
    );
    const committedCallOrder = session.enqueueAgentMessageCommitted.mock.invocationCallOrder.at(-1);
    const completeMutationCall = session.enqueueSessionTurnMutation.mock.calls.findIndex((call) => {
      const [mutation] = call;
      return mutation?.action === 'complete' && mutation.turnId === 'turn-1';
    });
    expect(committedCallOrder).toBeDefined();
    expect(completeMutationCall).toBeGreaterThanOrEqual(0);
    expect(committedCallOrder).toBeLessThan(
      session.enqueueSessionTurnMutation.mock.invocationCallOrder[completeMutationCall]!,
    );
    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'complete',
        turnId: 'turn-1',
        transcriptAnchors: { startSeqInclusive: 7, endSeqInclusive: 7, finalAssistantMessageSeq: 7, toolsRan: false },
      }),
    );
  });

  it('serializes runtime transcript projections so tool-boundary flushes complete before later transcript rows', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    let releaseStreamCommit!: () => void;
    const streamCommitReleased = new Promise<void>((resolve) => {
      releaseStreamCommit = resolve;
    });
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted = vi.fn(async (_provider, body, opts) => {
      if (
        body.type === 'message'
        && body.message === 'Before tool.'
        && opts.meta?.happierStreamSegmentV1
      ) {
        await streamCommitReleased;
      }
      return { persisted: true as const, delivered: false as const };
    });
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'cursor',
        providerName: 'Cursor',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-1',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'message-delta',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-1',
            channel: 'assistant',
            text: 'Before tool.',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'tool-call',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-1',
            toolCallId: 'tool-1',
            toolName: 'read_file',
            input: { path: 'README.md' },
          }));
        }),
      },
    };

    const runPromise = runSessionLoopLifecycle(params);

    await vi.waitFor(() => {
      expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
        'cursor',
        { type: 'message', message: 'Before tool.' },
        expect.objectContaining({
          meta: expect.objectContaining({
            happierStreamSegmentV1: expect.objectContaining({
              segmentState: 'streaming',
            }),
          }),
        }),
      );
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(session.enqueueAgentMessageCommitted).not.toHaveBeenCalledWith(
      'cursor',
      expect.objectContaining({ type: 'tool-call' }),
      expect.objectContaining({ localId: expect.stringMatching(/^acp-call-v1:/) }),
    );

    releaseStreamCommit();
    await runPromise;

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'cursor',
      expect.objectContaining({ type: 'tool-call' }),
      expect.objectContaining({ localId: expect.stringMatching(/^acp-call-v1:/) }),
    );
  });

  it('wires normalized provider tool evidence into the durable canonical Diff transcript', async () => {
    const baseParams = createLifecycleParams({
      policyAgentId: 'codex',
      checkpointToolSource: { protocol: 'native', agent: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      config: {
        ...baseParams.config,
        agentMessageType: 'codex',
      },
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 1,
            turnId: 'host-turn-1', startedBy: 'provider',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'tool-call', sessionId: 'session-1', emittedAtMs: 2,
            turnId: 'host-turn-1', toolCallId: 'edit-1', toolName: 'Edit',
            input: { file_path: 'src/real-wire.ts', old_string: 'before', new_string: 'after' },
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'tool-result', sessionId: 'session-1', emittedAtMs: 3,
            turnId: 'host-turn-1', toolCallId: 'edit-1', output: { status: 'completed' },
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete', sessionId: 'session-1', emittedAtMs: 4,
            turnId: 'host-turn-1', agentTurnId: 'provider-turn-1',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(baseParams.session.enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({
        type: 'tool-call',
        name: 'Diff',
        input: expect.objectContaining({
          files: [expect.objectContaining({
            file_path: 'src/real-wire.ts',
            oldText: 'before',
            newText: 'after',
            provider: 'codex',
            provider_turn_id: 'provider-turn-1',
          })],
          _happier: expect.objectContaining({
            turnId: 'host-turn-1',
            provider: 'codex',
          }),
        }),
      }),
      expect.objectContaining({
        localId: expect.stringMatching(/^turn-diff-.*:tool-call$/),
      }),
    );
  });

});

describe('runSessionLoopLifecycle required transcript admission', () => {
  it.each(['turn-complete', 'turn-failed'] as const)('settles %s as failed after required tool output cannot be saved', async kind => {
    loggerDebugMock.mockClear();
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted.mockImplementation(async (_provider, body) => ({
      persisted: body.type !== 'tool-result',
      delivered: false,
    }));
    const notifyDaemonConnectedServiceTurnLifecycleFn = vi.fn<NotifyDaemonConnectedServiceTurnLifecycleFn>(async (input) => ({
      status: 'continue' as const,
      turnCustody: {
        status: 'recorded' as const,
        activeTurnId: input.event === 'task_started' ? input.turnId ?? null : null,
      },
    }));
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: { ...baseParams.opts, startedBy: 'daemon' },
      deps: {
        ...baseParams.deps,
        notifyDaemonConnectedServiceTurnLifecycleFn,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-required-output',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'tool-result',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-required-output',
            toolCallId: 'tool-1',
            output: { text: 'stable result' },
          }));
          await new Promise((resolve) => setImmediate(resolve));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind,
            ...(kind === 'turn-failed' ? {
              diagnostic: {
                code: 'usage_limit', severity: 'error', message: 'Usage limit reached',
                details: { v: 1, source: 'usage_limit' },
              },
            } : {}),
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-required-output',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete',
      turnId: 'turn-required-output',
    }));
    const turnFailures = session.enqueueSessionTurnMutation.mock.calls.filter(([mutation]) =>
      mutation.action === 'fail' && mutation.turnId === 'turn-required-output');
    expect(turnFailures).toEqual([[expect.objectContaining({
      issue: expect.objectContaining(kind === 'turn-failed'
        ? { code: 'usage_limit', source: 'usage_limit' }
        : { code: 'runtime_transcript_required_admission_failed', source: 'stream_error' }),
    })]]);
    expect(loggerDebugMock).toHaveBeenCalledWith(
      '[Test] Required runtime transcript admission failed',
      expect.objectContaining({ eventKind: 'tool-result' }),
    );
    if (kind === 'turn-failed') {
      const failureNotices = session.enqueueAgentMessageCommitted.mock.calls.filter(([, body]) =>
        body.type === 'message' && body.message.includes('Usage limit reached'));
      expect(failureNotices).toHaveLength(1);
    }
    expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenCalledWith(expect.objectContaining({
      event: 'assistant_message_end',
      turnId: 'turn-required-output',
      terminalStatus: 'failed',
    }));
  });

  it.each([{}, { sidechainId: 'child-1' }, { sidechainId: 'child-1', turnId: 'turn-required-output' }])('keeps session-scoped tool admission loss separate from foreground success: %j', async (scope) => {
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const session = baseParams.session as unknown as {
      enqueueAgentMessageCommitted: ReturnType<typeof vi.fn>;
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
    };
    session.enqueueAgentMessageCommitted.mockImplementation(async (_provider, body) => ({
      persisted: body.type !== 'tool-result',
      delivered: false,
    }));
    const notifyDaemonConnectedServiceTurnLifecycleFn = vi.fn<NotifyDaemonConnectedServiceTurnLifecycleFn>(async (input) => ({
      status: 'continue' as const,
      turnCustody: {
        status: 'recorded' as const,
        activeTurnId: input.event === 'task_started' ? input.turnId ?? null : null,
      },
    }));
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      opts: { ...baseParams.opts, startedBy: 'daemon' },
      deps: {
        ...baseParams.deps,
        notifyDaemonConnectedServiceTurnLifecycleFn,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-required-output',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'tool-result',
            sessionId: 'session-1',
            emittedAtMs: 2,
            ...scope,
            toolCallId: 'tool-1',
            output: { text: 'stable result' },
          }));
          await new Promise((resolve) => setImmediate(resolve));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-required-output',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueAgentMessageCommitted).toHaveBeenCalledWith('cursor',
      expect.objectContaining({ type: 'tool-result', callId: 'tool-1' }), expect.anything());
    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete',
      turnId: 'turn-required-output',
    }));
    expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({
      action: 'fail',
      turnId: 'turn-required-output',
      issue: expect.objectContaining({
        code: 'runtime_transcript_required_admission_failed',
        source: 'stream_error',
      }),
    }));
    expect(notifyDaemonConnectedServiceTurnLifecycleFn).toHaveBeenCalledWith(expect.objectContaining({
      event: 'assistant_message_end',
      turnId: 'turn-required-output',
      terminalStatus: 'completed',
    }));
  });

  it('keeps ephemeral progress loss non-fatal for terminal success', async () => {
    const baseParams = createLifecycleParams({ policyAgentId: 'cursor' });
    let runtimeEventHandler: RuntimeTurnMessageHandler | null = null;
    const runtime = baseParams.runtime as unknown as {
      subscribeRuntimeEvents: ReturnType<typeof vi.fn>;
    };
    runtime.subscribeRuntimeEvents = vi.fn((handler: RuntimeTurnMessageHandler) => {
      runtimeEventHandler = handler;
      return () => undefined;
    });
    const session = baseParams.session as unknown as {
      enqueueSessionTurnMutation: ReturnType<typeof vi.fn>;
      sendAgentMessageEphemeral: ReturnType<typeof vi.fn>;
      getEphemeralStreamConnectionEpoch: ReturnType<typeof vi.fn>;
    };
    session.sendAgentMessageEphemeral = vi.fn(async () => ({
      accepted: false as const,
      epoch: 1,
      reason: 'disconnected' as const,
    }));
    session.getEphemeralStreamConnectionEpoch = vi.fn(() => 1);
    const params: SessionLoopLifecycleParams = {
      ...baseParams,
      deps: {
        ...baseParams.deps,
        runPermissionModePromptLoopFn: vi.fn(async () => {
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 1,
            turnId: 'turn-ephemeral-progress',
            startedBy: 'host',
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'tool-progress',
            sessionId: 'session-1',
            emittedAtMs: 2,
            turnId: 'turn-ephemeral-progress',
            toolCallId: 'tool-1',
            progress: { toolName: 'Read', status: 'running' },
          }));
          runtimeEventHandler?.(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 3,
            turnId: 'turn-ephemeral-progress',
          }));
        }),
      },
    };

    await runSessionLoopLifecycle(params);

    expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete',
      turnId: 'turn-ephemeral-progress',
    }));
  });

  it('keeps a valid reply pending until an ACK inside the transcript transport budget', async () => {
    const { configuration } = await import('@/configuration');
    const { createRuntimeSessionClientDurableMutationOutbox } = await import('@/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox');
    const { createTranscriptMessageAppendMutation } = await import('@/api/session/client/transport/mutations/sessionClientDurableMutationTypes');
    const fixtureDir = await mkdtemp(join(tmpdir(), 'happier-transcript-drain-owner-'));
    const serverDirDescriptor = Object.getOwnPropertyDescriptor(configuration, 'activeServerDir')!;
    // The isolated filesystem location and the socket are environment/OS/network boundaries.
    Object.defineProperty(configuration, 'activeServerDir', {
      configurable: serverDirDescriptor.configurable, enumerable: serverDirDescriptor.enumerable, get: () => fixtureDir,
    });
    vi.stubEnv('HAPPIER_SESSION_SOCKET_ACK_TIMEOUT_MS', '10000');
    let acknowledge!: () => void;
    const acknowledgement = new Promise<void>((resolve) => { acknowledge = resolve; });
    let reportDeliveryStarted!: () => void;
    const deliveryStarted = new Promise<void>((resolve) => { reportDeliveryStarted = resolve; });
    let nextServerSequence = 47;
    const socket = {
      connected: true,
      emit: () => undefined,
      timeout(ms: number) { expect(ms).toBe(10_000); return this; },
      async emitWithAck(_event: string, payload: unknown) {
        // The Socket.IO boundary accepts an untyped payload; production codecs remain real.
        const observation = payload as Readonly<{ localId: string }>;
        reportDeliveryStarted();
        await acknowledgement;
        const seq = nextServerSequence++;
        return { ok: true, status: 'observed', id: `server-reply-${seq}`, seq,
          localId: observation.localId, didWrite: true, ingestedAt: Date.now() };
      },
    };
    const outbox = createRuntimeSessionClientDurableMutationOutbox({
      token: 'test-token', serverUrl: 'https://api.test.invalid', sessionId: 'session-1',
      getSocket: () => socket, requestReconnect: () => undefined, flushOnReady: false,
    });
    let runPromise: ReturnType<typeof runSessionLoopLifecycle> | null = null;
    try {
      await outbox.setSessionSyncPendingInputServerContract({
        mode: 'session_sync_v2_pending_input_v1', runtimeActivity: 'v2', pendingInput: 'v1',
        publisherAuthority: 'indeterminate', sessionConnectionEpoch: 1, socket,
        transcriptTransport: { mode: 'session_transcript_observation_v1' },
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        (mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
      );
      let nativeListener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let nativeDisposed = false;
      const provider: AgentSessionRuntime = {
        async send() { throw new Error('This provider-owned turn has no host prompt'); },
        watch(listener) { nativeListener = listener; return { dispose() { nativeListener = undefined; } }; },
        dispose() { nativeDisposed = true; },
      };
      const runtime = openAgentRuntime(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
        context: {} as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
      const committedBodies: unknown[] = [];
      const session = Object.assign(base.session, {
        sendAgentMessageEphemeral: () => ({ accepted: true as const, epoch: 0 }),
        enqueueAgentMessageCommitted: async (...[_provider, body, options]: Parameters<NonNullable<SessionLoopLifecycleParams['session']['enqueueAgentMessageCommitted']>>) => {
          committedBodies.push(body);
          return await outbox.enqueueTranscriptMessage(createTranscriptMessageAppendMutation({
            sessionId: 'session-1', localId: options.localId,
            content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider: _provider, body, meta: options.meta }) },
            messageRole: 'agent',
            createdAt: options.createdAt ?? Date.now(), updatedAt: options.updatedAt,
            provenance: options.provenance,
          }), options.admission === undefined ? undefined : { admission: options.admission });
        },
      });
      runPromise = runSessionLoopLifecycle({
        ...base, session, runtime, hookRuntime: runtime,
        permissionModeState: { ...base.permissionModeState, messageQueue: queue },
        deps: {
          ...base.deps,
          registerRunnerTerminationHandlersFn: (options) => registerRunnerTerminationHandlers({
            ...options, processLifecycleOwnership: 'caller', sessionExitReport: null,
            exit: () => undefined,
          }),
        },
      });
      await vi.waitFor(() => {
        expect(base.deps.registerKillSessionHandlerFn).toHaveBeenCalled();
        expect(nativeListener).toBeTypeOf('function');
      });
      for (const event of [
        { kind: 'turn-start', turnId: 'host-reply-turn', agentTurnId: 'native-reply-turn', startedBy: 'provider' },
        { kind: 'message-delta', turnId: 'host-reply-turn', channel: 'assistant', text: 'QA_HOST_R6_OK' },
        { kind: 'tool-call', turnId: 'host-reply-turn', toolCallId: 'call-after-reply', toolName: 'Read', input: { path: 'README.md' } },
        { kind: 'turn-complete', turnId: 'host-reply-turn', agentTurnId: 'native-reply-turn' },
        { kind: 'runtime-ended', cause: 'providerEnded', retryable: false },
      ]) nativeListener?.(canonicalRuntimeEvent({ ...event, sessionId: 'session-1', emittedAtMs: Date.now() }));
      await vi.waitFor(() => expect(committedBodies).toHaveLength(1));
      await deliveryStarted;
      await vi.advanceTimersByTimeAsync(6_000);
      expect(committedBodies).toEqual([{ type: 'message', message: 'QA_HOST_R6_OK' }]);
      expect(base.deps.cleanupBackendRunResourcesFn).not.toHaveBeenCalled();
      expect(nativeDisposed).toBe(true);
      expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'fail' }));
      expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'complete' }));
      acknowledge();
      await runPromise;
      expect(committedBodies).toEqual([
        { type: 'message', message: 'QA_HOST_R6_OK' },
        expect.objectContaining({ type: 'tool-call', callId: 'call-after-reply', name: 'Read' }),
        expect.objectContaining({ type: 'tool-result', callId: 'call-after-reply', isError: true,
          output: expect.objectContaining({ status: 'failed' }) }),
      ]);
      expect(base.deps.cleanupBackendRunResourcesFn).toHaveBeenCalled();
      expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({ action: 'complete' }));
      expect(session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'fail' }));
    } finally {
      acknowledge();
      if (runPromise) await runPromise;
      await outbox.close();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      Object.defineProperty(configuration, 'activeServerDir', serverDirDescriptor);
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });
});
