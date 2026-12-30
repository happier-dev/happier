import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { areSameAgentRoutingIdentity, indexAgentRoutingIdsByContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { configuration } from '@/configuration';
import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
  readAgentRuntimeDaemonServiceAuthority,
  readCurrentRunnerAgentRuntimeDaemonServiceAuthority,
  type AgentRuntimeDaemonServiceAuthorityDocumentV2,
  type AgentRuntimeDaemonServiceAuthorityExpectedInput } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { resolveInvocationContributionPolicyFacts } from '@/plugins/runtime/policy/evaluate';
import type { ExecutionRunRpcHandlerContext } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { createRunnerAgentSessionRuntimeSource } from './runnerAgentSessionRuntimeSource';
import { dispatchAgentRuntimeDaemonServiceRequestForCurrentRunner, dispatchResolvedAuthority, runnerDaemonDispatchAuthorityChanged } from './agentRuntimeDaemonServiceAuthorityClient';
import { NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { cleanupProviderLaunchAfterRefusal } from '@/providers/lifecycle/prepareDirectLaunch';
import type { AgentRuntimeDaemonServiceRequestV1, AgentRuntimeDaemonServiceResponseV1 } from './agentRuntimeDaemonServiceProtocol';
import type { RunnerExecutionRunSnapshotV1 } from './executionRunSnapshotProtocol';
import { ExecutionRunScmCommitMessageScopeV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { bindBackgroundTaskBrokerRequest, bindBackgroundTaskGeneration } from '@/providers/broker/backgroundTaskRequest';
import { createExecutionRunCodedError } from '@/agent/runtime/bridges/executionRun/errors';
import type { ExecutionRunProviderLaunchServices } from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import type { ExecutionRunNativeOfferedModelReader, PrepareExecutionRunWorkspaceTarget } from '@/agent/runtime/bridges/executionRun/executionRunTypes';

type SnapshotOperation = AgentRuntimeDaemonServiceRequestV1['operation'];
type SnapshotServiceDispatch = (operation: SnapshotOperation) =>
  Promise<Extract<AgentRuntimeDaemonServiceResponseV1, { ok: true }>['result']>;

/** The runner's profile lifecycle stays local; preparation reads retain daemon custody. */
export function createRunnerExecutionRunProfileCatalog(input: Readonly<{
  snapshot: RunnerExecutionRunSnapshotV1;
  sessionId: string;
  machineId?: string;
  engineRegistry: Awaited<ReturnType<typeof resolveCliEngineRegistry>>;
  dispatch: SnapshotServiceDispatch;
}>) {
  return buildExecutionRunProfileCatalog(input.snapshot.profiles, {
    agentRoutingIds: indexAgentRoutingIdsByContributionIdentity(input.engineRegistry.contributions.agentDefinitionsById.values()),
    resolvePolicyFacts: ({ agentId }) => resolveInvocationContributionPolicyFacts({ sessionId: input.sessionId,
      facts: { 'session.agentId': agentId, ...(input.machineId ? { 'machine.id': input.machineId } : {}) } }),
    resolveReviewScmScope: async params => {
      const result = await input.dispatch({ kind: 'execution_run.review_scm_scope.resolve_v1', ...params });
      if (result.kind !== 'execution_run.review_scm_scope') throw new PluginError({
        code: 'execution_run_contribution_snapshot_unavailable', message: 'Execution Run SCM preparation is unavailable' });
      return result.scope;
    },
    loadScmCommitMessageContext: async params => {
      const { scope, ...limits } = params;
      const result = await input.dispatch({ ...limits, kind: 'execution_run.commit_message_context.resolve_v1',
        ...(scope === undefined ? {} : { scope: ExecutionRunScmCommitMessageScopeV1Schema.parse(scope) }),
      });
      if (result.kind !== 'execution_run.commit_message_context') throw new PluginError({
        code: 'execution_run_contribution_snapshot_unavailable', message: 'Execution Run SCM preparation is unavailable' });
      return result.context;
    },
    captureScmCommitTarget: async params => {
      const result = await input.dispatch({ kind: 'execution_run.scm_commit_target.capture_v1', ...params });
      if (result.kind !== 'execution_run.scm_commit_target') throw new PluginError({
        code: 'execution_run_contribution_snapshot_unavailable', message: 'Execution Run SCM preparation is unavailable' });
      return result.capture;
    },
    resolvePromptAssetBlocks: async ({ promptAsset }) => {
      const result = await input.dispatch({ kind: 'turn_contributions.resolve', requestId: input.snapshot.snapshotId,
        request: { kind: 'prompt', selectedAsset: promptAsset,
          ...(input.machineId ? { machineId: input.machineId } : {}) } });
      if (result.kind !== 'turn_contributions' || result.contributions.kind !== 'prompt') throw new PluginError({
        code: 'execution_run_contribution_snapshot_unavailable', message: 'Execution Run prompt preparation is unavailable' });
      return result.contributions.promptAssetBlocks;
    },
  });
}

/** The daemon's answer to whether the sharing of a Run's own model was withdrawn. Null when it stands or nobody could be asked. */
export async function readRunnerExecutionRunModelWithdrawal(input: Readonly<{
  sessionId: string; model: Readonly<{ resourceId: string; teamId: string | null }>; signal: AbortSignal;
}>): Promise<'team' | 'personal' | null> {
  const path = sessionProcessEnvironment()[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY];
  if (!path) return null;
  const { sessionId, model, signal } = input;
  const response = await dispatchAgentRuntimeDaemonServiceRequestForCurrentRunner({
    authority: { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing, path, sessionId },
    signal, createRequest: token => ({ v: 1, context: { token, sessionId },
      operation: { kind: 'execution_run.model_withdrawal.read_v1', model } }),
  });
  return response?.ok && response.result.kind === 'execution_run.model_withdrawal' ? response.result.credentialScope : null;
}

export function createRunnerExecutionRunSnapshotResolver(input: Readonly<{ sessionId: string; machineId?: string }>):
  NonNullable<ExecutionRunRpcHandlerContext['resolveExecutionRunProfileCatalog']> {
  const unavailable = () => { throw new PluginError({ code: 'execution_run_contribution_snapshot_unavailable',
    message: 'Execution Run executable snapshot is unavailable' }); };
  return async (backendTarget, runnerAgentTarget, nativeRequester, pickedSecretNames, scmRequesterAccountId) => {
    const path = sessionProcessEnvironment()[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY];
    if (!path) return unavailable();
    const current = await readCurrentRunnerAgentRuntimeDaemonServiceAuthority({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path, expectedSessionId: input.sessionId });
    if (!current) return unavailable();
    const authority: AgentRuntimeDaemonServiceAuthorityExpectedInput = {
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path, sessionId: input.sessionId, runner: current.runner, retainedAgent: current.retainedAgent,
    };
    const dispatch = async (endpoint: AgentRuntimeDaemonServiceAuthorityDocumentV2,
      operation: SnapshotOperation, executionRunSnapshotId?: string, signal?: AbortSignal) => {
      const response = await dispatchResolvedAuthority({
        authority: executionRunSnapshotId ? { ...authority, executionRunSnapshotId } : authority,
        timeoutMs: null, signal,
        createRequest: token => ({ v: 1, context: { token, sessionId: input.sessionId }, operation }),
      }, endpoint);
      if (!response.ok) {
        // The requested id is safe to name without forwarding daemon exception text.
        const missingBackend = response.error.code === 'target_unavailable'
          && operation.kind === 'execution_run.snapshot.acquire_v1' ? operation.backendTarget?.backendId : undefined;
        throw new PluginError({
          code: response.error.code,
          message: missingBackend ? `Agent '${missingBackend}' is unavailable.` : response.error.code,
          ...(response.error.retryable === undefined ? {} : { retryable: response.error.retryable }),
          ...(response.error.cause ? { details: { cause: response.error.cause } } : {}),
          ...(response.error.failureCause ? { failureCause: response.error.failureCause } : {}),
        }, response.error.cause ? { cause: response.error.cause } : undefined);
      }
      return response.result;
    };
    const acquireRequest = { kind: 'execution_run.snapshot.acquire_v1',
      ...(backendTarget ? { backendTarget: readBackendTargetRefV2(backendTarget) } : {}),
      ...(runnerAgentTarget ? { runnerAgentTarget } : {}),
      ...(nativeRequester !== undefined ? { nativeRequester } : {}),
      ...(scmRequesterAccountId ? { scmRequesterAccountId } : {}),
      ...(pickedSecretNames?.length ? { pickedSecretNames: [...pickedSecretNames] } : {}) } satisfies SnapshotOperation;
    const acquire = async (endpoint: AgentRuntimeDaemonServiceAuthorityDocumentV2) => {
      const snapshot = await dispatch(endpoint, acquireRequest);
      return snapshot.kind === 'execution_run.snapshot' ? snapshot : unavailable();
    };
    const snapshot = await acquire(current);
    let daemonSnapshot: { endpoint: AgentRuntimeDaemonServiceAuthorityDocumentV2; id: Promise<string> } | undefined =
      { endpoint: current, id: Promise.resolve(snapshot.snapshotId) };
    const resolveExecutionRunSnapshotId = (endpoint: AgentRuntimeDaemonServiceAuthorityDocumentV2, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      if (!daemonSnapshot || runnerDaemonDispatchAuthorityChanged(endpoint, daemonSnapshot.endpoint)) {
        const id = acquire(endpoint).then(result => result.snapshotId).catch(error => {
          if (daemonSnapshot?.id === id) daemonSnapshot = undefined;
          throw error;
        });
        daemonSnapshot = { endpoint, id };
      }
      return raceWithAbort(daemonSnapshot.id, signal);
    };
    const readSnapshot = async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const endpoint = await readAgentRuntimeDaemonServiceAuthority(authority);
      if (!endpoint) throw new PluginError({ code: NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE,
        message: NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE,
        failureCause: { phase: 'agent_runtime.authority_read', errorClass: 'Error', errorCode: null, httpStatus: null },
      });
      return { endpoint, snapshotId: await resolveExecutionRunSnapshotId(endpoint, signal) };
    };
    const dispatchSnapshot = async (operation: SnapshotOperation, signal?: AbortSignal) => {
      const { endpoint, snapshotId } = await readSnapshot(signal);
      return dispatch(endpoint, operation.kind === 'turn_contributions.resolve' ? { ...operation, requestId: snapshotId } : operation,
        snapshotId, signal);
    };
    let source: Awaited<ReturnType<typeof createRunnerAgentSessionRuntimeSource>> = null;
    let runnerSource: Awaited<ReturnType<typeof createRunnerAgentSessionRuntimeSource>> = null;
    const releaseDaemon = async () => {
      const endpoint = await readAgentRuntimeDaemonServiceAuthority(authority);
      const binding = daemonSnapshot;
      if (!endpoint || !binding || runnerDaemonDispatchAuthorityChanged(endpoint, binding.endpoint)) return;
      const snapshotId = await binding.id.catch(() => undefined);
      if (!snapshotId) return;
      const result = await dispatch(endpoint, { kind: 'execution_run.snapshot.release_v1', snapshotId });
      if (result.kind !== 'execution_run.snapshot.released') return unavailable();
    };
    const releaseSources = async () => {
      try { await runnerSource?.retire?.(); } finally {
        try { await source?.retire?.(); } finally { await releaseDaemon(); }
      }
    };
    try {
      // Verify the originating endpoint as part of each source's compulsory
      // authority read, before its retained Agent custody is opened.
      if (snapshot.agent) {
        source = await createRunnerAgentSessionRuntimeSource({
          happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
          authorityFilePath: path, expectedSessionId: input.sessionId, expectedDaemonEndpoint: current,
          occurrenceId: snapshot.agent.descriptor.occurrenceId,
          runtimeAuthority: snapshot.agent.descriptor.runtimeAuthority,
          executionRunSnapshot: snapshot, resolveExecutionRunSnapshotId,
        });
        if (!source) return unavailable();
      } else if (backendTarget) return unavailable();
      // Both roles can select the same admitted Agent. Its existing source
      // serves both roles; registering it twice makes the catalog reject it.
      if (snapshot.runnerAgent && (!snapshot.agent || !areSameAgentRoutingIdentity(
        snapshot.agent.descriptor.agentId, snapshot.runnerAgent.descriptor.agentId,
      ))) {
        runnerSource = await createRunnerAgentSessionRuntimeSource({
          happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
          authorityFilePath: path, expectedSessionId: input.sessionId, expectedDaemonEndpoint: current,
          occurrenceId: snapshot.runnerAgent.descriptor.occurrenceId,
          runtimeAuthority: snapshot.runnerAgent.descriptor.runtimeAuthority,
          executionRunSnapshot: { ...snapshot, agent: snapshot.runnerAgent }, resolveExecutionRunSnapshotId,
        });
        if (!runnerSource) return unavailable();
      }
      const engineRegistry = await resolveCliEngineRegistry({
        contributes: createResolvedContributionRegistry({ agents: [...(source ? [source.agentContribution] : []), ...(runnerSource ? [runnerSource.agentContribution] : [])] }),
        ...(source ? { backendId: source.identity.backendId, runnerAgentSessionRuntimeSource: source,
          requireRunnerAgentSessionRuntimeSource: true,
          runnerAgentSessionRuntimeSources: runnerSource ? [runnerSource] : [] } : {}),
      });
      const profileCatalog = createRunnerExecutionRunProfileCatalog({ snapshot, engineRegistry, ...input,
        dispatch: dispatchSnapshot });
      const providerRefusal = (refusal: Readonly<{ providerError: ProviderErrorV1; childChoiceRequired: boolean }>): never => {
        const code = refusal.childChoiceRequired ? 'execution_run_child_choice_required' : refusal.providerError.code;
        throw Object.assign(createExecutionRunCodedError(code, describeProviderRefusalV1(refusal.providerError)),
          { code, details: { providerError: refusal.providerError } });
      };
      const providerLaunch: ExecutionRunProviderLaunchServices = {
        async prepareLaunch(request, signal) {
          const preparation = { kind: 'execution_run.provider.prepare_v1', ...request,
            backendTarget: readBackendTargetRefV2(request.backendTarget) } satisfies SnapshotOperation;
          const prepareAt = async (binding: Awaited<ReturnType<typeof readSnapshot>>, prepareSignal?: AbortSignal) => {
            const result = await dispatch(binding.endpoint, preparation, binding.snapshotId, prepareSignal);
            if (result.kind !== 'execution_run.provider.prepared') return unavailable();
            if (!result.ok) return providerRefusal(result);
            return result;
          };
          const initialBinding = await readSnapshot(signal);
          const result = await prepareAt(initialBinding, signal);
          let prepared = { ...initialBinding, result };
          const readPreparedSnapshot = async (operationSignal?: AbortSignal) => {
            const binding = await readSnapshot(operationSignal);
            if (binding.snapshotId !== prepared.snapshotId) {
              // Restore only daemon custody. The running Agent keeps its original launch material.
              prepared = { ...binding, result: await prepareAt(binding, operationSignal) };
            }
            return prepared;
          };
          const environment: Record<string, string> = {};
          const unsetEnvKeys: string[] = [];
          for (const entry of result.environmentOverlay) {
            if (entry.value === null) unsetEnvKeys.push(entry.name);
            else environment[entry.name] = entry.value;
          }
          const endpoint = result.voiceStreamingEndpoint;
          const redaction = createProviderRedactionLease({ values: endpoint
            ? [...result.additionalRedactionValues, endpoint.credentialValue] : result.additionalRedactionValues });
          let closed = false;
          return Object.freeze({ environment: Object.freeze(environment), unsetEnvKeys: Object.freeze(unsetEnvKeys),
            ...(result.connectedServices !== undefined ? { connectedServices: result.connectedServices } : {}),
            ...(result.retainedConnectedServices ? { retainedConnectedServices: result.retainedConnectedServices } : {}),
            providerBinding: result.providerBinding, additionalRedactionValues: result.additionalRedactionValues,
            ...(result.ordinaryNativeHome ? { ordinaryNativeHome: result.ordinaryNativeHome } : {}),
            ...(endpoint ? { generateBackgroundTaskText: bindBackgroundTaskGeneration({ ...endpoint,
              configOptions: request.sessionConfigOptionOverrides, redaction,
              request: async (path, init) => {
                const operationSignal = signal && init.signal ? AbortSignal.any([signal, init.signal]) : init.signal ?? signal;
                const current = (await readPreparedSnapshot(operationSignal)).result.voiceStreamingEndpoint;
                if (!current) throw createExecutionRunCodedError('provider_endpoint_unavailable', 'provider_endpoint_unavailable');
                redaction.add([current.credentialValue]);
                return bindBackgroundTaskBrokerRequest(current)(path, { ...init, signal: operationSignal });
              },
            }) } : result.backgroundTaskGeneration ? { generateBackgroundTaskText: async (prompt: string, generationSignal: AbortSignal) => {
              const operationSignal = signal ? AbortSignal.any([signal, generationSignal]) : generationSignal;
              const { endpoint, snapshotId } = await readPreparedSnapshot(operationSignal);
              const generated = await dispatch(endpoint, { kind: 'execution_run.provider.generate_background_task_v1', prompt },
                snapshotId, operationSignal);
              if (generated.kind !== 'execution_run.provider.background_task_result') return unavailable();
              if (!generated.result.ok) {
                const { code, providerError } = generated.result;
                throw Object.assign(createExecutionRunCodedError(code, providerError ? describeProviderRefusalV1(providerError) : code),
                  providerError ? { details: { providerError } } : {});
              }
              return generated.result.text;
            } } : {}),
            sanitizeDiagnosticText: redaction.snapshotRedactor(),
            revalidateBeforeCommit: async (commitSignal?: AbortSignal) => {
              const operationSignal = commitSignal && signal ? AbortSignal.any([signal, commitSignal]) : commitSignal ?? signal;
              const { endpoint, snapshotId } = await readPreparedSnapshot(operationSignal);
              const current = await dispatch(endpoint, { kind: 'execution_run.provider.revalidate_v1' }, snapshotId, operationSignal);
              if (current.kind !== 'execution_run.provider.revalidated') return unavailable();
              return current.result;
            },
            cleanupOnExit: async () => {
              if (closed) return;
              try {
                const endpoint = await readAgentRuntimeDaemonServiceAuthority(authority);
                if (endpoint && !runnerDaemonDispatchAuthorityChanged(endpoint, prepared.endpoint)) {
                  const result = await dispatch(endpoint, { kind: 'execution_run.provider.release_v1' }, prepared.snapshotId);
                  if (result.kind !== 'execution_run.provider.released') return unavailable();
                }
                closed = true;
              } finally {
                redaction.close();
              }
            },
          });
        },
      };
      const ready = await readCurrentRunnerAgentRuntimeDaemonServiceAuthority({
        happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path, expectedSessionId: input.sessionId });
      if (!ready || runnerDaemonDispatchAuthorityChanged(ready, current)) return unavailable();
      let released = false;
      const readNativeOfferedModel: ExecutionRunNativeOfferedModelReader = async (request, signal) => {
        const result = await dispatchSnapshot({ kind: 'execution_run.native_offered_model.read_v1', ...request,
          backendTarget: readBackendTargetRefV2(request.backendTarget) }, signal);
        if (result.kind !== 'execution_run.native_offered_model') return unavailable();
        return result.model ?? undefined;
      };
      const prepareWorkspaceTarget: PrepareExecutionRunWorkspaceTarget = async (draft, signal) => {
        const response = await dispatchSnapshot({ kind: 'execution_run.shared_workspace.prepare_v1', draft }, signal);
        if (response.kind !== 'execution_run.shared_workspace.prepared') return unavailable();
        return response.result;
      };
      return { profileCatalog, engineRegistry, providerLaunch, readNativeOfferedModel, prepareWorkspaceTarget,
        nativeModelRegistry: engineRegistry.contributions, release: async () => {
        if (released) return;
        await releaseSources();
        released = true;
      } };
    } catch (error) {
      await cleanupProviderLaunchAfterRefusal(releaseSources);
      throw error;
    }
  };
}
