import { randomUUID } from 'node:crypto';
import { resolveCanonicalAgentIdFromFlavor } from '@happier-dev/agents/resolveAgentIdFromFlavor';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { ExecFileTerminationError } from '@happier-dev/cli-common/process';
import type { installAgentCliForRuntime } from '@happier-dev/cli-common/agents';
import { buildAgentInstallJobCliStepId, DaemonAgentInstallStartRequestSchema, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallCancelRequestSchema, type AgentInstallJobUpdate } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { AgentInstallJob, AgentInstallJobEvent, AgentInstallJobOutcome, DaemonAgentInstallStartRequest, DaemonAgentInstallReadRequest, DaemonAgentInstallCancelRequest, DaemonAgentInstallStartResponse, DaemonAgentInstallReadResponse, DaemonAgentInstallCancelResponse, DaemonAgentInstallListResponse } from '@happier-dev/protocol';
import type { ResolvedAgentContribution, ResolvedInstallableContribution } from '@/plugins/projection/registry/types';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { invalidateCliSnapshots } from '@/capabilities/snapshots/cliSnapshot';
import { isManagedDependencyDeclaration, resolveAgentRuntimeManagedDependencyId, resolveInstallableManagedDependencies } from '@/plugins/projection/registry/managedDependencyExecutables';
import type { LiveWorkItemV1, LiveWorkProducerV1 } from '@/daemon/lifecycle/managedActivity';
import { waitForSessionSpawnAdmission, type DaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import type { AcpBackendDefinitionV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { resolveAcpPlatformFitV1 } from '@happier-dev/protocol/acp/catalog/registry/acpPlatformFitV1';
import { buildConfiguredAcpAgentSelectionV1, isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { isAgentInstallTargetInUse } from '@/agent/acp/catalog/registry/managedAgentInstalls';
import { getAcpArchiveInstallableDescriptor } from '@/agent/acp/catalog/configured/resolveAcpLaunch';
import type { TrackedSession } from '@/daemon/types';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectAgentIsolationLaunchRefusal } from '@/daemon/agentIsolation/agentIsolationLaunchRefusal';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';

export type AgentInstallJobRegistry = Readonly<{
  agents: readonly Pick<ResolvedAgentContribution, 'id' | 'identity' | 'runtimeSpec' | 'pluginId' | 'richDefinition' | 'hostAccess' | 'cliMetadata'>[];
  managedDependencies?: readonly ResolvedInstallableContribution[];
}>;

export type MemberAgentInstallOperation = Readonly<{
  request: DaemonAgentInstallStartRequest;
  accountId: string;
  registry: AgentInstallJobRegistry;
  definition?: AcpBackendDefinitionV1;
  targetInUse: boolean;
  runtimeManagedDependencyId: string | null;
}>;
export type MemberAgentInstallExecutor = (operation: MemberAgentInstallOperation,
  signal: AbortSignal, onEvent: (event: AgentInstallJobEvent) => void) => Promise<AgentInstallJobOutcome>;

export type AgentInstallJobOwnerOptions = Readonly<{
  accountId?: string;
  readRegistry?: () => AgentInstallJobRegistry;
  env?: ProcessEnvInput;
  platform?: NodeJS.Platform;
  arch?: string;
  installerDeps?: Parameters<typeof installAgentCliForRuntime>[0]['deps'];
  admissionDrain?: DaemonAdmissionDrain;
  readAcpCatalog?: () => AcpCatalogSnapshotV1 | undefined;
  readTrackedSessions?: () => Iterable<TrackedSession>;
  invalidateInventory?: () => void;
}>;

type AgentInstallJobStart = Extract<DaemonAgentInstallStartResponse, { ok: false }>
  | (Extract<DaemonAgentInstallStartResponse, { ok: true }> & Readonly<{ created: boolean }>);

type JobRecord = {
  accountId?: string;
  activeKey: string;
  recentKey: string;
  snapshot: AgentInstallJob;
  events: AgentInstallJobEvent[];
  lastLog?: string;
  observers?: Set<() => void>;
  controller: AbortController;
  completion: Promise<void>;
  cleanupError: ExecFileTerminationError | null;
};

type JobObservation = Readonly<{
  signal: AbortSignal;
  send: (update: AgentInstallJobUpdate) => Promise<unknown>;
}>;

/** Only the latest byte count of a step still says something. */
function withoutSupersededProgress(events: readonly AgentInstallJobEvent[]): AgentInstallJobEvent[] {
  return events.filter((event, index) => event.t !== 'progress'
    || !events.some((later, laterIndex) => laterIndex > index && later.t === 'progress' && later.stepId === event.stepId));
}

type AgentInstallJobStartAccount = Readonly<{
  accountId: string;
  catalog?: AcpCatalogSnapshotV1;
  executeMember?: MemberAgentInstallExecutor;
}>;

export function createAgentInstallJobOwner(options: AgentInstallJobOwnerOptions = {}) {
  let accountId = options.accountId;
  let admissionDrain = options.admissionDrain;
  let readTrackedSessions = options.readTrackedSessions;
  let readAcpCatalog = options.readAcpCatalog ?? (() => getActiveAccountSettingsSnapshot()?.acpCatalog);
  let invalidateInventory = options.invalidateInventory;
  const readRegistry = options.readRegistry ?? readCurrentContributionRegistry;
  const env = options.env ?? process.env;
  const host = { platform: options.platform ?? process.platform, architecture: options.arch ?? process.arch };
  const jobs = new Map<string, JobRecord>();
  const activeByAgent = new Map<string, JobRecord>();
  // Reconnection needs the active job and the latest completed attempt, not an
  // unbounded daemon-lifetime audit trail. Each target retains one terminal job.
  const recentByAgent = new Map<string, JobRecord>();
  const activityListeners = new Set<() => void>();
  const notifyActivity = (): void => {
    for (const listener of activityListeners) {
      try { listener(); } catch { /* Observation cannot alter installer custody. */ }
    }
  };
  const activity: LiveWorkProducerV1 = {
    name: 'agentInstalls',
    read: () => ({ coverage: 'complete', items: [...jobs.values()].map((job): LiveWorkItemV1 => ({
      category: 'setup', ownerRef: job.snapshot.jobId, attribution: { kind: 'unknown' },
      // A public terminal result is not process-terminal evidence when the
      // actual installer owner retained a failed-containment writer.
      state: job.cleanupError ? 'unknown' : job.snapshot.done ? 'settled' : 'active',
    })) }),
    subscribe: listener => {
      activityListeners.add(listener);
      return () => { activityListeners.delete(listener); };
    },
  };
  let shuttingDown = false;

  const emit = (job: JobRecord, event: AgentInstallJobEvent) => {
    if (event.t === 'step') {
      const previous = job.snapshot.steps.find(step => step.stepId === event.stepId);
      if (previous?.state === event.state && previous.label === event.label) return;
      job.snapshot.steps = [...job.snapshot.steps.filter((step) => step.stepId !== event.stepId), {
        stepId: event.stepId, label: event.label, state: event.state,
      }];
    } else if (event.t === 'progress') {
      const previous = job.snapshot.progress.find(progress => progress.stepId === event.stepId);
      if (previous?.bytesDone === event.bytesDone && previous.bytesTotal === event.bytesTotal) return;
      job.snapshot.progress = [...job.snapshot.progress.filter((progress) => progress.stepId !== event.stepId), {
        stepId: event.stepId, bytesDone: event.bytesDone, bytesTotal: event.bytesTotal,
      }];
    } else {
      if (job.lastLog === event.line) return;
      job.lastLog = event.line;
    }
    job.events.push(event);
    for (const observer of job.observers ?? []) observer();
  };
  const targetKey = (target: Pick<DaemonAgentInstallStartRequest, 'agentId' | 'definitionId'>, account?: string) =>
    JSON.stringify([account, buildMachineAgentInventoryKey(target)]);
  const inUse = (target: Pick<DaemonAgentInstallStartRequest, 'agentId' | 'definitionId'>, memberAccountId?: string): boolean => {
    try {
      if (!readTrackedSessions) return true;
      const sessions = readTrackedSessions();
      return isAgentInstallTargetInUse(target, memberAccountId === undefined ? sessions
        : [...sessions].filter(session => (session.requesterWorkAttributionV1
          ?? session.spawnOptions?.requesterWorkAttributionV1)?.accountId === memberAccountId));
    }
    catch { return true; }
  };
  const settle = (job: JobRecord, result: AgentInstallJobOutcome) => {
    invalidateCliSnapshots();
    job.snapshot.outcome = result;
    job.snapshot.done = true;
    const key = job.recentKey;
    // A failed-containment writer remains excluded even after its public terminal outcome.
    if (!job.cleanupError) activeByAgent.delete(job.activeKey);
    const previous = recentByAgent.get(key);
    if (previous && !previous.cleanupError) jobs.delete(previous.snapshot.jobId);
    recentByAgent.set(key, job);
    // The daemon's existing Machine projection push renews every inventory
    // consumer, including clients that never observed this install job.
    if (result.kind === 'succeeded') invalidateInventory?.();
    notifyActivity();
  };
  function read(input: DaemonAgentInstallReadRequest & { waitForTerminal: true }, requestedAccountId?: string): DaemonAgentInstallReadResponse | Promise<DaemonAgentInstallReadResponse>;
  function read(input: DaemonAgentInstallReadRequest & { waitForTerminal?: false }, requestedAccountId?: string): DaemonAgentInstallReadResponse;
  function read(input: DaemonAgentInstallReadRequest, requestedAccountId?: string): DaemonAgentInstallReadResponse | Promise<DaemonAgentInstallReadResponse>;
  function read(input: DaemonAgentInstallReadRequest, requestedAccountId: string | undefined, observation: JobObservation | undefined): DaemonAgentInstallReadResponse | Promise<DaemonAgentInstallReadResponse>;
  function read(input: DaemonAgentInstallReadRequest, requestedAccountId = accountId, observation?: JobObservation): DaemonAgentInstallReadResponse | Promise<DaemonAgentInstallReadResponse> {
    if (!DaemonAgentInstallReadRequestSchema.safeParse(input).success) return { ok: false, errorCode: 'invalid_request', error: 'Invalid install read request.' };
    const job = jobs.get(input.jobId);
    if (!job || job.accountId !== requestedAccountId) return { ok: false, errorCode: 'job_not_found', error: 'Install job not found.' };
    if (input.cursor > job.events.length) return { ok: false, errorCode: 'invalid_request', error: 'Install cursor is beyond the available events.' };
    const snapshot = (cursor = input.cursor): DaemonAgentInstallReadResponse => ({ ok: true, events: structuredClone(job.events.slice(cursor)), nextCursor: job.events.length,
      steps: structuredClone(job.snapshot.steps), progress: structuredClone(job.snapshot.progress),
      done: job.snapshot.done, outcome: structuredClone(job.snapshot.outcome) });
    if (observation && !job.snapshot.done) {
      return follow(job, input.cursor, observation).then(() => snapshot(job.events.length));
    }
    return input.waitForTerminal ? job.completion.then(() => snapshot()) : snapshot();
  }

  function follow(job: JobRecord, cursor: number, { signal, send }: JobObservation): Promise<void> {
    signal.throwIfAborted();
    const observers = job.observers ??= new Set();
    let sending: Promise<void> | undefined;
    let sentCursor = cursor;
    let stopped = false;
    let onAbort: () => void;
    let receive: () => void;
    // One update travels at a time; whatever happened meanwhile goes together in the next one.
    const sendNew = async (): Promise<void> => {
      do {
        const events = job.events.slice(sentCursor);
        sentCursor = job.events.length;
        await send({ events: structuredClone(withoutSupersededProgress(events)), nextCursor: sentCursor });
      } while (!stopped && sentCursor < job.events.length);
      sending = undefined;
    };
    const observed = new Promise<void>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      receive = () => {
        if (stopped || sending) return;
        sending = sendNew();
        void sending.catch(reject);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      observers.add(receive);
      receive();
      void job.completion.then(() => sending).then(() => resolve(), reject);
    });
    return observed.finally(() => {
      stopped = true;
      observers.delete(receive);
      signal.removeEventListener('abort', onAbort);
    });
  }

  const owner = {
    activity,
    isDefinitionJob(jobId: string): boolean { return jobs.get(jobId)?.snapshot.definitionId !== undefined; },
    bindAccountId(id: string): void { accountId = id; },
    bindInventoryInvalidation(invalidate: () => void): void { invalidateInventory = invalidate; },
    bindAdmissionDrain(drain: NonNullable<AgentInstallJobOwnerOptions['admissionDrain']>): void {
      admissionDrain = drain;
    },
    bindTrackedSessions(reader: NonNullable<AgentInstallJobOwnerOptions['readTrackedSessions']>): void {
      readTrackedSessions = reader;
    },
    bindAcpCatalog(reader: NonNullable<AgentInstallJobOwnerOptions['readAcpCatalog']>): void {
      readAcpCatalog = reader;
    },
    /** Like a Session start, an install waits out a short closing: a plugin change, or a stop that finds work and lets go. A real stop still refuses it. */
    async waitForAdmission(signal?: AbortSignal): Promise<void> {
      if (admissionDrain) await waitForSessionSpawnAdmission(admissionDrain, signal);
    },
    start(input: DaemonAgentInstallStartRequest, account?: AgentInstallJobStartAccount): DaemonAgentInstallStartResponse {
      const started = owner.startWithOwnership(input, account);
      if (!started.ok) return started;
      const { created, ...response } = started;
      return response;
    },
    startWithOwnership(input: DaemonAgentInstallStartRequest, account?: AgentInstallJobStartAccount): AgentInstallJobStart {
      const parsed = DaemonAgentInstallStartRequestSchema.safeParse(input);
      if (!parsed.success || parsed.data.expectedDefinitionVersion !== undefined
        && (parsed.data.definitionId === undefined || parsed.data.intent === 'uninstall')) {
        return { ok: false, errorCode: 'invalid_request', error: 'Invalid install request.' };
      }
      if (shuttingDown) return { ok: false, errorCode: 'install_unavailable', reason: 'daemon_stopping', error: 'The daemon is shutting down.' };
      let registry: AgentInstallJobRegistry;
      try { registry = readRegistry(); } catch {
        return { ok: false, errorCode: 'install_unavailable', reason: 'agent_list_unavailable', error: 'The agent registry is unavailable.' };
      }
      const currentAgentIds = new Set(registry.agents.flatMap(agent => [agent.id,
        ...(agent.identity ? [buildQualifiedPluginContributionKey(agent.identity)] : [])]));
      for (const [key, previous] of recentByAgent) {
        if (!currentAgentIds.has(previous.snapshot.agentId) && ![...activeByAgent.values()].some(active => active.recentKey === key)) {
          recentByAgent.delete(key);
          jobs.delete(previous.snapshot.jobId);
        }
      }
      const identity = parseQualifiedPluginContributionKey(input.agentId);
      const routingId = identity ? readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(registry.agents), identity) : null;
      const requestedId = routingId ?? input.agentId;
      const canonicalId = resolveCanonicalAgentIdFromFlavor(requestedId);
      const agent = registry.agents.find(candidate => candidate.id === requestedId)
        ?? (canonicalId ? registry.agents.find(candidate => candidate.id === canonicalId) : undefined);
      if (!agent || input.definitionId !== undefined && !isCustomAcpAgentContributionIdentityV1(agent.identity)
        || input.definitionId === undefined && !agent.runtimeSpec) return { ok: false, errorCode: 'install_unavailable', reason: 'agent_not_registered', error: 'The agent has no registered CLI runtime.' };
      const selection = input.definitionId === undefined ? undefined : buildConfiguredAcpAgentSelectionV1(input.definitionId);
      const request = { ...parsed.data, agentId: selection?.agentId ?? agent.id };
      const requestedAccountId = account?.accountId ?? accountId;
      const targetInUse = inUse(request, account?.executeMember ? requestedAccountId : undefined);
      if ((request.intent === 'uninstall' || request.force || request.definitionId === undefined && request.intent === 'update') && targetInUse) {
        return { ok: false, errorCode: 'in_use', error: 'Stop the sessions using this Agent before changing its managed installation. Session use must be known.' };
      }
      let definition: AcpBackendDefinitionV1 | undefined;
      if (request.definitionId !== undefined && !requestedAccountId) return { ok: false, errorCode: 'install_unavailable', reason: 'account_unconfirmed', error: 'The configured Agent Account is unavailable.' };
      if (request.definitionId !== undefined && request.intent !== 'uninstall') {
        const catalog = account?.catalog ?? readAcpCatalog();
        if (catalog?.status !== 'ready') return { ok: false, errorCode: 'install_unavailable', reason: 'definition_unavailable', error: 'The configured Agent catalog is unavailable.' };
        const captured = catalog.record.definitions.find(entry => entry.id === request.definitionId);
        definition = captured && structuredClone(captured);
        if (!definition) return { ok: false, errorCode: 'install_unavailable', reason: 'definition_unavailable', error: 'The configured Agent definition is unavailable.' };
        if (request.expectedDefinitionVersion !== undefined
          && (definition.launch.kind === 'command' || definition.launch.version !== request.expectedDefinitionVersion)) {
          return { ok: false, errorCode: 'definition_version_changed', error: 'The configured Agent version changed after review.' };
        }
      }
      const recentKey = targetKey(request, requestedAccountId);
      const archive = definition?.launch.kind === 'archive' && requestedAccountId
        ? getAcpArchiveInstallableDescriptor(definition, requestedAccountId,
          resolveAcpPlatformFitV1(definition.launch, { platform: host.platform, arch: host.architecture }))
        : null;
      const activeKey = request.definitionId === undefined ? recentKey : JSON.stringify([recentKey,
        archive?.capabilityId ?? (definition?.launch.kind !== 'command' ? definition?.launch.version ?? null : null)]);
      const canonicalActive = activeByAgent.get(activeKey) ?? [...activeByAgent.values()].find(active =>
        active.recentKey === recentKey && (request.intent === 'uninstall' || active.snapshot.intent === 'uninstall'));
      if (canonicalActive?.cleanupError) return { ok: false, errorCode: 'install_unavailable', reason: 'previous_install_unfinished', error: 'The previous install process cleanup could not be verified.' };
      if (canonicalActive) return { ok: true, created: false, jobId: canonicalActive.snapshot.jobId, executionScope: canonicalActive.snapshot.executionScope };
      if (admissionDrain?.isQuiescing()) return { ok: false, errorCode: 'install_unavailable', reason: 'daemon_stopping',
        error: admissionDrain.isFinalShutdown() ? 'The daemon is shutting down.' : 'The daemon is draining.' };
      const job: JobRecord = {
        accountId: requestedAccountId, activeKey, recentKey,
        snapshot: { jobId: randomUUID(), agentId: request.agentId, ...(request.definitionId === undefined ? {} : { definitionId: request.definitionId }),
          intent: request.intent, executionScope: account?.executeMember ? 'member' : 'machine', startedAt: Date.now(), steps: [], progress: [], done: false, outcome: null },
        events: [], controller: new AbortController(), completion: Promise.resolve(), cleanupError: null,
      };
      jobs.set(job.snapshot.jobId, job);
      activeByAgent.set(activeKey, job);
      // Start on the next microtask so admission publishes the active record
      // before even a synchronously rejected install can settle.
      job.completion = Promise.resolve().then(async () => {
        if (!account?.executeMember) {
          const { executeAgentInstall } = await import('./executeAgentInstall');
          const result = await executeAgentInstall(request, job.controller.signal, {
            accountId: requestedAccountId, registry, agent, definition, env,
            platform: host.platform, arch: host.architecture, installerDeps: options.installerDeps,
            isTargetInUse: () => inUse(request), onEvent: event => emit(job, event),
          });
          job.cleanupError = result.cleanupError;
          settle(job, result.outcome);
          return;
        }
        try {
          const runtimeManagedDependencyId = resolveAgentRuntimeManagedDependencyId(agent);
          // Runtime declarations are trusted code. Private host access and plugin
          // configuration never cross into the member process.
          // Select using the original declaration and manifest qualification.
          // The child receives only these admitted executable descriptors; their
          // install IDs can differ from the original dependency reference.
          const dependencies = resolveInstallableManagedDependencies(registry.managedDependencies ?? [], host).dependencies
            .filter(dependency => isManagedDependencyDeclaration(dependency, runtimeManagedDependencyId))
            .map(({ definition, pluginId, source, provenance }) => ({ definition, pluginId, source, provenance }));
          const outcome = await account.executeMember({ request, accountId: requestedAccountId!,
            registry: { agents: [{ id: agent.id, identity: agent.identity, pluginId: agent.pluginId,
              runtimeSpec: agent.runtimeSpec, cliMetadata: agent.cliMetadata }], managedDependencies: dependencies },
            ...(definition ? { definition } : {}), targetInUse, runtimeManagedDependencyId }, job.controller.signal, event => emit(job, event));
          settle(job, outcome);
        } catch (error) {
          if (error instanceof ExecFileTerminationError) job.cleanupError = error;
          const nativeCode = isPluginError(error) && (error.code === 'agent_isolation_unavailable'
            || error.code === 'requester_material_cleanup_failed') ? error.code : null;
          const details = nativeCode && isPluginError(error) ? error.details : undefined;
          const detailPhase = isJsonObject(details) ? details.phase : undefined;
          const phase = detailPhase === 'native_execution_preparation' || detailPhase === 'native_identity_binding'
            || detailPhase === 'native_execution_admission' || detailPhase === 'requester_material_cleanup' ? detailPhase : null;
          const cancelled = job.controller.signal.aborted && !job.cleanupError;
          const refusal = !cancelled ? projectAgentIsolationLaunchRefusal(error)?.agentIsolationRefusal : undefined;
          settle(job, { kind: 'failed', code: cancelled ? 'cancelled' : 'install_failed',
            stepId: buildAgentInstallJobCliStepId(request), message: nativeCode
              ? `Native Agent installation failed (${nativeCode}${phase ? `, ${phase}` : ''}).` : 'Native Agent installation failed.',
            ...(refusal ? { agentIsolationRefusal: refusal } : {}) });
        }
      });
      notifyActivity();
      return { ok: true, created: true, jobId: job.snapshot.jobId, executionScope: job.snapshot.executionScope };
    },
    read,
    async cancel(input: DaemonAgentInstallCancelRequest, requestedAccountId = accountId): Promise<DaemonAgentInstallCancelResponse> {
      if (!DaemonAgentInstallCancelRequestSchema.safeParse(input).success) return { ok: false, errorCode: 'invalid_request', error: 'Invalid install cancellation request.' };
      const job = jobs.get(input.jobId);
      if (!job || job.accountId !== requestedAccountId) return { ok: false, errorCode: 'job_not_found', error: 'Install job not found.' };
      if (!job.snapshot.done) job.controller.abort();
      await job.completion;
      if (job.cleanupError) return { ok: false, errorCode: 'install_unavailable', reason: 'previous_install_unfinished', error: job.cleanupError.message };
      return { ok: true };
    },
    list(requestedAccountId = accountId): DaemonAgentInstallListResponse { return { ok: true, jobs: [...jobs.values()]
      .filter(job => job.accountId === requestedAccountId)
      .map((job) => structuredClone(job.snapshot)) }; },
    async shutdown(): Promise<void> {
      shuttingDown = true;
      const active = [...activeByAgent.values()];
      for (const job of active) job.controller.abort();
      await Promise.all(active.map((job) => job.completion));
      const failedCleanup = active.find((job) => job.cleanupError)?.cleanupError;
      if (failedCleanup) throw failedCleanup;
    },
  };
  return owner;
}

export type AgentInstallJobOwner = ReturnType<typeof createAgentInstallJobOwner>;
let daemonOwner: AgentInstallJobOwner | null = null;
export function getDaemonAgentInstallJobOwner(options?: Pick<AgentInstallJobOwnerOptions, 'accountId' | 'admissionDrain' | 'readTrackedSessions' | 'readAcpCatalog' | 'invalidateInventory'>): AgentInstallJobOwner {
  const owner = daemonOwner ??= createAgentInstallJobOwner(options);
  if (options?.accountId) owner.bindAccountId(options.accountId);
  if (options?.admissionDrain) owner.bindAdmissionDrain(options.admissionDrain);
  if (options?.readTrackedSessions) owner.bindTrackedSessions(options.readTrackedSessions);
  if (options?.readAcpCatalog) owner.bindAcpCatalog(options.readAcpCatalog);
  if (options?.invalidateInventory) owner.bindInventoryInvalidation(options.invalidateInventory);
  return owner;
}
