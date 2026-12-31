import { createHash } from 'node:crypto';
import { posix, sep } from 'node:path';
import type { ScmActionId } from '@happier-dev/protocol';
import { ScmFileAtRevisionRequestSchema, ScmFileAtRevisionResponseSchema } from '@happier-dev/protocol/scm/fileAtRevision';
import { ScmWorktreeCreateResponseSchema, ScmWorktreeRemoveResponseSchema,
  SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN } from '@happier-dev/protocol/scm/worktrees';
import { parseScmPatchPaths, ScmCommitCreateResponseSchema, ScmDiffCommitResponseSchema, ScmLogListResponseSchema } from '@happier-dev/protocol/scm';
import { ScmPullRequestOpenOrReuseResponseSchema } from '@happier-dev/protocol/scm/pullRequests';
import { FilesystemMutationOutputSchema, FilesystemWriteFileOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';
import type { ScmRepositoryFilesPullRequestPartialV1, ScmRepositoryFilesPullRequestResultV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

export type RepositoryFilesPullRequestHost = Readonly<{
  executeScm(actionId: ScmActionId, input: unknown): Promise<unknown>;
  writeFile(input: Readonly<{ rootPath: string; path: string; content: string; expectedHash?: string | null }>): Promise<unknown>;
  deleteFile(input: Readonly<{ rootPath: string; path: string; recursive: false }>): Promise<unknown>;
}>;
export type RepositoryFilesPullRequestInput<TContent extends string | null = string | null> = Readonly<{
  cwd: string; baseCommit: string; baseBranch: string; branchName: string; title: string;
  files: readonly Readonly<{ path: string; content: TContent }>[];
}>;
export type RepositoryFilesPullRequestReview<TContent extends string | null = string | null> = Omit<RepositoryFilesPullRequestInput<TContent>, 'files'> & Readonly<{
  files: readonly Readonly<{ path: string; before: string | null; content: TContent; expectedHash: string | null }>[];
}>;
type Worktree = Readonly<{ path: string; branchName: string }>;
export type RepositoryFilesPullRequestPartial = ScmRepositoryFilesPullRequestPartialV1;
export type RepositoryFilesPullRequestResult = ScmRepositoryFilesPullRequestResultV1;

const PREPARE_BASE_FILE_READ_CONCURRENCY = 4;
const OPEN_WORKTREE_FILE_WRITE_CONCURRENCY = 4;

function hasConcurrentSafePaths(files: readonly Readonly<{ path: string }>[]): boolean {
  const normalizedPaths = new Set<string>();
  for (const file of files) {
    const rawSegments = file.path.replace(/\\/g, '/').split('/');
    const segments: string[] = [];
    for (const segment of rawSegments) {
      if (!segment || segment === '.') continue;
      if (segment === '..') return false;
      segments.push(segment);
    }
    if (segments.length === 0) return false;
    const normalized = segments.join('/').toLowerCase();
    if (normalizedPaths.has(normalized)) return false;
    normalizedPaths.add(normalized);
  }
  for (const normalized of normalizedPaths) {
    let slashIndex = normalized.lastIndexOf('/');
    while (slashIndex > 0) {
      if (normalizedPaths.has(normalized.slice(0, slashIndex))) return false;
      slashIndex = normalized.lastIndexOf('/', slashIndex - 1);
    }
  }
  return true;
}

/** Captures immutable before/after bytes for the caller's ordinary exact-input review. */
export async function prepareRepositoryFilesPullRequest<TContent extends string | null>(input: RepositoryFilesPullRequestInput<TContent>,
  host: RepositoryFilesPullRequestHost): Promise<RepositoryFilesPullRequestReview<TContent>> {
  const requests = input.files.map((file) => ({
    file,
    request: ScmFileAtRevisionRequestSchema.parse({ cwd: input.cwd, path: file.path, selector: { commit: input.baseCommit } }),
  }));
  const files = new Array<RepositoryFilesPullRequestReview<TContent>['files'][number]>(requests.length);
  if (requests.length === 0) return { ...input, files };

  const workerCount = Math.min(PREPARE_BASE_FILE_READ_CONCURRENCY, requests.length);
  let nextIndex = 0;
  let firstErrorIndex = Number.POSITIVE_INFINITY;
  let firstError: unknown;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = nextIndex;
      if (index >= requests.length || index >= firstErrorIndex) return;
      nextIndex = index + 1;
      const { file, request } = requests[index]!;
      try {
        const read = ScmFileAtRevisionResponseSchema.parse(await host.executeScm('scm.file.read', request));
        if (!read.success && read.errorCode !== 'not_found') {
          throw Object.assign(new Error(read.error ?? read.errorCode), { code: read.errorCode });
        }
        const bytes = read.success ? Buffer.from(read.contentBase64, 'base64') : null;
        files[index] = {
          path: request.path,
          content: file.content,
          before: bytes?.toString('utf8') ?? null,
          expectedHash: bytes === null ? null : createHash('sha256').update(bytes).digest('hex'),
        };
      } catch (error) {
        if (index < firstErrorIndex) {
          firstErrorIndex = index;
          firstError = error;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (firstErrorIndex < Number.POSITIVE_INFINITY) throw firstError;
  return { ...input, files };
}

/** SCM owns the worktree, scoped commit, push and PR. The caller owns admission and review. */
export async function openRepositoryFilesPullRequest(review: RepositoryFilesPullRequestReview,
  host: RepositoryFilesPullRequestHost, continuation?: Pick<RepositoryFilesPullRequestPartial, 'worktree' | 'headCommit' | 'writtenPaths' | 'pullRequest'>,
  options?: Readonly<{ requireFreshWorktree: true; reportLeftover(path: string): void }>): Promise<RepositoryFilesPullRequestResult> {
  let worktree: Worktree | undefined;
  let headCommit = continuation?.headCommit;
  let pullRequest = continuation?.pullRequest;
  const writtenPaths = new Set(continuation?.writtenPaths ?? []);
  let stage: RepositoryFilesPullRequestPartial['stage'] = 'worktree';
  const partial = (errorCode: string): RepositoryFilesPullRequestPartial => ({ kind: 'partial', stage, errorCode,
    ...(worktree ? { worktree } : {}), ...(headCommit ? { headCommit } : {}), ...(pullRequest ? { pullRequest } : {}), writtenPaths: [...writtenPaths] });
  try {
    let reused: boolean;
    {
      const created = ScmWorktreeCreateResponseSchema.parse(await host.executeScm('scm.worktree.create', {
        cwd: review.cwd, displayName: review.branchName, baseRef: review.baseCommit, branchMode: 'new',
      }));
      if (!created.success) return partial(created.errorCode ?? 'COMMAND_FAILED');
      worktree = { path: created.worktreePath, branchName: created.branchName };
      reused = created.reused;
      if (options?.requireFreshWorktree && reused && !continuation) return partial('CONFLICTING_WORKTREE');
      // A public continuation cannot grant an arbitrary filesystem destination.
      if (continuation?.worktree && (continuation.worktree.path !== worktree.path
        || continuation.worktree.branchName !== worktree.branchName)) return partial('CONFLICTING_WORKTREE');
    }
    if (headCommit) {
      const status = ScmStatusSnapshotResponseSchema.parse(await host.executeScm('scm.status.snapshot', { cwd: worktree.path }));
      if (!status.success || status.snapshot?.branch.headOid !== headCommit) return partial('COMMIT_HEAD_CHANGED');
      if (!options) {
        const captured = await prepareRepositoryFilesPullRequest({ ...review, cwd: worktree.path, baseCommit: headCommit }, host);
        if (captured.files.some(file => file.before !== file.content)) return partial('FILE_CHANGED');
      }
    }
    if (!headCommit) {
      stage = 'write';
      if (review.files.length > 0) {
        const worktreePath = worktree.path;
        if (reused) {
          const status = ScmStatusSnapshotResponseSchema.parse(await host.executeScm('scm.status.snapshot', { cwd: worktreePath }));
          if (!status.success || status.snapshot?.branch.headOid !== review.baseCommit) return partial('COMMIT_HEAD_CHANGED');
          const changedPaths = new Set(status.snapshot.entries.flatMap(entry =>
            entry.previousPath ? [entry.path.toLowerCase(), entry.previousPath.toLowerCase()] : [entry.path.toLowerCase()]));
          if (review.files.some(file => file.expectedHash !== null && !writtenPaths.has(file.path)
            && changedPaths.has(posix.normalize(file.path.split(sep).join('/')).toLowerCase()))) return partial('FILE_CHANGED');
        }
        const workerCount = hasConcurrentSafePaths(review.files)
          ? Math.min(OPEN_WORKTREE_FILE_WRITE_CONCURRENCY, review.files.length)
          : 1;
        let nextIndex = 0;
        let firstFailureIndex = Number.POSITIVE_INFINITY;
        let firstFailureErrorCode = 'file_replace_failed';
        const recordFailure = (index: number, errorCode: string): void => {
          if (index < firstFailureIndex) {
            firstFailureIndex = index;
            firstFailureErrorCode = errorCode;
          }
        };

        const worker = async (): Promise<void> => {
          for (;;) {
            const index = nextIndex;
            if (index >= review.files.length || index >= firstFailureIndex) return;
            nextIndex = index + 1;
            const file = review.files[index]!;
            try {
              if (file.content === null) {
                // Only the owned worktree at the reviewed immutable base is changed.
                if (file.before !== null && !writtenPaths.has(file.path)) {
                  const removed = FilesystemMutationOutputSchema.parse(await host.deleteFile({ rootPath: worktreePath,
                    path: file.path, recursive: false }));
                  if (!removed.success) {
                    recordFailure(index, removed.errorCode ?? 'file_replace_failed');
                    return;
                  }
                }
              } else {
                // Git can materialize bytes different from the reviewed blob (such as CRLF).
                // The owned checkout supplies the base; retries of our own writes use exact bytes.
                const expectation = writtenPaths.has(file.path)
                  ? { expectedHash: createHash('sha256').update(file.content, 'utf8').digest('hex') }
                  : file.expectedHash === null ? { expectedHash: null } : {};
                const written = FilesystemWriteFileOutputSchema.parse(await host.writeFile({ rootPath: worktreePath,
                  path: file.path, content: Buffer.from(file.content, 'utf8').toString('base64'), ...expectation }));
                if (!written.success) {
                  recordFailure(index, written.errorCode ?? 'file_replace_failed');
                  return;
                }
              }
              writtenPaths.add(file.path);
            } catch (error) {
              recordFailure(
                index,
                error instanceof Error && 'code' in error && typeof error.code === 'string'
                  ? error.code
                  : 'invalid_action_output',
              );
              return;
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        if (firstFailureIndex < Number.POSITIVE_INFINITY) return partial(firstFailureErrorCode);
      }
      stage = 'commit';
      const committed = ScmCommitCreateResponseSchema.parse(await host.executeScm('scm.commit.create', {
        cwd: worktree.path, message: review.title, expectedHeadOid: review.baseCommit,
        expectedRef: `refs/heads/${worktree.branchName}`, scope: { kind: 'paths', include: review.files.map(file => file.path) },
      }));
      if (!committed.success) return partial(committed.errorCode ?? 'COMMAND_FAILED');
      if (committed.publication?.state !== 'published' || !committed.publication.candidateOid) return partial('COMMAND_OUTCOME_UNKNOWN');
      headCommit = committed.publication.candidateOid;
    }
    if (!pullRequest) {
      stage = 'pullRequest';
      // A caller-supplied continuation attests no effects on its own. Check the
      // published commit against the exact base and files approved for this Action.
      if (options) {
        const [history, changes, captured] = await Promise.all([
          host.executeScm('scm.log.list', { cwd: worktree.path, limit: 1, revisionRange: {
            kind: 'revisionRange', baseOid: review.baseCommit, headOid: headCommit,
          } }).then(value => ScmLogListResponseSchema.parse(value)),
          host.executeScm('scm.diff.commit', { cwd: worktree.path, commit: headCommit })
            .then(value => ScmDiffCommitResponseSchema.parse(value)),
          prepareRepositoryFilesPullRequest({ ...review, cwd: worktree.path, baseCommit: headCommit }, host),
        ]);
        if (!history.success || history.revisionRange?.graphRelation !== 'forward'
          || !history.revisionRange.historyComplete || history.revisionRange.totalCount !== 1
          || history.entries?.[0]?.sha !== headCommit) return partial('COMMIT_HEAD_CHANGED');
        const approved = new Set(review.files.map(file => file.path));
        const changed = parseScmPatchPaths(changes.diff ?? '');
        if (!changes.success || changed.length === 0 || changed.some(path => !approved.has(path))
          || captured.files.some(file => file.before !== file.content)) return partial('FILE_CHANGED');
      }
      // openOrReuse already owns branch publication and exact head/base reuse.
      const opened = ScmPullRequestOpenOrReuseResponseSchema.parse(await host.executeScm('scm.pullRequest.openOrReuse', {
        cwd: worktree.path, base: review.baseBranch, head: worktree.branchName, title: review.title,
      }));
      if (!opened.success) return partial(opened.errorCode ?? 'COMMAND_FAILED');
      if (!opened.pullRequest) return partial('COMMAND_OUTCOME_UNKNOWN');
      pullRequest = opened.pullRequest;
    }
    stage = 'cleanup';
    try {
      const removed = ScmWorktreeRemoveResponseSchema.parse(await host.executeScm('scm.worktree.remove', {
        cwd: review.cwd, worktreePath: worktree.path, confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
      }));
      if (!removed.success) {
        options?.reportLeftover(worktree.path);
        logger.warnLocalFile('[SCM] Repository files pull request worktree cleanup failed', {
          step: 'scm_worktree_remove',
          failureCause: projectActionFailureCauseV1(
            Object.assign(new Error(removed.error ?? removed.errorCode ?? 'COMMAND_FAILED'), { code: removed.errorCode ?? 'COMMAND_FAILED' }),
            'scm.pull_request.cleanup',
          ),
        });
      }
    } catch (error) {
      options?.reportLeftover(worktree.path);
      logger.warnLocalFile('[SCM] Repository files pull request worktree cleanup failed', {
        step: 'scm_worktree_remove',
        failureCause: projectActionFailureCauseV1(error, 'scm.pull_request.cleanup'),
      });
    }
    return { kind: 'pullRequest', pullRequest, headCommit, branchName: worktree.branchName };
  } catch (error) {
    return partial(error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'invalid_action_output');
  }
}
