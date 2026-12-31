import { createRunnerIsolationIdentity } from './runnerIsolationIdentity';
import { prepareAdmittedSessionNativeIdentity, readSessionAgentIsolationPolicy } from '@/daemon/agentIsolation/sessionPreparation';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { prepareSessionDirectoryEffect, type OpenSessionDirectoryEffect } from '@/rpc/handlers/fileSystem/sessionDirectoryEffect';
import { resolveExecutionRunRuntimeBackendTarget } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import {
  buildExecutionRunProfileCatalog, readRuntimeExecutionRunProfileContributions,
} from '@/agent/executionRuns/profiles/intentRegistry';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { resolveRunnerAgentSessionDescriptorForLease } from '@/daemon/spawn/prepareAgentRuntimeSessionBridge';
import type { PluginReloadController, PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { RunnerExecutionRunSnapshotV1Schema, type RunnerExecutionRunSnapshotV1, type ExecutionRunNativeRequesterIdentity } from '@/agent/runtime/session/process/executionRunSnapshotProtocol';
import type { AgentRuntimeDaemonServiceRoutes } from '@/daemon/controlServer';
import type { TrackedSession } from '@/daemon/types';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { resolveDefaultScmBackendRegistry } from '@/scm/scmBackendCatalog';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { resolveSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { runWithWorkspaceSourceDemand, selectWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { loadScmCommitMessageContext } from '@/agent/runtime/bridges/executionRun/kinds/scmCommitMessage/loadScmCommitMessageContext';
import { captureScmComparisonCommitTarget } from '@/scm/comparisons/captureScmComparison';
import { type ProviderErrorV1, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import type { BackgroundTaskStreamingEndpoint } from '@/providers/broker/backgroundTaskRequest';
import type { ExecutionRunProviderLaunchRequest } from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import { createRunnerExecutionRunProviderLaunchServices, projectRunnerExecutionRunProviderLaunch,
  type RunnerExecutionRunProviderPreparation, type RunnerPreparedExecutionRunProviderLaunch } from './runnerExecutionRunProviderLaunch';
import { readNativeExecutionRunOfferedModel } from '@/agent/runtime/bridges/executionRun/structuredOutputAdmission';
import { areExecutionRunBackendTargetsEqual } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { convertBackendTargetRefV2ToV1 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readExecutionRunFactoryBinding } from '@/plugins/runtime/lifecycle/contributions/targetAgents';
import { readExecutionRunErrorCode, readExecutionRunProviderRefusal } from '@/agent/runtime/bridges/executionRun/errors';

type Context = Parameters<AgentRuntimeDaemonServiceRoutes['dispatch']>[1];
type Request = Parameters<AgentRuntimeDaemonServiceRoutes['dispatch']>[0];
type Held = Readonly<{ context: Context;
  snapshot: Readonly<{
    runtimeRegistry: PluginRuntimeRegistryLease['registry'];
    runtimeRegistryLease: PluginRuntimeRegistryLease;
  }>;
  projection: ReturnType<typeof RunnerExecutionRunSnapshotV1Schema.parse>;
  backendTarget?: ExecutionRunProviderLaunchRequest['backendTarget'];
  nativeRequester?: ExecutionRunNativeRequesterIdentity | null;
  scmRequesterAccountId?: string;
  pickedSecretNames?: readonly string[];
  /** Aborts when the runner's process ended: nothing asks it anything any more. */
  runnerEnded: AbortController;
  provider: { resources: ReturnType<typeof createProviderLaunchResourceScope>; retired: boolean;
    request?: ExecutionRunProviderLaunchRequest;
    preparation?: Promise<RunnerPreparedExecutionRunProviderLaunch & { voiceStreamingEndpoint?: BackgroundTaskStreamingEndpoint }> };
}>;

/** Where the Session's files are: this computer, or the workspace its placement names. A lost workspace refuses. */
function selectSessionWorkspaceSource(tracked: TrackedSession, custodianAccountId?: string | null): Promise<WorkspaceSource> {
  const inPlace = readSessionCreationCorrespondence(tracked.happySessionMetadataFromLocalWebhook)?.recipe.inPlaceWorkspace;
  if (inPlace?.agent === 'controller') {
    const { agent: _agent, ...workspace } = inPlace;
    const requesterAccountId = (tracked.requesterWorkAttributionV1 ?? tracked.spawnOptions?.requesterWorkAttributionV1)?.accountId
      ?? custodianAccountId;
    return selectWorkspaceSource({ workspace, ...(requesterAccountId ? { requesterAccountId } : {}) }, resolveSessionTargetWorkspace);
  }
  return selectWorkspaceSource({ sessionId: tracked.happySessionId }, resolveSessionTargetWorkspace,
    async () => tracked.spawnOptions?.managedTargetPlacement ? { requiresManagedTarget: true } : {});
}

/** Custody of the canonical producer's leases, never a second Run or catalog registry. */
export function createRunnerExecutionRunSnapshots(input: Readonly<{ controller?: PluginReloadController;
  /** The Account of a Session that names no other requester. */
  custodianAccountId?: string | null;
  sessionDirectory?: Readonly<Pick<Parameters<typeof createRunnerIsolationIdentity>[0],
    'serverId' | 'serverBaseUrl' | 'machineId' | 'credentials' | 'readOrigin' | 'releaseRuntime'> & {
    agentIsolation?: HostAgentIsolationLaunchContext;
    resolveRuntime?(sessionId: string, attribution: TrackedSession['requesterWorkAttributionV1'],
      signal: AbortSignal): ReturnType<NonNullable<Parameters<typeof createRunnerIsolationIdentity>[0]['resolveRuntime']>>;
    open: OpenSessionDirectoryEffect;
  }>;
  resolveProviderPreparation?(request: ExecutionRunProviderLaunchRequest, context: Context): Promise<RunnerExecutionRunProviderPreparation | null>;
  withNativeModelAccount?<T>(context: Context, read: (account: Pick<Parameters<typeof readNativeExecutionRunOfferedModel>[0],
    'accountSettings' | 'promptCredentials' | 'preflightDependencies' | 'withholdAccount'>) => Promise<T>): Promise<T>;
}>) {
  const held = new Map<string, Held>();
  const profileProjections = new WeakMap<PluginRuntimeRegistryLease['registry'], Readonly<{
    contributions: ReturnType<typeof readRuntimeExecutionRunProfileContributions>;
    profiles: RunnerExecutionRunSnapshotV1['profiles'];
  }>>();
  const readProfiles = (registry: PluginRuntimeRegistryLease['registry']) => {
    // Source custody can be withdrawn before the published registry changes.
    // Recheck it per acquisition and reuse only the admitted declarations.
    const contributions = readRuntimeExecutionRunProfileContributions(registry);
    const cached = profileProjections.get(registry);
    if (cached && isDeepStrictEqual(cached.contributions, contributions)) return cached.profiles;
    const catalog = buildExecutionRunProfileCatalog(contributions);
    const profiles = [...catalog.profileDescriptorsById.values()].flatMap(profile =>
      profile.pluginId && profile.sourceCustody
        ? [{ pluginId: profile.pluginId, sourceCustody: profile.sourceCustody, definition: profile.definition }]
        : []);
    profileProjections.set(registry, { contributions, profiles });
    return profiles;
  };
  const unavailable = () => { throw new PluginError({ code: 'execution_run_contribution_snapshot_unavailable',
    message: 'Execution Run executable snapshot is unavailable' }); };
  const read = (snapshotId: string, context: Pick<Context, 'sessionId' | 'runner' | 'retainedAgent'>) => {
    const value = held.get(snapshotId);
    return value && value.context.sessionId === context.sessionId
      && isDeepStrictEqual(value.context.runner, context.runner)
      && isDeepStrictEqual(value.context.retainedAgent, context.retainedAgent) ? value : null;
  };
  const release = async (snapshotId: string) => {
    const value = held.get(snapshotId);
    if (!value) return;
    value.provider.retired = true;
    await value.provider.preparation?.catch(() => undefined);
    await value.provider.resources.release();
    await value.snapshot.runtimeRegistryLease.release();
    held.delete(snapshotId);
  };
  return Object.freeze({
    read,
    async dispatch(request: Request, context: Context) {
      const operation = request.operation;
      if (operation.kind === 'execution_run.snapshot.acquire_v1') {
        if (!context.trackedSession || !await context.isCurrent()) return unavailable();
        context.signal?.throwIfAborted();
        const runtimeRegistryLease = await acquireAuthoritativePluginRuntimeRegistryLease({ controller: input.controller });
        const snapshot = { runtimeRegistry: runtimeRegistryLease.registry, runtimeRegistryLease };
        try {
          const backendId = operation.backendTarget?.backendId ?? null;
          const descriptor = backendId ? await resolveRunnerAgentSessionDescriptorForLease({
            target: operation.backendTarget!, lease: snapshot.runtimeRegistryLease }) : null;
          const registration = descriptor ? snapshot.runtimeRegistry.agentRuntimesByAgentId.get(descriptor.agentId) : null;
          const binding = readExecutionRunFactoryBinding(registration);
          if (operation.backendTarget && (!descriptor || !binding || !registration?.isCurrent())) return unavailable();
          const runnerTarget = operation.runnerAgentTarget
            ? resolveExecutionRunRuntimeBackendTarget(operation.runnerAgentTarget, snapshot.runtimeRegistry.contributes) : null;
          const runnerDescriptor = runnerTarget ? await resolveRunnerAgentSessionDescriptorForLease({
            target: readBackendTargetRefV2(runnerTarget), lease: snapshot.runtimeRegistryLease }) : null;
          const runnerRegistration = runnerDescriptor ? snapshot.runtimeRegistry.agentRuntimesByAgentId.get(runnerDescriptor.agentId) : null;
          const runnerBinding = readExecutionRunFactoryBinding(runnerRegistration);
          if (operation.runnerAgentTarget && (!runnerDescriptor || !runnerBinding || !runnerRegistration?.isCurrent())) return unavailable();
          const projection = RunnerExecutionRunSnapshotV1Schema.parse({ kind: 'execution_run.snapshot', snapshotId: randomUUID(),
            ...(descriptor && binding ? { agent: { descriptor, binding } } : {}),
            ...(runnerDescriptor && runnerBinding ? { runnerAgent: { backendTarget: readBackendTargetRefV2(runnerTarget!), descriptor: runnerDescriptor, binding: runnerBinding } } : {}),
            profiles: readProfiles(snapshot.runtimeRegistry),
          });
          context.signal?.throwIfAborted();
          if (!await context.isCurrent()) return unavailable();
          held.set(projection.snapshotId, { context, snapshot, projection,
            ...(operation.backendTarget ? { backendTarget: operation.backendTarget } : {}),
            nativeRequester: operation.nativeRequester, pickedSecretNames: operation.pickedSecretNames,
            scmRequesterAccountId: operation.scmRequesterAccountId,
            runnerEnded: new AbortController(),
            provider: { resources: createProviderLaunchResourceScope(), retired: false } });
          return { ok: true as const, result: projection };
        } catch (error) {
          await runtimeRegistryLease.release();
          throw error;
        }
      }
      if (operation.kind === 'execution_run.snapshot.release_v1') {
        if (!read(operation.snapshotId, context)) return unavailable();
        await release(operation.snapshotId);
        return { ok: true as const, result: { kind: 'execution_run.snapshot.released' as const } };
      }
      if (operation.kind === 'execution_run.native_offered_model.read_v1') {
        const snapshotId = request.context.executionRunSnapshotId;
        const retained = snapshotId ? read(snapshotId, context) : null;
        const selected = retained?.projection.runnerAgent;
        const agent = selected && areExecutionRunBackendTargetsEqual(selected.backendTarget, operation.backendTarget)
          ? selected : retained?.backendTarget && areExecutionRunBackendTargetsEqual(retained.backendTarget, operation.backendTarget)
            ? retained.projection.agent : undefined;
        if (!retained?.backendTarget || !agent || !input.withNativeModelAccount || !context.trackedSession) return unavailable();
        const registration = retained.snapshot.runtimeRegistry.agentRuntimesByAgentId.get(agent.descriptor.agentId);
        const isCurrent = async () => read(snapshotId!, context) === retained && await context.isCurrent()
          && isDeepStrictEqual(agent.binding, readExecutionRunFactoryBinding(registration)) && registration?.isCurrent();
        if (!await isCurrent()) return unavailable();
        const catalogEntry = await retained.snapshot.runtimeRegistry.acquireAgentCatalogEntry?.(agent.descriptor.agentId);
        if (!catalogEntry || !await isCurrent()) return unavailable();
        const model = await input.withNativeModelAccount(context, async account => await readNativeExecutionRunOfferedModel({
          ...operation, backendTarget: convertBackendTargetRefV2ToV1(operation.backendTarget),
          ...account, catalogEntry, registrySnapshot: retained.snapshot.runtimeRegistry.contributes,
          runtimeCacheKey: retained.snapshot.runtimeRegistry.readPluginOccurrenceId?.(agent.binding.pluginId) ?? undefined,
          createAgentInvocationServices: retained.snapshot.runtimeRegistry.createAgentInvocationServices,
          isCurrent: () => read(snapshotId!, context) === retained && registration?.isCurrent() === true,
          ...(context.signal ? { signal: context.signal } : {}),
        }));
        if (!await isCurrent()) return unavailable();
        return { ok: true as const, result: { kind: 'execution_run.native_offered_model' as const, model: model ?? null } };
      }
      if (operation.kind === 'execution_run.provider.admit_v1' || operation.kind === 'execution_run.provider.prepare_v1'
        || operation.kind === 'execution_run.provider.generate_background_task_v1'
        || operation.kind === 'execution_run.provider.revalidate_v1' || operation.kind === 'execution_run.provider.release_v1') {
        const snapshotId = request.context.executionRunSnapshotId;
        const retained = snapshotId ? read(snapshotId, context) : null;
        if (!retained || !context.trackedSession || !await context.isCurrent()) return unavailable();
        context.signal?.throwIfAborted();
        const provider = retained.provider;
        if (operation.kind === 'execution_run.provider.release_v1') {
          provider.retired = true;
          await provider.preparation?.catch(() => undefined);
          await provider.resources.release();
          return { ok: true as const, result: { kind: 'execution_run.provider.released' as const } };
        }
        if (provider.retired) return unavailable();
        if (operation.kind === 'execution_run.provider.admit_v1') {
          // Older surviving Session runners send this preflight. Acknowledge
          // the active snapshot; only prepare_v1 authorizes the actual launch.
          return { ok: true as const, result: { kind: 'execution_run.provider.admitted' as const, ok: true as const } };
        }
        if (operation.kind === 'execution_run.provider.revalidate_v1') {
          if (!provider.preparation) return unavailable();
          const prepared = await provider.preparation;
          const result = await prepared.revalidateBeforeCommit(context.signal);
          if (read(snapshotId!, context) !== retained || !await context.isCurrent()) return unavailable();
          return { ok: true as const, result: { kind: 'execution_run.provider.revalidated' as const, result } };
        }
        if (operation.kind === 'execution_run.provider.generate_background_task_v1') {
          if (!provider.request?.backgroundTaskDirect || !provider.preparation) return unavailable();
          const prepared = await provider.preparation;
          let result: { ok: true; text: string } | { ok: false; code: string; providerError?: ProviderErrorV1 };
          try {
            result = prepared.generateBackgroundTaskText
              ? { ok: true, text: await prepared.generateBackgroundTaskText(operation.prompt, context.signal ?? new AbortController().signal) }
              : { ok: false, code: 'provider_endpoint_unavailable' };
          } catch (error) {
            context.signal?.throwIfAborted();
            const providerError = readExecutionRunProviderRefusal(error);
            result = { ok: false, code: readExecutionRunErrorCode(error) ?? 'provider_endpoint_unavailable',
              ...(providerError ? { providerError } : {}) };
          }
          return { ok: true as const, result: { kind: 'execution_run.provider.background_task_result' as const, result } };
        }
        if (!input.resolveProviderPreparation || !retained.backendTarget) return unavailable();
        const { kind: _kind, ...providerRequest } = operation;
        const services = createRunnerExecutionRunProviderLaunchServices({ agent: retained.projection.agent,
          backendTarget: retained.backendTarget, runtimeRegistryLease: retained.snapshot.runtimeRegistryLease,
          retainCleanup: provider.resources.register,
          resolvePreparation: async value => {
            const preparation = await input.resolveProviderPreparation!(value, context);
            if (!preparation) return null;
            return { ...preparation, signal: context.signal, readCurrentnessRefusal: async () => {
              if (provider.retired) return 'run_snapshot_retired';
              if (read(snapshotId!, context) !== retained) return 'run_snapshot_replaced';
              return await preparation.readCurrentnessRefusal();
            } };
          },
        });
        try {
          if (provider.request && !isDeepStrictEqual(provider.request, providerRequest)) return unavailable();
          provider.request ??= providerRequest;
          provider.preparation ??= services.prepareLaunch(providerRequest).then(async ready => {
            const open = ready.generateBackgroundTaskText?.openStreamingEndpoint;
            if (providerRequest.backgroundTaskDirect !== 'voice_auto' || !open) return ready;
            const { endpoint, cleanup } = await open(context.signal ?? new AbortController().signal);
            provider.resources.register(cleanup);
            return { ...ready, voiceStreamingEndpoint: endpoint };
          });
          const prepared = await provider.preparation;
          context.signal?.throwIfAborted();
          if (provider.retired || read(snapshotId!, context) !== retained || !await context.isCurrent()) {
            await provider.resources.release();
            return unavailable();
          }
          const directResult = prepared.voiceStreamingEndpoint
            ? { voiceStreamingEndpoint: prepared.voiceStreamingEndpoint }
            : providerRequest.backgroundTaskDirect && prepared.generateBackgroundTaskText
              ? { backgroundTaskGeneration: true as const }
              : null;
          return { ok: true as const, result: { kind: 'execution_run.provider.prepared' as const,
            ...(directResult ? { ok: true as const, ...directResult, environmentOverlay: [], additionalRedactionValues: [],
              ...(prepared.retainedConnectedServices ? { retainedConnectedServices: prepared.retainedConnectedServices } : {}),
            } : projectRunnerExecutionRunProviderLaunch(prepared)) } };
        } catch (error) {
          const details = error && typeof error === 'object' && 'details' in error ? error.details : null;
          const parsed = ProviderErrorV1Schema.safeParse(details && typeof details === 'object' && 'providerError' in details ? details.providerError : error);
          if (!parsed.success) throw error;
          return { ok: true as const, result: { kind: 'execution_run.provider.prepared' as const,
            ok: false as const, providerError: parsed.data,
            childChoiceRequired: Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'execution_run_child_choice_required') } };
        }
      }
      if (operation.kind === 'execution_run.shared_workspace.prepare_v1') {
        const snapshotId = request.context.executionRunSnapshotId;
        const retained = snapshotId ? read(snapshotId, context) : null;
        const tracked = context.trackedSession;
        const host = input.sessionDirectory;
        if (!retained || !tracked || !host || !await context.isCurrent()) return unavailable();
        const signal = context.signal ? AbortSignal.any([context.signal, retained.runnerEnded.signal]) : retained.runnerEnded.signal;
        signal.throwIfAborted();
        const source = await selectSessionWorkspaceSource(tracked, input.custodianAccountId);
        if (source.kind !== 'local') return unavailable();
        const origin = await host.readOrigin?.(signal) ?? null;
        const lifetimeCurrent = () => !signal.aborted && read(snapshotId!, context) === retained;
        const attribution = tracked.requesterWorkAttributionV1 ?? tracked.spawnOptions?.requesterWorkAttributionV1
          ?? tracked.scopedSessionRequester?.attribution;
        const requester = await createRunnerIsolationIdentity({
          ...host, signal, sessionId: context.sessionId, tracked, origin, nativeRequester: retained.nativeRequester,
          custodianAccountId: input.custodianAccountId, isCurrent: lifetimeCurrent,
          resolveRuntime: requestSignal => host.resolveRuntime?.(context.sessionId, attribution, requestSignal) ?? Promise.resolve(null),
        }).resolve(signal);
        if (requester.kind !== 'isolated' || !origin)
          throw new PluginError({ code: 'agent_isolation_unavailable', message: 'Requester native execution is unavailable', retryable: false });
        const policy = await readSessionAgentIsolationPolicy(host.agentIsolation, signal);
        const birth = tracked.requesterSessionRuntimeContext?.bootstrap;
        const identity = await prepareAdmittedSessionNativeIdentity({
          identity: requester, homeServerIdentityId: origin.serverIdentityId, agentIsolation: host.agentIsolation, policy, signal,
          requesterMachineRole: birth?.attribution.accountId === requester.requester.accountId
            ? birth.savedSecretOperationContext.machineAdmission?.role : undefined,
        });
        if (!lifetimeCurrent() || !await context.isCurrent()) return unavailable();
        const { sessionCreationTag, displayName, baseRef } = operation.draft;
        const result = await prepareSessionDirectoryEffect({
          request: { directory: { kind: 'path', path: context.invocationContext.cwd }, sessionCreationTag,
            checkoutCreationDraft: { kind: 'git_worktree', displayName, baseRef: baseRef ?? null, branchMode: 'new' } },
          approvedNewDirectoryCreation: false, registry: retained.snapshot.runtimeRegistry, signal,
          ...(identity ? { native: { identity, open: host.open } } : {}),
        });
        return { ok: true as const, result: { kind: 'execution_run.shared_workspace.prepared' as const, result } };
      }
      if (operation.kind === 'execution_run.review_scm_scope.resolve_v1'
        || operation.kind === 'execution_run.commit_message_context.resolve_v1'
        || operation.kind === 'execution_run.scm_commit_target.capture_v1') {
        const snapshotId = request.context.executionRunSnapshotId;
        const retained = snapshotId ? read(snapshotId, context) : null;
        if (!retained || !context.trackedSession || !await context.isCurrent()) return unavailable();
        context.signal?.throwIfAborted();
        // The control server supplies the tracked Session's invocation context.
        // Match against that directory (or its physical spelling), and only give SCM the tracked path.
        const sessionCwd = context.invocationContext.cwd;
        const requestedCwd = operation.kind === 'execution_run.commit_message_context.resolve_v1'
          ? operation.workingDirectory : operation.cwd;
        if (!canonicalAbsolutePathsEqual(sessionCwd, requestedCwd)) {
          const physicalCwd = await realpath(sessionCwd).catch(() => null);
          if (!physicalCwd || !canonicalAbsolutePathsEqual(physicalCwd, requestedCwd)) return unavailable();
        }
        const source = await selectSessionWorkspaceSource(context.trackedSession, input.custodianAccountId);
        // An Agent that stays on this computer has a private folder here; its Session's files are the workspace's.
        const cwd = source.kind === 'target' && source.rootPath && getPathRemainderWithinBase(sessionCwd, source.rootPath) === null
          ? source.rootPath : sessionCwd;
        const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: retained.snapshot.runtimeRegistry, includeHostingProviders: false });
        const prepareScm = () => runWithWorkspaceSourceDemand(source, async () => operation.kind === 'execution_run.review_scm_scope.resolve_v1'
          ? { kind: 'execution_run.review_scm_scope' as const,
            scope: await resolveReviewScmScope({ cwd, intentInput: operation.intentInput, registry }) }
          : operation.kind === 'execution_run.commit_message_context.resolve_v1'
            ? { kind: 'execution_run.commit_message_context' as const,
              context: await loadScmCommitMessageContext({ ...operation, workingDirectory: cwd, registry }).then(context => context.ok
                ? { ...context, diffsByPath: [...context.diffsByPath] } : context) }
            : { kind: 'execution_run.scm_commit_target' as const,
              capture: await captureScmComparisonCommitTarget({ cwd, registry, comparisonRepositoryRoot: operation.comparisonRepositoryRoot }) });
        const result = await (retained.scmRequesterAccountId
          ? runWithScmAccountScope(retained.scmRequesterAccountId, prepareScm) : prepareScm());
        context.signal?.throwIfAborted();
        if (read(snapshotId!, context) !== retained || !await context.isCurrent()) return unavailable();
        return { ok: true as const, result };
      }
      return unavailable();
    },
    async releaseForRunnerExit(tracked: TrackedSession) {
      await Promise.all([...held].filter(([, value]) => value.context.trackedSession === tracked)
        .map(([snapshotId, value]) => { value.runnerEnded.abort(); return release(snapshotId); }));
    },
    async dispose() { await Promise.all([...held.keys()].map(release)); },
  });
}
