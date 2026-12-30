import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod/mini';

import { PluginAvailabilityPortableReleaseSourceClassV1Schema, PluginReleaseFactsV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PluginInstallReviewPrincipalDigestSchema, PluginInstallReviewPrincipalPresentationV1Schema } from '@happier-dev/protocol/plugins/permissions/grants';
import { ManagedPluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { PluginId, PluginUpdatePolicyV1 } from '@happier-dev/protocol';
import { PluginUpdatePolicyV1Schema } from '@happier-dev/protocol/marketplace/pluginUpdatePolicyV1';

import { writeFileAtomically, writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { pluginInstallReviewPrincipalPresentationMatchesDigest } from '@/plugins/daemon/installReviewPrincipal';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { classifyPluginModuleFailure, type PluginModuleFailureCause } from '@/plugins/runtime/moduleFailure';
import {
  PluginStateFileV1Schema,
  PluginStateRecordSchema,
} from '../state';
import {
  flushDirectoryDurably as flushDirectoryDurablyDefault,
  flushFileDurably,
} from './durability';

import {
  pluginSourceProvenanceForDistribution,
  PluginSourceProvenanceSchema,
} from '@/plugins/manifest/sourceProvenance';
import { PluginAccessSelectionSchema, type PluginAccessSelection } from '../install/accessScopeRegistry';
import {
  AlgorithmQualifiedIntegritySchema,
  PluginDistributionIdentitySchema,
  PluginTrustRecordSchema,
  pluginDistributionRollbackLineagesEqual,
  type PluginDistributionIdentity,
} from '../install/trustIdentity';
import type { PluginStorePaths } from '../paths';
import { ensurePluginGenerationDirectories } from '../generationDirectories';
import { parseInstallationStateRevisionJson, readInstallationStateRevisionText, stateRevisionPath } from './installationStateRevisionFile';
import { installationStateRevisionEnvelopeShape } from './installationStateRevisionSchema';
import { isRegistryObject } from './commitRecordSchema';
export { readAdmittedPluginRegistryState } from './admittedState';
import {
  pluginRegistryCommitRecordsEqual,
  PortableRelativePathSchema,
  PortableStorageIdSchema,
  PluginRegistryCommitRecordSchema,
  PluginRegistryGenerationReferenceSchema,
  readPluginRegistryCommitRecord,
  type PluginRegistryCommitRecord,
  type PluginRegistryGenerationReference,
} from './commitRecord';

type InstallReviewPrincipalPair = Readonly<{
  installReviewPrincipalDigest?: z.infer<typeof PluginInstallReviewPrincipalDigestSchema>;
  installReviewPrincipalPresentation?: z.infer<typeof PluginInstallReviewPrincipalPresentationV1Schema>;
}>;

function installReviewPrincipalPairMatches(record: InstallReviewPrincipalPair): boolean {
  return !record.installReviewPrincipalPresentation
    || Boolean(
      record.installReviewPrincipalDigest
      && pluginInstallReviewPrincipalPresentationMatchesDigest(
        record.installReviewPrincipalDigest,
        record.installReviewPrincipalPresentation,
      )
    );
}

function validateInstallReviewPrincipalPair(
  record: InstallReviewPrincipalPair,
  context: z.core.$RefinementCtx,
): void {
  if (record.installReviewPrincipalPresentation && !record.installReviewPrincipalDigest) {
    context.addIssue({
      code: 'custom',
      path: ['installReviewPrincipalPresentation'],
      message: 'Install-review principal presentation requires its digest',
    });
    return;
  }
  if (!installReviewPrincipalPairMatches(record)) {
    context.addIssue({
      code: 'custom',
      path: ['installReviewPrincipalPresentation'],
      message: 'Install-review principal presentation digest mismatch',
    });
  }
}

const GenerationFileSchema = z.strictObject({
  relativePath: PortableRelativePathSchema,
  byteLength: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
});

const ValidatedAgentSessionRunnerFactoryFactV1Schema = z.strictObject({
  localAgentId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  locator: z.strictObject({
    module: z.string().check(z.regex(/^\.[/][A-Za-z0-9._/-]+$/u)),
    export: z.string().check(z.regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/u)),
    runtimeApiVersion: z.literal(1),
    externalSessionsExport:
      z.optional(z.string().check(z.regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/u))),
  }),
  normalizedModulePath: PortableRelativePathSchema,
  loadMode: z.enum(['immutable-js', 'source-ts']),
});

function compareRunnerFactoryIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export const ValidatedAgentSessionRunnerFactoriesRecordV1Schema = z.strictObject({
  t: z.literal('happier_agent_session_runner_factories_v1'),
  schemaVersion: z.literal(1),
  pluginId: asHostProtocolZod(PluginIdSchema),
  immutableGenerationId: PortableStorageIdSchema,
  manifestAuthority: z.literal('external'),
  factories: z.array(ValidatedAgentSessionRunnerFactoryFactV1Schema).check(z.maxLength(256)),
}).check(z.superRefine((record, context) => {
  const ids = record.factories.map((factory) => factory.localAgentId);
  if (ids.some((id, index) => index > 0 && compareRunnerFactoryIds(ids[index - 1]!, id) >= 0)) {
    context.addIssue({
      code: 'custom',
      path: ['factories'],
      message: 'Validated Agent runner factory facts must be unique and sorted by Agent id',
    });
  }
}));
export type ValidatedAgentSessionRunnerFactoriesRecordV1 = z.infer<
  typeof ValidatedAgentSessionRunnerFactoriesRecordV1Schema
>;

function validatedAgentSessionRunnerFactoriesRecordPath(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): string {
  return join(
    paths.stateDir,
    'validated-agent-session-runner-factories',
    `${immutableGenerationId}.v1.json`,
  );
}

// This is an exact storage-identity fact, not a health, revocation, or
// currentness registry. Its only purpose is to prevent a completed retirement
// from being undone by the old directory reappearing after cleanup/restart.
const StoredValidatedAgentSessionRunnerFactoriesRecordV1Schema = createStoredReadSchema(
  ValidatedAgentSessionRunnerFactoriesRecordV1Schema,
);

const RetiredPluginGenerationMarkerV1Schema = z.strictObject({
  t: z.literal('happier_retired_plugin_generation_v1'),
  schemaVersion: z.literal(1),
  pluginId: asHostProtocolZod(PluginIdSchema),
  immutableGenerationId: PortableStorageIdSchema,
});
const StoredRetiredPluginGenerationMarkerV1Schema = createStoredReadSchema(
  RetiredPluginGenerationMarkerV1Schema,
);

// Bounded per-operation filesystem concurrency stays well below POSIX NOFILE
// soft limits (1024) while overlapping file copy/stat/chmod/fsync syscalls.
const GENERATION_FILE_IO_CONCURRENCY = 32;

async function runWithBoundedConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;
  let failure: unknown;
  let failed = false;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (!failed) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        await worker(items[index]!, index);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
        return;
      }
    }
  }));
  if (failed) throw failure;
}

export const ImmutablePluginGenerationRecordSchema = z.strictObject({
  t: z.literal('happier_plugin_generation_v1'),
  schemaVersion: z.literal(1),
  pluginId: asHostProtocolZod(PluginIdSchema),
  immutableGenerationId: PortableStorageIdSchema,
  createdAtMs: z.number().check(z.int(), z.nonnegative()),
  files: z.array(GenerationFileSchema),
  manifestRelativePath: PortableRelativePathSchema,
  /**
   * Derived once, at mint time, from the distribution identity the generation
   * was admitted under. A generation is a daemon-owned, symlink-free copy, so
   * no reader can re-derive this from the materialized bytes.
   */
  sourceProvenance: PluginSourceProvenanceSchema,
  sourceCustody: z.optional(asHostProtocolZod(
    ManagedPluginSourceCustodyV1Schema,
  )),
}).check(z.superRefine((record, context) => {
  const paths = record.files.map((file) => file.relativePath);
  if (new Set(paths).size !== paths.length || paths.some((path, index) => index > 0 && paths[index - 1]! >= path)) {
    context.addIssue({ code: 'custom', path: ['files'], message: 'Generation file inventory must be unique and sorted' });
  }
  if (!record.files.some((file) => file.relativePath === record.manifestRelativePath)) {
    context.addIssue({ code: 'custom', path: ['manifestRelativePath'], message: 'Generation manifest must be present in the structural inventory' });
  }
  if (
    record.sourceCustody
    && record.sourceCustody.immutableGenerationId
      !== record.immutableGenerationId
  ) {
    context.addIssue({
      code: 'custom',
      path: ['sourceCustody', 'immutableGenerationId'],
      message: 'Generation source custody must name the generation record identity',
    });
  }
}));
export type ImmutablePluginGenerationRecord = z.infer<typeof ImmutablePluginGenerationRecordSchema>;
const StoredImmutablePluginGenerationRecordSchema = createStoredReadSchema(
  ImmutablePluginGenerationRecordSchema,
);

export type ImmutablePluginGenerationMaterialization = Readonly<{
  copiedFileCount: number;
  copiedByteCount: number;
  reusedFileCount: number;
}>;

export type PreparedImmutablePluginGeneration = Readonly<{
  reference: PluginRegistryGenerationReference;
  rootPath: string;
  materialization?: ImmutablePluginGenerationMaterialization;
}>;

export type OwnedPreparedImmutablePluginGeneration = Readonly<{
  rootPath: string;
  record: ImmutablePluginGenerationRecord;
  reference: PluginRegistryGenerationReference;
  adopt: () => void;
  cleanup: () => Promise<void>;
}>;

// Development drafts produce the same daemon-owned immutable candidate that
// archive, npm, and path review use. Keep this alias while callers migrate to
// the neutral ownership seam.
function createOwnedPreparedImmutablePluginGenerationHandle(input: Readonly<{
  rootPath: string;
  record: ImmutablePluginGenerationRecord;
  adopt: () => void;
  cleanup: () => Promise<void>;
}>): OwnedPreparedImmutablePluginGeneration {
  const record = ImmutablePluginGenerationRecordSchema.parse(input.record);
  return Object.freeze({
    rootPath: input.rootPath,
    record,
    reference: PluginRegistryGenerationReferenceSchema.parse({
      immutableGenerationId: record.immutableGenerationId,
    }),
    adopt: input.adopt,
    cleanup: input.cleanup,
  });
}

const PluginInstallationAvailabilitySourceClassSchema = z.union([
  z.literal('gitRepository'),
  asHostProtocolZod(PluginAvailabilityPortableReleaseSourceClassV1Schema),
  z.literal('localPath'),
]);

/**
 * Local installation facts only. This is part of the canonical install
 * revision so a full inventory can be reconstructed after restart; it is not
 * an Availability snapshot, authority, or currentness decision.
 */
export const PluginInstallationAvailabilityProjectionSchema = z.discriminatedUnion('portableRelease', [
  z.strictObject({
    sourceClass: PluginInstallationAvailabilitySourceClassSchema,
    portableRelease: z.literal(false),
    release: z.optional(z.never()),
  }),
  z.strictObject({
    sourceClass: asHostProtocolZod(PluginAvailabilityPortableReleaseSourceClassV1Schema),
    portableRelease: z.literal(true),
    release: asHostProtocolZod(PluginReleaseFactsV1Schema),
  }),
]);
export type PluginInstallationAvailabilityProjection = z.infer<typeof PluginInstallationAvailabilityProjectionSchema>;

export function createDefaultPluginInstallationAvailabilityProjection(
  distribution: PluginDistributionIdentity,
): PluginInstallationAvailabilityProjection {
  return Object.freeze({
    sourceClass: distribution.kind === 'npm'
      ? 'registryPackage'
      : distribution.kind === 'archive'
        ? 'versionedArchive'
        : distribution.kind === 'git' ? 'gitRepository' : 'localPath',
    portableRelease: false,
  });
}

// Strict candidate admission owns these bytes. Historical consent is preserved
// losslessly; the Protocol load ingester owns its current usable projection.
export type StoredApprovedPluginManifest = Readonly<{ id: PluginId; [key: string]: unknown }>;
const StoredApprovedPluginManifestSchema = z.custom<StoredApprovedPluginManifest>(value => (
  isRegistryObject(value) && PluginIdSchema.safeParse(value.id).success
));

export type PluginRollbackRetentionRecord = {
  pluginId: PluginId;
  immutableGenerationId: z.infer<typeof PortableStorageIdSchema>;
  retainedAtMs: number;
  byteAvailability: 'available' | 'missing' | 'corrupt' | 'evicted';
  pluginVersion: string;
  distribution: PluginDistributionIdentity;
  admittedIntegrity?: z.infer<typeof AlgorithmQualifiedIntegritySchema>;
  availability?: PluginInstallationAvailabilityProjection;
  installReviewPrincipalDigest?: z.infer<typeof PluginInstallReviewPrincipalDigestSchema>;
  installReviewPrincipalPresentation?: z.infer<typeof PluginInstallReviewPrincipalPresentationV1Schema>;
  approvedAuthorityManifest?: StoredApprovedPluginManifest;
};

export const PluginRollbackRetentionRecordSchema: z.ZodMiniType<PluginRollbackRetentionRecord> = z.strictObject({
  pluginId: asHostProtocolZod(PluginIdSchema),
  immutableGenerationId: PortableStorageIdSchema,
  retainedAtMs: z.number().check(z.int(), z.nonnegative()),
  byteAvailability: z.enum(['available', 'missing', 'corrupt', 'evicted']),
  pluginVersion: z.string().check(z.minLength(1), z.maxLength(256)),
  distribution: PluginDistributionIdentitySchema,
  admittedIntegrity: z.optional(AlgorithmQualifiedIntegritySchema),
  availability: z.optional(PluginInstallationAvailabilityProjectionSchema),
  installReviewPrincipalDigest: z.optional(asHostProtocolZod(PluginInstallReviewPrincipalDigestSchema)),
  installReviewPrincipalPresentation: z.optional(asHostProtocolZod(PluginInstallReviewPrincipalPresentationV1Schema)),
  approvedAuthorityManifest: z.optional(StoredApprovedPluginManifestSchema),
}).check(z.superRefine((record, context) => {
  if (record.approvedAuthorityManifest && record.approvedAuthorityManifest.id !== record.pluginId) {
    context.addIssue({ code: 'custom', path: ['approvedAuthorityManifest', 'id'], message: 'Approved manifest identity must match its installation' });
  }
  if (record.distribution.kind === 'localPath' && record.admittedIntegrity) {
    context.addIssue({ code: 'custom', path: ['admittedIntegrity'], message: 'Local path rollback retention cannot declare acquisition integrity' });
  }
  if (
    record.availability
    && record.availability.sourceClass
      !== createDefaultPluginInstallationAvailabilityProjection(record.distribution).sourceClass
  ) {
    context.addIssue({ code: 'custom', path: ['availability', 'sourceClass'], message: 'Rollback availability source class must match its installation distribution' });
  }
  validateInstallReviewPrincipalPair(record, context);
}));

export type PluginInstallationStateRecord = {
  enabled: boolean;
  materializationId?: z.infer<typeof PortableStorageIdSchema>;
  trust?: z.infer<typeof PluginTrustRecordSchema>;
  source: {
    distribution: PluginDistributionIdentity;
    admittedIntegrity?: z.infer<typeof AlgorithmQualifiedIntegritySchema>;
  };
  updatePolicy: PluginUpdatePolicyV1;
  optionalAccess: Array<z.infer<typeof PluginAccessSelectionSchema>>;
  availability?: PluginInstallationAvailabilityProjection;
  installReviewPrincipalDigest?: z.infer<typeof PluginInstallReviewPrincipalDigestSchema>;
  installReviewPrincipalPresentation?: z.infer<typeof PluginInstallReviewPrincipalPresentationV1Schema>;
  approvedAuthorityManifest?: StoredApprovedPluginManifest;
};

const PluginInstallationStateRecordSchema: z.ZodMiniType<PluginInstallationStateRecord> = z.strictObject({
  enabled: z.boolean(),
  /** Stable across updates/rollbacks; replaced only when the installation is removed. */
  materializationId: z.optional(PortableStorageIdSchema),
  trust: z.optional(PluginTrustRecordSchema),
  source: z.strictObject({
    distribution: PluginDistributionIdentitySchema,
    admittedIntegrity: z.optional(AlgorithmQualifiedIntegritySchema),
  }),
  updatePolicy: PluginUpdatePolicyV1Schema,
  optionalAccess: z.array(PluginAccessSelectionSchema).check(z.maxLength(512)),
  availability: z.optional(PluginInstallationAvailabilityProjectionSchema),
  installReviewPrincipalDigest: z.optional(asHostProtocolZod(PluginInstallReviewPrincipalDigestSchema)),
  installReviewPrincipalPresentation: z.optional(asHostProtocolZod(PluginInstallReviewPrincipalPresentationV1Schema)),
  approvedAuthorityManifest: z.optional(StoredApprovedPluginManifestSchema),
}).check(z.superRefine((record, context) => {
  if (record.source.distribution.kind === 'localPath' && record.source.admittedIntegrity) {
    context.addIssue({ code: 'custom', path: ['source', 'admittedIntegrity'], message: 'Local path installation cannot declare acquisition integrity' });
  }
  if (
    record.availability
    && record.availability.sourceClass
      !== createDefaultPluginInstallationAvailabilityProjection(record.source.distribution).sourceClass
  ) {
    context.addIssue({ code: 'custom', path: ['availability', 'sourceClass'], message: 'Installation availability source class must match its installation distribution' });
  }
  validateInstallReviewPrincipalPair(record, context);
}));

export type PluginInstallationStateRevision = {
  t: 'happier_plugin_installations_v1';
  schemaVersion: 1;
  revisionId: z.infer<typeof PortableStorageIdSchema>;
  createdAtMs: number;
  plugins: Record<PluginId, PluginInstallationStateRecord>;
  /** Machine desired enablement for host-bundled declarations; absent means enabled. */
  bundledPluginEnabledById?: Record<PluginId, boolean>;
  rollbackRetention: PluginRollbackRetentionRecord[];
  hardRevocationRevisions?: Record<PluginId, number>;
  runtimeCatalog?: z.infer<typeof PluginStateFileV1Schema>;
  retainedRuntimeCatalog?: Record<
    z.infer<typeof PortableStorageIdSchema>,
    z.infer<typeof PluginStateRecordSchema>
  >;
};

const CanonicalPluginInstallationStateRevisionSchema: z.ZodMiniType<PluginInstallationStateRevision> = z.strictObject({
  ...installationStateRevisionEnvelopeShape,
  plugins: z.record(asHostProtocolZod(PluginIdSchema), PluginInstallationStateRecordSchema),
  rollbackRetention: z.array(PluginRollbackRetentionRecordSchema),
  hardRevocationRevisions: z.optional(z.record(
    asHostProtocolZod(PluginIdSchema),
    z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  )),
  runtimeCatalog: z.optional(PluginStateFileV1Schema),
  retainedRuntimeCatalog: z.optional(z.record(PortableStorageIdSchema, PluginStateRecordSchema)),
}).check(z.superRefine((state, context) => {
  const priorRetentionCount = new Map<string, number>();
  const retainedGenerationIds = new Set<string>();
  const materializationIds = new Set<string>();
  for (const [pluginId, plugin] of Object.entries(state.plugins)) {
    if (plugin.approvedAuthorityManifest && plugin.approvedAuthorityManifest.id !== pluginId) {
      context.addIssue({ code: 'custom', path: ['plugins', pluginId, 'approvedAuthorityManifest', 'id'], message: 'Approved manifest identity must match its installation' });
    }
    if (
      plugin.trust
      && (
        plugin.trust.pluginId !== pluginId
        || JSON.stringify(plugin.trust.distribution) !== JSON.stringify(plugin.source.distribution)
      )
    ) {
      context.addIssue({ code: 'custom', path: ['plugins', pluginId], message: 'Installation trust/source identity mismatch' });
    }
    for (const [index, selection] of plugin.optionalAccess.entries()) {
      if (selection.pluginId !== pluginId) context.addIssue({ code: 'custom', path: ['plugins', pluginId, 'optionalAccess', index], message: 'Optional selection plugin mismatch' });
    }
    if (plugin.materializationId) {
      if (materializationIds.has(plugin.materializationId)) {
        context.addIssue({ code: 'custom', path: ['plugins', pluginId, 'materializationId'], message: 'Installation materialization ids must be unique' });
      }
      materializationIds.add(plugin.materializationId);
    }
  }
  if (state.runtimeCatalog) {
    const installationIds = Object.keys(state.plugins).sort();
    const catalogIds = Object.keys(state.runtimeCatalog.plugins).sort();
    if (
      installationIds.length !== catalogIds.length
      || installationIds.some((pluginId, index) => pluginId !== catalogIds[index])
    ) {
      context.addIssue({
        code: 'custom',
        path: ['runtimeCatalog', 'plugins'],
        message: 'Runtime catalog identities must exactly match canonical installation identities',
      });
    }
    for (const pluginId of installationIds) {
      const installation = state.plugins[pluginId];
      const catalog = state.runtimeCatalog.plugins[pluginId];
      if (installation && catalog && installation.enabled !== catalog.state.enabled) {
        context.addIssue({
          code: 'custom',
          path: ['runtimeCatalog', 'plugins', pluginId, 'state', 'enabled'],
          message: 'Runtime catalog enabled state must match canonical installation state',
        });
      }
      if (
        installation?.availability?.release
        && catalog
        && installation.availability.release.ref.version !== catalog.install.manifestVersion
      ) {
        context.addIssue({
          code: 'custom',
          path: ['plugins', pluginId, 'availability', 'release', 'ref', 'version'],
          message: 'Portable release availability version must match the installed catalog version',
        });
      }
    }
  }
  if (state.retainedRuntimeCatalog) {
    const retainedIds = new Set(state.rollbackRetention.map((retention) => retention.immutableGenerationId));
    for (const generationId of Object.keys(state.retainedRuntimeCatalog)) {
      if (!retainedIds.has(generationId)) {
        context.addIssue({
          code: 'custom',
          path: ['retainedRuntimeCatalog', generationId],
          message: 'Retained runtime catalog entry must name a rollback-retained generation',
        });
      }
    }
  }
  for (const [index, retention] of state.rollbackRetention.entries()) {
    if (retainedGenerationIds.has(retention.immutableGenerationId)) {
      context.addIssue({ code: 'custom', path: ['rollbackRetention', index], message: 'A generation may have only one rollback retention role' });
    }
    retainedGenerationIds.add(retention.immutableGenerationId);
    const count = (priorRetentionCount.get(retention.pluginId) ?? 0) + 1;
    priorRetentionCount.set(retention.pluginId, count);
    if (count > 1) {
      context.addIssue({
        code: 'custom',
        path: ['rollbackRetention', index],
        message: 'Bounded rollback retention permits at most one prior generation per plugin',
      });
    }
    const plugin = state.plugins[retention.pluginId];
    if (!plugin || !pluginDistributionRollbackLineagesEqual(plugin.source.distribution, retention.distribution)) {
      context.addIssue({ code: 'custom', path: ['rollbackRetention', index], message: 'Retention source identity must match the current installation' });
    }
  }
}));

export const PluginInstallationStateRevisionSchema: z.ZodMiniType<PluginInstallationStateRevision> =
  CanonicalPluginInstallationStateRevisionSchema;

type PluginExecutionAuthority = Readonly<{
  pluginOccurrenceIds: PluginRegistryCommitRecord['pluginOccurrenceIds'];
  plugins: PluginInstallationStateRevision['plugins'];
  runtimeCatalog?: PluginInstallationStateRevision['runtimeCatalog'];
}>;

function pluginExecutionAuthority(
  commit: PluginRegistryCommitRecord,
  state: PluginInstallationStateRevision,
): PluginExecutionAuthority {
  return {
    pluginOccurrenceIds: commit.pluginOccurrenceIds,
    plugins: state.plugins,
    runtimeCatalog: state.runtimeCatalog,
  };
}

export type InstallationStateRevisionReference = Readonly<{ revisionId: string }>;

const processLocalPreparedGenerationReferences = new Map<string, number>();

function processLocalPreparedGenerationKey(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): string {
  return join(paths.generationsDir, immutableGenerationId);
}

export function retainProcessLocalPreparedPluginGeneration(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): Readonly<{ release(): void }> {
  const key = processLocalPreparedGenerationKey(paths, immutableGenerationId);
  processLocalPreparedGenerationReferences.set(
    key,
    (processLocalPreparedGenerationReferences.get(key) ?? 0) + 1,
  );
  let retained = true;
  return Object.freeze({
    release() {
      if (!retained) return;
      retained = false;
      const remaining = (processLocalPreparedGenerationReferences.get(key) ?? 1) - 1;
      if (remaining > 0) processLocalPreparedGenerationReferences.set(key, remaining);
      else processLocalPreparedGenerationReferences.delete(key);
    },
  });
}

function isProcessLocalPreparedPluginGeneration(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): boolean {
  return processLocalPreparedGenerationReferences.has(
    processLocalPreparedGenerationKey(paths, immutableGenerationId),
  );
}

const processLocalPreparedInstallationStateRevisionReferences = new Map<string, number>();

function processLocalPreparedInstallationStateRevisionKey(
  paths: PluginStorePaths,
  revisionId: string,
): string {
  return resolve(paths.stateRevisionsDir, PortableStorageIdSchema.parse(revisionId));
}

export function retainProcessLocalPreparedInstallationStateRevision(
  paths: PluginStorePaths,
  revisionId: string,
): Readonly<{ release(): void }> {
  const key = processLocalPreparedInstallationStateRevisionKey(paths, revisionId);
  processLocalPreparedInstallationStateRevisionReferences.set(
    key,
    (processLocalPreparedInstallationStateRevisionReferences.get(key) ?? 0) + 1,
  );
  let retained = true;
  return Object.freeze({
    release() {
      if (!retained) return;
      retained = false;
      const remaining = (processLocalPreparedInstallationStateRevisionReferences.get(key) ?? 1) - 1;
      if (remaining > 0) processLocalPreparedInstallationStateRevisionReferences.set(key, remaining);
      else processLocalPreparedInstallationStateRevisionReferences.delete(key);
    },
  });
}

function isProcessLocalPreparedInstallationStateRevision(
  paths: PluginStorePaths,
  revisionId: string,
): boolean {
  return processLocalPreparedInstallationStateRevisionReferences.has(
    processLocalPreparedInstallationStateRevisionKey(paths, revisionId),
  );
}

function retiredPluginGenerationMarkerFileName(
  immutableGenerationId: string,
): string {
  return `.retired-${PortableStorageIdSchema.parse(immutableGenerationId)}.v1.json`;
}

function retiredPluginGenerationMarkerPath(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): string {
  return join(
    paths.generationsDir,
    retiredPluginGenerationMarkerFileName(immutableGenerationId),
  );
}

function isRetiredPluginGenerationMarkerFileName(name: string): boolean {
  const prefix = '.retired-';
  const suffix = '.v1.json';
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) return false;
  return PortableStorageIdSchema.safeParse(
    name.slice(prefix.length, -suffix.length),
  ).success;
}

async function readRetiredPluginGenerationMarker(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): Promise<z.infer<typeof RetiredPluginGenerationMarkerV1Schema> | null> {
  const expectedId = PortableStorageIdSchema.parse(immutableGenerationId);
  try {
    const marker = StoredRetiredPluginGenerationMarkerV1Schema.parse(JSON.parse(await readFile(
      join(paths.generationsDir, `.retired-${expectedId}.v1.json`),
      'utf8',
    )) as unknown);
    if (marker.immutableGenerationId !== expectedId) {
      throw new Error(`Retired generation marker identity mismatch for '${expectedId}'`);
    }
    return marker;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  }
}

async function assertGenerationNotRetired(
  paths: PluginStorePaths,
  immutableGenerationId: string,
): Promise<void> {
  const expectedId = PortableStorageIdSchema.parse(immutableGenerationId);
  const probes = await Promise.all([
    lstat(join(paths.generationsDir, `.retiring-${expectedId}`)).then(
      () => ({ exists: true as const }),
      (error: unknown) => ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
        ? { exists: false as const }
        : { error }),
    ),
    lstat(join(paths.generationsDir, `.retired-${expectedId}.v1.json`)).then(
      () => ({ exists: true as const }),
      (error: unknown) => ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
        ? { exists: false as const }
        : { error }),
    ),
  ]);
  for (const probe of probes) {
    if ('error' in probe) throw probe.error;
    if (probe.exists) {
      throw new Error(`Immutable generation '${expectedId}' is retired or staged for retirement`);
    }
  }
}

async function persistRetiredPluginGenerationMarker(input: Readonly<{
  paths: PluginStorePaths;
  record: ImmutablePluginGenerationRecord;
  flushDirectoryDurably: (path: string) => Promise<void>;
}>): Promise<void> {
  const expected = RetiredPluginGenerationMarkerV1Schema.parse({
    t: 'happier_retired_plugin_generation_v1',
    schemaVersion: 1,
    pluginId: input.record.pluginId,
    immutableGenerationId: input.record.immutableGenerationId,
  });
  const assertExpected = (
    marker: z.infer<typeof RetiredPluginGenerationMarkerV1Schema>,
  ): void => {
    if (!isDeepStrictEqual(marker, expected)) {
      throw new Error(
        `Retired generation marker identity mismatch for '${expected.immutableGenerationId}'`,
      );
    }
  };
  const path = retiredPluginGenerationMarkerPath(
    input.paths,
    expected.immutableGenerationId,
  );
  const existing = await readRetiredPluginGenerationMarker(
    input.paths,
    expected.immutableGenerationId,
  );
  if (existing) {
    assertExpected(existing);
  } else {
    try {
      await writeJsonAtomic(path, expected);
    } catch (writeError) {
      const winner = await readRetiredPluginGenerationMarker(
        input.paths,
        expected.immutableGenerationId,
      );
      if (!winner) throw writeError;
      assertExpected(winner);
    }
  }
  await flushFileDurably(path);
  await input.flushDirectoryDurably(input.paths.generationsDir);
}

type ImmutablePluginGenerationFile = ImmutablePluginGenerationRecord['files'][number];

/**
 * Immutable generations need independent writable inodes, not eager duplicate
 * blocks. COPYFILE_FICLONE asks supporting filesystems for copy-on-write and
 * deliberately falls back to the ordinary copy semantics everywhere else.
 */
export async function copyOwnedPluginGenerationFile(
  sourcePath: string,
  destinationPath: string,
  copyFileImpl: typeof copyFile = copyFile,
): Promise<void> {
  await copyFileImpl(sourcePath, destinationPath, constants.COPYFILE_FICLONE);
}

function createImmutablePluginGenerationRecord(input: Readonly<{
  pluginId: string;
  manifestRelativePath: string;
  distribution: z.input<typeof PluginDistributionIdentitySchema>;
  updatePolicy: PluginUpdatePolicyV1;
  createdAtMs: number;
  immutableGenerationId?: string;
  files: readonly ImmutablePluginGenerationFile[];
}>): ImmutablePluginGenerationRecord {
  const immutableGenerationId = input.immutableGenerationId
    ?? `gen-${input.createdAtMs}-${randomUUID()}`;
  const distribution = PluginDistributionIdentitySchema.parse(
    input.distribution,
  );
  const files = [...input.files].sort((left, right) => (
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0
  ));
  const manifestRelativePath = PortableRelativePathSchema.parse(
    input.manifestRelativePath.replaceAll('\\', '/'),
  );
  if (!files.some((file) => file.relativePath === manifestRelativePath)) {
    throw new Error('Immutable plugin generation manifest is absent from the source inventory');
  }
  return ImmutablePluginGenerationRecordSchema.parse({
    t: 'happier_plugin_generation_v1',
    schemaVersion: 1,
    pluginId: input.pluginId,
    immutableGenerationId,
    createdAtMs: input.createdAtMs,
    files,
    manifestRelativePath,
    sourceProvenance: pluginSourceProvenanceForDistribution(distribution),
    sourceCustody: {
      kind: 'managed',
      immutableGenerationId,
      installSource: distribution.kind,
    },
  });
}

export async function createImmutablePluginGenerationRecordFromSource(input: Readonly<{
  pluginId: string;
  sourceRootPath: string;
  manifestRelativePath: string;
  distribution: z.input<typeof PluginDistributionIdentitySchema>;
  updatePolicy: PluginUpdatePolicyV1;
  createdAtMs: number;
  immutableGenerationId?: string;
  singleFileRelativePath?: string;
  generatedManifestContents?: string;
  generatedFiles?: ReadonlyMap<string, string>;
}>): Promise<ImmutablePluginGenerationRecord> {
  const rootPath = await realpath(input.sourceRootPath);
  const manifestRelativePath = PortableRelativePathSchema.parse(input.manifestRelativePath.split(sep).join('/'));
  const files: Array<{ relativePath: string; byteLength: number }> = [];
  const selectedSourcePath = input.singleFileRelativePath === undefined
    ? null
    : PortableRelativePathSchema.parse(input.singleFileRelativePath.replaceAll('\\', '/'));
  if (selectedSourcePath?.includes('/')) {
    throw new Error('Literal one-file generation source must be directly below its source root');
  }
  const selectedSourcePaths = selectedSourcePath === null ? null : [selectedSourcePath];
  const pending = selectedSourcePaths ? [] : [''];
  if (selectedSourcePaths) {
    for (const relativePath of [...new Set(selectedSourcePaths)].sort()) {
      const absolutePath = join(rootPath, ...relativePath.split('/'));
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink() || !metadata.isFile()) {
        throw new Error(`Selected immutable plugin generation source must be a regular file: ${relativePath}`);
      }
      files.push({ relativePath, byteLength: metadata.size });
    }
  }
  let currentDirs = pending;
  while (currentDirs.length > 0) {
    const nextDirs: string[] = [];
    const filesToStat: Array<Readonly<{ relativePath: string; absolutePath: string }>> = [];
    await runWithBoundedConcurrency(currentDirs, GENERATION_FILE_IO_CONCURRENCY, async (relativeDirectory) => {
      const directoryPath = relativeDirectory
        ? join(rootPath, ...relativeDirectory.split('/'))
        : rootPath;
      const entries = await readdir(directoryPath, { withFileTypes: true, encoding: 'utf8' });
      for (const entry of entries) {
        const relativePath = PortableRelativePathSchema.parse(
          relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name,
        );
        if (entry.isSymbolicLink()) {
          throw new Error(`Immutable plugin generation source contains a symbolic link: ${relativePath}`);
        }
        if (entry.isDirectory()) {
          nextDirs.push(relativePath);
          continue;
        }
        const absolutePath = join(directoryPath, entry.name);
        filesToStat.push({ relativePath, absolutePath });
      }
    });
    await runWithBoundedConcurrency(filesToStat, GENERATION_FILE_IO_CONCURRENCY, async ({ relativePath, absolutePath }) => {
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) {
        throw new Error(`Immutable plugin generation source contains a symbolic link: ${relativePath}`);
      }
      if (metadata.isDirectory()) {
        nextDirs.push(relativePath);
        return;
      }
      if (!metadata.isFile()) {
        throw new Error(`Immutable plugin generation source contains a non-file entry: ${relativePath}`);
      }
      files.push({ relativePath, byteLength: metadata.size });
    });
    currentDirs = nextDirs;
  }
  if (input.generatedFiles || input.generatedManifestContents !== undefined) {
    const generated = new Map(input.generatedFiles);
    if (input.generatedManifestContents !== undefined) generated.set(manifestRelativePath, input.generatedManifestContents);
    const sourcePaths = new Set(files.map(file => file.relativePath));
    for (const [path, contents] of generated) {
      const relativePath = PortableRelativePathSchema.parse(path);
      if (sourcePaths.has(relativePath)) {
        throw new Error(`Host-generated plugin file collides with an author source file: ${relativePath}`);
      }
      files.push({ relativePath, byteLength: Buffer.byteLength(contents) });
    }
  }
  return createImmutablePluginGenerationRecord({
    pluginId: input.pluginId,
    manifestRelativePath,
    distribution: input.distribution,
    updatePolicy: input.updatePolicy,
    createdAtMs: input.createdAtMs,
    ...(input.immutableGenerationId ? { immutableGenerationId: input.immutableGenerationId } : {}),
    files,
  });
}

class InvalidImmutablePluginGenerationError extends Error {}

async function readGenerationRecord(
  path: string,
): Promise<ImmutablePluginGenerationRecord> {
  const raw = await readFile(path, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new InvalidImmutablePluginGenerationError('Invalid immutable plugin generation record', { cause: error });
  }
  const parsed = StoredImmutablePluginGenerationRecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidImmutablePluginGenerationError('Invalid immutable plugin generation record', { cause: parsed.error });
  }
  return parsed.data;
}

/**
 * The exact structural fact that made one generation path inadmissible.
 *
 * The containment walk below already distinguishes these; naming them lets an
 * administration reader report and repair-guide the real condition instead of
 * re-deriving it from English message text or walking the tree a second time.
 */
export type ContainedGenerationFileFailure =
  | 'root_not_directory'
  | 'missing'
  | 'escaped'
  | 'not_regular'
  | 'shared_inode'
  | 'size_mismatch';

export class ContainedGenerationFileError extends Error {
  readonly failure: ContainedGenerationFileFailure;
  readonly relativePath: string;

  constructor(
    failure: ContainedGenerationFileFailure,
    relativePath: string,
    message: string,
  ) {
    super(message);
    this.name = 'ContainedGenerationFileError';
    this.failure = failure;
    this.relativePath = relativePath;
  }
}

export function isPluginGenerationMissingOrDamaged(error: unknown): boolean {
  return error instanceof InvalidImmutablePluginGenerationError
    || error instanceof ContainedGenerationFileError
    || (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

async function assertGenerationRootDirectory(root: string): Promise<void> {
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new ContainedGenerationFileError(
      'root_not_directory',
      '',
      'Immutable plugin generation root must be a real directory, not a symbolic link',
    );
  }
}

type VerifiedAncestorOutcome =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; failure: 'missing' | 'escaped' | 'not_regular' }>;

type VerifiedAncestorCache = Map<string, Promise<VerifiedAncestorOutcome>>;

function verifyAncestorDirectory(
  directoryPath: string,
  cache?: VerifiedAncestorCache,
): Promise<VerifiedAncestorOutcome> {
  const existing = cache?.get(directoryPath);
  if (existing) return existing;
  const check = (async (): Promise<VerifiedAncestorOutcome> => {
    let metadata: Stats;
    try {
      metadata = await lstat(directoryPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        return { ok: false, failure: 'missing' };
      }
      throw error;
    }
    if (metadata.isSymbolicLink()) return { ok: false, failure: 'escaped' };
    if (!metadata.isDirectory()) return { ok: false, failure: 'not_regular' };
    return { ok: true };
  })();
  cache?.set(directoryPath, check);
  return check;
}

async function assertContainedRegularFileWithinVerifiedRoot(
  root: string,
  normalizedPath: string,
  label: string,
  options?: Readonly<{
    expectedByteLength?: number;
    requireExclusiveInode?: boolean;
    verifiedAncestors?: VerifiedAncestorCache;
  }>,
): Promise<Stats> {
  let currentPath = root;
  const segments = normalizedPath.split('/');
  const lastIndex = segments.length - 1;
  for (let index = 0; index < lastIndex; index += 1) {
    currentPath = join(currentPath, segments[index]!);
    const outcome = await verifyAncestorDirectory(currentPath, options?.verifiedAncestors);
    if (!outcome.ok) {
      if (outcome.failure === 'missing') {
        throw new ContainedGenerationFileError('missing', normalizedPath, `${label} is missing from the immutable generation root: ${normalizedPath}`);
      }
      if (outcome.failure === 'escaped') {
        throw new ContainedGenerationFileError('escaped', normalizedPath, `${label} must be contained in the immutable generation root, not a symbolic link: ${normalizedPath}`);
      }
      throw new ContainedGenerationFileError('not_regular', normalizedPath, `${label} ancestor must be a real directory: ${normalizedPath}`);
    }
  }
  currentPath = join(currentPath, segments[lastIndex]!);
  let metadata: Stats;
  try {
    metadata = await lstat(currentPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      throw new ContainedGenerationFileError('missing', normalizedPath, `${label} is missing from the immutable generation root: ${normalizedPath}`);
    }
    throw error;
  }
  if (metadata.isSymbolicLink()) {
    throw new ContainedGenerationFileError('escaped', normalizedPath, `${label} must be contained in the immutable generation root, not a symbolic link: ${normalizedPath}`);
  }
  if (!metadata.isFile()) {
    throw new ContainedGenerationFileError('not_regular', normalizedPath, `${label} must be a regular file: ${normalizedPath}`);
  }
  if (
    options?.expectedByteLength !== undefined
    && metadata.size !== options.expectedByteLength
  ) {
    throw new ContainedGenerationFileError('size_mismatch', normalizedPath, `${label} has an unexpected byte length: ${normalizedPath}`);
  }
  if (options?.requireExclusiveInode && metadata.nlink > 1) {
    throw new ContainedGenerationFileError('shared_inode', normalizedPath, `${label} must not share a writable inode: ${normalizedPath}`);
  }
  return metadata;
}

async function assertContainedRegularFile(
  root: string,
  relativePath: string,
  label: string,
  options?: Readonly<{
    expectedByteLength?: number;
    requireExclusiveInode?: boolean;
  }>,
): Promise<void> {
  const normalizedPath = PortableRelativePathSchema.parse(relativePath);
  await assertGenerationRootDirectory(root);
  await assertContainedRegularFileWithinVerifiedRoot(root, normalizedPath, label, options);
}

export async function assertContainedRegularGenerationFile(
  root: string,
  relativePath: string,
  label: string,
  options?: Readonly<{ expectedByteLength?: number }>,
): Promise<void> {
  await assertContainedRegularFile(root, relativePath, label, {
    requireExclusiveInode: true,
    ...(options?.expectedByteLength === undefined
      ? {}
      : { expectedByteLength: options.expectedByteLength }),
  });
}

async function readAndVerifyPersistedGeneration(
  root: string,
  options?: Readonly<{
    expected?: ImmutablePluginGenerationRecord;
    expectedIdentity?: Readonly<{
      pluginId?: string;
      immutableGenerationId?: string;
      mismatchMessage: string;
    }>;
  }>,
): Promise<ImmutablePluginGenerationRecord> {
  await assertGenerationRootDirectory(root);
  const recordPath = join(root, 'plugin-generation.v1.json');
  try {
    await assertContainedRegularFileWithinVerifiedRoot(
      root,
      'plugin-generation.v1.json',
      'Immutable plugin generation record',
      { requireExclusiveInode: true },
    );
  } catch (error) {
    if (
      options?.expected === undefined
      && error instanceof ContainedGenerationFileError
      && error.failure === 'missing'
    ) {
      throw Object.assign(new Error(error.message), { code: 'ENOENT' });
    }
    throw error;
  }
  const record = await readGenerationRecord(recordPath);
  if (options?.expectedIdentity) {
    const { pluginId, immutableGenerationId, mismatchMessage } = options.expectedIdentity;
    if (
      (pluginId !== undefined && record.pluginId !== pluginId)
      || (immutableGenerationId !== undefined && record.immutableGenerationId !== immutableGenerationId)
    ) {
      throw new InvalidImmutablePluginGenerationError(mismatchMessage);
    }
  }
  if (options?.expected !== undefined && !isDeepStrictEqual(record, options.expected)) {
    throw new Error('Immutable plugin generation substitution detected');
  }
  const manifestFile = record.files.find(
    (file) => file.relativePath === record.manifestRelativePath,
  );
  if (!manifestFile) {
    throw new InvalidImmutablePluginGenerationError('Immutable plugin generation manifest is absent from the structural inventory');
  }
  await assertContainedRegularFileWithinVerifiedRoot(
    root,
    record.manifestRelativePath,
    'Immutable plugin generation manifest',
    {
      expectedByteLength: manifestFile.byteLength,
      requireExclusiveInode: true,
    },
  );
  return record;
}

async function verifyPersistedGeneration(root: string, expected: ImmutablePluginGenerationRecord): Promise<void> {
  await readAndVerifyPersistedGeneration(root, { expected });
}

export async function persistValidatedAgentSessionRunnerFactories(input: Readonly<{
  paths: PluginStorePaths;
  record: ImmutablePluginGenerationRecord;
  manifestAuthority: 'external';
  factories: readonly z.input<
    typeof ValidatedAgentSessionRunnerFactoryFactV1Schema
  >[];
  assertCurrent?: () => void;
}>): Promise<ValidatedAgentSessionRunnerFactoriesRecordV1> {
  const generation = ImmutablePluginGenerationRecordSchema.parse(input.record);
  await assertGenerationNotRetired(input.paths, generation.immutableGenerationId);
  const sortedFactories = [...input.factories].sort((left, right) =>
    compareRunnerFactoryIds(left.localAgentId, right.localAgentId));
  const validated = ValidatedAgentSessionRunnerFactoriesRecordV1Schema.parse({
    t: 'happier_agent_session_runner_factories_v1',
    schemaVersion: 1,
    pluginId: generation.pluginId,
    immutableGenerationId: generation.immutableGenerationId,
    manifestAuthority: input.manifestAuthority,
    factories: sortedFactories,
  });
  const path = validatedAgentSessionRunnerFactoriesRecordPath(
    input.paths,
    generation.immutableGenerationId,
  );
  try {
    const existing = StoredValidatedAgentSessionRunnerFactoriesRecordV1Schema.parse(
      JSON.parse(await readFile(path, 'utf8')) as unknown,
    );
    if (!isDeepStrictEqual(existing, validated)) {
      throw new Error('Validated Agent runner factories record is immutable');
    }
    return Object.freeze(existing);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomically({
    path,
    writeTemporaryFile: async (temporaryPath) => {
      await writeFile(temporaryPath, JSON.stringify(validated, null, 2), { mode: 0o600 });
    },
    ...(input.assertCurrent ? { beforeCommit: input.assertCurrent } : {}),
  });
  await flushFileDurably(path);
  return Object.freeze(validated);
}

export async function readValidatedAgentSessionRunnerFactories(input: Readonly<{
  paths: PluginStorePaths;
  record: ImmutablePluginGenerationRecord;
}>): Promise<ValidatedAgentSessionRunnerFactoriesRecordV1> {
  await assertGenerationNotRetired(
    input.paths,
    input.record.immutableGenerationId,
  );
  const path = validatedAgentSessionRunnerFactoriesRecordPath(
    input.paths,
    input.record.immutableGenerationId,
  );
  const parsed = StoredValidatedAgentSessionRunnerFactoriesRecordV1Schema.parse(
    JSON.parse(await readFile(path, 'utf8')) as unknown,
  );
  const expected = ImmutablePluginGenerationRecordSchema.parse(input.record);
  if (
    parsed.pluginId !== expected.pluginId
    || parsed.immutableGenerationId !== expected.immutableGenerationId
  ) {
    throw new Error('Validated Agent runner factories generation binding mismatch');
  }
  return Object.freeze(parsed);
}

export type CurrentCommittedPluginGeneration = Readonly<{
  pluginId: string;
  immutableGenerationId: string;
  rootPath: string;
  record: ImmutablePluginGenerationRecord;
  installation?: PluginInstallationStateRecord;
}>;

export type CurrentPluginExecutionSelection = Readonly<{
  pluginId: string;
  immutableGenerationId: string;
  installation?: PluginInstallationStateRecord;
}>;

export type RejectedCommittedPluginGeneration = Readonly<{
  pluginId: string;
  immutableGenerationId: string;
  message: string;
  cause?: PluginModuleFailureCause;
}>;

/** Select from the admitted installation state, including sources without immutable generations. */
export function createPluginOptionalAccessResolver(
  installations: PluginInstallationStateRevision['plugins'] | undefined,
): (pluginId: string) => readonly PluginAccessSelection[] {
  const empty = Object.freeze([]);
  return (pluginId) => installations?.[pluginId]?.optionalAccess ?? empty;
}

export function projectRejectedPluginGeneration(pluginId: string, immutableGenerationId: string, error: unknown) {
  return Object.freeze({
    pluginId,
    immutableGenerationId,
    message: error instanceof Error ? error.message : String(error),
    cause: classifyPluginModuleFailure(error, 'resolve'),
  });
}

type CommittedPluginGenerations = Readonly<{
  commit: PluginRegistryCommitRecord | null;
  generations: ReadonlyMap<string, CurrentCommittedPluginGeneration>;
  rejectedGenerations: ReadonlyMap<string, RejectedCommittedPluginGeneration>;
}>;

async function readCommittedPluginGenerationView(
  paths: PluginStorePaths,
  purpose: 'execution' | 'inspection',
  isolateInvalidInstalledGenerations?: boolean,
) {
  const commit = await readPluginRegistryCommitRecord(paths);
  if (!commit) return null;

  const generations = new Map<string, CurrentCommittedPluginGeneration>();
  const rejectedGenerations = new Map<string, RejectedCommittedPluginGeneration>();
  const installationState = await readPluginRegistryCommitInstallationAuthorityInternal(paths, commit);
  const executionAuthority = installationState
    ? pluginExecutionAuthority(commit, installationState)
    : null;
  const references = Object.entries(commit.pluginOccurrenceIds);
  // Each generation has its own custody and structural checks. Start them
  // together, then consume the results in commit order before checking currentness.
  const verified = await Promise.allSettled(references.map(async ([pluginId, reference]) => {
    await assertGenerationNotRetired(paths, reference.immutableGenerationId);
    const installation = installationState?.plugins[pluginId];
    if (!installation) throw new Error(`Committed plugin generation is missing installation authority for '${pluginId}'`);
    const generationRootPath = join(paths.generationsDir, reference.immutableGenerationId);
    const record = await readAndVerifyPersistedGeneration(generationRootPath, {
      expectedIdentity: {
        pluginId,
        immutableGenerationId: reference.immutableGenerationId,
        mismatchMessage: `Committed plugin generation identity mismatch for '${pluginId}'`,
      },
    });
    const rootPath = await realpath(generationRootPath);
    const catalogRecord = installationState?.runtimeCatalog?.plugins[pluginId];
    const catalogTrust = catalogRecord?.install.trust;
    if (purpose === 'execution' && (!installation.trust || (catalogRecord && !catalogTrust))) {
      return null;
    }
    if (installation.trust && catalogTrust && JSON.stringify(installation.trust) !== JSON.stringify(catalogTrust)) {
      throw new Error(`Committed plugin generation catalog trust identity mismatch for '${pluginId}'`);
    }
    return Object.freeze({
      pluginId,
      immutableGenerationId: record.immutableGenerationId,
      rootPath,
      record,
      installation,
    });
  }));
  for (const [index, [pluginId, reference]] of references.entries()) {
    const result = verified[index]!;
    if (result.status === 'fulfilled') {
      if (result.value) generations.set(pluginId, result.value);
    } else {
      const error: unknown = result.reason;
      if (!isolateInvalidInstalledGenerations) throw error;
      rejectedGenerations.set(pluginId, projectRejectedPluginGeneration(pluginId, reference.immutableGenerationId, error));
    }
  }

  let after = await readPluginRegistryCommitRecord(paths);
  while (!pluginRegistryCommitRecordsEqual(after, commit)) {
    if (!after || !executionAuthority) {
      throw new Error('Plugin registry execution authority changed while resolving immutable generations');
    }
    const afterInstallationState = await readPluginRegistryCommitInstallationAuthorityInternal(paths, after);
    if (!afterInstallationState) {
      throw new Error('Plugin registry execution authority changed while resolving immutable generations');
    }
    const confirmedAfter = await readPluginRegistryCommitRecord(paths);
    if (!pluginRegistryCommitRecordsEqual(confirmedAfter, after)) {
      after = confirmedAfter;
      continue;
    }
    if (!isDeepStrictEqual(
      pluginExecutionAuthority(after, afterInstallationState),
      executionAuthority,
    )) {
      throw new Error('Plugin registry execution authority changed while resolving immutable generations');
    }
    break;
  }
  return { view: Object.freeze({ commit, generations, rejectedGenerations }), installationState };
}

/** Inspect committed custody and structure even when execution trust has been withdrawn. */
export async function inspectCurrentCommittedPluginGenerations(
  paths: PluginStorePaths,
): Promise<CommittedPluginGenerations | null> {
  const inspected = await readCommittedPluginGenerationView(paths, 'inspection', true);
  return inspected?.view ?? null;
}

export async function readCurrentCommittedPluginGenerations(
  paths: PluginStorePaths,
  options?: Readonly<{ isolateInvalidInstalledGenerations?: boolean }>,
): Promise<(CommittedPluginGenerations & Readonly<{
  resolveOptionalAccess?: ReturnType<typeof createPluginOptionalAccessResolver>;
  /**
   * Reads only the current durable execution selection for one plugin. It does
   * not re-admit or re-hash generation bytes; retained runtimes use it to apply
   * current enabled/access/trust policy while their admitted generation remains
   * leased by the host.
   */
  readCurrentExecutionSelection?: (
    pluginId: string,
  ) => Promise<CurrentPluginExecutionSelection | null>;
}>) | null> {
  const selected = await readCommittedPluginGenerationView(paths, 'execution', options?.isolateInvalidInstalledGenerations);
  if (!selected) return null;
  return Object.freeze({
    ...selected.view,
    resolveOptionalAccess: createPluginOptionalAccessResolver(selected.installationState?.plugins),
    async readCurrentExecutionSelection(
      pluginId: string,
    ): Promise<CurrentPluginExecutionSelection | null> {
      let current = await readPluginRegistryCommitRecord(paths);
      while (current) {
        const currentInstallationState = await readPluginRegistryCommitInstallationAuthorityInternal(
          paths,
          current,
        );
        if (!currentInstallationState) return null;
        const confirmed = await readPluginRegistryCommitRecord(paths);
        if (!pluginRegistryCommitRecordsEqual(confirmed, current)) {
          current = confirmed;
          continue;
        }
        const reference = current.pluginOccurrenceIds[pluginId];
        const installation = currentInstallationState.plugins[pluginId];
        if (!reference || !installation?.trust) return null;
        const catalogTrust = currentInstallationState.runtimeCatalog
          ?.plugins[pluginId]?.install.trust;
        if (catalogTrust && !isDeepStrictEqual(catalogTrust, installation.trust)) return null;
        return Object.freeze({
          pluginId,
          immutableGenerationId: reference.immutableGenerationId,
          installation,
        });
      }
      return null;
    },
  });
}

/** Verifies desired-current immutable generations referenced by a candidate commit.
 * Rollback retention is optional fallback custody and is re-verified when selected;
 * corrupt retained bytes must not make the desired-current registry unreadable. */
async function readPluginRegistryCommitInstallationAuthorityInternal(
  paths: PluginStorePaths,
  parsed: PluginRegistryCommitRecord,
): Promise<PluginInstallationStateRevision | null> {
  const isEmptyBootstrap = parsed.revision === 0
    && parsed.baseRevision === null
    && Object.keys(parsed.pluginOccurrenceIds).length === 0
    && parsed.installationState.revisionId === 'state-0';
  const state = isEmptyBootstrap
    ? null
    : await readInstallationStateRevision({
        paths,
        reference: parsed.installationState,
        commit: parsed,
      });
  for (const pluginId of Object.keys(parsed.pluginOccurrenceIds)) {
    if (!state?.plugins[pluginId]) {
      throw new Error(`Plugin registry generation map references '${pluginId}' without a canonical installation`);
    }
  }
  const currentGenerationIds = new Set(
    Object.values(parsed.pluginOccurrenceIds).map((reference) => reference.immutableGenerationId),
  );
  for (const retention of state?.rollbackRetention ?? []) {
    if (currentGenerationIds.has(retention.immutableGenerationId)) {
      throw new Error(`Current generation '${retention.immutableGenerationId}' cannot also be rollback-retained`);
    }
  }
  return state;
}

export async function readPluginRegistryCommitInstallationAuthority(
  paths: PluginStorePaths,
  commit: PluginRegistryCommitRecord,
): Promise<PluginInstallationStateRevision | null> {
  return await readPluginRegistryCommitInstallationAuthorityInternal(
    paths,
    PluginRegistryCommitRecordSchema.parse(commit),
  );
}

export async function verifyPluginRegistryCommitGenerationReferences(
  paths: PluginStorePaths,
  commit: PluginRegistryCommitRecord,
  options?: Readonly<{
    allowInvalidUnchangedReferencesFrom?: PluginRegistryCommitRecord | null;
  }>,
): Promise<void> {
  const parsed = PluginRegistryCommitRecordSchema.parse(commit);
  const state = await readPluginRegistryCommitInstallationAuthorityInternal(paths, parsed);
  const references = Object.entries(parsed.pluginOccurrenceIds);
  const referenceOutcomes = await Promise.allSettled(references.map(async ([pluginId, reference]) => {
    // An unchanged-reference allowance can preserve unrelated corrupt/missing
    // bytes across a transaction, but it cannot republish an identity that
    // this store has already retired.
    await assertGenerationNotRetired(paths, reference.immutableGenerationId);
    try {
      const rootPath = join(paths.generationsDir, reference.immutableGenerationId);
      await readAndVerifyPersistedGeneration(rootPath, {
        expectedIdentity: {
          pluginId,
          immutableGenerationId: reference.immutableGenerationId,
          mismatchMessage: `Plugin registry commit generation identity mismatch for '${pluginId}'`,
        },
      });
    } catch (error) {
      const prior = options?.allowInvalidUnchangedReferencesFrom?.pluginOccurrenceIds[pluginId];
      if (prior && isDeepStrictEqual(prior, reference)) return;
      throw error;
    }
  }));
  for (const outcome of referenceOutcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }
  const availableRetentions = (state?.rollbackRetention ?? []).filter(
    (retention) => retention.byteAvailability === 'available',
  );
  const retentionOutcomes = await Promise.allSettled(availableRetentions.map((retention) => (
    assertGenerationNotRetired(paths, retention.immutableGenerationId)
  )));
  for (const outcome of retentionOutcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }
}

function collectPluginGenerationStagingAncestorDirectories(
  stagingRoot: string,
  destinationDirectory: string,
): readonly string[] {
  const directories: string[] = [];
  let directory = destinationDirectory;
  while (true) {
    directories.push(directory);
    if (directory === stagingRoot) return directories;
    const parent = dirname(directory);
    if (parent === directory) {
      throw new Error('Generation staging directory escaped its immutable root');
    }
    directory = parent;
  }
}

async function prepareImmutablePluginGenerationWithReuse(input: Readonly<{
  paths: PluginStorePaths;
  sourceRootPath: string;
  record: ImmutablePluginGenerationRecord;
  generatedManifestContents?: string;
  generatedFiles?: ReadonlyMap<string, string>;
  flushDirectory?: (path: string) => Promise<void>;
  reuseUnchangedFilesFrom?: Readonly<{
    rootPath: string;
    record: ImmutablePluginGenerationRecord;
    sourceFileRelativePaths: ReadonlySet<string>;
  }>;
}>): Promise<PreparedImmutablePluginGeneration> {
  const record = ImmutablePluginGenerationRecordSchema.parse(input.record);
  const flushDirectoryDurably = input.flushDirectory ?? flushDirectoryDurablyDefault;
  await assertGenerationNotRetired(input.paths, record.immutableGenerationId);
  const targetRoot = join(input.paths.generationsDir, record.immutableGenerationId);
  try {
    await verifyPersistedGeneration(targetRoot, record);
    await makePluginGenerationCodeReadable(targetRoot, record);
    return {
      rootPath: targetRoot,
      reference: PluginRegistryGenerationReferenceSchema.parse({
        immutableGenerationId: record.immutableGenerationId,
      }),
      materialization: Object.freeze({
        copiedFileCount: 0,
        copiedByteCount: 0,
        reusedFileCount: record.files.length,
      }),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }

  const sourceRootPath = await realpath(input.sourceRootPath);
  await ensurePluginGenerationDirectories(input.paths);
  const stagingRoot = join(input.paths.generationsDir, `.staging-${record.immutableGenerationId}-${process.pid}-${randomUUID()}`);
  let copiedFileCount = 0;
  let copiedByteCount = 0;
  let reusedFileCount = 0;
  try {
    await mkdir(stagingRoot, { recursive: true });
    const stagedDirectories = new Set<string>([stagingRoot]);
    const destinationDirectories = new Set<string>();
    for (const file of record.files) {
      const destinationDirectory = dirname(join(stagingRoot, ...file.relativePath.split('/')));
      if (destinationDirectory !== stagingRoot) {
        destinationDirectories.add(destinationDirectory);
      }
      for (const directory of collectPluginGenerationStagingAncestorDirectories(
        stagingRoot,
        destinationDirectory,
      )) {
        stagedDirectories.add(directory);
      }
    }
    const leafDirectoriesToCreate = [...destinationDirectories].filter((dir) => {
      const prefix = dir + sep;
      for (const other of destinationDirectories) {
        if (other.length > dir.length && other.startsWith(prefix)) return false;
      }
      return true;
    });
    await runWithBoundedConcurrency(leafDirectoriesToCreate, GENERATION_FILE_IO_CONCURRENCY, async (directory) => {
      await mkdir(directory, { recursive: true });
    });
    const reusableFiles = input.reuseUnchangedFilesFrom
      ? new Map(input.reuseUnchangedFilesFrom.record.files.map((file) => [file.relativePath, file]))
      : null;
    await Promise.all([
      assertGenerationRootDirectory(sourceRootPath),
      assertGenerationRootDirectory(stagingRoot),
      ...(input.reuseUnchangedFilesFrom ? [assertGenerationRootDirectory(input.reuseUnchangedFilesFrom.rootPath)] : []),
    ]);
    const sourceAncestors: VerifiedAncestorCache = new Map();
    const reuseAncestors: VerifiedAncestorCache = new Map();
    const stagingAncestors: VerifiedAncestorCache = new Map();
    const shouldChmod = process.platform !== 'win32';
    await runWithBoundedConcurrency(record.files, GENERATION_FILE_IO_CONCURRENCY, async (file) => {
      const destination = join(stagingRoot, ...file.relativePath.split('/'));
      const reusableFile = reusableFiles?.get(file.relativePath);
      const canReuse = input.reuseUnchangedFilesFrom !== undefined
        && !input.reuseUnchangedFilesFrom.sourceFileRelativePaths.has(file.relativePath)
        && reusableFile?.byteLength === file.byteLength;
      if (canReuse) {
        reusedFileCount += 1;
      }
      const generatedContents = file.relativePath === record.manifestRelativePath && input.generatedManifestContents !== undefined
        ? input.generatedManifestContents
        : input.generatedFiles?.get(file.relativePath);
      if (generatedContents !== undefined) {
        const bytes = Buffer.from(generatedContents, 'utf8');
        if (bytes.byteLength !== file.byteLength) {
          throw new Error('Host-generated plugin file differs from its structural materialization record');
        }
        await writeFile(destination, bytes);
      } else {
        const sourceRoot = canReuse
          ? input.reuseUnchangedFilesFrom!.rootPath
          : sourceRootPath;
        const source = join(sourceRoot, ...file.relativePath.split('/'));
        await assertContainedRegularFileWithinVerifiedRoot(
          sourceRoot,
          file.relativePath,
          'Immutable plugin generation materialization source',
          {
            expectedByteLength: file.byteLength,
            ...(canReuse ? { requireExclusiveInode: true } : {}),
            verifiedAncestors: canReuse ? reuseAncestors : sourceAncestors,
          },
        );
        await copyOwnedPluginGenerationFile(source, destination);
      }
      copiedFileCount += 1;
      copiedByteCount += file.byteLength;
      const destStats = await assertContainedRegularFileWithinVerifiedRoot(
        stagingRoot,
        file.relativePath,
        'Immutable plugin generation materialization destination',
        {
          expectedByteLength: file.byteLength,
          requireExclusiveInode: true,
          verifiedAncestors: stagingAncestors,
        },
      );
      if (shouldChmod) {
        await chmod(destination, destStats.mode & 0o111 ? 0o755 : 0o644);
      }
      await flushFileDurably(destination);
    });
    const generationRecordPath = join(stagingRoot, 'plugin-generation.v1.json');
    await writeJsonAtomic(generationRecordPath, record);
    await Promise.all([
      flushFileDurably(generationRecordPath),
      ...(shouldChmod
        ? [runWithBoundedConcurrency([...stagedDirectories], GENERATION_FILE_IO_CONCURRENCY, async (directory) => {
            await chmod(directory, 0o755);
          })]
        : []),
    ]);
    // Flush staged directories deepest-first, overlapping sibling directories at each depth.
    const directoriesByDepth = new Map<number, string[]>();
    for (const directory of stagedDirectories) {
      const depth = directory.split(sep).length;
      const group = directoriesByDepth.get(depth);
      if (group) group.push(directory);
      else directoriesByDepth.set(depth, [directory]);
    }
    for (const depth of [...directoriesByDepth.keys()].sort((left, right) => right - left)) {
      await runWithBoundedConcurrency(directoriesByDepth.get(depth)!, GENERATION_FILE_IO_CONCURRENCY, async (directory) => {
        await flushDirectoryDurably(directory);
      });
    }
    await verifyPersistedGeneration(stagingRoot, record);
    try {
      await rename(stagingRoot, targetRoot);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException | null)?.code ?? '')) throw error;
      await verifyPersistedGeneration(targetRoot, record);
    }
    await flushDirectoryDurably(input.paths.generationsDir);
    return {
      rootPath: targetRoot,
      reference: PluginRegistryGenerationReferenceSchema.parse({
        immutableGenerationId: record.immutableGenerationId,
      }),
      materialization: Object.freeze({
        copiedFileCount,
        copiedByteCount,
        reusedFileCount,
      }),
    };
  } finally {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Installation owns code modes; runtime readers retain the admitted source. */
async function makePluginGenerationCodeReadable(root: string, record: ImmutablePluginGenerationRecord): Promise<void> {
  if (process.platform === 'win32') return;
  const directories = new Set<string>([root]);
  await runWithBoundedConcurrency(record.files, GENERATION_FILE_IO_CONCURRENCY, async (file) => {
    const path = join(root, ...file.relativePath.split('/'));
    const stats = await lstat(path);
    await chmod(path, stats.mode & 0o111 ? 0o755 : 0o644);
    for (const directory of collectPluginGenerationStagingAncestorDirectories(root, dirname(path))) {
      directories.add(directory);
    }
  });
  await runWithBoundedConcurrency([...directories], GENERATION_FILE_IO_CONCURRENCY, async (directory) => {
    await chmod(directory, 0o755);
  });
}

export async function prepareImmutablePluginGeneration(input: Readonly<{
  paths: PluginStorePaths;
  sourceRootPath: string;
  record: ImmutablePluginGenerationRecord;
  generatedManifestContents?: string;
  generatedFiles?: ReadonlyMap<string, string>;
  flushDirectory?: (path: string) => Promise<void>;
}>): Promise<PreparedImmutablePluginGeneration> {
  return await prepareImmutablePluginGenerationWithReuse(input);
}

export async function prepareOwnedImmutablePluginGeneration(input: Readonly<{
  paths: PluginStorePaths;
  pluginId: string;
  sourceRootPath: string;
  manifestRelativePath: string;
  distribution: z.input<typeof PluginDistributionIdentitySchema>;
  updatePolicy: PluginUpdatePolicyV1;
  createdAtMs: number;
  immutableGenerationId?: string;
  singleFileRelativePath?: string;
  generatedManifestContents?: string;
  generatedFiles?: ReadonlyMap<string, string>;
  flushDirectory?: (path: string) => Promise<void>;
}>): Promise<OwnedPreparedImmutablePluginGeneration> {
  const record = await createImmutablePluginGenerationRecordFromSource({
    pluginId: input.pluginId,
    sourceRootPath: input.sourceRootPath,
    manifestRelativePath: input.manifestRelativePath,
    distribution: input.distribution,
    updatePolicy: input.updatePolicy,
    createdAtMs: input.createdAtMs,
    ...(input.immutableGenerationId ? { immutableGenerationId: input.immutableGenerationId } : {}),
    ...(input.singleFileRelativePath
      ? { singleFileRelativePath: input.singleFileRelativePath }
      : {}),
    ...(input.generatedManifestContents !== undefined
      ? { generatedManifestContents: input.generatedManifestContents }
      : {}),
    generatedFiles: input.generatedFiles,
  });
  const rootPath = join(input.paths.generationsDir, record.immutableGenerationId);
  try {
    await lstat(rootPath);
    throw new Error(
      `Owned immutable plugin generation '${record.immutableGenerationId}' already exists`,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }
  const custody = retainProcessLocalPreparedPluginGeneration(
    input.paths,
    record.immutableGenerationId,
  );
  let ownershipTransferred = false;
  try {
    const prepared = await prepareImmutablePluginGeneration({
      paths: input.paths,
      sourceRootPath: input.sourceRootPath,
      record,
      ...(input.generatedManifestContents !== undefined
        ? { generatedManifestContents: input.generatedManifestContents }
        : {}),
      generatedFiles: input.generatedFiles,
      ...(input.flushDirectory ? { flushDirectory: input.flushDirectory } : {}),
    });
    if (!prepared.materialization || prepared.materialization.copiedFileCount === 0) {
      throw new Error(
        `Owned immutable plugin generation '${record.immutableGenerationId}' was not newly materialized`,
      );
    }
    let adopted = false;
    let cleaned = false;
    const cleanup = async (): Promise<void> => {
      if (cleaned) return;
      cleaned = true;
      try {
        if (!adopted) {
          await rm(prepared.rootPath, { recursive: true, force: true });
          await flushDirectoryDurablyDefault(input.paths.generationsDir);
        }
      } finally {
        custody.release();
      }
    };
    ownershipTransferred = true;
    return createOwnedPreparedImmutablePluginGenerationHandle({
      rootPath: prepared.rootPath,
      record,
      adopt() {
        if (cleaned) {
          throw new Error(
            `Owned immutable plugin generation '${record.immutableGenerationId}' is already cleaned`,
          );
        }
        adopted = true;
      },
      cleanup,
    });
  } finally {
    if (!ownershipTransferred) custody.release();
  }
}

export async function readPreparedImmutablePluginGeneration(input: Readonly<{
  paths: PluginStorePaths;
  immutableGenerationId: string;
}>): Promise<Readonly<{
  rootPath: string;
  record: ImmutablePluginGenerationRecord;
  reference: PluginRegistryGenerationReference;
}>> {
  const immutableGenerationId = PortableStorageIdSchema.parse(input.immutableGenerationId);
  await assertGenerationNotRetired(input.paths, immutableGenerationId);
  const rootPath = join(input.paths.generationsDir, immutableGenerationId);
  const record = await readAndVerifyPersistedGeneration(rootPath, {
    expectedIdentity: {
      immutableGenerationId,
      mismatchMessage: `Immutable generation identity mismatch for '${immutableGenerationId}'`,
    },
  });
  return Object.freeze({
    rootPath,
    record,
    reference: PluginRegistryGenerationReferenceSchema.parse({
      immutableGenerationId,
    }),
  });
}

export async function persistInstallationStateRevision(input: Readonly<{
  paths: PluginStorePaths;
  state: PluginInstallationStateRevision;
  flushDirectory?: (path: string) => Promise<void>;
}>): Promise<InstallationStateRevisionReference> {
  const state = PluginInstallationStateRevisionSchema.parse(input.state);
  const path = stateRevisionPath(input.paths, state.revisionId);
  const reference = Object.freeze({ revisionId: state.revisionId });
  try {
    const existing = await readFile(path, 'utf8');
    const persistedState = PluginInstallationStateRevisionSchema.parse(JSON.parse(JSON.stringify(state)));
    if (!isDeepStrictEqual(StoredInstallationStateRevisionSchema.parse(JSON.parse(existing)), persistedState)) {
      throw new Error(`Immutable installation state revision '${state.revisionId}' already exists with different content`);
    }
    return reference;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }
  const preparedStateRevision = retainProcessLocalPreparedInstallationStateRevision(
    input.paths,
    state.revisionId,
  );
  try {
    await writeJsonAtomic(path, state);
    await flushFileDurably(path);
    const flushDirectoryDurably = input.flushDirectory ?? flushDirectoryDurablyDefault;
    await flushDirectoryDurably(dirname(path));
    await flushDirectoryDurably(input.paths.stateRevisionsDir);
    return reference;
  } finally {
    preparedStateRevision.release();
  }
}

const StoredInstallationStateRevisionSchema = createStoredReadSchema(PluginInstallationStateRevisionSchema);
let lastReadInstallationState: Readonly<{ raw: string; state: PluginInstallationStateRevision }> | undefined;

function freezeInstallationStateValue(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const child of Object.values(value)) freezeInstallationStateValue(child);
  Object.freeze(value);
}

/** Repeated reads of exactly the same on-disk revision share the immutable parsed value. */
export async function readInstallationStateRevision(input: Readonly<{
  paths: PluginStorePaths;
  reference: InstallationStateRevisionReference;
  commit?: PluginRegistryCommitRecord;
}>): Promise<PluginInstallationStateRevision> {
  // Reopen the authoritative path each time, so a replacement or corrupt
  // file cannot inherit a previously admitted revision by name.
  const raw = await readInstallationStateRevisionText(input);
  if (lastReadInstallationState?.raw === raw && lastReadInstallationState.state.revisionId === input.reference.revisionId) {
    return lastReadInstallationState.state;
  }
  const parsed = StoredInstallationStateRevisionSchema.safeParse(parseInstallationStateRevisionJson(raw));
  if (!parsed.success || parsed.data.revisionId !== input.reference.revisionId) {
    throw new Error('Invalid installation state revision');
  }
  freezeInstallationStateValue(parsed.data);
  lastReadInstallationState = { raw, state: parsed.data };
  return parsed.data;
}

export function resolvePluginHardRevocationRevision(
  state: PluginInstallationStateRevision,
  pluginId: string,
): number {
  const canonicalPluginId = PluginIdSchema.parse(pluginId);
  return state.hardRevocationRevisions?.[canonicalPluginId] ?? 0;
}

export async function readCurrentPluginRevocationAuthority(input: Readonly<{
  paths: PluginStorePaths;
  pluginId: string;
}>): Promise<Readonly<{ revision: number; installed: boolean }>> {
  const pluginId = PluginIdSchema.parse(input.pluginId);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = await readPluginRegistryCommitRecord(input.paths);
    if (!before) return { revision: 0, installed: false };
    const state = await readPluginRegistryCommitInstallationAuthorityInternal(input.paths, before);
    const after = await readPluginRegistryCommitRecord(input.paths);
    if (pluginRegistryCommitRecordsEqual(after, before)) {
      return {
        revision: state ? resolvePluginHardRevocationRevision(state, pluginId) : 0,
        installed: state?.plugins[pluginId] !== undefined,
      };
    }
  }
  throw new Error(
    `Plugin '${pluginId}' hard-revocation currentness changed during read`,
  );
}

export async function readCurrentPluginHardRevocationRevision(input: Readonly<{
  paths: PluginStorePaths;
  pluginId: string;
}>): Promise<number> {
  return (await readCurrentPluginRevocationAuthority(input)).revision;
}

export async function readCurrentPluginImmutableGenerationIntegrityCurrentness(
  input: Readonly<{
    paths: PluginStorePaths;
    pluginId: string;
    immutableGenerationId: string;
    requiredAgentSessionRunnerFactoryLocalAgentId?: string;
  }>,
): Promise<boolean> {
  const pluginId = PluginIdSchema.parse(input.pluginId);
  const immutableGenerationId = PortableStorageIdSchema.parse(
    input.immutableGenerationId,
  );
  const requiredAgentSessionRunnerFactoryLocalAgentId =
    input.requiredAgentSessionRunnerFactoryLocalAgentId?.trim();
  const rootPath = join(input.paths.generationsDir, immutableGenerationId);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = await readPluginRegistryCommitRecord(input.paths);
    if (!before) return false;
    const state = await readPluginRegistryCommitInstallationAuthorityInternal(input.paths, before);
    const after = await readPluginRegistryCommitRecord(input.paths);
    if (pluginRegistryCommitRecordsEqual(after, before)) {
      if (!state?.plugins[pluginId]) return false;
      try {
        await assertGenerationNotRetired(input.paths, immutableGenerationId);
        const record = await readAndVerifyPersistedGeneration(rootPath, {
          expectedIdentity: {
            pluginId,
            immutableGenerationId,
            mismatchMessage: `Immutable generation identity mismatch for '${immutableGenerationId}'`,
          },
        });
        if (requiredAgentSessionRunnerFactoryLocalAgentId) {
          const factoriesPath = validatedAgentSessionRunnerFactoriesRecordPath(
            input.paths,
            immutableGenerationId,
          );
          const factories = StoredValidatedAgentSessionRunnerFactoriesRecordV1Schema.parse(
            JSON.parse(await readFile(factoriesPath, 'utf8')) as unknown,
          );
          if (
            factories.pluginId !== record.pluginId
            || factories.immutableGenerationId !== record.immutableGenerationId
            || !factories.factories.some((factory) => (
              factory.localAgentId === requiredAgentSessionRunnerFactoryLocalAgentId
            ))
          ) {
            return false;
          }
        }
      } catch {
        return false;
      }
      const confirmed = await readPluginRegistryCommitRecord(input.paths);
      if (pluginRegistryCommitRecordsEqual(confirmed, before)) {
        return true;
      }
    }
  }
  throw new Error(
    `Plugin '${pluginId}' immutable generation integrity currentness changed during read`,
  );
}

export async function cleanupUnreferencedPluginGenerations(input: Readonly<{
  paths: PluginStorePaths;
  commit: PluginRegistryCommitRecord;
  state: PluginInstallationStateRevision;
  retireGeneration?: (generation: Readonly<{
    pluginId: string;
    immutableGenerationId: string;
    sourceCustody?: z.infer<typeof ManagedPluginSourceCustodyV1Schema>;
    sourceProvenance: z.infer<typeof PluginSourceProvenanceSchema>;
  }>) => Promise<void>;
  isCommitCurrent?: () => Promise<boolean>;
  withCommitFence?: <T>(operation: () => Promise<T>) => Promise<T>;
  flushDirectory?: (path: string) => Promise<void>;
  runnerRetainedGenerationIds?: ReadonlySet<string>;
  readRunnerRetainedGenerationIds?: () => Promise<ReadonlySet<string>>;
}>): Promise<Readonly<{
  referenced: readonly string[];
  retained: readonly string[];
  removed: readonly string[];
  failures: readonly Readonly<{ generationId: string | null; message: string }>[];
}>> {
  const commit = PluginRegistryCommitRecordSchema.parse(input.commit);
  const state = PluginInstallationStateRevisionSchema.parse(input.state);
  if (state.revisionId !== commit.installationState.revisionId) {
    throw new Error('Cleanup installation state revision does not match the durable registry commit');
  }
  for (const [pluginId, generation] of Object.entries(commit.pluginOccurrenceIds)) {
    const plugin = state.plugins[pluginId];
    if (!plugin) {
      throw new Error(`Cleanup installation state is incomplete for current plugin '${pluginId}'`);
    }
  }
  const currentGenerationIds = new Set(Object.values(commit.pluginOccurrenceIds).map((generation) => generation.immutableGenerationId));
  const retainedGenerationIds = new Set(state.rollbackRetention.map((retention) => retention.immutableGenerationId));
  for (const generationId of retainedGenerationIds) {
    if (currentGenerationIds.has(generationId)) {
      throw new Error(`Current generation '${generationId}' cannot also be a rollback retention record`);
    }
  }
  const referenced = [...new Set(Object.values(commit.pluginOccurrenceIds).map((entry) => entry.immutableGenerationId))].sort();
  const runnerRetainedGenerationIds = input.readRunnerRetainedGenerationIds
    ? await input.readRunnerRetainedGenerationIds()
    : input.runnerRetainedGenerationIds ?? new Set<string>();
  const retained = [...new Set([
    ...state.rollbackRetention
    .filter((entry) => entry.byteAvailability === 'available' && !referenced.includes(entry.immutableGenerationId))
    .map((entry) => entry.immutableGenerationId),
    ...[...runnerRetainedGenerationIds]
      .filter((generationId) => !referenced.includes(generationId)),
  ])].sort();
  const live = new Set([...referenced, ...retained]);
  const entries = await readdir(input.paths.generationsDir, { withFileTypes: true, encoding: 'utf8' }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  });
  const withCommitFence = input.withCommitFence ?? (async <T>(operation: () => Promise<T>) => await operation());
  const flushDirectoryDurably = input.flushDirectory ?? flushDirectoryDurablyDefault;
  const failures: Array<{ generationId: string | null; message: string }> = [];
  if (!entries) {
    await cleanupUnreferencedInstallationStateRevisions({
      paths: input.paths,
      currentRevisionId: commit.installationState.revisionId,
      isCommitCurrent: input.isCommitCurrent,
      withCommitFence,
      flushDirectoryDurably,
      failures,
    });
    return Object.freeze({ referenced, retained, removed: [], failures });
  }
  const obsoleteGenerations = new Map<string, { canonicalName?: string; retiringName?: string }>();
  let foundInvalidObsoleteGenerationDirectory = false;
  for (const entry of entries) {
    // Completed-retirement markers are owner metadata, never generation roots.
    if (isRetiredPluginGenerationMarkerFileName(entry.name)) continue;
    if (!entry.isDirectory()) continue;
    const retiringGenerationId = entry.name.startsWith('.retiring-')
      ? entry.name.slice('.retiring-'.length)
      : null;
    if (!retiringGenerationId && entry.name.startsWith('.')) continue;
    const parsedGenerationId = PortableStorageIdSchema.safeParse(
      retiringGenerationId ?? entry.name,
    );
    if (!parsedGenerationId.success) {
      foundInvalidObsoleteGenerationDirectory = true;
      continue;
    }
    const generationId = parsedGenerationId.data;
    if (
      live.has(generationId)
      || isProcessLocalPreparedPluginGeneration(input.paths, generationId)
    ) continue;
    const grouped = obsoleteGenerations.get(generationId) ?? {};
    if (retiringGenerationId) grouped.retiringName = entry.name;
    else grouped.canonicalName = entry.name;
    obsoleteGenerations.set(generationId, grouped);
  }
  const removed = new Set<string>();
  if (foundInvalidObsoleteGenerationDirectory) {
    failures.push({
      generationId: null,
      message: 'An obsolete plugin generation directory has an invalid storage id',
    });
  }
  for (const [generationId, grouped] of [...obsoleteGenerations.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    try {
      let generationRoot = join(input.paths.generationsDir, grouped.retiringName ?? grouped.canonicalName!);
      const generationRootsToRemove = new Set(
        [grouped.retiringName, grouped.canonicalName]
          .filter((name): name is string => name !== undefined)
          .map((name) => join(input.paths.generationsDir, name)),
      );
      type RetirementClaim =
        | Readonly<{ claimed: false }>
        | Readonly<{
            claimed: true;
            record: ImmutablePluginGenerationRecord;
            retirementAlreadyCompleted: boolean;
          }>;
      const retirementClaim: RetirementClaim = await withCommitFence(async (): Promise<RetirementClaim> => {
        if (input.isCommitCurrent && !await input.isCommitCurrent()) {
          throw new Error('Plugin registry commit changed before obsolete generation retirement');
        }
        const currentRunnerRetainedGenerationIds =
          input.readRunnerRetainedGenerationIds
            ? await input.readRunnerRetainedGenerationIds()
            : runnerRetainedGenerationIds;
        if (currentRunnerRetainedGenerationIds.has(generationId)) {
          if (!retained.includes(generationId)) {
            retained.push(generationId);
            retained.sort();
          }
          return { claimed: false };
        }
        const retiredMarker = await readRetiredPluginGenerationMarker(
          input.paths,
          generationId,
        );
        if (retiredMarker) {
          const record = await readAndVerifyPersistedGeneration(generationRoot, {
            expectedIdentity: {
              pluginId: retiredMarker.pluginId,
              immutableGenerationId: generationId,
              mismatchMessage: `Retired generation marker identity mismatch for '${generationId}'`,
            },
          });
          if (record.immutableGenerationId !== retiredMarker.immutableGenerationId) {
            throw new Error(
              `Retired generation marker identity mismatch for '${generationId}'`,
            );
          }
          return {
            claimed: true,
            record,
            retirementAlreadyCompleted: true,
          };
        }
        const record = await readAndVerifyPersistedGeneration(generationRoot, {
          expectedIdentity: {
            immutableGenerationId: generationId,
            mismatchMessage: `Obsolete generation record identity mismatch for '${generationId}'`,
          },
        });
        for (const duplicateRoot of generationRootsToRemove) {
          if (duplicateRoot === generationRoot) continue;
          const duplicateRecord = await readAndVerifyPersistedGeneration(duplicateRoot);
          if (!isDeepStrictEqual(duplicateRecord, record)) {
            throw new Error(`Obsolete generation duplicate content mismatch for '${generationId}'`);
          }
        }
        if (!grouped.retiringName) {
          const retiringRoot = join(input.paths.generationsDir, `.retiring-${generationId}`);
          await rename(generationRoot, retiringRoot);
          generationRootsToRemove.delete(generationRoot);
          generationRootsToRemove.add(retiringRoot);
          generationRoot = retiringRoot;
          await flushDirectoryDurably(input.paths.generationsDir);
          if (input.isCommitCurrent && !await input.isCommitCurrent()) {
            await rename(retiringRoot, join(input.paths.generationsDir, generationId));
            await flushDirectoryDurably(input.paths.generationsDir);
            throw new Error('Plugin registry commit changed during obsolete generation retirement');
          }
        }
        return {
          claimed: true,
          record,
          retirementAlreadyCompleted: false,
        };
      });
      if (!retirementClaim.claimed) continue;
      if (!retirementClaim.retirementAlreadyCompleted) {
        if (input.retireGeneration) {
          await input.retireGeneration({
            pluginId: retirementClaim.record.pluginId,
            immutableGenerationId: retirementClaim.record.immutableGenerationId,
            ...(retirementClaim.record.sourceCustody
              ? { sourceCustody: retirementClaim.record.sourceCustody }
              : {}),
            sourceProvenance: retirementClaim.record.sourceProvenance,
          });
        }
        await persistRetiredPluginGenerationMarker({
          paths: input.paths,
          record: retirementClaim.record,
          flushDirectoryDurably,
        });
      }
      for (const root of generationRootsToRemove) {
        await rm(root, { recursive: true, force: false });
      }
      await rm(
        validatedAgentSessionRunnerFactoriesRecordPath(input.paths, generationId),
        { force: true },
      );
      await flushDirectoryDurably(input.paths.generationsDir);
      removed.add(generationId);
    } catch (error) {
      failures.push({ generationId, message: error instanceof Error ? error.message : String(error) });
    }
  }
  await cleanupUnreferencedInstallationStateRevisions({
    paths: input.paths,
    currentRevisionId: commit.installationState.revisionId,
    isCommitCurrent: input.isCommitCurrent,
    withCommitFence,
    flushDirectoryDurably,
    failures,
  });
  return Object.freeze({ referenced, retained, removed: [...removed].sort(), failures });
}

async function cleanupUnreferencedInstallationStateRevisions(input: Readonly<{
  paths: PluginStorePaths;
  currentRevisionId: string;
  isCommitCurrent?: () => Promise<boolean>;
  withCommitFence: <T>(operation: () => Promise<T>) => Promise<T>;
  flushDirectoryDurably: (path: string) => Promise<void>;
  failures: Array<{ generationId: string | null; message: string }>;
}>): Promise<void> {
  const entries = await readdir(input.paths.stateRevisionsDir, { withFileTypes: true, encoding: 'utf8' }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  });
  if (!entries) return;
  const obsoleteRevisionIds: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (entry.name === input.currentRevisionId) continue;
    const parsed = PortableStorageIdSchema.safeParse(entry.name);
    if (!parsed.success) continue;
    if (isProcessLocalPreparedInstallationStateRevision(input.paths, parsed.data)) continue;
    obsoleteRevisionIds.push(parsed.data);
  }
  if (obsoleteRevisionIds.length === 0) return;
  obsoleteRevisionIds.sort((left, right) => left.localeCompare(right));
  let removedAny = false;
  await input.withCommitFence(async () => {
    if (input.isCommitCurrent && !await input.isCommitCurrent()) return;
    for (const revisionId of obsoleteRevisionIds) {
      if (input.isCommitCurrent && !await input.isCommitCurrent()) break;
      if (isProcessLocalPreparedInstallationStateRevision(input.paths, revisionId)) continue;
      try {
        await rm(join(input.paths.stateRevisionsDir, revisionId), { recursive: true, force: true });
        removedAny = true;
      } catch (error) {
        input.failures.push({
          generationId: null,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (removedAny) {
      await input.flushDirectoryDurably(input.paths.stateRevisionsDir);
    }
  });
}
