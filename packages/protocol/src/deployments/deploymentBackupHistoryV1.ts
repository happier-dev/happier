import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';
import { DeploymentBackupMissingServicesV1Schema } from './deploymentFailureFactsV1.js';
import { DeploymentPostgresBackupScopeV1Schema } from './deploymentPostgresBackupScopeV1.js';

const historyEntryFields = () => ({
  operationId: id, action: z.enum(['backup', 'verify', 'prune']),
  startedAt: z.number().check(z.int(), z.nonnegative()),
  completedAt: z.number().check(z.int(), z.nonnegative()),
  state: z.enum(['succeeded', 'failed', 'cancelled']),
  configRevision: revision, snapshotIds: z.array(id), code: z.optional(id), step: z.optional(id),
  /** Services this run couldn't read. A successful run that has them is not a full backup. */
  missingServices: z.optional(DeploymentBackupMissingServicesV1Schema),
});

/** Safe projection of retained, scoped operation receipts, never native output. */
export const DeploymentBackupHistoryV1Schema = lazyZodSchema(() => z.strictObject({
  entries: z.array(z.strictObject(historyEntryFields())),
}));
export const DeploymentBackupHistoryV2Schema = lazyZodSchema(() => z.strictObject({
  entries: z.array(z.strictObject({ ...historyEntryFields(),
    excludedPostgresSchemas: z.optional(DeploymentPostgresBackupScopeV1Schema.shape.excludedSchemas),
  })),
}));
export type DeploymentBackupHistoryV2 = z.infer<typeof DeploymentBackupHistoryV2Schema>;
export type DeploymentBackupHistoryV1 = z.infer<typeof DeploymentBackupHistoryV1Schema>;

export const DeploymentBackupRecordedFactsV1Schema = lazyZodSchema(() => z.strictObject({
  history: z.optional(DeploymentBackupHistoryV1Schema),
  lastSuccessfulBackup: z.optional(z.strictObject({
    operationId: id, completedAt: z.number().check(z.int(), z.nonnegative()), configRevision: revision,
    snapshotIds: z.array(id), missingServices: z.optional(DeploymentBackupMissingServicesV1Schema),
  })),
  lastVerification: z.optional(z.strictObject({
    operationId: id, completedAt: z.number().check(z.int(), z.nonnegative()), configRevision: revision,
    backupOperationId: id, snapshotId: id, level: z.enum(['manifestReadBack', 'repositoryCheck']),
    result: z.enum(['verified', 'failed', 'cancelled']), code: z.optional(id), step: z.optional(id),
  })),
}));
export type DeploymentBackupRecordedFactsV1 = z.infer<typeof DeploymentBackupRecordedFactsV1Schema>;

export const DeploymentBackupHistoryResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('history'), environmentId: id, configRevision: revision,
  ...DeploymentBackupRecordedFactsV1Schema.shape, history: DeploymentBackupHistoryV1Schema,
}));
export type DeploymentBackupHistoryResultV1 = z.infer<typeof DeploymentBackupHistoryResultV1Schema>;

export const DeploymentBackupReaderHistoryResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('history'), audience: z.literal('reader'), environmentId: id,
  history: z.strictObject({ entries: z.array(z.strictObject({
    action: historyEntryFields().action,
    completedAt: historyEntryFields().completedAt,
    state: z.enum(['succeeded', 'failed']),
  })) }),
}));
export type DeploymentBackupReaderHistoryResultV1 = z.infer<typeof DeploymentBackupReaderHistoryResultV1Schema>;

export const DeploymentBackupHistoryResultSchema = lazyZodSchema(() => z.union([
  DeploymentBackupHistoryResultV1Schema,
  DeploymentBackupReaderHistoryResultV1Schema,
  z.strictObject({ ...DeploymentBackupHistoryResultV1Schema.shape,
    schemaVersion: z.literal(2), history: DeploymentBackupHistoryV2Schema }),
]));
export type DeploymentBackupHistoryResult = z.infer<typeof DeploymentBackupHistoryResultSchema>;
