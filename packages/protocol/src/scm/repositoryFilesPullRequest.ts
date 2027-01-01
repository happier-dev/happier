import { z } from '../zodRuntimePolicy.js';
import { SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from '../actions/actionIds.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmCommitOidSchema } from './commitPublication.js';
import { ScmPullRequestSummarySchema } from './pullRequests.js';
import { ScmOperationErrorCodeSchema } from './operationError.js';
import { ScmRequestBaseSchema } from './requestBase.js';

/** The SCM writer's acknowledged effects, retained for explicit continuation. */
export const ScmRepositoryFilesPullRequestPartialV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('partial'),
  stage: z.enum(['worktree', 'write', 'commit', 'pullRequest', 'cleanup']),
  errorCode: z.string().check(z.minLength(1)),
  worktree: z.optional(z.strictObject({ path: z.string().check(z.minLength(1)), branchName: z.string().check(z.minLength(1)) })),
  headCommit: z.optional(ScmCommitOidSchema),
  writtenPaths: z.optional(z.array(z.string().check(z.minLength(1)))),
  pullRequest: z.optional(ScmPullRequestSummarySchema),
}));
export type ScmRepositoryFilesPullRequestPartialV1 = z.infer<typeof ScmRepositoryFilesPullRequestPartialV1Schema>;

/** A partial save is a refusal for these two Actions. Retain the acknowledged effects in its failure details. */
export const ScmRepositoryFilesActionFailureV1Schema = lazyZodSchema(() => z.strictObject({
  actionId: z.union([z.literal(SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1), z.literal(SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1)]),
  result: z.object(z.pick(ScmRepositoryFilesPullRequestPartialV1Schema, {
    kind: true, stage: true, errorCode: true, writtenPaths: true,
    worktree: true, headCommit: true, pullRequest: true,
  }).shape),
}));

export const ScmRepositoryFilesPullRequestSuccessV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pullRequest'),
  pullRequest: ScmPullRequestSummarySchema,
  headCommit: ScmCommitOidSchema,
  branchName: z.string().check(z.minLength(1)),
}));
export type ScmRepositoryFilesPullRequestSuccessV1 = z.infer<typeof ScmRepositoryFilesPullRequestSuccessV1Schema>;
export const ScmRepositoryFilesPullRequestResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ScmRepositoryFilesPullRequestPartialV1Schema, ScmRepositoryFilesPullRequestSuccessV1Schema,
]));
export type ScmRepositoryFilesPullRequestResultV1 = z.infer<typeof ScmRepositoryFilesPullRequestResultV1Schema>;

const RepositoryFileContentSchema = lazyZodSchema(() => z.union([
  z.string(),
  z.strictObject({ base64: z.base64() }),
  z.null(),
]));
export type ScmRepositoryFileContentV1 = z.infer<typeof RepositoryFileContentSchema>;

const RepositoryFileSchema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)),
  content: RepositoryFileContentSchema,
}));

const RepositoryFilesInputSchema = lazyZodSchema(() => z.strictObject({
  ...ScmRequestBaseSchema.shape,
  cwd: z.string().check(z.minLength(1)),
  baseCommit: ScmCommitOidSchema,
  baseBranch: z.string().check(z.minLength(1)),
  title: z.string().check(z.minLength(1)),
}));

/** Open a pull request from exact file contents and an immutable base. */
export const ScmRepositoryFilesPullRequestInputV1Schema = lazyZodSchema(() => z.extend(RepositoryFilesInputSchema, {
  branchName: z.string().check(z.minLength(1)),
  files: z.array(RepositoryFileSchema).check(z.minLength(1)),
  continuation: z.optional(z.object({
    worktree: z.nonoptional(ScmRepositoryFilesPullRequestPartialV1Schema.shape.worktree),
    headCommit: ScmRepositoryFilesPullRequestPartialV1Schema.shape.headCommit,
    writtenPaths: ScmRepositoryFilesPullRequestPartialV1Schema.shape.writtenPaths,
  })),
}));
export type ScmRepositoryFilesPullRequestInputV1 = z.infer<typeof ScmRepositoryFilesPullRequestInputV1Schema>;

export const ScmRepositoryFilesCurrentBranchInputV1Schema = lazyZodSchema(() => z.extend(RepositoryFilesInputSchema, {
  files: z.array(z.extend(RepositoryFileSchema, {
    expectedHash: z.nullable(z.string().check(z.regex(/^[a-f0-9]{64}$/))),
  })).check(z.minLength(1)),
}));
export type ScmRepositoryFilesCurrentBranchInputV1 = z.infer<typeof ScmRepositoryFilesCurrentBranchInputV1Schema>;

const ScmRepositoryFilesRequestRefusalSchema = lazyZodSchema(() => z.looseObject({
  success: z.literal(false),
  errorCode: ScmOperationErrorCodeSchema,
  error: z.optional(z.string()),
  actionErrorCode: z.optional(z.string()),
}));

export const ScmRepositoryFilesCurrentBranchResultV1Schema = lazyZodSchema(() => z.union([
  z.discriminatedUnion('kind', [
    ScmRepositoryFilesPullRequestPartialV1Schema,
    z.strictObject({
      kind: z.literal('commit'),
      headCommit: ScmCommitOidSchema,
      branchName: z.string().check(z.minLength(1)),
    }),
  ]),
  ScmRepositoryFilesRequestRefusalSchema,
]));

/** Cleanup can report a leftover without hiding the already-open pull request. */
export const ScmRepositoryFilesPullRequestActionResultV1Schema = lazyZodSchema(() => z.union([
  z.discriminatedUnion('kind', [
    ScmRepositoryFilesPullRequestPartialV1Schema,
    z.extend(ScmRepositoryFilesPullRequestSuccessV1Schema, { leftoverWorktreePath: z.optional(z.string()) }),
  ]),
  ScmRepositoryFilesRequestRefusalSchema,
]));
