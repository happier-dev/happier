import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { ActionExecuteFailureSchema } from '../actions/actionExecutionResult.js';
import { DeploymentTemplateV1Schema } from '../plugins/contributions/deploymentTemplates.js';
import { DeploymentReviewServiceV1Schema } from '../local/services/nativeRuntimeFactsV1.js';
import { DeploymentIngressV1Schema, DeploymentOnFailureV1Schema, DeploymentRailpackOverridesV1Schema, EnvironmentVariableBindingV1Schema } from './storedAppInputV1.js';
import { DeploymentRetainPreviousDeploymentsV1Schema } from '../projects/deploymentCreationDefaultsV1.js';
import { EnvVarRequirementSchema } from '../profiles/environmentVariables.js';
import { DeploymentReferenceAddressV1Schema } from './deploymentReadsV1.js';
import { DeploymentReviewRevisionV1Schema } from './deploymentSourceLabelV1.js';
import { DeploymentRemovalProviderScopeV1Schema, DeploymentVolumeRemovalPreviewV1Schema } from './deploymentVolumeRemovalV1.js';
export { DeploymentReviewRevisionV1Schema, projectDeploymentReviewRevisionV1, areDeploymentSourceLabelsEqualV1,
  type DeploymentReviewRevisionV1 } from './deploymentSourceLabelV1.js';
export type { DeploymentFolderReviewRevisionV1 } from './deploymentFolderReviewRevisionV1.js';
export { DeploymentReviewServiceV1Schema, type DeploymentReviewServiceV1 } from '../local/services/nativeRuntimeFactsV1.js';
export { deploymentRevisionShortLabelV1 } from './storedAppInputV1.js';

import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';
import { OwnServerEnvironmentConfigurationV1Schema } from './storedAppInputV1.js';

/** Value-free refusal from the host secret owner when a native review cannot be rendered. */
export const DeploymentMissingRequiredSecretsV1Schema = z.strictObject({
  deployable: z.literal(false),
  missingRequiredSecretNames: z.array(EnvVarRequirementSchema.shape.name),
});
export type DeploymentMissingRequiredSecretsV1 = z.infer<typeof DeploymentMissingRequiredSecretsV1Schema>;

/** Build requirements and observed engine failures; neither a CPU nor an advertised platform proves emulation. */
export const DeploymentBuildSupportV1Schema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('notObserved'), requestedPlatforms: z.array(z.string()) }),
  z.strictObject({ status: z.literal('built'), requestedPlatforms: z.array(z.string()), builtPlatforms: z.array(z.string()) }),
  z.strictObject({ status: z.literal('failed'), requestedPlatforms: z.array(z.string()), builtPlatforms: z.array(z.string()),
    cause: z.enum(['runtime_platform_unsupported', 'execution_format_error', 'build_failed']), exitCode: z.number() }),
]);
export type DeploymentBuildSupportV1 = z.infer<typeof DeploymentBuildSupportV1Schema>;

/** Host-resolved P45 pre-migration backup owner and availability; never carries credentials or secret values. */
export const DeploymentPreMigrationBackupReviewV1Schema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('available'),
    service: z.string(),
    adapter: z.literal('postgres-v1'),
  }),
  z.strictObject({
    status: z.literal('disabled'),
    service: z.optional(z.string()),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      'no_backup_configuration',
      'backup_not_needed',
      'no_serving_deployment',
      'unsupported_data_owner',
      'missing_binding',
    ]),
  }),
]);
export type DeploymentPreMigrationBackupReviewV1 = z.infer<typeof DeploymentPreMigrationBackupReviewV1Schema>;

/** Only the existing recreate path establishes this downtime class; not a duration or start-first guarantee. */
export function projectDeploymentDowntimeClassV1(rollout: 'recreate' | 'startFirst' | undefined,
  hasServingReceipt: boolean): 'stopThenStart' | undefined {
  return hasServingReceipt && rollout === 'recreate' ? 'stopThenStart' : undefined;
}

export const DeploymentReviewRiskKindV1Schema = z.enum([
  'privileged',
  'host_network',
  'host_pid',
  'host_ipc',
  'additional_capabilities',
  'devices',
  'host_bind',
  'docker_socket',
  'in_release_bind',
  'non_loopback_publish',
  'missing_reboot_restart_policy',
  'inspection_unknown',
]);
export type DeploymentReviewRiskKindV1 = z.infer<
  typeof DeploymentReviewRiskKindV1Schema
>;

/**
 * The reviewed effect an installed host returns for a deploy, rollback or promotion
 * approval (`request.preview.deploymentReview`). The host renders it from the target's
 * native Compose model with its secrets already redacted; this is the reader's contract
 * for that DTO. It carries names and structural facts only, never secret values.
 */
const environmentReview = z.strictObject({ id, name: z.string(), ingress: z.optional(DeploymentIngressV1Schema) });
const replacedDeployment = z.nullable(z.strictObject({ deploymentId: id, revision: DeploymentReviewRevisionV1Schema }));
export const DeploymentRailpackReviewV1Schema = z.strictObject({
  kind: z.literal('railpack'),
  overrides: DeploymentRailpackOverridesV1Schema,
  bindingPhases: z.array(z.strictObject({ name: EnvironmentVariableBindingV1Schema.shape.name,
    phase: EnvironmentVariableBindingV1Schema.shape.phase })),
  /** Why the reviewed builder can't run Railpack yet; absent when it can, builds nothing or is another Machine. */
  unavailable: z.optional(z.enum(['railpack_setup_required', 'railpack_install_conflict', 'railpack_unsupported_platform'])),
});
export type DeploymentRailpackReviewV1 = z.infer<typeof DeploymentRailpackReviewV1Schema>;

const machineReview = {
  buildStrategy: z.optional(DeploymentRailpackReviewV1Schema),
  health: DeploymentTemplateV1Schema.shape.health,
  machineId: z.optional(id),
  environment: z.optional(environmentReview),
  revision: z.optional(DeploymentReviewRevisionV1Schema),
  /** Null means the selected link has no serving receipt; absent means an older review did not report it. */
  replaces: z.optional(replacedDeployment),
  secretBindingNames: z.optional(z.array(z.string())),
  /** Selected remote collector whose private route is resolved by the accepted deployment. */
  deferredTelemetryCollectorMachineId: z.optional(id),
  buildSupport: z.optional(DeploymentBuildSupportV1Schema),
  /** Syntactic use in the native Compose source; no inferred effective values or secret contents. Nonblocking. */
  variableUseWarnings: z.optional(z.array(z.strictObject({ kind: z.enum(['unusedBinding', 'unboundVariable']), name: z.string() }))),
  /** Resolved review inputs that differ from exact serving launch evidence. Values stay host-private. */
  /** `route` is the resolver's observed Happier network path for the reviewed address, when it has one. */
  referenceChanges: z.optional(z.array(z.strictObject({ name: z.string(), phase: EnvironmentVariableBindingV1Schema.shape.phase,
    route: DeploymentReferenceAddressV1Schema.shape.route }))),
  onFailure: z.optional(DeploymentOnFailureV1Schema),
  /** The receiving Machine's typed refusal to recreate the serving release. The candidate can still deploy. */
  automaticRecoveryUnavailable: z.optional(ActionExecuteFailureSchema),
  /** A recreate replaces an existing serving generation; no estimated duration. */
  downtime: z.optional(z.literal('stopThenStart')),
  /** Configured retention policy, not an observed kept count or disk measurement. */
  rollbackStorage: z.optional(z.strictObject({ keepPreviousDeployments: DeploymentRetainPreviousDeploymentsV1Schema })),
  inspection: z.enum(['complete', 'unknown']),
  services: z.array(DeploymentReviewServiceV1Schema),
  /** Services the serving version runs and this one doesn't: they stop, and their volumes stay. Absent when there are none. */
  stoppedServices: z.optional(z.array(z.string())),
  risks: z.array(
    z.strictObject({
      kind: DeploymentReviewRiskKindV1Schema,
      service: z.string(),
    }),
  ),
  storage: z.optional(
    z.strictObject({
      warnings: z.array(
        z.strictObject({
          kind: z.enum(['writable_source', 'concurrent_writers']),
          service: z.string(),
          target: z.string(),
          replicas: z.optional(z.number()),
        }),
      ),
    }),
  ),
  /** The receiving daemon's archive filesystem. Absent for older reviews and registry-only transfers. */
  receivingImageStagingDisk: z.optional(z.strictObject({
    stagingFreeBytes: z.nullable(z.number().check(z.int(), z.nonnegative())),
    archiveBytes: z.nullable(z.number().check(z.int(), z.nonnegative())),
    diskNeeds: z.optional(z.strictObject({
      // Known logical archive payload for one import/load. Filesystem allocation,
      // transfer metadata and overlapping loads can change the total.
      importArchivePayloadBytes: z.nullable(z.number().check(z.int(), z.nonnegative())),
      loadArchivePayloadBytes: z.nullable(z.number().check(z.int(), z.nonnegative())),
      simultaneousDiskBytes: z.nullable(z.number().check(z.int(), z.nonnegative())),
    })),
  })),
  ownServer: z.optional(OwnServerEnvironmentConfigurationV1Schema),
  /** Canonical P45 pre-migration backup owner and availability when `ownServer.migration` is configured. */
  preMigrationBackup: z.optional(DeploymentPreMigrationBackupReviewV1Schema),
  target: z.strictObject({
    engine: z.enum(['native', 'dockerDesktop', 'unknown']),
    requiresAwakeComputerAndDockerDesktop: z.boolean(),
    domains: z.enum(['unavailableDockerDesktop', 'notDetermined']),
  }),
};
/** One Machine's own review; a controller's aggregate repeats the first Machine's at its top level. */
export const DeploymentMachineReviewV1Schema = z.strictObject(machineReview);
export type DeploymentMachineReviewV1 = z.infer<
  typeof DeploymentMachineReviewV1Schema
>;
export const DeploymentReviewV1Schema = z.strictObject({
  ...machineReview,
  rollbackData: z.optional(z.enum(['keep', 'restoreBackup'])),
  runtimeMachines: z.optional(
    z.array(
      z.strictObject({
        machineId: id,
        review: DeploymentMachineReviewV1Schema,
      }),
    ),
  ),
});
export type DeploymentReviewV1 = z.infer<typeof DeploymentReviewV1Schema>;

/** A promotion identifies the reviewed artifact and includes both Compose documents when it applies a definition change. */
export const DeploymentPromotionReviewV1Schema = z.union([
  z.strictObject({
    artifact: z.enum(['image', 'rebuild']),
    previousDocument: z.string(),
    candidateDocument: z.string(),
    sourceRevision: z.optional(DeploymentReviewRevisionV1Schema),
  }),
  z.strictObject({
    artifact: z.literal('rebuild'),
    sourceRevision: DeploymentReviewRevisionV1Schema,
  }),
]);
const platformReview = {
  environment: environmentReview,
  revision: DeploymentReviewRevisionV1Schema,
  platformName: z.string(),
  providerResourceId: id,
  providerEnvironment: id,
};

const DeploymentRemovalReviewV1Schema = z.strictObject({
  subject: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('platformResource'), name: z.string(), platform: z.string() }),
    z.strictObject({ kind: z.literal('ownServer') }),
    z.strictObject({ kind: z.literal('domain'), hostname: z.string() }),
  ]),
  environment: z.optional(z.string()),
  projectSourceId: z.optional(id),
  placements: z.optional(z.array(z.strictObject({ machineId: id, services: z.optional(z.array(z.string())) }))),
  removeEnvironment: z.optional(z.boolean()),
  domains: z.optional(z.array(z.string())),
  volumes: z.optional(z.array(z.strictObject({ name: z.string(), machineId: z.optional(id), removed: z.boolean(),
    anonymous: z.optional(z.literal(true)) }))),
  providerScope: z.optional(DeploymentRemovalProviderScopeV1Schema),
  volumeRemoval: z.optional(DeploymentVolumeRemovalPreviewV1Schema),
});
export type DeploymentRemovalReviewV1 = z.infer<typeof DeploymentRemovalReviewV1Schema>;

export const DeploymentRemovalApprovalReviewV1Schema = z.strictObject({
  summary: z.optional(z.string()),
  removal: DeploymentRemovalReviewV1Schema,
});

export const DeploymentApprovalReviewV1Schema = z.union([
  DeploymentReviewV1Schema,
  z.strictObject({
    deployment: DeploymentReviewV1Schema,
    promotion: DeploymentPromotionReviewV1Schema,
  }),
  z.strictObject({
    summary: z.optional(z.string()),
    platformRollback: z.strictObject({
      ...platformReview,
      replaces: replacedDeployment,
      data: z.literal('keep'),
    }),
    providerReview: StrictJsonValueSchema,
  }),
  z.strictObject({
    summary: z.optional(z.string()),
    platformPromotion: z.strictObject(platformReview),
    providerReview: StrictJsonValueSchema,
  }),
  /** A reviewed provider create: what the new resource is called and what it builds. Provider ids stay in the input. */
  z.strictObject({
    summary: z.optional(z.string()),
    platformCreate: z.strictObject({
      /** The Happier Environment the new resource joins; the host reads its name from the Environment owner. */
      environment: z.optional(environmentReview),
      platformName: z.string(),
      resourceName: z.string(),
      parentResource: z.optional(z.strictObject({ label: z.string(), name: z.string() })),
      repository: z.optional(z.string()),
      productionBranch: z.optional(z.string()),
      /** The provider builds the branch's latest commit and redeploys when it moves. */
      followsBranch: z.optional(z.literal(true)),
    }),
  }),
]);
export type DeploymentPlatformCreateReviewV1 = Extract<DeploymentApprovalReviewV1, { platformCreate: unknown }>['platformCreate'];
export type DeploymentApprovalReviewV1 = z.infer<
  typeof DeploymentApprovalReviewV1Schema
>;

export { readDeploymentFailureRecoveryV1 } from './deploymentFailureRecoveryV1.js';
