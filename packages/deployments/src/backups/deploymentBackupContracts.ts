import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import type { BackupDestinationContributionV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { DeploymentEnvironmentUpdateInputV1BaseSchema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/jsonSchemaValidation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocolComposableSchema';
import { DeploymentRestoreStepV1Schema, DeploymentRestoreEarlierCopiesV1Schema, DeploymentRestoreActivationReferenceV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupMissingServicesV1Schema } from '@happier-dev/protocol/deployments/deploymentFailureFactsV1';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
export { DeploymentRestoreStepV1Schema, deploymentRestoreStepProgressV1, readDeploymentRestoreStepProgressV1,
    type DeploymentRestoreStepV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { DeploymentBackupManifestSchema, DeploymentBackupManifestV1Schema, DeploymentBackupConfigurationV1Schema,
    DeploymentPreMigrationBackupV1Schema, DeploymentSqliteBackupV1Schema, DeploymentMysqlBackupV1Schema,
    DeploymentMongoBackupV1Schema, DeploymentMysqlBackupMetadataV1Schema, DeploymentBackupRestoreCaptureSchema,
    DeploymentBackupNativeFailureV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
export { DeploymentBackupSourceV1Schema, DeploymentBackupRetentionV1Schema, DeploymentBackupSnapshotV1Schema,
    DeploymentBackupNativeFailureV1Schema, type DeploymentBackupNativeFailureV1,
    readDeploymentBackupMaintenanceFailureEvidenceV1, type DeploymentBackupMaintenanceFailureEvidenceV1,
    DeploymentBackupFailureResultV1Schema, type DeploymentBackupFailureResultV1,
    DeploymentBackupConfigurationV1Schema, type DeploymentBackupConfigurationV1,
    DeploymentPreMigrationBackupV1Schema, type DeploymentPreMigrationBackupV1,
    DeploymentSqliteBackupV1Schema, type DeploymentSqliteBackupV1,
    DeploymentMysqlBackupV1Schema, type DeploymentMysqlBackupV1, DeploymentMysqlBackupMetadataV1Schema, type DeploymentMysqlBackupMetadataV1,
    DeploymentMongoBackupV1Schema, type DeploymentMongoBackupV1,
    DeploymentBackupRestoreCaptureSchema, type DeploymentBackupRestoreCapture,
    DeploymentBackupRestoreCaptureV1Schema, type DeploymentBackupRestoreCaptureV1,
    DeploymentBackupManifestSchema, type DeploymentBackupManifest,
    DeploymentBackupManifestV1Schema, type DeploymentBackupTestResultV1, type DeploymentBackupSourceV1, type DeploymentBackupRetentionV1,
    type DeploymentBackupSnapshotV1, type DeploymentBackupManifestV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';

/** Native import refused an extension already present in the PostgreSQL archive. */
export const DEPLOYMENT_RESTORE_AMCHECK_CREATE_DENIED_V1 = 'postgresql_amcheck_create_denied';

export { DeploymentEnvironmentBackupV1Schema, type DeploymentEnvironmentBackupV1 }
    from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';

/** Configure's private metadata write retains the existing Artifact CAS, without a generic patch. */
export const DeploymentEnvironmentBackupSetInputV1Schema = lazyZodSchema(() => z.omit(DeploymentEnvironmentUpdateInputV1BaseSchema, {
    patch: true, mode: true, defaultsFor: true, creationDefaults: true,
}));
export type DeploymentEnvironmentBackupSetInputV1 = z.infer<typeof DeploymentEnvironmentBackupSetInputV1Schema>;

/** The private native identities are selected at preparation and reused on confirmation. */
export const DeploymentRestoreMysqlDestinationV1Schema = lazyZodSchema(() => z.strictObject({
    ...DeploymentMysqlBackupV1Schema.shape.target.shape,
    environmentId: DeploymentBackupManifestV1Schema.shape.environmentId,
    revision: DeploymentBackupManifestV1Schema.shape.configRevision,
    family: DeploymentMysqlBackupMetadataV1Schema.shape.family,
    targetName: z.string(), volumeName: z.string(), hasMeaningfulData: z.literal(false),
}));
export type DeploymentRestoreMysqlDestinationV1 = Readonly<z.infer<typeof DeploymentRestoreMysqlDestinationV1Schema>>;

/** The exact backup, destination and any verified safety backup retained for confirmation. */
const restoreDestination = lazyZodSchema(() => z.union([z.strictObject({ ...DeploymentPreMigrationBackupV1Schema.shape.target.shape,
    environmentId: DeploymentBackupManifestV1Schema.shape.environmentId,
    revision: DeploymentBackupManifestV1Schema.shape.configRevision,
    stagingDatabase: z.string(), recoveryDatabase: z.string(),
    databaseExists: z.boolean(), hasMeaningfulData: z.boolean(), writerServices: z.array(z.string()),
}), z.strictObject({ adapter: z.literal('volume-v1'), service: z.string(), volume: z.string(),
    environmentId: DeploymentBackupManifestV1Schema.shape.environmentId, revision: DeploymentBackupManifestV1Schema.shape.configRevision,
    currentVolume: z.string(), stagingVolume: z.string(), hasMeaningfulData: z.boolean(),
    writerServices: z.array(z.string()), runningServices: z.array(z.string()),
}), z.strictObject({ ...DeploymentSqliteBackupV1Schema.shape.target.shape,
    environmentId: DeploymentBackupManifestV1Schema.shape.environmentId, revision: DeploymentBackupManifestV1Schema.shape.configRevision,
    stagingVolume: z.string(), hasMeaningfulData: z.boolean(), writerServices: z.array(z.string()),
}), z.strictObject({ ...DeploymentMongoBackupV1Schema.shape.target.shape,
    environmentId: DeploymentBackupManifestV1Schema.shape.environmentId, revision: DeploymentBackupManifestV1Schema.shape.configRevision,
    hasMeaningfulData: z.boolean(), writerServices: z.array(z.string()),
}), z.strictObject({ adapter: z.literal('managed-postgres-v1'), service: z.string(), database: z.string(),
    targetLinkId: z.string(),
    environmentId: DeploymentBackupManifestV1Schema.shape.environmentId, revision: DeploymentBackupManifestV1Schema.shape.configRevision,
    hasMeaningfulData: z.boolean(),
})]));
export const DeploymentRestoreUploadFormatV1Schema = lazyZodSchema(() => z.enum(['postgresCustom', 'postgresSql', 'sqlite', 'volumeTar']));
export type DeploymentRestoreUploadFormatV1 = z.infer<typeof DeploymentRestoreUploadFormatV1Schema>;
export const DeploymentRestoreUploadSourceV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('upload'), transferId: z.string(), sizeBytes: z.number(), sha256: z.string(),
}));
export type DeploymentRestoreUploadSourceV1 = z.infer<typeof DeploymentRestoreUploadSourceV1Schema>;
const restorePreparedFields = {
    kind: z.literal('prepared'), operationId: z.string(), steps: z.optional(z.array(DeploymentRestoreStepV1Schema)),
    destination: restoreDestination,
    safetyBackup: z.optional(z.strictObject({ kind: z.literal('verified'),
        manifests: z.array(DeploymentBackupManifestSchema), restoreCaptures: z.optional(z.array(DeploymentBackupRestoreCaptureSchema)),
        missingServices: z.optional(DeploymentBackupMissingServicesV1Schema) })),
    earlierCopies: z.optional(DeploymentRestoreEarlierCopiesV1Schema),
};
export const DeploymentRestorePreparationV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ prepared: z.strictObject({ ...restorePreparedFields,
        source: DeploymentBackupManifestSchema, sourceFormat: z.enum(['postgresCustom', 'volume', 'sqlite', 'mongoArchive']),
        repository: DeploymentPreMigrationBackupV1Schema.shape.repository,
    }), configuration: DeploymentBackupConfigurationV1Schema }),
    z.strictObject({ prepared: z.strictObject({ ...restorePreparedFields,
        destination: DeploymentRestoreMysqlDestinationV1Schema, source: DeploymentMysqlBackupV1Schema.shape.source,
        sourceFormat: DeploymentMysqlBackupV1Schema.shape.sourceFormat,
        repository: DeploymentPreMigrationBackupV1Schema.shape.repository,
    }), configuration: DeploymentBackupConfigurationV1Schema }),
    z.strictObject({ prepared: z.strictObject({ ...restorePreparedFields,
        source: DeploymentRestoreUploadSourceV1Schema, sourceFormat: DeploymentRestoreUploadFormatV1Schema,
    }) }),
]));
export type DeploymentRestorePreparationV1 = z.infer<typeof DeploymentRestorePreparationV1Schema>;

/** Read existing operation evidence, including receipts written before recovery was callable.
 * Native names come from the scoped host operation, never from public Action input. */
export const DeploymentRestoreRecoveryPointV1Schema = lazyZodSchema(() => z.object({
    activation: z.optional(DeploymentRestoreActivationReferenceV1Schema),
    source: z.union([DeploymentBackupManifestSchema, DeploymentRestoreUploadSourceV1Schema]),
    destination: restoreDestination,
    steps: restorePreparedFields.steps, safetyBackup: restorePreparedFields.safetyBackup,
    code: z.optional(z.string()), failureCause: z.optional(ActionFailureCauseV1Schema),
    nativeFailure: z.optional(DeploymentBackupNativeFailureV1Schema),
}));
export type DeploymentRestoreRecoveryPointV1 = z.infer<typeof DeploymentRestoreRecoveryPointV1Schema>;

/** The catalog has admitted the descriptor; its schema alone decides the nonsecret user fields. */
export function validateDeploymentBackupDestinationConfigurationV1(input: Readonly<{
    descriptor: BackupDestinationContributionV1; config: unknown;
}>): boolean {
    return isValidPluginJsonSchemaValue(compilePluginJsonSchema(input.descriptor.configSchema), input.config);
}
