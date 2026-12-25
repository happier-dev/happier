import { randomUUID } from 'node:crypto';
import { FirstPartyVersionRootIdentityError } from '@happier-dev/cli-common/firstPartyRuntime';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { evaluateOrganizationPolicyPluginChange, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { RegistryFetchErrorV1 } from '@happier-dev/protocol/registries';
import { realpath } from 'node:fs/promises';
import { configuration } from '@/configuration';
import { runPluginAuthorPhase } from '@/plugins/authoring/phaseLog';

import type {
  PluginChangeDecision,
  PluginChangeDecisionResult,
  PluginChangeApplyResult,
  PluginChangeListResult,
  PluginChangeRequest,
  PluginChangeRequestResult,
  PluginChangeStatusRequest,
  PluginChangeStatusResult,
  PluginChangeTerminalResult,
  PluginInstallPreviewRequest,
  PluginInstallPreviewResult,
  PluginPendingChangeEntry,
  PreparedDaemonPluginChange,
  PreparedDaemonPluginChangeCandidate,
  PreparedPluginDevelopmentCandidate,
} from './changeContract';
import { PluginRegistryProfileRequiredError } from './changeContract';
import { mapDaemonModuleLoadErrorToDiagnostic, projectPluginFailureText } from '@/plugins/runtime/lifecycle/utils';
import { findPluginFailureDiagnostic, findPluginModuleLoadError } from '@/plugins/runtime/moduleFailure';
import { logger } from '@/ui/logger';
import type { readCurrentDaemonPluginList } from './currentCatalog';
import type { PluginListDisplay } from '@/plugins/projection/introspection/catalogSnapshot';
import { developmentSourceAuthorityEqual, type PluginRuntimeSourceAuthority } from '@/plugins/runtime/sourceAuthority';
import type {
  DaemonPluginDevelopmentControlRequest,
  DaemonPluginDevelopmentControlResult,
} from './developmentRoots';

type PendingPluginChange = {
  readonly id: string;
  readonly prepared: PreparedDaemonPluginChange;
  readonly key: string;
  state: 'awaitingDecision' | 'applying';
  applyPromise: Promise<PluginChangeDecisionResult> | null;
};

type PluginInstallReview = Extract<PluginPendingChangeEntry, { reviewKind: 'installation' }>;
type PluginInstallIntent = Omit<PluginInstallReview, 'pendingChangeId'>;

function projectInstallationIntent(prepared: PreparedDaemonPluginChange): PluginInstallIntent | null {
  if (!prepared.review) return null;
  return {
    kind: 'reviewRequired',
    reviewKind: 'installation',
    reason: prepared.reviewReason ?? 'firstInstall',
    currentVersion: prepared.currentVersion ?? null,
    authorityExpansion: [...(prepared.authorityExpansion ?? [])],
    review: prepared.review,
  };
}

function isDevelopmentCandidate(
  prepared: PreparedDaemonPluginChange,
): prepared is PreparedPluginDevelopmentCandidate {
  return 'kind' in prepared && prepared.kind === 'preparedDevelopmentCandidate';
}

function preparedChangeKey(prepared: PreparedDaemonPluginChange): string {
  return `plugin:${prepared.pluginId}`;
}

function preparedChangeLabel(prepared: PreparedDaemonPluginChange): string {
  return prepared.pluginId;
}

type PluginChangeApplyOrBusyResult =
  | PluginChangeApplyResult
  | Readonly<{ kind: 'busy'; pluginId: string }>;

export type DaemonPluginChangeService = Readonly<{
  requestPluginChange: (
    request: PluginChangeRequest,
    options?: Readonly<{ retainReview?: boolean; signal?: AbortSignal }>,
  ) => Promise<PluginChangeRequestResult>;
  decidePluginChange: (decision: PluginChangeDecision, signal?: AbortSignal) => Promise<PluginChangeDecisionResult>;
  statusPluginChange: (request: PluginChangeStatusRequest) => Promise<PluginChangeStatusResult>;
  /** Evaluates a local source as its install would, then drops it: no pending change, no approval, no install. */
  previewPluginInstall?: (
    request: PluginInstallPreviewRequest,
    options?: Readonly<{ signal?: AbortSignal }>,
  ) => Promise<PluginInstallPreviewResult>;
  /** The admitted runtime owner supplies the display projection for in-daemon Actions. */
  readPluginList?: (display: PluginListDisplay) => ReturnType<typeof readCurrentDaemonPluginList>;
  /** Every change still awaiting or executing a present-user decision. */
  listPendingPluginChanges: () => Promise<PluginChangeListResult>;
  /** Thin daemon-owned development-root registration/reload/status seam. */
  controlPluginDevelopment?: (
    request: DaemonPluginDevelopmentControlRequest,
    signal?: AbortSignal,
  ) => Promise<DaemonPluginDevelopmentControlResult>;
  shutdown: () => Promise<void>;
}>;

export type DaemonPluginChangeOwner = DaemonPluginChangeService & Readonly<{
  previewPluginInstall: NonNullable<DaemonPluginChangeService['previewPluginInstall']>;
  /** Review/apply custody for the exact root, including a rejoin after a busy reply. */
  hasPendingDevelopmentSourceChange: (registeredRootId: string) => boolean;
  quiesceForHandoff: () => Promise<Readonly<{ resume: () => void }>>;
  isQuiescing: () => boolean;
  runHardRevocationCurrentnessChange: (
    pluginId: string,
    change: (control: Readonly<{ onApplied: () => void }>) => Promise<void>,
  ) => Promise<void>;
}>;

export class DaemonPluginChangePreparationError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DaemonPluginChangePreparationError';
    this.code = code;
  }
}

function describePluginChangeFailureCause(error: unknown): string | undefined {
  const projected = projectPluginFailureText(error);
  return projected === 'Plugin operation failed' ? undefined : projected;
}

export function projectPluginChangeFailure(
  fallbackCode: string,
  error: unknown,
  phase = 'plugins.change.apply',
  logLocalFailure?: (code: string) => void,
): Extract<PluginChangeApplyResult, { kind: 'failed' }> {
  const ownerRefusal = error instanceof RegistryFetchErrorV1
    || error instanceof DaemonPluginChangePreparationError
    || error instanceof FirstPartyVersionRootIdentityError
    || isPluginError(error);
  const code = ownerRefusal ? error.code : fallbackCode;
  logLocalFailure?.(code);
  const moduleError = findPluginModuleLoadError(error);
  const diagnostic = findPluginFailureDiagnostic(error)
    ?? (moduleError ? mapDaemonModuleLoadErrorToDiagnostic(moduleError) : undefined);
  const message = diagnostic?.message ?? describePluginChangeFailureCause(error);
  const failureCause = projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: ownerRefusal });
  const details = diagnostic?.details;
  return {
    kind: 'failed', code: diagnostic?.code ?? code, ...(message ? { message } : {}),
    details: {
      ...(details === undefined ? {} : details !== null && typeof details === 'object' && !Array.isArray(details)
        ? details : { diagnosticDetails: details }),
      failureCause: { ...failureCause },
    },
  };
}

function failedPluginChange(
  fallbackCode: string,
  error: unknown,
  sourceRootPath?: string,
  phase?: string,
): Extract<PluginChangeApplyResult, { kind: 'failed' }> {
  return projectPluginChangeFailure(fallbackCode, error, phase, (code) => {
    logger.warnLocalFile(`[plugins] ${code}`, { code, ...(sourceRootPath ? { sourceRootPath } : {}), error });
  });
}

const REMOVING_CHANGE_KINDS: ReadonlySet<PluginChangeRequest['kind']> = new Set(['disable', 'uninstall', 'uninstallAndDeleteData', 'forgetTrust']);

function requestedPluginIdBeforeAcquisition(request: PluginChangeRequest): string | undefined {
  switch (request.kind) {
    case 'installMarketplace': return request.pluginId.trim();
    case 'installNpm': return request.expectedMarketplaceListing?.pluginId;
    case 'update':
    case 'development': return request.pluginId;
    default: return undefined;
  }
}

function organizationPolicyRefusal(
  policy: OrganizationPolicyLoadResult,
  pluginId: string,
  change: Parameters<typeof evaluateOrganizationPolicyPluginChange>[2],
): Extract<PluginChangeApplyResult, { kind: 'failed' }> | null {
  const decision = evaluateOrganizationPolicyPluginChange(policy, pluginId, change);
  if (decision.ok) return null;
  if (decision.code === 'organization_policy_invalid') return { kind: 'failed', code: decision.code,
    message: "Happier can't read this Machine's organization policy (policy.json), and it may block this plugin, so new plugins wait. "
      + "Plugins that are already installed can still be updated and turned on. Ask the Machine's administrator to fix that file and restart Happier." };
  return { kind: 'failed', code: decision.code, message: decision.code === 'organization_policy_plugin_blocked'
    ? `${decision.organization} blocks this plugin on this computer.`
    : `${decision.organization} requires this plugin on this computer.` };
}

export function createDaemonPluginChangeService(params: Readonly<{
  organizationPolicy?: OrganizationPolicyLoadResult;
  prepare: (request: PluginChangeRequest, signal?: AbortSignal) => Promise<PreparedDaemonPluginChange>;
  readApprovalRetirement?: (review: Extract<PluginPendingChangeEntry, { kind: 'reviewRequired' }>) => Promise<boolean>;
  findOpenDevelopmentApproval?: (intent: PluginInstallIntent) => Promise<string | null>;
  withdrawOpenDevelopmentApproval?: (intent: PluginInstallIntent) => Promise<void>;
  createPendingChangeId?: () => string;
  onCleanupFailure?: (pluginId: string, error: unknown) => void;
  resolveDevelopmentSourceAuthority?: (input: Readonly<{
    pluginId: string;
    rootPath: string;
  }>) => Extract<PluginRuntimeSourceAuthority, { kind: 'development' }> | null;
  applyDevelopment?: (
    prepared: PreparedPluginDevelopmentCandidate,
    decision?: Parameters<PreparedDaemonPluginChangeCandidate['apply']>[0],
  ) => Promise<PluginChangeApplyResult>;
}>): DaemonPluginChangeOwner {
  const pendingById = new Map<string, PendingPluginChange>();
  const pendingIdByPluginId = new Map<string, string>();
  // Rejoin results belong to this daemon lifetime, just like pending decisions.
  const terminalById = new Map<string, PluginChangeTerminalResult>();
  const applyingByPluginId = new Map<string, Readonly<{
    released: Promise<void>;
    release: () => void;
  }>>();
  const activeRequestDrains = new Set<Promise<void>>();
  const createPendingChangeId = params.createPendingChangeId ?? randomUUID;
  let stopped = false;
  let handoffQuiescenceHolders = 0;
  let handoffQuiescenceDrain: Promise<void> | null = null;

  const acceptsChanges = (): boolean => !stopped && handoffQuiescenceHolders === 0;
  const admissionRefusal = (): Extract<PluginChangeRequestResult, { kind: 'unavailable' }> => ({
    kind: 'unavailable',
    code: stopped ? 'daemon_shutting_down' : 'daemon_draining',
  });

  function beginActiveRequest(): () => void {
    let resolveDrain!: () => void;
    const drain = new Promise<void>((resolve) => {
      resolveDrain = resolve;
    });
    activeRequestDrains.add(drain);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      activeRequestDrains.delete(drain);
      resolveDrain();
    };
  }

  function tryAcquireApplyExclusion(pluginId: string): Readonly<{
    released: Promise<void>;
    release: () => void;
  }> | null {
    if (applyingByPluginId.has(pluginId)) return null;
    let resolveReleased!: () => void;
    const released = new Promise<void>((resolve) => { resolveReleased = resolve; });
    let exclusive = true;
    const lease = Object.freeze({
      released,
      release: () => {
        if (!exclusive) return;
        exclusive = false;
        if (applyingByPluginId.get(pluginId) === lease) applyingByPluginId.delete(pluginId);
        resolveReleased();
      },
    });
    applyingByPluginId.set(pluginId, lease);
    return lease;
  }

  async function acquireApplyExclusion(pluginId: string): Promise<Readonly<{
    released: Promise<void>;
    release: () => void;
  }> | null> {
    while (acceptsChanges()) {
      const acquired = tryAcquireApplyExclusion(pluginId);
      if (acquired) return acquired;
      const current = applyingByPluginId.get(pluginId);
      if (current) await current.released;
    }
    return null;
  }

  async function cleanupPrepared(prepared: PreparedDaemonPluginChange): Promise<boolean> {
    try {
      await prepared.cleanup();
      return true;
    } catch (error) {
      params.onCleanupFailure?.(preparedChangeLabel(prepared), error);
      return false;
    }
  }

  function appendCleanupPendingSurface(
    result: PluginChangeApplyOrBusyResult,
    cleanupSucceeded: boolean,
  ): PluginChangeApplyOrBusyResult {
    if (cleanupSucceeded || result.kind !== 'committed') return result;
    return Object.freeze({
      ...result,
      pendingSurfaces: Object.freeze([
        ...result.pendingSurfaces,
        'temporaryCandidateCleanup' as const,
      ]),
    });
  }

  async function cleanupAfterApply(
    prepared: PreparedDaemonPluginChange,
    result: PluginChangeApplyOrBusyResult,
  ): Promise<PluginChangeApplyOrBusyResult> {
    if (isDevelopmentCandidate(prepared) && result.kind === 'committed') {
      // Successful publication transfers the evaluated graph into the active
      // runtime registry. Candidate cleanup is rejection-only for this arm.
      return result;
    }
    return appendCleanupPendingSurface(result, await cleanupPrepared(prepared));
  }

  function releasePendingChangeKey(pending: PendingPluginChange): void {
    if (pendingIdByPluginId.get(pending.key) === pending.id) {
      pendingIdByPluginId.delete(pending.key);
    }
  }

  function removePending(pending: PendingPluginChange): void {
    if (pendingById.get(pending.id) === pending) pendingById.delete(pending.id);
    releasePendingChangeKey(pending);
  }

  function retainPending(pending: PendingPluginChange): void {
    // IDs are daemon-issued UUIDs in production. Deleting a stale test/reused
    // entry keeps the current pending candidate authoritative even if a caller
    // supplies a deterministic ID factory.
    terminalById.delete(pending.id);
    pendingById.set(pending.id, pending);
    pendingIdByPluginId.set(pending.key, pending.id);
  }

  function recordTerminal(
    pending: PendingPluginChange,
    result: PluginChangeTerminalResult,
  ): void {
    terminalById.delete(pending.id);
    terminalById.set(pending.id, result);
  }

  async function cancelPending(pending: PendingPluginChange): Promise<PluginChangeDecisionResult> {
    removePending(pending);
    const result = { kind: 'cancelled' } as const;
    recordTerminal(pending, result);
    await cleanupPrepared(pending.prepared);
    return result;
  }

  /** Consume another client's recorded terminal decision at the next natural boundary. */
  async function reconcileApprovalRetirement(pending: PendingPluginChange): Promise<void> {
    if (pending.state !== 'awaitingDecision' || !params.readApprovalRetirement) return;
    const review = projectOutstandingPendingChange(pending);
    if (review?.kind !== 'reviewRequired') return;
    let retired: boolean;
    try {
      retired = await params.readApprovalRetirement(review);
    } catch {
      logger.warnLocalFile('[plugins] Approval retirement read unavailable', { pendingChangeId: pending.id });
      return;
    }
    // The read may overlap an already-admitted apply; finite work owns its
    // existing completion rather than a mid-operation cancellation.
    if (retired && pending.state === 'awaitingDecision' && pendingById.get(pending.id) === pending) {
      await cancelPending(pending);
    }
  }

  /**
   * The one projection of a change that a present user still owes a decision
   * on. Both the by-id rejoin and the enumeration read it, so a listed change
   * and a rejoined change can never disagree about what is outstanding.
   *
   * `null` means this pending record carries no outstanding decision — a
   * candidate the daemon admitted without a review is applied by the request
   * itself and never waits for anybody.
   */
  function projectOutstandingPendingChange(
    pending: PendingPluginChange,
  ): PluginPendingChangeEntry | null {
    if (pending.state === 'applying') {
      return { kind: 'applying', pendingChangeId: pending.id };
    }
    const intent = projectInstallationIntent(pending.prepared);
    return intent && { ...intent, pendingChangeId: pending.id };
  }

  async function tryApply(
    prepared: PreparedDaemonPluginChangeCandidate | PreparedPluginDevelopmentCandidate,
    decision?: Extract<PluginChangeDecision, { decision: 'installAndTrust' }>,
  ): Promise<PluginChangeApplyOrBusyResult> {
    const lease = tryAcquireApplyExclusion(prepared.pluginId);
    if (!lease) {
      return { kind: 'busy', pluginId: prepared.pluginId };
    }
    try {
      if (isDevelopmentCandidate(prepared)) {
        const applyDevelopment = params.applyDevelopment;
        if (!applyDevelopment) {
          return failedPluginChange('plugin_development_runtime_unavailable', undefined, prepared.sourceAuthority.canonicalRoot);
        }
        const result = await runPluginAuthorPhase({
          phase: 'adopt',
          projectRoot: prepared.sourceAuthority.canonicalRoot,
          pluginId: prepared.pluginId,
        }, async () => applyDevelopment(prepared, decision ? {
          optionalSelections: decision.optionalSelections ?? [],
        } : undefined), (result) => result.kind === 'committed');
        return result;
      }
      return await prepared.apply(decision ? {
        optionalSelections: decision.optionalSelections ?? [],
      } : undefined, { onApplied: lease.release });
    } catch (error) {
      return failedPluginChange(
        'plugin_change_failed',
        error,
        isDevelopmentCandidate(prepared) ? prepared.sourceAuthority.canonicalRoot : undefined,
      );
    } finally {
      lease.release();
    }
  }

  /** Every way in ends here: the candidate its source names, refused by the organization or ready to review. */
  async function prepareChange(
    request: PluginChangeRequest,
    sourceRootPath: string | undefined,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Readonly<{ prepared: PreparedDaemonPluginChange }>
    | Extract<PluginInstallPreviewResult, Readonly<{ kind: 'failed' | 'cancelled' | 'registryProfileRequired' }>>> {
    const policy = params.organizationPolicy ?? configuration.organizationPolicy;
    // A readable policy treats add and use alike. An unreadable policy needs
    // the preparer's installed-state evidence to tell a new plugin from an existing one.
    const knownPluginId = policy.status === 'invalid' ? undefined : requestedPluginIdBeforeAcquisition(request);
    if (knownPluginId) {
      const refusal = organizationPolicyRefusal(policy, knownPluginId, 'use');
      if (refusal) return refusal;
    }

    let prepared: PreparedDaemonPluginChange;
    try {
      prepared = await params.prepare(request, options?.signal);
    } catch (error) {
      if (options?.signal?.aborted) return { kind: 'cancelled' };
      if (error instanceof PluginRegistryProfileRequiredError) {
        return { kind: 'registryProfileRequired', ...error.requirement };
      }
      return failedPluginChange('plugin_change_preparation_failed', error, sourceRootPath, 'plugins.change.prepare');
    }
    if (prepared.pluginId === knownPluginId) return { prepared };
    const refusal = organizationPolicyRefusal(policy, prepared.pluginId,
      REMOVING_CHANGE_KINDS.has(request.kind) ? 'remove' : prepared.alreadyInstalled ? 'use' : 'add');
    if (!refusal) return { prepared };
    await cleanupPrepared(prepared);
    return refusal;
  }

  function findPendingDevelopmentSourceChange(registeredRootId: string): PendingPluginChange | undefined {
    return [...pendingById.values()].find(({ prepared }) => (
      isDevelopmentCandidate(prepared) && prepared.sourceAuthority.registeredRootId === registeredRootId
    ));
  }

  return Object.freeze({
    hasPendingDevelopmentSourceChange(registeredRootId) {
      return findPendingDevelopmentSourceChange(registeredRootId) !== undefined;
    },
    async requestPluginChange(request, options) {
      if (options?.signal?.aborted) return { kind: 'cancelled' };
      if (!acceptsChanges()) return admissionRefusal();
      const finishActiveRequest = beginActiveRequest();
      try {
        let preparationRequest = request;
        // An author/Action rejoins the observer's exact retained candidate.
        // New observations still carry their revision and use normal admission.
        if (request.kind === 'development' && request.observedRevision === undefined) {
          const root = await realpath(request.sourceRootPath).catch(() => null);
          if (options?.signal?.aborted) return { kind: 'cancelled' };
          const retained = root === null ? undefined : findPendingDevelopmentSourceChange(root);
          if (retained) {
            await reconcileApprovalRetirement(retained);
            const prepared = retained.prepared;
            const sourceAuthority = isDevelopmentCandidate(prepared) ? prepared.sourceAuthority : null;
            const current = sourceAuthority ? params.resolveDevelopmentSourceAuthority?.({
              pluginId: prepared.pluginId, rootPath: sourceAuthority.registeredRootId,
            }) : null;
            if (pendingById.get(retained.id) === retained) {
              if (retained.state === 'applying' || !params.resolveDevelopmentSourceAuthority
                || !sourceAuthority
                || developmentSourceAuthorityEqual(sourceAuthority, current)) {
                const outstanding = projectOutstandingPendingChange(retained);
                if (outstanding?.kind === 'reviewRequired') return outstanding;
                return { kind: 'busy', pluginId: prepared.pluginId };
              }
              // A new request must not re-present facts already known to be stale.
              // Direct approval still validates the exact retained observation.
              removePending(retained);
              await cleanupPrepared(prepared);
              if (options?.signal?.aborted) return { kind: 'cancelled' };
              if (!acceptsChanges()) return admissionRefusal();
            }
            // Retirement releases review custody, not the registered observation.
            if (current) preparationRequest = {
              ...request, sourceRootPath: current.registeredRootId, observedRevision: current.observedRevision,
            };
          }
        }
        const admitted = await prepareChange(preparationRequest,
          request.kind === 'development' ? request.sourceRootPath : undefined, options);
        if ('kind' in admitted) return admitted;
        const { prepared } = admitted;
        const key = preparedChangeKey(prepared);
        const intent = projectInstallationIntent(prepared);
        let restoredId: string | null = null;
        if (intent && isDevelopmentCandidate(prepared) && (prepared.requiresReview !== false || options?.retainReview === true)
          && !pendingIdByPluginId.has(key) && params.findOpenDevelopmentApproval) {
          try {
            restoredId = await params.findOpenDevelopmentApproval(intent);
          } catch (error) {
            await cleanupPrepared(prepared);
            if (options?.signal?.aborted) return { kind: 'cancelled' };
            return failedPluginChange('plugin_change_preparation_failed', error, preparationRequest.kind === 'development'
              ? preparationRequest.sourceRootPath : undefined, 'plugins.change.prepare');
          }
        }
        if (options?.signal?.aborted) {
          await cleanupPrepared(prepared);
          return { kind: 'cancelled' };
        }
        if (!acceptsChanges()) {
          await cleanupPrepared(prepared);
          return admissionRefusal();
        }
        const pendingId = pendingIdByPluginId.get(key);
        let incumbent = pendingId ? pendingById.get(pendingId) : undefined;
        if (incumbent) {
          await reconcileApprovalRetirement(incumbent);
          incumbent = pendingById.get(incumbent.id);
        }
        if (options?.retainReview === true && incumbent?.state === 'awaitingDecision'
          && !isDevelopmentCandidate(incumbent.prepared) && !isDevelopmentCandidate(prepared)) {
          const outstanding = projectOutstandingPendingChange(incumbent);
          const requested = projectOutstandingPendingChange({ ...incumbent, prepared });
          if (outstanding?.kind === 'reviewRequired' && sameStrictJsonValue(outstanding, requested)) {
            // Native confirmation can end before an approval Artifact exists.
            // Re-present the same retained decision instead of stranding it busy.
            await cleanupPrepared(prepared);
            return outstanding;
          }
        }
        if (incumbent?.state === 'awaitingDecision'
          && isDevelopmentCandidate(incumbent.prepared)
          && incumbent.prepared.requiresReview !== false
          && isDevelopmentCandidate(prepared)
          && prepared.requiresReview === false
          && incumbent.prepared.sourceAuthority.registeredRootId === prepared.sourceAuthority.registeredRootId) {
          // The current source needs no new grant. Retire its obsolete review
          // through the ordinary terminal lifecycle before adopting this edit.
          removePending(incumbent);
          recordTerminal(incumbent, { kind: 'cancelled' });
          await cleanupPrepared(incumbent.prepared);
        }
        if (
          pendingIdByPluginId.has(key)
          || applyingByPluginId.has(prepared.pluginId)
        ) {
          await cleanupPrepared(prepared);
          const waiting = pendingById.get(pendingIdByPluginId.get(key) ?? '')?.state === 'awaitingDecision';
          return { kind: 'busy', pluginId: prepared.pluginId, ...(waiting ? { awaitingApproval: true as const } : {}) };
        }
        if (prepared.requiresReview === false && options?.retainReview !== true) {
          const result = await tryApply(prepared);
          return await cleanupAfterApply(prepared, result);
        }

        if (!intent) {
          await cleanupPrepared(prepared);
          return { kind: 'failed', code: 'plugin_change_review_missing' };
        }

        const id = restoredId && !terminalById.has(restoredId) ? restoredId : createPendingChangeId();
        const pending: PendingPluginChange = {
          id,
          prepared,
          key,
          state: 'awaitingDecision',
          applyPromise: null,
        };
        retainPending(pending);
        return { ...intent, pendingChangeId: id };
      } finally {
        finishActiveRequest();
      }
    },

    async previewPluginInstall(request, options) {
      if (options?.signal?.aborted) return { kind: 'cancelled' };
      if (!acceptsChanges()) return admissionRefusal();
      const finishActiveRequest = beginActiveRequest();
      try {
        const admitted = await prepareChange(request,
          request.kind === 'development' ? request.sourceRootPath : undefined, options);
        if ('kind' in admitted) return admitted;
        const { prepared } = admitted;
        await cleanupPrepared(prepared);
        if (options?.signal?.aborted) return { kind: 'cancelled' };
        return prepared.review
          ? { kind: 'preview', alreadyInstalled: prepared.alreadyInstalled === true, review: prepared.review, summary: prepared.summary }
          : { kind: 'failed', code: 'plugin_change_review_missing' };
      } finally {
        finishActiveRequest();
      }
    },

    async decidePluginChange(decision) {
      const finishActiveRequest = beginActiveRequest();
      try {
        const pending = pendingById.get(decision.pendingChangeId);
        if (!pending) return { kind: 'expired' };
        if (pending.state === 'applying') return await pending.applyPromise!;
        if (decision.decision === 'cancel') {
          return await cancelPending(pending);
        }

        const prepared = pending.prepared;

        pending.state = 'applying';
        pending.applyPromise = (async () => {
          const result = await tryApply(prepared, decision);
          releasePendingChangeKey(pending);
          const settled = await cleanupAfterApply(prepared, result);
          removePending(pending);
          recordTerminal(pending, settled);
          const intent = settled.kind === 'committed' && isDevelopmentCandidate(prepared) ? projectInstallationIntent(prepared) : null;
          if (intent) {
            // A typed install, or one asked for elsewhere, answers the request this daemon published for the same source.
            await params.withdrawOpenDevelopmentApproval?.(intent).catch(() =>
              logger.warnLocalFile('[plugins] Development approval stays open after its install', { pendingChangeId: pending.id }));
          }
          return settled;
        })();
        return await pending.applyPromise;
      } finally {
        finishActiveRequest();
      }
    },

    async statusPluginChange(request) {
      if (!acceptsChanges()) return { kind: 'daemonUnavailable' };
      const pending = pendingById.get(request.pendingChangeId);
      if (pending) {
        await reconcileApprovalRetirement(pending);
      }
      if (pending && pendingById.get(pending.id) === pending) {
        const outstanding = projectOutstandingPendingChange(pending);
        if (outstanding) return outstanding;
      }
      const terminal = terminalById.get(request.pendingChangeId);
      if (terminal) {
        return {
          kind: 'terminal',
          pendingChangeId: request.pendingChangeId,
          result: terminal,
        };
      }
      return { kind: 'expired' };
    },

    /**
     * Enumerates the outstanding decisions this daemon still holds.
     *
     * A stopped or quiescing daemon reports none rather than a stale snapshot:
     * pending changes are in-memory and daemon-lifetime, so there is nothing a
     * successor could honour.
     */
    async listPendingPluginChanges() {
      if (!acceptsChanges()) return { changes: [] };
      await Promise.all([...pendingById.values()].map(reconcileApprovalRetirement));
      return {
        changes: [...pendingById.values()].flatMap((pending) => {
          const outstanding = projectOutstandingPendingChange(pending);
          return outstanding ? [outstanding] : [];
        }),
      };
    },

    async runHardRevocationCurrentnessChange(pluginId, change) {
      const lease = await acquireApplyExclusion(pluginId);
      if (!lease) return;
      try {
        await change({ onApplied: lease.release });
      } finally {
        lease.release();
      }
    },

    async quiesceForHandoff() {
      handoffQuiescenceHolders += 1;
      if (!handoffQuiescenceDrain) {
        const awaiting = [...pendingById.values()].filter((pending) => pending.state === 'awaitingDecision');
        for (const pending of awaiting) removePending(pending);
        const applyingAtHandoff = [...applyingByPluginId.values()];
        const activeRequestsAtHandoff = [...activeRequestDrains];
        handoffQuiescenceDrain = (async () => {
          await Promise.all([
            ...awaiting.map(async (pending) => await cleanupPrepared(pending.prepared)),
            ...applyingAtHandoff.map(async (lease) => await lease.released),
            ...activeRequestsAtHandoff,
          ]);
        })();
      }
      await handoffQuiescenceDrain;

      let resumed = false;
      return Object.freeze({
        resume: () => {
          if (resumed) return;
          resumed = true;
          handoffQuiescenceHolders = Math.max(0, handoffQuiescenceHolders - 1);
          if (handoffQuiescenceHolders === 0) handoffQuiescenceDrain = null;
        },
      });
    },

    isQuiescing() {
      return handoffQuiescenceHolders > 0;
    },

    async shutdown() {
      if (stopped) return;
      stopped = true;
      const awaiting = [...pendingById.values()].filter((pending) => pending.state === 'awaitingDecision');
      for (const pending of awaiting) removePending(pending);
      await Promise.all([
        ...awaiting.map(async (pending) => await cleanupPrepared(pending.prepared)),
        ...[...pendingById.values()].flatMap((pending) => (
          pending.applyPromise ? [pending.applyPromise.then(() => undefined)] : []
        )),
        ...[...applyingByPluginId.values()].map(async (lease) => await lease.released),
        ...activeRequestDrains,
      ]);
      terminalById.clear();
    },
  });
}
