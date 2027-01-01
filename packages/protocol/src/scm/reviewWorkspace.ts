import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

import { ScmOperationErrorCodeSchema } from './operationError.js';
import { ScmHostingProviderKindSchema } from './pullRequests.js';

/**
 * Provider-authorized checkout facts for one pull-request source tip.
 *
 * The generic SCM Action never selects a provider, account, pull request, or
 * workspace. Its caller has already proved those facts and supplies this
 * bounded checkout authority so the selected local backend can verify the
 * matching remote, fetch the exact ref, and resolve currentness from local
 * Git state.
 */
const ScmReviewWorkspaceRepositorySchema = lazyZodSchema(() => z.strictObject({
  kind: ScmHostingProviderKindSchema,
  deployment: z.string().check(z.minLength(1)),
  repository: z.string().check(z.minLength(1)),
}));

export const ScmReviewWorkspaceSourceTipSchema = lazyZodSchema(() => z.strictObject({
  repository: ScmReviewWorkspaceRepositorySchema,
  cloneUrl: z.string().check(z.minLength(1)),
  branch: z.string().check(z.minLength(1)),
  sourceHeadSha: z.string().check(z.regex(/^[0-9a-fA-F]{7,64}$/)),
  fetchRef: z.string().check(z.minLength(1)),
}));
export type ScmReviewWorkspaceSourceTip = z.infer<typeof ScmReviewWorkspaceSourceTipSchema>;

/**
 * The selected backend's resolved local-head fact. It is deliberately separate
 * from the Triage projection: SCM owns the Git safety decision and sources
 * project this result without asking Triage to derive a second currentness
 * rule from a path or a successful fetch.
 */
export const ScmReviewWorkspaceCurrentnessSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('currentAtObservedHead'),
  }),
  z.strictObject({
    kind: z.literal('movedToObservedHead'),
    fromSha: z.string().check(z.regex(/^[0-9a-fA-F]{7,64}$/)),
    observedHeadSha: z.string().check(z.regex(/^[0-9a-fA-F]{7,64}$/)),
    recoveryRef: z.string().check(z.minLength(1)),
  }),
  z.strictObject({
    kind: z.literal('preservedStale'),
    resolvedHeadSha: z.string().check(z.regex(/^[0-9a-fA-F]{7,64}$/)),
    observedHeadSha: z.string().check(z.regex(/^[0-9a-fA-F]{7,64}$/)),
    reason: z.enum(['localCommits', 'dirtyWorktree', 'unresolvedHead']),
  }),
]));
export type ScmReviewWorkspaceCurrentness = z.infer<typeof ScmReviewWorkspaceCurrentnessSchema>;

/**
 * The source-neutral request to materialize an already selected local
 * workspace. Provider/account/ref selection stays with the source plugin.
 */
export const ScmReviewWorkspaceMaterializePreparedRequestSchema = lazyZodSchema(() => z.strictObject({
  cwd: z.string().check(z.minLength(1)),
  displayName: z.string().check(z.minLength(1)),
  sourceTip: ScmReviewWorkspaceSourceTipSchema,
  /** The selected pull request repository; the source tip remains the fetch authority. */
  targetRepository: z.optional(ScmReviewWorkspaceRepositorySchema),
  /** Exact source selection for the fetch. The host opens it for this operation. */
  connectedAccount: z.optional(z.strictObject({
    providerId: z.string().check(z.minLength(1)),
    account: asProtocolZod(QualifiedConnectedAccountRefSchema),
  })),
  /**
   * Read-only final verification of an earlier materialization. The selected
   * source plugin supplies the path it previously received; the SCM backend
   * reports that checkout's current local HEAD without fetching or moving it.
   */
  verification: z.optional(z.strictObject({
    targetPath: z.string().check(z.minLength(1)),
  })),
}));
export type ScmReviewWorkspaceMaterializePreparedRequest = z.infer<
  typeof ScmReviewWorkspaceMaterializePreparedRequestSchema
>;

export const ScmReviewWorkspaceMaterializePreparedResponseSchema = lazyZodSchema(() => z.union([
  z.strictObject({
    success: z.literal(true),
    targetPath: z.string().check(z.minLength(1)),
    branchName: z.string().check(z.minLength(1)),
    created: z.boolean(),
    currentness: ScmReviewWorkspaceCurrentnessSchema,
  }),
  z.strictObject({
    success: z.literal(true),
    verification: z.strictObject({
      targetPath: z.string().check(z.minLength(1)),
      sourceHeadSha: z.string().check(z.regex(/^[0-9a-fA-F]{7,64}$/)),
    }),
  }),
  z.strictObject({
    success: z.literal(false),
    error: z.string().check(z.minLength(1)),
    errorCode: ScmOperationErrorCodeSchema,
  }),
]));
export type ScmReviewWorkspaceMaterializePreparedResponse = z.infer<
  typeof ScmReviewWorkspaceMaterializePreparedResponseSchema
>;
