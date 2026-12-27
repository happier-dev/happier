import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { logger } from '@/ui/logger';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';


import { derivePluginAccountExecutionArtifactSlots } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { PluginUiReleaseSlotV1 } from '@happier-dev/protocol/plugins/availability/v1';
import type { PluginUiArtifactsManifestEntryV2 } from '@happier-dev/protocol/plugins/ui/uiArtifactsManifest';
import { snapshotPluginReleaseFactsV1, projectPluginMachineUiArtifactV1 } from '@happier-dev/protocol/plugins/availability/v1';
import type { PluginAvailabilityReleasePublishActionInputV1, PluginMachineMaterializationV1, PluginInstallReviewPrincipalDigest, PluginInstallReviewPrincipalPresentationV1, PluginUpdatePolicyV1 } from '@happier-dev/protocol';
import { PluginInstallReviewPrincipalDigestSchema, PluginInstallReviewPrincipalPresentationV1Schema } from '@happier-dev/protocol/plugins/permissions/grants';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { admitDecodedPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import { pluginInstallReviewPrincipalPresentationMatchesDigest } from '../../daemon/installReviewPrincipal';
import { releaseLessRuntimeMaterializationId } from '../../availability/releaseLessDeclarations';

import type { PluginAccessSelection } from '../install/accessScopeRegistry';
import { projectPluginFailureText } from '../../runtime/lifecycle/utils';
import type { PreparedPluginActivationGraph } from '../../runtime/types';
import type { PreparedPluginDevelopmentActivationGraph } from '../../authoring/sourceModule';
import type { CanonicalPluginManifest } from '../../manifest/types';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '../../projection/registry/sources/generatedBundledPluginManifests';
import type {
  DevelopmentPluginSourceCustody,
  PluginRuntimeSourceAuthority,
} from '../../runtime/sourceAuthority';
import {
  AlgorithmQualifiedIntegritySchema,
  pluginDistributionIdentitiesEqual,
  pluginDistributionRollbackLineagesEqual,
  isPluginTrustRecordAuthorized,
  type PluginTrustRecord,
} from '../install/trustIdentity';
import type { PluginStateFileV1, PluginStateRecord } from '../state';
import { PluginStateFileV1Schema, PluginStateRecordSchema } from '../state';
import { ensurePluginStoreDirectories, resolvePluginStorePaths, type PluginStorePaths } from '../paths';
import { createPluginRegistryCommitCoordinator } from './commitCoordinator';
import { resolveBundledPluginMachineEnablement } from './admittedState';
import {
  PluginRegistryCommitRecordInvalidError,
  PluginRegistryCommitRecordSchema,
  pluginRegistryCommitRecordsEqual,
  quarantineInvalidPluginRegistryCommitRecord,
  readPluginRegistryCommitRecord,
  type PluginRegistryCommitRecord,
} from './commitRecord';
import {
  createDefaultPluginInstallationAvailabilityProjection,
  isPluginGenerationMissingOrDamaged,
  persistInstallationStateRevision,
  readPreparedImmutablePluginGeneration,
  readInstallationStateRevision,
  readPluginRegistryCommitInstallationAuthority,
  retainProcessLocalPreparedInstallationStateRevision,
  type OwnedPreparedImmutablePluginGeneration,
  type PluginInstallationAvailabilityProjection,
  type PluginInstallationStateRevision,
  PluginInstallationAvailabilityProjectionSchema,
} from './generationStore';
import type { PluginGenerationCustodyRetirementRemoteDependencies } from './generationCustodyRetirement';
import { restagePrivatePluginGenerationsForExternalRoot } from './generationRootConversion';
import {
  createPluginRegistryReconciler,
  type PluginRegistryReconcileSurface,
} from './reconcile';
import {
  createPluginRegistryTransactionService,
  type PluginRegistryTransactionResult,
} from './service';

type StateTransform = (current: PluginStateFileV1) => PluginStateFileV1 | Promise<PluginStateFileV1>;

function emptyState(): PluginStateFileV1 {
  return PluginStateFileV1Schema.parse({
    t: 'happier_plugin_state_v1',
    schemaVersion: 1,
    plugins: {},
  });
}

function createPluginMaterializationId(): string {
  return `materialization-${randomUUID()}`;
}

export { resolveBundledPluginMachineEnablement } from './admittedState';

function selectRetainedRuntimeCatalog(
  catalog: PluginInstallationStateRevision['retainedRuntimeCatalog'],
  retention: ReadonlyArray<PluginInstallationStateRevision['rollbackRetention'][number]>,
): Record<string, PluginStateRecord> {
  const retainedIds = new Set(retention.map((entry) => entry.immutableGenerationId));
  return Object.fromEntries(Object.entries(catalog ?? {})
    .filter(([generationId]) => retainedIds.has(generationId)));
}

function createRevision(params: Readonly<{
  revisionId: string;
  createdAtMs: number;
  runtimeCatalog: PluginStateFileV1;
  prior?: PluginInstallationStateRevision;
}>): PluginInstallationStateRevision {
  const runtimeCatalog = PluginStateFileV1Schema.parse(params.runtimeCatalog);
  const prior = params.prior;
  const priorPlugins = prior?.plugins ?? {};
  const plugins = Object.fromEntries(Object.entries(runtimeCatalog.plugins).map(([pluginId, record]) => {
    const installation = priorPlugins[pluginId];
    if (!installation) {
      throw new Error(`Plugin '${pluginId}' must be installed through the immutable generation transaction`);
    }
    return [pluginId, {
      ...installation,
      materializationId: installation.materializationId ?? createPluginMaterializationId(),
      availability: installation.availability
        ?? createDefaultPluginInstallationAvailabilityProjection(installation.source.distribution),
      enabled: record.state.enabled,
    }];
  }));
  return {
    t: 'happier_plugin_installations_v1',
    schemaVersion: 1,
    revisionId: params.revisionId,
    createdAtMs: params.createdAtMs,
    plugins,
    ...(prior?.bundledPluginEnabledById
      ? { bundledPluginEnabledById: prior.bundledPluginEnabledById }
      : {}),
    rollbackRetention: prior?.rollbackRetention ?? [],
    ...(prior?.hardRevocationRevisions
      ? { hardRevocationRevisions: prior.hardRevocationRevisions }
      : {}),
    runtimeCatalog,
    retainedRuntimeCatalog: prior?.retainedRuntimeCatalog ?? {},
  };
}

export type CommitPluginRegistryInstallationInput = Readonly<{
  pluginId: string;
  catalogRecord: PluginStateRecord;
  trust: PluginTrustRecord;
  updatePolicy: PluginUpdatePolicyV1;
  optionalAccess: readonly PluginAccessSelection[];
  /**
   * Immutable acquisition facts retained with the installation, not an
   * Availability snapshot or a generation identity.
   */
  availability?: PluginInstallationAvailabilityProjection;
  /**
   * Verified external acquisition SRI. Local development/path sources must
   * omit this and use immutable generation custody identity instead.
   */
  admittedIntegrity?: string;
  installReviewPrincipalDigest?: PluginInstallReviewPrincipalDigest;
  installReviewPrincipalPresentation?: PluginInstallReviewPrincipalPresentationV1;
  approvedAuthorityManifest: CanonicalPluginManifest;
  /**
   * The sole daemon-custodied immutable candidate reviewed before installation.
   * Its creator owns cleanup; this store adopts it only once the non-conflict
   * registry outcome can reference it durably.
   */
  preparedGeneration: OwnedPreparedImmutablePluginGeneration;
}>;

export class PluginRegistryCandidateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginRegistryCandidateConflictError';
  }
}

export type PluginRunningSessionDisposition =
  | 'retainRunningSessions'
  | 'revokeRunningSessions';

export type PluginRunningSessionRevocationScope = Readonly<{
  kind: 'immutableGeneration';
  pluginId: string;
  immutableGenerationId: string;
}>;

export type PluginRegistryRuntimeRefresh = 'admission' | 'accountCensusRecovery' | 'daemonDatabaseAllocation' | 'mcpEventDeclarations';

export type PluginRegistryRuntimeCandidate = Readonly<{
  mutationKind: 'state' | 'install' | 'rollback' | 'uninstall';
  /** Reuses the current installation revision for changed runtime facts. */
  runtimeRefresh?: PluginRegistryRuntimeRefresh;
  runningSessionDisposition: PluginRunningSessionDisposition;
  runningSessionRevocationScope?: PluginRunningSessionRevocationScope;
  changedPluginIds: readonly string[];
  runtimeCatalog: PluginStateFileV1;
  installationState: PluginInstallationStateRevision;
  pluginOccurrenceIds: PluginRegistryCommitRecord['pluginOccurrenceIds'];
  preparedActivationGraphsByPluginId?: ReadonlyMap<string, PreparedPluginActivationGraph>;
}>;

export type PreparedPluginRegistryRuntime = Readonly<{
  abort: () => Promise<void>;
  notifyDurableRunningSessionDisposition?: (
    record: PluginRegistryCommitRecord,
  ) => void;
  adopt: (
    record: PluginRegistryCommitRecord,
  ) => Promise<Readonly<Record<string, string | null>> | void>;
  rebase?: (candidate: PluginRegistryRuntimeCandidate) => Promise<PreparedPluginRegistryRuntime>;
}>;

export type PluginDevelopmentRuntimeCandidate = Readonly<{
    pluginId: string;
    /** The installation owner supplies this before preparing a first adoption. */
    materializationId?: string;
    installationState?: PluginInstallationStateRevision;
    manifest: CanonicalPluginManifest;
    sourceAuthority: Extract<PluginRuntimeSourceAuthority, DevelopmentPluginSourceCustody>;
    preparedActivationGraph: PreparedPluginDevelopmentActivationGraph;
}>;

export type PluginDevelopmentRuntimeRemoval = Readonly<{
  pluginId: string;
  registeredRootId: string;
}>;

export type PluginRegistryRuntimeLifecycle = Readonly<{
  prepare: (candidate: PluginRegistryRuntimeCandidate) => Promise<PreparedPluginRegistryRuntime>;
  prepareDevelopment?: (candidate: PluginDevelopmentRuntimeCandidate) => Promise<Readonly<{
    diagnostic?: PluginCompatibilityDiagnostic;
    abort: () => Promise<void>;
    adopt: (record?: PluginRegistryCommitRecord) => Promise<void>;
  }>>;
  prepareDevelopmentRemoval?: (removal: PluginDevelopmentRuntimeRemoval) => Promise<Readonly<{
    abort: () => Promise<void>;
    adopt: () => Promise<void>;
  }> | null>;
}>;

export type PluginRegistryStateMutationResult = Readonly<{
  catalog: PluginStateFileV1;
  transaction:
    | Extract<PluginRegistryTransactionResult, { status: 'committed' }>
    | Extract<PluginRegistryTransactionResult, { status: 'outcomeUnknown' }>;
}>;

/**
 * The install registry's complete persisted facts for one outbound
 * Availability report. It deliberately has no Machine or server identity:
 * the daemon boundary supplies those live transport facts without becoming a
 * second install-state owner.
 */
export type PluginAccountExecutableSource = Readonly<{
  release: Pick<PluginAvailabilityReleasePublishActionInputV1['facts'], 'ref' | 'archiveDigestSha256'>;
  installedRoot: string;
  artifacts: readonly Readonly<{ graph: PluginUiArtifactsManifestEntryV2; slots: readonly PluginUiReleaseSlotV1[] }>[];
}>;

export type PluginRegistryAvailabilityInventory = Readonly<{
  revision: number;
  releasePublications: readonly PluginAvailabilityReleasePublishActionInputV1[];
  accountExecutableSources?: readonly PluginAccountExecutableSource[];
  materializations: readonly Omit<
    PluginMachineMaterializationV1,
    'serverIdentityId' | 'machineId'
  >[];
}>;

/** Trust withdrawal leaves a development record for reinstallation, with its runtime disabled. */
export function readDevelopmentInstallationState(record?: PluginStateRecord): 'uninstalled' | 'enabled' | 'disabled' | 'reviewRequired' {
  if (!record) return 'uninstalled';
  if (record.state.enabled) return 'enabled';
  return record.source.kind === 'path' && record.source.devWatch === true
    && record.source.trustPolicy === 'untrusted' && record.install.trust === undefined
    ? 'reviewRequired'
    : 'disabled';
}

/**
 * Whether this exact installed record may carry that explicit update policy.
 *
 * One rule, read by both the durable mutation below and the daemon change
 * boundary that reports it: a bundled entry ships with the host and has no
 * user-owned update channel, a record with no host trust left has no channel to
 * govern. `allowed` makes an explicit update eligible on that trusted channel;
 * it does not itself decide review. Authority review is derived from the
 * staged candidate and incumbent grants by the daemon classifier.
 */
export function resolvePluginUpdatePolicyChangeRejection(
  record: PluginStateRecord | undefined,
  updatePolicy: PluginUpdatePolicyV1,
): Readonly<{ code: string; message: string }> | null {
  if (!record) {
    return { code: 'plugin_not_found', message: 'Unknown plugin id' };
  }
  if (record.source.kind === 'bundled') {
    return {
      code: 'plugin_update_policy_unsupported',
      message: 'A bundled first-party plugin ships with the host and has no update policy',
    };
  }
  const trust = record.install.trust;
  if (!trust || record.source.trustPolicy === 'untrusted') {
    return {
      code: 'plugin_update_trust_unavailable',
      message: 'This plugin has no current trusted update channel to govern',
    };
  }
  return null;
}

function resolveChangedPluginIds(
  current: PluginStateFileV1,
  next: PluginStateFileV1,
): readonly string[] {
  const pluginIds = new Set([...Object.keys(current.plugins), ...Object.keys(next.plugins)]);
  return Object.freeze([...pluginIds]
    .filter((pluginId) => JSON.stringify(current.plugins[pluginId]) !== JSON.stringify(next.plugins[pluginId]))
    .sort());
}

async function readCommittedState(paths: PluginStorePaths, commit: PluginRegistryCommitRecord): Promise<Readonly<{
  commit: PluginRegistryCommitRecord;
  revision: PluginInstallationStateRevision;
  catalog: PluginStateFileV1;
  installationAuthority: PluginInstallationStateRevision | null;
}>> {
  const installationAuthority = await readPluginRegistryCommitInstallationAuthority(paths, commit);
  // An empty predecessor also has a readable catalog. Only admitted
  // installation authority can be reused for reconciliation.
  const revision = installationAuthority ?? await readInstallationStateRevision({
    paths,
    reference: commit.installationState,
    commit,
  });
  if (!revision.runtimeCatalog) {
    throw new Error('Current plugin registry revision has no canonical runtime catalog');
  }
  return { commit, revision, catalog: revision.runtimeCatalog, installationAuthority };
}

/** Live admitted catalog facts for readers that do not need rollback or mutation services. */
export async function readCurrentPluginRegistryEnablement(paths: PluginStorePaths): Promise<Readonly<{
  state: PluginStateFileV1;
  bundledPluginEnabledById: Readonly<Record<string, boolean>>;
}> | null> {
  const commit = await readPluginRegistryCommitRecord(paths);
  if (!commit) return null;
  const { catalog, revision } = await readCommittedState(paths, commit);
  return {
    state: catalog,
    bundledPluginEnabledById: resolveBundledPluginMachineEnablement({
      state: catalog, bundledPluginEnabledById: revision.bundledPluginEnabledById,
    }),
  };
}

export function createPluginRegistryStateStore(params?: Readonly<{
  happyHomeDir?: string;
  owner?: Readonly<{ pid: number; instanceId: string }>;
  nowMs?: () => number;
  reconciliationSurfaces?: readonly PluginRegistryReconcileSurface[];
  generationCustodyRetirement?: PluginGenerationCustodyRetirementRemoteDependencies;
  retainedCurrentHostGenerationIds?: readonly string[];
  runtimeLifecycle?: PluginRegistryRuntimeLifecycle;
  /**
   * Explicit operator recovery start. An unreadable durable current record is
   * moved aside instead of failing the process, so the documented repair
   * affordance covers the one failure that persists across every start.
   */
  pluginRecovery?: boolean;
  onCommitRecordQuarantined?: (info: Readonly<{
    filePath: string;
    quarantinePath: string;
    issues: readonly string[];
  }>) => void;
  onApplied?: (record: PluginRegistryCommitRecord) => void;
  onReconciliationPending?: (diagnostic: Readonly<{
    operation: string;
    pendingSurfaces: readonly string[];
    message?: string;
  }>) => void;
  runHardRevocationCurrentnessChange?: (
    pluginId: string,
    change: (control: Readonly<{ onApplied: () => void }>) => Promise<void>,
  ) => Promise<void>;
}>): Readonly<{
  paths: PluginStorePaths;
  initialize: () => Promise<PluginStateFileV1>;
  read: () => Promise<PluginStateFileV1>;
  readUpdateSources: () => Promise<Readonly<{
    state: PluginStateFileV1;
    admittedIntegrityByPluginId: Readonly<Record<string, string>>;
  }>>;
  /** Verify retained rollback generations for these IDs only. Omit the selection for the full catalog. */
  readSnapshot: (options?: Readonly<{ rollbackPluginIds?: readonly string[] }>) => Promise<Readonly<{
    revision: number;
    state: PluginStateFileV1;
    /** Machine desired enablement for bundled declarations; absent entries default on. */
    bundledPluginEnabledById: Readonly<Record<string, boolean>>;
    pluginOccurrenceIds: PluginRegistryCommitRecord['pluginOccurrenceIds'];
    /** Exact persisted installation epoch for each current plugin in this commit. */
    materializationIdsByPluginId: Readonly<Record<string, string>>;
    rollbackAvailabilityByPluginId: Readonly<Record<string, 'available' | 'unavailable'>>;
    admittedIntegrityByPluginId: Readonly<Record<string, string>>;
    installReviewPrincipalDigestsByPluginId: Readonly<
      Record<string, PluginInstallReviewPrincipalDigest>
    >;
    installReviewPrincipalPresentationsByPluginId: Readonly<
      Record<string, PluginInstallReviewPrincipalPresentationV1>
    >;
    approvedAuthorityManifestsByPluginId: Readonly<Record<string, CanonicalPluginManifest>>;
  }>>;
  readAvailabilityInventory: () => Promise<PluginRegistryAvailabilityInventory>;
  readAccountExecutableSources: (pluginIds: readonly string[] | null) => Promise<readonly PluginAccountExecutableSource[]>;
  readAvailabilityInventoryForCommit: (
    record: PluginRegistryCommitRecord,
  ) => Promise<PluginRegistryAvailabilityInventory>;
  write: (next: PluginStateFileV1) => Promise<void>;
  update: (transform: StateTransform) => Promise<PluginStateFileV1>;
  updateWithResult: (transform: StateTransform) => Promise<PluginRegistryStateMutationResult>;
  refreshRuntime: (pluginIds: readonly string[], reason?: PluginRegistryRuntimeRefresh) => Promise<void>;
  install: (input: CommitPluginRegistryInstallationInput) => Promise<PluginRegistryTransactionResult>;
  rollback: (pluginId: string) => Promise<PluginStateFileV1>;
  rollbackWithResult: (pluginId: string) => Promise<PluginRegistryStateMutationResult>;
  setEnabled: (pluginId: string, enabled: boolean) => Promise<PluginStateFileV1>;
  setEnabledWithResult: (pluginId: string, enabled: boolean) => Promise<PluginRegistryStateMutationResult | null>;
  setUpdatePolicyWithResult: (
    pluginId: string,
    updatePolicy: PluginUpdatePolicyV1,
  ) => Promise<PluginRegistryStateMutationResult | null>;
  forgetTrustWithResult: (
    pluginId: string,
    options?: Readonly<{ expectedDevelopmentRootId: string }>,
  ) => Promise<PluginRegistryStateMutationResult | null>;
  uninstall: (pluginId: string) => Promise<PluginStateFileV1>;
  uninstallWithResult: (
    pluginId: string,
  ) => Promise<PluginRegistryStateMutationResult | null>;
  approveDevelopmentAuthorityWithResult: (input: Readonly<{
    pluginId: string;
    expectedRevision: number;
    approvedAuthorityManifest: CanonicalPluginManifest;
    catalogRecord: PluginStateRecord;
    trust: PluginTrustRecord;
    updatePolicy: PluginUpdatePolicyV1;
    optionalAccess: readonly PluginAccessSelection[];
    prepareRuntime?: (
      materializationId: string,
      installationState: PluginInstallationStateRevision,
    ) => Promise<PreparedPluginRegistryRuntime>;
    installReviewPrincipalDigest?: PluginInstallReviewPrincipalDigest;
    installReviewPrincipalPresentation?: PluginInstallReviewPrincipalPresentationV1;
  }>) => Promise<PluginRegistryStateMutationResult | null>;
  hardRevokeRunningSessionsForGenerationIntegrityFailure: (
    input: Readonly<{
      pluginId: string;
      immutableGenerationId: string;
    }>,
  ) => Promise<void>;
}> {
  const paths = resolvePluginStorePaths({ happyHomeDir: params?.happyHomeDir });
  const nowMs = params?.nowMs ?? Date.now;
  const owner = params?.owner ?? {
    pid: process.pid,
    instanceId: `plugin-registry-${process.pid}-${randomUUID()}`,
  };
  const runtimeLifecycle = params?.runtimeLifecycle;
  const onApplied = params?.onApplied;
  const onReconciliationPending = params?.onReconciliationPending;
  const runHardRevocationCurrentnessChange = params?.runHardRevocationCurrentnessChange;
  const coordinator = createPluginRegistryCommitCoordinator({ paths });
  const pluginRecovery = params?.pluginRecovery === true;
  const onCommitRecordQuarantined = params?.onCommitRecordQuarantined;
  /**
   * The durable current record is the one startup input whose rejection recurs
   * forever. A normal start still fails closed rather than discarding plugin
   * state, and only an explicitly requested recovery start moves it aside.
   */
  async function readCurrentCommit(): Promise<PluginRegistryCommitRecord | null> {
    try {
      return await coordinator.readCurrent();
    } catch (error) {
      if (!pluginRecovery || !(error instanceof PluginRegistryCommitRecordInvalidError)) throw error;
      const quarantinePath = await quarantineInvalidPluginRegistryCommitRecord({ paths, nowMs });
      onCommitRecordQuarantined?.({
        filePath: error.filePath,
        quarantinePath,
        issues: error.issues,
      });
      return null;
    }
  }
  async function readVerifiedRollbackGeneration(
    retention: PluginInstallationStateRevision['rollbackRetention'][number],
  ): Promise<Awaited<ReturnType<typeof readPreparedImmutablePluginGeneration>>> {
    const prepared = await readPreparedImmutablePluginGeneration({
      paths,
      immutableGenerationId: retention.immutableGenerationId,
    });
    if (
      prepared.record.pluginId !== retention.pluginId
      || prepared.record.immutableGenerationId !== retention.immutableGenerationId
    ) {
      throw new Error(
        `Plugin '${retention.pluginId}' retained identity does not match immutable generation `
        + `'${retention.immutableGenerationId}'`,
      );
    }
    return prepared;
  }
  const reconciler = createPluginRegistryReconciler({
    paths,
    readState: async (commit) => {
      const state = await readPluginRegistryCommitInstallationAuthority(paths, commit);
      if (!state) throw new Error('Plugin registry reconciliation cannot consume an empty installation authority');
      return state;
    },
    surfaces: [
      ...(params?.reconciliationSurfaces ?? []),
      {
        name: 'generationCleanup',
        apply: async ({ commit, isCurrent }) => {
          const { reconcilePluginGenerationCustodyRetirement } = await import('./generationCustodyRetirement');
          const cleanup = await reconcilePluginGenerationCustodyRetirement({
            paths,
            commit,
            retainedCurrentHostGenerationIds:
              params?.retainedCurrentHostGenerationIds,
            isCommitCurrent: isCurrent,
            ...params?.generationCustodyRetirement,
          });
          if (cleanup.status === 'authentication-unavailable') {
            throw new Error('Authenticated immutable generation custody retirement is pending');
          }
          if (cleanup.failures.length > 0) {
            throw new Error(`Immutable generation cleanup remains pending: ${cleanup.failures
              .map((failure) => failure.generationId
                ? `${failure.generationId}: ${failure.message}`
                : failure.message)
              .join('; ')}`);
          }
        },
      },
    ],
  });
  const transactionService = createPluginRegistryTransactionService({ coordinator });

  async function reconcileRecord(
    record: PluginRegistryCommitRecord,
    installationState?: PluginInstallationStateRevision,
  ): Promise<Readonly<{
    status: 'reconciled' | 'retryable';
    message?: string;
  }>> {
    try {
      const reconciliation = await reconciler.reconcile(installationState ? { commit: record, installationState } : undefined);
      if (
        reconciliation.status === 'reconciled'
        && pluginRegistryCommitRecordsEqual(reconciliation.commit, record)
      ) {
        return { status: 'reconciled' };
      }
      const failed = Object.entries(reconciliation.surfaces)
        .filter(([, surface]) => surface.status !== 'applied')
        .map(([name, surface]) => `${name}: ${surface.message ?? surface.status}`);
      return {
        status: 'retryable',
        message: projectPluginFailureText(new Error(
          failed.join('; ') || 'Registry reconciliation did not reach the committed revision',
        )),
      };
    } catch (error) {
      return {
        status: 'retryable',
        message: projectPluginFailureText(error),
      };
    }
  }

  function reportPendingReconciliation(
    operation: string,
    pendingSurfaces: readonly string[],
    message?: string,
  ): void {
    if (!pendingSurfaces.includes('reconciliation')) return;
    // `reconcileRecord` is the sole state-store boundary that projects its
    // failure text; the daemon sink receives that bounded result unchanged.
    onReconciliationPending?.({
      operation,
      pendingSurfaces,
      ...(message ? { message } : {}),
    });
  }

  async function bootstrap(): Promise<PluginRegistryCommitRecord> {
    await ensurePluginStoreDirectories({ happyHomeDir: paths.happyHomeDir });
    while (true) {
      const existing = await readCurrentCommit();
      if (existing) return existing;
      const transactionId = `cutover-${randomUUID()}`;
      const revisionId = `state-${randomUUID()}`;
      const preparedStateRevision = retainProcessLocalPreparedInstallationStateRevision(paths, revisionId);
      const result = await (async () => {
        try {
          return await coordinator.commit({
            transactionId,
            baseRevision: null,
            expectedCurrent: null,
            buildNext: async () => {
              const createdAtMs = nowMs();
              const revision: PluginInstallationStateRevision = {
                t: 'happier_plugin_installations_v1',
                schemaVersion: 1,
                revisionId,
                createdAtMs,
                plugins: {},
                rollbackRetention: [],
                runtimeCatalog: emptyState(),
                retainedRuntimeCatalog: {},
              };
              const installationState = await persistInstallationStateRevision({ paths, state: revision });
              return PluginRegistryCommitRecordSchema.parse({
                t: 'happier_plugin_registry_commit_v1',
                schemaVersion: 1,
                revision: 0,
                transactionId,
                baseRevision: null,
                installationState,
                pluginOccurrenceIds: {},
                createdAtMs,
                creator: owner,
              });
            },
          });
        } finally {
          preparedStateRevision.release();
        }
      })();
      if (result.status === 'committed') {
        // The durable record is authoritative even when a derived surface is
        // temporarily unavailable; startup will retry reconciliation.
        const reconciliation = await reconcileRecord(result.record);
        if (reconciliation.status === 'retryable') {
          reportPendingReconciliation('startup', Object.freeze(['reconciliation']), reconciliation.message);
        }
        return result.record;
      }
      if (result.status === 'committed_durability_pending') return result.record;
      if (result.status === 'conflict') continue;
      throw new Error('Plugin registry initialization was aborted');
    }
  }

  async function readCurrent(): Promise<Readonly<{
    commit: PluginRegistryCommitRecord;
    revision: PluginInstallationStateRevision;
    catalog: PluginStateFileV1;
  }>> {
    const commit = await readCurrentCommit() ?? await bootstrap();
    const current = await readCommittedState(paths, commit);
    // Derived surfaces never decide currentness. A retryable reconciliation
    // leaves the durable commit authoritative and is retried by the next
    // startup/current-state read.
    const reconciliation = await reconcileRecord(commit, current.installationAuthority ?? undefined);
    if (reconciliation.status === 'retryable') {
      reportPendingReconciliation('startup', Object.freeze(['reconciliation']), reconciliation.message);
    }
    return current;
  }

  async function readPersistedCurrent(): Promise<Awaited<ReturnType<typeof readCommittedState>> | null> {
    const commit = await readCurrentCommit();
    if (!commit) return null;
    return await readCommittedState(paths, commit);
  }

  function projectAdmittedIntegrities(revision: PluginInstallationStateRevision) {
    return Object.freeze(Object.fromEntries(
      Object.entries(revision.plugins).flatMap(([pluginId, installation]) => (
        installation.source.distribution.kind !== 'localPath' && installation.source.admittedIntegrity
          ? [[pluginId, installation.source.admittedIntegrity] as const]
          : []
      )),
    ));
  }

  function installationTrustState(pluginId: string, installation: PluginInstallationStateRevision['plugins'][string], catalogRecord: PluginStateRecord) {
    return isPluginTrustRecordAuthorized(installation.trust, { pluginId, distribution: installation.source.distribution })
      ? 'trusted' as const
      : catalogRecord.source.trustPolicy === 'untrusted' ? 'revoked' as const : 'untrusted' as const;
  }

  function projectAccountExecutableSource(input: Readonly<{
    release: PluginAvailabilityReleasePublishActionInputV1['facts'];
    generation: PluginRegistryCommitRecord['pluginOccurrenceIds'][string] | undefined;
    enabled: boolean;
    trustState: ReturnType<typeof installationTrustState>;
  }>): PluginAccountExecutableSource | null {
    if (!input.enabled || input.trustState !== 'trusted' || !input.generation) return null;
    const installedRoot = join(paths.generationsDir, input.generation.immutableGenerationId);
    const { ref, archiveDigestSha256, normalizedManifest, uiSlots } = input.release;
    if (uiSlots.length === 0) return null;
    const accountSlots = derivePluginAccountExecutionArtifactSlots(normalizedManifest.contributes);
    const byArtifact = new Map<string, { graph: PluginUiArtifactsManifestEntryV2; slots: PluginUiReleaseSlotV1[] }>();
    for (const slot of uiSlots) {
      if (slot.tier !== 'reactNative' || !slot.artifactGraph || !accountSlots.some(account =>
        account.releaseContributionId === slot.contributionId && account.registrationRight.target.artifactId === slot.artifactId)) continue;
      let artifact = byArtifact.get(slot.artifactId);
      if (!artifact) {
        artifact = { graph: slot.artifactGraph, slots: [] };
        byArtifact.set(slot.artifactId, artifact);
      }
      artifact.slots.push(slot);
    }
    return byArtifact.size > 0 ? { release: { ref, archiveDigestSha256 }, installedRoot, artifacts: [...byArtifact.values()] } : null;
  }

  async function projectAvailabilityInventory(
    current: Awaited<ReturnType<typeof readCommittedState>>,
  ): Promise<PluginRegistryAvailabilityInventory> {
    const releasePublications: PluginAvailabilityReleasePublishActionInputV1[] = [];
    const accountExecutableSources: PluginAccountExecutableSource[] = [];
    const installedMaterializations = Object.entries(current.revision.plugins).map(([
      pluginId,
      installation,
    ]) => {
      const catalogRecord = current.catalog.plugins[pluginId];
      if (!catalogRecord) {
        throw new Error(
          `Plugin '${pluginId}' availability projection has no canonical catalog record`,
        );
      }
      if (!installation.materializationId || !installation.availability) {
        throw new Error(
          `Plugin '${pluginId}' availability projection requires migrated installation facts`,
        );
      }
      const availability = installation.availability;
      let release: ReturnType<typeof snapshotPluginReleaseFactsV1> | undefined;
      if (availability.portableRelease) {
        release = snapshotPluginReleaseFactsV1(availability.release);
        releasePublications.push(Object.freeze({
          facts: release,
          sourceClass: availability.sourceClass,
        }));
      }
      const uiArtifacts = Object.freeze((release?.uiSlots ?? []).map(projectPluginMachineUiArtifactV1));
      const trustState = installationTrustState(pluginId, installation, catalogRecord);
      if (release) {
        const source = projectAccountExecutableSource({ release, generation: current.commit.pluginOccurrenceIds[pluginId],
          enabled: installation.enabled, trustState });
        if (source) accountExecutableSources.push(source);
      }
      return Object.freeze({
        materializationId: installation.materializationId,
        pluginId,
        version: catalogRecord.install.manifestVersion,
        sourceClass: availability.sourceClass,
        portableRelease: availability.portableRelease,
        ...(release
          ? { archiveDigestSha256: release.archiveDigestSha256, declaredManifest: release.normalizedManifest }
          : {}),
        uiArtifacts,
        enabled: installation.enabled,
        trustState,
        observedAt: current.revision.createdAtMs,
      });
    });
    const bundledMachineEnablement = resolveBundledPluginMachineEnablement({
      state: current.catalog,
      bundledPluginEnabledById: current.revision.bundledPluginEnabledById,
    });
    // Disabled bundled sources leave the runtime declaration graph. Keep their
    // installation observation in the census without loading the source.
    const disabledBundledMaterializations = BUNDLED_FIRST_PARTY_PLUGIN_METADATA.flatMap(({ pluginId, packageVersion }) =>
      bundledMachineEnablement[pluginId] === false && !current.revision.plugins[pluginId]
        ? [Object.freeze({
            materializationId: releaseLessRuntimeMaterializationId(pluginId),
            pluginId,
            version: packageVersion,
            sourceClass: 'bundledFirstParty' as const,
            portableRelease: false,
            uiArtifacts: Object.freeze([]),
            enabled: false,
            trustState: 'untrusted' as const,
            observedAt: current.revision.createdAtMs,
          })]
        : []);
    return Object.freeze({
      revision: current.commit.revision,
      ...(accountExecutableSources.length > 0 ? { accountExecutableSources: Object.freeze(accountExecutableSources) } : {}),
      releasePublications: Object.freeze([...releasePublications].sort((left, right) => (
        `${left.facts.ref.pluginId}\u0000${left.facts.ref.version}`.localeCompare(
          `${right.facts.ref.pluginId}\u0000${right.facts.ref.version}`,
        )
      ))),
      materializations: Object.freeze([
        ...installedMaterializations,
        ...disabledBundledMaterializations,
      ].sort((left, right) => (
        left.materializationId.localeCompare(right.materializationId)
      ))),
    });
  }

  function throwPrecommitFailure(result: Exclude<
    PluginRegistryTransactionResult,
    { status: 'committed' | 'outcomeUnknown' | 'conflict' }
  >): never {
    if (result.status === 'aborted') {
      throw new Error(result.abortMessage ?? 'Plugin registry transaction was aborted before promotion');
    }
    if (result.abortMessage) {
      logger.warnLocalFile('[plugins] Registry transaction cleanup failed', {
        phase: result.phase,
        failure: result.message,
        cleanup: result.abortMessage,
      });
    }
    throw result.cause;
  }

  function requireRuntimeLifecycle(): PluginRegistryRuntimeLifecycle {
    if (!runtimeLifecycle) {
      throw new Error('Plugin registry mutation requires a runtime lifecycle');
    }
    return runtimeLifecycle;
  }

  async function refreshRuntime(pluginIds: readonly string[], reason: PluginRegistryRuntimeRefresh = 'admission'): Promise<void> {
    const lifecycle = requireRuntimeLifecycle();
    const current = await readCurrent();
    const prepared = await lifecycle.prepare({
      mutationKind: 'state',
      runtimeRefresh: reason,
      runningSessionDisposition: 'retainRunningSessions',
      changedPluginIds: pluginIds,
      runtimeCatalog: current.catalog,
      installationState: current.revision,
      pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
    });
    try {
      await prepared.adopt(current.commit);
    } catch (error) {
      await prepared.abort();
      throw error;
    }
  }

  async function updateWithResult(transform: StateTransform): Promise<PluginRegistryStateMutationResult> {
    const lifecycle = requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      const nextCatalog = PluginStateFileV1Schema.parse(await transform(structuredClone(current.catalog)));
      const transactionId = `state-${randomUUID()}`;
      const createdAtMs = nowMs();
      const revision = createRevision({
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        runtimeCatalog: nextCatalog,
        prior: current.revision,
      });
      const preparedStateRevision = retainProcessLocalPreparedInstallationStateRevision(paths, revision.revisionId);
      try {
        const installationState = await persistInstallationStateRevision({ paths, state: revision });
        const result = await transactionService.execute({
          transactionId,
          baseRevision: current.commit.revision,
          expectedCurrent: current.commit,
          prepare: async () => ({ revision, installationState }),
          validateAndActivate: async () => await lifecycle.prepare({
            mutationKind: 'state',
            runningSessionDisposition: 'retainRunningSessions',
            changedPluginIds: resolveChangedPluginIds(current.catalog, nextCatalog),
            runtimeCatalog: nextCatalog,
            installationState: revision,
            pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
          }),
          persist: async () => PluginRegistryCommitRecordSchema.parse({
              ...current.commit,
              revision: current.commit.revision + 1,
              transactionId,
              baseRevision: current.commit.revision,
              installationState,
              createdAtMs,
              creator: owner,
            }),
          abortPrepared: async (_prepared, runtime) => await runtime?.abort(),
          adopt: async (record, runtime) => {
            runtime.notifyDurableRunningSessionDisposition?.(record);
            const appliedGenerationsByPluginId = await runtime.adopt(record);
            onApplied?.(record);
            return appliedGenerationsByPluginId;
          },
          reconcile: reconcileRecord,
          retirePrevious: async () => undefined,
          cleanup: async () => undefined,
        });
        if (result.status === 'committed' || result.status === 'outcomeUnknown') {
          return Object.freeze({ catalog: nextCatalog, transaction: result });
        }
        if (result.status === 'conflict') continue;
        throwPrecommitFailure(result);
      } finally {
        preparedStateRevision.release();
      }
    }
  }

  async function update(transform: StateTransform): Promise<PluginStateFileV1> {
    return (await updateWithResult(transform)).catalog;
  }

  async function initialize(): Promise<PluginStateFileV1> {
    const failures = await restagePrivatePluginGenerationsForExternalRoot({ paths, readCurrentCommit });
    if (failures.length > 0) {
      onReconciliationPending?.({
        operation: 'startup',
        pendingSurfaces: Object.freeze(['generationRootConversion']),
        message: projectPluginFailureText(new Error(`Plugin generation code-root conversion: ${failures.join('; ')}`)),
      });
    }
    while (true) {
      const current = await readCurrent();
      const requiresAvailabilityMigration = Object.values(current.revision.plugins).some((installation) => (
        !installation.materializationId || !installation.availability
      ));
      if (!requiresAvailabilityMigration) return current.catalog;
      if (requiresAvailabilityMigration && !runtimeLifecycle) {
        // Read-only callers must not manufacture runtime adoption just to add
        // outbound-report facts. The daemon lifecycle performs this migration
        // before it asks for an Availability inventory.
        return current.catalog;
      }

      // This is a persistence-only normalization: its catalog and immutable
      // generations are unchanged. Routing it through updateWithResult would
      // adopt a registry with no changed plugin ids before the daemon's cold
      // lifecycle can activate and bootstrap its external contributions.
      const transactionId = `availability-${randomUUID()}`;
      const createdAtMs = nowMs();
      const revision = createRevision({
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        runtimeCatalog: current.catalog,
        prior: current.revision,
      });
      const preparedStateRevision = retainProcessLocalPreparedInstallationStateRevision(paths, revision.revisionId);
      try {
        const installationState = await persistInstallationStateRevision({ paths, state: revision });
        const result = await coordinator.commit({
          transactionId,
          baseRevision: current.commit.revision,
          expectedCurrent: current.commit,
          buildNext: async () => PluginRegistryCommitRecordSchema.parse({
            ...current.commit,
            revision: current.commit.revision + 1,
            transactionId,
            baseRevision: current.commit.revision,
            installationState,
            createdAtMs,
            creator: owner,
          }),
        });
        if (result.status === 'conflict') continue;
        if (result.status === 'aborted') {
          throw new Error('Plugin registry availability migration was aborted');
        }
        return current.catalog;
      } finally {
        preparedStateRevision.release();
      }
    }
  }

  async function commitRevision(params: Readonly<{
    current: Awaited<ReturnType<typeof readCurrent>>;
    revision: PluginInstallationStateRevision;
    pluginOccurrenceIds: PluginRegistryCommitRecord['pluginOccurrenceIds'];
    transactionId: string;
    createdAtMs: number;
    mutationKind: PluginRegistryRuntimeCandidate['mutationKind'];
    runningSessionDisposition: PluginRunningSessionDisposition;
    runningSessionRevocationScope?: PluginRunningSessionRevocationScope;
    changedPluginIds: readonly string[];
    onApplied?: () => void;
    retryRuntime?: PreparedPluginRegistryRuntime;
    preparedRuntime?: PreparedPluginRegistryRuntime;
    retainRuntimeOnConflict?: boolean;
    preparedActivationGraphsByPluginId?: ReadonlyMap<string, PreparedPluginActivationGraph>;
  }>): Promise<
    | PluginRegistryTransactionResult
    | (Extract<PluginRegistryTransactionResult, { status: 'conflict' }> & Readonly<{
        retryRuntime: PreparedPluginRegistryRuntime;
      }>)
  > {
    const lifecycle = requireRuntimeLifecycle();
    if (
      params.runningSessionRevocationScope
      && (
        params.runningSessionDisposition !== 'revokeRunningSessions'
        || !params.changedPluginIds.includes(
          params.runningSessionRevocationScope.pluginId,
        )
      )
    ) {
      throw new Error(
        'Immutable-generation running Session revocation scope must belong to the changed plugin',
      );
    }
    const hardRevocationRevisions = {
      ...(params.current.revision.hardRevocationRevisions ?? {}),
    };
    for (const [pluginId, revision] of Object.entries(
      params.revision.hardRevocationRevisions ?? {},
    )) {
      hardRevocationRevisions[pluginId] = Math.max(
        hardRevocationRevisions[pluginId] ?? 0,
        revision,
      );
    }
    if (params.runningSessionDisposition === 'revokeRunningSessions') {
      const nextRevision = params.current.commit.revision + 1;
      for (const pluginId of params.changedPluginIds) {
        hardRevocationRevisions[pluginId] = nextRevision;
      }
    }
    const revision: PluginInstallationStateRevision = {
      ...params.revision,
      ...(Object.keys(hardRevocationRevisions).length > 0
        ? { hardRevocationRevisions }
        : {}),
    };
    const preparedStateRevision = retainProcessLocalPreparedInstallationStateRevision(paths, revision.revisionId);
    try {
      const installationState = await persistInstallationStateRevision({ paths, state: revision });
      const result = await transactionService.execute({
        transactionId: params.transactionId,
        baseRevision: params.current.commit.revision,
        expectedCurrent: params.current.commit,
        prepare: async () => ({ installationState }),
        validateAndActivate: async () => {
          if (params.preparedRuntime) return params.preparedRuntime;
          const candidate = {
            mutationKind: params.mutationKind,
            runningSessionDisposition: params.runningSessionDisposition,
            ...(params.runningSessionRevocationScope
              ? {
                  runningSessionRevocationScope:
                    params.runningSessionRevocationScope,
                }
              : {}),
            changedPluginIds: params.changedPluginIds,
            runtimeCatalog: revision.runtimeCatalog ?? emptyState(),
            installationState: revision,
            pluginOccurrenceIds: params.pluginOccurrenceIds,
            ...(params.preparedActivationGraphsByPluginId
              ? { preparedActivationGraphsByPluginId: params.preparedActivationGraphsByPluginId }
              : {}),
          } satisfies PluginRegistryRuntimeCandidate;
          if (!params.retryRuntime) return await lifecycle.prepare(candidate);
          if (!params.retryRuntime.rebase) {
            await params.retryRuntime.abort();
            return await lifecycle.prepare(candidate);
          }
          try {
            return await params.retryRuntime.rebase(candidate);
          } catch (error) {
            await params.retryRuntime.abort().catch(() => undefined);
            throw error;
          }
        },
        persist: async () => PluginRegistryCommitRecordSchema.parse({
            ...params.current.commit,
            revision: params.current.commit.revision + 1,
            transactionId: params.transactionId,
            baseRevision: params.current.commit.revision,
            installationState,
            pluginOccurrenceIds: params.pluginOccurrenceIds,
            createdAtMs: params.createdAtMs,
            creator: owner,
          }),
        abortPrepared: async (_prepared, runtime) => await runtime?.abort(),
        adopt: async (record, runtime) => {
          runtime.notifyDurableRunningSessionDisposition?.(record);
          const appliedGenerationsByPluginId = await runtime.adopt(record);
          onApplied?.(record);
          params.onApplied?.();
          return appliedGenerationsByPluginId;
        },
        reconcile: reconcileRecord,
        retirePrevious: async () => undefined,
        cleanup: async () => undefined,
        retainActivatedOnConflict: params.retainRuntimeOnConflict === true,
      });
      if (result.status === 'conflict' && 'retryActivation' in result) {
        return Object.freeze({
          status: 'conflict',
          expectedRevision: result.expectedRevision,
          actualRevision: result.actualRevision,
          retryRuntime: result.retryActivation,
        });
      }
      return result;
    } finally {
      preparedStateRevision.release();
    }
  }

  async function hardRevokeRunningSessionsForGenerationIntegrityFailure(
    input: Readonly<{
      pluginId: string;
      immutableGenerationId: string;
    }>,
  ): Promise<void> {
    if (!runHardRevocationCurrentnessChange) {
      throw new Error(
        'Runner Agent generation integrity currentness requires the daemon plugin-change owner',
      );
    }
    await runHardRevocationCurrentnessChange(input.pluginId, async (control) => {
      while (true) {
        const current = await readCurrent();
        const installation = current.revision.plugins[input.pluginId];
        const catalogRecord = current.catalog.plugins[input.pluginId];
        if (Boolean(installation) !== Boolean(catalogRecord)) {
          throw new Error(
            'Runner Agent generation integrity currentness has mismatched installation and catalog authority',
          );
        }
        const currentReference =
          current.commit.pluginOccurrenceIds[input.pluginId];
        const isCurrentGeneration =
          currentReference?.immutableGenerationId
            === input.immutableGenerationId;
        if (isCurrentGeneration && (!installation || !catalogRecord)) {
          throw new Error(
            'Runner Agent generation integrity currentness has a current generation without installation authority',
          );
        }
        const createdAtMs = nowMs();
        const runtimeCatalog = isCurrentGeneration
          ? PluginStateFileV1Schema.parse({
              ...current.catalog,
              plugins: {
                ...current.catalog.plugins,
                [input.pluginId]: {
                  ...catalogRecord!,
                  state: {
                    ...catalogRecord.state,
                    enabled: false,
                  },
                },
              },
            })
          : current.catalog;
        const revision: PluginInstallationStateRevision = {
          ...current.revision,
          revisionId: `integrity-${randomUUID()}`,
          createdAtMs,
          plugins: isCurrentGeneration
            ? {
                ...current.revision.plugins,
                [input.pluginId]: {
                  ...installation!,
                  enabled: false,
                },
              }
            : current.revision.plugins,
          rollbackRetention: current.revision.rollbackRetention.map((entry) => (
            entry.pluginId === input.pluginId
              && entry.immutableGenerationId
                === input.immutableGenerationId
              ? {
                  ...entry,
                  byteAvailability: 'corrupt' as const,
                }
              : entry
          )),
          runtimeCatalog,
        };
        const committed = await commitRevision({
          current,
          revision,
          pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
          transactionId: `integrity-${randomUUID()}`,
          createdAtMs,
          mutationKind: 'state',
          runningSessionDisposition: 'revokeRunningSessions',
          runningSessionRevocationScope: Object.freeze({
            kind: 'immutableGeneration',
            pluginId: input.pluginId,
            immutableGenerationId: input.immutableGenerationId,
          }),
          changedPluginIds: Object.freeze([input.pluginId]),
          onApplied: control.onApplied,
        });
        if (committed.status === 'conflict') continue;
        if (
          committed.status === 'aborted'
          || committed.status === 'precommit_failed'
        ) {
          throwPrecommitFailure(committed);
        }
        if (committed.status === 'committed') {
          reportPendingReconciliation(
            'runner_generation_integrity_failure',
            committed.pendingSurfaces,
            committed.message,
          );
        }
        return;
      }
    });
  }

  async function readExactPreparedCandidate(
    input: CommitPluginRegistryInstallationInput,
  ): Promise<Awaited<ReturnType<typeof readPreparedImmutablePluginGeneration>>> {
    const preparedGeneration = input.preparedGeneration;
    const verifiedGeneration = await readPreparedImmutablePluginGeneration({
      paths,
      immutableGenerationId: preparedGeneration.reference.immutableGenerationId,
    });
    if (
      verifiedGeneration.rootPath !== preparedGeneration.rootPath
      || JSON.stringify(verifiedGeneration.record) !== JSON.stringify(preparedGeneration.record)
      || JSON.stringify(verifiedGeneration.reference) !== JSON.stringify(preparedGeneration.reference)
      || verifiedGeneration.record.pluginId !== input.pluginId
    ) {
      throw new PluginRegistryCandidateConflictError(
        `Plugin '${input.pluginId}' prepared immutable generation identity changed before installation`,
      );
    }
    return verifiedGeneration;
  }

  async function install(input: CommitPluginRegistryInstallationInput): Promise<PluginRegistryTransactionResult> {
    requireRuntimeLifecycle();
    const catalogRecordInput = PluginStateRecordSchema.parse(input.catalogRecord);
    const suppliedAvailability = input.availability === undefined
      ? undefined
      : PluginInstallationAvailabilityProjectionSchema.parse(input.availability);
    const expectedAvailabilitySourceClass = createDefaultPluginInstallationAvailabilityProjection(
      input.trust.distribution,
    ).sourceClass;
    if (
      suppliedAvailability
      && suppliedAvailability.sourceClass !== expectedAvailabilitySourceClass
    ) {
      throw new Error('Plugin installation availability source class differs from its reviewed distribution');
    }
    if (
      suppliedAvailability?.release
      && (
        suppliedAvailability.release.ref.pluginId !== input.pluginId
        || suppliedAvailability.release.ref.version !== catalogRecordInput.install.manifestVersion
      )
    ) {
      throw new Error('Plugin installation availability release differs from its canonical plugin or version');
    }
    const admittedIntegrity = input.admittedIntegrity === undefined
      ? undefined
      : AlgorithmQualifiedIntegritySchema.parse(input.admittedIntegrity);
    if (admittedIntegrity && input.trust.distribution.kind === 'localPath') {
      throw new Error('Local path plugin installations cannot declare acquisition integrity');
    }
    const reviewedPrincipal = input.installReviewPrincipalDigest === undefined
      ? undefined
      : PluginInstallReviewPrincipalDigestSchema.parse(input.installReviewPrincipalDigest);
    const reviewedPrincipalPresentation = input.installReviewPrincipalPresentation === undefined
      ? undefined
      : PluginInstallReviewPrincipalPresentationV1Schema.parse(
          input.installReviewPrincipalPresentation,
        );
    const approvedAuthorityManifest = PluginManifestV2Schema.parse(input.approvedAuthorityManifest);
    if (approvedAuthorityManifest.id !== input.pluginId) {
      throw new Error('Approved authority manifest identity differs from the installed plugin');
    }
    if (reviewedPrincipalPresentation && !reviewedPrincipal) {
      throw new Error('Plugin install-review principal presentation requires its digest');
    }
    if (
      reviewedPrincipalPresentation
      && reviewedPrincipal
      && !pluginInstallReviewPrincipalPresentationMatchesDigest(
        reviewedPrincipal,
        reviewedPrincipalPresentation,
      )
    ) {
      throw new Error('Plugin install-review principal presentation digest mismatch');
    }
    if (input.trust.pluginId !== input.pluginId) throw new Error('Plugin installation trust identity mismatch');
    if (catalogRecordInput.install.trust && JSON.stringify(catalogRecordInput.install.trust) !== JSON.stringify(input.trust)) {
      throw new Error('Plugin installation catalog trust differs from the reviewed trust identity');
    }
    await ensurePluginStoreDirectories({ happyHomeDir: paths.happyHomeDir });
    const preparedGeneration = input.preparedGeneration;
    const verifiedGeneration = await readExactPreparedCandidate(input);
    const generationRecord = verifiedGeneration.record;
    let retryRuntime: PreparedPluginRegistryRuntime | undefined;
    try {
      while (true) {
        const current = await readCurrent();
        const createdAtMs = nowMs();
        const priorInstallation = current.revision.plugins[input.pluginId];
        const availability = suppliedAvailability
          ?? createDefaultPluginInstallationAvailabilityProjection(input.trust.distribution);
        const installReviewPrincipalDigest = reviewedPrincipal;
        const installReviewPrincipalPresentation = reviewedPrincipalPresentation;
        const priorCatalogRecord = current.catalog.plugins[input.pluginId];
        const catalogRecord = PluginStateRecordSchema.parse({
        ...catalogRecordInput,
        source: {
          ...catalogRecordInput.source,
          resolvedPath: verifiedGeneration.rootPath,
          manifestPath: join(verifiedGeneration.rootPath, ...generationRecord.manifestRelativePath.split('/')),
        },
        install: {
          ...catalogRecordInput.install,
          mode: 'managed_install',
          installedPath: verifiedGeneration.rootPath,
          trust: input.trust,
          updatePolicy: input.updatePolicy,
          optionalAccess: input.optionalAccess,
        },
        state: {
          ...catalogRecordInput.state,
          enabled: priorInstallation && priorCatalogRecord?.install.trust
            ? priorInstallation.enabled
            : catalogRecordInput.state.enabled,
        },
        });
        const priorReference = current.commit.pluginOccurrenceIds[input.pluginId];
        const retainsPriorLineage = priorInstallation !== undefined
          && pluginDistributionRollbackLineagesEqual(priorInstallation.source.distribution, input.trust.distribution);
        const isIdenticalReinstall = retainsPriorLineage && admittedIntegrity !== undefined
          && admittedIntegrity === priorInstallation.source.admittedIntegrity;
        const priorGeneration = priorReference && retainsPriorLineage && !isIdenticalReinstall
          ? await readRetainableGeneration(priorReference.immutableGenerationId)
          : null;
        const keepsRetainedTarget = retainsPriorLineage && priorGeneration === null;
        const rollbackRetention = current.revision.rollbackRetention.filter(
          (entry) => keepsRetainedTarget || entry.pluginId !== input.pluginId,
        );
        const retainedRuntimeCatalog = { ...selectRetainedRuntimeCatalog(current.revision.retainedRuntimeCatalog, rollbackRetention) };
        if (priorGeneration && retainsPriorLineage) {
        const priorCatalog = priorCatalogRecord;
        if (!priorCatalog) throw new Error(`Current plugin '${input.pluginId}' has incomplete rollback state`);
        rollbackRetention.push({
          pluginId: input.pluginId,
          immutableGenerationId: priorGeneration.record.immutableGenerationId,
          retainedAtMs: createdAtMs,
          byteAvailability: 'available',
          pluginVersion: priorCatalog.install.manifestVersion,
          distribution: priorInstallation.source.distribution,
          ...(priorInstallation.availability
            ? { availability: priorInstallation.availability }
            : {}),
          ...(priorInstallation.source.admittedIntegrity
            ? { admittedIntegrity: priorInstallation.source.admittedIntegrity }
            : {}),
          ...(priorInstallation.installReviewPrincipalDigest
            ? { installReviewPrincipalDigest: priorInstallation.installReviewPrincipalDigest }
            : {}),
          ...(priorInstallation.installReviewPrincipalPresentation
            ? { installReviewPrincipalPresentation: priorInstallation.installReviewPrincipalPresentation }
            : {}),
          ...(priorInstallation.approvedAuthorityManifest
            ? { approvedAuthorityManifest: priorInstallation.approvedAuthorityManifest }
            : {}),
        });
        retainedRuntimeCatalog[priorGeneration.record.immutableGenerationId] = priorCatalog;
        }
        const runtimeCatalog = PluginStateFileV1Schema.parse({
        ...current.catalog,
        plugins: { ...current.catalog.plugins, [input.pluginId]: catalogRecord },
        });
        const revision: PluginInstallationStateRevision = {
        t: 'happier_plugin_installations_v1',
        schemaVersion: 1,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins: {
          ...current.revision.plugins,
          [input.pluginId]: {
            enabled: catalogRecord.state.enabled,
            materializationId: priorInstallation?.materializationId ?? createPluginMaterializationId(),
            trust: input.trust,
            source: {
              distribution: input.trust.distribution,
              ...(admittedIntegrity ? { admittedIntegrity } : {}),
            },
            updatePolicy: input.updatePolicy,
            optionalAccess: [...input.optionalAccess],
            availability,
            ...(installReviewPrincipalDigest
              ? { installReviewPrincipalDigest }
              : {}),
            ...(installReviewPrincipalPresentation
              ? { installReviewPrincipalPresentation }
              : {}),
            approvedAuthorityManifest,
          },
        },
        ...(current.revision.bundledPluginEnabledById
          ? { bundledPluginEnabledById: current.revision.bundledPluginEnabledById }
          : {}),
        rollbackRetention,
        runtimeCatalog,
        retainedRuntimeCatalog,
        };
        const pluginOccurrenceIds = {
        ...current.commit.pluginOccurrenceIds,
        [input.pluginId]: verifiedGeneration.reference,
        };
        await readExactPreparedCandidate(input);
        const committed = await commitRevision({
        current,
        revision,
        pluginOccurrenceIds,
        transactionId: `install-${randomUUID()}`,
        createdAtMs,
        mutationKind: 'install',
        runningSessionDisposition: 'retainRunningSessions',
        changedPluginIds: Object.freeze([input.pluginId]),
        ...(retryRuntime ? { retryRuntime } : {}),
        retainRuntimeOnConflict: true,
        });
        retryRuntime = undefined;
        if (committed.status === 'conflict') {
        retryRuntime = 'retryRuntime' in committed ? committed.retryRuntime : undefined;
          continue;
        }
        if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
        }
      // `outcomeUnknown` can mean the durable commit was written but its
      // acknowledgement failed. Preserve the candidate in either non-conflict
      // outcome because the committed record may already reference it.
        preparedGeneration.adopt();
        return committed;
      }
    } finally {
      await retryRuntime?.abort().catch(() => undefined);
    }
  }

  async function readRetainableGeneration(immutableGenerationId: string) {
    try {
      return await readPreparedImmutablePluginGeneration({ paths, immutableGenerationId });
    } catch (error) {
      if (!isPluginGenerationMissingOrDamaged(error)) throw error;
      return null;
    }
  }

  async function rollbackWithResult(pluginId: string): Promise<PluginRegistryStateMutationResult> {
    requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      const currentReference = current.commit.pluginOccurrenceIds[pluginId];
      const currentCatalog = current.catalog.plugins[pluginId];
      const installation = current.revision.plugins[pluginId];
      const targetRetention = current.revision.rollbackRetention.find((entry) => (
        entry.pluginId === pluginId && entry.byteAvailability === 'available'
      ));
      if (!currentReference || !currentCatalog || !installation || !targetRetention) {
        throw new Error(`Plugin '${pluginId}' has no available rollback generation`);
      }
      const retainedCatalog = current.revision.retainedRuntimeCatalog?.[targetRetention.immutableGenerationId];
      if (!retainedCatalog) throw new Error(`Plugin '${pluginId}' rollback catalog is unavailable`);
      const targetTrust = retainedCatalog.install.trust;
      if (
        !targetTrust
        || targetTrust.pluginId !== pluginId
        || !pluginDistributionIdentitiesEqual(targetTrust.distribution, targetRetention.distribution)
      ) {
        throw new Error(`Plugin '${pluginId}' rollback trust state is unavailable`);
      }
      const [targetGeneration, priorGeneration] = await Promise.all([
        readVerifiedRollbackGeneration(targetRetention),
        readRetainableGeneration(currentReference.immutableGenerationId),
      ]);
      const createdAtMs = nowMs();
      const retainedForOtherPlugins = current.revision.rollbackRetention.filter((entry) => entry.pluginId !== pluginId);
      const rollbackRetention = priorGeneration ? retainedForOtherPlugins.concat({
        pluginId,
        immutableGenerationId: priorGeneration.record.immutableGenerationId,
        retainedAtMs: createdAtMs,
        byteAvailability: 'available' as const,
        pluginVersion: currentCatalog.install.manifestVersion,
        distribution: installation.source.distribution,
        ...(installation.availability
          ? { availability: installation.availability }
          : {}),
        ...(installation.source.admittedIntegrity
          ? { admittedIntegrity: installation.source.admittedIntegrity }
          : {}),
        ...(installation.installReviewPrincipalDigest
          ? { installReviewPrincipalDigest: installation.installReviewPrincipalDigest }
          : {}),
        ...(installation.installReviewPrincipalPresentation
          ? { installReviewPrincipalPresentation: installation.installReviewPrincipalPresentation }
          : {}),
        ...(installation.approvedAuthorityManifest
          ? { approvedAuthorityManifest: installation.approvedAuthorityManifest }
          : {}),
      }) : retainedForOtherPlugins;
      const rolledBackCatalog = PluginStateRecordSchema.parse({
        ...retainedCatalog,
        state: { ...retainedCatalog.state, enabled: installation.enabled },
        install: {
          ...retainedCatalog.install,
          trust: targetTrust,
          updatePolicy: installation.updatePolicy,
          optionalAccess: installation.optionalAccess,
        },
      });
      const {
        installReviewPrincipalDigest: _currentInstallReviewPrincipalDigest,
        installReviewPrincipalPresentation: _currentInstallReviewPrincipalPresentation,
        approvedAuthorityManifest: _currentApprovedAuthorityManifest,
        ...installationWithoutInstallReviewPrincipalDigest
      } = installation;
      const runtimeCatalog = PluginStateFileV1Schema.parse({
        ...current.catalog,
        plugins: { ...current.catalog.plugins, [pluginId]: rolledBackCatalog },
      });
      const retainedRuntimeCatalog = Object.fromEntries(Object.entries(current.revision.retainedRuntimeCatalog ?? {})
        .filter(([generationId]) => generationId !== targetRetention.immutableGenerationId));
      if (priorGeneration) retainedRuntimeCatalog[priorGeneration.record.immutableGenerationId] = currentCatalog;
      const revision: PluginInstallationStateRevision = {
        ...current.revision,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins: {
          ...current.revision.plugins,
          [pluginId]: {
            ...installationWithoutInstallReviewPrincipalDigest,
            enabled: rolledBackCatalog.state.enabled,
            trust: targetTrust,
            source: {
              distribution: targetRetention.distribution,
              ...(targetRetention.admittedIntegrity
                ? { admittedIntegrity: targetRetention.admittedIntegrity }
                : {}),
            },
            availability: targetRetention.availability
              ?? createDefaultPluginInstallationAvailabilityProjection(targetRetention.distribution),
            ...(targetRetention.installReviewPrincipalDigest
              ? { installReviewPrincipalDigest: targetRetention.installReviewPrincipalDigest }
              : {}),
            ...(targetRetention.installReviewPrincipalPresentation
              ? { installReviewPrincipalPresentation: targetRetention.installReviewPrincipalPresentation }
              : {}),
            ...(targetRetention.approvedAuthorityManifest
              ? { approvedAuthorityManifest: targetRetention.approvedAuthorityManifest }
              : {}),
          },
        },
        rollbackRetention,
        runtimeCatalog,
        retainedRuntimeCatalog,
      };
      const pluginOccurrenceIds = { ...current.commit.pluginOccurrenceIds, [pluginId]: targetGeneration.reference };
      const committed = await commitRevision({
        current,
        revision,
        pluginOccurrenceIds,
        transactionId: `rollback-${randomUUID()}`,
        createdAtMs,
        mutationKind: 'rollback',
        runningSessionDisposition: 'retainRunningSessions',
        changedPluginIds: Object.freeze([pluginId]),
      });
      if (committed.status === 'conflict') continue;
      if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
      }
      return Object.freeze({ catalog: runtimeCatalog, transaction: committed });
    }
  }

  async function rollback(pluginId: string): Promise<PluginStateFileV1> {
    return (await rollbackWithResult(pluginId)).catalog;
  }

  async function approveDevelopmentAuthorityWithResult(input: Readonly<{
    pluginId: string;
    expectedRevision: number;
    approvedAuthorityManifest: CanonicalPluginManifest;
    catalogRecord: PluginStateRecord;
    trust: PluginTrustRecord;
    updatePolicy: PluginUpdatePolicyV1;
    optionalAccess: readonly PluginAccessSelection[];
    prepareRuntime?: (
      materializationId: string,
      installationState: PluginInstallationStateRevision,
    ) => Promise<PreparedPluginRegistryRuntime>;
    installReviewPrincipalDigest?: PluginInstallReviewPrincipalDigest;
    installReviewPrincipalPresentation?: PluginInstallReviewPrincipalPresentationV1;
  }>): Promise<PluginRegistryStateMutationResult | null> {
    requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      if (current.commit.revision !== input.expectedRevision) return null;
      const installation = current.revision.plugins[input.pluginId];
      const catalogRecord = current.catalog.plugins[input.pluginId];
      if (Boolean(installation) !== Boolean(catalogRecord)) {
        throw new Error(`Plugin '${input.pluginId}' has incomplete development installation state`);
      }
      const approvedAuthorityManifest = PluginManifestV2Schema.parse(input.approvedAuthorityManifest);
      if (approvedAuthorityManifest.id !== input.pluginId) {
        throw new Error('Approved development authority manifest identity mismatch');
      }
      const reviewedPrincipal = input.installReviewPrincipalDigest === undefined
        ? undefined
        : PluginInstallReviewPrincipalDigestSchema.parse(input.installReviewPrincipalDigest);
      const reviewedPresentation = input.installReviewPrincipalPresentation === undefined
        ? undefined
        : PluginInstallReviewPrincipalPresentationV1Schema.parse(input.installReviewPrincipalPresentation);
      if (reviewedPresentation && (!reviewedPrincipal || !pluginInstallReviewPrincipalPresentationMatchesDigest(
        reviewedPrincipal,
        reviewedPresentation,
      ))) {
        throw new Error('Plugin development install-review principal presentation mismatch');
      }
      if (!isPluginTrustRecordAuthorized(input.trust, {
        pluginId: input.pluginId,
        distribution: input.trust.distribution,
      })) {
        throw new Error('Plugin development trust identity mismatch');
      }
      const createdAtMs = nowMs();
      const nextCatalogRecord = PluginStateRecordSchema.parse({
        ...input.catalogRecord,
        install: {
          ...input.catalogRecord.install,
          trust: input.trust,
          updatePolicy: input.updatePolicy,
          optionalAccess: [...input.optionalAccess],
        },
        state: {
          ...input.catalogRecord.state,
          enabled: catalogRecord && readDevelopmentInstallationState(catalogRecord) !== 'reviewRequired'
            ? catalogRecord.state.enabled
            : input.catalogRecord.state.enabled,
        },
      });
      const runtimeCatalog = PluginStateFileV1Schema.parse({
        ...current.catalog,
        plugins: {
          ...current.catalog.plugins,
          [input.pluginId]: nextCatalogRecord,
        },
      });
      const rollbackRetention = current.revision.rollbackRetention.filter((entry) => (
        entry.pluginId !== input.pluginId
        || pluginDistributionRollbackLineagesEqual(entry.distribution, input.trust.distribution)
      ));
      const revision: PluginInstallationStateRevision = {
        ...current.revision,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins: {
          ...current.revision.plugins,
          [input.pluginId]: {
            ...(installation ?? {
              enabled: nextCatalogRecord.state.enabled,
              materializationId: createPluginMaterializationId(),
              source: { distribution: input.trust.distribution },
            }),
            enabled: nextCatalogRecord.state.enabled,
            trust: input.trust,
            source: { distribution: input.trust.distribution },
            availability: createDefaultPluginInstallationAvailabilityProjection(input.trust.distribution),
            updatePolicy: input.updatePolicy,
            optionalAccess: [...input.optionalAccess],
            approvedAuthorityManifest,
            ...(reviewedPrincipal ? { installReviewPrincipalDigest: reviewedPrincipal } : {}),
            ...(reviewedPresentation ? { installReviewPrincipalPresentation: reviewedPresentation } : {}),
          },
        },
        runtimeCatalog,
        rollbackRetention,
        retainedRuntimeCatalog: selectRetainedRuntimeCatalog(current.revision.retainedRuntimeCatalog, rollbackRetention),
      };
      // A source-in-place transition resolves the registered source on restart,
      // not the former managed package. Manifest-authority-only approvals keep
      // managed custody. The serving occurrence retains its own immutable
      // custody until the prepared development runtime is adopted.
      const pluginOccurrenceIds = { ...current.commit.pluginOccurrenceIds };
      if (nextCatalogRecord.source.kind === 'path' && nextCatalogRecord.source.devWatch === true) {
        delete pluginOccurrenceIds[input.pluginId];
      }
      // Prepare against the same installation epoch that this transaction will
      // persist. First development adoption has no incumbent runtime ID to inherit.
      const preparedRuntime = await input.prepareRuntime?.(
        revision.plugins[input.pluginId]!.materializationId!,
        revision,
      );
      let committed: PluginRegistryTransactionResult;
      try {
        committed = await commitRevision({
          current,
          revision,
          pluginOccurrenceIds,
          transactionId: `development-authority-${randomUUID()}`,
          createdAtMs,
          mutationKind: 'state',
          runningSessionDisposition: 'retainRunningSessions',
          changedPluginIds: Object.freeze([]),
          ...(preparedRuntime ? { preparedRuntime } : {}),
        });
      } catch (error) {
        await preparedRuntime?.abort().catch(() => undefined);
        throw error;
      }
      if (committed.status === 'conflict') continue;
      if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
      }
      return Object.freeze({ catalog: runtimeCatalog, transaction: committed });
    }
  }

  async function setEnabledWithResult(
    pluginId: string,
    enabled: boolean,
  ): Promise<PluginRegistryStateMutationResult | null> {
    requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      const catalogRecord = current.catalog.plugins[pluginId];
      const installation = current.revision.plugins[pluginId];
      const reference = current.commit.pluginOccurrenceIds[pluginId];
      if (!catalogRecord && !installation && BUNDLED_FIRST_PARTY_PLUGIN_METADATA.some(entry => entry.pluginId === pluginId)) {
        if ((current.revision.bundledPluginEnabledById?.[pluginId] ?? true) === enabled) return null;
        const bundledPluginEnabledById = { ...current.revision.bundledPluginEnabledById };
        if (enabled) delete bundledPluginEnabledById[pluginId];
        else bundledPluginEnabledById[pluginId] = false;
        const createdAtMs = nowMs();
        const committed = await commitRevision({
          current,
          revision: {
            ...current.revision,
            revisionId: `state-${randomUUID()}`,
            createdAtMs,
            bundledPluginEnabledById,
          },
          pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
          transactionId: `state-${randomUUID()}`,
          createdAtMs,
          mutationKind: 'state',
          runningSessionDisposition: 'retainRunningSessions',
          changedPluginIds: Object.freeze([pluginId]),
        });
        if (committed.status === 'conflict') continue;
        if (committed.status === 'aborted' || committed.status === 'precommit_failed') throwPrecommitFailure(committed);
        return Object.freeze({ catalog: current.catalog, transaction: committed });
      }
      const isSourceInPlaceDevelopment = catalogRecord?.source.kind === 'path'
        && catalogRecord.source.devWatch === true;
      if (!catalogRecord || !installation || (!reference && !isSourceInPlaceDevelopment)) {
        throw new Error(`Unknown plugin id: ${pluginId}`);
      }
      if (
        enabled
        && (
          readDevelopmentInstallationState(catalogRecord) === 'reviewRequired'
          || !isPluginTrustRecordAuthorized(installation.trust, {
            pluginId,
            distribution: installation.source.distribution,
          })
          || JSON.stringify(catalogRecord.install.trust) !== JSON.stringify(installation.trust)
        )
      ) {
        throw new Error(`Plugin '${pluginId}' requires installation review before it can be enabled`);
      }
      if (catalogRecord.state.enabled === enabled) return null;

      const runtimeCatalog = PluginStateFileV1Schema.parse({
        ...current.catalog,
        plugins: {
          ...current.catalog.plugins,
          [pluginId]: {
            ...catalogRecord,
            state: { ...catalogRecord.state, enabled },
          },
        },
      });
      const createdAtMs = nowMs();
      const revision: PluginInstallationStateRevision = {
        ...current.revision,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins: {
          ...current.revision.plugins,
          [pluginId]: { ...installation, enabled },
        },
        runtimeCatalog,
      };
      const committed = await commitRevision({
        current,
        revision,
        pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
        transactionId: `state-${randomUUID()}`,
        createdAtMs,
        mutationKind: 'state',
        // Owner ruling 2026-12-07: disabling your own plugin lets running
        // Sessions finish; new Sessions are admitted from the disabled catalog.
        runningSessionDisposition: 'retainRunningSessions',
        changedPluginIds: Object.freeze([pluginId]),
      });
      if (committed.status === 'conflict') continue;
      if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
      }
      return Object.freeze({ catalog: runtimeCatalog, transaction: committed });
    }
  }

  /**
   * Changes only which explicit update requests this installation admits.
   *
   * It is not a trust decision and never restages, reviews, revokes or replaces
   * anything: the served generation, trust record, distribution, materialization
   * epoch, enablement, optional access, availability and rollback lineage all
   * travel through untouched. Both representations of the same fact — the
   * runtime catalog the daemon serves and the durable installation revision —
   * move in one commit so a reader can never see them disagree.
   */
  async function setUpdatePolicyWithResult(
    pluginId: string,
    updatePolicy: PluginUpdatePolicyV1,
  ): Promise<PluginRegistryStateMutationResult | null> {
    requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      const catalogRecord = current.catalog.plugins[pluginId];
      const installation = current.revision.plugins[pluginId];
      const reference = current.commit.pluginOccurrenceIds[pluginId];
      const isSourceInPlaceDevelopment = catalogRecord?.source.kind === 'path'
        && catalogRecord.source.devWatch === true;
      if (!catalogRecord || !installation || (!reference && !isSourceInPlaceDevelopment)) {
        throw new Error(`Unknown plugin id: ${pluginId}`);
      }
      const rejection = resolvePluginUpdatePolicyChangeRejection(catalogRecord, updatePolicy);
      if (rejection) {
        throw new Error(`Plugin '${pluginId}' cannot use update policy '${updatePolicy}': ${rejection.message}`);
      }
      if (
        catalogRecord.install.updatePolicy === updatePolicy
        && installation.updatePolicy === updatePolicy
      ) {
        return null;
      }

      const runtimeCatalog = PluginStateFileV1Schema.parse({
        ...current.catalog,
        plugins: {
          ...current.catalog.plugins,
          [pluginId]: {
            ...catalogRecord,
            install: { ...catalogRecord.install, updatePolicy },
          },
        },
      });
      const createdAtMs = nowMs();
      const revision: PluginInstallationStateRevision = {
        ...current.revision,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins: {
          ...current.revision.plugins,
          [pluginId]: { ...installation, updatePolicy },
        },
        runtimeCatalog,
      };
      const committed = await commitRevision({
        current,
        revision,
        pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
        transactionId: `update-policy-${randomUUID()}`,
        createdAtMs,
        mutationKind: 'state',
        // Nothing about the running code changed; only which future explicit
        // update requests this record admits.
        runningSessionDisposition: 'retainRunningSessions',
        // Policy is registry metadata used by a future explicit update request.
        // The runtime adopts the new durable catalog without reactivating this
        // plugin or retiring any of its consumers.
        changedPluginIds: Object.freeze([]),
      });
      if (committed.status === 'conflict') continue;
      if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
      }
      return Object.freeze({ catalog: runtimeCatalog, transaction: committed });
    }
  }

  async function setEnabled(pluginId: string, enabled: boolean): Promise<PluginStateFileV1> {
    return (await setEnabledWithResult(pluginId, enabled))?.catalog ?? (await readCurrent()).catalog;
  }

  async function forgetTrustWithResult(
    pluginId: string,
    options?: Readonly<{ expectedDevelopmentRootId: string }>,
  ): Promise<PluginRegistryStateMutationResult | null> {
    requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      const catalogRecord = current.catalog.plugins[pluginId];
      const installation = current.revision.plugins[pluginId];
      const reference = current.commit.pluginOccurrenceIds[pluginId];
      const isSourceInPlaceDevelopment = catalogRecord?.source.kind === 'path'
        && catalogRecord.source.devWatch === true;
      // Source removal may precede installation or name another root with the same id.
      // Recheck its exact durable authority on every CAS retry; ordinary revocation stays strict.
      if (options && (
        !isSourceInPlaceDevelopment
        || !installation
        || !pluginDistributionIdentitiesEqual(installation.source.distribution, {
          kind: 'localPath',
          canonicalPath: options.expectedDevelopmentRootId,
        })
      )) return null;
      if (!catalogRecord || !installation || (!reference && !isSourceInPlaceDevelopment)) {
        throw new Error(`Unknown plugin id: ${pluginId}`);
      }
      if (
        !installation.trust
        && !catalogRecord.install.trust
        && !catalogRecord.state.enabled
        && catalogRecord.source.trustPolicy === 'untrusted'
      ) {
        return null;
      }

      const { trust: _catalogTrust, ...catalogInstall } = catalogRecord.install;
      const runtimeCatalog = PluginStateFileV1Schema.parse({
        ...current.catalog,
        plugins: {
          ...current.catalog.plugins,
          [pluginId]: {
            ...catalogRecord,
            source: { ...catalogRecord.source, trustPolicy: 'untrusted' as const },
            install: catalogInstall,
            state: { ...catalogRecord.state, enabled: false },
          },
        },
      });
      const { trust: _installationTrust, ...installationWithoutTrust } = installation;
      const revokedRollbackGenerationIds = new Set(current.revision.rollbackRetention
        .filter((entry) => entry.pluginId === pluginId)
        .map((entry) => entry.immutableGenerationId));
      const rollbackRetention = current.revision.rollbackRetention
        .filter((entry) => entry.pluginId !== pluginId);
      const retainedRuntimeCatalog = Object.fromEntries(
        Object.entries(current.revision.retainedRuntimeCatalog ?? {})
          .filter(([generationId]) => !revokedRollbackGenerationIds.has(generationId)),
      );
      const createdAtMs = nowMs();
      const revision: PluginInstallationStateRevision = {
        ...current.revision,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins: {
          ...current.revision.plugins,
          [pluginId]: {
            ...installationWithoutTrust,
            enabled: false,
          },
        },
        rollbackRetention,
        runtimeCatalog,
        retainedRuntimeCatalog,
      };
      const committed = await commitRevision({
        current,
        revision,
        pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
        transactionId: `forget-trust-${randomUUID()}`,
        createdAtMs,
        mutationKind: 'state',
        runningSessionDisposition: 'revokeRunningSessions',
        changedPluginIds: Object.freeze([pluginId]),
      });
      if (committed.status === 'conflict') continue;
      if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
      }
      return Object.freeze({ catalog: runtimeCatalog, transaction: committed });
    }
  }

  async function uninstallWithResult(
    pluginId: string,
  ): Promise<PluginRegistryStateMutationResult | null> {
    requireRuntimeLifecycle();
    while (true) {
      const current = await readCurrent();
      if (!current.revision.plugins[pluginId]) {
        throw new Error(`Unknown plugin id: ${pluginId}`);
      }
      const { [pluginId]: _catalog, ...catalogPlugins } = current.catalog.plugins;
      const { [pluginId]: _installation, ...plugins } = current.revision.plugins;
      const { [pluginId]: _generation, ...pluginOccurrenceIds } = current.commit.pluginOccurrenceIds;
      const rollbackRetention = current.revision.rollbackRetention.filter((entry) => entry.pluginId !== pluginId);
      const retainedRuntimeCatalog = selectRetainedRuntimeCatalog(current.revision.retainedRuntimeCatalog, rollbackRetention);
      const runtimeCatalog = PluginStateFileV1Schema.parse({ ...current.catalog, plugins: catalogPlugins });
      const createdAtMs = nowMs();
      const revision: PluginInstallationStateRevision = {
        ...current.revision,
        revisionId: `state-${randomUUID()}`,
        createdAtMs,
        plugins,
        rollbackRetention,
        runtimeCatalog,
        retainedRuntimeCatalog,
      };
      const committed = await commitRevision({
        current,
        revision,
        pluginOccurrenceIds,
        transactionId: `uninstall-${randomUUID()}`,
        createdAtMs,
        mutationKind: 'uninstall',
        runningSessionDisposition: 'revokeRunningSessions',
        changedPluginIds: Object.freeze([pluginId]),
      });
      if (committed.status === 'conflict') continue;
      if (committed.status === 'aborted' || committed.status === 'precommit_failed') {
        throwPrecommitFailure(committed);
      }
      return Object.freeze({ catalog: runtimeCatalog, transaction: committed });
    }
  }

  async function uninstall(pluginId: string): Promise<PluginStateFileV1> {
    const result = await uninstallWithResult(pluginId);
    if (!result) throw new Error(`Unknown plugin id: ${pluginId}`);
    return result.catalog;
  }

  async function inspectRollbackAvailability(
    current: Awaited<ReturnType<typeof readCommittedState>>,
    pluginIds?: readonly string[],
  ): Promise<Readonly<Record<string, 'available' | 'unavailable'>>> {
    if (pluginIds?.length === 0) return Object.freeze({});
    const selected = pluginIds && new Set(pluginIds);
    const availability: Record<string, 'available' | 'unavailable'> = Object.fromEntries(
      Object.keys(current.catalog.plugins).filter(pluginId => !selected || selected.has(pluginId))
        .map(pluginId => [pluginId, 'unavailable' as const]),
    );
    await Promise.all(current.revision.rollbackRetention.map(async (retention) => {
      if (!Object.hasOwn(availability, retention.pluginId) || retention.byteAvailability !== 'available') return;
      const installation = current.revision.plugins[retention.pluginId];
      const retainedCatalog = current.revision.retainedRuntimeCatalog?.[retention.immutableGenerationId];
      const retainedTrust = retainedCatalog?.install.trust;
      if (
        !installation
        || !retainedCatalog
        || !retainedTrust
        || retainedTrust.pluginId !== retention.pluginId
        || !pluginDistributionIdentitiesEqual(retainedTrust.distribution, retention.distribution)
      ) {
        return;
      }
      try {
        await readVerifiedRollbackGeneration(retention);
        availability[retention.pluginId] = 'available';
      } catch {
        // Catalog discovery is read-only and fails closed. The action path
        // repeats verification before executing retained bytes.
      }
    }));
    return Object.freeze(availability);
  }

  return Object.freeze({
    paths,
    initialize,
    read: async () => (await readPersistedCurrent())?.catalog ?? emptyState(),
    readUpdateSources: async () => {
      const current = await readPersistedCurrent();
      return current
        ? { state: current.catalog, admittedIntegrityByPluginId: projectAdmittedIntegrities(current.revision) }
        : { state: emptyState(), admittedIntegrityByPluginId: Object.freeze({}) };
    },
    readAvailabilityInventory: async () => {
      const current = await readPersistedCurrent();
      return current
        ? await projectAvailabilityInventory(current)
        : Object.freeze({
            revision: 0,
            releasePublications: Object.freeze([]),
            materializations: Object.freeze([]),
          });
    },
    readAvailabilityInventoryForCommit: async (record) => (
      await projectAvailabilityInventory(await readCommittedState(paths, record))
    ),
    readAccountExecutableSources: async (pluginIds) => {
      if (pluginIds?.length === 0) return [];
      const current = await readPersistedCurrent();
      if (!current) return [];
      return (pluginIds ?? Object.keys(current.revision.plugins)).flatMap(pluginId => {
        const installation = current.revision.plugins[pluginId];
        const catalogRecord = current.catalog.plugins[pluginId];
        if (!installation?.availability?.portableRelease || !catalogRecord) return [];
        const source = projectAccountExecutableSource({ release: installation.availability.release,
          generation: current.commit.pluginOccurrenceIds[pluginId],
          enabled: installation.enabled, trustState: installationTrustState(pluginId, installation, catalogRecord) });
        return source ? [source] : [];
      });
    },
    readSnapshot: async (options) => {
      const current = await readPersistedCurrent();
      if (!current) {
        return Object.freeze({
          revision: -1,
          state: emptyState(),
          bundledPluginEnabledById: Object.freeze({}),
          pluginOccurrenceIds: Object.freeze({}),
          materializationIdsByPluginId: Object.freeze({}),
          rollbackAvailabilityByPluginId: Object.freeze({}),
          admittedIntegrityByPluginId: Object.freeze({}),
          installReviewPrincipalDigestsByPluginId: Object.freeze({}),
          installReviewPrincipalPresentationsByPluginId: Object.freeze({}),
          approvedAuthorityManifestsByPluginId: Object.freeze({}),
        });
      }
      return Object.freeze({
        revision: current.commit.revision,
        state: current.catalog,
        bundledPluginEnabledById: resolveBundledPluginMachineEnablement({
          state: current.catalog, bundledPluginEnabledById: current.revision.bundledPluginEnabledById,
        }),
        pluginOccurrenceIds: current.commit.pluginOccurrenceIds,
        materializationIdsByPluginId: Object.freeze(Object.fromEntries(
          Object.entries(current.revision.plugins).flatMap(([pluginId, installation]) => (
            installation.materializationId
              ? [[pluginId, installation.materializationId] as const]
              : []
          )),
        )),
        rollbackAvailabilityByPluginId: await inspectRollbackAvailability(current, options?.rollbackPluginIds),
        admittedIntegrityByPluginId: projectAdmittedIntegrities(current.revision),
        installReviewPrincipalDigestsByPluginId: Object.freeze(Object.fromEntries(
          Object.entries(current.revision.plugins).flatMap(([pluginId, installation]) => (
            installation.installReviewPrincipalDigest
              ? [[pluginId, installation.installReviewPrincipalDigest] as const]
              : []
          )),
        )),
        installReviewPrincipalPresentationsByPluginId: Object.freeze(Object.fromEntries(
          Object.entries(current.revision.plugins).flatMap(([pluginId, installation]) => (
            installation.installReviewPrincipalPresentation
              ? [[pluginId, installation.installReviewPrincipalPresentation] as const]
              : []
          )),
        )),
        approvedAuthorityManifestsByPluginId: Object.freeze(Object.fromEntries(
          Object.entries(current.revision.plugins).flatMap(([pluginId, installation]) => {
            if (!installation.approvedAuthorityManifest) return [];
            const admitted = admitDecodedPluginManifestV2(installation.approvedAuthorityManifest, { mode: 'load' });
            return admitted.ok ? [[pluginId, admitted.manifest] as const] : [];
          }),
        )),
      });
    },
    write: async (next) => { await update(() => next); },
    update,
    updateWithResult,
    refreshRuntime,
    install,
    rollback,
    rollbackWithResult,
    setEnabled,
    setEnabledWithResult,
    setUpdatePolicyWithResult,
    forgetTrustWithResult,
    uninstall,
    uninstallWithResult,
    approveDevelopmentAuthorityWithResult,
    hardRevokeRunningSessionsForGenerationIntegrityFailure,
  });
}
