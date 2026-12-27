import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';

import {
  ScmOptionalRemoteManagementNameSchema,
} from './remoteNormalization.js';
import {
  ScmRemoteInfoSchema,
  ScmWorkingSnapshotSchema,
} from './workingSnapshot.js';
import { ScmOperationErrorCodeSchema } from './operationError.js';
import { ScmOperationOutcomeSchema } from './operationOutcome.js';
import { ScmRequestBaseSchema } from './requestBase.js';
import {
  ScmHostingProviderKindSchema,
  ScmHostingProviderRefSchema,
} from './pullRequests.js';

export const ScmHostingRepositoryOwnerKindSchema = lazyZodSchema(() => z.enum(['user', 'org']));
export type ScmHostingRepositoryOwnerKind =
  z.infer<typeof ScmHostingRepositoryOwnerKindSchema>;

export const ScmHostingRepositoryVisibilitySchema = lazyZodSchema(() => z.enum([
  'private',
  'public',
  'internal',
]));
export type ScmHostingRepositoryVisibility =
  z.infer<typeof ScmHostingRepositoryVisibilitySchema>;

export const ScmHostingRepositoryRemoteUrlKindSchema = lazyZodSchema(() => z.enum(['https', 'ssh']));
export type ScmHostingRepositoryRemoteUrlKind =
  z.infer<typeof ScmHostingRepositoryRemoteUrlKindSchema>;

export const ScmHostingRepositoryRemoteConflictStrategySchema = lazyZodSchema(() => z.enum([
  'fail',
  'set-url',
]));
export type ScmHostingRepositoryRemoteConflictStrategy =
  z.infer<typeof ScmHostingRepositoryRemoteConflictStrategySchema>;

export const ScmHostingRepositoryAuthProfileKindSchema = lazyZodSchema(() => z.enum([
  'connected_account',
  'provider_cli',
  'no_auth',
  'unknown',
]));
export type ScmHostingRepositoryAuthProfileKind =
  z.infer<typeof ScmHostingRepositoryAuthProfileKindSchema>;

export const ScmHostingRepositoryAuthStateSchema = lazyZodSchema(() => z.enum([
  'authenticated',
  'authentication_required',
  'unsupported',
  'unknown',
]));
export type ScmHostingRepositoryAuthState =
  z.infer<typeof ScmHostingRepositoryAuthStateSchema>;

export const ScmRepositoryProvisioningRemediationKindSchema = lazyZodSchema(() => z.enum([
  'commit_required',
  'set_url_required',
  'auth_required',
  'install_required',
  'unsupported_provider',
  'confirmation_required',
  'retry',
]));
export type ScmRepositoryProvisioningRemediationKind =
  z.infer<typeof ScmRepositoryProvisioningRemediationKindSchema>;

export const ScmRepositoryProvisioningRemediationSchema = lazyZodSchema(() => z.looseObject({
    kind: ScmRepositoryProvisioningRemediationKindSchema,
    providerDisplayName: z.optional(z.string().check(z.minLength(1))),
    label: z.optional(z.string().check(z.minLength(1))),
    action: z.optional(z.string().check(z.minLength(1))),
    url: z.optional(z.string().check(z.url())),
  }));
export type ScmRepositoryProvisioningRemediation =
  z.infer<typeof ScmRepositoryProvisioningRemediationSchema>;

export const ScmRepositoryProvisioningFailureResponseSchema = lazyZodSchema(() => z.looseObject({
    success: z.literal(false),
    outcome: z.optional(ScmOperationOutcomeSchema),
    error: z.string().check(z.minLength(1)),
    errorCode: z.optional(ScmOperationErrorCodeSchema),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    remediation: z.optional(ScmRepositoryProvisioningRemediationSchema),
    retryNotBeforeMs: z.optional(z.number().check(z.nonnegative())),
    stdout: z.optional(z.string()),
    stderr: z.optional(z.string()),
  }));
export type ScmRepositoryProvisioningFailureResponse =
  z.infer<typeof ScmRepositoryProvisioningFailureResponseSchema>;

// Repository provisioning requests inherit the shared `cwd` convention from ScmRequestBaseSchema.
export const ScmRepositoryInitRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(ScmRequestBaseSchema, {
  initialBranch: z.optional(z.string().check(z.minLength(1))),
})));
export type ScmRepositoryInitRequest =
  z.infer<typeof ScmRepositoryInitRequestSchema>;

export const ScmRepositoryInitResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({
      success: z.literal(true),
      alreadyInitialized: z.boolean(),
      outcome: z.optional(ScmOperationOutcomeSchema),
      snapshot: z.optional(ScmWorkingSnapshotSchema),
      stdout: z.optional(z.string()),
      stderr: z.optional(z.string()),
    }),
  ScmRepositoryProvisioningFailureResponseSchema,
]));
export type ScmRepositoryInitResponse =
  z.infer<typeof ScmRepositoryInitResponseSchema>;

// FD-0055 / Rule 12: stale index-lock recovery is a narrow, confirmed,
// path-validated `index.lock` removal action. The confirmation token is pinned
// to a single audit-grade literal so callers cannot smuggle ad-hoc values
// through the dispatch boundary, and `.strict()` rejects any caller-supplied
// `lockPath`/`indexLockPath`/etc. so backend resolution remains authoritative.
export const REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN = 'remove-stale-index-lock' as const;

export const ScmRepositoryRemoveIndexLockRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ScmRequestBaseSchema, {
  confirmed: z.literal(true),
  confirmationToken: z.literal(REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN),
})));
export type ScmRepositoryRemoveIndexLockRequest =
  z.infer<typeof ScmRepositoryRemoveIndexLockRequestSchema>;

export const ScmRepositoryRemoveIndexLockReasonSchema = lazyZodSchema(() => z.enum([
  'removed',
  'absent',
]));
export type ScmRepositoryRemoveIndexLockReason =
  z.infer<typeof ScmRepositoryRemoveIndexLockReasonSchema>;

export const ScmRepositoryRemoveIndexLockResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({
      success: z.literal(true),
      removed: z.boolean(),
      outcome: z.optional(ScmOperationOutcomeSchema),
      lockPath: z.nullable(z.string().check(z.minLength(1))),
      reason: z.optional(ScmRepositoryRemoveIndexLockReasonSchema),
      snapshot: z.optional(ScmWorkingSnapshotSchema),
      stdout: z.optional(z.string()),
      stderr: z.optional(z.string()),
    }),
  ScmRepositoryProvisioningFailureResponseSchema,
]));
export type ScmRepositoryRemoveIndexLockResponse =
  z.infer<typeof ScmRepositoryRemoveIndexLockResponseSchema>;

export const ScmHostingRepositoryAuthSummarySchema = lazyZodSchema(() => z.looseObject({
    state: ScmHostingRepositoryAuthStateSchema,
    profileKind: ScmHostingRepositoryAuthProfileKindSchema,
    profileKey: z.optional(z.string().check(z.minLength(1))),
    label: z.optional(z.string().check(z.minLength(1))),
    remediation: z.optional(ScmRepositoryProvisioningRemediationSchema),
  }));
export type ScmHostingRepositoryAuthSummary =
  z.infer<typeof ScmHostingRepositoryAuthSummarySchema>;

export const ScmHostingRepositoryPublishTargetSchema = lazyZodSchema(() => z.looseObject({
    provider: ScmHostingProviderRefSchema,
    owner: z.string().check(z.minLength(1)),
    ownerKind: ScmHostingRepositoryOwnerKindSchema,
    label: z.string().check(z.minLength(1)),
    isDefault: z.optional(z.boolean()),
    supportedVisibilities: z.array(ScmHostingRepositoryVisibilitySchema).check(z.minLength(1)),
    supportedRemoteUrlKinds: z.array(ScmHostingRepositoryRemoteUrlKindSchema).check(z.minLength(1)),
    auth: z.optional(ScmHostingRepositoryAuthSummarySchema),
    diagnostics: z.optional(z.array(z.string().check(z.minLength(1)))),
  }));
export type ScmHostingRepositoryPublishTarget =
  z.infer<typeof ScmHostingRepositoryPublishTargetSchema>;

export const ScmHostingRepositorySummarySchema = lazyZodSchema(() => z.looseObject({
    provider: ScmHostingProviderRefSchema,
    nameWithOwner: z.string().check(z.minLength(1)),
    webUrl: z.string().check(z.url()),
    cloneUrl: z.optional(z.string().check(z.url())),
    sshUrl: z.optional(z.string().check(z.minLength(1))),
    visibility: ScmHostingRepositoryVisibilitySchema,
    defaultBranch: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  }));
export type ScmHostingRepositorySummary =
  z.infer<typeof ScmHostingRepositorySummarySchema>;

export const ScmHostingRepositoryDescribePublishTargetsRequestSchema =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(ScmRequestBaseSchema, {
    providerId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    providerKind: z.optional(ScmHostingProviderKindSchema),
  })));
export type ScmHostingRepositoryDescribePublishTargetsRequest =
  z.infer<typeof ScmHostingRepositoryDescribePublishTargetsRequestSchema>;

export const ScmHostingRepositoryDescribePublishTargetsResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({
      success: z.literal(true),
      auth: ScmHostingRepositoryAuthSummarySchema,
      defaultRepositoryName: z.string().check(z.minLength(1)),
      targets: z.array(ScmHostingRepositoryPublishTargetSchema),
      diagnostics: z.optional(z.array(z.string().check(z.minLength(1)))),
    }),
  ScmRepositoryProvisioningFailureResponseSchema,
]));
export type ScmHostingRepositoryDescribePublishTargetsResponse =
  z.infer<typeof ScmHostingRepositoryDescribePublishTargetsResponseSchema>;

export const ScmHostingRepositoryPublishRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(ScmRequestBaseSchema, {
  providerId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  providerBaseUrl: z.optional(z.string().check(z.trim(), z.minLength(1))),
  providerKind: ScmHostingProviderKindSchema,
  owner: z.string().check(z.minLength(1)),
  ownerKind: z.optional(ScmHostingRepositoryOwnerKindSchema),
  repositoryName: z.string().check(z.minLength(1)),
  visibility: ScmHostingRepositoryVisibilitySchema,
  description: z.optional(z.string()),
  remoteName: ScmOptionalRemoteManagementNameSchema,
  remoteUrlKind: z.optional(ScmHostingRepositoryRemoteUrlKindSchema),
  remoteConflictStrategy: z.optional(ScmHostingRepositoryRemoteConflictStrategySchema),
  /** Refuse with REMOTE_ALREADY_EXISTS instead of publishing to a repository that already has this name. */
  requireNewRepository: z.optional(z.boolean()),
  pushCurrentBranch: z.optional(z.boolean()),
})));
export type ScmHostingRepositoryPublishRequest =
  z.infer<typeof ScmHostingRepositoryPublishRequestSchema>;

export const ScmHostingRepositoryPublishResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({
      success: z.literal(true),
      repository: ScmHostingRepositorySummarySchema,
      remote: ScmRemoteInfoSchema,
      pushed: z.boolean(),
      outcome: z.optional(ScmOperationOutcomeSchema),
      snapshot: z.optional(ScmWorkingSnapshotSchema),
      stdout: z.optional(z.string()),
      stderr: z.optional(z.string()),
    }),
  ScmRepositoryProvisioningFailureResponseSchema,
]));
export type ScmHostingRepositoryPublishResponse =
  z.infer<typeof ScmHostingRepositoryPublishResponseSchema>;
